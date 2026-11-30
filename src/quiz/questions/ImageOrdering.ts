import { gsap } from "gsap";
import { BaseScene } from 'src/BaseScene';
import { ImageLabel, OrderMatchQuestionData } from "./QuestionTypes";
import OrderingQuestion from './Ordering';
import { StyledButton } from 'src/ui/StyledButton';
import { getMatchingItems, getOrderingItems, itemKey } from "./matchingItems";

const BUTTONWIDTH = 360;
const BUTTONHEIGHT = 360;
const BUTTONPADDING = 40;

export default class ImageOrderingQuestion extends OrderingQuestion {

    // Only used for Host image grid
    // this.dropzones is still used as in Ordering to store the dropzones (square 'dropzone' StyledButtons here)
    // this.items is still used to store the items and this.labels to store the dropzone labels
    protected buttons: Map<string, StyledButton> = new Map<string, StyledButton>();
    private leftItems: ImageLabel[] = [];

    constructor(scene: BaseScene, data: OrderMatchQuestionData) {
        super(scene, data);

        this.questionData = data as OrderMatchQuestionData;
    }

    public makeInteractive(): void {
        // Nothing needed here at the moment - Player will always use OrderingQuestion
    }
    public makeNonInteractive(): void {
        // Nothing needed here at the moment - Player will always use OrderingQuestion
    }

    protected async createAnswerUI(): Promise<void> {
        console.log('ImageOrdering::createAnswerUI (Host Mode)');

        // Items: { text, image } each, identified by itemKey() (what answers hold).
        // Dropzones: { text, image } each - for matching the right-hand items, in rightItems order (the
        // same order as questionData.answer and the players' answers, which the reveal relies on); for
        // ordering, empty apart from optional start/end labels.
        const { left: leftItems, right: dropzoneItems } = this.questionData.type === 'ordering'
            ? getOrderingItems(this.questionData)
            : getMatchingItems(this.questionData);
        this.leftItems = leftItems;
        this.items = leftItems.map(itemKey);
        this.labels = dropzoneItems.map((item) => item.text || '');

        leftItems.forEach((item, index) => {
            const key = itemKey(item);
            const button = new StyledButton(this.scene, { text: item.text, image: item.image, style: 'primary' });
            button.setData('index', index);
            button.setData('item', key);
            button.setData('dropzone', null);
            this.buttons.set(key, button);
            this.answerContainer.add(button);
        });

        // Dashed outline, colour from the 'dropzone' style
        dropzoneItems.forEach((item, index) => {
            const dropzone = new StyledButton(this.scene, { text: item.text, image: item.image, style: 'dropzone' });
            dropzone.setButtonSize(BUTTONWIDTH, BUTTONHEIGHT);
            dropzone.setData('index', index);
            this.dropzones.set(index, dropzone);
            this.answerContainer.add(dropzone);
        });
    }

    // Look up a left item from the key an answer holds
    private itemFromKey(key: string): ImageLabel {
        return this.leftItems.find((item) => itemKey(item) === key) || { text: key };
    }

    protected showAnswerContent(answerHeight: number): void {

        // Host Layout: Grid of Images
        // We adopt a more robust model to positioning of elements
        // Build around a fixed size (assuming 1920x1080) and then scale entire container to fit available space
        const cols = this.buttons.size > 2 ? 2 : this.buttons.size;
        const rows = Math.ceil(this.buttons.size / cols);

        // Calculate block bounds
        const gridWidth = (cols * BUTTONWIDTH) + ((cols - 1) * BUTTONPADDING);
        const gridHeight = (rows * BUTTONHEIGHT) + ((rows - 1) * BUTTONPADDING);

        // Matching: the targets ARE the question, so they must be visible while answering - a second grid,
        // laid out exactly like the items, to the right of it. (Ordering keeps its dropzones off-screen
        // until the reveal.)
        const isMatching = this.questionData.type === 'matching';
        const gridGap = 3 * BUTTONPADDING;
        const totalWidth = isMatching ? 2 * gridWidth + gridGap : gridWidth;
        const totalHeight = gridHeight;

        // Scale container to fit available height gracefully
        const availableHeight = this.scene.getY(answerHeight) - BUTTONPADDING;
        if (availableHeight > 0) {
            // Two grids side by side can be wider than the screen before they're too tall for it
            const fitScale = Math.min(availableHeight / totalHeight, (1920 - 2 * BUTTONPADDING) / totalWidth);
            this.answerContainer.setScale(fitScale);
        } else {
            this.answerContainer.setScale(1);
        }

        // X = 0 is center width for the container
        const offsetX = -totalWidth / 2;
        // Y = Top edge below question text
        const topY = BUTTONPADDING / 2;

        this.buttons.forEach((button, item) => {
            const index = button.getData('index');
            button.setButtonSize(BUTTONWIDTH, BUTTONHEIGHT);

            const col = index % cols;
            const row = Math.floor(index / cols);

            // center offsets
            const x = offsetX + (col * (BUTTONWIDTH + BUTTONPADDING)) + (BUTTONWIDTH / 2);
            const y = topY + (row * (BUTTONHEIGHT + BUTTONPADDING)) + (BUTTONHEIGHT / 2);

            button.setPosition(x, y);
        });

        // Matching: a grid matching the items' grid, to its right (see above). Ordering: a column off-screen
        // to the right, at the y positions the reveal uses, so they can simply slide on.
        this.dropzones.forEach((dropzone, index) => {
            if (isMatching) {
                const col = index % cols;
                const row = Math.floor(index / cols);
                dropzone.setPosition(
                    offsetX + gridWidth + gridGap + (col * (BUTTONWIDTH + BUTTONPADDING)) + (BUTTONWIDTH / 2),
                    topY + (row * (BUTTONHEIGHT + BUTTONPADDING)) + (BUTTONHEIGHT / 2)
                );
            } else {
                dropzone.setPosition(1920 * 2, this.revealColumnY(index));
            }
        });

        // One text size for every tile on both sides - the smallest any of them needs, and never bigger
        // than text on an image's panel, so text-only squares don't shout next to image tiles
        const tiles = [...this.buttons.values(), ...(this.dropzones.values() as Iterable<any>)] as StyledButton[];
        const labelled = tiles.filter((tile) => tile.hasLabel());
        const textSize = Math.min(StyledButton.squareTextHeight(BUTTONHEIGHT), ...labelled.map((tile) => tile.getTextSize()));
        labelled.forEach((tile) => tile.setTextSize(textSize));
    }

    // y of row `index` in the single column the reveal lines dropzones and answers up in
    private revealColumnY(index: number): number {
        return BUTTONPADDING / 2 + index * (BUTTONHEIGHT + BUTTONPADDING) + (BUTTONHEIGHT / 2);
    }

    public createRevealAnswerTimeline(): gsap.core.Timeline {

        // Instead of the traditional tweening to minimise question content we adopt a more radical approach
        // Move the answerContainer to y=0 - this slides the question off completely leaving the entire screen for the display
        // This question requires a lot of space so just clear it completely to have a nice clean slate
        //
        const tl = gsap.timeline();

        // Experiment with getting clever with timelines
        // We can add pauses into a timeline at key points and then play them via different means...
        // So we deregiater the global keypress handler and register our own local handler that plays the timeline
        this.scene.deregisterGlobalKeypressHandler();
        const localKeypressHandler = (event: KeyboardEvent) => {
            // Space or Enter to step through timeline, Escape to skip
            if (event.code === 'ArrowRight') {
                this.scene.socket.emit('host:response', { action: 'nextRevealStep' });
            }
        };
        this.scene.registerGlobalKeypressHandler(localKeypressHandler);

        // Listener for host events to trigger next reveal step
        this.scene.events.on('server:hostaction', (data: any) => {
            console.log('ImageOrderingQuestion:: Received server:hostaction:', data);
            if (data && data.action === 'nextRevealStep') {
                tl.play();
            }
        });

        tl.to(this.questionText, {
            y: this.scene.getY(-1080),
            duration: 1,
            ease: "power2.out"
        });

        this.answerContainer.y = 0;
        this.buttons.forEach((button, index) => {
            // tl.to(button, {
            //     x: -980 + BUTTONWIDTH / 2,
            //     y: "+=" + this.answerContainer.y,
            //     duration: 0.5,
            //     ease: "power2.out"
            // }, "<");
            button.setPosition(0, this.scene.getY(2160));
        });

        // Since we are now bringing on 4 more elements the scale of the answerContainer will likely need to change
        // So we tween this to make it smooth
        // newHeight is one whole padding (half at top, half at bottom) plus 4 buttons plus 3 gaps plus extra space for the player avatar right at the bottom
        const newHeight = this.buttons.size * (BUTTONHEIGHT + BUTTONPADDING) + 60;
        const newScale = Math.min(1, this.scene.getY(1080) / newHeight);

        tl.to(this.answerContainer, {
            scale: newScale,
            duration: 0.5,
            ease: "power2.out"
        }, "<");

        // One useful calculation: the vertical centre line of the dropzones, should appear on the right edge of the screen (minus padding) to allow players to stack to the left
        // answerContainer is at (960,0) but it is scaled so that the right edge of the screen is 960/newScale
        // One further tweak: adjust the X position based on the number of player responses
        // Ensures overall display remains balanced - every x coordinate below must be related to this number
        let dropzoneTargetX = 960 / newScale - BUTTONWIDTH / 2;

        if (this.questionData.responses && Object.keys(this.questionData.responses).length < 6) {
            dropzoneTargetX -= (6 - Object.keys(this.questionData.responses).length) * (BUTTONWIDTH + BUTTONPADDING) / 2;
        }
        // Never let dropzones go further left than vertical centre-line (x=0)
        dropzoneTargetX = Math.max(0, dropzoneTargetX);

        tl.addLabel('positionDropzones', '>+0.5');
        this.dropzones.forEach((dz, index) => {
            // (Matching dropzones come from a grid, so they move in y too)
            tl.to(dz, { x: dropzoneTargetX, y: this.revealColumnY(index), duration: 0.5, ease: "back.out" }, "positionDropzones");
        });

        // this.buttons.forEach((button, index) => {
        //     const dropzoneTargetY = BUTTONPADDING/2 + index * (BUTTONHEIGHT + BUTTONPADDING) + (BUTTONHEIGHT / 2);
        //     tl.to(button, { x: -dropzoneTargetX, y: dropzoneTargetY, duration: 0.5, ease: "bounce.out" }, "positionDropzones" );
        // });

        // BIG loop:
        // Display a player avatar for the players who responded
        // For each player - move their avatar to the left of the dropzones (stacked leftwards)
        // Then create new tiles for each of their answers aligned with the dropzones
        let playerIndex = 0;
        const playerAnswerButtons: StyledButton[][] = [];
        for (const [sessionID, playerAnswer] of (Object.entries((this.questionData as any).responses || {}) as any)) {

            const player = this.scene.getPlayerBySessionID(sessionID);
            if (player) {
                playerAnswerButtons[playerIndex] = [];
                tl.add( () => {
                    // In case they are part of the animatePlayer loop lets kill any tweens
                    this.scene.tweens.killTweensOf(player);
                    this.scene.reparentObject(player, this.answerContainer);
                    // Next line is an experiment - maybe should become part of reparentObject method
                    player.setScale(1 / this.answerContainer.scale);
                });
                tl.to(player, {
                    x: dropzoneTargetX - (BUTTONWIDTH + BUTTONPADDING) - playerIndex * (BUTTONWIDTH + BUTTONPADDING) - BUTTONWIDTH / 2 - 60,
                    y: this.scene.getY(1080) / newScale - 60,
                    scale: 1,
                    duration: 0.5,
                    ease: "power2.inout"
                });

                // And now another loop through the responses creating new tiles for the player answers and tweening these to the correct dropzones
                console.log('ImageOrderingQuestion::createRevealAnswerTimeline: Player responses:', this.questionData.responses);
                const playerAnswerList = playerAnswer.answer;
                console.log('Creating answer buttons for player', sessionID, 'with answers', playerAnswerList);
                // Loop through player answer in reverse order (bottom to top)
                for (let answerIndex = playerAnswerList.length - 1; answerIndex >= 0; answerIndex--) {
                    const playerAnswer = playerAnswerList[answerIndex];

                    // The answer holds the item's key - show the item's own text and image
                    const answerItem = this.itemFromKey(playerAnswer);
                    const button = new StyledButton(this.scene, { text: answerItem.text, image: answerItem.image, style: 'primary' });
                    const playerAnswerX = dropzoneTargetX - (BUTTONWIDTH + BUTTONPADDING) - playerIndex * (BUTTONWIDTH + BUTTONPADDING);
                    const playerAnswerY = BUTTONPADDING / 2 + answerIndex * (BUTTONHEIGHT + BUTTONPADDING) + (BUTTONHEIGHT / 2);
                    button.setButtonSize(BUTTONWIDTH, BUTTONHEIGHT);
                    button.setTextSize(Math.min(button.getTextSize(), StyledButton.squareTextHeight(BUTTONHEIGHT)));
                    this.answerContainer.add(button).sendToBack(button); // Ensure these new buttons are behind the player avatars
                    console.log('Adding player answer button for', playerAnswer, 'at index', answerIndex, 'positioning to', playerAnswerX, playerAnswerY);
                    button.setPosition(playerAnswerX, playerAnswerY);
                    button.setScale(0);
                    console.log('Caching playerAnswerButtons for playerIndex:', playerIndex, answerIndex, playerAnswerButtons[playerIndex]);
                    playerAnswerButtons[playerIndex][answerIndex] = button;
                    tl.to(button, { scale: 0.8, duration: 0.5, ease: "back.out" }, '>+0.2');
                }

                // All player answers displayed - increment playerIndex and loop through all responding players
                playerIndex++;
                tl.addPause();
            }
        }

        console.log('Caching finished, final playerAnswerButtons:', playerAnswerButtons);

        // Now we have to place the correct answers onto the dropzones and label each players answers with a checkmark or a crossmark... phew!
        tl.addLabel('answerReveal', '>+0.5');
        if (this.questionData.answer) {
            for (let answerIndex = this.questionData.answer.length - 1; answerIndex >= 0; answerIndex--) {
                const answerItem = this.questionData.answer[answerIndex];
                const button = this.buttons.get(answerItem);
                if (button) {
                    const buttonTargetX = dropzoneTargetX;
                    const buttonTargetY = BUTTONPADDING / 2 + answerIndex * (BUTTONHEIGHT + BUTTONPADDING) + (BUTTONHEIGHT / 2);
                    tl.add(() => {
                        button.setPosition(buttonTargetX, buttonTargetY);
                        button.setScale(0);
                        this.answerContainer.bringToTop(button);
                    });
                    tl.to(button, { scale: 1, duration: 0.5, ease: "power2.out" });

                    // Now we must loop through the players again adding a checkmark or a cross
                    playerIndex = 0;
                    for (const [sessionID, playerAnswer] of (Object.entries(((this.questionData as any).responses) || {}) as any)) {
                        const player = this.scene.getPlayerBySessionID(sessionID);
                        if (player) {
                            const playerAnswerList = playerAnswer.answer;
                            const isCorrect = playerAnswerList.indexOf(answerItem) === answerIndex;
                            const markKey = isCorrect ? 'checkmark' : 'crossmark';
                            const playerAnswerX = dropzoneTargetX - (BUTTONWIDTH + BUTTONPADDING) - playerIndex * (BUTTONWIDTH + BUTTONPADDING);
                            const playerAnswerY = BUTTONPADDING / 2 + answerIndex * (BUTTONHEIGHT + BUTTONPADDING) + (BUTTONHEIGHT / 2);
                            const mark = this.scene.add.image(playerAnswerX, playerAnswerY, markKey).setOrigin(0, 1).setScale(3).setAlpha(0);
                            this.answerContainer.add(mark);
                            tl.to( mark, { scale: 0.5, duration: 0.5, ease: "bounce.out" }, ">+0.2");
                            tl.to( mark, { alpha: 1, duration: 0.2 }, "<" );
                            tl.to( playerAnswerButtons[playerIndex][answerIndex], { alpha: isCorrect ? 1 : 0.4, duration: 0.5 }, "<" );
                            playerIndex++;
                        }
                    }
                }
            }
        }


        tl.add(() => {
            this.scene.deregisterGlobalKeypressHandler();
            (this.scene as any).registerDefaultKeypressHandler(); // Re-register default keypress handler to allow skipping through the rest of the timeline as normal
        });

        // this.imageButtonsArray.forEach((ib, index) => {
        //     // Find this image button in the array of answers and position the button to align with the relevant dropzone
        //     const answerIndex = this.questionData.items?.indexOf(index) ?? -1;
        //     tl.to(ib, { x: 1780, duration: 0.5, ease: "power2.out" }, 'positionButtons' );
        // });
        return tl;
    }

    public destroy(): void {
        console.log('ImageOrderingQuestion::destroy');
        // Clean up scene-level listeners BEFORE super.destroy() nullifies this.scene
        if (this.scene) {
            this.scene.events.off('server:hostaction');
            // Re-enable global keys in case we were destroyed before timeline completed
            this.scene.deregisterGlobalKeypressHandler();
            (this.scene as any).registerDefaultKeypressHandler();
        }
        super.destroy();
    }
}