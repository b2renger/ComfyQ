// GET /federation/cards, what Discovery draws its cards from, read without the machine's
// password: an example is only ever the example maker's own job, never a person's.
// (node --test server/federation/cardList.test.js)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { buildSnapshot } = require('./statusSnapshot');
const { openExampleInputs } = require('./cardList');
const { makeRouter } = require('../routes/federation');
const uploads = require('../routes/uploads');
const { accessGate } = require('../auth/authGate');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-cards-'));
const comfy_ui = { root_path: root, output_dir: path.join(root, 'output') };
const put = (dir, name) => { fs.mkdirSync(path.join(root, dir), { recursive: true }); fs.writeFileSync(path.join(root, dir, name), 'x'); };
for (const n of ['comfyq_session__0_0__clip.mp4', 'comfyq_session__9_9__ana.mp4', 'comfyq_session__0_0__poster.mp4']) put('input', n);
for (const n of ['bench_1.mp4', 'ana.mp4', 'poster.mp4']) put('output', n);

const entry = {
    id: 'w', summary: { title: 'Restyle a clip', promptGuides: [{ label: 'Guide', url: 'https://example.org' }], resultViewer: 'layers' }, paths: {},
    meta: { ingredients: { needs: { clip: { label: 'A clip' }, prompt: { label: 'The look' } }, gets: [{ kind: 'video', label: 'The film' }] } },
    effective: { exposedParameters: [
        { key: 'clip', type: 'video', label: 'Clip', nodeId: '1', field: 'clip', required: true },
        { key: 'ref', type: 'image', label: 'Picture', nodeId: '2', field: 'image', required: false },
        { key: 'prompt', type: 'textarea', label: 'Prompt', nodeId: '3', field: 'text' },
    ] },
};
const film = (filename) => ({ kind: 'video', filename, subfolder: '', type: 'output' });
const job = (more) => ({ workflowId: 'w', status: 'completed', userId: 'examples', createdBy: 'library-sweep', batchLabel: 'Restyle', ...more });
const person = job({ userId: 'ana', createdBy: 'socket', batchLabel: null, outputs: [film('ana.mp4')],
    paramValues: { clip: 'comfyq_session__9_9__ana.mp4', prompt: 'the words of ana' } });
const poster = job({ createdBy: 'speciality:graphic', outputs: [film('poster.mp4')],
    paramValues: { clip: 'comfyq_session__0_0__poster.mp4', prompt: 'a poster' } });
const showcase = job({ outputs: [film('gone.mp4'), film('bench_1.mp4'), { kind: 'text', text: 'a log' }],
    paramValues: { clip: 'comfyq_session__0_0__clip.mp4', ref: 'comfyq_session__0_0__gone.png', prompt: 'in ink', seed: 1 } });

function machine(t, { jobs = [], presence = true, locked = false, serves = ['w'] } = {}) {
    // The queue's own filter is left out on purpose: the list must hold without it.
    const runtime = { queue: { list: () => jobs, listActive: () => [] }, lanes: { list: () => serves.map((workflowId, i) => ({ workflowId, name: workflowId, primary: !i })) } };
    const registry = { get: (id) => (id === 'w' ? entry : { id, unavailable: true, reason: 'x' }) };
    const config = { mode: 'student', comfy_ui, workflows: {}, server: {}, federation: { enabled: presence }, auth: { accessPasswordHash: locked ? 'set' : '' } };
    const configManager = { load: () => ({ config }), resolvePaths: (c) => c };
    const app = express();
    app.use('/federation', makeRouter({ configManager, registry, runtime }));
    app.use(openExampleInputs(accessGate(configManager), { configManager, config, registry, runtime }), uploads.makeRouter({ comfyConfig: comfy_ui, registry }));
    const srv = app.listen(0, '127.0.0.1');
    t.after(() => { srv.closeAllConnections(); srv.close(); });   // also when a check fails, or the run never ends
    return {
        configManager, registry, runtime,
        get: async (p) => { await (srv.listening || new Promise(ok => srv.once('listening', ok))); return fetch(`http://127.0.0.1:${srv.address().port}${p}`); },
    };
}

test('a served card, its ingredients and its showcase example', async (t) => {
    const m = machine(t, { jobs: [person, poster, showcase] });
    const body = await (await m.get('/federation/cards')).json();
    assert.equal(body.v, 1);
    const [c] = body.cards;
    assert.equal(c.title, 'Restyle a clip');
    assert.equal(c.promptGuides.length, 1);
    assert.equal(c.resultViewer, 'layers');
    assert.deepEqual(c.ingredients.needs.map(n => n.label), ['A clip', 'The look']);
    // The picture is not an ingredient, the first film is no longer on the disk, and the
    // card does not say it gives a text.
    assert.deepEqual(c.example, {
        caption: 'Restyle',
        needs: [{ key: 'clip', kind: 'video', file: 'comfyq_session__0_0__clip.mp4', from: 'input' }, { key: 'prompt', kind: 'text', text: 'in ink' }],
        gets: [{ kind: 'video', file: 'bench_1.mp4', from: 'output' }],
    });
});

test('a 3D result carries its still once it is drawn', async (t) => {
    put('output', 'chair.glb');
    const m = machine(t, { jobs: [{ ...showcase, outputs: [{ kind: 'model3d', filename: 'chair.glb', subfolder: '', type: 'output' }] }] });
    const gets = async () => (await (await m.get('/federation/cards')).json()).cards[0].example.gets;
    const model = { kind: 'model3d', file: 'chair.glb', from: 'output' };
    assert.deepEqual(await gets(), [model]);
    put('output/comfyq_stills', 'chair.glb.webp');
    assert.deepEqual(await gets(), [{ ...model, still: { file: 'comfyq_stills/chair.glb.webp', from: 'output' } }]);
});

test('an input that is no longer on the machine is left out', async (t) => {
    const m = machine(t, { jobs: [{ ...showcase, paramValues: { clip: 'comfyq_session__0_0__gone.mp4', prompt: 'in ink' } }] });
    const { example } = (await (await m.get('/federation/cards')).json()).cards[0];
    assert.deepEqual(example.needs.map(n => n.key), ['prompt']);
});

test('never a person\'s job, nor a speciality\'s example, in its place', async (t) => {
    const m = machine(t, { jobs: [person, poster, { ...person, userId: 'examples', createdBy: 'socket' }, { ...showcase, status: 'failed' }] });
    const text = await (await m.get('/federation/cards')).text();
    assert.equal(JSON.parse(text).cards[0].example, null);
    assert.ok(!/ana|poster/.test(text));
});

test('only what this machine serves and can read; 404 with Network presence off', async (t) => {
    const m = machine(t, { jobs: [showcase], serves: ['w', 'broken'] });
    assert.deepEqual((await (await m.get('/federation/cards')).json()).cards.map(c => c.id), ['w']);
    // The datagram stays small: nothing of this goes in the beacon's snapshot.
    assert.ok(!/ingredients|bench_1|"example"/.test(JSON.stringify(buildSnapshot({ ...m, sysInfo: {} }))));
    const off = machine(t, { jobs: [showcase], presence: false });
    assert.equal((await off.get('/federation/cards')).status, 404);
});

test('a locked machine gives the example\'s own input, and no other upload', async (t) => {
    const m = machine(t, { jobs: [person, poster, showcase], locked: true });
    const status = async (p) => (await m.get(p)).status;
    assert.equal(await status('/federation/cards'), 200);
    assert.equal(await status('/input-media/comfyq_session__0_0__clip.mp4'), 200);
    assert.equal(await status('/input-media/comfyq_session__9_9__ana.mp4'), 401);
    assert.equal(await status('/input-media/comfyq_session__0_0__poster.mp4'), 401);
    assert.equal(await status('/input-media/x%2F..%2Fcomfyq_session__0_0__clip.mp4'), 401);
    assert.equal(await status('/input-media/%E0%A4%A'), 401);
    // Network presence off: nothing is listed, so nothing is open.
    const off = machine(t, { jobs: [showcase], locked: true, presence: false });
    assert.equal((await off.get('/input-media/comfyq_session__0_0__clip.mp4')).status, 401);
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
