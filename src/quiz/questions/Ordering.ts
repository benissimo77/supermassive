import { gsap } from "gsap";
import { BaseScene } from "src/BaseScene";
import { BaseQuestion } from "./BaseQuestion";
import { OrderMatchQuestionData } from "./QuestionTypes";
import { StyledButton } from "src/ui/StyledButton";
import { getMatchingItems, itemKey } from "./matchingItems";

/**
 * OrderingQuestion - Handles both 'ordering' and 'matching' question types for the Host Screen
 */
export default class OrderingQuestion extends BaseQuestion {

    protected buttons: Map<string, StyledButton> = new Map();
    // 'dropzone' style buttons (dashed outline), carrying their own label
    protected dropzones: Map<number, StyledButton> = new Map();
    protected items: string[] = [];
    protected labels: string[] = [];

    constructor(scene: BaseScene, questionData: OrderMatchQuestionData) {
        super(scene, questionData);
    }

    protected getAnswerUIWidth(): number {
        return 600;
    }

    /**
     * Create the specific content for ordering/matching questions
     * Creates all objects (buttons, dropzones, labels) but does NOT position them
     * Positioning happens in showAnswerContent()
     */
    protected createAnswerUI(): void {

        console.log('OrderingQuestion::createAnswerUI:', this.questionData);

        // Extract items and labels based on question type
        if (this.questionData.type === 'ordering') {
            const q: any = this.questionData;
            this.items = q.itemsShuffled || [];
            this.labels = (q.itemsShuffled || []).map(() => ''); // Empty labels for middle dropzones

            // For ordering questions, label first/last dropzones
            if ((this.questionData as any).extra) {
                this.labels[0] = (this.questionData as any).extra.startLabel || '';
                this.labels[this.labels.length - 1] = (this.questionData as any).extra.endLabel || '';
            }
        } else {
            // Matching, text only (with any images QuestionFactory picks ImageOrderingQuestion instead)
            const { left, right } = getMatchingItems(this.questionData);
            this.items = left.map(itemKey);
            this.labels = right.map((item) => item.text || '');
        }

        console.log('OrderingQuestion::createAnswerUI: Items:', this.items, 'Labels:', this.labels);

        // Create buttons (NO positioning yet)
        this.items.forEach((item: string, index: number) => {
            const button = new StyledButton(this.scene, { text: item });
            button.setData('index', index);
            button.setData('item', item);
            button.setData('dropzone', null);
            this.buttons.set(item, button);
            this.answerContainer.add(button);
        });

        // Create dropzones (NO positioning yet)
        this.labels.forEach((label: string, index: number) => {
            const dropzone = new StyledButton(this.scene, { text: label, style: 'dropzone' });
            dropzone.setData('dropped', '');
            dropzone.setData('index', index);
            this.dropzones.set(index, dropzone);
            this.answerContainer.add(dropzone);
        });
    }

    /**
     * Position all answer UI elements based on available height
     * Can be called multiple times (e.g., on resize)
     */

    protected showAnswerContent(answerHeight: number): void {

        const scaleFactor: number = this.scene.getUIScaleFactor();

        // Calculate layout
        // For this question type we likely need a lot of space so no padding
        let paddingHeight = 0;

        // Two columns (buttons left, dropzones right) side-by-side for host screen
        const numElements = this.items.length;
        const buttonSpace = answerHeight / numElements;

        const buttonHeight = 120 * scaleFactor;

        console.log('OrderingQuestion::showAnswerContent:', {
            scaleFactor,
            answerHeight,
            buttonSpace,
            buttonHeight
        });
        this.scene.socket?.emit('consolelog', `OrderingQuestion::showAnswerContent: ${JSON.stringify({
            scaleFactor,
            answerHeight,
            buttonSpace,
            buttonHeight
        })}`);

        // Position buttons
        this.buttons.forEach((button, item) => {
            const index = button.getData('index');

            const x = -480;
            const y = paddingHeight + index * buttonSpace + buttonSpace / 2;

            button.setButtonSize(800 * scaleFactor, 120 * scaleFactor);
            button.setPosition(x, this.scene.getY(y));
            button.setData('OriginX', x);
            button.setData('OriginY', this.scene.getY(y));
            button.setData('dropzone', null); // Reset dropzone data on display
        });

        // Position dropzones
        this.dropzones.forEach((dropzone, index) => {
            const x = 480;
            const y = paddingHeight + index * buttonSpace + buttonSpace / 2;

            dropzone.setButtonSize(800 * scaleFactor, 120 * scaleFactor);
            dropzone.setPosition(x, this.scene.getY(y));
            // Since display is getting completely reset ensure dropzone is in init state
            dropzone.setData('dropped', '');
            dropzone.setHover(false);
        });

        // One text size for items and dropzone labels: the smallest any needs (max two lines), never
        // above the standard 48
        StyledButton.uniformTextSize([...this.buttons.values(), ...this.dropzones.values()], 48 * scaleFactor);
    }

    /**
     * Animate buttons to correct dropzones (answer mode)
     */
    public createRevealAnswerTimeline(): gsap.core.Timeline {

        console.log("OrderingQuestion::createRevealAnswerTimeline:", this.questionData);
        const tl = gsap.timeline();

        this.buttons.forEach((button, item) => {
            this.answerContainer.bringToTop(button);

            const dropzoneIndex = this.questionData.answer.indexOf(item);
            if (dropzoneIndex !== -1) {
                const dropzone = this.dropzones.get(dropzoneIndex);
                if (dropzone) {
                    console.log('Animating button to dropzone:', item, dropzoneIndex);

                    // Slight tweak - for matching pairs don't place button directly over dropzone otherwise you can't read the dropzone label
                    let dropX = dropzone.x;
                    if (this.questionData.type === 'matching') {
                        dropX = button.x + 120;
                    }

                    tl.to(button, {
                        x: dropX,
                        y: dropzone.y,
                        duration: 0.3,
                        delay: dropzoneIndex * 0.2,
                        ease: 'power2.out',
                    }, 0);
                }
            }
        });

        return tl;
    }

    public destroy(): void {
        console.log('OrderingQuestion::destroy');
        this.buttons.clear();
        this.dropzones.clear();
        super.destroy();
    }

    // Host ordering/matching does not need interactive handlers itself — provide stubs
    protected makeInteractive(): void {
        // Intentionally empty; host display controlled externally
    }

    protected makeNonInteractive(): void {
        // Intentionally empty
    }
}