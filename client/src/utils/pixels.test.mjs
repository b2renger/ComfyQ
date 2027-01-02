import assert from 'node:assert/strict';
import { isLightOnClear, isMask } from './pixels.js';

const picture = (n, at) => Uint8ClampedArray.from(Array.from({ length: n }, (_, i) => at(i)).flat());
const CLEAR = [0, 0, 0, 0], WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255];
let n = 0;
const check = (name, ok) => { assert.ok(ok, name); n++; };

check('a white line on nothing needs a dark ground', isLightOnClear(picture(100, i => (i < 3 ? [255, 255, 255, 60] : CLEAR))));
check('a black line does not', !isLightOnClear(picture(100, i => (i < 3 ? BLACK : CLEAR))));
check('a white page is not a light mark on nothing', !isLightOnClear(picture(100, () => WHITE)));
check('an empty layer stays on the light one', !isLightOnClear(picture(100, () => CLEAR)));
check('a colour stays on the light one', !isLightOnClear(picture(100, i => (i < 50 ? [255, 120, 0, 255] : CLEAR))));
check('black and white alone is a mask', isMask(picture(100, i => (i < 40 ? WHITE : BLACK))));
check('a night picture is not a mask', !isMask(picture(100, i => [i % 30, i % 24, 20 + (i % 20), 255])));
check('a cut-out is not a mask', !isMask(picture(100, i => (i < 40 ? WHITE : CLEAR))));
check('a picture that cannot be read is neither', !isMask(null) && !isLightOnClear(null));
console.log(`${n} checks passed`);
