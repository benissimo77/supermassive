    import { BaseScene } from "src/BaseScene";
import { PlayerBaseQuestion } from "./PlayerBaseQuestion";
import { NumberQuestionData } from "./QuestionTypes";

export default class PlayerNumberQuestion extends PlayerBaseQuestion {

    private htmlInput: HTMLInputElement;
    private htmlSubmitButton: HTMLButtonElement;

    constructor(scene: BaseScene, questionData: NumberQuestionData) {
        super(scene, questionData);
    }

    protected createAnswerUI(): void {
        console.log('PlayerNumberQuestion::createAnswerUI (NATIVE HTML BYPASS)');

        const scaleFactor = this.scene.getUIScaleFactor() || 1;

        // Create a root UI layer if it doesn't exist, completely outside Phaser's canvas and DOM manager
        let uiLayer = document.getElementById('native-ui-layer');
        if (!uiLayer) {
            uiLayer = document.createElement('div');
            uiLayer.id = 'native-ui-layer';
            Object.assign(uiLayer.style, {
                position: 'fixed',
                top: '0',
                left: '0',
                width: '100%',
                height: '100%',
                pointerEvents: 'none', // Let touches pass through to Phaser canvas by default
                zIndex: '9999' // Topmost layer
            });
            document.body.appendChild(uiLayer);
        }

        // Bypassing Phaser DOM element layer entirely just for text input fields.
        this.htmlInput = document.createElement('input');
        // 'text' type with inputmode='numeric' and pattern='[0-9]*' is perfectly optimal
        // for popping a mobile numeric keypad without invoking the native annoying up/down scrollers of type='number'
        this.htmlInput.type = 'text'; 
        this.htmlInput.maxLength = 12;
        this.htmlInput.inputMode = 'decimal';
        this.htmlInput.pattern = '[0-9\\.\\-]*';
        this.htmlInput.id = 'nativeAnswerInput';
        this.htmlInput.placeholder = 'Enter number...';
        this.htmlInput.autocomplete = 'off';
        
        // Positioned (top/left/transform) from answerContainer's actual on-screen rect in
        // showAnswerContent below (ground rule 4) - this bypasses Phaser's scene graph entirely
        // (a raw DOM element, not even a Phaser DOMElement), so it needs its own CSS-px
        // positioning logic rather than container math. Trade-off: on-screen mobile keyboards
        // can still cover this while typing - accepted for now, revisit if it's a real problem.
        Object.assign(this.htmlInput.style, {
            position: 'fixed',
            // border-box so the declared height/width above already include padding/border -
            // without it, the real rendered box is 28px taller than showAnswerContent's math
            // assumes (10px padding + 4px border on each side), which was squashing this into
            // the submit button below it.
            boxSizing: 'border-box',
            width: '80vw',
            maxWidth: '600px',
            height: '60px',
            fontSize: '24px', // Responsive text
            textAlign: 'center',
            borderRadius: '15px',
            border: '4px solid rgb(255, 215, 0)', // Gold outline
            padding: '10px',
            backgroundColor: '#002266', // Navy blue
            color: '#fff',
            boxShadow: 'inset 0 0 10px #000, 0 0 8px rgba(255, 215, 0, 0.5)',
            fontFamily: '"Titan One", Arial',
            pointerEvents: 'auto', // Catch touches!
            userSelect: 'auto', // Override body's user-select: none
            WebkitUserSelect: 'auto', // Crucial for iOS Safari!!!
            touchAction: 'auto', // Reverse canvas touch-action: none so keyboard works
            transition: 'transform 0.8s cubic-bezier(0.68, -0.55, 0.27, 1.55)', // Smooth animations
            opacity: '1'
        });
        
        // This hints the mobile keyboard to visually change "Return" to "Send" or "Go"
        this.htmlInput.setAttribute('enterkeyhint', 'send');

        uiLayer.appendChild(this.htmlInput);

        // --- ISOLATE FROM PHASER ---
        // Stop the events from bubbling down to document body where Phaser stops them
        const stopProp = (e: Event) => {
            // ONLY stop propagation so Phaser doesn't catch it and run preventDefault.
            // DO NOT call preventDefault yourself.
            // DO NOT call focus() programmatically here, let the browser do it naturally.
            e.stopPropagation();
        };

        this.htmlInput.addEventListener('touchstart', stopProp, { passive: false });
        this.htmlInput.addEventListener('touchend', stopProp, { passive: false });
        this.htmlInput.addEventListener('touchmove', stopProp, { passive: false });
        this.htmlInput.addEventListener('mousedown', stopProp);
        this.htmlInput.addEventListener('mouseup', stopProp);
        this.htmlInput.addEventListener('click', stopProp);

        // Submit via "Enter" key on mobile/desktop keyboard
        this.htmlInput.addEventListener('keydown', (e: KeyboardEvent) => {
            // Isolate every keystroke from Phaser's global keyboard shortcuts (e.g. a host
            // scene's reserved hotkeys) while typing here - same isolation already applied
            // unconditionally to every touch/mouse listener above, just completed for keydown.
            e.stopPropagation();

            if (e.key === 'Enter') {
                e.preventDefault();
                this.handleSubmit();
            }

            // Allow digits, dot, comma (EU decimal), minus, and control keys
            if (!/^[0-9\.\-\,]$/.test(e.key) && 
                !['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'].includes(e.key)) {
                e.preventDefault();
            }
        });

        // Add a perfectly styled HTML submit button to replace the Phaser one
        this.htmlSubmitButton = document.createElement('button');
        this.htmlSubmitButton.innerText = 'SUBMIT';
        Object.assign(this.htmlSubmitButton.style, {
            position: 'fixed',
            boxSizing: 'border-box', // see htmlInput's style comment above
            width: '200px',
            height: '45px',
            fontSize: '18px',
            textAlign: 'center',
            borderRadius: '15px',
            border: '2px solid rgb(230, 150, 20)', // Softer, matte orange-gold to match Phaser button body
            backgroundColor: '#002266', // Navy blue
            color: '#fff',
            fontFamily: '"Titan One", Arial',
            pointerEvents: 'auto',
            cursor: 'pointer',
            transition: 'transform 0.8s cubic-bezier(0.68, -0.55, 0.27, 1.55)', // Smooth animations
            boxShadow: '0 4px 6px rgba(0,0,0,0.5)',
            userSelect: 'none',
            WebkitUserSelect: 'none'
        });

        // Stop propagation so Phaser doesn't eat the taps
        this.htmlSubmitButton.addEventListener('touchstart', stopProp, { passive: false });
        this.htmlSubmitButton.addEventListener('touchend', stopProp, { passive: false });
        this.htmlSubmitButton.addEventListener('mousedown', stopProp);
        this.htmlSubmitButton.addEventListener('mouseup', stopProp);
        this.htmlSubmitButton.addEventListener('click', stopProp);

        uiLayer.appendChild(this.htmlSubmitButton);

        this.makeInteractive();
    }

    protected showAnswerContent(answerHeight: number): void {
        // Prevent layout shifts while typing
        if (document.activeElement === this.htmlInput) {
            return;
        }

        // Position both elements from answerContainer's actual on-screen CSS-px rect (ground
        // rule 4) rather than assuming they own the whole viewport - correct whether this is a
        // full player screen, a host-shared slot, or a solo delegate slot. Anchored near the
        // bottom of the SLOT (not the viewport), preserving the original "tucked above the
        // keyboard" intent.
        const rect = this.scene.getContainerScreenRect(this.answerContainer, 1920, this.scene.getY(answerHeight));
        const centerX = rect.left + rect.width / 2;
        const margin = 20;
        const buttonHeight = 45;
        const inputHeight = 60;
        const gapBetweenInputAndButton = 20;

        const buttonTop = rect.top + rect.height - margin - buttonHeight;
        const inputTop = buttonTop - gapBetweenInputAndButton - inputHeight;

        Object.assign(this.htmlInput.style, {
            left: `${centerX}px`,
            top: `${inputTop}px`,
            transform: 'translate(-50%, 0)'
        });
        Object.assign(this.htmlSubmitButton.style, {
            left: `${centerX}px`,
            top: `${buttonTop}px`,
            transform: 'translate(-50%, 0)'
        });
    }

    protected makeInteractive(): void {
        this.htmlSubmitButton.addEventListener('click', () => {
            this.handleSubmit();
        });
        
        // Ensure touch interfaces don't delay the tap
        this.htmlSubmitButton.addEventListener('touchend', (e) => {
            e.preventDefault(); // Fast fluid click
            this.handleSubmit();
        });
    }

    private handleSubmit(): void {
        if (!this.htmlInput) return;
        
        let val = this.htmlInput.value.trim();
        console.log('PlayerNumberQuestion submitting:', val);

        // Normalize European commas to standard decimal periods for Math conversion
        val = val.replace(/,/g, '.');
        
        if (val !== "" && !isNaN(Number(val))) {
            this.makeNonInteractive();
            // Retract the keyboard immediately
            this.htmlInput.blur();
            
            // Submit immediately so host updates instantly
            this.submitAnswer(val); 

            // 2) Wait for keyboard to vanish (approx 400ms), then Input Field glides off the
            // BOTTOM (matching the bottom anchor above)
            this.scene.time.delayedCall(800, () => {
                if (this.htmlInput) {
                    this.htmlInput.style.transform = 'translate(-50%, 100vh)';
                }
                if (this.htmlSubmitButton) {
                    this.htmlSubmitButton.style.transform = 'translate(-50%, 100vh)';
                }
            });

            // The DOM elements handle their own dismissal above - this drives the scene's
            // "submitted" notification (see PlayerBaseQuestion.playSubmitAnimation) on a
            // matching timescale (800ms dismissal delay + ~800ms CSS slide-out).
            this.playSubmitAnimation(1.5);
        }
    }

    protected makeNonInteractive(): void {
        if (this.htmlInput) {
            this.htmlInput.disabled = true;
            this.htmlInput.style.pointerEvents = 'none';
            // Provide visual cue it's locked, but don't grey it out completely
            this.htmlInput.style.border = '4px solid #00ff00'; // Green lock-in outline
        }
        if (this.htmlSubmitButton) {
            this.htmlSubmitButton.disabled = true;
            this.htmlSubmitButton.style.pointerEvents = 'none';
        }
    }

    // The input/button are raw DOM elements outside Phaser's display list entirely (see
    // createAnswerUI), so the inherited Container.setVisible() has no effect on them - override
    // it here so the scene hiding this question (e.g. on server:endquestion) actually hides them.
    public setVisible(value: boolean): this {
        super.setVisible(value);
        if (this.htmlInput) {
            this.htmlInput.style.display = value ? '' : 'none';
        }
        if (this.htmlSubmitButton) {
            this.htmlSubmitButton.style.display = value ? '' : 'none';
        }
        return this;
    }

    public destroy(fromScene?: boolean): void {
        if (this.htmlInput && this.htmlInput.parentNode) {
            this.htmlInput.parentNode.removeChild(this.htmlInput);
        }

        if (this.htmlSubmitButton && this.htmlSubmitButton.parentNode) {
            this.htmlSubmitButton.parentNode.removeChild(this.htmlSubmitButton);
        }
        
        let uiLayer = document.getElementById('native-ui-layer');
        if (uiLayer && uiLayer.childNodes.length === 0) {
            uiLayer.parentNode?.removeChild(uiLayer);
        }

        super.destroy(fromScene);
    }
}
