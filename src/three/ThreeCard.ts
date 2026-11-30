import Phaser from 'phaser';
import gsap from 'gsap';
import { ThreeChip } from './ThreeChip';

export class ThreeCard extends Phaser.GameObjects.Container {

    private static readonly SIZE = 160;

    private id: number;
    private flipped: boolean = false;
    private frontTexture: string;
    private backTexture: string;
    private face: Phaser.GameObjects.Image;
    private selectionChip: ThreeChip;
    private selectionText: Phaser.GameObjects.Text;
    private selectionNumber: number = 0;

    constructor(scene: Phaser.Scene, x: number, y: number, backTexture: string, id: number) {
        super(scene, x, y);
        
        this.id = id;
        this.backTexture = backTexture;

        // 1. The card face, starting on the back texture. (This used to be a 3D Plane, which Phaser 4
        // no longer has - the flip is now a 2D squash-and-swap, see flip().)
        // TODO - make card size dynamic based on screen size - currently absolutely sized
        this.face = scene.add.image(0, 0, backTexture).setDisplaySize(ThreeCard.SIZE, ThreeCard.SIZE);
        this.add(this.face);

        // 2. Setup the Selection Badge (Container with circle and text)
        this.selectionChip = new ThreeChip(scene, 20, -20);
        this.selectionChip.setVisible(false);
        this.add(this.selectionChip);


        // 3. Enable Input on the Container
        // Containers do not have a default size, so we must set one for the hit area to work
        this.setSize(160, 160);
        this.setInteractive({ useHandCursor: true });
        
        // Add pointer events for visual feedback
        this.on('pointerover', () => {
            this.scene.tweens.add({
                targets: this,
                scale: 1.05,
                duration: 100
            });
        });

        this.on('pointerout', () => {
            this.scene.tweens.add({
                targets: this,
                scale: 1,
                duration: 100
            });
        });

        this.on('pointerdown', () => {
            console.log('ThreeCard pointerdown:', this.id);
            this.emit('card-clicked', this.id);
        });
        
        // Add to scene
        scene.add.existing(this);
    }

    public getIconType(): string {
        return this.frontTexture || '';
    }

    /**
     * Sets the selection order (1, 2, or 3) and displays it.
     */
    public setSelection(order: number | null): void {
        this.selectionNumber = order || 0;
        if (this.selectionNumber > 0) {
            this.selectionChip.setVisible(true);
            this.selectionChip.setSelection(this.selectionNumber);
        } else {
            this.selectionChip.setVisible(false);
            this.selectionChip.setSelection(0);
        }
    }

    public getSelection(): number {
        return this.selectionChip.getSelection();
    }

    /**
     * Flips the card: the face squashes to nothing, swaps texture and opens back up (a 2D flip).
     * @param frontTexture The icon to flip to.
     * @param showFront If true, shows the icon. If false, shows the back.
     * @param duration Duration of the flip animation in SECONDS (GSAP standard).
     * @returns A GSAP Timeline for the animation.
     */
    public flip(frontTexture: string, showFront: boolean, duration: number = 0.5): gsap.core.Timeline {

        // If a frontTexture is specified then use it, otherwise keep the current front texture
        if (frontTexture) this.frontTexture = frontTexture;

        // Hide selection badge immediately when a flip starts
        this.selectionChip.setVisible(false);

        // set flipped right away so that state is correct when used in master timeline
        this.flipped = showFront;
        const targetTexture = showFront ? this.frontTexture : this.backTexture;

        // CRITICAL BUGFIX: GSAP master timeline won't correctly play a nested child timeline
        // if the child timeline is explicitly instantiated with { paused: true } and then added to a parent.
        // The master timeline expects unpaused timeline objects because it manages the playhead!
        const tl = gsap.timeline();

        // 1. Subtle scale "pop"
        // Target the container itself (this) to scale up and down
        tl.to(this, {
            scale: 1.1,
            duration: duration * 0.5,
            ease: "quad.out"
        });

        tl.to(this, {
            scale: 1,
            duration: duration * 0.5,
            ease: "quad.in"
        });

        // 2. The flip (on the face): already showing that side - no flip, just the pop above
        if (this.face.texture.key === targetTexture) return tl;

        // Squash the width to nothing, swap the texture at the edge-on moment, then open back up.
        // (A proxy is tweened because the texture swap resets the image's scale.)
        const proxy = { width: 1 };
        const applyWidth = () => { this.face.setDisplaySize(Math.max(1, ThreeCard.SIZE * proxy.width), ThreeCard.SIZE); };
        tl.to(proxy, { width: 0, duration: duration / 2, ease: "quad.in", onUpdate: applyWidth }, 0);
        tl.call(() => { this.face.setTexture(targetTexture); applyWidth(); }, [], duration / 2);
        tl.to(proxy, { width: 1, duration: duration / 2, ease: "quad.out", onUpdate: applyWidth }, duration / 2);

        return tl;
    }

    public isFlipped(): boolean {
        return this.flipped;
    }
}
