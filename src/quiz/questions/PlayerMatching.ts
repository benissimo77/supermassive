import { gsap } from "gsap";
import { BaseScene } from "src/BaseScene";
import { PlayerBaseQuestion } from "./PlayerBaseQuestion";
import { StyledButton } from "src/ui/StyledButton";
import { getMatchingItems, getOrderingItems, itemKey } from "./matchingItems";

/**
 * PlayerMatchingQuestion - the player's screen for every matching AND ordering question (an ordering
 * question is a matching question whose dropzones are the positions, labelled only start/end).
 * Left items (text, image or both) are dragged onto dropzones showing the right items (likewise).
 * - Shape: square items/dropzones when either side has an image, otherwise rectangular text ones.
 * - Layout: two groups (items, dropzones), side by side or one above the other depending on shape and
 *   orientation, assembled at a reference size and then scaled uniformly to fit the answer area.
 * - Once every dropzone is filled, the dropzone set slides to the centre and the Submit button flies
 *   in from the right. Dragging an item back out reverses both.
 */
export default class PlayerMatchingQuestion extends PlayerBaseQuestion {

    private buttons: Map<string, StyledButton> = new Map();  // keyed by itemKey()
    private dropzones: StyledButton[] = [];                  // in rightItems order = answer order
    private submitButton!: StyledButton;
    private square = false;

    // Where the dropzone set moves to when complete (offset from its home position), and whether it's there
    private centreOffset = { x: 0, y: 0 };
    private centred = false;
    private submitShownX = 0;
    private submitHiddenX = 0;

    private readonly SQUARE_SIZE = 720;
    private readonly RECT_WIDTH = 800;
    private readonly RECT_HEIGHT = 120;
    private readonly WIDTH_FRACTION = 0.85;     // fraction of canvas width the whole block may use
    private readonly HEIGHT_FRACTION = 0.85;    // fraction of available height the whole block may use

    private readonly SUBMIT_WIDTH_PX = 160;
    private readonly SUBMIT_HEIGHT_PX = 48;
    private readonly SUBMIT_MARGIN_PX = 12;

    private readonly MOVE_MS = 300;

    constructor(scene: BaseScene, questionData: any) {
        super(scene, questionData);
    }

    protected createAnswerUI(): void {
        const { left, right, square } = this.questionData.type === 'ordering'
            ? getOrderingItems(this.questionData)
            : getMatchingItems(this.questionData);
        this.square = square;

        left.forEach((item, index) => {
            const key = itemKey(item);
            const button = new StyledButton(this.scene, { text: item.text, image: item.image, style: 'primary' });
            button.setData('index', index);
            button.setData('item', key);
            button.setData('dropzone', null);
            this.buttons.set(key, button);
            this.answerContainer.add(button);
        });

        // Dashed outline, drawn over the image so none of the line is hidden; highlighted while dragged over
        right.forEach((item, index) => {
            const dropzone = new StyledButton(this.scene, { text: item.text, image: item.image, style: 'dropzone' });
            dropzone.setData('index', index);
            dropzone.setData('dropped', '');
            this.dropzones.push(dropzone);
            this.answerContainer.add(dropzone);
        });

        // Lives inside answerContainer, counter-scaled to a constant physical size (see showAnswerContent)
        this.submitButton = new StyledButton(this.scene, { text: 'Submit' });
        this.answerContainer.add(this.submitButton);

        if (this.questionData.mode === 'ask') {
            this.makeInteractive();
        }
    }

    protected showAnswerContent(answerHeight: number): void {
        const isPortrait = this.scene.isPortrait();
        const N = Math.max(this.buttons.size, this.dropzones.length, 1);

        // Reference cell size. Rectangles get double size in portrait, where they sit in one tall column
        // and the fit scale would otherwise blow small text up.
        const cellW = this.square ? this.SQUARE_SIZE : this.RECT_WIDTH * (isPortrait ? 2 : 1);
        const cellH = this.square ? this.SQUARE_SIZE : this.RECT_HEIGHT * (isPortrait ? 2 : 1);
        // How much bigger than a normal button (800x120, or a 360 host tile) a cell is laid out - its
        // corners and borders are drawn that much bigger too, so after the fit scale they look the same
        const lineScale = this.square ? this.SQUARE_SIZE / 360 : (isPortrait ? 2 : 1);

        // splitX: the two groups sit side by side (else one above the other).
        // alongX: the cells within a group run across (else down).
        // Squares: side by side in portrait, rows in landscape (the axis with room to spare).
        // Rectangles: side by side in landscape, one tall column in portrait.
        const splitX = this.square ? isPortrait : !isPortrait;
        const alongX = this.square && !isPortrait;

        const cellAlong = alongX ? cellW : cellH;
        const itemGap = this.square ? cellAlong * 0.15 : cellAlong * 0.3;
        const groupLength = N * cellAlong + (N - 1) * itemGap;
        const groupGap = this.square ? this.SQUARE_SIZE / 3 : (splitX ? 160 : cellH);

        // Size of one group across the split axis, and the offset of each group's centre from (0, 0)
        const splitAxisSameAsAlong = splitX === alongX;
        const groupSpan = splitAxisSameAsAlong ? groupLength : (splitX ? cellW : cellH);
        const groupOffset = (groupSpan + groupGap) / 2;
        const contentWidth = splitX ? 2 * groupSpan + groupGap : (alongX ? groupLength : cellW);
        const contentHeight = splitX ? (alongX ? cellH : groupLength) : 2 * groupSpan + groupGap;

        const fitScale = Math.min(1920 * this.WIDTH_FRACTION / contentWidth,
            this.scene.getY(answerHeight) * this.HEIGHT_FRACTION / contentHeight);
        this.answerContainer.setScale(fitScale);

        // Position of cell `index` in group `side` (-1 = items, +1 = dropzones)
        const cellPosition = (side: number, index: number) => {
            const along = -groupLength / 2 + index * (cellAlong + itemGap) + cellAlong / 2;
            return {
                x: (alongX ? along : 0) + (splitX ? side * groupOffset : 0),
                y: (alongX ? 0 : along) + (splitX ? 0 : side * groupOffset)
            };
        };
        // Moving the dropzone group to the centre = undoing its group offset
        this.centreOffset = splitX ? { x: -groupOffset, y: 0 } : { x: 0, y: -groupOffset };

        this.buttons.forEach((button) => {
            const { x, y } = cellPosition(-1, button.getData('index'));
            this.scene.tweens.killTweensOf(button);
            button.setLineScale(lineScale).setButtonSize(cellW, cellH);
            button.setScale(1);
            button.setData('OriginX', x);
            button.setData('OriginY', y);
            button.setPosition(x, y);
        });

        this.dropzones.forEach((dropzone, index) => {
            const { x, y } = cellPosition(1, index);
            this.scene.tweens.killTweensOf(dropzone);
            dropzone.setLineScale(lineScale).setButtonSize(cellW, cellH);
            dropzone.setData('HomeX', x);
            dropzone.setData('HomeY', y);
            dropzone.setPosition(x, y);
        });

        // One text size for every cell on both sides - the smallest any of them needs (each was fitted to
        // its own text by setButtonSize). Squares are also capped at the size text gets on an image's
        // panel, so text-only squares match image tiles instead of filling the square.
        const labelled = [...this.buttons.values(), ...this.dropzones].filter((cell) => cell.hasLabel());
        const textSize = Math.min(this.square ? StyledButton.squareTextHeight(cellH) : Infinity,
            ...labelled.map((cell) => cell.getTextSize()));
        labelled.forEach((cell) => cell.setTextSize(textSize));

        // Submit button: fixed physical size, bottom-right of the answer area, counter-scaled against
        // the fit scale. Floored so it isn't tiny on a wide window (physicalScale targets a constant
        // CSS-px size, right on a phone but small on a laptop).
        const physicalScale = this.scene.getPhysicalScale();
        const submitW = Math.max(this.SUBMIT_WIDTH_PX * physicalScale, 280);
        const submitH = Math.max(this.SUBMIT_HEIGHT_PX * physicalScale, 84);
        const submitMargin = Math.max(this.SUBMIT_MARGIN_PX * physicalScale, 16);
        const invScale = 1 / fitScale;
        this.submitButton.setButtonSize(submitW, submitH);
        this.submitButton.adjustTextSize(submitH);
        this.submitButton.setScale(invScale);
        this.submitShownX = (960 - submitMargin - submitW / 2) * invScale;
        this.submitHiddenX = (960 + submitW) * invScale;
        this.submitButton.setY((this.scene.getY(answerHeight) / 2 - submitMargin - submitH / 2) * invScale);

        // Keep any matches already made (this also runs on resize), then jump straight to the right state
        this.buttons.forEach((button) => {
            const dropzone = this.dropzoneOf(button);
            if (dropzone) button.setPosition(dropzone.x, dropzone.y);
        });
        this.centred = false;
        this.submitButton.setX(this.submitHiddenX).setVisible(false);
        this.updateSetPosition(false);
    }

    protected makeInteractive(): void {
        this.addSceneInputHandlers();
        this.buttons.forEach((button) => button.setInteractive({ useHandCursor: true, draggable: true }));
        this.dropzones.forEach((dropzone) => dropzone.setInteractive({ dropZone: true }));
        this.submitButton.on('pointerup', () => this.handleSubmit());
        this.submitButton.setInteractive({ useHandCursor: true });
    }

    protected makeNonInteractive(): void {
        this.removeSceneInputHandlers();
        this.buttons.forEach((button) => button.disableInteractive());
        this.dropzones.forEach((dropzone) => dropzone.disableInteractive());
        this.submitButton.disableInteractive();
        this.submitButton.removeAllListeners();
    }

    public createRevealAnswerTimeline(): gsap.core.Timeline {
        // The player screen doesn't reveal answers - the host does
        return gsap.timeline();
    }

    private handleSubmit(): void {
        this.makeNonInteractive();
        this.submitAnswer(this.dropzones.map((dropzone) => dropzone.getData('dropped') || ''));
        this.playSubmitAnimation();
    }

    private isComplete(): boolean {
        return this.dropzones.length > 0 && this.dropzones.every((dropzone) => !!dropzone.getData('dropped'));
    }

    private dropzoneOf(button: StyledButton): StyledButton | undefined {
        const index = button.getData('dropzone');
        return index === null || index === undefined ? undefined : this.dropzones[index];
    }

    private tweenTo(target: any, props: Record<string, number>, duration: number = this.MOVE_MS): void {
        this.scene.tweens.killTweensOf(target);
        if (duration <= 0) {
            Object.assign(target, props);
            return;
        }
        this.scene.tweens.add({ targets: target, ...props, duration, ease: 'Power2' });
    }

    // Complete: dropzones (and the items on them) slide to the centre and Submit flies in from the right.
    // Incomplete: everything goes back to its home position and Submit flies off again.
    private updateSetPosition(animate: boolean = true): void {
        const centre = this.isComplete();
        if (centre === this.centred && animate) return;
        this.centred = centre;

        const duration = animate ? this.MOVE_MS * 1.5 : 0;
        const dx = centre ? this.centreOffset.x : 0;
        const dy = centre ? this.centreOffset.y : 0;
        this.dropzones.forEach((dropzone) => {
            const x = dropzone.getData('HomeX') + dx;
            const y = dropzone.getData('HomeY') + dy;
            this.tweenTo(dropzone, { x, y }, duration);
            const placed = this.buttons.get(dropzone.getData('dropped'));
            if (placed) this.tweenTo(placed, { x, y, scale: 1 }, duration);
        });

        this.answerContainer.bringToTop(this.submitButton);
        if (centre) {
            this.submitButton.setVisible(true);
            this.tweenTo(this.submitButton, { x: this.submitShownX }, duration);
        } else {
            this.scene.tweens.killTweensOf(this.submitButton);
            this.scene.tweens.add({
                targets: this.submitButton, x: this.submitHiddenX, duration, ease: 'Power2',
                onComplete: () => this.submitButton.setVisible(false)
            });
        }
    }

    private addSceneInputHandlers(): void {
        this.scene.input.on('dragstart', this.handleDragStart, this);
        this.scene.input.on('drag', this.handleDrag, this);
        this.scene.input.on('dragend', this.handleDragEnd, this);
        this.scene.input.on('dragenter', this.handleDragEnter, this);
        this.scene.input.on('dragleave', this.handleDragLeave, this);
        this.scene.input.on('drop', this.handleDrop, this);
    }

    private removeSceneInputHandlers(): void {
        this.scene.input.off('dragstart', this.handleDragStart, this);
        this.scene.input.off('drag', this.handleDrag, this);
        this.scene.input.off('dragend', this.handleDragEnd, this);
        this.scene.input.off('dragenter', this.handleDragEnter, this);
        this.scene.input.off('dragleave', this.handleDragLeave, this);
        this.scene.input.off('drop', this.handleDrop, this);
    }

    // Picking an item up does NOT free its dropzone: a player can lift an item to peek underneath and drop
    // it straight back without the layout moving. Only dropping it outside every dropzone (or onto a
    // different, empty one) frees its old dropzone - see handleDrop/handleDragEnd.
    private handleDragStart(pointer: Phaser.Input.Pointer, gameObject: any): void {
        if (!this.buttons.has(gameObject.getData('item'))) return;
        this.answerContainer.bringToTop(gameObject);
        this.scene.tweens.killTweensOf(gameObject); // e.g. still sliding into a dropzone
    }

    private handleDrag(pointer: Phaser.Input.Pointer, gameObject: any, dragX: number, dragY: number): void {
        gameObject.setPosition(dragX, dragY);
    }

    // A dropzone this item can go into: an empty one, or the one it already sits in
    private canDropInto(gameObject: any, dropzone: any): boolean {
        const dropped = dropzone.getData('dropped');
        return !dropped || dropped === gameObject.getData('item');
    }

    private handleDragEnter(pointer: Phaser.Input.Pointer, gameObject: any, dropzone: any): void {
        if (this.canDropInto(gameObject, dropzone)) dropzone.setHover(true);
    }

    private handleDragLeave(pointer: Phaser.Input.Pointer, gameObject: any, dropzone: any): void {
        dropzone.setHover(false);
    }

    // Only updates who sits where - handleDragEnd (which follows) does the moving
    private handleDrop(pointer: Phaser.Input.Pointer, gameObject: any, dropzone: any): void {
        dropzone.setHover(false);
        if (!this.canDropInto(gameObject, dropzone)) return; // occupied: the item goes back where it was

        const previous = this.dropzoneOf(gameObject);
        if (previous && previous !== dropzone) previous.setData('dropped', '');
        dropzone.setData('dropped', gameObject.getData('item'));
        gameObject.setData('dropzone', dropzone.getData('index'));
    }

    // dropped: false when released outside every dropzone - the only thing that takes an item out of one
    private handleDragEnd(pointer: Phaser.Input.Pointer, gameObject: any, dropped: boolean): void {
        if (!this.buttons.has(gameObject.getData('item'))) return;

        let dropzone = this.dropzoneOf(gameObject);
        if (!dropped && dropzone) {
            dropzone.setData('dropped', '');
            gameObject.setData('dropzone', null);
            dropzone = undefined;
        }

        // Into its dropzone, or back to its starting place
        if (dropzone) {
            this.tweenTo(gameObject, { x: dropzone.x, y: dropzone.y, scale: 1 });
        } else {
            this.tweenTo(gameObject, { x: gameObject.getData('OriginX'), y: gameObject.getData('OriginY'), scale: 1 });
        }
        this.updateSetPosition();
    }

    public destroy(fromScene?: boolean): void {
        if (this.scene) {
            this.removeSceneInputHandlers();
            this.buttons.forEach((button) => this.scene.tweens.killTweensOf(button));
            this.dropzones.forEach((dropzone) => this.scene.tweens.killTweensOf(dropzone));
            if (this.submitButton) this.scene.tweens.killTweensOf(this.submitButton);
        }
        super.destroy(fromScene);
    }
}
