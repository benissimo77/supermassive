import type { Socket } from 'socket.io-client';

// Connection journal
// A small record of what this page, the network and the socket were doing, so that after a play-test
// we can tell WHY a client dropped - page hidden? frozen by the OS? network gone? main thread stalled?
// wake lock refused? - instead of guessing. Used by every game (installed once by SocketManagerPlugin).
//
// Kept in sessionStorage so it survives a page refresh, and sent to the server ('client:journal')
// after every (re)connect and every 15s while connected; entries are only removed once the server acks.

type Entry = { n: number; t: number; type: string; vis: string; [key: string]: any };

const STORAGE_KEY = 'sm_connection_journal';
const MAX_ENTRIES = 500;
const MAX_BATCH = 200;
const FLUSH_INTERVAL_MS = 15000;
const STALL_CHECK_MS = 1000;
const STALL_THRESHOLD_MS = 2000;
const LONG_TASK_THRESHOLD_MS = 200;
// Events not worth journalling (high-frequency or the journal's own traffic)
const IGNORED_EVENTS = new Set(['server:ping', 'client:pong', 'client:journal', 'consolelog']);

let entries: Entry[] = loadEntries();
let seq = entries.length > 0 ? entries[entries.length - 1].n : 0;
let socketRef: Socket | null = null;
let flushInFlight = false;

function loadEntries(): Entry[] {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function saveEntries(): void {
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch (e) {
        // storage full/unavailable (private mode) - journal still works in memory
    }
}

// journal
// Record one entry. Safe to call from anywhere (scenes included) - never throws.
export function journal(type: string, data: Record<string, any> = {}): void {
    try {
        seq++;
        entries.push({ n: seq, t: Date.now(), type, vis: document.visibilityState, ...data });
        if (entries.length > MAX_ENTRIES) {
            entries.splice(0, entries.length - MAX_ENTRIES);
        }
        saveEntries();
    } catch (e) {
        // never let diagnostics break the game
    }
}

function getContext(): Record<string, any> {
    const connection = (navigator as any).connection;
    return {
        effectiveType: connection?.effectiveType ?? null,
        downlink: connection?.downlink ?? null,
        rtt: connection?.rtt ?? null,
        saveData: connection?.saveData ?? null,
        standalone: (navigator as any).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true
    };
}

function flush(): void {
    if (!socketRef || !socketRef.connected || flushInFlight || entries.length === 0) return;
    const batch = entries.slice(0, MAX_BATCH);
    const lastSent = batch[batch.length - 1].n;
    flushInFlight = true;
    socketRef.timeout(5000).emit('client:journal', { entries: batch, context: getContext() }, (err: any) => {
        flushInFlight = false;
        if (err) return; // not acked - keep entries, retry next flush
        // Remove by sequence number - entries may have been appended (or trimmed) while in flight
        entries = entries.filter(e => e.n > lastSent);
        saveEntries();
        // More left over (e.g. a long offline spell) - keep draining
        if (entries.length > 0) flush();
    });
}

// installConnectionJournal
// Call once per page with the shared socket.
export function installConnectionJournal(socket: Socket): void {
    if (socketRef) return;
    socketRef = socket;

    // 'reload' here tells us the player hit refresh, 'navigate' a fresh visit, 'back_forward' a bfcache/history return
    const navEntry = performance.getEntriesByType?.('navigation')?.[0] as any;
    journal('page:load', { nav: navEntry?.type ?? null, path: location.pathname, ...getContext() });

    // Page lifecycle
    document.addEventListener('visibilitychange', () => journal('page:visibility'));
    window.addEventListener('pagehide', (e) => journal('page:hide', { persisted: e.persisted }));
    window.addEventListener('pageshow', (e) => journal('page:show', { persisted: e.persisted }));
    document.addEventListener('freeze', () => journal('page:freeze'));
    document.addEventListener('resume', () => journal('page:resume'));
    window.addEventListener('online', () => journal('net:online'));
    window.addEventListener('offline', () => journal('net:offline'));
    window.addEventListener('focus', () => journal('page:focus'));
    window.addEventListener('blur', () => journal('page:blur'));

    // Uncaught JavaScript errors - a screen that silently fails to draw (eg a replayed screen throwing
    // half-way) otherwise leaves no trace at all
    window.addEventListener('error', (e) => journal('js:error', {
        message: String(e.message).slice(0, 200),
        at: `${String(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno}`
    }));
    window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => journal('js:error', {
        message: String((e.reason && (e.reason.stack || e.reason.message)) || e.reason).slice(0, 200),
        at: 'promise'
    }));

    // Socket lifecycle, as the client sees it
    socket.on('connect', () => {
        journal('socket:connect', {
            socketID: socket.id,
            recovered: (socket as any).recovered === true,
            transport: (socket.io as any).engine?.transport?.name ?? null
        });
        flush();
    });
    socket.on('disconnect', (reason: string) => journal('socket:disconnect', { reason }));
    socket.on('connect_error', (err: any) => journal('socket:connect_error', { message: String(err?.message ?? err).slice(0, 120) }));
    socket.io.on('reconnect_attempt', (attempt: number) => journal('socket:reconnect_attempt', { attempt }));

    // Every game event received/sent - lets us line up the server journal ('out') against what actually
    // arrived here ('rx'). 'tx' while disconnected means socket.io buffered it to send on reconnect.
    socket.onAny((event: string) => {
        if (!IGNORED_EVENTS.has(event)) journal('rx', { ev: event });
    });
    socket.onAnyOutgoing((event: string) => {
        if (!IGNORED_EVENTS.has(event)) journal('tx', { ev: event, connected: socket.connected });
    });

    // Main-thread stall detector: a 1s timer that fired much later than 1s means the page was blocked,
    // throttled (hidden tab) or frozen (mobile background) for that long.
    let lastTick = performance.now();
    setInterval(() => {
        const now = performance.now();
        const drift = now - lastTick - STALL_CHECK_MS;
        lastTick = now;
        if (drift > STALL_THRESHOLD_MS) {
            journal('stall', { ms: Math.round(drift) });
        }
    }, STALL_CHECK_MS);

    // Long tasks (Chrome/Android/desktop - not Safari): JS work that blocked the main thread
    try {
        const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                if (entry.duration > LONG_TASK_THRESHOLD_MS) {
                    journal('longtask', { ms: Math.round(entry.duration) });
                }
            }
        });
        observer.observe({ type: 'longtask', buffered: true } as any);
    } catch (e) {
        // not supported
    }

    setInterval(flush, FLUSH_INTERVAL_MS);
}
