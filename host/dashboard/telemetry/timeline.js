// Game Timeline page - merges the server event journal (gameevents.events, see Room.logEvent) with each
// client's own connection journal (telemetry.clients[sid].journal, see src/utils/connectionJournal.ts).
// Plain static module (no build step) served from /host/dashboard/telemetry/timeline.js.

const MAX_ROWS = 5000;

// Server-side 'out' events that clients deliberately don't journal as 'rx' - excluded from sent/received counts
const NOT_JOURNALLED = new Set(['server:ping']);

let current = null;   // the loaded journal document
let rows = [];        // merged timeline rows
let names = {};       // sessionID -> display name

function el(tag, text, className) {
    const e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = String(text);
    if (className) e.className = className;
    return e;
}

function fmtRel(ms) {
    const sign = ms < 0 ? '-' : '';
    const abs = Math.abs(ms) / 1000;
    const m = Math.floor(abs / 60);
    const s = (abs % 60).toFixed(1).padStart(4, '0');
    return `${sign}${m}:${s}`;
}

function fmtDuration(ms) {
    if (!ms) return '0s';
    return ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`;
}

function shortDevice(device) {
    const ua = device?.userAgent || '';
    if (!ua) return '';
    const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : 'Other';
    const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Other';
    return `${os} ${browser}`;
}

// Which rows count as "problems" - the ones worth scanning first after a play-test
function isProblem(row) {
    if (row.src === 'server') {
        return row.kind === 'drop' || row.kind === 'disconnect';
    }
    switch (row.kind) {
        case 'js:error':
        case 'socket:disconnect':
        case 'socket:connect_error':
        case 'stall':
        case 'longtask':
        case 'page:freeze':
        case 'net:offline':
            return true;
        case 'page:visibility':
            return row.raw.vis === 'hidden';
        case 'page:load':
            return row.raw.nav === 'reload';
        case 'wakelock':
            return row.raw.result !== 'granted';
        default:
            return false;
    }
}

function isTraffic(row) {
    return (row.src === 'server' && (row.kind === 'in' || row.kind === 'out')) ||
        (row.src === 'client' && (row.kind === 'rx' || row.kind === 'tx'));
}

function buildRows(doc) {
    const out = [];
    const clients = doc.telemetry?.clients || {};

    names = {};
    Object.entries(clients).forEach(([sid, c]) => {
        names[sid] = `${c.host ? 'HOST ' : ''}${c.name || '?'} (${sid.slice(0, 4)})`;
    });

    (doc.events || []).forEach((e) => {
        const detail = [];
        if (e.st) detail.push(`state=${e.st}`);
        if (e.q !== null && e.q !== undefined) detail.push(`q=${e.q}`);
        if (e.sz) detail.push(`${e.sz}B`);
        if (e.dir === 'in' || e.dir === 'out') detail.push(e.conn ? 'conn' : 'NOT-CONN');
        if (e.x) detail.push(JSON.stringify(e.x));
        out.push({ t: e.t, src: 'server', sid: e.sid, kind: e.dir, ev: e.ev, detail: detail.join(' '), raw: e });
    });

    Object.entries(clients).forEach(([sid, c]) => {
        (c.journal || []).forEach((j) => {
            const { n, t, type, vis, ev, ...rest } = j;
            const detail = [`vis=${vis}`];
            Object.entries(rest).forEach(([k, v]) => detail.push(`${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`));
            out.push({ t, src: 'client', sid, kind: type, ev: ev || '', detail: detail.join(' '), raw: j });
        });
    });

    out.sort((a, b) => a.t - b.t);
    return out;
}

function summarise(doc) {
    const clients = doc.telemetry?.clients || {};
    const events = doc.events || [];
    const result = [];

    Object.entries(clients).forEach(([sid, c]) => {
        const journal = [...(c.journal || [])].sort((a, b) => a.t - b.t);

        let reloads = 0, hiddenCount = 0, hiddenTotal = 0, hiddenSince = null, maxStall = 0, freezes = 0, rx = 0;
        const clientDisc = {};
        let wakelock = '';
        journal.forEach((j) => {
            if (j.type === 'page:load' && j.nav === 'reload') reloads++;
            if (j.type === 'page:visibility') {
                if (j.vis === 'hidden') { hiddenCount++; hiddenSince = j.t; }
                else if (hiddenSince !== null) { hiddenTotal += j.t - hiddenSince; hiddenSince = null; }
            }
            if (j.type === 'stall') maxStall = Math.max(maxStall, j.ms || 0);
            if (j.type === 'page:freeze') freezes++;
            if (j.type === 'socket:disconnect') clientDisc[j.reason] = (clientDisc[j.reason] || 0) + 1;
            if (j.type === 'wakelock') wakelock = j.result;
            if (j.type === 'rx') rx++;
        });

        const serverDisc = {};
        let drops = 0, sent = 0;
        events.forEach((e) => {
            if (e.sid !== sid) return;
            if (e.dir === 'disconnect') serverDisc[e.x?.reason] = (serverDisc[e.x?.reason] || 0) + 1;
            if (e.dir === 'drop') drops++;
            if (e.dir === 'out' && !NOT_JOURNALLED.has(e.ev)) sent++;
        });

        result.push({
            sid,
            name: names[sid],
            role: c.host ? 'host' : 'player',
            device: shortDevice(c.device),
            reloads,
            hidden: `${hiddenCount} / ${fmtDuration(hiddenTotal)}`,
            maxStall: maxStall ? fmtDuration(maxStall) : '',
            freezes,
            serverDisc: JSON.stringify(serverDisc).replace(/[{}"]/g, ''),
            clientDisc: JSON.stringify(clientDisc).replace(/[{}"]/g, ''),
            drops,
            sentRx: `${sent} / ${rx}`,
            missing: c.journal ? sent - rx : null,
            wakelock,
            journalEntries: (c.journal || []).length
        });
    });
    return result;
}

function renderSummary() {
    const tbody = document.querySelector('#summary-table tbody');
    tbody.innerHTML = '';
    const summary = summarise(current);
    summary.forEach((s) => {
        const tr = document.createElement('tr');
        tr.appendChild(el('td', s.name));
        tr.appendChild(el('td', s.role));
        tr.appendChild(el('td', s.device));
        tr.appendChild(el('td', s.reloads, s.reloads ? 'bad' : ''));
        tr.appendChild(el('td', s.hidden));
        tr.appendChild(el('td', s.maxStall));
        tr.appendChild(el('td', s.freezes || ''));
        tr.appendChild(el('td', s.serverDisc));
        tr.appendChild(el('td', s.clientDisc));
        tr.appendChild(el('td', s.drops || '', s.drops ? 'bad' : ''));
        // More sent than received = events the server sent to a socket that never arrived (zombie socket),
        // or lost from the client's ring buffer
        tr.appendChild(el('td', s.sentRx + (s.missing > 0 ? ` (${s.missing} missing)` : ''), s.missing > 0 ? 'bad' : ''));
        tr.appendChild(el('td', s.wakelock, s.wakelock && s.wakelock !== 'granted' ? 'bad' : ''));
        tr.appendChild(el('td', s.journalEntries || 'none'));
        tr.style.cursor = 'pointer';
        tr.addEventListener('click', () => {
            document.getElementById('client-select').value = s.sid;
            renderTimeline();
        });
        tbody.appendChild(tr);
    });
    document.getElementById('summary-subtitle').textContent =
        `${summary.length} client(s) - click a row to filter the timeline. "Sent / received" compares server 'out' events with the client's 'rx' entries.`;
}

function renderTimeline() {
    const sid = document.getElementById('client-select').value;
    const category = document.getElementById('category-select').value;
    const search = document.getElementById('search-input').value.trim().toLowerCase();
    const t0 = new Date(current.startedAt).getTime() || (rows[0]?.t ?? 0);

    const filtered = rows.filter((r) => {
        if (sid && r.sid !== sid) return false;
        if (category === 'problems' && !isProblem(r)) return false;
        if (category === 'lifecycle' && isTraffic(r)) return false;
        if (search && !(`${r.kind} ${r.ev} ${r.detail}`.toLowerCase().includes(search))) return false;
        return true;
    });

    const tbody = document.querySelector('#timeline-table tbody');
    tbody.innerHTML = '';
    filtered.slice(0, MAX_ROWS).forEach((r) => {
        const tr = document.createElement('tr');
        tr.className = `src-${r.src}${isProblem(r) ? ' problem' : ''}`;
        tr.appendChild(el('td', fmtRel(r.t - t0), 'mono'));
        tr.appendChild(el('td', r.src));
        tr.appendChild(el('td', names[r.sid] || r.sid || ''));
        tr.appendChild(el('td', r.kind));
        tr.appendChild(el('td', r.ev));
        tr.appendChild(el('td', r.detail));
        tbody.appendChild(tr);
    });
    document.getElementById('timeline-subtitle').textContent =
        `${filtered.length} row(s)${filtered.length > MAX_ROWS ? ` - showing first ${MAX_ROWS}` : ''}`;
}

async function loadJournal(id) {
    if (!id) return;
    const res = await fetch(`/api/telemetry/journals/${id}`);
    if (!res.ok) {
        document.getElementById('timeline-subtitle').textContent = `Failed to load (${res.status})`;
        return;
    }
    current = await res.json();
    rows = buildRows(current);

    const clientSelect = document.getElementById('client-select');
    clientSelect.innerHTML = '';
    clientSelect.appendChild(new Option('All clients', ''));
    Object.keys(names).forEach((sid) => clientSelect.appendChild(new Option(names[sid], sid)));

    renderSummary();
    renderTimeline();
    history.replaceState(null, '', `?id=${id}`);
}

async function init() {
    const select = document.getElementById('journal-select');
    try {
        const res = await fetch('/api/telemetry/journals?limit=50');
        const { journals } = await res.json();
        select.innerHTML = '';
        select.appendChild(new Option('Select a game...', ''));
        journals.forEach((j) => {
            const label = `${new Date(j.startedAt).toLocaleString()} - ${j.roomCode} ${j.gameType || ''} - ${j.clientCount} clients, ${j.eventCount} events${j.gameSessionID ? '' : ' (not saved/ended)'}`;
            select.appendChild(new Option(label, j._id));
        });
    } catch (err) {
        select.innerHTML = '<option value="">Failed to load games</option>';
        console.error(err);
    }

    select.addEventListener('change', () => loadJournal(select.value));
    ['client-select', 'category-select'].forEach((id) => document.getElementById(id).addEventListener('change', () => current && renderTimeline()));
    document.getElementById('search-input').addEventListener('input', () => current && renderTimeline());

    const id = new URLSearchParams(location.search).get('id');
    if (id) {
        select.value = id;
        loadJournal(id);
    }
}

document.addEventListener('DOMContentLoaded', init);
