// The Gallery: what was made on every machine found, one tile for each job, newest first.
// Loaded before renderer.js, whose esc(), setHtml(), place() and thingHtml() it uses when it
// draws.
//
// main.js reads the results (readJobs); here they are kept by machine, filtered and
// drawn a page at a time. Nothing is asked before the Gallery is opened, and only the
// last day after that.
//
// A result is drawn by ComfyQ's own components (window.ComfyQView, viewer/view.js, built from
// client/src/discovery), as on the student page. Without that file, which a developer has to
// build, each is drawn by thingHtml(), as the cards are.

const G = {};
for (const id of ['gWhose', 'gWords', 'gMachine', 'gCard', 'gPerson', 'gKinds', 'gEx', 'gExSaid', 'gExamples', 'gFields', 'gRefresh', 'gCount', 'gNew', 'gNotes', 'gGrid', 'gEmpty', 'gMore',
    'viewer', 'vMedia', 'vPlace', 'vText', 'vFoot', 'who', 'whoName', 'whoSaid', 'setName', 'setNameForm']) G[id] = document.getElementById(id);

const PAGE = 60;                 // tiles drawn at a time
const AGAIN_MS = 60_000;         // how often the last day is asked while the Gallery is open
const WHOLE_MS = 600_000;        // a list older than this is read whole when the Gallery opens
const RECENT_MS = 20 * 3_600_000; // the last day is enough only when the read before it is younger than that day
const KINDS = [['', 'All'], ['image', 'Pictures'], ['video', 'Films'], ['audio', 'Sounds'], ['model3d', '3D'], ['text', 'Texts'], ['file', 'Other files']];

const results = new Map();       // machine -> { state, whole, wholeAt, at, items }
const reading = new Set();       // machines asked and not answered yet
// `whose`: 'mine' or 'all', of what people made; `me`: the name that is mine, as main.js keeps it.
// `examples`: '' none of them, '+' with the rest, '!' only them. `field`: of them, those of one speciality.
const filters = { words: '', kind: '', machine: '', card: '', whose: 'mine', me: '', person: '', examples: '', field: '' };
const SHOW = [['', 'Hidden', 'hidden'], ['+', 'With the rest', 'shown with the rest'], ['!', 'Only examples', 'nothing else is shown']];
// The school's fields of study, as on the student page (client/src/utils/specialities.js).
const SPECIALITIES = new Map([['scenography', 'Scenography'], ['interior', 'Interior architecture'], ['industrial', 'Industrial design'],
    ['transportation', 'Transportation design'], ['uxui', 'UX/UI design'], ['graphic-motion', 'Graphic & motion design']]);
const BENCHMARK = '-';           // the examples made for no field: the standard run of every card. No field can have this key
const specialityName = (key) => (key === BENCHMARK ? 'Benchmark' : SPECIALITIES.get(key) || key || '');
const tiles = new Map();         // item id -> its element
let found = [];                  // what the filters let through, newest first
let shown = PAGE;
let known = new Set();           // the results let through when the page was last at its top; others wait behind "N new results"
let viewing = null;              // the item in the large view
let machinesDrawn = '';

// "Éloïse" is found with "eloise".
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// What a job is for: what somebody would call its result. A 3D model before the maps it was
// painted from, a film before its first picture, a picture before the words written beside it.
// (As the student page does it: server/realtime/realtimeBus.js, result_filename.)
const RANK = ['splat', 'model3d', 'video', 'image', 'svg', 'audio', 'text', 'file'];
const mainOf = (it) => [...it.outputs].sort((a, b) => a.temp - b.temp || RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || !!b.still - !!a.still)[0];

// A machine's answer put into what is known of it. An answer of the last day replaces
// that day only; a machine that says nothing keeps what it gave; one that now asks for
// a password keeps nothing.
// ★ The id of an example says nothing of its machine: the same one on two machines is one tile.
function mergeResults(old, got, machine, now) {
    const before = (old && old.items) || [];
    if (got.state !== 'ok') return { state: got.state, whole: true, wholeAt: 0, items: got.state === 'locked' ? [] : before };
    const items = got.items.map((it) => {
        const main = mainOf(it), named = it.outputs.find(o => o.file), said = it.outputs[0].text;
        return {
            ...it, machine, kind: SAME_KIND[main.kind] || main.kind,
            id: it.example ? `example|${it.card}|${named ? named.file : `${said.length}|${said.slice(0, 120)}`}` : `${machine}|${it.key}`,
            hay: fold([it.prompt, it.person, it.title, it.model, it.caption, specialityName(it.speciality), ...it.outputs.flatMap(o => [o.file, o.text])].join('\n')),
        };
    });
    if (!got.recent) return { state: 'ok', whole: got.whole, wholeAt: now, at: now, items };
    // A read that stopped half way says nothing about what it does not name.
    const named = new Set(items.map(it => it.id));
    return { ...old, state: 'ok', at: got.whole === false ? old.at : now, items: [...items, ...before.filter(it => !named.has(it.id) && (it.slot < got.from || got.whole === false))] };
}

// The machines of a school have the same examples: each is shown once, from a machine that
// answers, has the pictures of its 3D models, and is always the same one otherwise. What only
// the other one says of it (an older ComfyQ names no speciality) is kept.
function onceEach(items, peers) {
    const seen = new Map();
    const worth = (it) => ((peers.get(it.machine) || { _stale: true })._stale ? 0 : 1000) + [...it.inputs, ...it.outputs].filter(t => t.still).length;
    for (const it of items) {
        const other = it.example && seen.get(it.id);
        if (!other) { seen.set(it.id, it); continue; }
        const d = worth(it) - worth(other) || (it.machine < other.machine ? 1 : -1), [best, rest] = d > 0 ? [it, other] : [other, it];
        seen.set(it.id, { ...best, speciality: best.speciality || rest.speciality, caption: best.caption || rest.caption });
    }
    return [...seen.values()];
}

const samePerson = (a, b) => !!fold(a).trim() && fold(a).trim() === fold(b).trim();
const ofField = (it, field) => !field || (field === BENCHMARK ? !it.speciality : it.speciality === field);
const fitsRows = (it, f) => (it.example ? !!f.examples && ofField(it, f.field) : f.examples !== '!' && (f.whose !== 'mine' || samePerson(it.person, f.me)));
// The filters combine; every word typed must be somewhere. An example is nobody's.
function pickResults(items, f) {
    const asked = fold(f.words).split(/\s+/).filter(Boolean);
    return items.filter(it => fitsRows(it, f) && (!f.kind || it.kind === f.kind) && (!f.machine || it.machine === f.machine)
        && (!f.card || it.card === f.card) && (!f.person || it.example || samePerson(it.person, f.person)) && asked.every(w => it.hay.includes(w)));
}

const machineOf = (key) => (last.peers || []).find(p => p && p._key === key);
const personOf = (it) => (it.speciality ? `Example · ${specialityName(it.speciality)}` : it.example ? 'Example' : it.person || 'somebody');
function whenOf(it) {
    if (!it.at) return '';
    try { return new Date(it.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}
const sizeOf = (n) => (n > 0 ? (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`) : '');
// An example is called by the first clause of its caption ("The poster in six layers: the
// word, …"), a job by its card. A colon inside a figure ("3:2") ends nothing.
const captionParts = (it) => { const m = /^(.+?)(?:[.:]\s+(.*)|[.:]?)$/s.exec(it.caption || ''); return m ? [m[1], m[2] || ''] : ['', '']; };
const nameOf = (it) => captionParts(it)[0] || it.title;
const underOf = (it) => (it.example ? (it.caption ? it.title : it.model) : [it.person || 'somebody', whenOf(it)].filter(Boolean).join(' · '));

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
    const now = JSON.stringify((last.peers || []).filter(Boolean).map(p => [p._key, p.name, p._media, p._stale]));
    if (now !== machinesDrawn) { machinesDrawn = now; renderGallery(); }
}

// ---- who somebody is ------------------------------------------------------------
// Asked once, at the first start; after that only *Mine* asks. Kept by main.js, which gives
// it to every page opened in a tab.
function askName() {
    G.whoName.value = filters.me;
    G.whoSaid.textContent = '';
    if (!G.who.open) G.who.showModal();
}
window.fleet.onName(({ name, asked, from }) => {
    const other = name !== filters.me;
    filters.me = name;
    if (document.activeElement !== G.setName) G.setName.value = name;
    if (!asked) askName();
    if (from === 'page') showToast(`You are ${name} now: the name typed in the page is used on every machine, and for "Mine" in the Gallery.`);
    if (!other) return;
    for (const r of results.values()) r.wholeAt = 0;       // a busy machine is asked for this person's results by name
    if (activeTabKey === GALLERY_KEY) galleryShown();
});
function saveName(text, refused) {
    Promise.resolve(window.fleet.setName(text)).then((r) => {
        if (r && r.ok === false) { refused(r.error); return; }
        if (G.who.open) G.who.close();
        showToast(tabs.size ? 'Name saved. A machine that is already open keeps the old one: close its tab and open it again.' : `Hello ${r.name}.`);
    });
}
G.who.addEventListener('submit', (e) => { e.preventDefault(); saveName(G.whoName.value, (why) => { G.whoSaid.textContent = why; }); });
G.who.addEventListener('click', (e) => { if (e.target.closest('[data-act="later"]')) G.who.close(); });
// Closed without a name (Later, Escape, a click beside it): not asked again by itself.
G.who.addEventListener('close', () => { if (!filters.me) window.fleet.setName(null); });
G.setNameForm.addEventListener('submit', (e) => { e.preventDefault(); saveName(G.setName.value, showToast); });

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

// ---- drawing a result -----------------------------------------------------------
// What ComfyQ's components ask for, every address made by mediaUrl(). In a tile the words
// somebody typed are one of the things that went in; the large view has them beside it.
function jobFor(p, it, compact) {
    const thing = (m) => ({ kind: m.kind, url: m.file ? mediaUrl(p, m) : null, text: m.text || '', label: m.label || '', still: m.still ? mediaUrl(p, { file: m.still }) : null, temp: !!m.temp });
    const typed = compact && it.example && it.prompt ? [{ kind: 'text', text: it.prompt }] : [];
    return { id: it.id, workflowId: it.card, prompt: it.prompt, caption: it.caption, resultViewer: it.resultViewer, inputs: [...it.inputs, ...typed].map(thing), outputs: it.outputs.map(thing) };
}
// Draws in `el` only what is not there already: this runs every few seconds, and a film or a
// turned model must not start again.
let listening = false;
function draw(el, p, it, compact, play = false) {
    const m = mainOf(it), job = jobFor(p, it, compact);
    // (the large view is dark in both themes, so that a result is seen alike)
    const theme = compact && document.documentElement.classList.contains('light') ? 'light' : 'dark', now = JSON.stringify([job, theme]);
    if (el.job === now) return;
    el.job = now;
    if (!window.ComfyQView) {
        setHtml(el, `<div class="box k-${m.still ? 'image' : esc(m.kind)}">${thingHtml(p, m, { label: it.title, ...(compact ? {} : { auto: true, controls: true }) })}${m.still ? '<i class="tag">3D</i>' : ''}</div>`);
        return;
    }
    if (!listening) { listening = true; window.ComfyQView.onDownload(save); }
    window.ComfyQView.draw(el, { job, compact, theme, ...(play ? { play } : {}) });
}
function undraw(el) {
    if (!el.job) return;
    el.job = null;
    if (window.ComfyQView) window.ComfyQView.clear(el); else setHtml(el, '');
}
function save(url) {
    Promise.resolve(window.fleet.saveResult(url)).then((ok) => { if (!ok) showToast('Its machine cannot be reached right now.'); });
}

// A tile holds players and a 3D viewer, so it is no button itself: its words are.
function makeTile(id) {
    const el = document.createElement('article');
    el.className = 'tile';
    el.setAttribute('data-id', id);
    el.media = document.createElement('div');
    el.media.className = 't-media';
    el.words = document.createElement('button');
    el.words.className = 't-words';
    el.appendChild(el.media);
    el.appendChild(el.words);
    return el;
}
const wordsHtml = (it) => `<span class="t-title" title="${esc(nameOf(it))}">${esc(nameOf(it))}</span><span class="t-by">${esc(underOf(it))}</span>`;

function renderGallery() {
    if (activeTabKey !== GALLERY_KEY || pressing) return;
    const peers = new Map((last.peers || []).filter(Boolean).map(p => [p._key, p]));
    for (const key of [...results.keys()]) if (!peers.has(key)) results.delete(key);
    // (the machine first: an example another one has as well is still on this one)
    const all = onceEach([...results.values()].flatMap(r => r.items).filter(it => !filters.machine || it.machine === filters.machine), peers).sort((a, b) => b.at - a.at);
    const some = all.filter(it => fitsRows(it, filters));

    // ---- the filters: what there is to choose from
    const button = (what, v, name, on, n) => `<button data-act="${what}-${esc(v)}" data-${what}="${esc(v)}" aria-pressed="${on}"${n === 0 && !on ? ' class="none"' : ''}>${esc(name)}${n === undefined ? '' : ` <span>${n}</span>`}</button>`;
    // With nothing but examples on the page, which are nobody's, neither is what is seen.
    setHtml(G.gWhose, [['mine', 'Mine'], ['all', "Everyone's"]].map(([v, name]) => button('whose', v, name, v === filters.whose && filters.examples !== '!')).join(''));
    fillSelect(G.gMachine, 'All machines', machineChoices([...peers.values()]), filters.machine);
    fillSelect(G.gCard, 'All cards', distinct(some, it => it.card, it => it.title), filters.card);
    G.gPerson.classList.toggle('hidden', filters.whose === 'mine' || filters.examples === '!');
    fillSelect(G.gPerson, 'All persons', distinct(some.filter(it => !it.example), it => fold(it.person).trim(), it => it.person.trim()), filters.person);
    // ---- the examples: how to show them, then of which field of study. Every field is
    // named, also one without an example now.
    const fields = ['', ...new Set([...SPECIALITIES.keys(), ...all.map(it => it.speciality), filters.field].filter(v => v && v !== BENCHMARK)), BENCHMARK];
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
    // The examples of one field are a project: they read from its start.
    const project = filters.examples === '!' && !!filters.field && filters.field !== BENCHMARK;
    const shows = top || project ? picked : picked.filter(it => known.has(it.id)), waiting = picked.length - shows.length;
    found = project ? [...picked].sort((a, b) => a.at - b.at) : shows;
    if (top || project) known = new Set(picked.map(it => it.id));
    G.gNew.classList.toggle('hidden', !waiting);
    if (waiting) G.gNew.textContent = `${waiting} new result${waiting === 1 ? '' : 's'}: show`;

    const page = found.slice(0, shown), keep = new Set(page.map(it => it.id));
    for (const [id, el] of [...tiles]) if (!keep.has(id)) { undraw(el.media); tiles.delete(id); }
    place(G.gGrid, page.map((it) => {
        const el = tiles.get(it.id) || makeTile(it.id);
        tiles.set(it.id, el);
        el.words.setAttribute('aria-label', [KIND_WORD[it.kind], nameOf(it), underOf(it)].filter(Boolean).join(', '));
        setHtml(el.words, wordsHtml(it));
        return el;
    }));
    // After they are on the page: what is drawn looks at whether it is on the screen.
    for (const it of page) draw(tiles.get(it.id).media, peers.get(it.machine), it, true);
    G.gMore.classList.toggle('hidden', found.length <= page.length);

    // ---- in words
    G.gCount.textContent = !found.length ? '' : page.length < found.length
        ? `${page.length} of ${found.length} results shown` : `${found.length} result${found.length === 1 ? '' : 's'}`;
    setHtml(G.gNotes, [...peers.values()].map((p) => {
        const r = results.get(p._key), name = esc(p.name || 'Unknown machine');
        const say = !r ? `reading ${name}…`
            : r.state === 'locked' ? `${name}: password required, its results are not shown here`
            : r.state === 'none' ? `${name} shows no results while a teacher sets it up`
            : r.state !== 'ok' ? `${name} did not answer`
            : !r.whole && filters.whose === 'all' ? `${name}: its newest results only` : '';     // one's own are asked for by name
        return say ? `<span>${say}</span>` : '';
    }).join(''));
    G.gEmpty.classList.toggle('hidden', !!found.length);
    if (!found.length) setHtml(G.gEmpty, emptyHtml(peers.size, all, some));
    if (viewing) view(found.find(it => it.id === viewing.id) || viewing);      // its machine may have gone, or come back
}

function emptyHtml(machines, all, some) {
    const say = (what, hint, ...buttons) => `<p>${what}</p>${hint ? `<p class="hint">${hint}</p>` : ''}${buttons.filter(Boolean).map(([act, name]) => `<button class="btn btn-quiet" data-act="${act}">${name}</button>`).join(' ')}`;
    const clear = ['clear', 'Clear the filters'];
    if (!machines) return say('No ComfyQ machines found yet.', 'Their results appear here as soon as one is found.');
    if (reading.size && !some.length) return say('Reading the results…');
    const filtered = filters.words || filters.kind || filters.machine || filters.card || filters.person;
    if (filters.examples === '!' && filters.field && !filtered) {
        return say(`None of these machines shows ${filters.field === BENCHMARK ? 'a benchmark example' : `an example for ${esc(specialityName(filters.field))}`} right now.`, '', clear);
    }
    const examples = all.filter(it => it.example).length, others = all.length - examples;
    const ways = [others && filters.whose === 'mine' && ['everyone', `Everyone's results (${others})`], examples && !filters.examples && ['examples', `Show the examples (${examples})`]];
    if (filters.whose === 'mine' && !filters.me && filters.examples !== '!') return say('What is your name?', 'With it, what you made on any of these machines appears here.', ['name', 'Type my name'], ...ways);
    if (some.length || filtered) return say('Nothing matches these filters.', '', clear);
    if (filters.whose === 'mine') return say(`Nothing by ${esc(filters.me)} yet.`, 'What you make appears here, whatever the machine.', ...ways);
    return say('Nothing to show yet.', 'What people make on these machines appears here.', ...ways);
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
// Asked for whose work, while only examples are shown: the work comes back.
function showWhose(whose) {
    filterBy({ whose, person: '', ...(filters.examples === '!' ? { examples: '', field: '' } : {}) });
    if (whose === 'mine' && !filters.me) askName();
}
G.gWhose.addEventListener('click', (e) => {
    const b = e.target.closest('[data-whose]');
    if (b) showWhose(b.getAttribute('data-whose'));
});
G.gExamples.addEventListener('click', (e) => {
    const b = e.target.closest('[data-examples]'), examples = b && b.getAttribute('data-examples');
    if (b) filterBy({ examples, field: examples ? filters.field : '', ...(examples === '!' ? { person: '' } : {}) });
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
    const b = e.target.closest('[data-act]'), act = b && b.getAttribute('data-act');
    if (act === 'name') askName();
    else if (act === 'everyone') showWhose('all');
    else if (act === 'examples') filterBy({ examples: '!' });
    else if (act === 'clear') {
        G.gWords.value = '';
        const any = [...results.values()].some(r => r.items.some(it => it.example));
        filterBy({ words: '', kind: '', machine: '', card: '', person: '', examples: any ? filters.examples : '', field: '' });
    }
});
G.gRefresh.addEventListener('click', () => { askAll(true); renderGallery(); });
G.gNew.addEventListener('click', () => { galleryViewEl.scrollTop = 0; renderGallery(); });
G.gMore.addEventListener('click', () => { shown += PAGE; renderGallery(); });
setInterval(() => { if (activeTabKey === GALLERY_KEY && !document.hidden) askAll(false); }, AGAIN_MS);

// A film of a tile plays under the pointer, or with the focus on it (ComfyQ's component does it itself).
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
    G.viewer.showModal();          // before it is drawn: a viewer looks at its own size
    view(it);
});

// What the nth file of a result is called: "drums · FLAC · 1.5 MB" when its card named it, or
// "Layer 2 · PNG · 434 KB". The words that all its named files begin with are the card's, not the
// file's: "ultratex texture 3d model" and "ultratex texture 3d model albedo" are "3D model" and "albedo".
function ownName(it, m) {
    const wordsOf = (o) => calledOf(o).replace(/^\d+[- ]/, '').split(/[_ ]+/);
    const all = (it.outputs || []).filter(o => o.file && !o.temp && /~/.test(o.file)).map(wordsOf), own = wordsOf(m);
    let same = 0;
    while (all.length > 1 && same < own.length && all.every(w => w[same] === own[same])) same++;
    return own.slice(same).join(' ');
}
const fileSaid = (it, m, n) => [(/~/.test(m.file) && ownName(it, m)) || `${it.resultViewer === 'layers' ? 'Layer' : KIND_WORD[m.kind] || 'File'}${n && !/~/.test(m.file) ? ` ${n}` : ''}`,
    m.file.split('.').pop().toUpperCase(), sizeOf(m.size)].filter(Boolean).join(' · ');
function view(it) {
    viewing = it;
    const p = machineOf(it.machine), at = found.findIndex(x => x.id === it.id);
    setHtml(G.vPlace, at < 0 ? '' : `${at + 1} of ${found.length}<span class="for-readers">: ${esc(nameOf(it))}</span>`);
    if (p) draw(G.vMedia, p, it, false);
    const row = (name, value) => (value ? `<dt>${name}</dt><dd>${esc(value)}</dd>` : '');
    const rest = captionParts(it)[1], files = it.outputs.filter(o => o.file && !o.temp), one = files.length === 1;
    // Words the result came with. Those that are the result itself are in the large view already.
    const text = it.outputs.map(o => o.text).filter(Boolean).join('\n\n');
    setHtml(G.vText, `<h2 class="card-title">${esc(nameOf(it))}</h2>
        ${rest ? `<p class="caption">${esc(rest[0].toUpperCase() + rest.slice(1))}</p>` : ''}
        ${files.length > 1 ? `<h3>Files</h3><ul class="v-files">${files.map((m, n) => `<li><span>${esc(fileSaid(it, m, n + 1))}</span><button class="btn btn-quiet" data-act="save-${esc(m.key)}" data-save="${esc(m.key)}" aria-label="${esc(`Download ${fileSaid(it, m, n + 1)}`)}">Download</button></li>`).join('')}</ul>` : ''}
        ${it.prompt ? `<h3>Prompt</h3><p class="long">${esc(it.prompt)}</p>` : ''}
        ${text && it.kind !== 'text' ? `<h3>Words that came with it</h3><p class="long">${esc(text.slice(0, 4000))}${text.length > 4000 ? '…' : ''}</p>` : ''}
        <dl class="machine-facts">${row('Card', it.title)}${row('Model', it.model !== it.title && it.model)}${row('Made by', it.example ? '' : personOf(it))}${row('Made for', it.example && (it.speciality ? specialityName(it.speciality) : 'Benchmark'))}${row('On', p ? p.name || 'Unknown machine' : 'a machine that has left the list')}${row('Date', whenOf(it))}${row('File', one && fileSaid(it, files[0]))}</dl>`);
    // Of an example, what made it: the files and the settings. Of a person's work the Gallery shows the result only.
    const made = it.example && p;
    setHtml(G.vFoot, `${one && p ? `<button class="btn" data-act="save" data-save="${esc(files[0].key)}">Download</button>` : ''}${text ? `<button class="btn${one ? ' btn-quiet' : ''}" data-act="copy">Copy the text</button>` : ''}${made ? `<button class="btn btn-quiet" data-act="ingredients" title="The files that went in, every setting and the seed, in one zip">Download the ingredients</button><span class="foot-note">To make it again on any machine that has this card</span>` : ''}`);
}
function step(by) {
    const at = found.findIndex(x => viewing && x.id === viewing.id);
    const next = found[at < 0 ? 0 : at + by];
    if (next) view(next);
}
G.viewer.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'), it = viewing, p = it && machineOf(it.machine);
    const act = b && b.getAttribute('data-act'), file = b && it && it.outputs.find(o => o.key === b.getAttribute('data-save'));
    if (act === 'prev') step(-1);
    else if (act === 'next') step(1);
    else if (act === 'close') G.viewer.close();
    else if (act === 'copy') copyText(it.outputs.map(o => o.text).filter(Boolean).join('\n\n'), 'Text copied');
    else if (act === 'ingredients' && p) save(`${p._media}/jobs/${encodeURIComponent(it.key)}/ingredients.zip`);
    else if (file && p) save(mediaUrl(p, file));
});
G.viewer.addEventListener('keydown', (e) => {
    const from = (e.composedPath && e.composedPath()[0]) || e.target;      // inside ComfyQ's component too
    if (e.defaultPrevented || from.closest('video, audio, input, textarea, [role="slider"]')) return;     // there, the arrows have a use
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
});
// Closed on another result than it was opened on: the grid goes to that one.
G.viewer.addEventListener('close', () => {
    undraw(G.vMedia);                                         // its film or sound stops
    const at = found.findIndex(x => viewing && x.id === viewing.id);
    const id = viewing && viewing.id;
    viewing = null;
    if (at >= shown) shown = at + 1;
    renderGallery();
    if (tiles.has(id)) { tiles.get(id).words.focus(); tiles.get(id).scrollIntoView({ block: 'nearest' }); }
});
