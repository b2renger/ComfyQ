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
check('an unknown error is never swallowed', () => {
    assert.strictEqual(humanizeFailure('something new', 'SaveVideo'), 'something new');
});
console.log(`${passed} passed`);
