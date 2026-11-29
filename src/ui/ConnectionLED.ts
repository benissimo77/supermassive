import Phaser from 'phaser';
import type { Socket } from 'socket.io-client';

// ConnectionLED
// A small status light for the connection: green = connected, amber (pulsing) = reconnecting,
// grey = offline (disconnected for a while, or the browser itself reports no network).
// Listens to the socket itself - a scene just creates it, adds it to a container and positions it
// (fixed size; reposition in the scene's render/layout on resize).
const COLOR_CONNECTED = 0x33dd55;
const COLOR_RECONNECTING = 0xffaa22;
const COLOR_OFFLINE = 0x777777;
// After this long still disconnected, amber "reconnecting" becomes grey "offline"
const OFFLINE_AFTER_MS = 10000;

export class ConnectionLED extends Phaser.GameObjects.Container {
    private dot: Phaser.GameObjects.Arc;
    private socket: Socket;
    private disconnectedAt: number | null = null;
    private pulse: Phaser.Tweens.Tween | null = null;
    private lastColor: number = -1;

    constructor(scene: Phaser.Scene, socket: Socket, radius: number) {
        super(scene, 0, 0);
        this.socket = socket;

        this.dot = scene.add.circle(0, 0, radius, COLOR_CONNECTED);
        this.dot.setStrokeStyle(Math.max(2, radius / 4), 0x000000, 0.6);
        this.add(this.dot);

        if (!socket.connected) {
            this.disconnectedAt = Date.now();
        }

        const onConnect = () => { this.disconnectedAt = null; this.refresh(); };
        const onDisconnect = () => { this.disconnectedAt = Date.now(); this.refresh(); };
        const onNetworkChange = () => this.refresh();
        socket.on('connect', onConnect);
        socket.on('disconnect', onDisconnect);
        window.addEventListener('online', onNetworkChange);
        window.addEventListener('offline', onNetworkChange);
        // Re-check once a second so amber turns grey after OFFLINE_AFTER_MS
        const timer = scene.time.addEvent({ delay: 1000, loop: true, callback: () => this.refresh() });

        this.once(Phaser.GameObjects.Events.DESTROY, () => {
            socket.off('connect', onConnect);
            socket.off('disconnect', onDisconnect);
            window.removeEventListener('online', onNetworkChange);
            window.removeEventListener('offline', onNetworkChange);
            timer.remove();
            this.pulse?.remove();
        });
        // Make sure the socket/window listeners above go when the scene does
        scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.destroy());

        this.refresh();
    }

    // flash - draw the eye to the LED (eg host pressed a key while offline, which is ignored)
    flash(): void {
        this.scene.tweens.add({
            targets: this.dot,
            scale: { from: 2.5, to: 1 },
            duration: 400,
            ease: 'Back.Out'
        });
    }

    private refresh(): void {
        let color = COLOR_CONNECTED;
        if (!this.socket.connected) {
            const longDisconnected = this.disconnectedAt !== null && Date.now() - this.disconnectedAt > OFFLINE_AFTER_MS;
            color = (!navigator.onLine || longDisconnected) ? COLOR_OFFLINE : COLOR_RECONNECTING;
        }
        if (color === this.lastColor) return;
        this.lastColor = color;
        this.dot.setFillStyle(color);

        // Pulse only while reconnecting
        this.pulse?.remove();
        this.pulse = null;
        this.dot.setAlpha(1);
        if (color === COLOR_RECONNECTING) {
            this.pulse = this.scene.tweens.add({
                targets: this.dot,
                alpha: 0.35,
                duration: 500,
                yoyo: true,
                repeat: -1
            });
        }
    }
}
