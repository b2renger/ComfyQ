// ComfyQ Fleet Monitor — renderer.
// Receives machine snapshots over the `fleet` bridge and renders one card each.
// No inline handlers (CSP) — listeners are attached after render.

// Every model a machine is serving. `servedWorkflows` is the current shape;
// older servers send a single `activeWorkflow`. A machine serving nothing gets
// one card so it still appears in the list.
function servedOf(p) {
    if (Array.isArray(p.servedWorkflows) && p.servedWorkflows.length) return p.servedWorkflows;
    return [p.activeWorkflow || {}];
}
const cardKey = (p, wf) => `${p._key || p.id || ''}${wf && wf.id ? `::${wf.id}` : ''}`;

const appEl = document.getElementById('app');
const emptyEl = document.getElementById('empty');
const emptyBatchEl = document.getElementById('emptyBatch');
const countEl = document.getElementById('count');
const subtitleEl = document.getElementById('subtitle');
const bannerEl = document.getElementById('banner');
const peerChipsEl = document.getElementById('peerChips');
const addPeerForm = document.getElementById('addPeerForm');
const peerInput = document.getElementById('peerInput');
const autoScanChk = document.getElementById('autoScanChk');
const scanStatusEl = document.getElementById('scanStatus');
const rescanBtn = document.getElementById('rescanBtn');
const rangeBase = document.getElementById('rangeBase');
const rangeT0 = document.getElementById('rangeT0');
const rangeT1 = document.getElementById('rangeT1');
const rangeF0 = document.getElementById('rangeF0');
const rangeF1 = document.getElementById('rangeF1');
const rangeApply = document.getElementById('rangeApply');
const settingsBtn = document.getElementById('settingsBtn');
const themeBtn = document.getElementById('themeBtn');
const controlsEl = document.getElementById('controls');
const toastEl = document.getElementById('toast');
const appVersionEl = document.getElementById('appVersion');
const checkUpdatesBtn = document.getElementById('checkUpdatesBtn');
const updateBtn = document.getElementById('updateBtn');
const tabbarEl = document.getElementById('tabbar');
const machinesViewEl = document.getElementById('machinesView');
const webviewsEl = document.getElementById('webviews');

// Light / dark theme — same behaviour as the ComfyQ web client (honor the OS
// preference first, then remember the user's choice).
function applyTheme(t) {
    const el = document.documentElement;
    el.classList.remove('dark', 'light');
    el.classList.add(t === 'light' ? 'light' : 'dark');
}
function initTheme() {
    let t = null;
    try { t = localStorage.getItem('comfyq-fleet-theme'); } catch { /* ignore */ }
    if (t !== 'light' && t !== 'dark') {
        t = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    }
    applyTheme(t);
}
initTheme();
themeBtn.addEventListener('click', () => {
    const next = document.documentElement.classList.contains('light') ? 'dark' : 'light';
    applyTheme(next);
    try { localStorage.setItem('comfyq-fleet-theme', next); } catch { /* ignore */ }
});

// Workflow group → icon, matching the ComfyQ admin library's filter chips (the
// user-facing taxonomy, lucide icons): 3D→box, Audio→music, Description→file,
// Image generation→wand, Image editing→brush, Video generation→video,
// Video editing→film, Utilities→wrench, else→grid.
// A fine-grained meta `category` first maps to one group (same map as the admin
// WorkflowSelector), so the served-workflow icon mirrors its chip exactly.
const ICON = {
    wand: '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72Z"/><path d="m14 7 3 3"/><path d="M5 6v4"/><path d="M19 14v4"/><path d="M10 2v2"/><path d="M7 8H3"/><path d="M21 16h-4"/><path d="M11 3H9"/>',
    video: '<path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    brush: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
    type: '<path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/><path d="M12 4v16"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
};
// Inline lock glyph for the "Password required" chip (see cardHtml).
const LOCK_SVG = `<svg class="lock-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON.lock}</svg>`;
// fine-grained category → group (mirrors WorkflowSelector's CATEGORY_GROUP).
// Generation and editing are separate groups; i2v is generation, not an edit.
const CATEGORY_GROUP = {
    '3d': '3d', 'audio': 'audio', 'description': 'description',
    't2i': 'image', 'image-edit': 'image-edit',
    'i2v': 'video', 'video-edit': 'video-edit', 'motion-graphics': 'motion',
    'i2i': 'utility', 'preprocessor': 'utility',
    'other': 'other'
};
const GROUP_ICON = {
    '3d': 'box', 'audio': 'music', 'description': 'file',
    'image': 'wand', 'image-edit': 'brush', 'video': 'video', 'video-edit': 'film', 'motion': 'type',
    'utility': 'wrench', 'other': 'grid'
};
const GROUP_LABEL = {
    '3d': '3D', 'audio': 'Audio', 'description': 'Description',
    'image': 'Image generation', 'image-edit': 'Image editing',
    'video': 'Video generation', 'video-edit': 'Video editing', 'motion': 'Motion graphics',
    'utility': 'Utilities', 'other': 'Other'
};
// Fallback when a (stale) server doesn't send `category`: infer the group from
// the workflow id. Order matters — utilities (upscale/segment/interpolation)
// before image/video so e.g. *_seedvr2_*_upscale lands in Utilities.
function groupFromId(id) {
    const s = String(id || '').toLowerCase();
    if (!s) return null;
    if (/code2video/.test(s)) return 'motion';
    if (/upscale|seedvr2|interpolat|segment|preprocess/.test(s)) return 'utility';
    if (/(^|_)3d|triposplat|splat|gaussian|hunyuan3d/.test(s)) return '3d';
    if (/(^|_)audio|stable_audio|music/.test(s)) return 'audio';
    if (/description|caption|(^|_)llm/.test(s)) return 'description';
    // Editing before generation so vid2vid / *_video_editing / inpaint / *_edit
    // ids route to the edit groups, not the plain generation buckets.
    if (/vid2vid|video[-_]?edit|bernini_r_video/.test(s)) return 'video-edit';
    if (/image[-_]?edit|inpaint|ref_control|angles|bernini_r_image/.test(s)) return 'image-edit';
    if (/(^|_)video|i2v|flf2v|liveportrait|ltx|wan/.test(s)) return 'video';
    if (/(^|_)image|t2i|ideogram|qwen|flux|krea/.test(s)) return 'image';
    return null;
}
function groupOfWf(wf) {
    wf = wf || {};
    return CATEGORY_GROUP[wf.category] || groupFromId(wf.id) || 'other';
}
function catIconSvg(wf) {
    const body = ICON[GROUP_ICON[groupOfWf(wf)]] || ICON.grid;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

let toastTimer = null;
function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    // Long enough to read: two short words, or two sentences.
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), Math.max(1800, String(msg).length * 80));
}

function esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clock(ts) {
    if (!ts) return '—';
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch { return '—'; }
}
function mmss(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function ago(ms) {
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    return `${Math.floor(s / 3600)} h ago`;
}
function idleText(sec) {
    if (sec == null) return 'unknown';
    if (sec < 20) return 'active now';
    if (sec < 3600) return `quiet for ${Math.max(1, Math.floor(sec / 60))} min`;
    return `quiet for ${Math.floor(sec / 3600)} h`;
}

function classify(p) {
    if (p._stale) return 'stale';
    // Serving = student mode, ComfyUI up, and at least one model being served.
    // A machine can run several models in parallel, so ask servedWorkflows —
    // activeWorkflow only ever names the first one.
    const serves = servedOf(p).some(w => w && w.id);
    if (p.mode === 'student' && p.comfy && p.comfy.running && serves) return 'serving';
    if (p.comfy && p.comfy.running) return 'backend';
    return 'idle';
}
const ORDER = { serving: 0, backend: 1, idle: 2, stale: 3 };

// Plain-language one-liner for the machine's state.
function stateLabel(p, kind) {
    if (kind === 'stale') return 'Not responding';
    if (kind === 'serving') return 'Running a workflow';
    if (p.mode === 'admin') return 'On standby (admin)';
    if (p.comfy && p.comfy.running) return 'Ready';
    return 'Ready (engine off)';
}

function jobRow(j, running) {
    // Beacon fields come from any host on the LAN, so anything that lands in
    // the card's HTML is escaped or coerced to a number, never put in raw.
    const startedAt = Number(j.startedAt);
    const isTimer = running && Number.isFinite(startedAt) && startedAt > 0;
    const time = running
        ? (isTimer ? `running · ${mmss(Date.now() - startedAt)}` : 'running')
        : `at ${clock(j.scheduledAt)}`;
    return `
        <div class="job${running ? ' running' : ''}">
            <div class="job-top">
                <span class="job-user">${esc(j.user || 'someone')}</span>
                <span class="job-time${isTimer ? ' job-timer' : ''}"${isTimer ? ` data-start="${startedAt}"` : ''}>${esc(time)}</span>
            </div>
            <div class="job-prompt">${esc(j.prompt || '(no prompt)')}</div>
        </div>`;
}

// The jobs that belong on one card. A machine serving several models sends one
// queue for all of them; newer servers tag every job with its `workflowId` and
// list every job in flight in `runningAll` (one per lane), so each card shows
// only its own model's queue. Older servers send neither — then every card
// shows the machine-wide queue, as before.
function jobsFor(p, wf) {
    const jobs = (p && p.jobs) || {};
    const scheduled = Array.isArray(jobs.scheduled) ? jobs.scheduled : [];
    const machineWide = { running: jobs.running ? [jobs.running] : [], scheduled };
    if (!wf || !wf.id || !Array.isArray(jobs.runningAll)) return machineWide;
    const tagged = (j) => !!j && typeof j === 'object' && Object.prototype.hasOwnProperty.call(j, 'workflowId');
    if (![...scheduled, ...jobs.runningAll].every(tagged)) return machineWide;
    const mine = (j) => j.workflowId === wf.id;
    return { running: jobs.runningAll.filter(mine), scheduled: scheduled.filter(mine) };
}

// "Title · Model", the way a card is named everywhere in ComfyQ (cardLabel in the
// client): students pick by use case, but the model is always named too.
function wfLabel(wf) {
    const title = (wf && (wf.title || wf.name)) || 'a workflow';
    return wf && wf.name && wf.name !== title ? `${title} · ${wf.name}` : title;
}

// The address a card shows first and links to: the one the machine was heard from
// (main.js), never one it only claims. This computer heard through its own loopback
// address is shown with one the others can open.
function hostOf(p) {
    const h = p._host || '';
    return h && !h.startsWith('127.') ? h : (p.ips && p.ips[0]) || h;
}
function isSelf(p, selfIps) {
    return p._host ? p._host.startsWith('127.') || (selfIps || []).includes(p._host)
        : (p.ips || []).some(x => (selfIps || []).includes(x));
}

// One card per served model. A machine can run several at once (each in its own
// lane with its own queue), and the model is chosen HERE — clicking a card opens
// the scheduler for that model alone (…/user?workflow=<id>), so the booking form
// on the other side never has to ask which one.
function cardHtml(p, selfIps, wf) {
    const kind = classify(p);
    const ip = hostOf(p);
    const uiPort = p.uiPort || 5173;
    // Scope the tab to this card's model. Older servers send no workflow id —
    // then the plain URL opens whatever that machine is serving.
    const wfQuery = wf && wf.id ? `/user?workflow=${encodeURIComponent(wf.id)}` : '';
    const url = ip ? `http://${ip}:${uiPort}${wfQuery}` : '';
    const isServing = kind === 'serving';
    // The link to hand out is the student page of THIS card's lane, the same URL
    // a click opens, never the admin panel (owner, 2026-11-17). A machine that
    // serves nothing has no student page, so it gets no link.
    const studentUrl = isServing ? url : '';
    const label = wfLabel(wf);
    const isAdmin = p.mode === 'admin';
    const self = isSelf(p, selfIps);

    const hw = [];
    if (p.gpu) hw.push(`<span class="chip">${esc(p.gpu)}${p.vramGb ? ` · ${esc(p.vramGb)} GB` : ''}</span>`);
    if (p.ramGb) hw.push(`<span class="chip">${esc(p.ramGb)} GB RAM</span>`);
    // Reserved by its admin: you need the access password to book on it.
    // Older servers don't send accessLocked at all — absent simply means open.
    if (p.accessLocked) hw.push(`<span class="chip chip-lock" title="This machine is reserved — you need its access password to book a job">${LOCK_SVG} Password required</span>`);

    const u = p.usage || {};
    const usageHtml = `
        <div class="usage">
            <span class="usage-item"><b>${Number(u.usersConnected) || 0}</b> connected</span>
            <span class="dotsmall">·</span>
            <span class="usage-item">${esc(idleText(u.idleSec))}</span>
        </div>`;

    // Serving banner — prominent, right under the IP: category icon + workflow name.
    const servingBanner = isServing ? `
        <div class="serving-banner">
            <span class="wf-icon" title="${esc(GROUP_LABEL[groupOfWf(wf)] || 'Workflow')}">${catIconSvg(wf)}</span>
            <div class="serving-text">
                <div class="wf-label">Now serving</div>
                <div class="wf-name">${esc(wf.title || wf.name || 'a workflow')}</div>
                ${wf.title && wf.name && wf.title !== wf.name ? `<div class="wf-tech">${esc(wf.name)}</div>` : ''}
            </div>
        </div>` : '';

    // Lower block: description + queue + schedule (serving) or standby note.
    let workHtml = '';
    if (isServing) {
        const jobs = jobsFor(p, wf);
        const parts = [];
        for (const j of jobs.running) parts.push(jobRow(j, true));
        for (const j of jobs.scheduled) parts.push(jobRow(j, false));
        workHtml = `
            ${(wf.summary || wf.description) ? `<div class="wf-desc">${esc(wf.summary || wf.description)}</div>` : ''}
            <div class="jobs">
                <div class="jobs-label">Queue${jobs.scheduled.length ? ` · ${jobs.scheduled.length} waiting` : ''}</div>
                ${parts.length ? parts.join('') : '<div class="no-jobs">Nothing queued</div>'}
            </div>
            <div class="open-hint">${p.accessLocked ? `${LOCK_SVG} Click to schedule — you'll be asked for this machine's password` : 'Click this card to schedule a job ↗'}</div>`;
    } else {
        workHtml = `<div class="standby">${kind === 'stale' ? 'It has stopped answering. It may be off, asleep or restarting.'
            : isAdmin ? 'Not serving a workflow right now.' : 'Ready — no workflow active.'}</div>`;
    }

    const copyBtn = studentUrl
        ? `<button class="copy-btn" data-copy="${esc(studentUrl)}" data-label="${esc(label)}" title="${esc(`Copy the student link for ${label}`)}">
               <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
           </button>` : '';

    // The computer's real name, shown when the displayed label differs (the
    // admin gave it a custom one) so a card is never ambiguous about which box
    // it is. Older servers don't send `hostname` — then there's nothing to add.
    const host = p.hostname && p.hostname !== p.name ? `<div class="machine-host" title="Computer name">${esc(p.hostname)}</div>` : '';
    // Two machines broadcasting the same instance id (a config.json copied with
    // a cloned drive image). They're shown as separate cards, but say why the
    // names may look identical. Renaming under Network presence does NOT change
    // the id: only a missing instance.id or a different Windows hostname makes
    // the server mint a new one at boot (server/federation/systemInfo.js).
    const clash = p._idClash
        ? `<div class="id-clash" title="Two machines report the same ComfyQ instance id. On one of them, close ComfyQ, delete instance.id from ComfyQ\\config.json (or give the computer a different Windows name), and start ComfyQ again. Renaming under Network presence does not change the id.">⚠ Shares its identity with another machine</div>`
        : '';

    return `
        <div class="card ${kind === 'stale' ? 'stale' : ''}${self ? ' self' : ''}${isServing && url ? ' clickable' : ''}"
             data-id="${esc(cardKey(p, wf))}" data-peer="${esc(p._key || p.id || '')}"
             ${isServing && url ? `data-url="${esc(url)}" data-name="${esc(wf.title || wf.name || 'a workflow')}" data-machine="${esc(p.name || 'Machine')}"` : ''}>
            <div class="card-head">
                <div class="head-main">
                    <div class="machine-name">${esc(p.name || 'Unknown machine')}${self ? '<span class="self-tag">This machine</span>' : ''}</div>
                    ${host}
                    <div class="machine-ip">${esc([...new Set([ip, ...(p.ips || [])])].filter(Boolean).join(', ') || '—')}${copyBtn}</div>
                </div>
                <span class="dot ${kind}" title="${esc(stateLabel(p, kind))}"></span>
            </div>
            ${clash}

            ${servingBanner}

            ${hw.length ? `<div class="hw">${hw.join('')}</div>` : ''}

            <div class="state-line ${kind}">${esc(stateLabel(p, kind))}</div>
            ${usageHtml}

            ${workHtml}

            <div class="footer"><span class="updated" data-ts="${p._lastSeen || Date.now()}" data-src="${esc(sourceTag(p))}">Updated ${esc(ago(p._ageMs || 0))}${esc(sourceTag(p))}</span></div>
        </div>`;
}

function sourceTag(p) {
    return p._source === 'added' ? ' · added by IP' : p._source === 'scan' ? ' · found by search' : '';
}

// One machine's cards. What it sent may still hold something no card can be made of:
// then that card is missing, and the others are drawn.
function cardsOf(p, selfIps) {
    return servedOf(p).map((wf) => {
        try { return cardHtml(p, selfIps, wf || {}); }
        catch (e) { console.warn('[Discovery] a card could not be drawn:', e.message); return ''; }
    }).join('');
}

// Between press and release the cards stay as they are: one rebuilt under the
// pointer loses the click. (Not ended by `blur`: a window can lose the focus while the
// button is down, and the release still comes.)
let pressing = false;
function released() {
    if (pressing) setTimeout(() => { pressing = false; render(last); }, 0);   // after the click itself
}
appEl.addEventListener('pointerdown', () => { pressing = true; });
window.addEventListener('pointerup', released);
window.addEventListener('pointercancel', released);
window.addEventListener('pointermove', (e) => { if (!e.buttons) released(); });   // a release that never came

// A machine running a batch takes no booking: it is hidden until the batch
// ends (owner, 2026-12-23). Older servers never send batchRunning.
function visiblePeers(list) {
    return (list || []).filter(p => p && p.batchRunning !== true);
}

function render(data) {
    const all = data.peers || [];
    const peers = visiblePeers(all).sort((a, b) => {
        const d = ORDER[classify(a)] - ORDER[classify(b)];
        return d !== 0 ? d : String(a.name || '').localeCompare(String(b.name || ''));
    });

    countEl.textContent = `${peers.length} machine${peers.length === 1 ? '' : 's'}`;
    // Lead with the answer to "who's running what": how many rigs are serving.
    const servingCount = peers.filter(p => classify(p) === 'serving').length;
    const hidden = all.length - peers.length;
    subtitleEl.textContent = !peers.length
        ? (hidden ? 'No machine to book on right now' : 'Looking for machines…')
        : servingCount
            ? `${servingCount} serving a workflow · ${peers.length - servingCount} idle`
            : 'Machines on your network · none serving a workflow';
    if (hidden) subtitleEl.textContent += ` · ${hidden} hidden while running a batch`;

    if (data.socketError) {
        bannerEl.textContent = `Network problem: ${data.socketError}`;
        bannerEl.classList.remove('hidden');
    } else {
        bannerEl.classList.add('hidden');
    }

    emptyEl.style.display = all.length ? 'none' : 'block';
    emptyBatchEl.style.display = hidden && !peers.length ? 'block' : 'none';
    const selfIps = data.selfIps || [];

    // Rebuild the card DOM ONLY when the material content changes. A constant
    // 1s innerHTML rebuild used to destroy buttons mid-click (the small copy
    // button especially). Time-only fields (last-seen, running timer) are
    // refreshed in place by tickTimes(); per-push freshness (data-ts, stale) is
    // patched onto existing cards below without a rebuild.
    const sig = cardsSignature(peers, selfIps);
    if (sig !== lastCardsSig && !pressing) {
        lastCardsSig = sig;
        appEl.innerHTML = peers.map(p => cardsOf(p, selfIps)).join('');
    } else {
        for (const p of peers) {
            const cards = appEl.querySelectorAll(`.card[data-peer="${cssAttr(p._key || p.id)}"]`);
            for (const card of cards) {
                const upd = card.querySelector('.updated');
                if (upd) {
                    upd.setAttribute('data-ts', p._lastSeen || Date.now());
                    upd.setAttribute('data-src', sourceTag(p));
                }
                card.classList.toggle('stale', !!p._stale);
            }
        }
    }
    tickTimes();

    if (data.staticPeers) renderStaticChips(data.staticPeers, data.staticLive);
    if (data.scan) renderScan(data.scan);
}

// Stable signature of everything that affects how cards render — excludes
// time-volatile fields (_ageMs/_lastSeen/ts, and _source: a machine heard both by
// its announcements and by the search changes it every few seconds) and uses a coarse 30s idle bucket,
// so heartbeats with no real change don't trigger a rebuild.
function cardsSignature(peers, selfIps) {
    return JSON.stringify(peers.map(p => [
        p._key, p.id, p.name, p.hostname, p._idClash, hostOf(p), (p.ips || []).join(','), p.gpu, p.vramGb, p.ramGb, p.mode,
        !!(p.comfy && p.comfy.running),
        p.activeWorkflow && [p.activeWorkflow.id, p.activeWorkflow.name, p.activeWorkflow.title, p.activeWorkflow.summary, p.activeWorkflow.description, p.activeWorkflow.category],
        servedOf(p).map(w => [w.id, w.name, w.title, w.summary, w.description, w.category, w.busy]),
        p.usage && p.usage.usersConnected, !!p.accessLocked,
        Math.floor(((p.usage && p.usage.idleSec) || 0) / 30),
        p._stale,
        // Each card's own queue (see jobsFor): a job moving between models, or
        // starting on one lane while another is busy, rebuilds the right card.
        servedOf(p).map(w => {
            const j = jobsFor(p, w || {});
            return [j.running.map(r => [r.id, r.user, r.prompt, r.startedAt]), j.scheduled.map(s => [s.id, s.user, s.prompt, s.scheduledAt])];
        }),
        isSelf(p, selfIps)
    ]));
}
function cssAttr(s) { return String(s == null ? '' : s).replace(/["\\]/g, '\\$&'); }

// Update only relative-time text in place (no DOM rebuild → never interrupts a click).
function tickTimes() {
    const now = Date.now();
    for (const el of appEl.querySelectorAll('.updated[data-ts]')) {
        const ts = Number(el.getAttribute('data-ts')) || now;
        el.textContent = `Updated ${ago(now - ts)}${el.getAttribute('data-src') || ''}`;
    }
    for (const el of appEl.querySelectorAll('.job-timer[data-start]')) {
        const st = Number(el.getAttribute('data-start')) || now;
        el.textContent = `running · ${mmss(now - st)}`;
    }
}

function renderScan(scan) {
    if (autoScanChk && document.activeElement !== autoScanChk) autoScanChk.checked = !!scan.enabled;
    if (!scan.enabled) {
        scanStatusEl.textContent = 'automatic search is off';
    } else if (scan.scanning) {
        const pct = scan.total ? ` (${scan.checked}/${scan.total})` : '';
        scanStatusEl.textContent = `searching your network…${pct}`;
    } else {
        scanStatusEl.textContent = scan.discoveredCount
            ? `${scan.discoveredCount} found · checks ${scan.candidateCount} addresses`
            : `no machines found yet · checks ${scan.candidateCount} addresses`;
    }
    if (rescanBtn) rescanBtn.disabled = !scan.enabled || scan.scanning;

    // Populate the range editor, unless somebody is changing it: an update arrives
    // every few seconds, and put the old number back as soon as they left a field.
    const r = scan.range;
    if (r) {
        if (!rangeEdited) {
            rangeBase.value = r.base;
            rangeT0.value = r.third[0]; rangeT1.value = r.third[1];
            rangeF0.value = r.fourth[0]; rangeF1.value = r.fourth[1];
        }
        for (const el of [rangeBase, rangeT0, rangeT1, rangeF0, rangeF1, rangeApply]) if (el) el.disabled = !scan.enabled;
    }
}

let lastChipsSig = '';
// `answering`: those of the added machines that answered lately (main.js knows; a
// machine added by its name was never "responding" when compared with addresses).
function renderStaticChips(hosts, answering) {
    const live = new Set(answering || []);
    const sig = JSON.stringify((hosts || []).map(h => [h, live.has(h)]));
    if (sig === lastChipsSig) return;        // avoid rebuilding chips mid-click
    lastChipsSig = sig;
    peerChipsEl.innerHTML = (hosts || []).map(h => {
        const ok = live.has(h);
        return `<span class="chip-peer" title="${ok ? 'responding' : 'no response yet'}">
            <span class="dot-mini ${ok ? 'ok' : 'wait'}"></span>${esc(h)}
            <button class="chip-x" data-host="${esc(h)}" title="Remove">×</button>
        </span>`;
    }).join('');
}

addPeerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = peerInput.value.trim();
    if (!v) return;
    Promise.resolve(window.fleet.addStaticPeer(v)).then((r) => {
        if (r && r.ok === false) { showToast(r.error); return; }      // what was typed stays, to correct
        peerInput.value = '';
        showToast(`${(r && r.added) || v} added`);
    });
});
settingsBtn.addEventListener('click', () => {
    controlsEl.classList.toggle('hidden');
    if (controlsEl.classList.contains('hidden')) rangeEdited = false;   // closed without Apply
});
// Once an update is downloaded the button becomes "Restart to update"; the same
// click then installs instead of re-checking (single handler, flag-driven).
// On a Mac, or after a download that failed, it opens the release in the browser.
// The same button shows at the top of the window: nobody opens Settings to look.
let updateReady = false;
let updateIsManual = false;
function runUpdate() {
    if (updateIsManual) window.fleet.openReleases();
    else if (updateReady) window.fleet.quitAndInstall();
    else return false;
    return true;
}
function offerUpdate(text) {
    checkUpdatesBtn.disabled = false;
    checkUpdatesBtn.textContent = text;
    updateBtn.textContent = text;
    updateBtn.classList.remove('hidden');
}
updateBtn.addEventListener('click', runUpdate);
checkUpdatesBtn.addEventListener('click', () => {
    if (runUpdate()) return;
    checkUpdatesBtn.disabled = true;
    showToast('Checking for updates…');
    Promise.resolve(window.fleet.checkForUpdates())
        .then((r) => { if (r && r.dev) showToast('Updates only work in the installed app'); })
        .finally(() => { setTimeout(() => { checkUpdatesBtn.disabled = false; }, 1500); });
});
autoScanChk.addEventListener('change', () => window.fleet.setAutoScan(autoScanChk.checked));
rescanBtn.addEventListener('click', () => window.fleet.rescan());
for (const el of [rangeBase, rangeT0, rangeT1, rangeF0, rangeF1]) el.addEventListener('input', () => { rangeEdited = true; });
rangeApply.addEventListener('click', () => {
    Promise.resolve(window.fleet.setScanRange({
        base: rangeBase.value.trim(),
        third: [Number(rangeT0.value), Number(rangeT1.value)],
        fourth: [Number(rangeF0.value), Number(rangeF1.value)]
    })).then((r) => {
        if (r && r.ok === false) { showToast(r.error); return; }
        rangeEdited = false;
        showToast('Search range saved. Searching…');
    });
});

// ---- In-app machine tabs (embedded webviews) -------------------------------
// "Schedule a job" opens the rig's web UI inside the app as a named, closable
// tab; a persistent "Machines" home chip is the clear way back to the list.
const MACHINES_KEY = '__machines__';
const tabs = new Map();          // key -> { key, name, url, wv }
let activeTabKey = MACHINES_KEY;

function renderTabbar() {
    const open = tabs.size > 0;
    tabbarEl.classList.toggle('hidden', !open);
    if (!open) { tabbarEl.innerHTML = ''; return; }
    const homeActive = activeTabKey === MACHINES_KEY ? ' active' : '';
    let html = `<div class="tab tab-home${homeActive}" data-key="${MACHINES_KEY}" title="Back to the machine list">`
        + `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>Machines</div>`;
    for (const t of tabs.values()) {
        const active = t.key === activeTabKey ? ' active' : '';
        const tip = t.machine ? `${t.name} · on ${t.machine}` : t.name;
        html += `<div class="tab${active}" data-key="${esc(t.key)}" title="${esc(tip)}">`
            + `<span class="tab-name">${esc(t.name)}</span>`
            + `<button class="tab-close" data-close="${esc(t.key)}" title="Close tab">✕</button></div>`;
    }
    tabbarEl.innerHTML = html;
}

function showActiveView() {
    const onMachines = activeTabKey === MACHINES_KEY;
    machinesViewEl.classList.toggle('hidden', !onMachines);
    webviewsEl.classList.toggle('hidden', onMachines);
    for (const t of tabs.values()) t.wv.classList.toggle('hidden', t.key !== activeTabKey);
    renderTabbar();
}

function openMachineTab(key, name, url, machine) {
    if (!url) return;
    key = key || url;
    name = name || 'a workflow';            // the workflow the machine is serving
    const open = tabs.get(key);
    if (open && (open.failed || open.url !== url)) {
        // The page never came (the machine was restarting), or the machine has another
        // address now: the card's click loads it again.
        Object.assign(open, { url, failed: false });
        Promise.resolve(open.wv.loadURL(url)).catch(() => { /* did-fail-load says it */ });
    }
    if (!open) {
        const wv = document.createElement('webview');
        wv.className = 'tabview';
        wv.setAttribute('src', url);
        wv.setAttribute('partition', 'persist:comfyq');   // keep the chosen username across tabs + launches
        // ★ Without allowpopups a <webview> drops every target="_blank" link and
        // window.open() before main.js's setWindowOpenHandler ever sees it, so
        // the prompt-guide links (and every other "opens in a new tab" link in
        // the ComfyQ page) did nothing at all inside the app, on every OS.
        // With it the handler runs, denies the in-app window, and hands the URL
        // to the system browser. Must be set before the element is attached.
        wv.setAttribute('allowpopups', '');
        wv.addEventListener('did-fail-load', (e) => {
            if (!e.errorCode || e.errorCode === -3 || e.isMainFrame === false) return;   // -3: cancelled
            const t = tabs.get(key);
            if (t) t.failed = true;
            showToast(`Couldn't reach ${machine || name}. It may be off or restarting: go back to Machines and click its card again in a moment.`);
        });
        // The tab is named after the workflow the machine served when it was
        // opened — and kept that name after the machine switched model. A
        // ComfyQ page now titles itself "<model> — <machine> · ComfyQ" and
        // re-titles on a switch, so the tab follows it. An older ComfyQ just
        // says "ComfyQ", which leaves the name from the card alone.
        wv.addEventListener('page-title-updated', (e) => {
            const t = tabs.get(key);
            const title = String((e && e.title) || '');
            if (!t || !/ · ComfyQ$/.test(title)) return;
            const body = title.slice(0, -' · ComfyQ'.length);
            const cut = body.lastIndexOf(' — ');
            const model = cut > -1 ? body.slice(0, cut) : (body === t.machine ? '' : body);
            const host = cut > -1 ? body.slice(cut + 3) : '';
            if (model) t.name = model;
            if (host) t.machine = host;
            renderTabbar();
        });
        webviewsEl.appendChild(wv);
        tabs.set(key, { key, name, url, machine, wv });
    }
    activeTabKey = key;
    showActiveView();
}

function closeMachineTab(key) {
    const t = tabs.get(key);
    if (!t) return;
    t.wv.remove();
    tabs.delete(key);
    if (activeTabKey === key) activeTabKey = MACHINES_KEY;   // fall back to the machine list
    showActiveView();
}

function switchTab(key) {
    if (key !== MACHINES_KEY && !tabs.has(key)) return;
    activeTabKey = key;
    showActiveView();
}

tabbarEl.addEventListener('click', (e) => {
    const close = e.target.closest && e.target.closest('.tab-close[data-close]');
    if (close) { e.stopPropagation(); closeMachineTab(close.getAttribute('data-close')); return; }
    const tab = e.target.closest && e.target.closest('.tab[data-key]');
    if (tab) switchTab(tab.getAttribute('data-key'));
});

// Event delegation on stable parents — listeners attached ONCE, so a card/chip
// rebuild can't drop them (and clicks aren't tied to per-render elements).
appEl.addEventListener('click', (e) => {
    const copy = e.target.closest && e.target.closest('.copy-btn[data-copy]');
    if (copy) {
        Promise.resolve(window.fleet.copyText(copy.getAttribute('data-copy')))
            .then(() => showToast(`Student link copied: ${copy.getAttribute('data-label') || 'this workflow'}`))
            .catch(() => showToast('Could not copy'));
        return;
    }
    const sched = e.target.closest && e.target.closest('[data-url]');
    if (sched && sched.getAttribute('data-url')) {
        openMachineTab(sched.getAttribute('data-id'), sched.getAttribute('data-name'), sched.getAttribute('data-url'), sched.getAttribute('data-machine'));
    }
});
peerChipsEl.addEventListener('click', (e) => {
    const x = e.target.closest && e.target.closest('.chip-x[data-host]');
    if (x) window.fleet.removeStaticPeer(x.getAttribute('data-host'));
});

// Latest payload + the card signature gate (declared before first render).
let last = { peers: [], staticPeers: [], scan: null };
let lastCardsSig = '';
let rangeEdited = false;        // the Search range holds something not applied yet
window.fleet.onPeers((d) => { last = d; render(d); });
setInterval(tickTimes, 1000);   // refresh relative-time text only — no DOM rebuild

window.fleet.getStaticPeers().then((hosts) => renderStaticChips(hosts, last.staticLive));

// App version + auto-update lifecycle (events pushed from main.js).
window.fleet.getVersion().then((v) => { if (appVersionEl) appVersionEl.textContent = `v${v}`; }).catch(() => {});
window.fleet.onUpdateStatus((d) => {
    switch (d && d.status) {
        case 'checking':      showToast('Checking for updates…'); break;
        case 'available':     showToast(`Update v${d.version} found — downloading…`); break;
        case 'manual':
            showToast(`v${d.version} is out — download it from Releases`);
            updateIsManual = true;
            offerUpdate(`Download v${d.version}`);
            break;
        case 'not-available': if (!d.dev) showToast('You’re on the latest version'); break;
        case 'downloading':   showToast(`Downloading update… ${d.percent}%`); break;
        case 'downloaded':
            showToast(`Update v${d.version} ready — restart to apply`);
            updateReady = true;
            updateIsManual = false;
            offerUpdate('Restart to update');
            break;
        case 'error':
            if (d.version && !updateReady) {
                showToast(`Update v${d.version} could not be downloaded. Take it from Releases, or start the app again later.`);
                updateIsManual = true;
                offerUpdate(`Download v${d.version}`);
            } else if (!updateReady) {
                showToast('Could not look for updates. Is this computer on the internet?');
            }
            break;
    }
});
