// ComfyQ's MCP server (node server/mcp/mcp.test.js).
//
// Two stand-in ComfyQ machines on loopback, each with the real router, tools,
// booking function and job queue (sqlite in a temp folder), a stand-in
// registry and lanes, and a temp ComfyUI folder for inputs and outputs. They
// are driven through the official SDK client, the way Open WebUI drives an MCP
// server. Nothing reaches ComfyUI, the network beyond 127.0.0.1, or server/data.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { JobQueue } = require('../queue/jobQueue');
const sm = require('../queue/jobStateMachine');
const { createLocal } = require('./local');
const { createNetwork } = require('./network');
const { makeMcpRouter, _resetAccessMemory } = require('./router');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 600) : '')); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-mcp-test-'));
// A real 2×2 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

const PARAMS_EDIT = [
    { key: 'image_1', nodeId: '1', field: 'image', type: 'image', label: 'Picture to edit', order: 0, required: true, maxInputEdge: 2048 },
    { key: 'prompt', nodeId: '2', field: 'text', type: 'textarea', label: 'What to change', default: 'a sample prompt', order: 1 },
    { key: 'negative_prompt', nodeId: '3', field: 'text', type: 'textarea', label: 'Avoid', default: 'blurry', order: 2 },
    { key: 'seed_7', nodeId: '7', field: 'seed', type: 'number', label: 'Seed', default: 42, min: 0, max: 1000, order: 3 },
    { key: 'steps', nodeId: '7', field: 'steps', type: 'number', label: 'Steps', default: 20, min: 1, max: 50, step: 1, order: 4 },
    { key: 'size', nodeId: '8', field: 'size', type: 'select', label: 'Size', default: '1024', options: ['768', '1024'], optionLabels: { '768': 'small', '1024': 'large' }, order: 5 },
    { key: 'use_ref', nodeId: '9', field: 'value', type: 'checkbox', label: 'Use a reference', default: false, order: 6 },
    { key: 'ref_image', nodeId: '10', field: 'image', type: 'image', label: 'Reference', required: false, disabledWhen: { param: 'use_ref', equals: false }, order: 7 },
];
const PARAMS_T2I = [
    { key: 'prompt', nodeId: '2', field: 'text', type: 'textarea', label: 'Prompt', default: 'a cat', order: 0 },
    { key: 'seed', nodeId: '3', field: 'seed', type: 'number', label: 'Seed', default: 1, order: 1 },
];
const entry = (id, title, category, params) => ({
    id, unavailable: false,
    meta: { version: 1, estimatedDurationSec: 30 },
    summary: { name: `${title} model`, title, summary: `${title}, in short.`, description: `How ${title} works.`, category, estimatedDurationSec: 30,
        promptGuides: [{ label: 'Guide', url: 'https://example.org/guide', tip: 'medium first' }] },
    effective: { exposedParameters: params },
});

// One stand-in machine. `peers` is set after both exist.
function makeMachine(name, id, cards) {
    const dir = path.join(TMP, name);
    const comfyRoot = path.join(dir, 'comfy');
    fs.mkdirSync(path.join(comfyRoot, 'input'), { recursive: true });
    fs.mkdirSync(path.join(comfyRoot, 'output'), { recursive: true });
    const config = {
        mode: 'student',
        instance: { id, name },
        server: { port: 3000 },
        auth: { adminPasswordHash: '', accessPasswordHash: '' },
        workflows: { activeWorkflowId: cards[0].id },
        comfy_ui: { root_path: comfyRoot, output_dir: path.join(comfyRoot, 'output') },
    };
    const configManager = { load: () => ({ config }) };
    const registry = { get: (wf) => cards.find(c => c.id === wf) || null };
    const queue = new JobQueue(path.join(dir, 'queue.sqlite'));
    const cancelled = [];
    const executor = { cancelJob: async (jobId) => { cancelled.push(jobId); queue.transitionStatus(jobId, sm.STATES.CANCELLED); return true; } };
    const lanes = {
        switching: false,
        list: () => cards.map((c, i) => ({ workflowId: c.id, name: c.summary.name, busy: false, primary: i === 0, port: 8188 + i })),
        servedWorkflowIds: () => cards.map(c => c.id),
        get: () => ({ executor }),
    };
    const runtime = { lanes, queue, executor };
    const local = createLocal({ runtime, registry, configManager });
    const holder = { peers: null };
    const peers = { list: () => holder.peers?.list() || [], get: (s) => holder.peers?.get(s) || null };
    const network = createNetwork({ local, peers });
    const app = express();
    app.use('/mcp', makeMcpRouter({ network, configManager }));
    app.use(express.json());
    const server = http.createServer(app);
    return { name, id, short: id.replace(/-/g, '').slice(0, 8), config, queue, runtime, comfyRoot, cancelled, holder, server, url: null };
}

async function listen(m) {
    await new Promise(r => m.server.listen(0, '127.0.0.1', r));
    m.url = `http://127.0.0.1:${m.server.address().port}`;
}

async function connect(m, headers = {}) {
    const client = new Client({ name: 'test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${m.url}/mcp`), { requestInit: { headers } });
    await client.connect(transport);
    return client;
}
const call = (client, name, args) => client.callTool({ name, arguments: args });
const json = (r) => { try { return JSON.parse(r.content.find(c => c.type === 'text').text); } catch { return null; } };
const text = (r) => r.content.map(c => c.text || '').join('\n');

(async () => {
    const A = makeMachine('Machine A', 'aaaaaaaa-1111-2222-3333-444444444444', [
        entry('image_edit_card', 'Edit a picture', 'image-edit', PARAMS_EDIT),
        entry('t2i_card', 'Make a picture', 't2i', PARAMS_T2I),
    ]);
    const B = makeMachine('Machine B', 'bbbbbbbb-1111-2222-3333-444444444444', [
        entry('sound_card', 'Make a sound', 'audio', [{ key: 'prompt', nodeId: '1', field: 'text', type: 'textarea', label: 'Describe the sound', default: 'rain', order: 0 }]),
    ]);
    await listen(A); await listen(B);
    // A hears B (and B hears A), as the peer list would give them after checking.
    const peerOf = (m, extra = {}) => ({ id: m.id, short: m.short, name: m.name, url: m.url, mode: 'student', locked: false, mcp: true, stale: false, ...extra });
    let bPeer = peerOf(B);
    A.holder.peers = { list: () => [bPeer], get: (s) => (s === B.short ? bPeer : null) };
    B.holder.peers = { list: () => [peerOf(A)], get: (s) => (s === A.short ? peerOf(A) : null) };

    const ca = await connect(A);

    console.log('\nthe server');
    const tools = (await ca.listTools()).tools.map(t => t.name).sort();
    check('six tools, all comfyq_', JSON.stringify(tools) === JSON.stringify(['comfyq_cancel', 'comfyq_card_guide', 'comfyq_generate', 'comfyq_job', 'comfyq_list_cards', 'comfyq_upload']), tools);
    check('no argument is described with a word that some model engines refuse', !JSON.stringify((await ca.listTools()).tools).includes('propertyNames'));
    check('the instructions say the order of the calls', /comfyq_list_cards/.test(ca.getInstructions() || ''));

    // LlmOnLan edits these by exact match: a changed word would ask people for a name again.
    const words = ca.getInstructions() || '';
    const genTool = (await ca.listTools()).tools.find(t => t.name === 'comfyq_generate');
    const g0 = json(await call(ca, 'comfyq_card_guide', { card: `t2i_card@${A.short}` }));
    check('the four phrases LlmOnLan replaces are there, word for word',
        words.includes('ask the person for their name (it is shown on the queue) and for what the guide lists') && /Files the person attaches[^.]*\.\s/.test(words) &&
        genTool.description.includes(', under the person\'s name,') && g0.howToBook.includes('name (the person\'s), '));

    console.log('\nlisting, network-wide');
    let r = await call(ca, 'comfyq_list_cards', {});
    let j = json(r);
    const cardsA = j.cards.map(c => c.card);
    check('A lists its own two cards and B\'s one', cardsA.includes(`image_edit_card@${A.short}`) && cardsA.includes(`t2i_card@${A.short}`) && cardsA.includes(`sound_card@${B.short}`), cardsA);
    check('a card says what to give, in order', j.cards.find(c => c.card.startsWith('image_edit_card')).give === 'a picture (Picture to edit), then a prompt', JSON.stringify(j.cards[0]));
    check('both machines are named, A as here', j.machines.length === 2 && j.machines.find(m => m.here)?.machine === A.short, JSON.stringify(j.machines));
    check('each machine says where it answers, for a direct upload', j.machines.find(m => m.here)?.address === A.url && j.machines.find(m => m.machine === B.short)?.address === B.url, JSON.stringify(j.machines));
    r = await call(ca, 'comfyq_list_cards', { kind: 'sound' });
    check('the kind filter keeps the sound card only', json(r).cards.length === 1 && json(r).cards[0].card === `sound_card@${B.short}`, text(r));

    bPeer = peerOf(B, { locked: true });
    j = json(await call(ca, 'comfyq_list_cards', {}));
    check('a locked peer is named with why, and its cards are not listed', !j.cards.some(c => c.card.endsWith(B.short)) && /locked/.test(j.machines.find(m => m.machine === B.short)?.status || ''), JSON.stringify(j.machines));
    bPeer = peerOf(B, { mcp: false });
    j = json(await call(ca, 'comfyq_list_cards', {}));
    check('an older ComfyQ without MCP is named and never called', /older ComfyQ/.test(j.machines.find(m => m.machine === B.short)?.status || ''));
    bPeer = peerOf(B, { url: 'http://127.0.0.1:9' });
    j = json(await call(ca, 'comfyq_list_cards', {}));
    check('a peer that does not answer is named as such, and the list still comes', /did not answer/.test(j.machines.find(m => m.machine === B.short)?.status || '') && j.cards.length === 2, JSON.stringify(j.machines));
    bPeer = peerOf(B);

    console.log('\nthe guide');
    j = json(await call(ca, 'comfyq_card_guide', { card: `image_edit_card@${A.short}` }));
    check('it asks for the picture first, then the prompt', j.askFor.length === 2 && /^1\. Picture to edit: a picture, fitting inside 2048×2048/.test(j.askFor[0]) && /^2\. What to change/.test(j.askFor[1]), JSON.stringify(j.askFor));
    check('it carries the prompt guide with its tip', j.promptGuides[0].url === 'https://example.org/guide' && j.promptGuides[0].tip === 'medium first');
    const seedIn = j.inputs.find(i => i.key === 'seed_7');
    check('the seed is said to be random per job, with no default shown', /random/.test(seedIn.seed || '') && seedIn.default === undefined, JSON.stringify(seedIn));
    check('a choice shows its words', JSON.stringify(j.inputs.find(i => i.key === 'size').choices) === JSON.stringify(['768 (small)', '1024 (large)']));
    check('the optional reference says when it counts', /use_ref/.test(j.inputs.find(i => i.key === 'ref_image').onlyWhen || ''));
    r = await call(ca, 'comfyq_card_guide', { card: 'image_edit_card' });
    check('a card without its machine is refused with the form it takes', r.isError && /<id>@<machine>/.test(text(r)));
    j = json(await call(ca, 'comfyq_card_guide', { card: `sound_card@${B.short}` }));
    check('a guide for B\'s card comes from B, through A', j?.title === 'Make a sound' && j.askFor[0] === '1. Describe the sound: what to make, in words', JSON.stringify(j));
    r = await call(ca, 'comfyq_card_guide', { card: `image_edit_card@${B.short}` });
    check('a card B does not serve is refused by B', r.isError && /not served/.test(text(r)), text(r));

    console.log('\nbooking: what is refused');
    const editCard = `image_edit_card@${A.short}`;
    r = await call(ca, 'comfyq_generate', { card: editCard, name: '', prompt: 'x', wait_seconds: 0 });
    check('no name: refused, and the model is told to ask for one', r.isError && /ask the person for the name/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Examples', prompt: 'x', wait_seconds: 0 });
    check('a reserved name is refused with the student page\'s words', r.isError && /reserved/.test(text(r)));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', wait_seconds: 0 });
    check('no prompt on a card that has one: refused (never the sample prompt)', r.isError && /needs a prompt/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'make it night', wait_seconds: 0 });
    check('no picture: refused, naming it', r.isError && /Still missing: Picture to edit \(image_1\)/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', settings: { colour: 'red' }, wait_seconds: 0 });
    check('an unknown setting: refused, listing the real ones', r.isError && /Unknown setting\(s\): colour/.test(text(r)) && /steps/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', settings: { size: 'huge' }, wait_seconds: 0 });
    check('a choice that is not one: refused, with the choices', r.isError && /768, 1024/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: '../../secret.png' }, wait_seconds: 0 });
    check('a path as a file: refused', r.isError && /not a file reference/.test(text(r)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: 'upload:comfyq_session__1_2__nope.png' }, wait_seconds: 0 });
    check('an upload that is not there: refused', r.isError && /not on this machine/.test(text(r)), text(r));
    check('nothing was booked by any of these', A.queue.list({}).length === 0);

    console.log('\nuploads');
    r = await call(ca, 'comfyq_upload', { card: editCard, filename: 'photo.png', data_base64: PNG.toString('base64') });
    const up = json(r)?.file;
    check('a picture is taken, with a reference', /^upload:comfyq_session__\d+_\d+__photo\.png$/.test(up || ''), text(r));
    check('...written in the card machine\'s ComfyUI input folder', fs.existsSync(path.join(A.comfyRoot, 'input', up.slice(7))));
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(32)]);
    r = await call(ca, 'comfyq_upload', { card: editCard, filename: 'photo.jpg', data_base64: heic.toString('base64') });
    check('a HEIC is refused with the student page\'s words', r.isError && /HEIC/.test(text(r)));
    r = await call(ca, 'comfyq_upload', { card: editCard, filename: 'notes.txt', data_base64: Buffer.from('hi').toString('base64') });
    check('a file that is not media is refused', r.isError && /not a picture, video, sound or 3D/.test(text(r)));
    const wavUp = json(await call(ca, 'comfyq_upload', { card: editCard, filename: 'clip.wav', data_base64: Buffer.from('RIFF\x24\0\0\0WAVEfmt ').toString('base64') }))?.file;
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: wavUp }, wait_seconds: 0 });
    check('a real sound given for a picture input is refused for its KIND', !!wavUp && r.isError && /needs a picture, and .* is a sound/.test(text(r)), text(r));

    console.log('\nbooking');
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'make it night', files: { image_1: up }, settings: { steps: 33.4, size: 'small', use_ref: 'no' }, wait_seconds: 0 });
    j = json(r);
    check('booked, waiting, nothing ahead', !r.isError && j.status === 'scheduled' && j.ahead === 0, text(r));
    const jobA = A.queue.get(j.job.split('@')[0]);
    const pv = jobA?.paramValues || {};
    check('under the person\'s name, created by the MCP', jobA.userId === 'Ana' && jobA.createdBy === 'mcp');
    check('the prompt went where the form puts it, the negative kept its default', pv.prompt === 'make it night' && pv.negative_prompt === 'blurry' && jobA.prompt === 'make it night', JSON.stringify(pv));
    check('the picture is the uploaded file', pv.image_1 === up.slice(7));
    check('numbers snap to their step, choices accept their words, on/off accepts "no"', pv.steps === 33 && pv.size === '768' && pv.use_ref === false, JSON.stringify(pv));
    check('the seed is drawn fresh (not the default 42) and stays in bounds', Number.isInteger(pv.seed_7) && pv.seed_7 >= 0 && pv.seed_7 <= 1000);
    check('the optional reference, switched off, is not asked for', !('ref_image' in pv));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ben', prompt: 'again', files: { image_1: up }, wait_seconds: 0 });
    const jobB = json(r).job;
    check('a second booking is one behind', json(r).ahead === 1, text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: up }, settings: { use_ref: true }, wait_seconds: 0 });
    check('the optional reference switched on IS asked for', r.isError && /Reference \(ref_image\)/.test(text(r)), text(r));

    console.log('\nresults');
    // The job ran: the executor would have written its picture and outputs.
    fs.writeFileSync(path.join(A.comfyRoot, 'output', 'Ana_out_00001_.png'), PNG);
    for (const s of [sm.STATES.UPLOADING_INPUTS, sm.STATES.SUBMITTED, sm.STATES.EXECUTING, sm.STATES.COLLECTING_OUTPUTS]) A.queue.transitionStatus(jobA.id, s);
    A.queue.setOutputs(jobA.id, [
        { kind: 'image', mime: 'image/png', filename: 'Ana_out_00001_.png', subfolder: '', type: 'output' },
        { kind: 'text', text: 'a caption' },
    ]);
    A.queue.transitionStatus(jobA.id, sm.STATES.COMPLETED);
    r = await call(ca, 'comfyq_job', { job: `${jobA.id}@${A.short}` });
    j = json(r);
    const img = r.content.find(c => c.type === 'image');
    check('done: the picture comes as an image item Open WebUI shows', img && img.mimeType === 'image/png' && Buffer.from(img.data, 'base64').equals(PNG), JSON.stringify(r.content.map(c => c.type)));
    check('...with a link at the address the caller used, and how to reuse it', j.results[0].link === `${A.url}/images/Ana_out_00001_.png` && j.results[0].reuse === `job:${jobA.id}#1`, JSON.stringify(j.results));
    check('a text result comes as text', j.results[1].kind === 'text' && j.results[1].text === 'a caption');
    r = await call(ca, 'comfyq_job', { job: jobB });
    check('the job behind it now has nothing ahead', json(r).ahead === 0, text(r));

    console.log('\nchaining');
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'now snow', files: { image_1: `job:${jobA.id}#1` }, wait_seconds: 0 });
    const chained = A.queue.get(json(r)?.job?.split('@')[0])?.paramValues?.image_1 || '';
    check('a result feeds the next card: copied as an input of its own', /^comfyq_session__\d+_\d+__job_[0-9a-f]{8}_1\.png$/.test(chained) && fs.existsSync(path.join(A.comfyRoot, 'input', chained)), text(r));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: `job:${jobA.id}#2` }, wait_seconds: 0 });
    check('a text result cannot feed a picture input', r.isError && /no #2|is a text|result file/.test(text(r)), text(r));

    console.log('\ncancelling');
    r = await call(ca, 'comfyq_cancel', { job: jobB, name: 'Ana' });
    check('another name cannot cancel it', r.isError && /Only the name/.test(text(r)));
    r = await call(ca, 'comfyq_cancel', { job: jobB, name: 'Ben' });
    check('its own name can', json(r)?.status === 'cancelled', text(r));

    console.log('\nwaiting');
    r = await call(ca, 'comfyq_generate', { card: `t2i_card@${A.short}`, name: 'Ana', prompt: 'a fox', wait_seconds: 3 });
    const waited = json(r);
    check('wait_seconds waits, then answers with where the job is', waited.status === 'scheduled', text(r));
    const t0 = Date.now();
    const fox = waited.job.split('@')[0];
    setTimeout(() => {
        fs.writeFileSync(path.join(A.comfyRoot, 'output', 'fox.png'), PNG);
        for (const s of [sm.STATES.UPLOADING_INPUTS, sm.STATES.SUBMITTED, sm.STATES.EXECUTING, sm.STATES.COLLECTING_OUTPUTS]) A.queue.transitionStatus(fox, s);
        A.queue.setOutputs(fox, [{ kind: 'image', mime: 'image/png', filename: 'fox.png', subfolder: '', type: 'output' }]);
        A.queue.transitionStatus(fox, sm.STATES.COMPLETED);
    }, 1500);
    r = await call(ca, 'comfyq_job', { job: waited.job, wait_seconds: 20 });
    check('comfyq_job returns as soon as the job is done, not at the end of the wait', json(r).status === 'completed' && Date.now() - t0 < 6000 && r.content.some(c => c.type === 'image'), `${Date.now() - t0} ms`);

    let over = null;
    try { over = await call(ca, 'comfyq_job', { job: waited.job, wait_seconds: 120 }); } catch (e) { over = { isError: true, content: [{ type: 'text', text: e.message }] }; }
    check('a wait above 55 s is refused (the SDK clients give up after 60 s)', over.isError === true, text(over));

    console.log('\nforwarding to another machine');
    r = await call(ca, 'comfyq_generate', { card: `sound_card@${B.short}`, name: 'Cleo', prompt: 'heavy rain on a tin roof', wait_seconds: 0 });
    j = json(r);
    check('booked on B through A', !r.isError && j.job.endsWith(`@${B.short}`) && B.queue.list({}).length === 1 && A.queue.list({ userId: 'Cleo' }).length === 0, text(r));
    check('...under the name given', B.queue.list({})[0].userId === 'Cleo');
    r = await call(ca, 'comfyq_job', { job: j.job });
    check('its state comes back from B', json(r)?.status === 'scheduled' && json(r)?.card === `sound_card@${B.short}`, text(r));
    r = await call(ca, 'comfyq_upload', { card: `sound_card@${B.short}`, filename: 'x.png', data_base64: PNG.toString('base64') });
    check('an upload for B\'s card lands on B', /^upload:/.test(json(r)?.file || '') && fs.readdirSync(path.join(B.comfyRoot, 'input')).length === 1 && !fs.readdirSync(path.join(A.comfyRoot, 'input')).some(f => f.includes('__x.png')), text(r));
    r = await call(ca, 'comfyq_job', { job: `${jobA.id}@deadbeef` });
    check('an unknown machine is refused', r.isError && /No ComfyQ machine “deadbeef”/.test(text(r)));
    bPeer = peerOf(B, { locked: true });
    r = await call(ca, 'comfyq_generate', { card: `sound_card@${B.short}`, name: 'Cleo', prompt: 'x', wait_seconds: 0 });
    check('a locked machine is never booked through another one', r.isError && /locked/.test(text(r)) && B.queue.list({}).length === 1, text(r));
    bPeer = peerOf(B);

    console.log('\none hop only');
    const fwd = await connect(A, { 'x-comfyq-forwarded-by': B.id });
    j = json(await call(fwd, 'comfyq_list_cards', {}));
    check('a forwarded list answers for this machine only', j.cards.every(c => c.card.endsWith(`@${A.short}`)) && j.machines.length === 1);
    r = await call(fwd, 'comfyq_card_guide', { card: `sound_card@${B.short}` });
    check('a forwarded call naming another machine is not forwarded again', r.isError && /already forwarded/.test(text(r)));
    await fwd.close();

    console.log('\na plain POST, as a machine forwards it');
    const raw = await fetch(`${A.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'comfyq_list_cards', arguments: {} } }),
    });
    const rawBody = await raw.json().catch(() => null);
    check('a tools/call with no handshake is answered (stateless), in JSON', raw.status === 200 && rawBody?.id === 7 && Array.isArray(JSON.parse(rawBody.result.content[0].text).cards), JSON.stringify(rawBody));
    const get = await fetch(`${A.url}/mcp`);
    check('GET is refused: no stream, no session', get.status === 405);

    console.log('\nthe door');
    A.config.auth.accessPasswordHash = bcrypt.hashSync('sesame', 4);
    let refused = null;
    try { await connect(A); } catch (e) { refused = e; }
    check('a locked machine refuses a connection without its password', !!refused && /401|access password/.test(String(refused.message)), refused?.message);
    const keyed = await connect(A, { authorization: 'Bearer sesame' });
    j = json(await call(keyed, 'comfyq_list_cards', {}));
    check('...and takes one with it, as a bearer key', Array.isArray(j?.cards));
    await keyed.close();
    let wrong = null;
    try { await connect(A, { authorization: 'Bearer nope' }); } catch (e) { wrong = e; }
    check('...but not a wrong one', !!wrong);
    A.config.auth.accessPasswordHash = '';

    console.log('\nthe 2026-12-23 review');
    // A job of a batch belongs to "storyboard": nobody may cancel it by that name.
    const shot = A.queue.insert({ userId: 'storyboard', workflowId: 't2i_card', workflowVersion: 1, scheduledAt: Date.now() + 60_000, prompt: 'shot 1', paramValues: {}, createdBy: 'batch' });
    r = await call(ca, 'comfyq_cancel', { job: `${shot.id}@${A.short}`, name: 'storyboard' });
    check('a batch\'s job cannot be cancelled by giving its reserved name', r.isError && /batch/.test(text(r)) && A.queue.get(shot.id).status === 'scheduled', text(r));
    if (A.queue.get(shot.id).status === 'scheduled') A.queue.transitionStatus(shot.id, sm.STATES.CANCELLED);

    // A third machine, alone, with the cards the review named.
    const pngOf = (w, h) => {        // a PNG header with those dimensions: all the checks read
        const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
        const len = Buffer.alloc(4); len.writeUInt32BE(13);
        return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), len, Buffer.from('IHDR'), ihdr, Buffer.alloc(4), Buffer.from('0000000049454e44ae426082', 'hex')]);
    };
    const C = makeMachine('Machine C', 'cccccccc-1111-2222-3333-444444444444', [
        // RMBG 3.0's shape: an optional prompt with an empty default.
        entry('cutout_card', 'Cut out', 'preprocessor', [
            { key: 'image_1', nodeId: '1', field: 'image', type: 'image', label: 'Picture', order: 0, required: true },
            { key: 'ai_hint', nodeId: '2', field: 'switch', type: 'checkbox', label: 'Let the AI write it', default: true, order: 1 },
            { key: 'hint_text', nodeId: '3', field: 'value', type: 'textarea', label: 'What it is made of (optional)', default: '', format: 'plain-hint', disabledWhen: { param: 'ai_hint', equals: false }, order: 2 },
        ]),
        // LTX 2.3 3DReal's shape: an AI-enhanced prompt and an as-is one behind a toggle.
        entry('real_card', 'Make it real', 'video-edit', [
            { key: 'enhance', nodeId: '1', field: 'value', type: 'checkbox', label: 'Enhance with AI', default: false, order: 0 },
            { key: 'textgen_prompt_9', nodeId: '2', field: 'prompt', type: 'textarea', label: 'Prompt (AI-enhanced)', default: 'sample A', disabledWhen: { param: 'enhance', equals: false }, order: 1 },
            { key: 'switch_on_false_8', nodeId: '3', field: 'on_false', type: 'textarea', label: 'Prompt (as is)', default: 'sample B', disabledWhen: { param: 'enhance', equals: true }, order: 2 },
        ]),
    ]);
    await listen(C);
    const cc = await connect(C);
    r = await call(cc, 'comfyq_generate', { card: `real_card@${C.short}`, name: 'Ana', prompt: 'a ship at dusk', wait_seconds: 0 });
    let pc = C.queue.get(json(r)?.job?.split('@')[0])?.paramValues || {};
    check('the words go to the prompt field that is switched ON (the as-is one, by default)', pc.switch_on_false_8 === 'a ship at dusk' && pc.textgen_prompt_9 === 'sample A', JSON.stringify(pc) + ' ' + text(r));
    r = await call(cc, 'comfyq_generate', { card: `real_card@${C.short}`, name: 'Ana', prompt: 'a ship at dusk', settings: { enhance: true }, wait_seconds: 0 });
    pc = C.queue.get(json(r)?.job?.split('@')[0])?.paramValues || {};
    check('...and to the AI-enhanced one when the booking switches it on', pc.textgen_prompt_9 === 'a ship at dusk' && pc.switch_on_false_8 === 'sample B', JSON.stringify(pc));
    j = json(await call(cc, 'comfyq_card_guide', { card: `cutout_card@${C.short}` }));
    check('an optional prompt is said to be optional, with its format', /optional/.test(j.askFor[1] || '') && j.inputs.find(i => i.key === 'hint_text')?.format === 'plain-hint', JSON.stringify(j.askFor));
    check('a card with no maxInputEdge fits pictures inside 1920×1080, as the form does', /1920×1080/.test(j.askFor[0] || ''), JSON.stringify(j.askFor));
    const big = json(await call(cc, 'comfyq_upload', { card: `cutout_card@${C.short}`, filename: 'big.png', data_base64: pngOf(2000, 1200).toString('base64') }))?.file;
    r = await call(cc, 'comfyq_generate', { card: `cutout_card@${C.short}`, name: 'Ana', files: { image_1: big }, wait_seconds: 0 });
    check('a picture larger than the card\'s box is refused, with the box', r.isError && /2000×1200/.test(text(r)) && /1920×1080/.test(text(r)), text(r));
    const fits = json(await call(cc, 'comfyq_upload', { card: `cutout_card@${C.short}`, filename: 'ok.png', data_base64: pngOf(1000, 1900).toString('base64') }))?.file;
    r = await call(cc, 'comfyq_generate', { card: `cutout_card@${C.short}`, name: 'Ana', files: { image_1: fits }, wait_seconds: 0 });
    check('an optional prompt may be left out (a portrait picture inside the box)', !r.isError && json(r)?.status === 'scheduled', text(r));
    r = await call(cc, 'comfyq_generate', { card: `real_card@${C.short}`, name: 'Ana', prompt: 'x'.repeat(50_001), wait_seconds: 0 });
    check('a prompt longer than 50,000 characters is refused', r.isError && /too long/.test(text(r)), text(r).slice(0, 200));
    await cc.close();

    // The door, before the body: a locked machine answers 401 to a bad body too.
    _resetAccessMemory();   // the wrong-key count is per process: A's door tests above counted too
    C.config.auth.accessPasswordHash = bcrypt.hashSync('sesame', 4);
    const post = (headers, body) => fetch(`${C.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body });
    let res = await post({}, '{ not json');
    check('a locked machine checks the key before it reads the body', res.status === 401, res.status);
    res = await post({ origin: 'http://evil.example' }, '{}');
    check('a web page from another address is refused', res.status === 403, res.status);
    _resetAccessMemory();   // a request with no key counts as a wrong one too
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await post({ authorization: 'Bearer wrong' }, '{}')).status);
    check('after 10 wrong keys from one address, it answers 429 without checking', statuses.slice(0, 10).every(x => x === 401) && statuses[10] === 429, statuses.join(','));
    _resetAccessMemory();
    res = await post({ authorization: 'Bearer sesame', origin: C.url }, JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'comfyq_list_cards', arguments: {} } }));
    check('the right key, from a page on the machine\'s own address, is let in', res.status === 200, res.status);
    C.config.auth.accessPasswordHash = '';
    C.server.close(); C.queue.db?.close?.();

    console.log('\nthe 2026-12-30 review: texts the card would fill in by itself');
    const LYRICS = '[Verse]\nsomebody else\'s words';
    const D = makeMachine('Machine D', 'dddddddd-1111-2222-3333-444444444444', [
        // SAM 3's shape: one short text field, no textarea.
        entry('segment_card', 'Cut out of a video', 'preprocessor', [
            { key: 'segment_text', nodeId: '1', field: 'text', type: 'text', label: 'What to segment', default: 'person', order: 0 },
        ]),
        // The Code2Video cards' shape: the only text field is a colour.
        entry('shot_card', 'Film an object', 'preprocessor', [
            { key: 'ground', nodeId: '1', field: 'ground', type: 'text', label: 'Background colour', default: '#d9dadb', order: 0 },
        ]),
        // ACE's shape: a prompt, and lyrics that open on a sample; its negative is known by its label only.
        entry('song_card', 'Make a song', 'audio', [
            { key: 'style_2', nodeId: '1', field: 'value', type: 'textarea', label: 'Style', default: 'music box', order: 0 },
            { key: 'value_3', nodeId: '2', field: 'value', type: 'textarea', label: 'Lyrics (leave empty for an instrumental)', default: LYRICS, order: 1 },
            { key: 'text_67', nodeId: '3', field: 'text', type: 'textarea', label: 'Negative prompt', default: 'noise', order: 2 },
            { key: 'mood', nodeId: '4', field: 'mood', type: 'select', label: 'Mood', default: 'calm', options: ['calm', 'loud'], optionLabels: { calm: 'Quiet', loud: 'Strong' }, order: 3 },
        ]),
        entry('page_card', 'Present an interface', 'motion-graphics', [
            { key: 'shot', nodeId: '1', field: 'image', type: 'image', label: 'First screen', required: true, maxInputEdge: 2048, maxInputHeight: 8192, order: 0 },
        ]),
        entry('mask_card', 'Repaint a part', 'image-edit', [
            { key: 'image_1', nodeId: '1', field: 'image', type: 'image', label: 'Picture', required: true, maxInputEdge: 64, order: 0 },
            { key: 'mask_1', nodeId: '2', field: 'image', type: 'mask', label: 'Mask', required: true, order: 1 },
            { key: 'prompt', nodeId: '3', field: 'text', type: 'textarea', label: 'Prompt', default: 'a hat', order: 2 },
        ]),
    ]);
    await listen(D);
    const cd = await connect(D);
    const bookedOn = (m, res_) => m.queue.get(json(res_)?.job?.split('@')[0])?.paramValues || {};
    r = await call(cd, 'comfyq_generate', { card: `segment_card@${D.short}`, name: 'Ana', prompt: 'the red car', wait_seconds: 0 });
    check('the words go into a card\'s only text field (it ran its sample, “person”)', bookedOn(D, r).segment_text === 'the red car', text(r));
    r = await call(cd, 'comfyq_generate', { card: `segment_card@${D.short}`, name: 'Ana', wait_seconds: 0 });
    check('...and without words the booking is refused, as for any prompt', r.isError && /needs a prompt/.test(text(r)), text(r));
    r = await call(cd, 'comfyq_generate', { card: `shot_card@${D.short}`, name: 'Ana', prompt: 'the chair turns', wait_seconds: 0 });
    check('a colour is a setting: the words do not go into it', !r.isError && bookedOn(D, r).ground === '#d9dadb', text(r));
    r = await call(cd, 'comfyq_generate', { card: `shot_card@${D.short}`, name: 'Ana', wait_seconds: 0 });
    check('...and a card with nothing but a colour needs no words', !r.isError && !/Background/.test(json(r)?.note || ''), text(r));
    j = json(await call(cd, 'comfyq_card_guide', { card: `song_card@${D.short}` }));
    check('the guide asks for the lyrics too, and says the sample is sung without them', j.askFor.length === 2 && /Lyrics/.test(j.askFor[1]) && /value_3/.test(j.askFor[1]) && /sample/.test(j.askFor[1]), JSON.stringify(j.askFor));
    j = json(await call(cd, 'comfyq_list_cards', {}));
    check('...and so does the list', /Lyrics/.test(j.cards.find(c => c.card.startsWith('song_card')).give), JSON.stringify(j.cards));
    r = await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'jazz', wait_seconds: 0 });
    check('a booking that leaves the lyrics at the sample says so, inside the JSON', /Lyrics/.test(json(r)?.note || '') && !/Negative/.test(json(r)?.note || '') && bookedOn(D, r).value_3 === LYRICS, text(r));
    r = await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'jazz', settings: { value_3: '' }, wait_seconds: 0 });
    check('"" is an instrumental: booked empty, with nothing to note', bookedOn(D, r).value_3 === '' && !json(r)?.note, JSON.stringify(bookedOn(D, r)) + text(r));
    r = await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'jazz', settings: { mood: 'loud (Strong)', value_3: 'la' }, wait_seconds: 0 });
    check('a choice is taken the way the guide writes it', bookedOn(D, r).mood === 'loud', text(r));

    console.log('\nthe 2026-12-30 review: what a model gets wrong');
    let odd = null;
    try { odd = await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'jazz', mood: 'loud', wait_seconds: 0 }); } catch (e) { odd = { isError: true, content: [{ type: 'text', text: e.message }] }; }
    check('a setting written beside the prompt is refused, not dropped, and it learns where it goes', odd.isError && /settings/.test(text(odd)), text(odd));
    j = json(await call(cd, 'comfyq_list_cards', { kind: 'music' }));
    check('“music” finds the sound cards', j.cards.length === 1 && /song_card/.test(j.cards[0].card), JSON.stringify(j));
    j = json(await call(cd, 'comfyq_list_cards', { kind: '3D' }));
    check('a kind nobody serves is answered with the kinds served now', j.cards.length === 0 && /sound/.test(j.next) && /picture edit/.test(j.next), j.next);
    // A long page: taken by the card that says so, from the upload to the booking, and by no other.
    const pageOf = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 6; return b.toString('base64'); };
    j = json(await call(cd, 'comfyq_card_guide', { card: `page_card@${D.short}` }));
    check('the guide says how long a page may be', /up to 2048 wide and 8192 tall/.test(j.askFor[0] || ''), JSON.stringify(j.askFor));
    const page = json(await call(cd, 'comfyq_upload', { card: `page_card@${D.short}`, filename: 'page.png', data_base64: pageOf(1440, 6000) }))?.file;
    r = await call(cd, 'comfyq_generate', { card: `page_card@${D.short}`, name: 'Ana', files: { shot: page }, wait_seconds: 0 });
    check('a long page is taken and booked', !!page && !r.isError && bookedOn(D, r).shot === page.slice('upload:'.length), text(r));
    r = await call(cd, 'comfyq_upload', { card: `page_card@${D.short}`, filename: 'page.png', data_base64: pageOf(1440, 9000) });
    check('a longer one is refused, with the size to come under', r.isError && /2048 wide and 8192 tall/.test(text(r)), text(r));
    r = await call(cd, 'comfyq_upload', { card: `mask_card@${D.short}`, filename: 'page.png', data_base64: pageOf(1440, 6000) });
    check('the same page sent for another card is refused', r.isError && /2048×2048/.test(text(r)), text(r));
    const opaque = json(await call(cd, 'comfyq_upload', { card: `mask_card@${D.short}`, filename: 'opaque.png', data_base64: PNG.toString('base64') }))?.file;
    r = await call(cd, 'comfyq_generate', { card: `mask_card@${D.short}`, name: 'Ana', prompt: 'x', files: { image_1: opaque, mask_1: opaque }, wait_seconds: 0 });
    check('a mask with no transparent area is refused', r.isError && /transparent/.test(text(r)), text(r));

    console.log('\nthe 2026-12-30 review: chaining and results');
    const finish = (m, id, file, bytes) => {
        fs.writeFileSync(path.join(m.comfyRoot, 'output', file), bytes);
        for (const s of [sm.STATES.UPLOADING_INPUTS, sm.STATES.SUBMITTED, sm.STATES.EXECUTING, sm.STATES.COLLECTING_OUTPUTS]) m.queue.transitionStatus(id, s);
        m.queue.setOutputs(id, [{ kind: 'image', mime: 'image/png', filename: file, subfolder: '', type: 'output' }]);
        m.queue.transitionStatus(id, sm.STATES.COMPLETED);
    };
    const small = D.queue.insert({ userId: 'Ana', workflowId: 'mask_card', workflowVersion: 1, scheduledAt: Date.now(), paramValues: {} });
    const large = D.queue.insert({ userId: 'Ana', workflowId: 'mask_card', workflowVersion: 1, scheduledAt: Date.now(), paramValues: {} });
    finish(D, small.id, 'small.png', PNG); finish(D, large.id, 'large.png', pngOf(100, 100));
    const inputs = () => fs.readdirSync(path.join(D.comfyRoot, 'input')).length;
    const before = inputs();
    r = await call(cd, 'comfyq_generate', { card: `mask_card@${D.short}`, name: 'Ana', prompt: 'x', files: { image_1: `job:${small.id}#1` }, wait_seconds: 0 });
    check('a refused booking leaves no copy of a result behind', r.isError && /Still missing: Mask/.test(text(r)) && inputs() === before, `${text(r)} ${inputs() - before} file(s)`);
    r = await call(cd, 'comfyq_generate', { card: `mask_card@${D.short}`, name: 'Ana', prompt: 'x', files: { image_1: `job:${large.id}#1` }, wait_seconds: 0 });
    check('a result too large for the card is not to be “resized and sent again”: nobody can', r.isError && /100×100/.test(text(r)) && !/send it again/.test(text(r)) && /smaller/.test(text(r)), text(r));
    j = json(await call(cd, 'comfyq_job', { job: `${small.id}@${D.short}` }));
    check('a finished picture is to be put in the answer as a Markdown image, not said to show', /!\[/.test(j.next) && !/show in the chat/.test(j.next), j.next);
    const lost = D.queue.insert({ userId: 'Ana', workflowId: 'song_card', workflowVersion: 1, scheduledAt: Date.now(), paramValues: {} });
    for (const s of [sm.STATES.UPLOADING_INPUTS, sm.STATES.SUBMITTED, sm.STATES.EXECUTING]) D.queue.transitionStatus(lost.id, s);
    D.queue.transitionStatus(lost.id, sm.STATES.FAILED, { payload: { errorReason: 'prompt-lost' } });
    j = json(await call(cd, 'comfyq_job', { job: `${lost.id}@${D.short}` }));
    check('a failure comes in the student page\'s words, not as a code', /book it again/.test(j.reason || ''), JSON.stringify(j));
    for (const q of D.queue.list({ status: sm.STATES.SCHEDULED })) D.queue.transitionStatus(q.id, sm.STATES.CANCELLED);
    await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'a', settings: { value_3: '' }, wait_seconds: 0 });
    r = await call(cd, 'comfyq_generate', { card: `song_card@${D.short}`, name: 'Ana', prompt: 'b', settings: { value_3: '' }, wait_seconds: 0 });
    check('the start is given as a time to wait, which a chat can tell a person', /^in about \d+ (s|min)$/.test(json(r).estimatedStart || ''), text(r));
    const kept = json(r).job;
    const q_ = D.runtime.queue;
    D.config.mode = 'admin'; D.runtime.queue = undefined;
    r = await call(cd, 'comfyq_job', { job: kept });
    check('a machine being set up says its queue cannot be read, not that the job does not exist', r.isError && /being set up/.test(text(r)) && !/No job/.test(text(r)), text(r));
    D.config.mode = 'student'; D.runtime.queue = q_;
    await cd.close(); D.server.close(); D.queue.db?.close?.();

    console.log('\nthe 2026-12-30 review: another machine, when things go wrong');
    // B behind a door that passes the call on, then hangs up before the answer.
    const lossy = http.createServer((req, res_) => {
        const parts = [];
        req.on('data', d => parts.push(d));
        req.on('end', async () => {
            const { host, connection, 'content-length': _l, ...headers } = req.headers;
            await fetch(`${B.url}${req.url}`, { method: 'POST', headers, body: Buffer.concat(parts) }).then(x => x.text());
            res_.socket.destroy();
        });
    });
    await new Promise(ok => lossy.listen(0, '127.0.0.1', ok));
    const bCard = `sound_card@${B.short}`;
    const jobsOnB = () => B.queue.list({}).length;
    const had = jobsOnB();
    bPeer = peerOf(B, { url: `http://127.0.0.1:${lossy.address().port}`, bookingId: true });
    r = await call(ca, 'comfyq_generate', { card: bCard, name: 'Cleo', prompt: 'wind', wait_seconds: 0 });
    const ref = /“([0-9a-f-]{36}@[0-9a-f]{8})”/.exec(text(r))?.[1];
    check('the answer is lost after B booked: said so, with the job to ask for', r.isError && jobsOnB() === had + 1 && /may have been booked/.test(text(r)) && !!ref, text(r));
    bPeer = peerOf(B, { bookingId: true });
    r = await call(ca, 'comfyq_job', { job: ref || 'x@y' });
    check('...and that job is really there', json(r)?.status === 'scheduled' && json(r)?.name === 'Cleo', text(r));
    bPeer = peerOf(B, { url: `http://127.0.0.1:${lossy.address().port}` });
    r = await call(ca, 'comfyq_generate', { card: bCard, name: 'Cleo', prompt: 'wind', wait_seconds: 0 });
    check('an older ComfyQ, which would ignore that id, is not given one', r.isError && /may have been booked/.test(text(r)) && /list the cards/i.test(text(r)) && !/comfyq_job with/.test(text(r)), text(r));
    const closedPort = lossy.address().port;
    await new Promise(ok => { lossy.close(ok); lossy.closeAllConnections(); });
    bPeer = peerOf(B, { url: `http://127.0.0.1:${closedPort}`, bookingId: true });
    r = await call(ca, 'comfyq_generate', { card: bCard, name: 'Cleo', prompt: 'wind', wait_seconds: 0 });
    check('a machine that refuses the connection booked nothing, and nothing says it might have', r.isError && !/may have been booked/.test(text(r)), text(r));
    // A caller that is not a forwarding machine cannot choose a job's id.
    const own = '12345678-1234-4234-8234-123456789012';
    const chooser = await connect(A, { 'x-comfyq-job-id': own });
    await call(chooser, 'comfyq_generate', { card: `t2i_card@${A.short}`, name: 'Ana', prompt: 'x', wait_seconds: 0 });
    check('only a forwarded booking takes the id it comes with', !A.queue.get(own));
    await chooser.close();
    const jobOnB = B.queue.list({ userId: 'Cleo' })[0].id;
    bPeer = peerOf(B, { batch: true });
    r = await call(ca, 'comfyq_job', { job: `${jobOnB}@${B.short}` });
    check('a job on a machine that runs a batch can still be followed', !r.isError && json(r)?.job === `${jobOnB}@${B.short}`, text(r));
    r = await call(ca, 'comfyq_cancel', { job: `${jobOnB}@${B.short}`, name: 'Cleo' });
    check('...and cancelled', json(r)?.status === 'cancelled', text(r));
    r = await call(ca, 'comfyq_generate', { card: bCard, name: 'Cleo', prompt: 'x', wait_seconds: 0 });
    check('...while a new booking there is refused, with why', r.isError && /takes no booking from here: running a batch/.test(text(r)), text(r));
    bPeer = peerOf(B);

    console.log('\nadmin mode');
    A.config.mode = 'admin';
    j = json(await call(ca, 'comfyq_list_cards', {}));
    check('a machine being set up lists no card of its own, says why, and still lists the others', !j.cards.some(c => c.card.endsWith(A.short)) && /set up/.test(j.machines.find(m => m.here).status) && j.cards.some(c => c.card.endsWith(B.short)), JSON.stringify(j));
    r = await call(ca, 'comfyq_generate', { card: editCard, name: 'Ana', prompt: 'x', files: { image_1: up }, wait_seconds: 0 });
    check('...and books nothing on itself', r.isError && /not taking bookings/.test(text(r)));
    A.config.mode = 'student';

    await ca.close();
    A.server.close(); B.server.close();
    A.queue.db?.close?.(); B.queue.db?.close?.();
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* a locked sqlite file on Windows */ }
    console.log(`\nmcp: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
