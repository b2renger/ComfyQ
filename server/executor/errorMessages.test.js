// node server/executor/errorMessages.test.js
// The cases humanizeFailure rewrites, and the neighbours it must leave alone.
const assert = require('assert');
const { humanizeFailure } = require('./errorMessages');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
const RAW_VSR = 'The size of tensor a (2312) must match the size of tensor b (1156) at non-singleton dimension 2';

console.log('errorMessages');
check('a square video in RelayVSR\'s decoder says what to do', () => {
    const m = humanizeFailure(RAW_VSR, 'VSRDecode');
    assert.ok(/square video/.test(m) && /non-square/.test(m), m);
});
check('the same tensor error on another node passes through verbatim', () => {
    assert.strictEqual(humanizeFailure(RAW_VSR, 'KSampler'), RAW_VSR);
});
check('another error in the decoder passes through verbatim', () => {
    const raw = 'CUDA out of memory. Tried to allocate 2.00 GiB';
    assert.strictEqual(humanizeFailure(raw, 'VSRDecode'), raw);
});
const RAW_NO_UV = 'BakeTextureFromViews: mesh has no UVs. Connect the UV-unwrapped mesh that was rendered.\n';
check('a mesh without UVs in the texture bake points at the unwrap card', () => {
    const m = humanizeFailure(RAW_NO_UV, 'BakeTextureFromViews');
    assert.ok(/no UV map/.test(m) && /Prepare a 3D model for texturing/.test(m), m);
});
check('the same words from another node pass through verbatim', () => {
    assert.strictEqual(humanizeFailure(RAW_NO_UV, 'SaveGLB'), RAW_NO_UV.trim());
});
check('another error in the bake passes through verbatim', () => {
    const raw = 'CUDA out of memory. Tried to allocate 2.00 GiB';
    assert.strictEqual(humanizeFailure(raw, 'BakeTextureFromViews'), raw);
});
// Real Sand3D Execute failures, captured from ComfyUI 0.49.1 + comfyui-dust 89630e9 (2026-12-16).
const DUST_TAIL = '\nsandbox: Windows Job Object (memory, CPU time, no child process, UI limits)\n';
const RAW_DUST_EXEC = 'Sand3D Execute: ERR_EXEC: ZeroDivisionError: division by zero\n\nstatus: ERR_EXEC (1.0 s)'
    + DUST_TAIL + 'error: ZeroDivisionError: division by zero\n';
const RAW_DUST_POLICY = 'Sand3D Execute: ERR_POLICY: Program refused before execution:\nline 1: import of \'os\' is not allowed\n\n'
    + 'status: ERR_POLICY (0.0 s)' + DUST_TAIL + 'error: Program refused before execution:\nline 1: import of \'os\' is not allowed\n';
const RAW_DUST_TIMEOUT = 'Sand3D Execute: ERR_TIMEOUT: Wall-clock limit: the program was still running after timeout_s = 10 s '
    + 'and was stopped. Raise timeout_s for a very detailed object.\n\nstatus: ERR_TIMEOUT (10.0 s)' + DUST_TAIL;
const RAW_DUST_ENV = 'Sand3D Execute: ERR_ENV: uv failed while installing bpy and sand3d:\nerror: Failed to fetch\n\nstatus: ERR_ENV (2.0 s)' + DUST_TAIL;
check('a Dust program that raised says to raise Variation, and keeps its one-line reason', () => {
    const m = humanizeFailure(RAW_DUST_EXEC, 'DustSand3DExecute');
    assert.ok(/did not build/.test(m) && /Variation/.test(m) && /ZeroDivisionError: division by zero\)/.test(m), m);
    assert.ok(!/sandbox:|status:/.test(m), m);
});
check('a refused Dust program gives the refused line, not the preamble', () => {
    const m = humanizeFailure(RAW_DUST_POLICY, 'DustSand3DExecute');
    assert.ok(/\(line 1: import of 'os' is not allowed\)/.test(m) && /Variation/.test(m), m);
});
check('a Dust program stopped by its time limit says so', () => {
    const m = humanizeFailure(RAW_DUST_TIMEOUT, 'DustSand3DExecute');
    assert.ok(/too long or too much memory/.test(m) && /Variation/.test(m), m);
});
check('a missing Dust executor points at an admin, not at Variation', () => {
    const m = humanizeFailure(RAW_DUST_ENV, 'DustSand3DExecute');
    assert.ok(/executor/.test(m) && /admin/.test(m) && !/Variation/.test(m) && /uv failed/.test(m), m);
});
check('the same Dust text from another node passes through verbatim', () => {
    assert.strictEqual(humanizeFailure(RAW_DUST_EXEC, 'SaveGLB'), RAW_DUST_EXEC.trim());
});
check('another error in Sand3D Execute passes through verbatim', () => {
    const raw = 'Sand3D Execute: export must be one of (\'materials\', \'geometry\'), not \'x\'';
    assert.strictEqual(humanizeFailure(raw, 'DustSand3DExecute'), raw);
});
check('an unknown error is never swallowed', () => {
    assert.strictEqual(humanizeFailure('something new', 'SaveVideo'), 'something new');
});
console.log(`${passed} passed`);
