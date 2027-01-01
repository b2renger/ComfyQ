// The Gallery: every result of every machine found, newest first. Loaded before
// renderer.js, whose esc(), setHtml(), place() and thingHtml() it uses when it draws.
//
// main.js reads the results (readJobs); here they are kept by machine, filtered and
// drawn a page at a time. Nothing is asked before the Gallery is opened, and only the
// last day after that.

const G = {};
for (const id of ['gWords', 'gMachine', 'gCard', 'gPerson', 'gKinds', 'gEx', 'gExSaid', 'gExamples', 'gFields', 'gRefresh', 'gCount', 'gNew', 'gNotes', 'gGrid', 'gEmpty', 'gMore',
    'viewer', 'vMedia', 'vPlace', 'vText', 'vFoot']) G[id] = document.getElementById(id);

const PAGE = 60;                 // tiles drawn at a time
const AGAIN_MS = 60_000;         // how often the last day is asked while the Gallery is open
const WHOLE_MS = 600_000;        // a list older than this is read whole when the Gallery opens
const RECENT_MS = 20 * 3_600_000; // the last day is enough only when the read before it is younger than that day
const KINDS = [['', 'All'], ['image', 'Pictures'], ['video', 'Films'], ['audio', 'Sounds'], ['model3d', '3D'], ['text', 'Texts'], ['file', 'Other files']];

const results = new Map();       // machine -> { state, whole, wholeAt, at, items }
const reading = new Set();       // machines asked and not answered yet
// `examples`: '' none of them, '+' with the rest, '!' only them. `field`: of them, those of one speciality.
const filters = { words: '', kind: '', machine: '', card: '', person: '', examples: '', field: '' };
const SHOW = [['', 'Hidden', 'hidden'], ['+', 'With the rest', 'shown with the rest'], ['!', 'Only examples', 'nothing else is shown']];
// The school's fields of study, as on the student page (client/src/utils/specialities.js).
const SPECIALITIES = new Map([['scenography', 'Scenography'], ['interior', 'Interior architecture'], ['industrial', 'Industrial design'],
    ['transportation', 'Transportation design'], ['uxui', 'UX/UI design'], ['graphic-motion', 'Graphic & motion design']]);
const specialityName = (key) => SPECIALITIES.get(key) || key || '';
const tiles = new Map();         // item id -> its element
let found = [];                  // what the filters let through, newest first
let shown = PAGE;
let known = new Set();           // the results let through when the page was last at its top; others wait behind "N new results"
let viewing = null;              // the item in the large view
let machinesDrawn = '';

// "Éloïse" is found with "eloise".
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// A machine's answer put into what is known of it. An answer of the last day replaces
// that day only; a machine that says nothing keeps what it gave; one that now asks for
// a password keeps nothing.
function mergeResults(old, got, machine, now) {
    const before = (old && old.items) || [];
    if (got.state !== 'ok') return { state: got.state, whole: true, wholeAt: 0, items: got.state === 'locked' ? [] : before };
    const items = got.items.map(it => ({ ...it, machine, id: `${machine}|${it.key}`, hay: fold([it.prompt, it.person, it.title, it.model, it.file, it.text, it.caption, specialityName(it.speciality)].join('\n')) }));
    if (!got.recent) return { state: 'ok', whole: got.whole, wholeAt: now, at: now, items };
    // A read that stopped half way says nothing about what it does not name.
    const named = new Set(items.map(it => it.id));
    return { ...old, state: 'ok', at: got.whole === false ? old.at : now, items: [...items, ...before.filter(it => it.slot < got.from || (got.whole === false && !named.has(it.id)))] };
}

const withExamples = (it, f) => (it.example ? !!f.examples && (!f.field || it.speciality === f.field) : f.examples !== '!');
// The filters combine; every word typed must be somewhere.
function pickResults(items, f) {
    const asked = fold(f.words).split(/\s+/).filter(Boolean);
    return items.filter(it => withExamples(it, f) && (!f.kind || it.kind === f.kind) && (!f.machine || it.machine === f.machine)
        && (!f.card || it.card === f.card) && (!f.person || it.person === f.person) && asked.every(w => it.hay.includes(w)));
}

const machineOf = (key) => (last.peers || []).find(p => p && p._key === key);
const personOf = (it) => (it.speciality ? `Example · ${specialityName(it.speciality)}` : it.example ? 'Example' : it.person || 'somebody');
function whenOf(it) {
    if (!it.at) return '';
    try { return new Date(it.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}
const sizeOf = (n) => (n > 0 ? (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`) : '');

function ask(key, whole) {
    if (reading.has(key)) return;
    reading.add(key);
    const old = results.get(key);
    const recent = !whole && !!old && old.state === 'ok' && Date.now() - old.at < RECENT_MS;
    Promise.resolve(window.fleet.readResults(key, recent)).then((got) => {
        results.set(key, mergeResults(old, got || { state: 'silent' }, key, Date.now()));
    }).catch((e) => console.warn('[Discovery] results:', e.message)).finally(() => { reading.delete(key); renderGallery(); });
}
function askAll(whole) { for (const p of last.peers || []) if (p) ask(p._key, whole); }

// The Gallery tab was opened.
function galleryShown() {
    for (const p of last.peers || []) if (p) ask(p._key, Date.now() - ((results.get(p._key) || {}).wholeAt || 0) > WHOLE_MS);
    renderGallery();
}
// The list of machines came again (every few seconds): draw only when it says something
// new, and ask a machine that was not there before.
function galleryPeers() {
    if (activeTabKey !== GALLERY_KEY) return;
    for (const p of last.peers || []) if (p && !results.has(p._key)) ask(p._key, true);
    const now = JSON.stringify((last.peers || []).filter(Boolean).map(p => [p._key, p.name, p._media, p._stale, pageOf(p, null)]));
    if (now !== machinesDrawn) { machinesDrawn = now; renderGallery(); }
}

function fillSelect(el, all, options, chosen) {
    if (document.activeElement === el && el.matches(':open')) return;     // somebody is choosing in it
    el.names = new Map([...(el.names || []), ...options]);                // the choice keeps its name when it has nothing left
    const rows = options.some(([v]) => v === chosen) || !chosen ? options : [[chosen, `${el.names.get(chosen) || chosen} (nothing now)`], ...options];
    setHtml(el, [['', all], ...rows].map(([v, name]) => `<option value="${esc(v)}">${esc(name)}</option>`).join(''));
    el.value = chosen;
}
// The machines to choose from; two of one name with their addresses.
const machineChoices = (peers) => peers.map(p => [p._key, `${p.name || 'Unknown machine'}${peers.filter(x => x.name === p.name).length > 1 ? ` (${hostOf(p)})` : ''}`])
    .sort((a, b) => a[1].localeCompare(b[1]));
function distinct(items, value, name) {
    const seen = new Map();
    for (const it of items) if (value(it) && !seen.has(value(it))) seen.set(value(it), name(it));
    return [...seen].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
}

function tileHtml(it, p) {
    return `<span class="t-media box k-${it.still ? 'image' : esc(it.kind)}">${thingHtml(p, it, { label: it.title })}${it.still ? '<i class="tag">3D</i>' : ''}</span>
        <span class="t-title">${esc(it.title)}</span>
        <span class="t-by">${esc([personOf(it), whenOf(it)].filter(Boolean).join(' · '))}</span>`;
}

function renderGallery() {
    if (activeTabKey !== GALLERY_KEY || pressing) return;
    const peers = new Map((last.peers || []).filter(Boolean).map(p => [p._key, p]));
    for (const key of [...results.keys()]) if (!peers.has(key)) results.delete(key);
    const all = [...results.values()].flatMap(r => r.items).sort((a, b) => b.at - a.at);
    const some = all.filter(it => withExamples(it, filters));

    // ---- the filters: what there is to choose from
    fillSelect(G.gMachine, 'All machines', machineChoices([...peers.values()]), filters.machine);
    fillSelect(G.gCard, 'All cards', distinct(some, it => it.card, it => it.title), filters.card);
    fillSelect(G.gPerson, 'Everyone', distinct(some.filter(it => !it.example), it => it.person, it => it.person), filters.person);
    // ---- the examples: how to show them, then of which field of study. Every field is
    // named, also one without an example now.
    const button = (what, v, name, on, n) => `<button data-act="${what}-${esc(v)}" data-${what}="${esc(v)}" aria-pressed="${on}"${n === 0 && !on ? ' class="none"' : ''}>${esc(name)}${n === undefined ? '' : ` <span>${n}</span>`}</button>`;
    const fields = ['', ...new Set([...SPECIALITIES.keys(), ...all.map(it => it.speciality), filters.field].filter(Boolean))];
    setHtml(G.gExamples, SHOW.map(([v, name]) => button('examples', v, name, v === filters.examples)).join(''));
    setHtml(G.gFields, fields.map(v => button('field', v, specialityName(v) || 'All', v === filters.field && !!filters.examples, pickResults(all, { ...filters, examples: '!', field: v }).length)).join(''));
    G.gExSaid.textContent = [filters.examples && specialityName(filters.field), SHOW.find(([v]) => v === filters.examples)[2]].filter(Boolean).join(' · ');
    const ofKind = pickResults(all, { ...filters, kind: '' });
    setHtml(G.gKinds, KINDS.map(([kind, name]) => {
        const n = kind ? ofKind.filter(it => it.kind === kind).length : ofKind.length;
        return kind === 'file' && !n && filters.kind !== 'file' ? ''
            : `<button data-act="kind-${kind}" data-kind="${kind}" aria-pressed="${kind === filters.kind}">${name} <span>${n}</span></button>`;
    }).join(''));

    // ---- the tiles. Somebody who has scrolled down, or looks at one large, is not
    // pushed about by a result that comes in, nor by a machine that answers late: they
    // wait behind a button.
    const top = galleryViewEl.scrollTop < 40 && !G.viewer.open;
    const picked = pickResults(all, filters);
    // The examples of one field are a project: they read from its start, machine by machine.
    const project = filters.examples === '!' && !!filters.field;
    const shows = top || project ? picked : picked.filter(it => known.has(it.id)), waiting = picked.length - shows.length;
    found = project ? [...picked].sort((a, b) => a.machine.localeCompare(b.machine) || a.at - b.at) : shows;
    if (top || project) known = new Set(picked.map(it => it.id));
    G.gNew.classList.toggle('hidden', !waiting);
    if (waiting) G.gNew.textContent = `${waiting} new result${waiting === 1 ? '' : 's'}: show`;

    const page = found.slice(0, shown), keep = new Set(page.map(it => it.id));
    for (const id of [...tiles.keys()]) if (!keep.has(id)) tiles.delete(id);
    place(G.gGrid, page.map((it) => {
        let el = tiles.get(it.id);
        if (!el) {
            tiles.set(it.id, el = document.createElement('button'));
            el.className = 'tile';
            el.setAttribute('data-id', it.id);
        }
        // Its name for a screen reader: a text tile would read its whole text.
        el.setAttribute('aria-label', [KIND_WORD[it.kind], it.title, personOf(it), whenOf(it)].filter(Boolean).join(', '));
        setHtml(el, tileHtml(it, peers.get(it.machine)));
        return el;
    }));
    G.gMore.classList.toggle('hidden', found.length <= page.length);

    // ---- in words
    const hidden = filters.examples ? 0 : all.length - some.length;
    G.gCount.textContent = !found.length ? '' : page.length < found.length
        ? `${page.length} of ${found.length} results shown` : `${found.length} result${found.length === 1 ? '' : 's'}`;
    setHtml(G.gNotes, [...peers.values()].map((p) => {
        const r = results.get(p._key), name = esc(p.name || 'Unknown machine');
        const say = !r ? `reading ${name}…`
            : r.state === 'locked' ? `${name}: password required, its results are not shown here`
            : r.state === 'none' ? `${name} shows no results while a teacher sets it up`
            : r.state !== 'ok' ? `${name} did not answer`
            : !r.whole ? `${name}: its newest results only` : '';
        return say ? `<span>${say}</span>` : '';
    }).join(''));
    G.gEmpty.classList.toggle('hidden', !!found.length);
    if (!found.length) setHtml(G.gEmpty, emptyHtml(peers.size, filters.examples ? all.length : some.length, hidden));
    if (viewing) view(viewing);                               // its machine may have gone, or come back
}

function emptyHtml(machines, some, examples) {
    if (!machines) return '<p>No ComfyQ machines found yet.</p><p class="hint">Their results appear here as soon as one is found.</p>';
    if (reading.size && !some) return '<p>Reading the results…</p>';
    if (filters.examples === '!' && filters.field && !reading.size && ![...results.values()].some(r => r.items.some(it => it.speciality === filters.field))) {
        return `<p>None of these machines shows an example for ${esc(specialityName(filters.field))} right now.</p><button class="btn btn-quiet" data-act="clear">Clear the filters</button>`;
    }
    if (some) return '<p>Nothing matches these filters.</p><button class="btn btn-quiet" data-act="clear">Clear the filters</button>';
    return `<p>Nothing to show yet.</p><p class="hint">What people make on these machines appears here.</p>${examples
        ? `<button class="btn btn-quiet" data-act="examples">Show the examples (${examples})</button>` : ''}`;
}

function filterBy(change) {
    Object.assign(filters, change);
    shown = PAGE;
    galleryViewEl.scrollTop = 0;
    renderGallery();
}
G.gWords.addEventListener('input', () => filterBy({ words: G.gWords.value }));
G.gMachine.addEventListener('change', () => filterBy({ machine: G.gMachine.value }));
G.gCard.addEventListener('change', () => filterBy({ card: G.gCard.value }));
G.gPerson.addEventListener('change', () => filterBy({ person: G.gPerson.value }));
G.gExamples.addEventListener('click', (e) => {
    const b = e.target.closest('[data-examples]'), examples = b && b.getAttribute('data-examples');
    if (b) filterBy({ examples, field: examples ? filters.field : '' });
});
G.gFields.addEventListener('click', (e) => {                  // one of a hidden kind is asked for: they are shown
    const b = e.target.closest('[data-field]');
    if (b) filterBy({ field: b.getAttribute('data-field'), examples: filters.examples || '!' });
});
// Folded or not, as it was left.
try { G.gEx.open = localStorage.getItem('comfyq-fleet-examples') !== 'folded'; } catch { /* open */ }
G.gEx.addEventListener('toggle', () => { try { localStorage.setItem('comfyq-fleet-examples', G.gEx.open ? 'open' : 'folded'); } catch { /* next time */ } });
G.gKinds.addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (b) filterBy({ kind: b.getAttribute('data-kind') });
});
G.gEmpty.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.getAttribute('data-act') === 'examples') { filterBy({ examples: '+' }); return; }
    G.gWords.value = '';
    const any = [...results.values()].some(r => r.items.some(it => it.example));
    filterBy({ words: '', kind: '', machine: '', card: '', person: '', examples: any ? filters.examples : '', field: '' });
});
G.gRefresh.addEventListener('click', () => { askAll(true); renderGallery(); });
G.gNew.addEventListener('click', () => { galleryViewEl.scrollTop = 0; renderGallery(); });
G.gMore.addEventListener('click', () => { shown += PAGE; renderGallery(); });
setInterval(() => { if (activeTabKey === GALLERY_KEY && !document.hidden) askAll(false); }, AGAIN_MS);

// A film of a tile plays under the pointer, or with the focus on it.
function wantFilm(e, yes) {
    const tile = e.target.closest && e.target.closest('.tile');
    const film = tile && tile.querySelector('video');
    if (!film || !!film.wanted === yes || (!yes && tile.contains(e.relatedTarget))) return;
    film.wanted = yes;
    tendFilm(film);
}
for (const [ev, yes] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) G.gGrid.addEventListener(ev, (e) => wantFilm(e, yes));

// ---- one result, large --------------------------------------------------------
G.gGrid.addEventListener('click', (e) => {
    const tile = e.target.closest('.tile');
    const it = tile && found.find(x => x.id === tile.getAttribute('data-id'));
    if (!it) return;
    view(it);
    G.viewer.showModal();
});

function view(it) {
    const same = viewing && viewing.id === it.id;
    viewing = it;
    const p = machineOf(it.machine);
    const at = found.findIndex(x => x.id === it.id);
    setHtml(G.vPlace, at < 0 ? '' : `${at + 1} of ${found.length}<span class="for-readers">: ${esc(it.title)}</span>`);
    const drawn = p ? thingHtml(p, it, { label: it.title, auto: true, controls: true }) : '';
    if (p || !same) setHtml(G.vMedia, `<div class="box k-${it.still ? 'image' : esc(it.kind)}">${drawn}${it.kind === 'model3d'
        ? '<p>Download it, or open it on its machine to turn it around.</p>' : it.kind === 'file' ? '<p>This kind of file cannot be shown here. Download it.</p>' : ''}</div>`);
    const row = (name, value) => (value ? `<dt>${name}</dt><dd>${esc(value)}</dd>` : '');
    setHtml(G.vText, `<h2 class="card-title">${esc(it.title)}</h2>${it.model && it.model !== it.title ? `<div class="card-model">${esc(it.model)}</div>` : ''}
        ${it.example ? `<p class="caption"><b>An example${it.speciality ? ` for ${esc(specialityName(it.speciality))}` : ' of this card'}.</b> ${esc(it.caption)}</p>` : ''}
        ${it.prompt ? `<h3>Prompt</h3><p class="long">${esc(it.prompt)}</p>` : ''}
        <dl class="machine-facts">${row('Made by', it.example ? '' : personOf(it))}${row('On', p ? p.name || 'Unknown machine' : 'a machine that has left the list')}${row('Date', whenOf(it))}${row('File', [it.file && it.file.split('/').pop(), sizeOf(it.size)].filter(Boolean).join(' · '))}</dl>`);
    const wf = p && servedOf(p).find(w => w && w.id && w.id === it.card);
    setHtml(G.vFoot, `${it.file && p ? '<button class="btn" data-act="save">Download</button>' : ''}${it.text ? '<button class="btn" data-act="copy">Copy the text</button>' : ''}
        ${p && pageOf(p, wf || null) ? '<button class="btn btn-quiet" data-act="page">Open on its machine</button>' : '<span class="foot-note">Its machine cannot be opened right now.</span>'}`);
}
function step(by) {
    const at = found.findIndex(x => viewing && x.id === viewing.id);
    const next = found[at < 0 ? 0 : at + by];
    if (next) view(next);
}
G.viewer.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'), it = viewing, p = it && machineOf(it.machine);
    const act = b && b.getAttribute('data-act');
    if (act === 'prev') step(-1);
    else if (act === 'next') step(1);
    else if (act === 'close') G.viewer.close();
    else if (act === 'copy') copyText(it.text, 'Text copied');
    else if (act === 'save') Promise.resolve(!!p && window.fleet.saveResult(mediaUrl(p, it))).then((ok) => { if (!ok) showToast('Its machine cannot be reached right now.'); });
    else if (act === 'page' && p) {
        const wf = servedOf(p).find(w => w && w.id && w.id === it.card) || null;
        G.viewer.close();
        openMachineTab(cardKey(p, wf), wf ? titleOf(wf) : p.name || 'Machine', pageOf(p, wf), p.name || 'Machine');
    }
});
G.viewer.addEventListener('keydown', (e) => {
    if (e.target.closest('video, audio')) return;            // there, the arrows move in the film
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
});
// Closed on another result than it was opened on: the grid goes to that one.
G.viewer.addEventListener('close', () => {
    setHtml(G.vMedia, '');                                    // its film or sound stops
    const at = found.findIndex(x => viewing && x.id === viewing.id);
    const id = viewing && viewing.id;
    viewing = null;
    if (at >= shown) shown = at + 1;
    renderGallery();
    if (tiles.has(id)) { tiles.get(id).focus(); tiles.get(id).scrollIntoView({ block: 'nearest' }); }
});
