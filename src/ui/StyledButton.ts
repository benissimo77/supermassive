import { BaseScene } from 'src/BaseScene';
import { ImageLoader } from 'src/utils/ImageLoader';
import { BUTTON_STYLES, ButtonStyle, isTextureBorder, isTextureFill } from './buttonStyles';

// StyledButton - one button/tile/dropzone for every combination of: background, optional image,
// optional text and a border, drawn as layers (see buttonStyles.ts for the layers and the styles).
//
// Code-drawn layers are baked once per size/shape into a cached white canvas texture and coloured with
// a tint, so hover/highlight colours are just a tint change and corners/borders are identical on every
// button whatever its size or shape.

const TEXT_PANEL_COLOR = 0x404040;   // semi-transparent grey behind text over an image
const TEXT_PANEL_ALPHA = 0.7;
const TEXT_PANEL_RATIO = 0.2;        // text panel height, as a fraction of the button height
const FONT_HEIGHT_RATIO = 0.4;       // text-only buttons: starting font size as a fraction of the height
const MAX_TEXT_LINES = 2;            // long text shrinks rather than wrapping onto a third line
const LINE_HEIGHT_RATIO = 1.3;       // rendered line height as a multiple of the font size (estimate)
const MIN_FONT_SIZE = 10;

export interface StyledButtonOptions {
    text?: string;
    image?: string | null;           // image URL (or texture key)
    style?: string | ButtonStyle;    // a BUTTON_STYLES name or a style object - default 'primary'
    textStyle?: any;                 // text style overrides for this button only (e.g. the keyboard's font)
    // The button is laid out at N x its normal size inside a container that's scaled down to fit
    // (e.g. the phone's matching tiles) - corners, borders and dashes are drawn N x too, so it still
    // looks like every other button once scaled.
    lineScale?: number;
}

type Layer = Phaser.GameObjects.Image | Phaser.GameObjects.NineSlice;

export class StyledButton extends Phaser.GameObjects.Container {
    declare public scene: BaseScene;

    // Text height that suits a square tile whatever its content - the size text gets on an image's
    // panel. Callers cap text-only squares with it so both sides of a question look alike.
    public static squareTextHeight(size: number): number {
        return size * TEXT_PANEL_RATIO * 0.85;
    }

    // Give a set of buttons one text size: the smallest any of them was fitted to (so all fit), never
    // above `max`. Returns the size.
    public static uniformTextSize(buttons: Iterable<StyledButton>, max: number = Infinity): number {
        const labelled = [...buttons].filter((button) => button.hasLabel());
        const size = Math.min(max, ...labelled.map((button) => button.getTextSize()));
        if (isFinite(size)) labelled.forEach((button) => button.setTextSize(size));
        return size;
    }

    private style: ButtonStyle;
    private lineScale: number;
    private background: Layer | null = null;
    private picture: Phaser.GameObjects.Image;
    private textPanel: Phaser.GameObjects.Graphics;
    private border: Layer | null = null;
    private text: Phaser.GameObjects.Text;
    private imageKey: string | null;
    private imageLoaded = false;
    private hovered = false;
    private highlighted = false;
    private selected = false;

    constructor(scene: BaseScene, options: StyledButtonOptions = {}) {
        super(scene, 0, 0);
        this.scene = scene;
        this.style = typeof options.style === 'object' ? options.style : (BUTTON_STYLES[options.style || 'primary'] || BUTTON_STYLES.primary);
        this.lineScale = options.lineScale || 1;
        this.imageKey = options.image || null;

        const width = 800;
        const height = 120;

        // Layers, bottom to top
        const bg = this.style.background;
        if (bg) {
            this.background = isTextureFill(bg) && bg.mode === 'nineslice'
                ? scene.add.nineslice(0, 0, bg.texture, undefined, width, height, bg.slice || 20, bg.slice || 20, bg.slice || 20, bg.slice || 20)
                : scene.add.image(0, 0, '__WHITE');
            this.background.setOrigin(0.5);
            this.add(this.background);
        }
        this.picture = scene.add.image(0, 0, '__WHITE').setOrigin(0.5).setVisible(false);
        this.textPanel = scene.add.graphics();
        this.add([this.picture, this.textPanel]);
        const border = this.style.border;
        if (border) {
            this.border = isTextureBorder(border) && border.mode === 'nineslice'
                ? scene.add.nineslice(0, 0, border.texture, undefined, width, height, border.slice || 20, border.slice || 20, border.slice || 20, border.slice || 20)
                : scene.add.image(0, 0, '__WHITE');
            this.border.setOrigin(0.5);
            this.add(this.border);
        }
        const textStyle = Object.assign({}, scene.labelConfig, { fontSize: 46, align: 'center' }, this.style.text || {}, options.textStyle || {});
        this.text = scene.add.text(0, 0, options.text || '', textStyle).setOrigin(0.5);
        this.add(this.text);

        // Feedback is colour and sound only - buttons never change size (a quick grow/shrink just flashes)
        if (this.style.pointerFeedback !== false) {
            this.on('pointerover', () => this.setHover(true));
            this.on('pointerout', () => this.setHover(false));
            this.on('pointerdown', () => this.scene.soundManager.playFX('button-click', 0.1));
        }

        this.setButtonSize(width, height);
        this.loadImage();
        scene.add.existing(this);
    }

    // ---- Public API ----

    public setButtonSize(width: number, height: number): void {
        this.setSize(width, height);
        if (this.input) {
            this.input.hitArea = new Phaser.Geom.Rectangle(0, 0, width, height);
        }
        this.drawBackground();
        this.drawBorder();
        this.drawImage();
        this.layoutText();
        this.applyColours();
    }

    // See StyledButtonOptions.lineScale - takes effect at the next setButtonSize
    public setLineScale(lineScale: number): this {
        this.lineScale = lineScale;
        return this;
    }

    // Hover look - from the pointer, or set by drag code for dropzones
    public setHover(hovered: boolean): void {
        this.hovered = hovered;
        this.applyColours();
    }

    public setButtonText(text: string): this {
        this.text.setText(text);
        this.layoutText();
        return this;
    }

    public setTextSize(size: number): void {
        this.text.setFontSize(size);
    }

    // Re-fit the text starting from targetHeight (text only: a fraction of it, as at creation; on an
    // image's panel: the panel height). Returns the size applied, so a caller can find the smallest
    // across a set of buttons and give them all that size with setTextSize.
    public adjustTextSize(targetHeight: number): number {
        if (!this.hasLabel()) return this.getTextSize();
        if (this.imageKey) {
            return this.fitText(this.width - this.imageInset * 2, this.height * TEXT_PANEL_RATIO, targetHeight * TEXT_PANEL_RATIO * 0.85);
        }
        return this.fitText(this.width, this.height, targetHeight * FONT_HEIGHT_RATIO);
    }

    public getTextSize(): number {
        return parseInt(String(this.text.style.fontSize), 10) || 0;
    }

    public hasLabel(): boolean {
        return this.text.text.trim().length > 0;
    }

    // The player's own pick: fully opaque in the hover colours, and it stays that way (no pointer needed)
    public setSelected(): void {
        this.selected = true;
        this.setAlpha(1);
        this.applyColours();
    }

    // Mark this button as the correct answer: fully opaque, highlight colours from the style and a glow
    // around the border (same size - colour, not scale, carries the meaning)
    public setHighlight(): void {
        this.highlighted = true;
        this.setAlpha(1);
        this.applyColours();
        const glow = this.style.highlight?.glow;
        if (glow !== undefined && this.border) {
            (this.border as any).enableFilters?.()?.filters?.external?.addGlow?.(glow, 4, 0);
        }
    }

    // ---- Layers ----

    // Never more than a sixth of the shorter side, so small buttons stay rectangular rather than turning
    // into pills (a standard 120px-high button gets exactly 20)
    private get radius(): number {
        return Math.min(this.style.radius * this.lineScale, Math.min(this.width, this.height) / 6);
    }

    private get borderWidth(): number {
        const border = this.style.border;
        return border && !isTextureBorder(border) ? border.width * this.lineScale : 0;
    }

    private get imageInset(): number {
        return (this.style.imageInset ?? (this.style.border && !isTextureBorder(this.style.border) ? this.style.border.width : 6)) * this.lineScale;
    }

    private drawBackground(): void {
        const bg = this.style.background;
        if (!bg || !this.background) return;
        const w = Math.round(this.width), h = Math.round(this.height), r = Math.round(this.radius);

        if (isTextureFill(bg)) {
            if (bg.mode === 'nineslice') {
                (this.background as Phaser.GameObjects.NineSlice).setSize(w, h);
                return;
            }
            // Scaled artwork, clipped to the rounded shape so its corners match every other button
            const key = bake(this.scene, `sb_bgtex_${bg.texture}_${w}x${h}_r${r}`, w, h, (ctx) => {
                roundedRect(ctx, 0, 0, w, h, r);
                ctx.clip();
                ctx.drawImage(this.scene.textures.get(bg.texture).getSourceImage() as CanvasImageSource, 0, 0, w, h);
            });
            (this.background as Phaser.GameObjects.Image).setTexture(key).setDisplaySize(w, h);
            return;
        }

        const key = bake(this.scene, `sb_fill_${w}x${h}_r${r}`, w, h, (ctx) => {
            ctx.fillStyle = '#ffffff';
            roundedRect(ctx, 0, 0, w, h, r);
            ctx.fill();
        });
        (this.background as Phaser.GameObjects.Image).setTexture(key).setDisplaySize(w, h).setAlpha(bg.alpha ?? 1);
    }

    private drawBorder(): void {
        const border = this.style.border;
        if (!border || !this.border) return;
        const w = Math.round(this.width), h = Math.round(this.height), r = Math.round(this.radius);

        if (isTextureBorder(border)) {
            if (border.mode === 'nineslice') {
                (this.border as Phaser.GameObjects.NineSlice).setSize(w, h);
            } else {
                (this.border as Phaser.GameObjects.Image).setTexture(border.texture).setDisplaySize(w, h);
            }
            return;
        }

        const lineWidth = this.borderWidth;
        const dash = border.dash ? border.dash.map((d) => d * this.lineScale) as [number, number] : null;
        const key = bake(this.scene, `sb_border_${w}x${h}_r${r}_w${lineWidth}_d${dash ? dash.join('-') : 0}`, w, h, (ctx) => {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = lineWidth;
            // The line is centred on the path, so inset by half its width to keep it inside the button
            const half = lineWidth / 2;
            const pathW = w - lineWidth, pathH = h - lineWidth, pathR = Math.max(0, r - half);
            if (dash) {
                // Stretch the dash pattern slightly so a whole number of dashes fits the perimeter - no
                // odd short dash where the line meets its start
                const perimeter = 2 * (pathW + pathH - 4 * pathR) + 2 * Math.PI * pathR;
                const count = Math.max(1, Math.round(perimeter / (dash[0] + dash[1])));
                const stretch = perimeter / (count * (dash[0] + dash[1]));
                ctx.setLineDash([dash[0] * stretch, dash[1] * stretch]);
            }
            roundedRect(ctx, half, half, pathW, pathH, pathR);
            ctx.stroke();
        });
        (this.border as Phaser.GameObjects.Image).setTexture(key).setDisplaySize(w, h).setAlpha(border.alpha ?? 1);
    }

    private async loadImage(): Promise<void> {
        if (!this.imageKey) return;
        try {
            // ImageLoader caches identical requests and returns the Phaser texture key
            this.imageKey = await ImageLoader.loadImage(this.scene, this.imageKey, '');
        } catch (e) {
            console.warn('StyledButton failed to load image:', this.imageKey, e);
            return;
        }
        if (!this.scene) return; // destroyed while loading

        const ready = () => {
            if (!this.scene) return;
            this.imageLoaded = true;
            this.drawImage();
        };
        const source = this.scene.textures.exists(this.imageKey) ? this.scene.textures.get(this.imageKey).getSourceImage() : null;
        if (source && (source as any).width > 0) {
            ready();
        } else if (source instanceof HTMLImageElement) {
            source.addEventListener('load', ready, { once: true });
        } else {
            this.scene.textures.once(`addtexture-${this.imageKey}`, ready);
        }
    }

    // The image fills the button inside the inset, cropped to fit (cover), with corners concentric with
    // the button's own
    private drawImage(): void {
        if (!this.imageLoaded || !this.imageKey) return;
        const inset = this.imageInset;
        const w = Math.round(this.width - inset * 2), h = Math.round(this.height - inset * 2);
        if (w <= 0 || h <= 0) return;
        const r = Math.round(Math.max(0, this.radius - inset));
        const source = this.scene.textures.get(this.imageKey).getSourceImage() as any;

        const key = bake(this.scene, `sb_img_${this.imageKey}_${w}x${h}_r${r}`, w, h, (ctx) => {
            roundedRect(ctx, 0, 0, w, h, r);
            ctx.clip();
            const scale = Math.max(w / source.width, h / source.height);
            ctx.drawImage(source, (w - source.width * scale) / 2, (h - source.height * scale) / 2, source.width * scale, source.height * scale);
        });
        this.picture.setTexture(key).setDisplaySize(w, h).setVisible(true);
        this.layoutText();
    }

    // Layer colours for the current state: highlight, else hover/selected (same look), else the style's
    // own colours (textures with no state colour are shown untinted)
    private applyColours(): void {
        const state = this.highlighted ? this.style.highlight : ((this.hovered || this.selected) ? this.style.hover : undefined);
        const bg = this.style.background;
        if (this.background && bg) {
            const colour = state?.background ?? (isTextureFill(bg) ? undefined : bg.color);
            colour === undefined ? this.background.clearTint() : this.background.setTint(colour);
        }
        const border = this.style.border;
        if (this.border && border) {
            const colour = state?.border ?? (isTextureBorder(border) ? undefined : border.color);
            colour === undefined ? this.border.clearTint() : this.border.setTint(colour);
        }
    }

    // ---- Text ----

    // Text only: centred and fitted to the whole button. Image + text: across the bottom of the image
    // on a grey panel. Callers may then apply one size to a set of buttons with setTextSize.
    private layoutText(): void {
        this.textPanel.clear();
        this.text.setVisible(this.hasLabel());
        if (!this.hasLabel()) return;

        if (!this.imageKey) {
            this.text.setPosition(0, 0);
            this.fitText(this.width, this.height, this.height * FONT_HEIGHT_RATIO);
            return;
        }

        const inset = this.imageInset;
        const innerWidth = this.width - inset * 2;
        const panelHeight = this.height * TEXT_PANEL_RATIO;
        const panelY = this.height / 2 - inset - panelHeight / 2;
        const radius = Math.min(Math.max(0, this.radius - inset), panelHeight / 2);
        this.textPanel.setPosition(0, panelY);
        this.textPanel.fillStyle(TEXT_PANEL_COLOR, TEXT_PANEL_ALPHA);
        this.textPanel.fillRoundedRect(-innerWidth / 2, -panelHeight / 2, innerWidth, panelHeight,
            { tl: 0, tr: 0, bl: radius, br: radius });
        this.text.setPosition(0, panelY);
        this.fitText(innerWidth, panelHeight, StyledButton.squareTextHeight(this.height));
    }

    // Find the biggest font size, up to `fontSize`, at which the text fits the box (with some padding) in
    // at most MAX_TEXT_LINES lines. Returns the size.
    //
    // Sizes are tried by measuring words with a shared off-screen canvas, which is cheap - NOT by setting
    // the size on the Phaser text and reading its height, which re-renders and re-uploads the text each
    // time and used to take seconds on phones. The text is rendered once at the chosen size, then checked
    // against its real height in case the estimate was a little off.
    private fitText(boxWidth: number, boxHeight: number, fontSize: number): number {
        const paddingX = Phaser.Math.Clamp(boxWidth * 0.08, 8, 60);
        const paddingY = Phaser.Math.Clamp(boxHeight * 0.1, 2, 24);
        const availableWidth = Math.max(1, boxWidth - paddingX * 2);
        const availableHeight = Math.max(1, boxHeight - paddingY * 2);

        const style = this.text.style;
        const stroke = Number(style.strokeThickness) || 0;
        const fits = (size: number): boolean => {
            const lines = wrapLineCount(this.text.text, `${style.fontStyle || ''} ${size}px ${style.fontFamily}`, availableWidth - stroke);
            return lines <= MAX_TEXT_LINES && lines * (size * LINE_HEIGHT_RATIO + stroke) <= availableHeight;
        };

        // Binary search for the largest size that fits
        let low = MIN_FONT_SIZE, high = Math.max(MIN_FONT_SIZE, Math.floor(fontSize));
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (fits(mid)) low = mid; else high = mid - 1;
        }

        this.text.setWordWrapWidth(availableWidth);
        this.text.setFontSize(low);
        // Safety net for an imperfect estimate - rarely runs, and never more than a few times
        for (let i = 0; i < 3 && this.text.height > availableHeight && low > MIN_FONT_SIZE; i++) {
            low = Math.max(MIN_FONT_SIZE, Math.floor(low * 0.9));
            this.text.setFontSize(low);
        }
        return low;
    }
}

// ---- Canvas helpers ----

// How many lines `text` wraps onto at `width` (word wrap, like Phaser's), or Infinity if a single word
// is wider than the line - we'd rather shrink the font than break a word
let measureContext: CanvasRenderingContext2D | null = null;
function wrapLineCount(text: string, font: string, width: number): number {
    measureContext = measureContext || document.createElement('canvas').getContext('2d');
    if (!measureContext) return 1;
    measureContext.font = font;
    const spaceWidth = measureContext.measureText(' ').width;

    let lines = 0;
    for (const paragraph of text.split('\n')) {
        lines++;
        let lineWidth = 0;
        for (const word of paragraph.split(' ').filter((w) => w.length > 0)) {
            const wordWidth = measureContext.measureText(word).width;
            if (wordWidth > width) return Infinity;
            if (lineWidth > 0 && lineWidth + spaceWidth + wordWidth > width) {
                lines++;
                lineWidth = wordWidth;
            } else {
                lineWidth += (lineWidth > 0 ? spaceWidth : 0) + wordWidth;
            }
        }
    }
    return lines;
}

// Draw into a cached canvas texture (textures are shared by the whole game, so each size/shape is
// drawn only once)
function bake(scene: BaseScene, key: string, width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): string {
    if (scene.textures.exists(key)) return key;
    const texture = scene.textures.createCanvas(key, Math.max(1, width), Math.max(1, height));
    if (!texture) return '__WHITE';
    draw(texture.context);
    texture.refresh();
    return key;
}

// Rounded rectangle path (arcTo rather than roundRect, which older iOS Safari lacks)
function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y); // start mid-edge, so a dashed line's seam lands on a straight
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
