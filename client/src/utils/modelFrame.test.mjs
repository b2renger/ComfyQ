// A 3D model in a small tile came out with specks (2027-01-02): the why is in modelFrame.js.
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { drawnAt } from './modelFrame.js';

test('a tile is drawn with twice the points the screen shows, on an ordinary screen and on a dense one', () => {
    for (const screen of [1, 1.5, 2]) assert.ok(drawnAt(screen, true) >= 2 * screen);
});

test('the large view is drawn with two points for one, and never more: it is turned by hand', () => {
    for (const screen of [1, 1.5, 2, 3]) assert.strictEqual(drawnAt(screen, false), 2);
});

test('the viewer asks for it', () => {
    const viewer = readFileSync(new URL('../components/ui/ModelViewer.jsx', import.meta.url), 'utf8');
    assert.match(viewer, /setPixelRatio\(drawnAt\(/);
});
