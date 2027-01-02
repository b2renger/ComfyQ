#!/usr/bin/env node
'use strict';
// The student page, its booking form and the admin panel (admin.cjs), checked in a real
// browser (`npm run test:ui`). Builds the client, serves it with this checkout's own
// server parts (rig.cjs), and clicks and types as a person would. No ComfyUI, no GPU,
// nothing booked anywhere.
//
//   node tools/ui-check/check.cjs [--only cancel,mask] [--shots <folder>]
//
// Not part of `npm run test:storyboard`: it needs a browser and takes under four minutes.
// Each group stands on its own; a new one is a function in GROUPS, or in admin.cjs.

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const rig = require('./rig.cjs');
const { sleep } = rig;
const { encode, decodeRgba, RGBA } = rig.need('./media/maskPng');

const T2I = 'image_flux3_klein_t2i', EDIT = 'image_edit_flux3_klein_image_edit';
const FACE = 'video_ltx2_5_systms_face_keyframes', LAYERS = 'image_edit_ming_image_0_2_design_layer', STEMS = 'audio_stem_fission_split_song', COMPOSER = 'image_ideogram4_t2i', SCREENS = 'video_code2video_screens_in_device', CHART = 'video_code2video_chart_from_table', WORDS = 'video_code2video_words_in_motion', IN_PICTURE = 'video_code2video_words_in_picture';
const FILE = 'form input[type=file]', FORM = "!!document.querySelector('form textarea')";
const MINUTE = 60e3;

let ok = 0, failed = 0, server, browser, home, shots = null;
function check(name, pass, seen = '') {
    if (pass) ok++; else failed++;
    console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${name}${pass || seen === '' ? '' : `\n         seen: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`}`);
}
const open = (route = '/user', opts) => rig.openPage(browser, server, route, opts);
const picture = (n) => path.join(home, `${n}.png`);
const jobs = () => server.queue.listRecent(500);
const shot = (p, name) => shots && p.shot(path.join(shots, `${name}.png`));
/** The first card, by name, whose settings satisfy `test`. */
const cardWith = (test) => server.registry.list().filter(e => !e.unavailable && !e.id.startsWith('_') && e.effective.exposedParameters.some(test)).map(e => e.id).sort()[0];

async function form(p) {
    await p.click('button', 'Schedule a job');
    await p.until("document.querySelector('form button[type=submit]')");
    await sleep(300);
}
async function schedule(p) {
    if (await p.ev("[...document.querySelectorAll('button')].find(b => /Live Schedule/i.test(b.textContent)).getAttribute('aria-expanded') !== 'true'")) await p.click('button', 'Live Schedule');
    await sleep(900);
}
/** Presses a button that asks "are you sure", where there is one: a page that asks nothing goes on to the check. */
const sure = async (p, text) => { await p.click('button', text).catch(() => {}); await sleep(300); };
/** Clicks the button that holds some words, or the words themselves. */
const words = async (p, text) => { const r = await p.ev(`(() => { const has = e => e.textContent.includes(${JSON.stringify(text)}); const e = [...document.querySelectorAll('button')].find(has) || [...document.querySelectorAll('body *')].find(e => has(e) && ![...e.children].some(has) && e.getClientRects().length); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await p.clickAt(r.x, r.y); };
const fillText = (p) => p.ev("[...document.querySelectorAll('form textarea')].filter(t => !t.value.trim()).forEach(t => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'x'); t.dispatchEvent(new Event('input', { bubbles: true })); })");
/** Types over the number in the nth box, and leaves it. */
async function typeNumber(p, selector, nth, text) {
    const r = await p.rect(selector, '', nth);
    await p.clickAt(r.left + 15, r.y, 3);
    await p.type(text);
    await p.tab();
    return p.ev(`document.querySelectorAll(${JSON.stringify(selector)})[${nth}].value`);
}
const past = (minutes) => Date.now() - minutes * MINUTE;
const done = (seconds, pictures = 1) => ({ status: 'completed', started_at: past(10), finished_at: past(10) + seconds * 1000, outputs: JSON.stringify(Array.from({ length: pictures }, (_, i) => ({ filename: `out_${i + 1}.png`, kind: 'image' }))) });

const GROUPS = {
    async cancel() {
        server.set({ active: EDIT, uploadDelay: 2500 });
        const p = await open(); await form(p);
        await p.files(FILE, [picture('red')]);
        await p.click('form textarea'); await p.type('CANCELLED');
        const before = jobs().length;
        await p.click('form button[type=submit]'); await sleep(600);
        await p.click('form button', 'Cancel'); await sleep(300);
        await sure(p, 'Stop and close');
        check('Cancel closes the form while its picture uploads', !(await p.ev(FORM)));
        await form(p); await p.click('form textarea'); await p.type('SECOND'); await sleep(4000);
        check('a cancelled booking is not booked', jobs().length === before);
        check('the next form is not closed by the first one', /SECOND/.test(await p.ev("document.querySelector('form textarea')?.value || ''")));
        check('and it can be sent', await p.ev("document.querySelector('form button[type=submit]')?.disabled === false"));
        await p.close();
    },

    // The examples have a tab of their own: a field's alone, in the order of its project.
    async examples() {
        server.set({ active: T2I });
        const at = Date.now() - 60 * MINUTE;
        for (const [n, prompt, createdBy, userId = 'examples'] of [[1, 'SHOWCASE', 'library-sweep'], [2, 'ROOM ONE', 'speciality:interior'], [3, 'ROOM TWO', 'speciality:interior'], [4, 'LAMP', 'speciality:industrial'], [5, 'OF BEA', null, 'bea']])
            server.job({ userId, workflowId: T2I, prompt, createdBy, scheduledAt: at + n * 1000 }, { status: 'completed' });
        const p = await open();
        // In the grid alone: the card being served shows its example above it.
        const seen = () => p.ev("['SHOWCASE', 'ROOM ONE', 'ROOM TWO', 'LAMP', 'OF BEA'].map(w => [[...document.querySelectorAll('.group.cursor-pointer')].map(c => c.innerText).join(' ').indexOf(w), w]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]).map(([, w]) => w).join(', ')");
        const press = async (text) => { await p.ev(`[...document.querySelectorAll('button[aria-pressed]')].find(b => b.textContent.startsWith(${JSON.stringify(text)})).click()`); await sleep(400); };
        await p.until("[...document.querySelectorAll('button')].some(b => b.textContent === 'Examples')");
        await press('Examples');
        check('the Examples tab holds the examples alone, the newest first', await seen() === 'LAMP, ROOM TWO, ROOM ONE, SHOWCASE', await seen());
        await press('Interior architecture');
        check("a field's examples stand alone, in the order they were made", await seen() === 'ROOM ONE, ROOM TWO', await seen());
        check('each field says how many it has, and one without examples is not offered', await p.ev("[...document.querySelectorAll('[aria-label=\"Examples by speciality\"] button')].map(b => b.innerText.trim()).join(' | ')") === 'Every example 4 | Interior architecture 2 | Industrial design 1 | Benchmark 1');
        await press('Benchmark');
        check('Benchmark holds those of no field', await seen() === 'SHOWCASE', await seen());
        await shot(p, 'examples');
        await press('All Jobs');
        check('the field does not hide anything in All Jobs', await seen() === 'OF BEA, LAMP, ROOM TWO, ROOM ONE, SHOWCASE', await seen());
        check('no script error', p.errors.length === 0, p.errors);
        await p.close();
    },

    // What a card needs, at the top of its form: ticked as it is filled, and the button says what is left.
    async ingredients() {
        server.set({ active: IN_PICTURE, uploadDelay: 0 });
        let p = await open();
        check('the page says what the card needs and gives, before the form', await p.ev("/You give: a picture with one clear subject, .* You get: a short film/.test(document.body.innerText)"));
        await form(p);
        const states = () => p.ev("[...document.querySelectorAll('form [data-need]')].map(b => `${b.dataset.need} ${b.dataset.state}`).join()");
        const button = () => p.ev("document.querySelector('form button[type=submit]').innerText.trim()");
        const inField = (key) => p.ev(`!!document.activeElement.closest('[data-param="${key}"]')`);
        check('the form lists them, with what is needed in words', await states() === 'source_image missing,prompt example,subject example,front optional' && await p.ev("/needed/.test(document.querySelector('[data-need=source_image]').innerText)"), await states());
        check('once, and with what comes out', await p.ev("(() => { const t = document.querySelector('form').innerText; return !/You give:/.test(t) && /you get/i.test(t) && /The finished picture/.test(t); })()"));
        check('the button names what is missing', await button() === 'Still needed: a picture with one clear subject', await button());
        await p.click('form [data-need=source_image]'); await sleep(500);
        check('a click on a line goes to its field', await inField('source_image'));
        await p.files(FILE, [picture('red')]); await sleep(600);
        await p.click('form [data-need=source_image]'); await sleep(500); await p.enter(); await sleep(300);
        check('a click on it then goes to the field, not to the button that takes the file away', /source_image given/.test(await states()), await states());
        check('the line ticks when its file is there', /source_image given/.test(await states()) && await button() === 'Start ASAP', `${await states()} | ${await button()}`);
        const type = (key, v) => p.ev(`(() => { const t = document.querySelector('[data-param="${key}"] textarea, [data-param="${key}"] input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, ${JSON.stringify(v)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await type('prompt', ''); await sleep(200);
        check('an emptied text is named too', await button() === 'Still needed: the words that stand behind', await button());
        const before = jobs().length;
        await p.click('form button[type=submit]'); await sleep(700);
        check('pressing it then books nothing and goes to that field', jobs().length === before && await inField('prompt'));
        await type('prompt', 'ENTRANCE'); await sleep(200);
        check('a person\'s own words tick the line', /prompt given/.test(await states()), await states());
        await shot(p, 'ingredients');
        check('no script error', p.errors.length === 0, p.errors);
        await p.close();

        // On a phone, on a card served in a lane, and folded to a line on the other cards.
        for (const [card, want] of [[CHART, /You give\s+A table of names and numbers/i], [T2I, /^You give: a prompt\. You get: a picture\.$/]]) {
            await server.lanes._open(card, { primary: true });
            p = await open(`/user?workflow=${card}`, { width: 390, height: 844 }); await form(p);
            const [text, wide] = await p.ev("(() => { const e = document.querySelector('[data-ingredients]'), w = document.querySelector('form').parentElement; return [(e?.querySelector('summary') || e)?.innerText.trim() || '', w.scrollWidth - w.clientWidth]; })()");
            check(`${card}: its ingredients on a phone`, want.test(text), text.slice(0, 200));
            check('nothing is wider than the screen', wide <= 0, `${wide} px`);
            await p.close(); await server.lanes.closeAll();
        }
    },

    async guide() {
        server.set({ active: FACE, uploadDelay: 1500 });
        const p = await open(); await form(p);
        await p.files(FILE, [picture('red')]);
        await p.click('form button', 'Preview the face guide'); await sleep(400);
        // Replaced while the guide of the first picture is still being made.
        await p.ev("(() => { let e = [...document.querySelectorAll('form img')].find(i => i.naturalWidth === 300); while (!e.querySelector('button')) e = e.parentElement; e.querySelector('button').click(); })()"); await sleep(200);
        await p.files(FILE, [picture('blue')]); await sleep(3000);
        check('a guide made from the replaced picture is not shown', !(await p.ev("!!document.querySelector('form video')")));
        await fillText(p); await p.click('form button[type=submit]'); await sleep(2500);
        const booked = Object.values(jobs().find(j => j.workflowId === FACE)?.paramValues || {}).filter(v => /^comfyq_/.test(String(v)));
        check('the replacement is the picture booked', booked.length === 1 && fs.readFileSync(path.join(server.comfy.input_dir, booked[0])).equals(fs.readFileSync(picture('blue'))), booked);
        await p.close();
    },

    async nextGuide() {
        server.set({ active: FACE, uploadDelay: 0 });
        const p = await open(); await form(p); await p.files(FILE, [picture('red')]);
        await p.click('form button', 'Preview the face guide'); await p.until("document.querySelector('form video')");
        await p.click('form button', 'Cancel'); await sleep(200); await sure(p, 'Drop them');
        await form(p);
        check('a new form does not show the last guide', !(await p.ev("!!document.querySelector('form video')")));
        await p.close();
    },

    async closing() {
        server.set({ active: T2I, uploadDelay: 0 });
        const p = await open(); await form(p);
        check('the window is a dialog with a name', await p.ev("(() => { const d = document.querySelector('[role=dialog][aria-modal=true]'); return !!document.getElementById(d?.getAttribute('aria-labelledby'))?.textContent; })()"));
        check('focus moves into it', await p.ev("!!document.activeElement.closest('[role=dialog]')"));
        await p.clickAt(8, 400); await sleep(300);
        check('an untouched form closes on a click beside it', !(await p.ev(FORM)));
        check('and focus goes back to its button', await p.ev("document.activeElement.tagName === 'BUTTON' && /Schedule a job/.test(document.activeElement.textContent)"));
        await form(p); await p.click('form textarea'); await p.type('ten minutes of work');
        await p.clickAt(8, 400); await sleep(300);
        check('a filled form asks first', await p.ev(FORM) && await p.has('Drop what you entered'));
        await p.escape(); await sleep(200);
        check('Escape answers the question only', await p.ev(FORM) && !(await p.has('Drop what you entered')));
        await p.escape(); await sleep(200);
        check('Escape on the form asks again', await p.has('Drop what you entered'));
        await shot(p, 'ask');
        await sure(p, 'Keep the form');
        check('what was typed is still there', /ten minutes/.test(await p.ev("document.querySelector('form textarea')?.value || ''")));
        await p.close();
    },

    async tab() {
        server.set({ active: T2I, uploadDelay: 0 });
        const p = await open(); await form(p); await p.click('form textarea'); await p.type('a few words');
        await p.ev("document.querySelector('form button[type=submit]').focus()");
        let outside = 0;
        for (let i = 0; i < 30; i++) { await p.tab(); if (!(await p.ev("!!document.activeElement.closest('.fixed')"))) outside++; }
        check('Tab stays in the window', outside === 0, `${outside} of 30 steps outside`);
        await p.click('form button', 'Cancel'); await sleep(200); await sure(p, 'Drop them');
        check('and the form can be dropped', !(await p.ev(FORM)));
        check('no script error', p.errors.length === 0, p.errors);
        await p.close();
    },

    async time() {
        server.set({ active: T2I, uploadDelay: 0 });
        const p = await open(); await form(p);
        await p.click('form button', 'Pick a time');
        await p.ev("document.querySelector('input[type=time]').focus()"); await p.backspace(); await sleep(200);
        check('Backspace in the time does not go back to "as soon as possible"', await p.ev("!!document.querySelector('input[type=time]')"));
        if (!(await p.ev("!!document.querySelector('input[type=time]')"))) await p.click('form button', 'Pick a time');
        const t = new Date(past(5));
        // Just after midnight, five minutes ago is late today: not a past time.
        if (t.getDate() === new Date().getDate()) {
            await p.set('input[type=time]', t.toTimeString().slice(0, 5)); await sleep(200);
            check('a time already past is said to be past', await p.has('already past') && !(await p.ev("/Slot is available/i.test(document.querySelector('form').innerText)")));
        }
        await p.close();
    },

    // Two light cards wait in one line: a time taken by the one is taken for the other.
    async sharedLine() {
        const at = new Date(Date.now() + 20 * MINUTE); at.setSeconds(0, 0);
        if (at.getDate() !== new Date().getDate()) return;   // the field holds a time of today
        server.set({ active: CHART });
        await server.lanes._open(CHART, { primary: true }); await server.lanes._open(WORDS);
        server.job({ userId: 'lea', workflowId: WORDS, scheduledAt: at.getTime() });
        const p = await open(`/user?workflow=${CHART}`); await form(p);
        await p.click('form button', 'Pick a time');
        const says = async (t) => { await p.set('input[type=time]', new Date(t).toTimeString().slice(0, 5)); await sleep(300); return p.ev("/Slot is available/i.test(document.querySelector('form').innerText)"); };
        check('a time taken by another card of the same ComfyUI is not called free', !(await says(at.getTime())));
        check('the time before it is', await says(at.getTime() - 5 * MINUTE));
        await p.close(); await server.lanes.closeAll();
        server.queue.db.prepare('DELETE FROM jobs').run();
    },

    async numbers() {
        server.set({ active: LAYERS, uploadDelay: 0 });
        server.job({ userId: 'ana', workflowId: LAYERS, scheduledAt: past(10), prompt: 'three layers please' }, done(20, 3));
        const p = await open(); await words(p, 'three layers'); await sleep(600);
        const saves = () => p.ev("!!document.querySelector('.fixed button[title=\"Download this view\"]')");
        check('layers open put back together, which is no file to download', await p.ev("[...document.querySelectorAll('.fixed button[title]')].map(b => b.title).filter(t => /layers?( |$)/i.test(t)).join(' | ')") === 'All the layers | Layer 1 | Layer 2 | Layer 3 (background) | See every layer in place, and move, scale or rotate each one' && !(await saves()));
        await p.click('button[title="Layer 1"]'); check('and each one is', await saves()); await p.click('button[title="All the layers"]');
        const big = await p.ev("(() => { const r = [...document.querySelectorAll('.fixed img')].filter(i => i.naturalWidth && i.getBoundingClientRect().width > 150).pop().getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
        await p.clickAt(big.x, big.y); await sleep(500);
        const shown = () => p.ev("[...document.querySelector('button[title^=\"Next (right\"]').parentElement.querySelectorAll('img')].map(i => i.src.split('/').pop()).join()");
        const first = await shown(); await p.click('button[title^="Next (right"]'); await sleep(300);
        check('the mouse goes to the next picture in the zoom viewer', await shown() !== first);
        // A layer is in "All the layers" too: a picture React keeps fires no second load.
        const there = () => p.ev("getComputedStyle(document.querySelector('button[title^=\"Next (right\"]').parentElement.querySelector('img')).visibility === 'visible' && !document.body.innerText.includes('loading…')");
        const next = [await there()];
        for (const way of ['Next (right', 'Previous (left', 'Previous (left', 'Previous (left']) { await p.click(`button[title^="${way}"]`); await sleep(300); next.push(await there()); }
        check('and every one of them shows, back and forth', next.every(Boolean), next);
        await p.escape(); await sleep(300);
        check('Escape closes the viewer, not the result', !(await p.ev("!!document.querySelector('button[title^=\"Zoom in\"]')")) && await p.ev("/generation details/i.test(document.body.innerText)"));
        await p.click('button', 'Arrange'); await sleep(900); await p.clickAt(1100, 85); await sleep(300);
        const box = [];
        for (const [i, v] of ['-30', '-30', '120', '-15'].entries()) box.push(await typeNumber(p, 'input[type=number]', i, v));
        check('the boxes of a layer take what is typed', box.join() === '-30,-30,120,-15', box);
        await p.ev('document.activeElement.blur()'); await p.escape(); await sleep(300);
        check('closing an unsaved arrangement asks', await p.has('Close without saving'));
        await shot(p, 'layers');
        check('no script error', p.errors.length === 0, p.errors);
        await p.close();
    },

    // A song split into its parts: ComfyUI hands the files over in any order, named as
    // the server names them (server/workers/saveNames.test.js).
    async sounds() {
        server.set({ active: STEMS, uploadDelay: 0 });
        const JOB = 'ana_20261230_224500_0a1b2c3d~', files = ['3-bass', '1-vocals', '4-other', '2-drums'].map(n => `${JOB}${n}_00001.mp3`), dir = path.join(home, 'comfy', 'output');
        fs.mkdirSync(dir, { recursive: true });
        for (const f of files) fs.copyFileSync(path.join(rig.REPO, 'tools/test-suite/standard/voice.mp3'), path.join(dir, f));
        server.job({ userId: 'ana', workflowId: STEMS, scheduledAt: past(10), prompt: 'four sounds' }, { ...done(20), outputs: JSON.stringify(files.map(filename => ({ filename, kind: 'audio', type: 'output' }))) });
        const p = await open(); await sleep(400);
        check('a job with several sounds has them all in its card', await p.ev("[...document.querySelectorAll('.group.cursor-pointer input[type=range]')].map(i => i.getAttribute('aria-label')).join()") === 'Place in vocals,Place in drums,Place in bass,Place in other');
        await words(p, 'four sounds'); await sleep(900);
        const players = "[...document.querySelectorAll('.fixed audio')]";
        check('each sound has its player, its name and its place', (await p.ev(`${players}.map(a => a.getAttribute('aria-label')).join()`)) === 'vocals,drums,bass,other', await p.ev("document.querySelector('.fixed')?.innerText"));
        check('and its file', await p.ev(`${players}.every(a => a.duration > 1) && [...document.querySelectorAll('.fixed a[download]')].map(a => a.download).join() === '${['1-vocals', '2-drums', '3-bass', '4-other'].map(n => `${JOB}${n}_00001.mp3`)}'`));
        await p.ev(`(async () => { const [a, b] = ${players}; a.muted = b.muted = true; await a.play(); await b.play(); })()`); await sleep(200);
        check('starting a sound pauses the one that plays', (await p.ev(`${players}.map(a => a.paused).join()`)) === 'true,false,true,true');
        check('all of them can be downloaded at once', await p.has('Download all (4)'));
        await shot(p, 'sounds');
        check('no script error', p.errors.length === 0, p.errors);
        await p.close();
    },

    async keys() {
        server.set({ active: FACE, uploadDelay: 0 });
        const p = await open(); await form(p);
        await p.click('form button[title="Add a key at the playhead"]'); await sleep(300);
        const value = await p.ev("[...document.querySelectorAll('form input[type=number]')].findIndex(i => /value \\(/.test((i.closest('label') || i.parentElement).innerText))");
        const key = [await typeNumber(p, 'form input[type=number]', value, '0.5'), await typeNumber(p, 'form input[type=number]', value, '-0.4')];
        check('the value of a key takes what is typed', key.join() === '0.5,-0.4', key);
        const at = [await typeNumber(p, 'form input[type=number]', value - 1, '1.25'), await typeNumber(p, 'form input[type=number]', value - 1, '25')];
        check('a key cannot sit past the end of the clip', at[0] === '1.25' && Number(at[1]) < 25, at);
        await p.close();
    },

    async composer() {
        server.set({ active: COMPOSER, uploadDelay: 0 });
        const p = await open(); await form(p); await p.click('form button', 'ompose'); await sleep(600);
        const colours = () => p.ev("document.querySelectorAll('button[title$=\"click to remove\"]').length");
        await p.set('input[type=color]', '#112233'); await sleep(100); await p.click('input[type=color] + *');
        const n = await colours();
        await p.click('span', 'Color palette'); await p.click('span', 'Dominant colors of the whole');
        check('a click on the name of the palette removes no colour', n > 0 && await colours() === n, `${n}, then ${await colours()}`);
        await p.escape(); await sleep(300);
        check('Escape asks before a changed layout is lost', await p.has('Close without applying'));
        await shot(p, 'composer');
        await sure(p, 'Close without applying');
        check('leaving the composer leaves the form open', !(await p.ev("!!document.querySelector('input[type=color]')")) && await p.ev(FORM));
        await p.close();
    },

    async failed() {
        server.set({ active: T2I, uploadDelay: 0 });
        server.job({ userId: 'ana', workflowId: T2I, scheduledAt: past(5), prompt: 'FAILED one', paramValues: { prompt: 'FAILED one' } }, { status: 'failed', error_reason: 'server-restart', started_at: past(5), finished_at: past(5) + 9000 });
        const p = await open();
        await p.ev("[...document.querySelectorAll('button')].find(b => /FAILED one/.test(b.textContent))?.focus()"); await p.enter(); await sleep(400);
        check('the keyboard opens a job that failed', await p.has('This job failed'));
        check('with its reason, and nothing to download', await p.ev("(() => { const w = [...document.querySelectorAll('.fixed')].map(e => e.innerText).join(); return /ComfyQ restarted while/.test(w) && !/Download Creation/i.test(w); })()"));
        await shot(p, 'failed');
        await sure(p, 'Use these settings'); await sleep(300);
        check('its settings fill the form', /FAILED one/.test(await p.ev("[...document.querySelectorAll('form textarea')].map(t => t.value).join()")));
        await p.close();
    },

    async schedule() {
        server.set({ active: T2I, uploadDelay: 0 });
        const j = server.job({ userId: 'bob', workflowId: T2I, scheduledAt: Date.now() + 7 * MINUTE, prompt: 'a <b>bold</b> cat' });
        const p = await open(); await schedule(p);
        const bar = await p.ev("(() => { const e = [...document.querySelectorAll('.vis-item')].find(e => /BO/i.test(e.textContent)); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(10, r.width / 2), y: r.y + r.height / 2, style: e.querySelector('.vis-item-content span')?.getAttribute('style') || '' }; })()");
        check('a booked job is on the schedule, its initials in their colour', /color/.test(bar?.style), bar);
        check('the hours are written under it', await p.ev("[...document.querySelectorAll('.vis-time-axis .vis-text')].some(e => /\\d/.test(e.textContent) && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 0)"));
        await p.mouse('mouseMoved', bar.x - 30, bar.y - 60); await p.mouse('mouseMoved', bar.x, bar.y); await sleep(900);
        check('its bubble shows the prompt as typed', await p.ev("[...document.querySelectorAll('.vis-tooltip')].some(e => e.textContent.includes('a <b>bold</b> cat'))"));
        await shot(p, 'schedule'); await p.close();
        server.queue.db.prepare('DELETE FROM jobs WHERE id = ?').run(j.id);
    },

    async dashboard() {
        server.queue.db.prepare('DELETE FROM jobs').run();
        for (const s of [10, 20]) server.job({ userId: 'ana', workflowId: T2I, scheduledAt: past(10), prompt: `took ${s}` }, done(s));
        for (let i = 0; i < 25; i++) server.job({ userId: 'Alexandra Longname', workflowId: T2I, scheduledAt: Date.now() + 9e6 + i * MINUTE, prompt: `job ${i}` });
        const other = await open(), p = await open('/user/dashboard', { width: 1366, height: 650 });
        await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1350, y: 620, deltaX: 0, deltaY: 3000 }); await sleep(500);
        const [end, screen] = await p.ev("[Math.round(document.querySelector('table').parentElement.getBoundingClientRect().bottom), innerHeight]");
        check('the dashboard scrolls to the end of its table', end <= screen, `table ends at ${end}, screen at ${screen}`);
        const text = await p.ev('document.body.innerText');
        check('names are whole', text.includes('Alexandra Longname'));
        check('two tabs of one person are one active user', /Active Users\s*1\b/i.test(text), text.match(/Active Users\s*\S+/i)?.[0]);
        check('the average is what the jobs took', /Avg Generation Time\s*15s/i.test(text), text.match(/Avg Generation Time\s*\S+/i)?.[0]);
        await p.ev("[...[...document.querySelectorAll('tbody tr')].find(r => /completed/i.test(r.innerText)).querySelectorAll('button')].pop().click()"); await sleep(400);
        check('deleting a result says that it deletes it', await p.has('Delete this result?') && await p.has('cannot be undone'));
        await shot(p, 'dashboard'); await p.close(); await other.close();
        server.queue.db.prepare('DELETE FROM jobs').run();
    },

    async files() {
        server.set({ active: EDIT, uploadDelay: 0 });
        let p = await open(); await form(p);
        await p.ev("document.querySelector('form textarea').focus()");
        let reached = false;
        for (let i = 0; i < 25 && !reached; i++) { await p.tab(); reached = await p.ev("document.activeElement.type === 'file'"); }
        check('the keyboard reaches the picture field', reached);
        check('every field has its label', await p.ev("[...document.querySelectorAll('form textarea, form select, form input[type=number]')].every(e => e.labels?.length)"));
        await p.files(FILE, [path.join(home, 'draw.svg')]);
        check('an SVG is refused, with what to do', await p.has('Export yours as a PNG'));
        await p.close(); p = await open(); await form(p);
        await p.drop(FILE, 'essay.pdf', 'application/pdf'); await sleep(300);
        check('a PDF dropped on a picture field is refused by name', await p.ev("/essay\\.pdf.*isn’t a picture/.test(document.body.innerText)"));
        await p.close();
        server.set({ active: cardWith(q => q.type === 'video' && q.required !== false) });
        p = await open(); await form(p);
        await p.drop('form input[type=file][accept^=video]', 'film.mp4', 'video/mp4', 151 * 1024 * 1024); await sleep(400);
        check('a film over 150 MB is refused before it is sent', await p.has('151 MB'));
        await p.close();
    },

    // A page of a site, 1440 × 6000, through the form of the card that takes one and of a card that does not.
    async longPage() {
        const file = path.join(home, 'long.png'), sent = (name) => { const b = fs.readFileSync(path.join(server.comfy.input_dir, name)); return `${b.readUInt32BE(16)}×${b.readUInt32BE(20)}`; };
        fs.writeFileSync(file, encode(1440, 6000, RGBA, Buffer.alloc(1440 * 6000 * 4, 200)));
        for (const [active, want] of [[SCREENS, '1440×6000'], [EDIT, '461×1920']]) {
            server.set({ active, uploadDelay: 0 });
            const before = new Set(jobs().map(j => j.id));
            const p = await open(); await form(p);
            await p.files(FILE, [file]); await sleep(900);
            await fillText(p); await p.click('form button[type=submit]'); await sleep(2000);
            const job = jobs().find(j => !before.has(j.id));
            const name = Object.values(job?.paramValues || {}).find(v => /long\.png$/.test(v));
            check(`${active}: a long page is booked at ${want}`, !!name && sent(name) === want, name ? sent(name) : await p.ev("document.querySelector('form')?.innerText.slice(-300) || 'no job, no form'"));
            await p.close();
        }
        server.queue.db.prepare('DELETE FROM jobs').run();
    },

    async mask() {
        server.set({ active: cardWith(q => q.type === 'mask'), uploadDelay: 0 });
        const p = await open(); await form(p);
        const editing = "[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Done')";
        await p.files(FILE, [picture('hole')]); await sleep(900);
        check('choosing a picture opens the mask editor', await p.ev(editing));
        await p.escape(); await sleep(700);
        check('Escape leaves the editor, not the form', await p.ev("!!document.querySelector('form')") && !(await p.ev(editing)));
        await fillText(p); await p.click('form button[type=submit]'); await sleep(1500);
        const sent = fs.readdirSync(server.comfy.input_dir).find(n => /mask-/.test(n));
        const alpha = sent ? decodeRgba(fs.readFileSync(path.join(server.comfy.input_dir, sent))).pixels.filter((v, i) => i % 4 === 3 && v < 255).length : null;
        check('with nothing painted, the hole of a cut-out picture is not a mask', alpha === 0, sent ? `${alpha} pixels to repaint` : 'nothing was sent');
        await p.close();
    },

    async name() {
        server.set({ active: T2I });
        const p = await open(); await p.click('button', 'not you?'); await p.until("document.querySelector('#comfyq-name')");
        await p.type('Lea'); await p.click('form button'); await sleep(400);
        check('a person can change the name', await p.has('Hello, Lea') && await p.ev("localStorage.getItem('comfyq_username') === 'Lea'"));
        await p.ev("localStorage.removeItem('comfyq_username')"); // the other groups are Ana
        await p.close();
    },

    // Its batch closes bookings: last of the student page's.
    async closed() {
        server.set({ active: T2I });
        server.job({ userId: 'ana', workflowId: T2I, scheduledAt: past(10), prompt: 'DONE one' }, done(15));
        const batch = server.job({ userId: 'storyboard', workflowId: T2I, prompt: 'shot 1', batchId: 'b1' });
        const p = await open();
        check('a running batch says when bookings reopen', await p.has('bookings reopen when it ends'));
        await words(p, 'DONE one'); await sleep(500);
        check('"Use these settings" waits for that', await p.ev("[...document.querySelectorAll('button')].find(b => /Use these settings/.test(b.textContent)).disabled"));
        await p.send('Page.reload'); await sleep(1500); await schedule(p);
        const r = await p.rect('.vis-timeline .vis-center');
        await p.clickAt(r.left + r.w * 0.8, r.top + r.h * 0.5, 2); await sleep(500);
        check('a double-click on the schedule says so and opens no form', /reopen/.test(p.alerts.join()) && !(await p.ev(FORM)), p.alerts);
        await p.close();
        server.queue.db.prepare('DELETE FROM jobs WHERE id = ?').run(batch.id);
    },
};
Object.assign(GROUPS, require('./admin.cjs')({ check, server: () => server, open, shot, sleep, home: () => home }));

/** A plain picture; `hole` leaves a transparent square in it, as a cut-out has. */
function makePicture(file, [r, g, b], width = 300, height = 200, hole = false) {
    const px = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const clear = hole && x > 100 && x < 200 && y > 50 && y < 150;
        px.set([r, g, b, clear ? 0 : 255], (y * width + x) * 4);
    }
    fs.writeFileSync(file, encode(width, height, RGBA, px));
}

async function main() {
    const { values } = parseArgs({ options: { only: { type: 'string' }, shots: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
    if (values.help) { console.log(`node tools/ui-check/check.cjs [--only ${Object.keys(GROUPS).join(',')}] [--shots <folder>]`); return; }
    const names = values.only ? values.only.split(',').map(s => s.trim()) : Object.keys(GROUPS);
    const unknown = names.filter(n => !GROUPS[n]);
    if (unknown.length) throw new Error(`No group named ${unknown.join(', ')}. There are: ${Object.keys(GROUPS).join(', ')}.`);
    const exe = rig.findBrowser();
    if (!exe) throw new Error('No Chrome, Edge or Chromium found. Set BROWSER_PATH to the program.');
    if (values.shots) fs.mkdirSync(shots = path.resolve(values.shots), { recursive: true });

    home = rig.tmpHome();
    try {
        console.log('Building the client...');
        rig.buildClient(path.join(home, 'client'));
        for (const [name, colour, w, h, hole] of [['red', [200, 40, 40]], ['blue', [40, 60, 200]], ['hole', [40, 160, 80], 300, 200, true]]) makePicture(picture(name), colour, w, h, hole);
        fs.writeFileSync(path.join(home, 'draw.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
        server = await rig.startServer(home);
        for (const [i, c] of [[200, 40, 40], [40, 60, 200], [220, 180, 40]].entries()) makePicture(path.join(server.comfy.output_dir, `out_${i + 1}.png`), c, 400, 300);
        browser = await rig.startBrowser(exe, home);
        for (const name of names) {
            console.log(name);
            let timer;
            const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('took over a minute')), 60000); });
            try { await Promise.race([GROUPS[name](), late]); }
            catch (e) { check(`${name} ran to its end`, false, e.message); }
            clearTimeout(timer);
        }
    } finally {
        await browser?.close();
        await server?.close();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
    console.log(`\n${ok} ok, ${failed} failed`);
    return failed ? 1 : 0;
}

// The bus keeps a clock of its own: the process is ended, not left to finish.
main().then(code => process.exit(code || 0), e => { console.error(e.message); process.exit(1); });
