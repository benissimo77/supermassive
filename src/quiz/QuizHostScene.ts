import gsap from 'gsap';

declare const __DEV__: boolean;

import { BaseScene } from "src/BaseScene";
import { SocketDebugger } from "src/utils/SocketDebugger";
import { QuizMap, QuizMapData } from "./QuizMap";

import { QuestionFactory } from "./questions/QuestionFactory";
import { BaseQuestion } from "./questions/BaseQuestion";
import { Racetrack } from "./Racetrack";
import { PlayerConfig, PhaserPlayerState, PhaserPlayer } from './PhaserPlayer';
import { YouTubePlayerUI } from './YouTubePlayerUI';

import { GlobalNavbar } from 'src/ui/GlobalNavbar';
import { SoundSettingsPanel } from 'src/ui/SoundSettingsPanel';
import { BeatManager } from 'src/utils/BeatManager';
import { GameObjects } from 'phaser';
import { LobbyHUD } from 'src/ui/LobbyHUD';
import { preloadSharedHostAssets } from 'src/utils/sharedHostAssets';
import { ConnectionLED } from 'src/ui/ConnectionLED';

export class QuizHostScene extends BaseScene {

    static readonly KEY = 'QuizHostScene';

    public players: Map<string, PhaserPlayer> = new Map();

    private socketDebugger: SocketDebugger;
    private beatManager: BeatManager;

    private currentQuestion: BaseQuestion | null = null;
    private currentRoundNumber: number = 0;
    private currentQuestionNumber: number = 0;
    private quizMap: QuizMap;
    private playerAnswers: Map<string, any> = new Map();
    private questionFactory: QuestionFactory;

    // UI elements
    private timerBar: Phaser.GameObjects.Graphics;
    private timerText: Phaser.GameObjects.Text;
    private globalNavbar: GlobalNavbar;
    private soundSettings: SoundSettingsPanel;

    private streamCue: Phaser.GameObjects.Graphics;

    // Containers - created once in order to set the ordering
    private playerContainer: Phaser.GameObjects.Container;
    private questionContainer: Phaser.GameObjects.Container;

    // For key press handling
    private lastKeyTime: number = 0;

    // Racetrack for animating scores
    private racetrack: Racetrack;

    private spotlights: Phaser.GameObjects.Graphics[] = [];
    private podiums: Phaser.GameObjects.Graphics[] = [];

    private background: Phaser.GameObjects.Image;
    private backgroundOverlay: Phaser.GameObjects.Graphics;

    private instructionState: 'hidden' | 'minimized' | 'maximized' = 'maximized';
    private lobbyHUD: LobbyHUD | null = null;

    // State sync (see applySync): which server screen we are currently showing (server stamps screenKey
    // into every screen event), and who has answered the current question - kept per question so pops
    // can be (re)applied once the question's own setup has finished, since that setup resets every avatar.
    private lastScreenKey: string | null = null;
    private connectionLED: ConnectionLED | null = null;
    private answeredKey: string = '';
    private answeredSet: Set<string> = new Set();
    private questionReady: boolean = false;

    // Add this constructor to set the scene key
    constructor() {
        super(QuizHostScene.KEY);
    }

    init(): void {
        super.init();

        console.log('QuizHostScene:: init.');

        // for host the TYPE will be 'host' or 'solo'
        this.TYPE = 'host';
        this.playerAnswers = new Map();
        this.questionFactory = new QuestionFactory(this);

    }

    preload(): void {
        super.preload();

        // Assets shared identically with ThreeHostScene (backgrounds, common buttons/marks, shared SFX, font)
        preloadSharedHostAssets(this);

        // Player UI assets
        // (playernamepanel is shared - see preloadSharedHostAssets)

        // YouTube player buttons
        this.load.image('player-play', '/assets/img/YouTubePlayerButtons_90px_0002_play.png');
        this.load.image('player-pause', '/assets/img/YouTubePlayerButtons_90px_0001_pause.png');
        this.load.image('player-replay', '/assets/img/YouTubePlayerButtons_90px_0000_replay.png');

        // Crosshair for drag-and-drop
        this.load.image('crosshair', '/img/crosshair40.png');

        // Audio assets - theme music
        this.load.audio('quiz-race', '/assets/audio/quiz/music/1-01 Title.m4a');
        this.load.audio('quiz-end', '/assets/audio/quiz/music/2-10 Koopa Cape (Final Lap).m4a');

        // Audio - voice
        // this.load.audio('quiz-voice-intro', '/assets/audio/quiz/music/quiz-intro-Gabriella.mp3');

        // Audio SFX
        this.load.audio('answer-correct', '/assets/audio/quiz/fx/320655__rhodesmas__level-up-01.wav');
        this.load.audio('answer-incorrect', '/assets/audio/quiz/fx/150879__nenadsimic__jazzy-chords.wav');
        this.load.audio('button-click', '/assets/audio/quiz/fx/114187__edgardedition__thud17.wav');
        this.load.audio('submit-answer', '/assets/audio/quiz/fx/585256__lesaucisson__swoosh-2.mp3');
        this.load.audio('crowd-cheer', '/assets/audio/quiz/fx/crowd-cheering-314920.mp3');

    }

    create(): void {

        super.create();
        this.beatManager = new BeatManager();

        if (this.rexUI) {
            // Create your UI components
            console.log('Rex UI Plugin loaded successfully');
        } else {
            console.error('Rex UI Plugin not loaded properly');
        }

        // Create background
        this.background = this.add.image(0, 0, 'quiz-background').setOrigin(0, 0);
        this.background.setDisplaySize(1920, this.getY(1080));
        this.backgroundContainer.add(this.background);

        // Overlay to darken the background
        this.backgroundOverlay = this.add.graphics();
        this.backgroundOverlay.fillStyle(0x000000, 0.7);
        this.backgroundOverlay.fillRect(0, 0, 1920, this.getY(1080));
        this.backgroundContainer.add(this.backgroundOverlay);

        // Register global keypress handler for host controls (next question, previous question, toggle instructions, etc.)
        // Called via a separate function to allow question classes to restore it after they've finished using their own key handlers
        this.registerDefaultKeypressHandler();

        // Create score racetrack but begin with it off-screen
        // TODO: factor this out into its own SCENE
        this.racetrack = new Racetrack(
            this,
            1920,
            this.getY(600)
        );
        this.racetrack.setPosition(0, this.getY(1200));
        this.add.existing(this.racetrack);
        this.topContainer.add(this.racetrack);
        this.racetrack.flyOut().play();

        this.quizMap = new QuizMap(this, this.getY(20), this.getY(240));
        this.add.existing(this.quizMap);
        this.topContainer.add(this.quizMap);

        // Create the containers for all UI elements (eg round intro)
        // Note: these are added to the 'base' containers set up in BaseScene: background, UI, main, top, overlay
        this.playerContainer = this.add.container(0, 0);
        this.questionContainer = this.add.container(0, 0);
        this.mainContainer.add(this.playerContainer);
        this.mainContainer.add(this.questionContainer);

        // Start background music - this works
        // this.soundManager.playMusic('quiz-intro-music', { fadeIn: 2000 });

        // Only create the debugger in debug mode
        const debugMode = __DEV__;
        if (debugMode) {
            this.socketDebugger = new SocketDebugger(this, this.socket);
        }

        // Global navbar - this should go in some kind of global host scene so its available to all host scenes
        this.globalNavbar = new GlobalNavbar(this);
        this.add.existing(this.globalNavbar);

        // Add a settings button to open the panel
        this.soundSettings = new SoundSettingsPanel(this);
        this.add.existing(this.soundSettings);

        this.globalNavbar.addIcon('audio-settings', () => {
            console.log('Settings icon clicked');
            this.soundSettings.toggle();
        });

        // Connection status light, top-right corner (positioned in render)
        this.connectionLED = new ConnectionLED(this, this.socket, 9);
        this.add.existing(this.connectionLED);
        this.topContainer.add(this.connectionLED);

        // Ensure initial layout is correct before starting bootstrap
        this.render();

        // Create a simple white pixel for particles/confetti
        // Using a 2x2 white texture to ensure it's visible and tintable
        const graphics = this.make.graphics({ x: 0, y: 0 });
        graphics.fillStyle(0xffffff, 1);
        graphics.fillRect(0, 0, 2, 2);
        graphics.generateTexture('white-pixel', 2, 2);

        // Create a star texture for player FX
        graphics.clear();
        graphics.fillStyle(0xffffff, 1);
        const starPoints = 5;
        const outerRadius = 10;
        const innerRadius = 4;
        graphics.beginPath();
        for (let i = 0; i < starPoints * 2; i++) {
            const angle = (i * Math.PI) / starPoints - Math.PI / 2;
            const radius = i % 2 === 0 ? outerRadius : innerRadius;
            const x = 10 + Math.cos(angle) * radius;
            const y = 10 + Math.sin(angle) * radius;
            if (i === 0) graphics.moveTo(x, y);
            else graphics.lineTo(x, y);
        }
        graphics.closePath();
        graphics.fillPath();
        graphics.generateTexture('star-particle', 20, 20);

        // Setup socket listeners
        this.setupSocketListeners();

        // CONSOLIDATED BOOTSTRAP:
        // We trigger a single `host:ready` handshake.
        // Host passes device info for storage on the server
        // Server extracts the desired game parameters (q / s / gameType) from URL
        // Server responds with game data so host can initialize and show waiting state
        console.log('QuizHostScene:: Starting consolidated bootstrap...');
        this.socket?.emit('consolelog', 'QuizHostScene:: Starting consolidated bootstrap...');

        // 1. Single unified host:ready handshake returns:
        // roomID (needed to generate the room QR code)
        // game metadata (title, description, quizMap) - displayed while waiting to start
        this.socket.emit('host:ready', {}, (readyResponse: any) => {
            console.log('QuizHostScene:: host:ready ack received:', readyResponse);
            this.socket?.emit('consolelog', `QuizHostScene:: host:ready ack received: ${JSON.stringify(readyResponse)}`);
            
            if (readyResponse && readyResponse.success && readyResponse.roomID) {
                this.roomID = readyResponse.roomID;

                if (readyResponse.resumed) {
                    // Game already running (host page was refreshed) - skip the lobby; the server:sync
                    // that follows this ack redraws the current screen
                    this.resumeGame(readyResponse);
                } else {
                    // Show rich lobby waiting sequence immediately using returning consolidated data
                    // (lobbyHUD.showInstructionPanel() loads the QR image itself, no separate load step needed here)
                    this.waitingToStart(readyResponse);
                }
            } else {
                console.error('QuizHostScene:: Consolidated bootstrap failed:', readyResponse);
                this.socket?.emit('consolelog', `QuizHostScene:: Consolidated bootstrap failed: ${readyResponse ? readyResponse.error : 'Unknown'}`);
            }
        });
    }

    update(time: number, delta: number): void {
        this.beatManager.update();
        this.lobbyHUD?.updateHUDTimerGraphics();
    }

    // resumeGame - host page reloaded mid-game: no lobby, just the persistent chrome; the server:sync
    // sent straight after the host:ready ack replays the current screen (see applySync)
    private resumeGame(data: any): void {
        console.log('QuizHostScene:: resuming game in progress:', data.title);
        this.isSolo = !!data.isSolo;
        if (data.quizMap && this.quizMap) {
            this.quizMap.setMapData(data.quizMap);
        }
        if (data.isSolo) {
            const nextButton = this.createSimpleButton(1800, this.getY(60), 'NEXT ▶');
            this.topContainer.add(nextButton);
        }
    }

    // requestSync - ask the server for the full current state (after a reconnect). Retries a couple of
    // times if the request itself is lost, since this is what repairs everything missed while offline.
    private requestSync(attempt: number = 1): void {
        this.socket.timeout(3000).emit('client:sync', {}, (err: any, sync: any) => {
            if (err) {
                if (attempt < 3) this.requestSync(attempt + 1);
                return;
            }
            this.applySync(sync);
        });
    }

    // applySync - make this host screen match the server's state. Safe to call any number of times.
    private applySync(sync: any): void {
        if (!sync) return;
        console.log('QuizHostScene:: applySync:', sync);

        // 1. Players: create any avatar we never heard about, and match everyone's connected state
        (sync.players || []).forEach((playerConfig: PlayerConfig) => {
            this.handlePlayerConnect(playerConfig);
            let player = this.getPlayerBySessionID(playerConfig.sessionID);
            const isNew = !player;
            if (isNew) {
                player = this.addPlayer(playerConfig);
            }
            if (playerConfig.connected && !player.isConnected()) {
                player.connect();
            } else if (!playerConfig.connected && (isNew || player.isConnected())) {
                player.disconnect();
            }
        });
        this.lobbyHUD?.updatePlayerCount(this.getPlayerConfigsAsArray().filter(p => p.connected).length);

        // 2. Screen: if the server has moved on to a screen we never received, replay it through the
        //    normal event handler (exactly as if the event had just arrived)
        if (sync.screen && sync.screen.key !== this.lastScreenKey) {
            this.lastScreenKey = sync.screen.key;
            const screen = sync.screen;
            const replay = () => {
                console.log('QuizHostScene:: applySync replaying screen:', screen.event, screen.key);
                this.socket.listeners(screen.event).forEach((handler: any) => handler(screen.data));
            };
            // After a page refresh every avatar was only just created and is still loading its image
            // (PhaserPlayer finishes building itself on the loader's 'complete') - screens that animate
            // the avatars (racetrack, podium) need them fully built, so wait for that first
            if (this.load.isLoading()) {
                this.load.once(Phaser.Loader.Events.COMPLETE, replay);
            } else {
                replay();
            }
        }

        // 3. Answers: pop every avatar that has answered (including any whose questionanswered we missed)
        if (sync.state === 'COLLECT_ANSWERS') {
            this.noteAnswered(`${sync.roundNumber}:${sync.questionNumber}`, sync.answered || [], false);
        }
    }

    // noteAnswered - record answers for a question; pop them now if the question is fully set up,
    // otherwise they are popped at the end of the server:question handler
    private noteAnswered(key: string, sessionIDs: string[], playSound: boolean): void {
        if (key !== this.answeredKey) {
            this.answeredKey = key;
            this.answeredSet = new Set();
        }
        sessionIDs.forEach(sessionID => this.answeredSet.add(sessionID));
        if (this.questionReady) {
            sessionIDs.forEach(sessionID => this.popPlayer(sessionID, playSound));
        }
    }

    // popPlayer - the "answer received" animation: avatar pops up from the bottom and floats free
    private popPlayer(sessionID: string, playSound: boolean): void {
        const player: PhaserPlayer = this.getPlayerBySessionID(sessionID);
        if (!player) return;
        // Already popped (eg a sync repeating an answer we already showed)
        const state = player.getPlayerState();
        if (state === PhaserPlayerState.ANSWERED || state === PhaserPlayerState.FLOATING) return;

        player.setPlayerState(PhaserPlayerState.ANSWERED);
        this.tweens.killTweensOf(player);
        if (playSound) {
            this.soundManager.playFX('question-answered', 0.3);
        }
        this.tweens.add({
            targets: player,
            y: this.getY(880),
            duration: 500,
            ease: 'Back.InOut',
            onComplete: () => {
                player.setPlayerState(PhaserPlayerState.FLOATING);
                this.animatePlayer(player);
            }
        });
    }

    private waitingToStart(data: any): void {
        console.log('QuizHostScene:: Initializing Lobby Phase:', data.title);

        // Sets BaseScene's existing isSolo flag - read by BaseQuestion.ts to compose the
        // real interactive Player-side question class into this screen's answer area
        // instead of building its own non-interactive one.
        this.isSolo = !!data.isSolo;

        // Start lobby music
        // this.soundManager.playMusic('quiz-music-intro', { volume: 0.5 });
        const music = this.soundManager.getCurrentMusicTrack();
        if (music && music.sound) {
            // "modern-beat-jingle-intro" sounds like ~128 BPM
            this.beatManager.start(music.sound, 128);
        } else {
            // TEST: stream lobby music via YouTube iframe
            // Start music at a random point within 2 hours (t=random between 0 and 120*60 seconds)
            const startTime = Math.floor(Math.random() * 120 * 60); // random start time in seconds
            const LOBBY_MUSIC_URL = 'https://www.youtube.com/watch?v=7j4WQ5qOBZY&t=' + startTime;
            YouTubePlayerUI.getInstance(this).loadVideo(LOBBY_MUSIC_URL);
        }

        // Update Quiz Map if provided
        if (data.quizMap && this.quizMap) {
            this.quizMap.setMapData(data.quizMap);
            this.quizMap.updatePosition(0, 0, 'LOBBY');
        }

        // Show the waiting-room HUD (title, player count, countdown, join/QR instructions) -
        // none of that makes sense in solo mode, where nobody else is going to join.
        if (data.isSolo) {
            // Solo mode has no second human to drive the keyboard, so give the player an
            // on-screen equivalent of a real host's ArrowRight keypress - createSimpleButton
            // already does exactly that (see its pointerdown handler). Pinned to the top-right
            // corner (not bottom-right) since it's persistent chrome for the whole solo session,
            // and every question type's SUBMIT button also lands bottom-right (ground rule 3) -
            // the top-right corner stays clear across every question type.
            const nextButton = this.createSimpleButton(1800, this.getY(60), 'NEXT ▶');
            this.topContainer.add(nextButton);

            // LobbyHUD normally carries the only on-screen title - skip it here and the quiz
            // title/description go missing entirely during this brief waiting phase. Lives in
            // topContainer alongside the NEXT button for the same clearUI()-survives reason, and
            // is hidden at the same moment lobbyHUD is (see showOpeningCredits()) since the real
            // opening credits sequence takes over from here.
            const titleConfig = Object.assign({}, this.labelConfig, {
                fontSize: this.getY(80),
                strokeThickness: 6,
                wordWrap: { width: 1400, useAdvancedWrap: true }
            });
            const soloTitle = this.add.text(960, this.getY(180), data.title, titleConfig).setOrigin(0.5);
            const descriptionConfig = Object.assign({}, this.labelConfig, {
                fontSize: this.getY(40),
                strokeThickness: 3,
                wordWrap: { width: 1600, useAdvancedWrap: true }
            });
            const cleanDescription = (data.description || '').replace(/<\/?[^>]+(>|$)/g, "");
            const soloDescription = this.add.text(960, this.getY(300), cleanDescription, descriptionConfig).setOrigin(0.5, 0);
            this.UIContainer.add([soloTitle, soloDescription]);
        } else {
            this.lobbyHUD = new LobbyHUD(this, 0, 0, data.title, this.roomID);
            this.topContainer.add(this.lobbyHUD);
            this.lobbyHUD.showInstructionPanel(this.instructionState);
            this.lobbyHUD.updatePlayerCount(this.getPlayerConfigsAsArray().filter(p => p.connected).length);
        }
    }


    private setupSocketListeners(): void {

        // Player connect/disconnect - these are caught by BaseScene but quiz can also take action
        // BaseScene handles the storage/maintenance of playerConfigs - game decides their own visuals
        this.registerSocketListener('playerconnect', (playerConfig: PlayerConfig) => {
            console.log('QuizHostScene:: playerconnect :', { playerConfigs: this.getPlayerConfigsAsArray() });
            const player: PhaserPlayer = this.getPlayerBySessionID(playerConfig.sessionID);
            if (player) {
                player.connect();
            } else {
                this.addPlayer(playerConfig);
            }

            // Refresh HUD player count
            this.lobbyHUD?.updatePlayerCount(this.getPlayerConfigsAsArray().filter(p => p.connected).length);
        });

        // When player disconnects don't remove from list as they might re-join
        // They simply become 'dormant' and won't receive questions - but if they re-join they will be right back where they left off
        this.registerSocketListener('playerdisconnect', (sessionID: string) => {
            console.log('QuizHostScene:: playerdisconnect:', sessionID);
            const player: PhaserPlayer = this.getPlayerBySessionID(sessionID);
            if (player) {
                player.disconnect();
            } else {
                console.warn(`Player with session ID ${sessionID} not found.`);
            }

            // Update HUD
            this.lobbyHUD?.updatePlayerCount(this.getPlayerConfigsAsArray().filter(p => p.connected).length);
        });

        this.registerSocketListener('server:players', (playerConfigs: PlayerConfig[]) => {
            console.log('QuizHostScene:: server:players:', playerConfigs);

            // A player can connect (playerconnect -> avatar created) while host:ready is still being
            // processed, and then also be in this list - never create a second avatar for them
            // (the orphaned first one would keep roaming and never pop)
            playerConfigs.forEach((playerConfig: PlayerConfig) => {
                const existing = this.getPlayerBySessionID(playerConfig.sessionID);
                if (existing) {
                    existing.connect();
                } else {
                    this.addPlayer(playerConfig);
                }
            });

            this.lobbyHUD?.updatePlayerCount(this.getPlayerConfigsAsArray().filter(p => p.connected).length);
        });


        // This is an all-purpose socket event that can perform any useful action
        this.registerSocketListener('server:hostaction', (data) => {
            console.log('QuizHostScene:: server:hostaction:', data);
            if (data.action === 'toggleInstructions') {
                this.toggleInstructions();
            }
            if (data.action === 'toggleNavbar') {
                this.globalNavbar?.toggle();
            }
            if (data.action === 'syncTimer') {
                this.lobbyHUD?.setCountdownSeconds(data.seconds);
            }

            // Emit to scene events so question presenters can listen for state updates
            this.events.emit('server:hostaction', data);
        });


        // Listen for opening credits message
        // For now we are not using this - but this is done on the server
        this.registerSocketListener('server:openingcredits', (data) => {
            this.showOpeningCredits(data.title, data.description || '', data.samples || []);
        });

        // Listen for intro round message
        this.registerSocketListener('server:introround', (data) => {
            if (data.roundnumber) {
                this.currentRoundNumber = data.roundnumber;
                this.currentQuestionNumber = 0;
                this.quizMap.updatePosition(this.currentRoundNumber, 0, 'INTRO_ROUND');
            }
            this.showRoundIntro(data.roundnumber, data.title, data.description);
        });

        // Full state snapshot - sent after host:ready (see room.js) and returned by client:sync
        this.registerSocketListener('server:sync', (sync) => this.applySync(sync));

        // A 'connect' after this scene exists is a REconnect - anything sent while we were offline is
        // lost, so ask for the full current state
        this.registerSocketListener('connect', () => this.requestSync());

        // Track which server screen we are showing (server stamps screenKey into every screen event)
        const trackScreen = (event: string, data: any) => {
            if (data && typeof data === 'object' && data.screenKey) {
                this.lastScreenKey = data.screenKey;
            }
        };
        this.socket.onAny(trackScreen);
        this.events.once('shutdown', () => this.socket.offAny(trackScreen));

        // Listen for question - not sure if this should all be here...
        this.registerSocketListener('server:question', async (question, callback) => {
            // Answers that arrive while this question is still being built are held (see noteAnswered)
            // and popped once the setup below has put every avatar into ANSWERING
            this.questionReady = false;
            if (question.roundNumber && question.questionNumber) {
                this.currentRoundNumber = question.roundNumber;
                this.currentQuestionNumber = question.questionNumber;
                const state = question.mode === 'answer' ? 'SHOW_ANSWER' : 'QUESTION';
                this.quizMap.updatePosition(this.currentRoundNumber, this.currentQuestionNumber, state);
            }
            let receivedTime = Date.now();
            await this.createQuestion(question);
            const displayTime = Date.now() - receivedTime;
            const deviceInfo = {
                device: /iPad/.test(navigator.userAgent) ? 'iPad' :
                    /iPhone|iPod/.test(navigator.userAgent) ? 'iPhone' :
                        /Android/.test(navigator.userAgent) ? 'Android' : 'Other',
                displayTime: displayTime
            };
            if (callback && typeof callback === 'function') {
                callback(deviceInfo);
            }

            // Unknown question type - nothing to show (the factory has already logged it)
            if (!this.currentQuestion) return;

            // Animate the arrival of the question - based on the direction we are currently moving
            // This might be better moved to its own function but for now leave it here...
            if (question.direction === 'forward') {
                this.currentQuestion.x = 1920;
            } else {
                this.currentQuestion.x = -1920;
            }
            // Make sure it's added to the scene, and to the question container (for depth management)
            this.add.existing(this.currentQuestion);
            this.questionContainer.add(this.currentQuestion);

            gsap.to(this.currentQuestion, {
                duration: 1,
                x: 0,
                ease: 'back.out(1.7)',
                onComplete: () => {
                    console.log('GSAP animation complete!');
                    this.socket.emit('host:response');
                    // Solo mode: only now (same moment the server is told to start collecting
                    // answers) is an actual submission allowed through - see BaseQuestion.ts's
                    // delegateReady field for why answering any earlier would be silently lost.
                    this.currentQuestion?.enableDelegateAnswering();
                    if (question.mode === 'ask') {
                        if (!question.video && !question.audio) {
                            this.soundManager.playMusic('quiz-countdown', { volume: 0.3, fadeIn: 6000 });
                        } else {
                            // If playing a video/audio question, stop background music to avoid clashing
                            this.soundManager.stopCategory('music', 2000);
                        }
                    }
                    // Update receivedTime just to make answerTime slightly more accurate
                    receivedTime = Date.now();
                }
            });

            // This code taken from QuizPlayScene - the way to submit an answer (for single-player mode when hosting)
            this.currentQuestion.onAnswer((answer: any) => {
                console.log('QuizHostScene:: answer:', answer);
                // questionNumber is required - server.quiz.js's responseHandler now rejects any
                // response whose questionNumber doesn't match the currently active question.
                const responsePayload = { answer: answer, answerTime: Date.now() - receivedTime, questionNumber: this.currentQuestionNumber };
                const sendResponse = (isRetry: boolean) => {
                    this.socket.timeout(4000).emit('client:response', responsePayload, (err: any) => {
                        if (!err) return;
                        if (!isRetry) {
                            console.warn('QuizHostScene:: client:response not acknowledged, retrying once:', err);
                            sendResponse(true);
                        } else {
                            console.warn('QuizHostScene:: client:response retry also not acknowledged, giving up:', err);
                        }
                    });
                };
                sendResponse(false);
            });

            // Set all players to state of ANSWERING
            // - re-parent them in playerContainer
            // - animate them to the bottom of the screen on the next tween update
            this.racetrack.flyOut().play();
            this.players.forEach((player: PhaserPlayer) => {
                this.reparentObject(player, this.playerContainer);
                player.setPlayerState(PhaserPlayerState.ANSWERING);
                player.resetPlayerScoreText();
                this.animatePlayer(player);
            });

            // Now (and only now) pops can be shown - including any answers that arrived during setup
            if (question.mode === 'ask') {
                this.questionReady = true;
                if (this.answeredKey === `${this.currentRoundNumber}:${this.currentQuestionNumber}`) {
                    this.answeredSet.forEach((sessionID) => this.popPlayer(sessionID, false));
                }
            }

        });

        // Player answered a question
        this.registerSocketListener('server:questionanswered', (data) => {
            this.playerAnswers.set(data.sessionID, data.response);
            this.updatePlayerAnswer(data.sessionID, data.response);
            this.noteAnswered(`${this.currentRoundNumber}:${this.currentQuestionNumber}`, [data.sessionID], true);
        });

        // endquestion - clean up any question-specific elements
        this.registerSocketListener('server:endquestion', (data) => {
            console.log('QuizHostScene:: server:endquestion');
            this.soundManager.playFX('end-question', 0.5);
            this.soundManager.stopTrack('quiz-countdown');
        });

        // Show answer
        this.registerSocketListener('server:showanswer', async (question) => {
            this.quizMap.updatePosition(this.currentRoundNumber, this.currentQuestionNumber, 'SHOW_ANSWER');
            await this.createQuestion(question);
            if (!this.currentQuestion) return;
            // Make sure it's added to the scene, and to the question container (for depth management)
            this.add.existing(this.currentQuestion);
            this.questionContainer.add(this.currentQuestion);
            this.showAnswer();
        });

        // Update scores
        this.registerSocketListener('server:updatescores', (data) => {
            this.quizMap.updatePosition(this.currentRoundNumber, this.currentQuestionNumber, 'UPDATE_SCORES');
            if (this.isSolo) {
                // Racetrack is a multiplayer comparison visual - nothing to compare against with
                // one player, so skip it and ask the server to continue exactly as a manual NEXT
                // press would (same pairing createSimpleButton's handler and the real keyboard
                // handler both use). The server-side state machine itself is untouched - this is
                // purely a client decision to not wait for a press that would always do the same
                // deterministic thing.
                this.socket.emit('host:keypress', { key: 'ArrowRight' });
                this.flyQuestionOut('ArrowRight');
                return;
            }
            this.updateScores(data.scores);
        });

        // End round
        this.registerSocketListener('server:endround', (data) => {
            this.quizMap.updatePosition(this.currentRoundNumber, this.currentQuestionNumber, 'END_ROUND');
            this.soundManager.stopAll( 3000 );
            this.endRound(data);
        });

        // End quiz
        this.registerSocketListener('server:endquiz', (data) => {
            this.quizMap.updatePosition(this.currentRoundNumber, this.currentQuestionNumber, 'END_QUIZ');
            if (this.isSolo) {
                // Podium is a multiplayer ranking visual - skip it the same way as above, straight
                // to the (also solo-simplified) closing credits.
                this.socket.emit('host:keypress', { key: 'ArrowRight' });
                this.flyQuestionOut('ArrowRight');
                return;
            }
            this.showFinalScores(data);
        });
        // Closing credits
        this.registerSocketListener('server:closingcredits', (data) => {
            this.showClosingCredits(data);
        });

        // Start timer
        this.registerSocketListener('server:starttimer', (data) => {
            this.startTimer(data.duration);
        });

        // streammode - sent by server when we are live-streaming
        // For now all this does is remove the background to allow webcam to go behind questions
        // OBS Studio has its own background that can be added beneath the webcam
        this.registerSocketListener('server:streammode', (data) => {
            console.log('QuizHostScene:: server:streammode:', data);
            if (data && data.enabled) {
                this.backgroundContainer.setVisible(( data.enabled ? false : true ));
            }
        });

        this.registerSocketListener('server:waitingforstream', (data) => {
            console.log('QuizHostScene:: server:waitingforstream:', data);
            this.showStreamCue();
        });

        this.registerSocketListener('server:collectanswers', () => {
            console.log('QuizHostScene:: server:collectanswers:');
            if (this.streamCue) {
                this.streamCue.destroy();
            }
        });
    }

    public registerDefaultKeypressHandler(): void {
        this.registerGlobalKeypressHandler(this.handleKeyDown);
    }

    private handleKeyDown(event: KeyboardEvent): void {

        // Ignore modifier keys themselves to prevent them from triggering debouncing or server events
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
            return;
        }

        // Offline: don't send. socket.io would buffer the presses and replay them all on reconnect -
        // three impatient "next" presses would skip three screens. Flash the LED to show why nothing happened.
        if (!this.socket.connected) {
            this.connectionLED?.flash();
            return;
        }

        // Debounce key presses to prevent rapid firing
        const currentTime: number = Date.now();
        if (currentTime - this.lastKeyTime < 300) {
            return;
        }
        this.lastKeyTime = currentTime;

        // Get the key name (convert to uppercase for consistency)
        const keyName = event.key.toUpperCase();

        console.log(`Key pressed: ${keyName} (code: ${event.code}) ${event.shiftKey ? 'with Shift' : ''} ${event.ctrlKey ? 'with Ctrl' : '' }`);
        
        // Handle local hotkeys
        if (event.code === 'KeyI') {
            this.socket.emit('host:action', { action: 'toggleInstructions' });
            return;
        }
        if (event.code === 'KeyN') {
            this.socket.emit('host:action', { action: 'toggleNavbar' });
            return;
        }
        if (event.code === 'ArrowUp') {
            const currentSeconds = Math.ceil(this.lobbyHUD?.getCountdownSeconds() ?? 0);
            const newSeconds = currentSeconds + 60;
            this.socket.emit('host:action', { action: 'syncTimer', seconds: newSeconds });
            // This time will get over-written as soon as the server responds but this provides an instant feedback to make the UI feel responsive
            this.lobbyHUD?.setCountdownSeconds(newSeconds);
            return;
        }
        if (event.code === 'ArrowDown') {
            const currentSeconds = Math.floor(this.lobbyHUD?.getCountdownSeconds() ?? 0);
            const newSeconds = Math.max(0, currentSeconds - 60);
            this.socket.emit('host:action', { action: 'syncTimer', seconds: newSeconds });
            // This time will get over-written as soon as the server responds but this provides an instant feedback to make the UI feel responsive
            this.lobbyHUD?.setCountdownSeconds(newSeconds);
            return;
        }

        this.socket.emit('host:keypress', { key: event.code, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey });
        this.flyQuestionOut(event.code);
    }

    private toggleInstructions(): void {
        if (this.instructionState === 'hidden') {
            this.instructionState = 'maximized';
        } else if (this.instructionState === 'maximized') {
            this.instructionState = 'minimized';
        } else {
            this.instructionState = 'hidden';
        }
        this.lobbyHUD?.toggleInstructionPanel(this.instructionState);
    }

    private showRoomID(roomID: string): void {
        const roomTextConfig = Object.assign({}, this.labelConfig, {
            fontSize: this.getY(96),
            strokeThickness: 6,
            backgroundColor: '#000000',
            color: '#FFFF00',
            padding: { x: 40, y: this.getY(30) }
        });
        const roomText = this.add.text(1900, this.getY(1060), roomID, roomTextConfig)
            .setOrigin(1, 1);
        this.topContainer.add(roomText);
    }

    // flyQuestionOut - animate the current question off screen based on direction
    // This is done to provide instant feedback to host that question is moving on
    // If we wait for the server to respond there can be some latency which feels unresponsive
    // IMPORTANT: can only happen when showAnswer/updateScores happens at end of round NOT each question
    // This is because we still expecct the question to be on screen when showAnswer is received
    flyQuestionOut(keyCode: string): void {
        if (this.currentQuestion && 0) {
            if (keyCode === 'ArrowRight') {
                this.tweens.add({
                    targets: this.currentQuestion,
                    x: -1920,
                    duration: 500,
                });
            }
            if (keyCode === 'ArrowLeft') {
                this.tweens.add({
                    targets: this.currentQuestion,
                    x: 1920,
                    duration: 500,
                });
            }
        }
    }

    // addPlayer - accepts a playerConfig and creates a PhaserPlayer instance
    // Performs all relevant initialization and sets up the player in the scene
    // Returns a PhaserPlayer instance, though maybe this is not needed
    addPlayer(playerConfig: PlayerConfig): PhaserPlayer {
        const phaserPlayer: PhaserPlayer = new PhaserPlayer(this, playerConfig);
        this.players.set(playerConfig.sessionID, phaserPlayer);
        this.add.existing(phaserPlayer);
        this.playerContainer.add(phaserPlayer);

        phaserPlayer.setPosition(-480, Phaser.Math.Between(0, this.getY(1080)));
        this.animatePlayer(phaserPlayer);
        // this.scoreRacetrack.addPlayersToTrack(this.getPlayerConfigsAsArray());

        console.log('addPlayer:', phaserPlayer);
        return phaserPlayer;
    }

    animatePlayer(player: PhaserPlayer): void {
        // console.log('animatePlayer:', player);
        
        // If player is racing or revealing, do not animate anymore since racetrack will control player
        if (player.getPlayerState() === PhaserPlayerState.RACING || player.getPlayerState() === PhaserPlayerState.REVEALING) {
            return;
        }

        // Define the parameters for the player tween
        let duration = Phaser.Math.Between(2000, 4000);
        let targetX: number = Phaser.Math.Between(0, 1920);
        let targetY: number = Phaser.Math.Between(0, this.getY(1080));
        if (player.getPlayerState() === PhaserPlayerState.ANSWERING) {
            targetY = this.getY(1080 - 20);
        }
        // For HIDDEN we can get a bit clever and move them off the side they are closest to
        if (player.getPlayerState() === PhaserPlayerState.HIDDEN) {
            duration = 1000;
            const fromLeft = player.x < 960;
            targetX = fromLeft ? Phaser.Math.Between(-1920, -960) : Phaser.Math.Between(1920, 1920 + 960);
            const fromTop = player.y < this.getY(540);
            targetY = fromTop ? Phaser.Math.Between(-this.getY(1080), -this.getY(-540)) : Phaser.Math.Between(this.getY(1080), this.getY(1080 + 540));
        }
        this.tweens.killTweensOf(player);
        this.tweens.add({
            targets: player,
            scale: 1,
            x: targetX,
            y: targetY,
            duration: duration,
            ease: 'Cubic.easeInOut',
            onComplete: () => {
                if (player.getPlayerState() !== PhaserPlayerState.HIDDEN) {
                    this.animatePlayer(player);
                // player.setPosition(0, Phaser.Math.Between(0, this.getY(1080)));
                }
            }
        });
    }

    // getPlayerBySessionID - overridden from BaseScene to return PhaserPlayer
    getPlayerBySessionID(sessionID: string): PhaserPlayer {
        return this.players.get(sessionID)!;
    }

    private showOpeningCredits(title: string, description: string, samples: any[]): void {
        console.log('QuizHostScene:: showOpeningCredits:', title);
        this.clearUI();

        // If we have a current question (maybe due to rewinding back to this point) then destroy it
        if (this.currentQuestion) {
            this.currentQuestion.destroy();
            this.currentQuestion = null;
        }

        // Waiting-room HUD (title, countdown, player count, join instructions) is no longer needed once the intro starts
        this.lobbyHUD?.setVisible(false);

        // Play intro music — QuizHostScene stays alive during the overlay so controls audio.
        // this.soundManager.playMusic('quiz-music-intro', { volume: 0.6, fadeIn: 1000 });
        // const music = this.soundManager.getCurrentMusicTrack();
        // if (music && music.sound) {
        //     this.beatManager.start(music.sound, 128);

        //     // Musical impact cue at ~4.3s where the jingle climaxes — runs in this scene's camera.
        //     this.beatManager.addCue(4.3, () => {
        //         const flash = this.add.rectangle(960, 540, 1920, 1080, 0xffffff).setAlpha(0);
        //         this.topContainer.add(flash);
        //         gsap.to(flash, { alpha: 1, duration: 0.05 });
        //         gsap.to(flash, { alpha: 0, duration: 0.5, onComplete: () => flash.destroy() });
        //         this.cameras.main.shake(150, 0.005);
        //     });
        // }

        // When QuizIntroScene finishes its animation it emits 'intro:complete' here.
        // events.once ensures this fires at most once even if the intro is replayed.
        this.events.once('intro:complete', () => {
            console.log('QuizHostScene:: intro:complete received — re-enabling keyboard input');
            // Re-register keyboard handler now that the intro is done.
            // We deliberately do NOT advance game state here; the host triggers the
            // first round manually by pressing a key.
            this.registerDefaultKeypressHandler();
        });

        // Deregister keyboard input for the duration of the intro so the host can't
        // accidentally emit host:keypress and advance the game while credits play.
        // Re-registered above in intro:complete.
        this.deregisterGlobalKeypressHandler();

        // Launch the intro as a parallel overlay. QuizHostScene keeps running — socket
        // listeners, music, and all game state remain intact.
        const introScene = this.scene.get('QuizIntroScene');
        console.log('QuizHostScene:: showOpeningCredits: launching intro scene with data', introScene);
        if (introScene) {
            if (this.scene.isSleeping('QuizIntroScene')) {
                this.scene.wake('QuizIntroScene', { title, description, samples });
            } else {
                this.scene.launch('QuizIntroScene', { title, description, samples });
            }
        }
    }

    private showRoundIntro(roundNumber: number, title: string, description: string): void {

        console.log('QuizHostScene:: showRoundIntro:', roundNumber, title);
        this.socket?.emit('consolelog', `QuizHostScene:: showRoundIntro: ${roundNumber} ${title}`);

        // Clear previous UI
        this.clearUI();

        // Show round title
        const titleConfig = Object.assign({}, this.labelConfig, {
            fontSize: this.getY(80),
            strokeThickness: 6,
            wordWrap: { width: 1400, useAdvancedWrap: true }
        });
        const roundTitle = this.add.text(960, this.getY(180), `Round ${roundNumber}: ${title}`, titleConfig)
            .setOrigin(0.5);

        // Show description
        const descriptionConfig = Object.assign({}, this.labelConfig, {
            fontSize: this.getY(48),
            strokeThickness: 3,
            wordWrap: { width: 1600, useAdvancedWrap: true }
        });
        const cleanDescription = description.replace(/<\/?[^>]+(>|$)/g, "");
        const descText = this.add.text(960, this.getY(350), cleanDescription, descriptionConfig)
            .setOrigin(0.5, 0);

        console.log('QuizHostScene:: showRoundIntro: adding elements to UIContainer');
        this.UIContainer.add([roundTitle, descText]);

        // Animation
        console.log('QuizHostScene:: showRoundIntro: starting GSAP animation');
        gsap.fromTo(this.UIContainer,
            { y: this.getY(-1080) },
            {
                duration: 1,
                y: 0,
                ease: 'power2.out',
                onComplete: () => {
                    console.log('QuizHostScene:: showRoundIntro: GSAP animation complete!');
                    this.socket?.emit('consolelog', 'QuizHostScene:: showRoundIntro: GSAP animation complete!');
                }
            }
        );
    }

    private createSimpleButton(x: number, y: number, text: string): Phaser.GameObjects.Text {
        const buttonConfig = Object.assign({}, this.labelConfig, {
            backgroundColor: '#0066cc',
            padding: { x: 30, y: 15 },
        });
        const button = this.add.text(x, y, text, buttonConfig)
            .setOrigin(0.5)
            .setInteractive({ useHandCursor: true })
            .on('pointerdown', () => {
                // Same offline guard as handleKeyDown
                if (!this.socket.connected) {
                    this.connectionLED?.flash();
                    return;
                }
                this.socket.emit('host:keypress', { key: 'ArrowRight' });
                this.flyQuestionOut('ArrowRight');
            })
            .on('pointerover', () => {
                button.setStyle({ backgroundColor: '#0055aa' });
            })
            .on('pointerout', () => {
                button.setStyle({ backgroundColor: '#0066cc' });
            });

        return button;
    }

    /* createQuestion
     * Initialize and create a complete question display based on question data
     * Once created the calling function is responsible for adding it to the scene / animating it in whatever...
     */
    private async createQuestion(questionData: any): Promise<void> {

        console.log('QuizHostScene:: createQuestion:', questionData);

        // Clear previous UI
        this.clearUI();

        // Universal Rule for 'ask-question': Questions sit *above* players
        this.mainContainer.bringToTop(this.questionContainer);

        // Create the appropriate question renderer based on type
        this.currentQuestion = this.questionFactory.create(questionData.type, questionData);

        // Let the specialized renderer handle the display - this is when question gets added to the scene
        if (this.currentQuestion) {

            // Call the async function to initialize and display the question
            // async because loading an image/video may be required this could take a while
            await this.currentQuestion.initialize();
            this.currentQuestion.renderHost();

            // Debug container position and visibility
            console.log('Question container:', {
                x: this.currentQuestion.x,
                y: this.currentQuestion.y,
                visible: this.currentQuestion.visible,
                alpha: this.currentQuestion.alpha,
                children: this.currentQuestion.list.length
            });
        }
    }

    /* showAnswer
     * Show the answer for the current question
     * Note that we don't pass questionData into the function since it has just been created so will be stored in this.currentQuestion
     */
    private showAnswer(): void {

        if (!this.currentQuestion) {
            return;
        }

        // Prepare the players to be moved around to represent their choices
        // They are given state HIDDEN which means they will exit the screen in exactly 500ms delay
        // So we will wait for this delay before beginning the answer timeline
        for (const [sessionID, player] of this.players) {
            this.reparentObject(player, this.playerContainer);
            player.setPlayerState(PhaserPlayerState.HIDDEN);
            this.animatePlayer(player);
        }
        
        // Universal Rule for 'show-answer': Players float *over* answers
        this.mainContainer.bringToTop(this.playerContainer);
        const reveal = this.currentQuestion.createRevealAnswerTimeline();
        // Tell the server once the whole reveal has played (including any host-stepped pauses): players'
        // results - and their win/lose sound - are held back until then so they don't spoil the reveal.
        // Harmless if repeated (e.g. after a host refresh replays the reveal).
        reveal.add(() => { this.socket.emit('host:response', { action: 'revealComplete' }); });
        reveal.play();
    }

    private startTimer(duration: number): void {
        // Reset the timer graphics
        this.timerBar.clear();
        this.timerBar.fillStyle(0x00ff00, 1);
        this.timerBar.fillRect(
            960 - 300,
            600,
            600,
            30
        );

        this.timerText.setText(`${duration}`);

        // Start the timer animation
        this.tweens.add({
            targets: { width: 600 },
            width: 0,
            duration: duration * 1000,
            onUpdate: (tween) => {
                const value = tween.getValue();
                const width = Math.max(0, value ?? 0);

                // Change color as time decreases
                let color;
                const progress = width / 600;
                if (progress > 0.7) {
                    color = 0x00ff00; // Green
                } else if (progress > 0.3) {
                    color = 0xffff00; // Yellow
                } else {
                    color = 0xff0000; // Red
                }

                // Update the timer bar
                this.timerBar.clear();
                this.timerBar.fillStyle(color, 1);
                this.timerBar.fillRect(
                    960 - 300,
                    600,
                    width,
                    30
                );

                // Update timer text
                const secondsLeft = Math.ceil(progress * duration);
                this.timerText.setText(`${secondsLeft}`);
            }
        });
    }

    private updatePlayerAnswer(playerID: string, answer: any): void {
        if (this.currentQuestion) {
            // this.currentQuestion.updatePlayerAnswer(playerID, answer);
        }
    }

    // Handle score updates
    private updateScores(scores: { [key: string]: number }): void {

        // Firstly get the race audio going... uses resume music because we are pausing/resuming each time we come back here
        this.soundManager.playMusic('quiz-race', { volume: 0.5 });

        // Set the players to racing, kill any existing tweens and re-parent to racetrack
        this.players.forEach((player: PhaserPlayer) => {
            player.setPlayerState(PhaserPlayerState.RACING);
            this.tweens.killTweensOf(player);
            console.log('Reparenting player to racetrack for racing animation:', player, this.racetrack);
            this.reparentObject(player, this.racetrack);
        });

        // Build a (long) timeline animation for all the elements to run the race...
        const tl: gsap.core.Timeline = gsap.timeline();

        // Get rid of existing question if there is one
        if (this.currentQuestion) {
            // Animate the current question off screen to the left
            // Move to less than -1920 since question might end up wider than 1920 if image was enlarged
            tl.to(this.currentQuestion, {
                duration: 0.8,
                x: -2620,
                ease: 'back.out(1.7)',
            }, "<");
        }

        tl.add(this.racetrack.flyIn(this.getY(640)), "<");

        // Tweens the players in the racetrack container to starting position
        // (only players with an avatar - see Racetrack.updateScores)
        tl.add(this.racetrack.movePlayersToTrack(this.getPlayerConfigsAsArray().filter(pc => this.getPlayerBySessionID(pc.sessionID))), "<");

        // ... and update/animate to their new scores
        tl.add(this.racetrack.updateScores(scores));
        tl.play();
    }


    private getPlayerName(playerID: string): string {
        // Placeholder - you would look up the actual player name
        // based on their ID in your player tracking system
        // For now just return a placeholder
        return `Player ${playerID.substring(0, 4)}`;
    }

    private endRound(data: any): void {

        // Clear question display and fly out racetrack
        this.clearUI();
        this.racetrack.flyOut().play();

        // Show round end message
        const titleTextConfig = Object.assign({}, this.labelConfig, {
            fontSize: 80,
            strokeThickness: 6
        });
        const titleText = this.add.text(960, this.getY(180), data.title, titleTextConfig)
            .setOrigin(0.5);

        const descTextConfig = Object.assign({}, this.labelConfig, {
            fontSize: 48,
            align: 'center',
            wordWrap: { width: 1640 }
        });
        const descText = this.add.text(960, this.getY(350), data.description, descTextConfig)
            .setOrigin(0.5);

        this.UIContainer.add([titleText, descText]);

        // Animation
        gsap.fromTo(this.UIContainer,
            { y: this.getY(-1080) },
            {
                duration: 1,
                y: 0,
                ease: 'power2.out',
                onComplete: () => {
                    console.log('GSAP animation complete!');
                }
            }
        );
    }

    // showFinalScores - end quiz screen
    // the racetrack is still visible on screen (should be for all possible combinations of answer/score settings)
    // fly out the racetrack and bring in the final scores display
    // data.title: title of this quiz
    // data.score: dictionary object of playerID: score
    private showFinalScores(data: any): void {

        console.log('QuizHostScene:: showFinalScores:', data);

        // Clear the screen
        this.clearUI();

        // Show quiz complete message
        const titleTextConfig = Object.assign({}, this.labelConfig, {
            fontSize: 80,
            strokeThickness: 6,
            align: 'left'
        });
        const titleText = this.add.text(100, this.getY(100), data.title, titleTextConfig)
            .setOrigin(0, 0.5);

        // Show complete message
        const completeTextConfig = Object.assign({}, this.labelConfig, {
            fontSize: 48,
            strokeThickness: 4,
            color: '#FFFF00'
        });
        const completeText = this.add.text(100, this.getY(180), 'QUIZ COMPLETE!', completeTextConfig)
            .setOrigin(0, 0.5);
        this.UIContainer.add([titleText, completeText]);
        this.UIContainer.setPosition(-1000, 0);

        // OK everything set up - now run animations with music background
        this.soundManager.playMusic('quiz-end', { volume: 0.5 });

        // Create a master GSAP timeline for the entire sequence
        const masterTl = gsap.timeline();

        // 1. Animate the UI container in
        masterTl.to(this.UIContainer, {
            x: 0,
            duration: 1.5,
            ease: 'power2.out'
        });

        // Prepare players for podium
        this.players.forEach((player: PhaserPlayer) => {
            if (player.parentContainer === this.racetrack) {
                player.x += this.racetrack.x;
                player.y += this.racetrack.y;
                this.playerContainer.add(player);
            }
        });
        this.racetrack.flyOut().play();

        // data.scores is a dictionary of playerID: score
        // Create a sorted array of player scores from lowest to highest score
        const sortedScores = Object.entries(data.scores)
            .sort(([, scoreA], [, scoreB]) => (scoreB as number) - (scoreA as number));

        // also find the highest and lowest scores - use this to determine position/scale (in event of tie)
        const highestScore = sortedScores[0] ? (sortedScores[0][1] as number) : 0;
        const lowestScore = sortedScores[sortedScores.length - 1] ? (sortedScores[sortedScores.length - 1][1] as number) : 0;

        console.log('Sorted Scores:', sortedScores, { highestScore, lowestScore });

        // Display the top 3 players
        // Bottom align the podiums to this Y position
        const Y_BOTTOM = this.getY(950);
        const heights = [400, 250, 150];
        const scales = [2.8, 2.3, 1.5];

        // Offset x by -240 to account for left-aligned player origin (approx half width)
        const podiumPositions = [
            { x: 960 - 140, y: (Y_BOTTOM - heights[0]) - (40 * scales[0]), scale: 2.5, label: '1st' }, // 1st Place (Center)
            { x: 500 - 140, y: (Y_BOTTOM - heights[1]) - (40 * scales[1]), scale: 1.8, label: '2nd' }, // 2nd Place (Left)
            { x: 1420 - 140, y: (Y_BOTTOM - heights[2]) - (40 * scales[2]), scale: 1.5, label: '3rd' }  // 3rd Place (Right)
        ];

        // Create the podium cylinders - do this in order 1st to 3rd so largest podium is at back
        const colors = [0xFFD700, 0xC0C0C0, 0xCD7F32]; // Gold, Silver, Bronze
        
        [0, 1, 2].forEach((rankIndex) => {

            // Calculate feet position for spotlight and podium top
            const pos = podiumPositions[rankIndex];
            const spotX = pos.x + (60 * scales[rankIndex]);
            const spotY = pos.y + (40 * scales[rankIndex]);

            masterTl.add(() => {
                this.createPodiumCylinder(spotX, spotY, 200 * scales[rankIndex], heights[rankIndex], colors[rankIndex]);
            });
        });

        // 2. Move all players to the bottom row first
        // Arrange players so that first place is lowest in stacking order (looks better on the podium)
        const initialMoveTl = gsap.timeline();
        for (let i = sortedScores.length; i-- > 0; ) {
            const [playerID, score] = sortedScores[i];
            const player = this.players.get(playerID);
            if (player) {
                this.tweens.killTweensOf(player);
                this.playerContainer.bringToTop(player);
                player.updatePlayerScore((score as any) ? (score as any) : 0);
                
                // All players start at the bottom, spread out
                // Ensure they stay within screen bounds (panel width approx 400px)
                const margin = 20;
                const panelWidth = 400;
                const availableWidth = 1920 - panelWidth - (margin * 2);
                const targetX = margin + (i * (availableWidth / Math.max(sortedScores.length - 1, 1)));
                const targetY = this.getY(980);

                initialMoveTl.to(player, {
                    x: targetX,
                    y: targetY,
                    scale: 0.8,
                    duration: 1.5,
                    ease: 'cubic.out',
                }, 0); // Start all at once
            }
        }
        masterTl.add(initialMoveTl, "-=1.0"); // Overlap with UI animation

        // 3. Sequence the podium reveal (3rd -> 2nd -> 1st)
        [2, 1, 0].forEach((rankIndex) => {
            const scoreEntry = sortedScores[rankIndex];
            if (!scoreEntry) return;

            const [playerID, score] = scoreEntry;
            const player = this.players.get(playerID);
            if (player) {
                const pos = podiumPositions[rankIndex];
                const revealTl = gsap.timeline();

                // Calculate feet position for spotlight and podium top
                const spotX = pos.x + (60 * scales[rankIndex]);
                const spotY = pos.y + (35 * scales[rankIndex]);

                // Move player to podium
                revealTl.to(player, {
                    x: pos.x,
                    y: pos.y,
                    scale: pos.scale,
                    duration: 1.2,
                    ease: 'back.out',
                    onComplete: () => {
                        player.addShine();
                        player.addStars();

                        // Add spotlight effect
                        const intensities = [1.0, 0.7, 0.5];
                        this.createSpotlight(spotX, spotY, intensities[rankIndex]);
                    }
                });

                // Add medal label
                const isFirst = rankIndex === 0;
                const medalY = isFirst ? -120 : 20;
                const medal = this.add.text(100, medalY, pos.label, {
                    fontFamily: 'Titan One',
                    fontSize: this.getY(64),
                    color: rankIndex === 0 ? '#FFD700' : (rankIndex === 1 ? '#C0C0C0' : '#CD7F32'),
                    stroke: '#000000',
                    strokeThickness: 8
                }).setOrigin(0.5).setAlpha(0).setScale(0.5);
                
                player.add(medal);
                
                revealTl.to(medal, {
                    alpha: 1,
                    scale: 1,
                    y: isFirst ? -120 : 120,
                    duration: 0.5,
                    ease: 'back.out'
                }, "-=0.2"); // Pop medal slightly before player finishes

                // If 1st place, trigger confetti and fanfare
                if (isFirst) {
                    revealTl.add(() => {
                        this.soundManager.playFX('crowd-cheer', 0.6);
                    }, "<-0.5");
                    revealTl.add(() => {
                        this.createConfetti();
                    }, "+=1.5");
                }

                masterTl.add(revealTl, "+=0.5"); // 0.5s gap between each player's reveal
            }
        });

    }

    private showClosingCredits(data: any): void {
        console.log('QuizHostScene:: showClosingCredits');

        // CLOSING_CREDITS is terminal (the state machine has nowhere further to go from here), so
        // unlike UPDATE_SCORES/END_QUIZ above there's no "skip to the next state" option - solo
        // still needs an end screen. But there's no podium/spotlights to fade (showFinalScores
        // was skipped) and nothing elaborate to justify the multi-second fly-out/credit-roll
        // sequence for a short, bite-size solo quiz - go straight to the minimal end screen.
        if (this.isSolo) {
            this.clearUI();
            this.createEndCreditsUI(data);
            return;
        }

        // 1. Transition existing visual elements out
        // Fade out podiums and spotlights
        this.podiums.forEach(p => {
            if (p.active) {
                this.tweens.add({ targets: p, alpha: 0, duration: 2000, onComplete: () => p.destroy() });
            }
        });
        this.podiums = [];

        this.spotlights.forEach(s => {
            if (s.active) {
                this.tweens.add({ targets: s, alpha: 0, duration: 2000, onComplete: () => s.destroy() });
            }
        });
        this.spotlights = [];

        // Fling out only the content of UIContainer, but keep the header title
        this.tweens.add({
            targets: this.UIContainer,
            y: -1080,
            duration: 1500,
            ease: 'power2.in',
            onComplete: () => {
                this.clearUI();
                this.UIContainer.setY(0);
                this.createEndCreditsUI(data);
            }
        });

        // Fade out the players
        this.players.forEach(player => {
            this.tweens.add({
                targets: player,
                alpha: 0,
                duration: 2000,
                ease: 'power2.out'
            });
        });

    }

    private createEndCreditsUI(data: any): void {

        const endContainer = this.add.container(960, 0);
        this.UIContainer.add(endContainer);

        const thanksText = this.add.text(0, this.getY(200), 'THANKS FOR PLAYING!', {
            fontFamily: 'Titan One',
            fontSize: this.getY(100),
            color: '#FFFF00',
            stroke: '#000000',
            strokeThickness: 10
        }).setOrigin(0.5);

        const creditsLines = [
            'QUIZ COMPLETE',
            '',
            `  TITLE: ${data.title}`,
            '  PLATFORM: SUPERMASSIVE',
            '',
            'FEATURING',
            ...this.getPlayerConfigsAsArray().map(p => {
                return '  ' + (p.name);
            }),
            '',
            'DEVELOPED BY',
            '  SUPERMASSIVE AI TEAM',
            '',
            'SEE YOU NEXT TIME!'
        ];

        const creditsContent = this.add.container(0, 0);
        creditsLines.forEach((line, i) => {
            // "Hack" workaround: Headers are all-caps and HAVE NO leading spaces.
            // Content lines (even if all-caps like "BEN") are prefixed with spaces to force regular styling.
            const isHeader = line.length > 0 && !line.startsWith(' ');
            const displayText = line.trim();
            
            const txt = this.add.text(0, i * 60, displayText, {
                fontFamily: 'Titan One',
                fontSize: isHeader ? this.getY(48) : this.getY(36),
                color: isHeader ? '#00FFFF' : '#FFFFFF',
                stroke: '#000000',
                strokeThickness: 4
            }).setOrigin(0.5);
            creditsContent.add(txt);
        });

        // Start credits below screen
        creditsContent.setY(this.getY(1080));
        endContainer.add([creditsContent, thanksText]);

        // Scrolling credits tween
        this.tweens.add({
            targets: creditsContent,
            y: creditsLines.length * -60 - 60,
            duration: 20000,
            ease: 'linear'
        });

        // Add "Return to Dashboard" button - solo guests aren't authenticated and have no
        // dashboard to return to, so send them back to the site root instead.
        const returnText = this.add.text(20, this.getY(50), this.isSolo ? '← Done' : '← Return to Dashboard', {
            fontFamily: 'Arial',
            fontSize: '38px',
            color: '#ffffff'
        })
            .setOrigin(0, 0.5)
            .setInteractive({ useHandCursor: true });

        returnText.on('pointerup', () => {
            window.location.href = this.isSolo ? '/' : '/host/dashboard';
        });
        returnText.setAlpha(0);
        this.tweens.add({ targets: returnText, alpha: 1, duration: 1000, delay: 2000 });
    }

    private createConfetti(): void {
        const emitter = this.add.particles(0, 0, 'white-pixel', {
            x: { min: 0, max: 1920 },
            y: -50,
            lifespan: 5000,
            speedY: { min: 150, max: 500 },
            speedX: { min: -50, max: 50 },
            scaleX: {
                onUpdate: (particle: any) => {
                    particle.tumblePhase += particle.tumbleSpeed || 0.1;
                    return Math.cos(particle.tumblePhase) * particle.scaleY;
                }
            },
            scaleY: { start: 12, end: 4 },
            rotate: { start: 0, end: 720 },
            gravityY: 150,
            frequency: 30,
            blendMode: 'NORMAL',
            tint: [ 0xffff00, 0xff00ff, 0x00ffff, 0xffffff, 0xff0000, 0x00ff00 ]
        });

        emitter.onParticleEmit((particle: any) => {
            particle.tumbleSpeed = Math.random() * 0.2 + 0.1;
            particle.tumblePhase = Math.random() * Math.PI * 2;
        });

        this.topContainer.add(emitter);
        
        // Stop emitting after 5 seconds
        this.time.delayedCall(5000, () => {
            emitter.stop();
            // Destroy after particles are gone
            this.time.delayedCall(4000, () => emitter.destroy());
        });
    }

    private createSpotlight(x: number, targetY: number, intensity: number): void {
        const graphics = this.add.graphics();
        this.mainContainer.add(graphics);
        this.spotlights.push(graphics);

        const topY = -400; // Start even higher for better beam angle
        const topWidth = 100 * intensity;
        const bottomWidth = 380 * intensity;
        const ellipseWidth = bottomWidth; // Match width more closely
        const ellipseHeight = bottomWidth / 4; // Match the 1/4 depth ratio of the podium
        const maxAlpha = 0.4 * intensity;

        // Draw the beam (trapezoid with curved bottom to match ellipse)
        // Use a slightly lower alpha for the beam than the floor pool
        graphics.fillStyle(0xffffff, 0.7);
        graphics.beginPath();
        graphics.moveTo(x - topWidth / 2, topY);
        graphics.lineTo(x + topWidth / 2, topY);
        graphics.lineTo(x + ellipseWidth / 2, targetY);
        
        // Curve the bottom of the beam to match the top of the floor pool
        for (let i = 0; i <= 20; i++) {
            const angle = (i / 20) * Math.PI;
            const px = x + (Math.cos(angle) * ellipseWidth / 2);
            const py = targetY - (Math.sin(angle) * ellipseHeight / 2);
            graphics.lineTo(px, py);
        }
        
        graphics.closePath();
        graphics.fillPath();

        // Draw the pool of light (ellipse) at the "feet" - slightly brighter
        graphics.fillStyle(0xffffff, 1.0);
        graphics.fillEllipse(x, targetY, ellipseWidth, ellipseHeight);

        graphics.setAlpha(0);
        
        // Flicker on animation
        this.tweens.add({
            targets: graphics,
            alpha: maxAlpha,
            duration: 200,
            ease: 'Back.easeOut',
            onComplete: () => {
                // Subtle atmospheric pulse
                this.tweens.add({
                    targets: graphics,
                    alpha: maxAlpha * 0.7,
                    duration: 1500 + Math.random() * 1000,
                    yoyo: true,
                    repeat: -1,
                    ease: 'Sine.easeInOut'
                });
            }
        });
    }

    private createPodiumCylinder(x: number, y: number, width: number, height: number, color: number): void {
        const graphics = this.add.graphics();
        this.mainContainer.add(graphics);
        this.podiums.push(graphics);
        // Players stand ON the podium - keep their container above the podiums just added after it
        this.mainContainer.bringToTop(this.playerContainer);

        const depth = width / 4;
        
        // Shading colors
        const colorObj = Phaser.Display.Color.IntegerToColor(color);
        const darkColor = colorObj.clone().darken(30).color;
        const midColor = color;
        const lightColor = colorObj.clone().brighten(20).color;
        
        // Vertices for the hexagonal top (isometric look)
        const topPoints = [
            { x: x - width / 2, y: y },                       // Left
            { x: x - width / 4, y: y - depth / 2 },          // Back-Left
            { x: x + width / 4, y: y - depth / 2 },          // Back-Right
            { x: x + width / 2, y: y },                       // Right
            { x: x + width / 4, y: y + depth / 2 },          // Front-Right
            { x: x - width / 4, y: y + depth / 2 }           // Front-Left
        ].map(p => new Phaser.Math.Vector2(p.x, p.y));

        // Vertices for the hexagonal bottom (simply top points + height)
        const botPoints = topPoints.map(p => new Phaser.Math.Vector2(p.x, p.y + height));

        // 1. Draw individual vertical panels for proper shading
        // Left Panel (Lightest) - between p[0] and p[5]
        graphics.fillStyle(lightColor, 1);
        graphics.fillPoints([topPoints[0], topPoints[5], botPoints[5], botPoints[0]], true);

        // Center Panel (Mid) - between p[5] and p[4]
        graphics.fillStyle(midColor, 1);
        graphics.fillPoints([topPoints[5], topPoints[4], botPoints[4], botPoints[5]], true);

        // Right Panel (Darkest) - between p[4] and p[3]
        graphics.fillStyle(darkColor, 1);
        graphics.fillPoints([topPoints[4], topPoints[3], botPoints[3], botPoints[4]], true);

        // 2. Draw the bottom edges to give it weight
        graphics.lineStyle(2, midColor, 1);
        graphics.strokePoints([botPoints[0], botPoints[5], botPoints[4], botPoints[3]], false);

        // 3. Draw the top face (brighter surface)
        graphics.fillStyle(lightColor, 1);
        graphics.fillPoints(topPoints, true);
        graphics.lineStyle(1, 0xffffff, 0.3); // Subtle highlight on top edge
        graphics.strokePoints(topPoints, true);

        // Animate in
        graphics.setAlpha(0);
        this.tweens.add({
            targets: graphics,
            alpha: 1,
            duration: 500,
            ease: 'Power2.out'
        });
    }

    private clearUI(): void {

        console.log('QuizHostScene:: clearUI...');

        // Stop any lobby music streaming via YouTube
        YouTubePlayerUI.getInstance(this).stopVideo();

        // Clean up spotlights
        this.spotlights.forEach(s => s.destroy());
        this.spotlights = [];

        // Clean up podiums
        this.podiums.forEach(p => p.destroy());
        this.podiums = [];

        // Clean up the previous question's display elements
        if (this.UIContainer) {
            this.UIContainer.removeAll(true);
        } else {
            this.UIContainer = this.add.container(0, 0);
            this.add.existing(this.UIContainer);
        }
        if (this.lobbyHUD) {
            this.lobbyHUD.destroy();
        }
        if (this.currentQuestion) {
            this.currentQuestion.destroy();
            this.currentQuestion = null;
            this.questionContainer.removeAll(true);
        }
    }

    private showStreamCue(): void {

        // Create a visual cue that the host needs to press a key to continue
        // This is to sync with the stream delay
        if (this.streamCue) {
            this.streamCue.destroy();
        }

        this.streamCue = this.add.graphics();
        this.streamCue.fillStyle(0xff0000, 0.8);
        this.streamCue.fillCircle(1880, this.getY(1040), 20);
        this.topContainer.add(this.streamCue);

    }

    render(): void {
        // Called from BaseScene when the screen is resized
        console.log('QuizHostScene:: render: updating layout for new size');

        this.connectionLED?.setPosition(1900, this.getY(20));

        if (this.background) {
            this.background.setDisplaySize(1920, this.getY(1080));
        }
        if (this.backgroundOverlay) {
            this.backgroundOverlay.clear();
            this.backgroundOverlay.fillStyle(0x000000, 0.7);
            this.backgroundOverlay.fillRect(0, 0, 1920, this.getY(1080));
        }

        // if (this.racetrack) {
        //     this.racetrack.setPosition(0, this.getY(640));
        // }

        if (this.currentQuestion) {
            this.currentQuestion.renderHost();
        }
    }

    sceneShutdown(): void {
        console.log('Quiz:: sceneShutdown...');
        // Remove any socket listeners or other cleanup tasks here
        YouTubePlayerUI.getInstance(this).destroy();
    }

}

