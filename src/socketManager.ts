import { io, Socket } from 'socket.io-client';
import Phaser from 'phaser';
import { installConnectionJournal } from './utils/connectionJournal';

declare const __DEV__: boolean;

export default class SocketManagerPlugin extends Phaser.Plugins.BasePlugin {
    private socket: Socket | undefined;

    constructor(pluginManager: Phaser.Plugins.PluginManager) {
        super(pluginManager);
        console.log('SocketManagerPlugin constructor');
    }

    init(): void {

        this.socket = io(); // Initialize the socket connection

        console.log('SocketManagerPlugin:: init socketId:', this.socket?.id);

        this.socket.on('connect', () => {
            console.log('SocketManager: Connected to server:');
        });

        // Record page/network/socket lifecycle for telemetry (see utils/connectionJournal.ts)
        installConnectionJournal(this.socket);

        // Dev-only console helpers for testing reconnection/resync - DevTools "Offline" does NOT cut an
        // already-open WebSocket (nor localhost traffic), so it can't be used to simulate a drop.
        //   smDebug.drop(10) - disconnect for 10s then reconnect (a real outage: server sees the disconnect)
        //   smDebug.blip()   - kill the transport only; socket.io reconnects at once (network blip / phone resume)
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
            const socket = this.socket;
            (window as any).smDebug = {
                drop: (seconds: number = 10) => {
                    console.log(`smDebug: dropping connection for ${seconds}s`);
                    socket.disconnect();
                    setTimeout(() => socket.connect(), seconds * 1000);
                },
                blip: () => {
                    console.log('smDebug: closing transport');
                    (socket.io as any).engine?.close();
                }
            };
        }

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