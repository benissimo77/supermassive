import SocketManagerPlugin from './socketManager';
import { Socket } from 'socket.io-client';
import { PlayerConfig } from 'src/quiz/PhaserPlayer';
import { SoundManager } from 'src/audio/SoundManager';
import { journal } from 'src/utils/connectionJournal';

export abstract class BaseScene extends Phaser.Scene {
    protected currentHeight = 1080;
    private static wakeLock: any = null;
    private overlay: Phaser.GameObjects.Rectangle | null = null;
    private resizeCount: number = 0;
    private lastResizeTime: number = 0;
    private resizeDebounceTimer: any = null;
    private resizeHandler: (gameSize: Phaser.Structs.Size) => void;
    private shutdownHandler: () => void;
    protected globalKeypressHandler: (event: KeyboardEvent) => void;

    // Named socket handler references — stored so shutdown() can remove exactly these, not all listeners
    private onPlayerConnect: (player: PlayerConfig) => void;
    private onPlayerDisconnect: (sessionID: string) => void;
    private onServerPlayers: (players: PlayerConfig[]) => void;
    private onServerPing: (data: any, callback: Function) => void;

    // Listeners registered via registerSocketListener() - tracked so shutdown() can remove exactly
    // these, the same way, without every subclass having to hand-maintain its own matching .off() calls
    private trackedListeners: Array<{ event: string; handler: (...args: any[]) => void }> = [];

    // Containers for the different layers that make up the scene
    protected backgroundContainer: Phaser.GameObjects.Container;
    protected mainContainer: Phaser.GameObjects.Container;
    protected UIContainer: Phaser.GameObjects.Container;
    public topContainer: Phaser.GameObjects.Container;
    protected debugContainer: Phaser.GameObjects.Container;

    public soundManager: SoundManager;
    public rexUI!: any;
    public rexToggleSwitch!: any;
    public socket: Socket;
    protected roomID: string = '';

    // players will be overridden by any child scene - adapted for its own purposes
    public abstract players: Map<string, Phaser.GameObjects.Container>;
    protected playerConfigs: Map<string, PlayerConfig> = new Map<string, PlayerConfig>();
    public mySessionID: string | null = null;

    // TYPE is the type of screen we are showing, currently 'play' or 'host' (maybe 'admin', 'viewer' later)
    public TYPE: string;
    // Set true for a solo quiz session (one person, dual-registered server-side as both
    // host and player) - read by BaseQuestion.ts to decide whether to compose an
    // interactive answer-collection delegate into the host's own question screen.
    public isSolo: boolean = false;

    // The labelConfig/buttonConfig is used for text styles in the scene, properties can be overridden as needed
    public labelConfig: Phaser.Types.GameObjects.Text.TextStyle;
    public buttonConfig: Phaser.Types.GameObjects.Text.TextStyle;

    init(): void {
        console.log(`${this.scene.key}:: BaseScene.init: hello`);

        this.labelConfig = {
            fontFamily: '"Titan One", Arial',
            fontSize: this.getY(36),
            color: '#ffffff',
            stroke: '#000000',
            strokeThickness: 2,
            align: 'center',
        }
        // Similar for buttons
        this.buttonConfig = {
            fontFamily: '"Titan One", Arial',
            fontSize: this.getY(36),
            color: '#ffffff',
            stroke: '#000000',
            backgroundColor: '#0000FF',
            strokeThickness: 2,
            align: 'center',
            padding: { x: 30, y: 15 },
        };

        // Store the resize handler reference so it can be removed later
        this.resizeHandler = (gameSize: Phaser.Structs.Size) => {
            this.handleResizeDebouncer(gameSize);
        };
        // Add a resize listener
        this.scale.on('resize', this.resizeHandler);

        // and a shutdown event listener to clean up the resize listener
        // when the scene is shut down
        this.shutdownHandler = () => {
            this.shutdown();
        }
        this.events.on('shutdown', this.shutdownHandler);

        // Initialise the socket manager
        const plugin = this.plugins.get('SocketManagerPlugin') as SocketManagerPlugin;
        if (!plugin) throw new Error('SocketManagerPlugin not found');
        const socket = plugin.getSocket();
        if (!socket) throw new Error('Socket not initialized');
        this.socket = socket;

        // rexUI plugin is a scene plugin and available immediately as this.rexUI
        console.log(`${this.scene.key}:: BaseScene.init: plugins:`, this.rexUI);

        // Initialize the SoundManager
        this.soundManager = SoundManager.getInstance(this);

        // Ensure audio and game logic continues playing even when the tab is not active
        // This is critical for streaming via OBS when the admin is switching tabs
        if (this.sound) {
            this.sound.pauseOnBlur = false;
        }
        // Prevents the Phaser clock and physics from stopping when tab loses focus
        this.game.events.off('hidden');
        this.game.events.off('visible');
        // this.socket.onAny((event, ...args) => {
        //     console.log('BaseScene:: Socket event:', event, args);
        // });

        // Set up common socket event listeners
        // this.socket.on('hostconnect', this.handleHostConnect.bind(this));
        // Tempted to remove these and let only chil scenes handle them - risk of data getting out of sync
        // If ALL games had identical player configs and player objects then maybe BaseScene could centralise
        // But likely each game will have different player objects, design, style etc so just delegate to children
        this.onPlayerConnect = (player: PlayerConfig) => this.handlePlayerConnect(player);
        this.onPlayerDisconnect = (sessionID: string) => this.handlePlayerDisconnect(sessionID);
        this.onServerPlayers = (players: PlayerConfig[]) => {
            console.log('BaseScene:: server:players:', players);
            this.playerConfigs.clear();
            players.forEach((player: PlayerConfig) => this.handlePlayerConnect(player));
        };

        this.socket.on('playerconnect', this.onPlayerConnect);
        this.socket.on('playerdisconnect', this.onPlayerDisconnect);
        this.socket.on('server:players', this.onServerPlayers);

        // Initialize the ping test handler
        this.initPingTest();

        // Log all image loads and their texture keys to help debug image issues
        this.load.on('filecomplete-image', (key) => {
            const tex = this.textures.get(key);
            if (tex && tex.source && tex.source[0]) {
                console.log('Image Loaded:', key, tex.source[0].url);
            }
        });


    }

    preload(): void {
        this.load.image('audio-settings', '/assets/img/audio-settings.png');
    }

    create(): void {
        console.log(`${this.scene.key}:: BaseScene.create: hello`);

        this.game.events.on('hidden', () => {
            console.log('Game lost focus');
            this.socket.emit('consolelog', 'WakeLock:: game hidden - releasing');
            // Pause game, mute audio, etc.
            this.scene.pause();
            // Add overlay to highlight that game can no longer be controlled
            this.overlay = this.add.rectangle(0, 0, this.scale.width, this.scale.height, 0x000000, 0.1);
            this.releaseWakeLock();
        });

        this.game.events.on('visible', () => {
            console.log('Game gained focus');
            this.socket.emit('consolelog', 'WakeLock:: game visible - trying immediate request, then arming gesture fallback');
            // Resume game, unmute audio, etc.
            this.scene.resume();
            // Remove the overlay if it exists
            if (this.overlay) {
                this.overlay.destroy();
                this.overlay = null;
            }
            // Try immediately first - succeeds without a fresh gesture on some browsers (e.g.
            // desktop/Android Chrome). If it silently fails (iOS Safari requires transient user
            // activation), the armed fallback below catches it on the player's next tap instead
            // of leaving the screen able to sleep for the rest of the game.
            this.requestWakeLock();
            if (!__DEV__) {
                this.armWakeLockOnNextGesture();
            }
        });

        if (!this.backgroundContainer) {
            this.backgroundContainer = this.add.container(0, 0);
            this.add.existing(this.backgroundContainer);
        }
        if (!this.mainContainer) {
            this.mainContainer = this.add.container(0, 0);
            this.add.existing(this.mainContainer);
        }
        if (!this.UIContainer) {
            this.UIContainer = this.add.container(0, 0);
            this.add.existing(this.UIContainer);
        }
        if (!this.topContainer) {
            this.topContainer = this.add.container(0, 0);
            this.add.existing(this.topContainer);
        }

        // Especially on Apple devices we need to request wakelock only on user interaction.
        // We MUST use native DOM events here. Phaser's synthetic pointer events often lose the 
        // "transient user activation" token that iOS Safari strictly requires for permission APIs.
        if (__DEV__) {
            // Don't add wake lock or fullscreen - leave for production use only
        } else {
            // Playtesting going fullscreen not so useful
            // If playing on a laptop user wants to be able to switch tabs easily
            // On phones its only marginally useful - maybe just ignore...
            // this.requestFullscreenPortrait();
            this.armWakeLockOnNextGesture();
        }

        // Max debugging of all input events
        // This is VERY noisy so use with caution
        if (__DEV__ && 0) {
            this.enableInputDebug();
        }

        // UPDATE: Experimenting with the correct place to put this call - must be after eg socket is set up
        // Call handleResize immediately to set up the initial camera zoom and screen height
        this.handleResize(this.scale.gameSize);


    }

    private initPingTest(): void {

        // This event used by all games and all user types
        // Add handler for server-initiated ping tests
        if (!this.socket) {
            console.error('SocketManager: Socket not initialized for ping test');
            return;
        }

        console.log('SocketManager: initPingTest registering handler, socketId:', this.socket?.id);
        this.onServerPing = (data: any) => {
            console.log('Responding to ping test from server');
            this.socket.emit('client:pong', data.timestamp);
        };
        this.socket.off('server:ping', this.onServerPing);
        this.socket.on('server:ping', this.onServerPing);
    }

    // registerSocketListener
    // Use this instead of calling this.socket.on(...) directly for any listener a child scene
    // registers itself. The socket is a page-lifetime singleton and a scene's create() can run
    // more than once (eg a scene restart) — a plain socket.on() call would stack a duplicate
    // handler on every restart since nothing would ever remove the old one. Listeners registered
    // this way are automatically removed in shutdown(), so child scenes don't need to hand-write
    // matching .off() calls (and can't forget to).
    protected registerSocketListener(event: string, handler: (...args: any[]) => void): void {
        this.socket.on(event, handler);
        this.trackedListeners.push({ event, handler });
    }

    protected getDeviceType(): string {
        // Determine device type
        let device = 'unknown';

        if (/iPad/.test(navigator.userAgent)) {
            device = 'iPad';
        } else if (/iPhone|iPod/.test(navigator.userAgent)) {
            device = 'iPhone';
        } else if (/Android/.test(navigator.userAgent)) {
            device = 'Android';
        } else if (/Windows/.test(navigator.userAgent)) {
            device = 'Windows';
        } else if (/Macintosh/.test(navigator.userAgent)) {
            device = 'Mac';
        } else if (/Linux/.test(navigator.userAgent)) {
            device = 'Linux';
        }

        return device;
    }

    // Richer device info for telemetry - same OS detection as getDeviceType() plus browser and
    // viewport size. Kept separate from getDeviceType() since that's used elsewhere (wake lock/
    // fullscreen logging) purely as a plain string.
    protected getDeviceInfo(): { userAgent: string; OS: string; browser: string; viewportWidth: number; viewportHeight: number } {
        const userAgent = navigator.userAgent;

        let OS = 'unknown';
        if (/iPad/.test(userAgent)) {
            OS = 'iPad';
        } else if (/iPhone|iPod/.test(userAgent)) {
            OS = 'iPhone';
        } else if (/Android/.test(userAgent)) {
            OS = 'Android';
        } else if (/Windows/.test(userAgent)) {
            OS = 'Windows';
        } else if (/Macintosh/.test(userAgent)) {
            OS = 'Mac';
        } else if (/Linux/.test(userAgent)) {
            OS = 'Linux';
        }

        let browser = 'unknown';
        if (/Edge|Edg/.test(userAgent)) {
            browser = 'Edge';
        } else if (/Chrome/.test(userAgent) && !/Chromium|OPR|Edge/.test(userAgent)) {
            browser = 'Chrome';
        } else if (/Firefox/.test(userAgent) && !/Seamonkey/.test(userAgent)) {
            browser = 'Firefox';
        } else if (/Safari/.test(userAgent) && !/Chrome|Chromium|Edge|OPR/.test(userAgent)) {
            browser = 'Safari';
        } else if (/Opera|OPR/.test(userAgent)) {
            browser = 'Opera';
        } else if (/Trident|MSIE|IEMobile/.test(userAgent)) {
            browser = 'Internet Explorer';
        }

        return {
            userAgent,
            OS,
            browser,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight
        };
    }

    protected handlePlayerConnect(playerConfig: PlayerConfig): void {

        // Store the player config in the map
        this.playerConfigs.set(playerConfig.sessionID, playerConfig);
        console.log('BaseScene:: handlePlayerConnect:', { playerConfigs: this.playerConfigs });

    }
    protected handlePlayerDisconnect(sessionID: string): void {
        console.log('BaseScene: Player disconnected:', sessionID);

        if (sessionID) {
            const player = this.playerConfigs.get(sessionID);
            // We no longer remove player in case they re-join
            // this.playerConfigs.delete(sessionID);
        }
    }

    abstract getPlayerBySessionID(sessionID: string): Phaser.GameObjects.Container;

    // Return the map of player configs as a simple array
    getPlayerConfigsAsArray(): PlayerConfig[] {
        const playerConfigsArray: PlayerConfig[] = [];
        this.playerConfigs.forEach((playerConfig: PlayerConfig) => {
            playerConfigsArray.push(playerConfig);
        });
        return playerConfigsArray;
    }
    getPlayerConfigBySessionID(sessionID: string): PlayerConfig | undefined {
        return this.playerConfigs.get(sessionID);
    }

    private handleResizeDebouncer(gameSize: Phaser.Structs.Size): void {

        const now = Date.now();
        const timeSinceLastResize = now - this.lastResizeTime;
        this.lastResizeTime = now;

        // Cancel any existing timer
        if (this.resizeDebounceTimer) {
            clearTimeout(this.resizeDebounceTimer);
            this.resizeDebounceTimer = null;
        }

        // Set a new timer to process resize after 300ms of no events
        // Use window.setTimeout instead of this.time.delayedCall because this.time might not be ready in init()
        this.resizeDebounceTimer = window.setTimeout(() => {
            this.handleResize(gameSize);
            this.resizeDebounceTimer = null;
        }, 300);
    }

    handleResize(gameSize: Phaser.Structs.Size): void {

        // CRITICAL FIX: If a player is actively typing into an HTML input field on mobile, 
        // the software keyboard opening/closing will trigger window resizes. 
        // Re-scaling the Phaser DOM elements or camera during this animation 
        // forces the mobile browser to instantly abort the keyboard focus, 
        // creating an endless resize/reflow loop. 
        if (document.activeElement && document.activeElement.tagName === 'INPUT') {
            console.log(`${this.scene.key}:: BaseScene.handleResize: Ignored because HTML input is focused.`);
            if (this.socket) {
                this.socket.emit('consolelog', `${this.scene.key}:: BaseScene.handleResize: Ignored because HTML input is focused.`);
            }
            return;
        }

        this.resizeCount++;

        // gameSize width and height are the reported size of the canvas
        // However on iOS these values can be wrong - esp when in fullscreen mode
        // visualViewport is more reliable, so use this if it is available
        // UPDATE: DON'T use visualViewport just drop fullscreen / landscape lock for now
        let screenWidth = gameSize.width;
        let screenHeight = gameSize.height;

        // Safety check for 0 dimensions
        if (screenWidth === 0 || screenHeight === 0) {
            console.warn(`${this.scene.key}:: BaseScene.handleResize: Dimensions are 0, skipping resize.`);
            return;
        }

        const scaleX = screenWidth / 1920;
        const logicalHeight = screenHeight / scaleX;

        console.log(`${this.scene.key}:: BaseScene.handleResize:`, this.resizeCount, screenWidth, screenHeight, scaleX, logicalHeight);

        if (this.socket) {
            this.socket.emit('consolelog', `${this.scene.key}:: BaseScene.handleResize:, ${this.resizeCount}, ${gameSize.width}, ${gameSize.height}, ${scaleX}, ${logicalHeight}`);
        }

        // Set the camera properties
        const camera = this.cameras.main;
        camera.setOrigin(0, 0);
        camera.setZoom(scaleX);

        this.updateHeight(logicalHeight);

        // Add debugging graphics to show camera bounds
        if (__DEV__) {
            this.addDebugGraphics();
        }

        // Call the child scene render function to update any layout
        this.render();

    }

    addDebugGraphics(): void {

        if (this.debugContainer) {
            this.debugContainer.removeAll(true);
        } else {
            this.debugContainer = this.add.container(0, 0);
        }

        // Add a small rectangle at each corner of the screen to show corners
        const cornerSize = 80;
        const corners = [
            { x: 0, y: 0 },
            { x: 1920, y: 0 },
            { x: 0, y: this.getY(1080) },
            { x: 1920, y: this.getY(1080) }
        ];
        corners.forEach(corner => {
            const graphics = this.add.graphics();
            graphics.fillStyle(0x00ff00, 1);
            graphics.fillRect(corner.x - cornerSize / 2, corner.y - cornerSize / 2, cornerSize, cornerSize);
            this.debugContainer.add(graphics);
        });
        const graphics = this.add.graphics();
        graphics.lineStyle(4, 0xffff00, 1);
        graphics.moveTo(0, 0);
        graphics.lineTo(1920, this.getY(1080));
        graphics.strokePath();
        graphics.moveTo(1920, 0);
        graphics.lineTo(0, this.getY(1080));
        graphics.strokePath();
        this.debugContainer.add(graphics);

    }


    enableInputDebug() {

        // Pointer events - manually list the events we want to debug
        const pointerEvents = [
            'pointerdown',
            'pointerup',
            'pointermove',
            'pointerover',
            'pointerout',
            'dragstart',
            'drag',
            'dragend',
            'drop',
            'pointerenter',
            'pointerleave',
            'pointercancel',
            'pointerupoutside',
            'pointerdownoutside',
            'gameout',
            'gameover'
        ];
        pointerEvents.forEach(eventName => {
            this.input.on(eventName, (...args) => {
                this.socket?.emit('consolelog', `[Pointer Event] ${eventName}, ${args}`);
            });
        });

        // Multi-touch events
        this.input.on('pointer1down', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer1down, ${args}`);
        });
        this.input.on('pointer2down', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer2down, ${args}`);
        });
        this.input.on('pointer3down', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer3down, ${args}`);
        });
        this.input.on('pointer1up', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer1up, ${args}`);
        });
        this.input.on('pointer2up', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer2up, ${args}`);
        });
        this.input.on('pointer3up', (...args) => {
            this.socket?.emit('consolelog', `[Pointer Event] pointer3up, ${args}`);
        });

        // Keyboard events
        const kb = this.input.keyboard;
        ['keydown', 'keyup'].forEach(eventName => {
            kb.on(eventName, (event) => {
                this.socket?.emit('consolelog', `[Keyboard Event] ${eventName}, ${event.key}, ${event}`);
            });
        });
    }

    public registerGlobalKeypressHandler(handler: (event: KeyboardEvent) => void): void {
        // General keyboard listener - useful for keyboard control
        // Don't do anything unless we have a scene.input object
        if (this.input && this.input.keyboard) {
            if (this.globalKeypressHandler) {
                this.input.keyboard.off('keydown', this.globalKeypressHandler, this);
            }
            if (handler) {
                this.globalKeypressHandler = handler;
            }
            if (this.globalKeypressHandler) {
                this.input.keyboard.on('keydown', this.globalKeypressHandler, this);
            }
        }
    }

    public deregisterGlobalKeypressHandler(): void {
        if (this.input?.keyboard && this.globalKeypressHandler) {
            this.input.keyboard.off('keydown', this.globalKeypressHandler, this);
        }
    }


    updateHeight(newHeight: number): void {
        console.log('BaseScene:: updateHeight:', newHeight);
        this.currentHeight = newHeight;
    }

    getY(logicalY: number): number {
        const scaleFactor = this.getScaleFactor();
        return logicalY * scaleFactor;
    }

    // getScaleFactor - this hardcodes 1080 as the logical height
    getScaleFactor(): number {
        return this.currentHeight / 1080;
    }

    /**
     * Reparents a game object into a new container while maintaining its world position.
     * This handles any scaling, rotation, or nesting offsets automatically.
     */
    public reparentObject(child: any, newParent: Phaser.GameObjects.Container): void {
        if (!child || !newParent) return;

        // 1. Get the current world position of the child
        const matrix = child.getWorldTransformMatrix();
        const worldX = matrix.tx;
        const worldY = matrix.ty;

        // 2. Add to new container (this resets x/y relative to new parent)
        newParent.add(child);

        // 3. Convert that world position back into the new parent's local space
        const localPoint = newParent.getLocalPoint(worldX, worldY);
        child.setPosition(localPoint.x, localPoint.y);
    }

    isPortrait(): boolean {
        // Check both window dimensions and orientation API
        const windowPortrait = window.innerHeight > window.innerWidth;

        if (__DEV__) {
            console.log('BaseScene:: isPortrait check: window dimensions:', window.innerWidth, window.innerHeight, 'windowPortrait:', windowPortrait);
            return windowPortrait;
        }

        // Use orientation API if available (more reliable)
        if (screen.orientation) {
            const orientationType = screen.orientation.type;
            console.log('BaseScene:: isPortrait returning (orientationType):', orientationType.includes('portrait'));
            return orientationType.includes('portrait');
        }

        console.log('BaseScene:: isPortrait returning (window dimensions):', windowPortrait);
        // Fallback to window dimensions
        return windowPortrait;
    }

    // Function returns a useful number that can be used to scale UI elements especially for mobile browsers which can be very thin/tall and need heavy adjustment
    getUIScaleFactor(): number {
        const aspectRatio = this.scale.width / this.scale.height;

        // Simple formula: 2.0 - ratio (clamped between 1.0 and ~2.5)
        // Thinner screens (lower ratio) get higher scale factor
        // Idea is it provides a good scale between landscape/portrait extremes
        // Landscape returns ~1.0, Portrait returns ~2.5 so 800width becomes ~1800px  
        return Math.min(2.5, Math.max(1.0, 3.2 - 2 * aspectRatio));
    }     

    /**
     * getPhysicalScale
     * Returns a scale factor designed to keep interactive elements at a consistent
     * physical (CSS-pixel) size regardless of camera zoom.
     *
     * Formula: 1 / cameraZoom
     *
     * cameraZoom is already computed from screenWidth in CSS px (see handleResize), so 1/zoom
     * alone converts a logical-canvas unit to a constant CSS-px size - no separate devicePixelRatio
     * compensation is needed (a prior version of this formula multiplied by 1/dpr as well, which
     * double-compensated and made elements too small on high-DPR devices).
     */
    getPhysicalScale(): number {
        const cameraZoom = this.cameras.main.zoom || 1;
        return 1 / cameraZoom;
    }

    /**
     * cssPxToLogical
     * Converts a target CSS-px size into logical Phaser world units, clamped to [minPx, maxPx]
     * as a safety floor/ceiling. Use for any UI size derived from a proportion of available
     * screen space, so it never drops below a touch-target-safe minimum or balloons past a
     * sensible maximum on unusually large screens (e.g. a laptop-as-player window).
     */
    cssPxToLogical(cssPx: number, minPx: number, maxPx: number): number {
        const clampedPx = Phaser.Math.Clamp(cssPx, minPx, maxPx);
        return clampedPx * this.getPhysicalScale();
    }

    /**
     * getContainerScreenRect
     * Computes the actual on-screen CSS-px rectangle a local-space rect (centered on a
     * container's own origin) currently occupies, accounting for that container's full world
     * transform (nesting, position, scale) plus the camera's zoom and the canvas's own position
     * on the page. For native DOM overlays (e.g. Number/Text's <input>/<button>, which bypass
     * Phaser's scene graph entirely) that need to sit correctly within whatever slot they're
     * actually given - a full player screen, a host-shared slot, or a solo delegate slot -
     * instead of assuming they own the whole viewport. localWidth/localHeight are in the
     * container's own local (pre-scale) units. Deliberately narrow (ground rule 4): only
     * answers "where is this container right now, in CSS px" - not a general transform utility.
     */
    getContainerScreenRect(container: Phaser.GameObjects.Container, localWidth: number, localHeight: number): { left: number; top: number; width: number; height: number } {
        const matrix = container.getWorldTransformMatrix();
        const topLeft = matrix.transformPoint(-localWidth / 2, -localHeight / 2);
        const bottomRight = matrix.transformPoint(localWidth / 2, localHeight / 2);

        const zoom = this.cameras.main.zoom || 1;
        const canvasRect = this.game.canvas.getBoundingClientRect();

        return {
            left: canvasRect.left + topLeft.x * zoom,
            top: canvasRect.top + topLeft.y * zoom,
            width: (bottomRight.x - topLeft.x) * zoom,
            height: (bottomRight.y - topLeft.y) * zoom
        };
    }



    // Arms a listener that requests the wake lock on the player's next tap/click. The Wake Lock
    // API requires a fresh user gesture to succeed on many browsers (iOS Safari especially -
    // confirmed in practice by "Permission was denied" failures there) - this is what lets it
    // actually reacquire after being released (e.g. on visibilitychange), instead of only ever
    // working once at scene start.
    private wakeLockGestureArmed = false;
    private armWakeLockOnNextGesture(): void {
        if (this.wakeLockGestureArmed) {
            this.socket.emit('consolelog', 'WakeLock:: already armed, skipping re-arm');
            return;
        }
        this.wakeLockGestureArmed = true;
        this.socket.emit('consolelog', 'WakeLock:: armed gesture fallback listener');
        const reacquire = async () => {
            this.socket.emit('consolelog', 'WakeLock:: gesture fired, attempting reacquire');
            // iOS/iPadOS Safari doesn't reliably grant transient activation on the very first
            // gesture after a visibility change (documented WebKit quirk - the first touch after
            // regaining focus often doesn't carry it, a later one usually does) - only disarm
            // once a request actually succeeds, so a failed attempt leaves the listener live for
            // the player's next tap to retry, rather than giving up after one failed shot.
            await this.requestWakeLock();
            if (BaseScene.wakeLock !== null) {
                this.socket.emit('consolelog', 'WakeLock:: reacquire succeeded, disarming gesture fallback');
                this.wakeLockGestureArmed = false;
                this.game.canvas.removeEventListener('click', reacquire);
                this.game.canvas.removeEventListener('touchend', reacquire);
            } else {
                this.socket.emit('consolelog', 'WakeLock:: reacquire failed, staying armed for next gesture');
            }
        };
        this.game.canvas.addEventListener('click', reacquire);
        this.game.canvas.addEventListener('touchend', reacquire);
    }

    private async requestWakeLock(): Promise<void> {

        this.socket.emit('consolelog', `WakeLock:: requestWakeLock() called - currentlyHeld=${BaseScene.wakeLock !== null}`);

        // Log if wake lock is available
        if (!('wakeLock' in navigator)) {
            console.log('Wake lock API not supported on this device');
            this.socket.emit('consolelog', `Wake lock API not supported: ${this.getDeviceType()} : ${window.isSecureContext}`);
            journal('wakelock', { result: 'unsupported' });
            return;
        }
        if (BaseScene.wakeLock === null && 'wakeLock' in navigator) {
            try {
                BaseScene.wakeLock = await navigator.wakeLock.request('screen');
                console.log('Wake lock activated');
                this.socket.emit('consolelog', `Wake lock active: ${this.getDeviceType()}`);
                journal('wakelock', { result: 'granted' });
                // The browser can also release it on its own (e.g. when the page is hidden) - record that too
                BaseScene.wakeLock?.addEventListener?.('release', () => journal('wakelock', { result: 'released' }));
            } catch (err: any) {
                console.error('Wake lock request failed:', err);
                journal('wakelock', { result: 'failed', error: `${err?.name || ''} ${err?.message || err}`.slice(0, 120) });
                // err.message alone tends to be a generic "Permission was denied" on WebKit
                // regardless of the specific cause - log the state that actually distinguishes
                // the remaining candidates (insecure context, document not yet visible, standalone
                // PWA vs normal tab) instead of guessing blind on the next failure.
                this.socket.emit('consolelog', `Wake lock failed: ${err?.name || ''} ${err?.message || err} | secureContext=${window.isSecureContext} visibilityState=${document.visibilityState} standalone=${(navigator as any).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches}`);
            }
        } else {
            this.socket.emit('consolelog', 'WakeLock:: requestWakeLock() no-op, already held');
        }
    }

    private async releaseWakeLock(): Promise<void> {
        this.socket.emit('consolelog', `WakeLock:: releaseWakeLock() called - currentlyHeld=${BaseScene.wakeLock !== null}`);
        if (BaseScene.wakeLock !== null) {
            try {
                await BaseScene.wakeLock.release();
                BaseScene.wakeLock = null;
                console.log('Wake lock released');
                this.socket.emit('consolelog', `Wake lock released: ${this.getDeviceType()}`);
            } catch (err: any) {
                console.error('Wake lock release failed:', err);
            }
        }
    }

    private requestFullscreenPortrait(): void {

        const device = this.getDeviceType();
        const canvas = this.game.canvas;

        try {
            if (document.fullscreenElement) {
                console.log('Already in fullscreen mode');
                this.requestOrientationLock();
                return;
            }

            // Call fullscreen request SYNCHRONOUSLY - no await!
            let fullscreenPromise: Promise<void> | undefined;

            if (canvas.requestFullscreen) {
                fullscreenPromise = canvas.requestFullscreen();
            } else if ((canvas as any).webkitRequestFullscreen) {
                fullscreenPromise = (canvas as any).webkitRequestFullscreen();
            } else if ((canvas as any).mozRequestFullScreen) {
                fullscreenPromise = (canvas as any).mozRequestFullScreen();
            } else if ((canvas as any).msRequestFullscreen) {
                fullscreenPromise = (canvas as any).msRequestFullscreen();
            }

            // Handle the promise AFTER the synchronous call
            if (fullscreenPromise) {
                fullscreenPromise
                    .then(() => {
                        console.log('✅ Fullscreen activated');
                        this.socket.emit('consolelog', `✅ Fullscreen activated: ${device}`);

                        // Now request orientation lock
                        this.requestOrientationLock();
                    })
                    .catch((err: any) => {
                        console.warn('Fullscreen request failed:', err.message);
                        this.socket.emit('consolelog', `⚠️ Fullscreen failed: ${device} - ${err.message}`);
                    });
            } else {
                console.warn('Fullscreen API not available');
                this.socket.emit('consolelog', `⚠️ Fullscreen not available: ${device}`);
            }

        } catch (err: any) {
            console.error('Fullscreen request error:', err.message);
            this.socket.emit('consolelog', `❌ Fullscreen error: ${device} - ${err.message}`);
        }
    }
    private async requestOrientationLock(): Promise<void> {

        if (!screen.orientation || !screen.orientation.lock) {
            console.log('Screen Orientation API not supported');
            this.socket.emit('consolelog', 'Screen Orientation API not supported');
            return;
        }

        try {
            await screen.orientation.lock('portrait');
            console.log('✅ Orientation locked to portrait');
            this.socket.emit('consolelog', 'Orientation locked: portrait');
        } catch (err: any) {
            console.warn('Orientation lock not available:', err.message);
            this.socket.emit('consolelog', `Orientation lock failed: ${err.message}`);
            // Not critical - CSS fallback handles it
        }
    }

    shutdown(): void {
        console.log(`BaseScene:: shutdown`);

        // Clear any pending resize timer
        if (this.resizeDebounceTimer) {
            clearTimeout(this.resizeDebounceTimer);
            this.resizeDebounceTimer = null;
        }

        // Remove the resize listener
        this.scale.off('resize', this.resizeHandler);
        this.events.off('shutdown', this.shutdownHandler);

        // Remove only the listeners registered by BaseScene.
        // The socket is a shared singleton — removeAllListeners() must never be called here.
        if (this.socket) {
            this.socket.off('playerconnect', this.onPlayerConnect);
            this.socket.off('playerdisconnect', this.onPlayerDisconnect);
            this.socket.off('server:players', this.onServerPlayers);
            this.socket.off('server:ping', this.onServerPing);

            // And every listener a child scene registered via registerSocketListener()
            this.trackedListeners.forEach(({ event, handler }) => this.socket.off(event, handler));
            this.trackedListeners = [];
        }

        // Release wake lock if it exists
        if (BaseScene.wakeLock && typeof BaseScene.wakeLock.release === 'function') {
            BaseScene.wakeLock.release()
                .then(() => console.log('Wake lock released on scene shutdown'))
                .catch((err: any) => console.error('Error releasing wake lock:', err));
        }

        // Call the child scene shutdown method to allow them to clean up
        this.sceneShutdown();
    }

    // Abstract methods for child scenes to implement
    protected abstract sceneShutdown(): void;
    protected abstract render(): void;

}

