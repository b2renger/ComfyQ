// One figure for each graphics card, and which of them a machine goes by.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gpuKey, gpuLabel, runtimeName } = require('./runtimes');
const { WorkflowRegistry } = require('./workflowRegistry');
const { graphHash } = require('./vramEstimate');
const { LibrarySweep } = require('../benchmark/librarySweep');
const { BenchmarkService } = require('../benchmark/benchmarkService');

const ok = [];
const check = (what, pass, detail = '') => { assert.ok(pass, `${what}${detail ? ` — ${detail}` : ''}`); ok.push(what); };

const PRO = 'NVIDIA RTX PRO 6000 Blackwell Workstation Edition : cudaMallocAsync';
const G5090 = 'NVIDIA GeForce RTX 5090 : cudaMallocAsync', G4090 = 'NVIDIA GeForce RTX 4090 : cudaMallocAsync';

// 1. One graphics card has one name, however it is read.
check('ComfyUI\'s name and the machine\'s own are the same graphics card',
    gpuKey(G5090) === 'rtx-5090' && gpuKey('NVIDIA GeForce RTX 5090') === 'rtx-5090' && gpuKey('RTX 5090') === 'rtx-5090');
check('the PRO 6000 reads short, and its other editions stay apart',
    gpuLabel(PRO) === 'RTX PRO 6000' && gpuKey('NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition') === 'rtx-pro-6000-max-q'
    && gpuKey('NVIDIA GeForce RTX 5090 Laptop GPU') !== 'rtx-5090');
check('no name, or an unknown one, is no graphics card', gpuKey(null) === '' && gpuKey('Unknown GPU') === '' && runtimeName('a', null) === 'a.runtime.json');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-runtimes-'));
const id = 'audio_ace_music_v1_flash', from = path.join(__dirname, '..', '..', 'workflows', id), folder = path.join(root, 'wf', id);
fs.mkdirSync(folder, { recursive: true });
for (const f of ['api', 'meta']) fs.copyFileSync(path.join(from, `${id}.${f}.json`), path.join(folder, `${id}.${f}.json`));
const graph = graphHash(JSON.parse(fs.readFileSync(path.join(folder, `${id}.api.json`), 'utf8')));
const files = () => fs.readdirSync(folder).filter(f => f.endsWith('.runtime.json')).sort();
const wipe = () => files().forEach(f => fs.unlinkSync(path.join(folder, f)));
const rt = (gpu, sec, peak, day, more = {}) => ({ schemaVersion: 1, calibratedAt: `2026-12-${day}T10:00:00.000Z`, estimatedDurationSec: sec,
    coldDurationSec: sec + 5, modelLoadSec: 5, gpu, vramPeakGb: peak, vramGraph: graph, source: 'benchmark', ...more });
const on = (gpu) => new WorkflowRegistry(path.join(root, 'wf'), { gpu });

(async () => {
    // 2. ★ A second graphics card's figures used to overwrite the first's.
    const reg = on('NVIDIA GeForce RTX 5090');
    reg.writeRuntime(id, rt(G5090, 50, 22.6, 11));
    reg.writeRuntime(id, rt(PRO, 44, 27.1, 30));
    check('each graphics card keeps its own file', files().join() === `${id}.rtx-5090.runtime.json,${id}.rtx-pro-6000.runtime.json`, files().join());
    let s = reg.get(id).summary;
    check('a machine goes by its own time, not by the newest', s.estimatedDurationSec === 50 && s.calibration.here === true);
    check('...and by the highest memory figure of them all: serving side by side rests on it', s.calibration.vramPeakGb === 27.1);
    check('the list has both, this machine\'s first, each with its own memory',
        s.calibrations.map(r => `${r.gpu} ${r.durationSec} ${r.vramPeakGb} ${r.here}`).join('; ') === 'RTX 5090 50 22.6 true; RTX PRO 6000 44 27.1 false', JSON.stringify(s.calibrations));
    s = on('NVIDIA GeForce RTX 4090').get(id).summary;
    check('a graphics card never measured takes the newest figure, and says it is another\'s', s.estimatedDurationSec === 44 && s.calibration.here === false && s.calibrations.length === 2);
    check('so does a tool that does not know the machine', on('').get(id).summary.estimatedDurationSec === 44);

    // 3. A file that arrives by itself, from git, is seen without a restart.
    fs.writeFileSync(path.join(folder, `${id}.rtx-4090.runtime.json`), JSON.stringify(rt(G4090, 90, 20, 29)));
    check('a third graphics card\'s file is read as soon as it is there', reg.get(id).summary.calibrations.length === 3);
    fs.writeFileSync(path.join(folder, `${id}.rtx-4090.runtime.json`), JSON.stringify(rt(G4090, 95, 20.5, 29)));
    check('...and so is a change to it', reg.get(id).summary.calibrations.some(r => r.durationSec === 95));
    fs.writeFileSync(path.join(folder, `${id}.rtx-4090.runtime.json`), '{ not json');
    check('a broken file hides itself, not the others', reg.get(id).summary.calibrations.length === 2);
    reg.writeRuntime(id, rt(G4090, 90, 20, 29));
    reg.removeRuntime(id, G4090);
    check('taking one graphics card\'s figures out leaves the others', files().length === 2 && reg.get(id).summary.calibrations.length === 2);

    // 4. The one file of before still counts, for the graphics card it names.
    wipe();
    fs.writeFileSync(path.join(folder, `${id}.runtime.json`), JSON.stringify(rt(G5090, 61, 25, 12)));
    check('a runtime.json of before is read as its graphics card\'s', reg.get(id).summary.calibration.here === true && reg.get(id).summary.estimatedDurationSec === 61);
    reg.writeRuntime(id, rt(G5090, 50, 25, 13));
    check('...until that graphics card is measured again', reg.get(id).summary.estimatedDurationSec === 50 && reg.get(id).summary.calibrations.length === 1);

    // 5. Only a peak of today's graph counts, while there is one.
    wipe();
    reg.writeRuntime(id, rt(G5090, 50, 22.6, 30));
    reg.writeRuntime(id, rt(PRO, 44, 29, 11, { vramGraph: '0123456789ab' }));
    s = reg.get(id).summary;
    check('a peak of an older graph is left out when today\'s has one', s.calibration.vramPeakGb === 22.6 && s.calibration.graphChanged === false);
    check('...and its row says the card changed', s.calibrations.find(r => !r.here).graphChanged === true);

    // 6. The real sweep, on a graphics card this library card was never measured on.
    const out = path.join(root, 'ComfyUI', 'output');
    fs.mkdirSync(out, { recursive: true });
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    const sweep = async (made, run) => {
        const s = new LibrarySweep({ registry: reg, config: () => ({ comfy_ui: { root_path: path.join(root, 'ComfyUI'), output_dir: out } }), mode: () => 'admin', dataDir: path.join(root, 'data'),
            calibrator: () => ({ calibrate: async () => { reg.writeRuntime(id, made); return made; } }) });
        await s.start(run ? { suite: { name: 't', runs: [{ workflow: id, id: `${id}@v`, variant: 'v', stage: 'S', params: {}, ...run }] } } : {});
        for (let i = 0; i < 200 && s.status().state === 'running'; i++) await new Promise(r => setTimeout(r, 10));
        const row = s.status().results[0];
        s.clear();
        return row;
    };
    const read = (gpu) => JSON.parse(fs.readFileSync(path.join(folder, runtimeName(id, gpu)), 'utf8'));
    wipe(); reg.writeRuntime(id, rt(G5090, 50, 22.6, 11));
    const before = JSON.stringify(read(G5090));
    let row = await sweep(rt(PRO, 300, 20, 30), { keepRuntime: true });
    check('a run at other settings leaves no time on a graphics card that had none', files().join() === `${id}.rtx-5090.runtime.json` && /no calibration before this run on this graphics card/.test(row.runtimeKept), files().join());
    check('...and the other graphics card\'s file as it was', JSON.stringify(read(G5090)) === before);
    row = await sweep(rt(PRO, 300, 28, 30), { keepRuntime: true });
    // ★ It first went into the 5090's file: a memory figure that card never had, and a pull refused there.
    check('...but the memory it needed still counts, in its own file and with no time',
        reg.get(id).summary.calibration.vramPeakGb === 28 && read(PRO).vramPeakGb === 28 && !read(PRO).estimatedDurationSec && /from 22\.6 to 28 GB/.test(row.runtimeKept), row.runtimeKept);
    check('...the other graphics card\'s file still as it was', JSON.stringify(read(G5090)) === before);
    s = on(PRO).get(id).summary;
    check('...so that graphics card still has no time of its own', s.estimatedDurationSec === 50 && s.calibration.here === false && s.calibrations[0].here === true && s.calibrations[0].durationSec === null, JSON.stringify(s.calibrations));
    await sweep(rt(PRO, 300, 21, 30), { keepRuntime: true });
    check('...nor after a second such run, and the memory stays', !read(PRO).estimatedDurationSec && read(PRO).vramPeakGb === 28);
    await sweep(rt(PRO, 41, 27, 30));
    check('...until it is measured at the card\'s own settings', read(PRO).estimatedDurationSec === 41);
    wipe(); reg.writeRuntime(id, rt(G5090, 50, 22.6, 11)); reg.writeRuntime(id, rt(PRO, 44, 27, 12));
    await sweep(rt(PRO, 300, 20, 30), { keepRuntime: true });
    check('a run at other settings puts back the figures of the graphics card it ran on', read(PRO).estimatedDurationSec === 44 && read(G5090).estimatedDurationSec === 50);
    await sweep(rt(PRO, 41, 27, 30));
    check('a plain sweep measures its own graphics card and no other', read(PRO).estimatedDurationSec === 41 && read(G5090).estimatedDurationSec === 50);
    // PiD's bar counts tiles: its automatic time is wrong on every graphics card.
    wipe(); reg.writeRuntime(id, rt(G5090, 18, 13, 11, { source: 'manual' }));
    row = await sweep(rt(PRO, 8, 12, 30));
    check('a card timed by hand gets no automatic time on another graphics card', files().length === 1 && /timed by hand on another graphics card/.test(row.runtimeKept));
    for (let i = 0; i < 2; i++) await sweep(rt(PRO, 8, 14, 30));
    check('...not even from a second sweep, once its memory is known there', read(PRO).vramPeakGb === 14 && !read(PRO).estimatedDurationSec && read(G5090).estimatedDurationSec === 18);
    wipe();
    await sweep(rt(PRO, 300, 20, 30), { keepRuntime: true });
    check('a card measured nowhere is left so by a run at other settings', files().length === 0);
    global.fetch = realFetch;

    // 7. The gauge compares a peak with the same graphics card's.
    wipe(); reg.writeRuntime(id, rt(G5090, 50, 29, 11));
    const gauge = async (gpu) => {
        const svc = new BenchmarkService({ registry: reg, comfyConfig: {}, assetsDir: '', worker: {
            getStatus: () => ({ state: 'idle' }), uploader: { cleanupJob() {} },
            rest: { free: async () => {}, ping: async () => ({ system: { argv: [] }, devices: gpu ? [{ type: 'cuda', name: `cuda:0 ${gpu}` }] : [] }) } } });
        svc._buildCalibrationParams = () => { svc._lastMedia = {}; return {}; };
        svc._waitForVramSettle = async () => {};
        svc._watchVram = () => ({ stop: async () => ({ peakGb: 21 }) });
        svc._runOnce = async () => ({ durationMs: 9000, startedAt: 0, finishedAt: 9000, firstStepAt: 2000, lastStepAt: 8000, stepsDone: 4, stepsTotal: 4 });
        return svc.calibrate(id);
    };
    await gauge(PRO);
    check('a first measure on a graphics card is its own, not the other\'s higher one', read(PRO).vramPeakGb === 21 && read(G5090).vramPeakGb === 29);
    await gauge(G5090);
    check('...and on the same one the figure still only goes up', read(G5090).vramPeakGb === 29 && read(G5090).vramLastPeakGb === 21 && read(G5090).estimatedDurationSec === 7);
    await gauge(null);
    check('when ComfyUI does not name it, it is this machine\'s', files().length === 2);

    fs.rmSync(root, { recursive: true, force: true });
    console.log(`runtimes: all ${ok.length} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
