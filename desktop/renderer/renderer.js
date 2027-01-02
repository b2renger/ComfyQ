// ComfyQ Fleet Monitor — renderer.
// Receives machine snapshots over the `fleet` bridge and draws one card for each model
// served, the window that explains a card, and the tabs. The Gallery is in gallery.js.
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
const othersEl = document.getElementById('others');
const othersGridEl = document.getElementById('othersGrid');
const infoEl = document.getElementById('info');
const infoHeadEl = document.getElementById('infoHead');
const infoBodyEl = document.getElementById('infoBody');
const infoExampleEl = document.getElementById('infoExample');
const infoMainEl = document.getElementById('infoMain');
const infoFootEl = document.getElementById('infoFoot');
const galleryViewEl = document.getElementById('galleryView');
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
    drawCards(last.peers || [], last.selfIps || []);             // ComfyQ's components are told the theme
    renderGallery();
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
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    picture: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    computer: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>'
};
const svg = (name) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || ICON.grid}</svg>`;
// What a file or an ingredient is, as an icon and as a word.
const KIND_ICON = { image: 'picture', svg: 'picture', video: 'film', audio: 'music', model3d: 'box', splat: 'box', mask: 'brush', text: 'type', table: 'grid', file: 'file' };
const KIND_WORD = { image: 'Picture', svg: 'Vector drawing', video: 'Film', audio: 'Sound', model3d: '3D model', splat: '3D model', mask: 'Painted area', text: 'Text', table: 'Table', file: 'File' };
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
    return svg(GROUP_ICON[groupOfWf(wf)]);
}

let toastTimer = null;
function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    // On top of an open window (a <dialog>) too: shown again, it is the last one opened.
    if (toastEl.showPopover) { toastEl.hidePopover(); toastEl.showPopover(); }
    clearTimeout(toastTimer);
    // Long enough to read: two short words, or two sentences.
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), Math.max(1800, String(msg).length * 80));
}

// The three marks the cards' explanations are written with, as the student page draws them
// (client/src/utils/marks.js). The text is made safe first.
const marked = (s) => esc(s).replace(/\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*[^*\s])\*|`([^`\n]+)`/g,
    (all, b, i, c) => (b ? `<b>${b}</b>` : i ? `<i>${i}</i>` : `<code>${c}</code>`));
function esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Put HTML in an element only when it is another HTML: a film that plays, a sound, an
// opened "Machine and queue" and the button under the pointer live in there, and an
// update comes every few seconds. The button that had the focus gets it back.
function setHtml(el, html) {
    if (el.drawn === html) return;
    const had = document.activeElement && el.contains(document.activeElement) ? document.activeElement.getAttribute('data-act') : null;
    el.drawn = html;
    el.innerHTML = html;
    for (const v of el.querySelectorAll('video[data-src]')) onScreen.observe(v);
    const again = had && el.querySelector(`[data-act="${cssAttr(had)}"]`);
    if (again) again.focus();
}

// The elements of a list, in this order, and no other. One already in its place is not
// touched, and moveBefore moves without stopping what plays inside.
function place(parent, els) {
    const wanted = new Set(els);
    for (const c of [...parent.children]) if (!wanted.has(c)) c.remove();
    els.forEach((el, i) => {
        const there = parent.children[i];
        if (there === el) return;
        if (el.isConnected && parent.moveBefore) parent.moveBefore(el, there || null);
        else parent.insertBefore(el, there || null);
    });
}

// ---- pictures, films, sounds: files of a machine, by name ---------------------
// The address is made here and nowhere else: the one the machine was heard from
// (`_media`, main.js) and a file name main.js has checked.
function mediaUrl(p, m) {
    return `${p._media}/${m.from === 'input' ? 'input-media' : 'images'}/${m.file.split('/').map(encodeURIComponent).join('/')}`;
}
// What to call a file nobody can see: the end ComfyQ gives a name when a card saves several
// ("…~2-drums_00001.flac"), else its kind.
function calledOf(m) {
    const own = /~([^/]+?)_*\d*_*\.\w+$/.exec(m.file || '');
    return own ? own[1] : ['image', 'video', 'audio'].includes(m.kind) ? KIND_WORD[m.kind] : String(m.file || '').split('.').pop().toUpperCase();
}

// One file or text, drawn. The icon lies under a picture or a film, and shows when that
// does not come: cleaned from the machine, or kept behind its password. A 3D model is
// drawn by its `still`, when the machine has one.
// `auto`: a film that plays by itself; `controls`: one with its buttons.
function thingHtml(p, m, { label = '', auto = false, controls = false } = {}) {
    if (m.kind === 'text' && m.text) return `<span class="m-text">${esc(controls ? m.text : m.text.slice(0, 600))}</span>`;
    const icon = `<span class="m-none">${svg(KIND_ICON[m.kind])}<b>${esc(calledOf(m))}</b></span>`;
    const name = esc(label || KIND_WORD[m.kind]), src = esc(mediaUrl(p, m.still ? { file: m.still } : m));
    if (m.kind === 'image' || m.kind === 'svg' || m.still) return `${icon}<img class="m" loading="lazy" decoding="async" src="${src}" alt="${name}">`;
    if (m.kind === 'video') return `${icon}<video class="m" data-src="${src}" muted loop playsinline preload="metadata"${auto ? ' data-auto' : ''}${controls ? ' controls' : ''} aria-label="${name}"></video>`;
    if (m.kind === 'audio') return `${icon}${controls ? `<audio controls preload="none" src="${src}" aria-label="${name}"></audio>` : ''}`;
    return icon;
}

// A film has a source only while it is on the screen, and one without buttons plays
// only then, never in a window nobody sees nor for somebody who asked for less motion.
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const onScreen = new window.IntersectionObserver((list) => {
    for (const e of list) { e.target.seen = e.isIntersecting; tendFilm(e.target); }
});
function tendFilm(v) {
    const loaded = !!v.getAttribute('src'), auto = v.getAttribute('data-auto') !== null;
    if (v.seen && !loaded) v.setAttribute('src', v.getAttribute('data-src'));
    if (v.getAttribute('controls') !== null) {              // its buttons decide, after the start
        if (v.seen && !loaded && auto && !calm.matches) Promise.resolve(v.play()).catch(() => {});
        return;
    }
    if (!v.seen && loaded) { v.removeAttribute('src'); v.load(); }
    if (v.seen && !document.hidden && !calm.matches && (auto || v.wanted)) Promise.resolve(v.play()).catch(() => {});
    else v.pause();
}
function tendFilms() { for (const v of document.querySelectorAll('video[data-src]')) tendFilm(v); }
document.addEventListener('visibilitychange', tendFilms);
calm.addEventListener('change', tendFilms);
document.addEventListener('error', (e) => { if (e.target.classList && e.target.classList.contains('m')) e.target.classList.add('gone'); }, true);
for (const ev of ['load', 'loadeddata']) document.addEventListener(ev, (e) => { if (e.target.classList) e.target.classList.remove('gone'); }, true);
// One that did not come is asked again now and then: its machine may have been starting again.
setInterval(() => {
    if (!document.hidden) for (const m of document.querySelectorAll('.m.gone[src]')) m.setAttribute('src', m.getAttribute('src'));
}, 30_000);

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
// "about 15 s", "about 3 min": how long one result takes, as somebody would say it.
function aboutTime(sec) {
    const s = Number(sec);
    if (!(s > 0)) return '';
    if (s < 8) return 'a few seconds';
    if (s < 55) return `about ${Math.round(s / 5) * 5} s`;
    if (s < 5400) return `about ${Math.max(1, Math.round(s / 60))} min`;
    return `about ${Math.round(s / 3600)} h`;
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
    const time = running ? 'running' : `at ${clock(j.scheduledAt)}`;      // tickTimes() adds for how long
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

// Whether one can start now, in a few words. A status names 25 waiting jobs of a card
// at most, and 60 of a machine: at that number there may be more.
function waitText(p, wf) {
    const { running, scheduled } = jobsFor(p, wf);
    const n = scheduled.length;
    if (!n) return running.length ? 'Busy, nobody waiting' : 'Free now';
    const more = n >= 25 || p.jobs.scheduled.length >= 60 ? ' or more' : '';
    return `${running.length ? 'Busy, ' : ''}${n}${more} waiting`;
}

// "Title · Model", the way a card is named everywhere in ComfyQ (cardLabel in the
// client): students pick by use case, but the model is always named too.
function wfLabel(wf) {
    return [titleOf(wf), modelOf(wf)].filter(Boolean).join(' · ');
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

// The student page of one served model (a machine can run several at once, each in its
// own lane with its own queue): the model is chosen HERE, so the booking form on the
// other side never has to ask which one. Older servers send no workflow id — then the
// plain address opens whatever that machine is serving. Never the admin panel (owner,
// 2026-11-17); a machine that serves nothing has no student page: ''.
function pageOf(p, wf) {
    const ip = hostOf(p);
    if (classify(p) !== 'serving' || !ip) return '';
    return `http://${ip}:${p.uiPort || 5173}${wf && wf.id ? `/user?workflow=${encodeURIComponent(wf.id)}` : ''}`;
}
const titleOf = (wf) => (wf && (wf.title || wf.name)) || 'a workflow';
const modelOf = (wf) => (wf && wf.name && wf.name !== titleOf(wf) ? wf.name : '');

// What the machine said its card needs, gives, and shows as an example (main.js,
// cleanCards), or null from an older server.
let cardInfos = {};
const infoOf = (p, wf) => (cardInfos[p._key] || []).find(c => wf && c.id === wf.id) || null;

// What goes in → what comes out. Small in a card: three things at most, and the one
// result that can be looked at; in the information window: all of them, with their names.
// A card without an example shows the kinds; what comes out, when nobody said it, is its category.
// The files of an example are on the card's machine, or on the one that made it
// (main.js, shownCards); that one may have left the list since.
function exampleAt(p, info) {
    const ex = info && info.example, at = ex && (ex.at ? machineOf(ex.at) : p);
    return at ? { ex, at } : {};
}
// The same example as the Gallery draws a job, by ComfyQ's own component. Null: there is none,
// or the component was not built, and flowHtml() says what it can.
function exampleJob(p, wf) {
    const info = window.ComfyQView && infoOf(p, wf), { ex, at } = exampleAt(p, info);
    if (!ex) return null;
    const named = (m, rows, i) => ({ ...m, label: ((m.key ? rows.find(n => n.key === m.key) : i && ex.gets.length === rows.length && rows[i - 1]) || {}).label || '' });
    return { at, it: { id: `card|${p._key}|${wf.id}`, card: wf.id, prompt: '', caption: ex.caption, example: true, resultViewer: info.resultViewer || '',
        inputs: ex.needs.map(m => named(m, info.needs)), outputs: ex.gets.map((m, i, all) => named({ ...m, key: '' }, info.gets, all.length > 1 && i + 1)) } };
}
const LOOKABLE = { image: 0, video: 0, audio: 1, text: 2, model3d: 3, file: 4 };
function flowHtml(p, wf, big) {
    const info = infoOf(p, wf), { ex, at } = exampleAt(p, info);
    const category = `<span class="flow-out box"><span class="m-none">${catIconSvg(wf)}<b>${esc(GROUP_LABEL[groupOfWf(wf)])}</b></span></span>`;
    if (!info) return `<div class="flow">${category}</div>`;
    const box = (m, label, cls, say, opts) => {
        const drawn = m.file || m.text ? thingHtml(at, m, { label, ...opts }) : `<span class="m-none">${svg(KIND_ICON[m.kind])}<b>${esc(label || KIND_WORD[m.kind] || '')}</b></span>`;
        return `<span class="${cls} box k-${m.still ? 'image' : esc(m.kind)}" title="${esc(label)}">${drawn}${say ? `<i class="tag">${esc(say)}</i>` : ''}</span>`;
    };
    const named = (m) => (info.needs.find(n => n.key && n.key === m.key) || {}).label || '';
    const needs = ex ? ex.needs.map(m => [m, named(m) || KIND_WORD[m.kind]]) : info.needs.filter(n => n.required).map(n => [{ kind: n.kind }, n.label]);
    const gets = (ex ? ex.gets : info.gets.map(g => ({ kind: g.kind })))
        .map((m, i, all) => [m, (all.length === info.gets.length && info.gets[i].label) || KIND_WORD[m.kind] || '']);
    const fig = (m, label, opts) => `<figure>${box(m, label, '', m.still ? '3D' : '', opts)}<figcaption>${esc(label)}</figcaption></figure>`;
    const arrow = `<span class="flow-arrow">${svg('arrow')}</span>`;
    if (big) {
        return `<div class="flow big">${needs.length ? `<div class="flow-in">${needs.map(([m, l]) => fig(m, l, { auto: true, controls: true })).join('')}</div>${arrow}` : ''}
            <div class="flow-outs">${gets.map(([m, l]) => fig(m, l, { auto: true, controls: true })).join('')}</div></div>`;
    }
    const rank = ([m]) => (m.still ? LOOKABLE.image + 0.5 : LOOKABLE[m.kind] ?? 4);   // a card's own film goes before a still of its 3D file
    const [best, bestLabel] = [...gets].sort((a, b) => rank(a) - rank(b))[0] || [];
    const is3d = best && gets.some(([m]) => m.kind === 'model3d' || m.kind === 'splat') && (best.still || best.kind !== 'model3d');
    const tag = (threeD, more) => [threeD ? '3D' : '', more > 0 ? `+ ${more}` : ''].filter(Boolean).join(' · ');
    return `<div class="flow">${needs.length ? `<div class="flow-in n${Math.min(3, needs.length)}">${needs.slice(0, 3)
        .map(([m, l], i) => box(m, l, '', tag(m.still, i === 2 ? needs.length - 3 : 0), { auto: true })).join('')}</div>${arrow}` : ''}
        ${best ? box(best, bestLabel, 'flow-out', tag(is3d, gets.length - 1), { auto: true, controls: best.kind === 'audio' }) : category}</div>`;
}

// Whether one can book, how long it takes, and on which machine.
function factsHtml(p, wf, selfIps) {
    const stale = classify(p) === 'stale', wait = waitText(p, wf);
    const time = aboutTime(wf.estimatedDurationSec || (infoOf(p, wf) || {}).estimatedDurationSec);
    return `<div class="card-facts">
            <span class="fact${stale ? ' off' : wait === 'Free now' ? ' free' : ' busy'}"><span class="dot"></span>${stale ? 'Not responding' : esc(wait)}</span>
            ${time ? `<span class="fact">${svg('clock')}${esc(time)}</span>` : ''}
            <span class="fact">${svg('computer')}${esc(p.name || 'Unknown machine')}${isSelf(p, selfIps) ? '<span class="self-tag">This machine</span>' : ''}</span>
            ${lockHtml(p)}
        </div>${clashHtml(p)}`;
}
// Reserved by its admin: you need the access password to book on it.
// Older servers don't send accessLocked at all — absent simply means open.
function lockHtml(p) {
    return p.accessLocked ? `<span class="chip-lock" title="This machine is reserved: you need its access password to book a job">${svg('lock')}Password required</span>` : '';
}
// Two machines broadcasting the same instance id (a config.json copied with
// a cloned drive image). They're shown as separate cards, but say why the
// names may look identical. Renaming under Network presence does NOT change
// the id: only a missing instance.id or a different Windows hostname makes
// the server mint a new one at boot (server/federation/systemInfo.js).
function clashHtml(p) {
    return p._idClash
        ? `<div class="id-clash" title="Two machines report the same ComfyQ instance id. On one of them, close ComfyQ, delete instance.id from ComfyQ\\config.json (or give the computer a different Windows name), and start ComfyQ again. Renaming under Network presence does not change the id.">⚠ Shares its identity with another machine</div>`
        : '';
}
function openHtml(p, wf) {
    const url = pageOf(p, wf), title = titleOf(wf), machine = p.name || 'Machine';
    return url ? `<button class="btn" data-act="open" data-url="${esc(url)}" aria-label="${esc(`Open ${title} on ${machine}`)}">Open</button>` : '';
}

// One card, in the parts that are drawn again on their own when they change (drawCard).
// `wf` null: a machine that serves nothing, a small card with its name and its state.
function cardParts(p, selfIps, wf) {
    const kind = classify(p);
    const machine = machineHtml(p, selfIps, wf, kind);
    if (!wf) {
        return { media: '', actions: '', machine, main: `
            <h2 class="card-title">${esc(p.name || 'Unknown machine')}${isSelf(p, selfIps) ? '<span class="self-tag">This machine</span>' : ''}</h2>
            <div class="card-facts"><span class="fact ${kind === 'stale' ? 'off' : ''}"><span class="dot"></span>${esc(stateLabel(p, kind))}</span>${lockHtml(p)}</div>
            <p class="card-sum">${kind === 'stale' ? 'It has stopped answering. It may be off, asleep or restarting.'
                : p.mode === 'admin' ? 'A teacher is setting it up.' : 'It is on, but serves no card.'}</p>${clashHtml(p)}` };
    }
    const info = infoOf(p, wf) || {}, sum = wf.summary || info.summary || wf.description;
    return {
        media: exampleJob(p, wf) ? '' : flowHtml(p, wf, false),
        main: `
            <h2 class="card-title">${esc(titleOf(wf))}</h2>
            ${modelOf(wf) ? `<div class="card-model" title="${esc(modelOf(wf))}">${esc(modelOf(wf))}</div>` : ''}
            ${sum ? `<p class="card-sum">${esc(sum)}</p>` : ''}
            ${factsHtml(p, wf, selfIps)}`,
        actions: `${openHtml(p, wf)}<button class="btn btn-quiet" data-act="info" aria-label="${esc(`More information about ${titleOf(wf)}`)}">More information</button>`,
        machine,
    };
}

// "Machine and queue", folded away under the card.
function machineHtml(p, selfIps, wf, kind) {
    const u = p.usage || {};
    // The computer's real name, when the admin gave it another one to show: which box it is.
    const host = p.hostname && p.hostname !== p.name ? ` <span class="machine-host" title="Computer name">${esc(p.hostname)}</span>` : '';
    const hw = [];
    if (p.gpu) hw.push(`${esc(p.gpu)}${p.vramGb ? ` · ${esc(p.vramGb)} GB` : ''}`);
    if (p.ramGb) hw.push(`${esc(p.ramGb)} GB RAM`);
    // The link to hand out is the student page of THIS card's lane, the one Open opens.
    const link = wf ? pageOf(p, wf) : '';
    const label = wf ? wfLabel(wf) : '';
    const { running, scheduled } = jobsFor(p, wf);
    const rows = [...running.map(j => jobRow(j, true)), ...scheduled.map(j => jobRow(j, false))];
    return `
        <dl class="machine-facts">
            <dt>Machine</dt><dd>${esc(p.name || 'Unknown machine')}${host}</dd>
            <dt>Address</dt><dd class="machine-ip">${esc([...new Set([hostOf(p), ...(p.ips || [])])].filter(Boolean).join(', ') || '—')}</dd>
            ${hw.length ? `<dt>Hardware</dt><dd>${hw.join('<br>')}</dd>` : ''}
            <dt>State</dt><dd class="state-line ${kind}">${esc(stateLabel(p, kind))}</dd>
            <dt>People</dt><dd><b>${Number(u.usersConnected) || 0}</b> connected · ${esc(idleText(u.idleSec))}</dd>
        </dl>
        ${link ? `<button class="copy-btn" data-act="copy" data-copy="${esc(link)}" data-label="${esc(label)}" title="${esc(`Copy the student link for ${label}`)}">${svg('copy')}Copy the student link</button>` : ''}
        ${wf ? `<div class="jobs-label">Queue${scheduled.length ? ` · ${scheduled.length} waiting` : ''}</div>
            ${rows.join('') || '<div class="no-jobs">Nothing queued</div>'}` : ''}`;
}

// The cards on the page, by key: { el, media, main, actions, machine, updated, p, wf }.
const views = new Map();
function makeCard(key, small) {
    const add = (parent, tag, cls, text = '') => { const d = document.createElement(tag); d.className = cls; if (text) d.textContent = text; parent.appendChild(d); return d; };
    const el = document.createElement('article');
    el.setAttribute('data-id', key);
    const v = { el, media: add(el, 'div', 'card-media'), main: add(el, 'div', 'card-main'), actions: add(el, 'div', 'card-actions') };
    const more = add(el, 'details', 'card-machine');       // its own element: open, it stays open
    add(more, 'summary', '', small ? 'About this machine' : 'Machine and queue');
    v.machine = add(more, 'div', 'machine-body');
    v.updated = add(more, 'div', 'updated');
    return v;
}
function drawCard(key, p, selfIps, wf) {
    const parts = cardParts(p, selfIps, wf);
    const v = views.get(key) || makeCard(key, !wf);
    views.set(key, v);
    Object.assign(v, { p, wf });
    v.el.className = `card${classify(p) === 'stale' ? ' stale' : ''}${isSelf(p, selfIps) ? ' self' : ''}${pageOf(p, wf) && wf ? ' clickable' : ''}${wf ? '' : ' small'}`;
    const shown = wf && exampleJob(p, wf);
    if (!shown) undraw(v.media);
    for (const part of Object.keys(parts)) setHtml(v[part], parts[part]);
    v.media.classList.toggle('drawn', !!shown);
    if (shown) draw(v.media, shown.at, shown.it, true, true);
    return v.el;
}

function sourceTag(p) {
    return p._source === 'added' ? ' · added by IP' : p._source === 'scan' ? ' · found by search' : '';
}

// Every card, in two lists: what can be booked (and what could until the machine went
// silent), then the machines that serve nothing. What a machine sent may still hold
// something no card can be made of: then that card is missing, and the others are drawn.
function drawCards(peers, selfIps) {
    const book = new Map(), rest = new Map();         // key -> element
    for (const p of peers) {
        const kind = classify(p);
        const served = kind === 'serving' || (kind === 'stale' && p.mode === 'student') ? servedOf(p).filter(w => w && w.id) : [];
        for (const wf of served.length ? served : [null]) {
            const key = cardKey(p, wf);
            try { (wf ? book : rest).set(key, drawCard(key, p, selfIps, wf)); }
            catch (e) { console.warn('[Discovery] a card could not be drawn:', e.message); }
        }
    }
    for (const [key, v] of [...views]) if (!book.has(key) && !rest.has(key)) { undraw(v.media); views.delete(key); }
    // A card filtered out is only taken off the page: back, it is as it was left.
    const cards = [...book.keys()].map(key => views.get(key)), shown = cards.filter(v => fits(v, cardFilters));
    const others = cardFilters.gets.length || cardFilters.needs.length ? [] : [...rest.keys()].map(key => views.get(key)).filter(v => fits(v, cardFilters));
    place(appEl, shown.map(v => v.el));
    place(othersGridEl, others.map(v => v.el));
    othersEl.classList.toggle('hidden', !others.length);
    drawFilters(peers, cards, shown.length, others.length);
}

// ---- the filters above the cards: a machine, what one gives, what one gets. They add up.
const M = {};
for (const id of ['mBar', 'mMachine', 'mAlone', 'mNeeds', 'mGets', 'mSaid', 'mClear', 'mEmpty']) M[id] = document.getElementById(id);
const NO_FILTER = { machine: '', needs: [], alone: false, gets: [] };
let cardFilters = NO_FILTER;
const FLOW_KINDS = [['', 'All'], ['text', 'Text'], ['image', 'Picture'], ['video', 'Film'], ['audio', 'Sound'], ['model3d', '3D model']];
const SAME_KIND = { splat: 'model3d', svg: 'image', mask: 'image', table: 'text' };     // a painted area is painted on a picture
const GROUP_GIVES = { '3d': 'model3d', audio: 'audio', description: 'text', image: 'image', 'image-edit': 'image', video: 'video', 'video-edit': 'video', motion: 'video' };

// A card fits when it takes everything chosen and gives everything chosen; `alone`: and asks
// for nothing else. What it gives: what it says, and what its category says (a tatami gives
// pictures, and is found under 3D).
function fits({ p, wf }, f) {
    const info = (wf && infoOf(p, wf)) || { needs: [], gets: [] }, kind = (x) => SAME_KIND[x.kind] || x.kind;
    const gives = [GROUP_GIVES[groupOfWf(wf)], ...info.gets.map(kind)];
    return (!f.machine || p._key === f.machine) && f.gets.every(k => gives.includes(k)) && f.needs.every(k => info.needs.some(n => kind(n) === k))
        && (!f.alone || info.needs.every(n => !n.required || f.needs.includes(kind(n))));
}
function drawFilters(peers, cards, shown, others) {
    const f = cardFilters, on = !!(f.machine || f.needs.length || f.gets.length);
    M.mBar.classList.toggle('hidden', !cards.length && !on);
    fillSelect(M.mMachine, 'All machines', machineChoices(peers), f.machine);
    const button = (row, kind, name, pressed, then) => {
        const n = cards.filter(v => fits(v, { ...f, ...then })).length;
        return `<button data-act="${row}-${kind}" data-kind="${kind}" aria-pressed="${pressed}"${n || pressed ? '' : ' class="none"'}>${name} <span>${n}</span></button>`;
    };
    // The two rows are one: the same kinds in the same order.
    const line = (row) => FLOW_KINDS.map(([kind, name]) => button(row, kind, row === 'needs' && kind === 'text' ? 'Prompt or text' : name,
        kind ? f[row].includes(kind) : !f[row].length, kind ? { [row]: [...new Set([...f[row], kind])] } : { [row]: [], ...(row === 'needs' ? { alone: false } : {}) })).join('');
    setHtml(M.mNeeds, line('needs'));
    setHtml(M.mGets, line('gets'));
    setHtml(M.mAlone, f.needs.length ? button('needs', 'alone', 'Only cards that ask for nothing else', f.alone, { alone: true }) : '');
    M.mSaid.textContent = !on ? '' : `${shown} of ${cards.length} card${cards.length === 1 ? '' : 's'}`;
    M.mClear.classList.toggle('hidden', !on);
    M.mEmpty.classList.toggle('hidden', !on || !peers.length || shown + others > 0);
}
function filterCards(change) {
    cardFilters = { ...cardFilters, ...change };
    render(last);
}
M.mMachine.addEventListener('change', () => filterCards({ machine: M.mMachine.value }));
for (const [row, el] of [['needs', M.mAlone], ['needs', M.mNeeds], ['gets', M.mGets]]) el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    const kind = b.getAttribute('data-kind'), had = cardFilters[row];
    if (kind === 'alone') { filterCards({ alone: !cardFilters.alone }); return; }
    const now = !kind ? [] : had.includes(kind) ? had.filter(k => k !== kind) : [...had, kind];
    filterCards({ [row]: now, ...(row === 'needs' && !now.length ? { alone: false } : {}) });
});
M.mClear.addEventListener('click', () => { filterCards(NO_FILTER); M.mMachine.focus(); });    // the button itself goes

// Between press and release the cards stay as they are: one rebuilt under the
// pointer loses the click. (Not ended by `blur`: a window can lose the focus while the
// button is down, and the release still comes.) What the click itself changed is drawn
// then too: a filter of the Gallery, the information window.
let pressing = false;
function released() {
    if (pressing) setTimeout(() => { pressing = false; render(last); renderGallery(); }, 0);   // after the click itself
}
for (const el of [appEl, othersGridEl, M.mBar, galleryViewEl]) el.addEventListener('pointerdown', () => { pressing = true; });
window.addEventListener('pointerup', released);
window.addEventListener('pointercancel', released);
window.addEventListener('change', released);              // a list keeps the release that chose in it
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

    if (!pressing) drawCards(peers, selfIps);
    renderInfo();
    galleryPeers();
    tickTimes();

    if (data.staticPeers) renderStaticChips(data.staticPeers, data.staticLive);
    if (data.scan) renderScan(data.scan);
}

function cssAttr(s) { return String(s == null ? '' : s).replace(/["\\]/g, '\\$&'); }

// The two texts that change with the time alone, outside of what drawCard compares.
function tickTimes() {
    const now = Date.now();
    for (const v of views.values()) v.updated.textContent = `Updated ${ago(now - (v.p._lastSeen || now))}${sourceTag(v.p)}`;
    for (const el of document.querySelectorAll('.job-timer[data-start]')) {
        el.textContent = `running · ${mmss(now - Number(el.getAttribute('data-start')))}`;
    }
}

// ---- "More information": one card explained, in a window over the list ---------
let infoCard = null;             // the card's entry of `views`; it outlives the card itself
let infoKey = '';
function openInfo(key) {
    infoCard = views.get(infoKey = key) || null;
    if (!infoCard) return;
    infoEl.showModal();              // before it is drawn: a viewer looks at its own size
    renderInfo();
    infoBodyEl.scrollTop = 0;
}
function infoHtml(p, wf) {
    const info = infoOf(p, wf) || { needs: [], gets: [], promptGuides: [] };
    const list = (rows, one) => `<ul class="ing">${rows.map(one).join('')}</ul>`;
    const cols = [
        info.needs.length ? `<section><h3>You give</h3>${list(info.needs, n => `<li>${svg(KIND_ICON[n.kind])}<div><b>${esc(n.label || KIND_WORD[n.kind])}</b>${n.required ? '' : ' <span class="opt">if you like</span>'}${n.hint ? `<p>${esc(n.hint)}</p>` : ''}</div></li>`)}</section>` : '',
        info.does ? `<section><h3>ComfyQ does</h3><p>${esc(info.does)}</p></section>` : '',
        info.gets.length ? `<section><h3>You get</h3>${list(info.gets, g => `<li>${svg(KIND_ICON[g.kind])}<div><b>${esc(g.label || KIND_WORD[g.kind])}</b></div></li>`)}</section>` : '',
    ].join('');
    const text = wf.description || info.description, sum = wf.summary || info.summary, { ex, at } = exampleAt(p, info);
    return `${ex && !window.ComfyQView ? flowHtml(p, wf, true) : ''}
        ${ex && (ex.caption || at !== p) ? `<p class="caption"><b>This example${at !== p ? ` was made on ${esc(at.name || 'another machine')}` : ''}.</b> ${esc(ex.caption)}</p>` : ''}
        ${sum ? `<p class="lead">${esc(sum)}</p>` : ''}
        ${cols ? `<div class="cols">${cols}</div>` : ''}
        ${text ? `<section><h3>In more depth</h3><p class="long">${marked(text)}</p></section>` : ''}
        ${info.promptGuides.length ? `<section><h3>How to write for it</h3><ul class="guides">${info.promptGuides.map(g => `<li><a href="${esc(g.url)}" data-link title="${esc(g.url)}">${esc(g.label || 'Prompt guide')} ↗</a>${g.tip ? `<p>${esc(g.tip)}</p>` : ''}</li>`).join('')}</ul></section>` : ''}`;
}
function renderInfo() {
    if (!infoCard || pressing) return;
    infoCard = views.get(infoKey) || infoCard;            // a card that went and came back has a new entry
    const { p, wf } = infoCard, here = views.has(infoKey);
    setHtml(infoHeadEl, `<h2 id="infoTitle" class="card-title">${esc(titleOf(wf))}</h2>
        ${modelOf(wf) ? `<div class="card-model">${esc(modelOf(wf))}</div>` : ''}${here ? factsHtml(p, wf, last.selfIps) : '<p class="card-facts">This machine has left the list.</p>'}`);
    const shown = exampleJob(p, wf);
    infoExampleEl.classList.toggle('hidden', !shown);
    if (shown) draw(infoExampleEl, shown.at, shown.it, false); else undraw(infoExampleEl);
    setHtml(infoMainEl, infoHtml(p, wf));
    setHtml(infoFootEl, `${here ? openHtml(p, wf) : ''}${p.accessLocked ? '<span class="foot-note">You will be asked for this machine\'s password.</span>' : ''}`);
}
infoEl.addEventListener('close', () => {                  // told a moment later: another card may be open by then
    if (!infoEl.open) { infoCard = null; undraw(infoExampleEl); setHtml(infoMainEl, ''); }     // its films and sounds stop
});
infoEl.addEventListener('click', (e) => {
    const link = e.target.closest('[data-link]');
    if (link) { e.preventDefault(); window.fleet.openLink(link.getAttribute('href')); return; }
    const act = (e.target.closest('[data-act]') || infoEl).getAttribute('data-act');
    if (!act) return;
    const v = infoCard;
    infoEl.close();
    if (act === 'open') openCard(v);
});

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
    // The settings are above the list of machines: from another tab, go there and open them.
    const away = activeTabKey !== MACHINES_KEY;
    if (away) switchTab(MACHINES_KEY);
    controlsEl.classList.toggle('hidden', !away && !controlsEl.classList.contains('hidden'));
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
// "Open" shows the rig's web UI inside the app as a named, closable tab;
// "Machines and workflows" and "Gallery" are always there before them.
const MACHINES_KEY = '__machines__';
const GALLERY_KEY = '__gallery__';
const tabs = new Map();          // key -> { key, name, url, wv }
let activeTabKey = MACHINES_KEY;

function renderTabbar() {
    const on = (key) => (key === activeTabKey ? ' active' : '');
    const said = (key) => (key === activeTabKey ? ' aria-current="page"' : '');
    let html = [[MACHINES_KEY, 'Machines and workflows', 'computer'], [GALLERY_KEY, 'Gallery', 'picture']].map(([key, name, icon]) =>
        `<button class="tab tab-home${on(key)}" data-key="${key}" data-act="${key}"${said(key)}>${svg(icon)}${name}</button>`).join('');
    for (const t of tabs.values()) {
        const tip = t.machine ? `${t.name} · on ${t.machine}` : t.name;
        html += `<div class="tab${on(t.key)}" data-key="${esc(t.key)}" title="${esc(tip)}">`
            + `<button class="tab-name" data-act="${esc(t.key)}"${said(t.key)}>${esc(t.name)}</button>`
            + `<button class="tab-close" data-close="${esc(t.key)}" title="Close tab" aria-label="${esc(`Close ${t.name}`)}">✕</button></div>`;
    }
    setHtml(tabbarEl, html);
}

function showActiveView() {
    machinesViewEl.classList.toggle('hidden', activeTabKey !== MACHINES_KEY);
    galleryViewEl.classList.toggle('hidden', activeTabKey !== GALLERY_KEY);
    webviewsEl.classList.toggle('hidden', !tabs.has(activeTabKey));
    for (const t of tabs.values()) t.wv.classList.toggle('hidden', t.key !== activeTabKey);
    renderTabbar();
    if (activeTabKey === GALLERY_KEY) galleryShown();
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
            showToast(`Couldn't reach ${machine || name}. It may be off or restarting: go back to Machines and workflows and click its card again in a moment.`);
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
    if (key !== MACHINES_KEY && key !== GALLERY_KEY && !tabs.has(key)) return;
    activeTabKey = key;
    showActiveView();
}

tabbarEl.addEventListener('click', (e) => {
    const close = e.target.closest && e.target.closest('.tab-close[data-close]');
    if (close) { e.stopPropagation(); closeMachineTab(close.getAttribute('data-close')); return; }
    const tab = e.target.closest && e.target.closest('.tab[data-key]');
    if (tab) switchTab(tab.getAttribute('data-key'));
});

// The page of a card, in its tab: what the card, its button and the information window do.
function openCard(v) {
    if (v && pageOf(v.p, v.wf)) openMachineTab(cardKey(v.p, v.wf), titleOf(v.wf), pageOf(v.p, v.wf), v.p.name || 'Machine');
}
function copyText(text, said) {
    Promise.resolve(window.fleet.copyText(text)).then(() => showToast(said)).catch(() => showToast('Could not copy'));
}
// Event delegation on stable parents — listeners attached ONCE, so a card/chip
// rebuild can't drop them (and clicks aren't tied to per-render elements).
// A click anywhere on a card opens it, except on what has a use of its own.
function cardClicked(e) {
    const card = e.target.closest('.card[data-id]');
    const v = card && views.get(card.getAttribute('data-id'));
    if (!v) return;
    const own = e.target.closest('button, a, details, audio, video[controls]');
    const act = own && own.getAttribute('data-act');
    if (act === 'copy') copyText(own.getAttribute('data-copy'), `Student link copied: ${own.getAttribute('data-label') || 'this workflow'}`);
    else if (act === 'info') openInfo(card.getAttribute('data-id'));
    else if ((!own || act === 'open') && v.wf) openCard(v);
}
appEl.addEventListener('click', cardClicked);
othersGridEl.addEventListener('click', cardClicked);
peerChipsEl.addEventListener('click', (e) => {
    const x = e.target.closest && e.target.closest('.chip-x[data-host]');
    if (x) window.fleet.removeStaticPeer(x.getAttribute('data-host'));
});

// Latest payload (declared before first render).
let last = { peers: [], staticPeers: [], scan: null };
let rangeEdited = false;        // the Search range holds something not applied yet
window.fleet.onPeers((d) => { last = d; render(d); });
window.fleet.onCards((d) => { cardInfos = d || {}; render(last); });
window.fleet.onSaid(showToast);
setInterval(tickTimes, 1000);   // refresh relative-time text only — no DOM rebuild
renderTabbar();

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
