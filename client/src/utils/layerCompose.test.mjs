// node client/src/utils/layerCompose.test.mjs
import assert from 'node:assert/strict';
import { IDENTITY, toWorld, toLocal, matrix, opaqueBox, centre, corners, rotateHandle, hitTest, scaleFromDrag, rotateFromDrag } from './layerCompose.js';

let n = 0;
const ok = (what, cond) => { assert.ok(cond, what); n++; console.log('  ok ', what); };
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;
const pnear = (p, q, e = 1e-9) => near(p.x, q.x, e) && near(p.y, q.y, e);

console.log('transforms');
const piv = { x: 100, y: 50 };
ok('identity leaves a point where it is', pnear(toWorld({ x: 7, y: 9 }, IDENTITY, piv), { x: 7, y: 9 }));
ok('the pivot moves by (x, y) only', pnear(toWorld(piv, { x: 5, y: -3, s: 3, r: 77 }, piv), { x: 105, y: 47 }));
ok('rotating 90° turns right of the pivot into below it', pnear(toWorld({ x: 110, y: 50 }, { x: 0, y: 0, s: 1, r: 90 }, piv), { x: 100, y: 60 }));
ok('scale 2 doubles the distance to the pivot', pnear(toWorld({ x: 110, y: 50 }, { x: 0, y: 0, s: 2, r: 0 }, piv), { x: 120, y: 50 }));
const t = { x: 13.5, y: -40, s: 1.7, r: 33 };
for (const p of [{ x: 0, y: 0 }, { x: 512, y: 300 }, { x: 99, y: 1 }]) ok(`toLocal undoes toWorld at (${p.x}, ${p.y})`, pnear(toLocal(toWorld(p, t, piv), t, piv), p, 1e-9));
const m = matrix(t, piv, 0.5, 10, 20);
const viaMatrix = p => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const viaWorld = p => { const w = toWorld(p, t, piv); return { x: 0.5 * w.x + 10, y: 0.5 * w.y + 20 }; };
ok('the canvas matrix draws a pixel where toWorld puts it (view scale and offset included)', [{ x: 0, y: 0 }, { x: 300, y: 7 }, { x: 31, y: 222 }].every(p => pnear(viaMatrix(p), viaWorld(p), 1e-9)));

console.log('opaque box');
const W = 8, H = 6, a = new Uint8Array(W * H);
a[2 * W + 3] = 255; a[4 * W + 6] = 200; a[1 * W + 1] = 10;      // the last is under the threshold
const box = opaqueBox(a, W, H);
ok('box spans the opaque pixels only', box.x === 3 && box.y === 2 && box.w === 4 && box.h === 3);
ok('a transparent layer has no box', opaqueBox(new Uint8Array(W * H), W, H) === null);
ok('centre of the box', pnear(centre(box), { x: 5, y: 3.5 }));
ok('corners of an untransformed box are the box', JSON.stringify(corners(box, IDENTITY).map(p => [p.x, p.y])) === JSON.stringify([[3, 2], [7, 2], [7, 5], [3, 5]]));
const h = rotateHandle({ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, s: 1, r: 90 }, 4);
ok('the rotation handle follows a 90° turn (to the right of the box)', pnear(h, { x: 14, y: 5 }, 1e-9));

console.log('hit test: front first, transparent pixels let clicks through');
const solid = (x0, y0, w, h) => (x, y) => (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h ? 255 : 0);
const layers = [
    { visible: true, box: { x: 10, y: 10, w: 10, h: 10 }, t: IDENTITY, alphaAt: solid(10, 10, 10, 10) },
    { visible: true, box: { x: 0, y: 0, w: 100, h: 100 }, t: IDENTITY, alphaAt: solid(0, 0, 100, 100) },
];
ok('a click on the title picks the title', hitTest(layers, { x: 15, y: 15 }) === 0);
ok('a click beside it goes through to the background', hitTest(layers, { x: 50, y: 50 }) === 1);
ok('a hidden layer is not picked', hitTest([{ ...layers[0], visible: false }, layers[1]], { x: 15, y: 15 }) === 1);
const moved = [{ ...layers[0], t: { x: 30, y: 0, s: 1, r: 0 } }, layers[1]];
ok('a moved layer is picked where it now is, not where it was', hitTest(moved, { x: 45, y: 15 }) === 0 && hitTest(moved, { x: 15, y: 15 }) === 1);
ok('nothing under an empty point', hitTest([layers[0]], { x: 90, y: 90 }) === -1);
// A title with a hole (the inside of a U): pixels alone let the click through to
// the backdrop; the title's box picks it, the backdrop's box (the whole picture) does not.
const ring = (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 && !(x >= 15 && x < 25 && y >= 15 && y < 25) ? 255 : 0);
const titled = [
    { visible: true, box: { x: 10, y: 10, w: 20, h: 20 }, t: IDENTITY, alphaAt: ring },
    { visible: true, box: { x: 0, y: 0, w: 100, h: 100 }, t: IDENTITY, alphaAt: solid(0, 0, 100, 100) },
];
ok('pixels only: a click in the hole of a letter goes to the backdrop', hitTest(titled, { x: 20, y: 20 }, { boxShare: 0 }) === 1);
ok('a click in the hole of a letter picks the title (its box is small)', hitTest(titled, { x: 20, y: 20 }, { area: 100 * 100 }) === 0);
ok('a click outside the title still reaches the backdrop', hitTest(titled, { x: 60, y: 60 }, { area: 100 * 100 }) === 1);
const lone = [{ visible: true, box: { x: 10, y: 10, w: 2, h: 2 }, t: IDENTITY, alphaAt: solid(10, 10, 2, 2) }];
ok('a click near a thin element picks it within the radius', hitTest(lone, { x: 16, y: 11 }, { radius: 6, boxShare: 0 }) === 0 && hitTest(lone, { x: 16, y: 11 }, { boxShare: 0 }) === -1);

console.log('dragging');
const pw = { x: 0, y: 0 };
ok('dragging a corner twice as far doubles the scale', near(scaleFromDrag(IDENTITY, pw, { x: 10, y: 0 }, { x: 20, y: 0 }, 1).s, 2));
ok('scale is kept above its minimum', scaleFromDrag(IDENTITY, pw, { x: 10, y: 0 }, { x: 0, y: 0 }, 1).s === 0.05);
ok('a quarter turn of the pointer turns the layer 90°', near(rotateFromDrag(IDENTITY, pw, { x: 10, y: 0 }, { x: 0, y: 10 }, 0).r, 90));
ok('Shift snaps to 15°', rotateFromDrag(IDENTITY, pw, { x: 10, y: 0 }, { x: 10, y: 3 }, 0, 15).r === 15);
ok('angles stay within -180..180', Math.abs(rotateFromDrag(IDENTITY, pw, { x: 10, y: 0 }, { x: -10, y: -1 }, 170).r) <= 180);

console.log(`layerCompose: all ${n} checks passed`);
