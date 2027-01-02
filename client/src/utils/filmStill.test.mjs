// node client/src/utils/filmStill.test.mjs
import assert from 'node:assert/strict';
import { detail, fullest } from './filmStill.js';

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const picture = (at) => { const d = new Uint8ClampedArray(20 * 20 * 4); for (let i = 0; i < 400; i++) d.set([...at(i % 20, Math.floor(i / 20)), 255], i * 4); return d; };

check('an empty frame has nothing in it, whatever its colour', () => {
    assert.equal(detail(picture(() => [200, 30, 30]), 20, 20), 0);
    assert.equal(detail(picture(() => [255, 255, 255]), 20, 20), 0);
});
check('the more is drawn, the more there is', () => {
    const line = detail(picture((x) => (x === 5 ? [0, 0, 0] : [255, 255, 255])), 20, 20);
    const type = detail(picture((x) => (x % 4 < 2 ? [0, 0, 0] : [255, 255, 255])), 20, 20);
    assert.ok(line > 0 && type > line * 2);
});
check('the middle stands for a film, unless another moment is clearly fuller', () => {
    assert.equal(fullest([10, 10.5, 9, 11, 8]), 0);
    assert.equal(fullest([0, 0, 4, 9, 0]), 3);
    assert.equal(fullest([0, 0, 0, 0, 0]), 0);
});
console.log(`${n} checks passed`);
