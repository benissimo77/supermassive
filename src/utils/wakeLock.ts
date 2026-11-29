import { journal } from './connectionJournal';

// Screen wake lock - keep the phone's screen on for the whole page, so it doesn't auto-lock mid-quiz
// (a locked phone suspends the page and kills its connection). Used by every game: installed once per
// page by SocketManagerPlugin, deliberately NOT tied to Phaser scenes (scene changes used to release it
// without ever asking again).
//
// Browsers release the lock by themselves whenever the page is hidden, and some (iOS Safari) only grant
// it during a genuine user gesture. So: ask when the page becomes visible (enough on desktop/Android),
// and on EVERY tap/click/key anywhere on the page while we don't hold it. The gesture listeners sit on
// the document in the capture phase, so they run before Phaser (or any element) handles the event.
// Every attempt is journalled with what triggered it and whether the browser considered it a user
// gesture (navigator.userActivation), so play-test data shows exactly why a request failed.

let sentinel: any = null;
let requesting = false;
let failures = 0;

function isHeld(): boolean {
    return sentinel !== null && sentinel.released !== true;
}

async function acquire(trigger: string): Promise<void> {
    if (isHeld() || requesting) return;
    if (document.visibilityState !== 'visible') return;
    if (!('wakeLock' in navigator)) return;

    // Captured synchronously, before the request - this is the activation state the browser judges
    const userActivation = (navigator as any).userActivation;
    const activation = userActivation ? { active: userActivation.isActive, hasBeen: userActivation.hasBeenActive } : null;

    requesting = true;
    try {
        sentinel = await (navigator as any).wakeLock.request('screen');
        journal('wakelock', { result: 'granted', trigger, activation, afterFailures: failures });
        failures = 0;
        sentinel.addEventListener('release', () => {
            journal('wakelock', { result: 'released' });
            sentinel = null;
        });
    } catch (err: any) {
        failures++;
        // Don't flood the journal if every tap fails - the first few and then every 10th say enough
        if (failures <= 3 || failures % 10 === 0) {
            journal('wakelock', {
                result: 'failed',
                trigger,
                activation,
                failures,
                error: `${err?.name || ''} ${err?.message || err}`.slice(0, 120)
            });
        }
    } finally {
        requesting = false;
    }
}

// installWakeLock - call once per page
let installed = false;
export function installWakeLock(): void {
    if (installed) return;
    installed = true;

    if (!('wakeLock' in navigator)) {
        journal('wakelock', { result: 'unsupported', secureContext: window.isSecureContext });
        return;
    }

    // Gestures: try on every one while not held (a no-op check when we already hold it)
    ['pointerup', 'touchend', 'click', 'keydown'].forEach((type) => {
        document.addEventListener(type, () => acquire(type), { capture: true, passive: true });
    });

    // Page back in view - the browser dropped the lock when it was hidden
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') acquire('visible');
    });
    window.addEventListener('pageshow', () => acquire('pageshow'));

    // And straight away (works without a gesture on desktop/Android)
    acquire('load');
}
