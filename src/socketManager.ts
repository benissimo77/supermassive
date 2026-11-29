import { io, Socket } from 'socket.io-client';
import Phaser from 'phaser';
import { installConnectionJournal, journal } from './utils/connectionJournal';
import { installWakeLock } from './utils/wakeLock';

declare const __DEV__: boolean;

export default class SocketManagerPlugin extends Phaser.Plugins.BasePlugin {
    private socket: Socket | undefined;
    // Set by the dev-only smDebug.drop() so the wake probe doesn't reconnect during a deliberate outage
    private debugHoldOffline = false;

    constructor(pluginManager: Phaser.Plugins.PluginManager) {
        super(pluginManager);
        console.log('SocketManagerPlugin constructor');
    }

    init(): void {

        // Initialize the socket connection. Reconnect quickly: the defaults (1s first delay, backing off to
        // 5s) leave a player staring at a stale screen; a dropped game client should be back in ~0.5-2s.
        // (Transports left at the default polling-then-upgrade: the socket is usable after the first
        // polling handshake anyway, and polling stays the fallback for networks that block WebSockets.)
        this.socket = io({
            reconnectionDelay: 500,
            reconnectionDelayMax: 2000
        });

        console.log('SocketManagerPlugin:: init socketId:', this.socket?.id);

        this.socket.on('connect', () => {
            console.log('SocketManager: Connected to server:');
        });

        // Record page/network/socket lifecycle for telemetry (see utils/connectionJournal.ts)
        installConnectionJournal(this.socket);

        // Check the connection the moment the page comes back (see installWakeProbe)
        this.installWakeProbe(this.socket);

        // Keep the screen on for the whole page (see utils/wakeLock.ts)
        installWakeLock();

        // Dev-only console helpers for testing reconnection/resync - DevTools "Offline" does NOT cut an
        // already-open WebSocket (nor localhost traffic), so it can't be used to simulate a drop.
        //   smDebug.drop(10) - disconnect for 10s then reconnect (a real outage: server sees the disconnect)
        //   smDebug.blip()   - kill the transport only; socket.io reconnects at once (network blip / phone resume)
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
            const socket = this.socket;
            (window as any).smDebug = {
                drop: (seconds: number = 10) => {
                    console.log(`smDebug: dropping connection for ${seconds}s`);
                    // Hold the wake probe off too, or switching back to this tab would reconnect early
                    this.debugHoldOffline = true;
                    socket.disconnect();
                    setTimeout(() => {
                        this.debugHoldOffline = false;
                        socket.connect();
                    }, seconds * 1000);
                },
                blip: () => {
                    console.log('smDebug: closing transport');
                    (socket.io as any).engine?.close();
                }
            };
        }

    }

    // installWakeProbe
    // When a page comes back (unhidden, restored from the back/forward cache, network back, unfrozen) its
    // socket can LOOK connected but be dead - mobile browsers kill the connections of suspended pages, and
    // the client would only notice at its next heartbeat timeout (up to ~20s). So ask the server for an
    // immediate reply; if none arrives in time, close the transport, which makes socket.io reconnect at
    // once - and every (re)connect triggers a full state resync (see QuizHostScene/QuizPlayScene).
    private installWakeProbe(socket: Socket): void {
        const PROBE_TIMEOUT_MS = 2000;
        let probing = false;

        const probe = (reason: string) => {
            if (this.debugHoldOffline) return;
            if (!socket.connected) {
                // Already known to be down - skip any remaining reconnect backoff and try right now
                journal('probe:reconnect-now', { reason });
                socket.disconnect().connect();
                return;
            }
            if (probing) return;
            probing = true;
            const started = Date.now();
            socket.timeout(PROBE_TIMEOUT_MS).emit('client:probe', (err: any) => {
                probing = false;
                if (!err) {
                    journal('probe:ok', { reason, ms: Date.now() - started });
                    return;
                }
                journal('probe:failed', { reason });
                (socket.io as any).engine?.close();
            });
        };

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') probe('visible');
        });
        window.addEventListener('pageshow', (e) => {
            if (e.persisted) probe('pageshow');
        });
        window.addEventListener('online', () => probe('online'));
        document.addEventListener('resume', () => probe('resume'));
    }

    getSocket(): Socket | undefined {
        return this.socket;
    }

    disconnect(): void {
        if (this.socket) {
            this.socket.disconnect();
        }
    }
}

console.log('SocketManager loaded...'); 