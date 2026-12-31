// Unit test for the client's image upload box (run: node client/src/components/capture/uploadBox.test.mjs)
//
// The bug this pins: a card whose image param declared maxInputEdge 2048 resized
// a phone photo to 2048×1536, and the server (then capped at 1920×1080) refused
// it on every retry, since the resize gave the same size again. So: the client
// box must never exceed the server's, and every real param must land inside it.
// And the reverse: a card asking for 2048 must really get 2048 (question 10 of the
// 2026-11-05 review), while a card asking for nothing keeps 1920×1080.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { uploadBox, IMAGE_MAX_LONG, IMAGE_MAX_SHORT, IMAGE_MAX_TALL, UPLOAD_MAX_BYTES } from './uploadBox.js';
import { resizeImageFile } from '../../utils/imageResize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const require = createRequire(import.meta.url);

// 1. The client's ceiling IS the server's backstop, not a copy that can drift.
const uploads = require(path.join(repo, 'server/routes/uploads.js'));
assert.strictEqual(IMAGE_MAX_LONG, uploads.IMAGE_MAX_LONG, 'client long-edge cap must equal server/routes/uploads.js');
assert.strictEqual(IMAGE_MAX_SHORT, uploads.IMAGE_MAX_SHORT, 'client short-edge cap must equal server/routes/uploads.js');
assert.strictEqual(IMAGE_MAX_TALL, uploads.tallOf({ type: 'image', maxInputHeight: 1e9 }), 'client long-page cap must equal server/routes/uploads.js');
assert.strictEqual(UPLOAD_MAX_BYTES, uploads.UPLOAD_MAX_BYTES, 'client file-size cap must equal server/routes/uploads.js');

// An SVG is no picture to ComfyUI (Pillow cannot open one): refused here with
// what to do instead, by its type and by its name.
for (const svg of [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), new File(['<svg/>'], 'logo.svg', { type: '' })]) {
    await assert.rejects(() => resizeImageFile(svg, 1920), /SVG.*PNG/, `an SVG of type "${svg.type}" must be refused`);
}

// 2. The box for each kind of declaration.
assert.deepStrictEqual(uploadBox(undefined), { maxLong: 1920, maxShort: 1080, maxTall: 0 }, 'no maxInputEdge → the full box');
assert.deepStrictEqual(uploadBox(null), { maxLong: 1920, maxShort: 1080, maxTall: 0 });
assert.deepStrictEqual(uploadBox(1024), { maxLong: 1024, maxShort: 1024, maxTall: 0 }, 'a small cap stays a square cap');
assert.deepStrictEqual(uploadBox(1376), { maxLong: 1376, maxShort: 1376, maxTall: 0 }, 'a cap inside the ceiling is square');
assert.deepStrictEqual(uploadBox(2048), { maxLong: 2048, maxShort: 2048, maxTall: 0 }, 'a card asking for 2048 gets 2048');
assert.deepStrictEqual(uploadBox(4096), { maxLong: 2048, maxShort: 2048, maxTall: 0 }, 'a cap above the ceiling is clamped into it');
assert.deepStrictEqual(uploadBox(2048, 8192), { maxLong: 2048, maxShort: 2048, maxTall: 8192 }, 'a card that takes long pages');
assert.strictEqual(uploadBox(2048, 20000).maxTall, 8192, 'a page cap above the ceiling is clamped into it');

// 3. Run each picture through the real resizeImageFile and check what it would
// upload against the server's own rule, for the sizes a student really sends.
// Only the browser's decoder and canvas are stood in for: the decoder reports the
// photo's size, the canvas records the size resizeImageFile draws at. A copy of
// its sizing maths here would only prove that the copy agrees with itself.
let decoded = null;
let drawn = null;
globalThis.createImageBitmap = async () => ({ ...decoded, close() {} });
globalThis.document = {
    createElement: () => {
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({ drawImage() {} }),
            toBlob: (cb, type) => { drawn = [canvas.width, canvas.height]; cb(new Blob(['x'], { type })); },
        };
        return canvas;
    },
};
async function uploadedSize(w, h, { maxLong, maxShort, maxTall }) {
    decoded = { width: w, height: h };
    drawn = null;
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    const out = await resizeImageFile(file, maxLong, { maxShort, maxTall });
    if (out === file) return [w, h]; // already inside the box: sent as it is
    assert.ok(drawn, 'resizeImageFile returned a new file without drawing it');
    return drawn;
}
// The stand-ins really reach the resize: a 12 MP phone photo lands on the box.
assert.deepStrictEqual(await uploadedSize(4032, 3024, uploadBox(undefined)), [1440, 1080]);
assert.deepStrictEqual(await uploadedSize(3024, 4032, uploadBox(undefined)), [1080, 1440]);
assert.deepStrictEqual(await uploadedSize(512, 512, uploadBox(undefined)), [512, 512], 'a small picture is sent unchanged');
assert.deepStrictEqual(await uploadedSize(4032, 3024, uploadBox(2048)), [2048, 1536], 'a phone photo keeps its 2048 long edge');
assert.deepStrictEqual(await uploadedSize(3000, 3000, uploadBox(2048)), [2048, 2048], 'a square photo reaches 2048 square');
// A long page keeps its size on a card that takes one, and only there.
assert.deepStrictEqual(await uploadedSize(1440, 6000, uploadBox(2048, 8192)), [1440, 6000], 'a long page is sent as it is');
assert.deepStrictEqual(await uploadedSize(1440, 6000, uploadBox(2048)), [492, 2048], 'any other card shrinks it');
assert.deepStrictEqual(await uploadedSize(2880, 12000, uploadBox(2048, 8192)), [1966, 8192], 'a longer one is fitted');
assert.deepStrictEqual(await uploadedSize(6000, 1440, uploadBox(2048, 8192)), [2048, 492], 'a wide picture gains nothing');

const serverAccepts = ([w, h], tall = 0) => (w <= uploads.IMAGE_MAX_SHORT && h <= tall) || Math.max(w, h) <= uploads.IMAGE_MAX_LONG && Math.min(w, h) <= uploads.IMAGE_MAX_SHORT;
const photos = [[4032, 3024], [3024, 4032], [4080, 3072], [3000, 3000], [1600, 1200], [1080, 1920], [512, 512]];

// Every image/mask param the library declares, plus no declaration at all.
const edges = new Set([undefined]);
const wfDir = path.join(repo, 'workflows');
let declared = 0;
const longPages = [];
for (const id of fs.readdirSync(wfDir)) {
    if (id.startsWith('_')) continue;
    const f = path.join(wfDir, id, `${id}.meta.json`);
    if (!fs.existsSync(f)) continue;
    const meta = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const p of meta.exposedParameters || []) {
        // ComfyUI unpacks the page whole: no card that loads a model may take one.
        if (p.maxInputHeight) {
            longPages.push(p.maxInputHeight);
            assert.deepStrictEqual(meta.requirements?.models, [], `${id} takes long pages and loads a model`);
        }
        if ((p.type === 'image' || p.type === 'mask') && p.maxInputEdge != null) {
            edges.add(p.maxInputEdge);
            declared++;
        }
    }
}
assert.ok(declared > 0, 'expected the library to declare some maxInputEdge values');
for (const edge of edges) {
    for (const [w, h] of photos) {
        const out = await uploadedSize(w, h, uploadBox(edge));
        assert.ok(serverAccepts(out),
            `maxInputEdge ${edge}: a ${w}×${h} photo becomes ${out.join('×')}, which the server refuses`);
    }
}

for (const tall of new Set(longPages)) {
    for (const [w, h] of [...photos, [1440, 6000], [1170, 30000], [3000, 9000], [9000, 3000]]) {
        const out = await uploadedSize(w, h, uploadBox(2048, tall));
        assert.ok(serverAccepts(out, tall), `maxInputHeight ${tall}: a ${w}×${h} picture becomes ${out.join('×')}, which the server refuses`);
    }
}

console.log(`uploadBox: ok (${declared} declared caps, ${edges.size - 1} distinct, × ${photos.length} photo sizes)`);
