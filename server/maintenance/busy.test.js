// node server/maintenance/busy.test.js
//
// What must be waited for before ComfyQ restarts, updates or trains: one sentence
// for each thing that can be running, and nothing when nothing is.
const assert = require('assert');
const { maintenanceBlocker, restartBlocker } = require('./busy');

let n = 0;
const says = (name, runtime, want, except) => {
    const got = maintenanceBlocker(runtime, except);
    if (want === null) assert.strictEqual(got, null, `${name}: ${got}`);
    else assert.match(got || '(nothing)', want, name);
    n++;
    console.log(`  ok  ${name}`);
};
const sweep = (state, elsewhere = false) => ({ sweep: { status: () => ({ state }), elsewhere: () => elsewhere } });

says('nothing at all', {}, null);
says('no runtime yet', undefined, null);
says('idle services', { ...sweep('done'), comfyBackend: { gauging: () => null }, updater: { inFlight: () => null },
    scripts: { status: () => null }, packs: { list: () => [{ folder: 'x', status: 'done' }] } }, null);
says('a sweep', sweep('running'), /library sweep is running/);
says('a sweep that finishes its last workflow', sweep('stopping'), /library sweep is running/);
says('a suite in a terminal', sweep('idle', true), /run-suite\.cjs/);
says('a card being calibrated', { comfyBackend: { gauging: () => 'image_x' } }, /image_x is being calibrated/);
says('an update', { updater: { inFlight: () => 'ComfyUI' } }, /ComfyUI is being updated/);
says('a script that writes into the install', { scripts: { status: () => ({ status: 'running', mutating: true, label: 'Repair' }) } }, /"Repair" is running/);
says('a script that only reads', { scripts: { status: () => ({ status: 'running', mutating: false, label: 'Audit' }) } }, null);
says('a node pack', { packs: { list: () => [{ folder: 'KJNodes', status: 'pip' }] } }, /KJNodes is being installed/);
says('the one that asks does not count itself', { updater: { inFlight: () => 'ComfyUI' } }, null, 'updater');
says('a service that throws does not hide the others', { sweep: { status() { throw new Error('x'); } }, updater: { inFlight: () => 'ComfyUI' } }, /being updated/);

says('a LoRA training run', { training: { busyNow: () => 'A LoRA training run is in progress' } }, /training run is in progress/);

// Before a restart: what lives on without ComfyQ does not count, what is cut does.
const restart = (name, runtime, want) => { const got = restartBlocker(runtime); assert.match(got || 'null', want, name); n++; console.log(`  ok  ${name}`); };
restart('a restart: a training run goes on in its own ComfyUI', { training: { busyNow: () => 'in progress', task: null } }, /^null$/);
restart('...an evaluation sheet does not', { training: { busyNow: () => 'busy', task: { label: 'evaluating zk' } } }, /evaluating zk/);
restart('...nor does a download', { downloader: { list: () => [{ name: 'a.safetensors', status: 'done' }, { name: 'big.safetensors', status: 'downloading' }] } }, /big\.safetensors is being downloaded/);
restart('...an update is asked as before', { updater: { inFlight: () => 'ComfyUI' } }, /being updated/);

console.log(`busy: ${n} checks passed`);
