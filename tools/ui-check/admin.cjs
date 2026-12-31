'use strict';
// The admin panel's checks, in the same browser and on the same server as the student
// page's (check.cjs). Each was a fault someone could meet, found in the review of 2026-12-30.

const fs = require('fs');
const path = require('path');

const T2I = 'image_flux3_klein_t2i', EDIT = 'image_edit_flux3_klein_image_edit', OTHER = 'utility_pid_image_upscale';
const MINUTE = 60e3;

module.exports = ({ check, server: theServer, open, shot, sleep, home }) => {
    const panel = async (mode, tab, opts) => {
        const server = theServer();
        server.set({ mode, active: T2I, password: '', uploadDelay: 0, previewDelay: 0, calibrating: null, failCard: null, task: null, updates: null });
        const p = await open('/admin', opts);
        await p.until("document.querySelector('nav button')");
        await go(p, tab);
        return p;
    };
    const go = async (p, tab) => { await p.click('nav button', tab); await sleep(900); };
    const asked = (p) => p.alerts.at(-1) || '';
    /** Presses, and gives back the question the browser asked, if it did. */
    const press = async (p, selector, text) => { p.alerts.length = 0; await p.click(selector, text); await sleep(600); return asked(p); };
    const write = async (p, selector, text) => { const r = await p.rect(selector); await p.clickAt(r.x, r.y, 3); await p.type(text); await sleep(300); };
    const find = async (p, id) => { await write(p, 'input[placeholder*="earch"]', id); };
    const selected = (p) => p.ev("document.body.innerText.match(/Selected:\\s*(\\S+)/)?.[1] || ''");
    const card = (id) => path.join(home(), 'workflows', id, `${id}.meta.json`);
    /** Marks the field under a label of the open window, and gives its selector. */
    const under = async (p, label) => { await p.ev(`(() => { const l = [...document.querySelectorAll('[role=dialog] label, .fixed label')].find(l => l.textContent.startsWith(${JSON.stringify(label)})); l.parentElement.querySelector('input').setAttribute('data-check', ''); })()`); return '[data-check]'; };
    const edit = async (p, id) => { await find(p, id); await p.click('button[title^="Edit metadata"]'); await sleep(1500); };

    return {
        async adminClosing() {
            const server = theServer();
            const status = (jobs) => jobs.map(j => server.queue.get(j.id).status).join();
            for (const id of [T2I, EDIT]) await server.lanes._open(id, { primary: id === T2I });
            const book = (workflowId, n) => Array.from({ length: n }, (_, i) => server.job({ userId: 'ana', workflowId, scheduledAt: Date.now() + (30 + i) * MINUTE, prompt: 'booked' }));
            const main = book(T2I, 3), side = book(EDIT, 1);
            const p = await panel('student', 'Workflows'); await sleep(600);
            check('Close lane says how many booked jobs it cancels, of that lane only', /3 booked jobs wait/.test(await press(p, 'button', 'Close lane')) && !/1 booked/.test(asked(p)), asked(p));
            await shot(p, 'admin-running');
            await find(p, OTHER); await p.click('h4'); await sleep(700);
            check('a change of card says it too, of the lane it replaces', /3 booked jobs wait/.test(await press(p, 'button', 'Activate & start')) && !/1 booked/.test(asked(p)), asked(p));
            check('and "no" keeps them', status([...main, ...side]) === 'scheduled,scheduled,scheduled,scheduled', status([...main, ...side]));
            await server.lanes.close(T2I);
            await p.until("[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Stop serving')", 20000);
            check('so does Stop serving, on the last lane', /1 booked job waits/.test(await press(p, 'button', 'Stop serving')) && status(side) === 'scheduled', asked(p));
            await p.close();
            await server.lanes.closeAll();
            server.queue.db.prepare('DELETE FROM jobs').run();
        },

        async adminPassword() {
            const server = theServer();
            const p = await panel('admin', 'Batches');
            server.set({ password: 'atelier-2026-b' });
            await p.send('Page.reload'); await sleep(1500);
            check('without the password, the batch list says what it needs', await p.has('password is needed to see the batches'));
            const box = 'input[placeholder="Admin password"]';
            await p.click(box);
            for (const letter of 'atelier-2026-b') { await p.type(letter); await sleep(200); }
            await p.until("document.body.innerText.includes('Admin password verified')", 5000).catch(() => {});
            check('a password typed at a normal speed is taken', await p.has('Admin password verified'), await p.ev("document.querySelector('input[placeholder=\"Admin password\"]').closest('.p-4, .p-6, div').parentElement.innerText.slice(0, 160)"));
            await sleep(700);
            check('and the batch cards open with it', !(await p.has('password is needed')) && !(await p.has('did not load')));
            await go(p, 'Manage server');
            await write(p, 'input[placeholder^="New admin password"]', 'another-one'); await p.click('button', 'Save'); await sleep(1200);
            await press(p, 'button', 'Clean all outputs');
            check('after a change of password the panel uses the new one', await p.ev(`document.querySelector(${JSON.stringify(box)}).value === 'another-one'`) && await p.has('Admin password verified'));
            await p.escape();
            await write(p, box, 'wrong'); await sleep(1200);
            check('a wrong password is said to be wrong', await p.has('This is not the password'));
            await p.close();
            server.set({ password: '' });
        },

        async adminBatch() {
            const server = theServer();
            const p = await panel('admin', 'Batches');
            const row = (id, image = '') => ({ uid: `u${id}`, cells: { id, workflow: image ? EDIT : T2I, prompt: 'a lamp', ...(image ? { image } : {}) } });
            const load = async (rows) => { await p.ev(`localStorage.setItem('comfyq.batchEditor.draft', ${JSON.stringify(JSON.stringify({ name: 'poster', rows, suite: null, comments: ['# made by hand'] }))})`); await p.send('Page.reload'); await sleep(2200); };
            const draft = () => p.ev("JSON.parse(localStorage.getItem('comfyq.batchEditor.draft'))");
            await load([row('look'), row('look1'), row('edit', 'look')]);
            await p.click('span', 'look1'); await sleep(300);
            await p.click('input[aria-label="Id"], [class*="10rem"] input'); await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
            await p.backspace(); await sleep(150); await p.type('2'); await p.tab(); await sleep(300);
            const after = (await draft()).rows.map(r => r.cells);
            check('renaming a row leaves the inputs of the others alone', after[1].id === 'look2' && after[2].image === 'look', after);
            await shot(p, 'admin-batch');
            await p.until("[...document.querySelectorAll('button')].some(b => /^Queue 3 jobs/.test(b.textContent.trim()) && !b.disabled)");
            await press(p, 'button', 'Queue 3 jobs'); await sleep(800);
            const queued = () => server.queue.listRecent(500).filter(j => j.batchId).length;
            check('a batch is queued', queued() === 3, queued());
            await press(p, 'button', 'Queue'); await sleep(500);
            check('a second click asks before it queues it again', /second time/.test(asked(p)) && queued() === 3, `${queued()} jobs, asked "${asked(p)}"`);
            await p.click('button', 'Import .csv'); await sleep(300);
            check('Import asks before it replaces the rows', await p.has('Replace these rows with a file?'));
            check('the comment rows are kept', (await draft()).comments?.[0] === '# made by hand');
            // Two files, the first answer late.
            const csv = (n) => { const f = path.join(home(), `act${n}.csv`); fs.writeFileSync(f, `id,workflow,prompt\nshot${n},${T2I},a lamp\n`); return f; };
            const upload = 'input[type=file][accept*=".md"]';
            server.set({ previewDelay: 1500 });
            await p.files(upload, [csv(1)]);
            server.set({ previewDelay: 0 });
            await p.ev("[...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Remove').pop().click()"); await sleep(200);
            await p.files(upload, [csv(2)]); await sleep(2200);
            const folder = await p.ev("[...document.querySelectorAll('input')].map(i => i.value).filter(v => /^act\\d/.test(v)).join()");
            check('the plan shown is the plan of the file shown', folder === 'act2', folder);
            check('no script error', p.errors.length === 0, p.errors);
            await p.close();
            server.queue.db.prepare('DELETE FROM jobs').run();
        },

        async adminLibrary() {
            const server = theServer();
            const p = await panel('admin', 'Workflows');
            await find(p, OTHER);
            await p.ev("document.querySelector('h4 button')?.focus()"); await p.enter(); await sleep(700);
            check('the keyboard picks a card', await selected(p) === OTHER, await selected(p));
            check('and its buttons show when they are reached', await p.ev("(() => { const b = document.querySelector('button[title^=\"Edit metadata\"]'); b.focus(); return getComputedStyle(b.parentElement).opacity === '1'; })()"));
            await p.click('button', 'Edit metadata'); await sleep(1500);
            await p.click('button', 'Save metadata'); await sleep(1500);
            check('after a save the same card is picked, under the same search', await selected(p) === OTHER && await p.ev(`document.querySelector('input[placeholder*="earch"]').value === ${JSON.stringify(OTHER)}`), await selected(p));
            await go(p, 'Maintenance'); await go(p, 'Workflows');
            check('and after a look at another tab', await selected(p) === OTHER, await selected(p));
            server.state.log.length = 0;
            await p.click('button', 'Activate & start'); await sleep(700);
            check('the button serves the card picked', server.config().workflows.activeWorkflowId === OTHER, server.config().workflows.activeWorkflowId);
            await p.close();
        },

        async adminTicked() {
            const server = theServer();
            await server.lanes._open(T2I, { primary: true });
            const p = await panel('student', 'Workflows'); await sleep(600);
            server.set({ mode: 'student', active: T2I, password: '', fit: true });   // the memory rule is asked, as on a real machine
            await p.click('button', 'Motion graphics'); await sleep(500);
            const light = Number(await p.ev("[...document.querySelectorAll('button')].map(b => b.textContent.match(/^Tick all (\\d+)/)?.[1]).find(Boolean) || 0"));
            await p.click('button', 'Tick all'); await sleep(400);
            // One is not wanted: its box is cleared, and it is left out.
            await p.click('input[aria-label^="Tick to serve"]'); await sleep(400);
            await p.click('button', `Serve the ${light - 1} ticked cards`);
            await p.until("/light cards on one ComfyUI/.test(document.body.innerText)", 20000);
            const lanes = server.lanes.list();
            check('one button serves the ticked cards, and only those', light > 2 && lanes.length === light, `${lanes.length - 1} served of ${light}`);
            check('they share one ComfyUI, beside the card already served', new Set(lanes.map(l => l.port)).size === 2, lanes.map(l => l.port));
            await sleep(400); await shot(p, 'admin-ticked');
            await press(p, 'button', 'Close all');
            check('"Close all" asks first', /Stop serving these/.test(asked(p)) && server.lanes.list().length === light, asked(p));
            await p.close();
            const q = await open('/user', { width: 390, height: 844 }); await q.until("/light cards, one queue/.test(document.body.innerText)");
            check('a student sees them as one queue, and nothing runs past a phone\'s edge', await q.ev("document.documentElement.scrollWidth <= 390"), await q.ev('document.documentElement.scrollWidth'));
            await shot(q, 'student-ticked'); await q.close();
            await server.lanes.closeAll();
            server.set({ mode: 'student', active: T2I, password: '', fit: false });
        },

        async adminUpload() {
            const p = await panel('admin', 'Workflows');
            const graph = path.join(home(), 'my_poster_card.json');
            fs.copyFileSync(path.join(home(), 'workflows', T2I, `${T2I}.api.json`), graph);
            await p.files('input[type=file][accept^=".json"]', [graph]); await sleep(1800);
            await p.escape(); await sleep(500);
            await find(p, 'my_poster_card');
            check('an uploaded card is in the library, its editor closed unsaved', !(await p.has('No workflows match')) && await p.ev("document.querySelectorAll('button[title^=\"Edit metadata\"]').length === 1"));
            await p.close();
            theServer().registry.discover();
        },

        async adminEditor() {
            const server = theServer();
            const p = await panel('admin', 'Workflows');
            const editing = "/Edit workflow/.test(document.body.innerText)";
            await edit(p, OTHER);
            await p.escape(); await sleep(400);
            check('an unchanged card closes without a question', !(await p.ev(editing)) && !p.alerts.length);
            await edit(p, OTHER);
            await write(p, await under(p, 'Author'), 'ten minutes of work');
            check('Escape asks before edits are lost', await (async () => { p.alerts.length = 0; await p.escape(); await sleep(400); return /Close without saving/.test(asked(p)) && await p.ev(editing); })());
            await p.close();
        },

        async adminEditorFail() {
            const server = theServer();
            const p = await panel('admin', 'Workflows');
            // One card is opened and closed; the card after it does not load.
            await edit(p, OTHER); await p.escape(); await sleep(400);
            const before = fs.readFileSync(card(EDIT), 'utf8');
            server.set({ failCard: EDIT });
            await edit(p, EDIT);
            check('a card that does not load shows no other card\'s form', await p.has('the graph could not be read') && !(await p.has('Save metadata')));
            await p.click('button', 'Save metadata').catch(() => {}); await sleep(600);
            check('and nothing is written over it', fs.readFileSync(card(EDIT), 'utf8') === before);
            await p.close(); server.set({ failCard: null });
            fs.writeFileSync(card(EDIT), before); server.registry.discover();
        },

        async adminEditorSave() {
            const server = theServer();
            const p = await panel('admin', 'Workflows');
            // An option more in a menu.
            const menu = server.registry.list().find(e => !e.unavailable && e.effective.exposedParameters.some(q => q.type === 'select' && q.options?.length > 2)).id;
            await edit(p, menu);
            const at = await under(p, 'Options');
            const value = `document.querySelector('${at}').value`;
            const options = await p.ev(`(() => { const i = document.querySelector('${at}'); i.scrollIntoView({ block: 'center' }); i.focus(); i.setSelectionRange(i.value.length, i.value.length); return i.value; })()`);
            await p.type(', New one'); await sleep(200);
            check('an option can be added with a comma', await p.ev(value) === `${options}, New one`, await p.ev(value));
            // A save that is refused.
            server.set({ password: 'set-meanwhile' });
            await p.click('button', 'Save metadata'); await sleep(800);
            const said = await p.ev("(() => { const e = [...document.querySelectorAll('.fixed *')].filter(e => /password required/.test(e.textContent)).pop(); if (!e) return 'nothing'; const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e === top || e.contains(top) || top?.contains(e) ? 'in sight' : 'out of sight'; })()");
            check('a refused save is said where the button is', said === 'in sight', said);
            await shot(p, 'admin-editor');
            await p.close(); server.set({ password: '' });
        },

        async adminGauge() {
            const server = theServer();
            const { runtimes } = server.registry.get(OTHER);
            for (const r of runtimes) server.registry.removeRuntime(OTHER, r.gpu);
            const measured = (gpu, sec, gb, more) => server.registry.writeRuntime(OTHER, { ...runtimes[0], gpu, estimatedDurationSec: sec, vramPeakGb: gb, otherInputs: false, ...more });
            // Two graphics cards, neither this machine's (the rig is an RTX 5090).
            measured('NVIDIA GeForce RTX 4090 : cudaMallocAsync', 93, 21.5, { calibratedAt: '2026-12-02T10:00:00Z', otherInputs: true });
            measured('NVIDIA RTX A6000 : cudaMallocAsync', undefined, 24.5, { calibratedAt: '2026-12-01T10:00:00Z' });
            let p = await panel('admin', 'Workflows', { width: 390, height: 844 });
            const rows = () => p.ev("[...document.querySelectorAll('[aria-label=\"Measured on\"] li')].map(li => li.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')");
            await find(p, OTHER);
            let said = await rows();
            check('a card says what it measured on each graphics card, and on which test files', said === 'RTX 4090 93 s · 21.5 GB on other test files | RTX A6000 24.5 GB · memory only', said);
            check('...and that this machine has no figure of its own', await p.has('~93s (not measured on this machine)'));
            await shot(p, 'admin-measured-on');
            await p.close();
            measured('NVIDIA GeForce RTX 5090 : cudaMallocAsync', 77, 23, { calibratedAt: '2026-11-30T10:00:00Z', pickedInputs: [{ input: 'Picture', file: 'a-picked-file.png' }] });
            p = await panel('admin', 'Workflows', { width: 390, height: 844 });
            await find(p, OTHER);
            said = await rows();
            check('this machine\'s own figure comes first, and is the one its time is', said.startsWith('RTX 5090 (this machine) 77 s · 23 GB | RTX 4090') && await p.has('~77s') && !(await p.has('not measured on this machine')), said);
            check('a card that names no file says which one it was measured on', await p.has('measured on a-picked-file.png'));
            await find(p, T2I);
            check('and one that ComfyQ picked nothing for does not', !(await p.has('measured on')));
            // The gauge refuses with a sentence or three: it left after four seconds.
            server.set({ gaugeSays: `${'This card is measured on a file that is not in the assets folder. '.repeat(4)}THE END` });
            await p.click('button[title^="Calibrate"]'); await sleep(6000);
            const seen = await p.ev("(() => { const e = document.querySelector('[role=alert]'); if (!e) return 'gone'; const r = e.getBoundingClientRect(), under = getComputedStyle(e).backgroundColor; if (/rgba|\\//.test(under)) return `see-through: ${under}`; return e.textContent.includes('THE END') && r.left >= 8 && r.right <= innerWidth && r.bottom <= innerHeight ? 'in sight' : JSON.stringify(r); })()");
            check('a long refusal stays long enough to be read, whole, on a phone too', seen === 'in sight', seen);
            await shot(p, 'admin-gauge');
            await p.close();
            for (const { gpu } of server.registry.get(OTHER).runtimes) server.registry.removeRuntime(OTHER, gpu);
            for (const r of runtimes) server.registry.writeRuntime(OTHER, r);
        },

        async adminComfy() {
            const server = theServer();
            const p = await panel('admin', 'Manage ComfyUI');
            server.set({ calibrating: T2I, log: [] });
            for (const what of ['Restart ComfyUI', 'Stop ComfyUI']) {
                const question = await press(p, 'button', what);
                check(`${what} says what it would cut, and waits for a yes`, /being calibrated/.test(question) && !server.state.log.length, `asked "${question}", did ${server.state.log}`);
            }
            p.accept = true; await press(p, 'button', 'Restart ComfyUI');
            check('with a yes it restarts', server.state.log.join() === 'restarted', server.state.log);
            server.set({ calibrating: null, log: [] }); p.accept = false;
            check('with nothing running it asks nothing', !(await press(p, 'button', 'Restart ComfyUI')) && server.state.log.join() === 'restarted');
            await p.close();
        },

        async adminPacks() {
            const p = await panel('admin', 'Manage ComfyUI');
            const named = await p.ev("[...document.querySelectorAll('input:not([type=file]):not([type=hidden]), select, textarea')].filter(e => e.getClientRects().length && !e.labels?.length && !e.getAttribute('aria-label') && !e.title).map(e => e.placeholder || e.type)");
            check('every field of the tab has a name', named.length === 0, named);
            // A requirement that would replace torch.
            await p.click('button', 'installed ·'); await sleep(300);
            await p.click('button', 'pip'); await sleep(900);
            check('a risky requirement shows the box that accepts it', await p.has('I accept that this replaces'));
            await p.close();
            // While a class is served, pip would change the Python it runs on.
            const q = await panel('student', 'Manage ComfyUI');
            await q.click('button', 'installed ·'); await sleep(300);
            const pips = await q.ev("[...document.querySelectorAll('button')].filter(b => /^(Run )?pip$/.test(b.innerText.trim())).map(b => [b.innerText.trim(), b.disabled && /Stop serving first/.test(b.title)])");
            check('while students are served, both pip buttons are off and say why', pips.length > 1 && pips.some(x => x[0] === 'Run pip') && pips.every(x => x[1]), JSON.stringify(pips));
            await q.close();
        },

        async adminTraining() {
            const server = theServer();
            const p = await panel('admin', 'Training');
            const menu = () => p.ev("[...document.querySelectorAll('select')].find(s => /pick…/.test(s.textContent)).textContent");
            await write(p, 'input[placeholder="new dataset name"]', 'teapot'); await p.click('button', 'Create'); await sleep(900);
            check('a dataset just made can be trained on', /teapot/.test(await menu()), await menu());
            const dir = path.join(server.training.paths().datasetsDir, 'teapot');
            const add = (name) => { fs.copyFileSync(path.join(home(), 'red.png'), path.join(dir, `${name}.png`)); fs.writeFileSync(path.join(dir, `${name}.txt`), 'a teapot'); };
            add('one');
            // The task the server ran for it ends.
            server.set({ task: { kind: 'regularisation', label: 'pictures', done: 0, total: 1 } }); await p.until("/Busy: pictures/.test(document.body.innerText)", 20000);
            add('reg_one'); server.set({ task: null }); await p.until("!/Busy: pictures/.test(document.body.innerText)", 8000); await sleep(600);
            check('the pictures a task made appear when it ends', await p.has('Regularisation pictures (1)'));
            check('and the menu counts them', /1 \+ 1/.test(await menu()), await menu());
            await p.close();
        },

        async adminTrainingBin() {
            const p = await panel('admin', 'Training');
            const dir = path.join(theServer().training.paths().datasetsDir, 'kettle');
            fs.mkdirSync(dir, { recursive: true });
            for (const n of ['one', 'two']) { fs.copyFileSync(path.join(home(), 'red.png'), path.join(dir, `${n}.png`)); fs.writeFileSync(path.join(dir, `${n}.txt`), 'a kettle'); }
            await p.send('Page.reload'); await sleep(1500); await go(p, 'Training');
            await p.click('button', 'kettle'); await sleep(900);
            const question = await press(p, 'button[title="Remove from the dataset"]');
            check('the bin asks before it deletes a picture and its caption', /Delete this picture/.test(question) && fs.readdirSync(dir).filter(f => /\.png$/.test(f)).length === 2, question);
            await p.close();
        },

        async adminUpdates() {
            const pack = (folder) => ({ folder, isGit: true, behind: 0, dirty: 0 });
            const packs = [pack('PackA'), pack('PackB'), { ...pack('PackC'), behind: null, error: 'no answer' }];
            const p = await panel('admin', 'Workflows');
            theServer().set({ updates: { available: true, comfy: { version: '0.49.3', branch: 'master' }, packs, scan: { status: 'done', done: 3, total: 3, packs, comfy: null, unreachable: 1, refused: 0 } } });
            await go(p, 'Maintenance');
            check('a pack whose server did not answer is not called up to date', await p.has('2 clones level') && await p.has('1 pack could not be reached'), await p.ev("document.body.innerText.match(/\\d+ clones? level[^\\n]*/)?.[0] || 'no such line'"));
            await p.close(); theServer().set({ updates: null });
        },

        async adminNarrow() {
            const p = await panel('admin', 'Workflows', { width: 390, height: 844 });
            const wide = [];
            for (const tab of ['Workflows', 'Batches', 'Training', 'Manage server', 'Manage ComfyUI', 'Maintenance']) {
                await go(p, tab);
                // A control past the edge of a card that hides what overflows makes no page wider.
                wide.push(...await p.ev(`(() => { const out = [...document.querySelectorAll('button, select, input, textarea, a')].filter(e => {
                    const r = e.getBoundingClientRect();
                    if (!r.width || r.right <= 391) return false;
                    for (let b = e.parentElement; b; b = b.parentElement) if (/auto|scroll/.test(getComputedStyle(b).overflowX) && b.scrollWidth > b.clientWidth && b !== document.documentElement && b !== document.body) return false;
                    return true;
                }).map(e => (e.textContent || e.placeholder || e.type).trim().slice(0, 30));
                return [...out, ...(document.documentElement.scrollWidth > 390 ? ['the page'] : [])].map(t => '${tab}: ' + t); })()`));
            }
            check('on a phone, nothing to press is past the edge of the screen', !wide.length, wide);
            await p.close();
            const server = theServer();
            await server.lanes._open(T2I, { primary: true });
            const q = await panel('student', 'Workflows', { width: 390, height: 844 });
            // Read in place: `rect` scrolls sideways to what it looks for.
            const right = await q.ev("[...document.querySelectorAll('header button')].find(b => /kill all/.test(b.textContent)).getBoundingClientRect().right");
            check('and the emergency stop is on it, with no sideways scroll', right > 0 && right <= 390, right);
            await shot(q, 'admin-phone'); await q.close();
            await server.lanes.closeAll();
            server.set({ mode: 'student' });
        },
    };
};
