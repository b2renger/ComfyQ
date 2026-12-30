// The batch editor's table model (node client/src/utils/batchTable.test.mjs).
import assert from 'assert';
import { readText, parseCsv, tableFromCsv, csvFromRows, columnsFor, parseRef, formatRef, sourceRows, freeId } from './batchTable.js';

let passed = 0;
const test = (name, fn) => {
    try { fn(); passed++; } catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
};

test('a table survives a round trip: quotes, commas, line breaks, accents', () => {
    const text = 'id,workflow,prompt,image,steps_107,notes\r\nhero,moss,"one, two ""three""\nand a line",,30,\r\nlook,klein,"Éclairage doux",hero#2,,keep\r\n';
    const { rows } = tableFromCsv(text);
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].cells.prompt, 'one, two "three"\nand a line');
    const again = tableFromCsv(csvFromRows(rows)).rows;
    assert.deepStrictEqual(again.map(r => r.cells), rows.map(r => r.cells));
});
test('a French spreadsheet: semicolons and a byte-order mark', () => {
    const { rows } = tableFromCsv('﻿id;workflow;prompt\nhero;moss;un, deux\n');
    assert.deepStrictEqual(rows[0].cells, { id: 'hero', workflow: 'moss', prompt: 'un, deux' });
});
test('comment and empty rows are not rows; an unclosed quote is refused', () => {
    const { rows, comments } = tableFromCsv('id,workflow\n# a note\n,\nhero,moss\n');
    assert.strictEqual(rows.length, 1);
    assert.deepStrictEqual(comments, ['# a note']);
    assert.throws(() => parseCsv('a,b\n"open,x\n'), /Row 2/);
});
test('the note of a table is written back, once', () => {
    const text = 'id,workflow\r\n"# Poses, and light",\r\nhero,moss\r\n';
    const { rows, comments } = tableFromCsv(text);
    const saved = csvFromRows(rows, comments);
    assert.strictEqual(saved, 'id,workflow\r\n"# Poses, and light"\r\nhero,moss\r\n');
    assert.deepStrictEqual(tableFromCsv(saved).comments, comments);
});
test('a file in the Windows alphabet keeps its accents, and what is exported says it is UTF-8', () => {
    const bytes = Uint8Array.from([...'id;prompt\nh;caf\u00e9'].map(c => c.charCodeAt(0)));
    assert.strictEqual(readText(bytes.buffer), 'id;prompt\nh;caf\u00e9');
    assert.strictEqual(readText(new TextEncoder().encode('caf\u00e9').buffer), 'caf\u00e9');
});
test('a column somebody filled and did not name is counted', () => {
    assert.strictEqual(tableFromCsv('id,workflow,\nhero,moss,30\n').unnamed, 1);
    assert.strictEqual(tableFromCsv('id,workflow,\nhero,moss,\n').unnamed, 0);
});
test('the suite columns keep their names, whatever case the file used', () => {
    const { rows } = tableFromCsv('ID,Workflow,KEEPRUNTIME,Stage,caption\nx,moss,yes,1 — Pictures,a door\n');
    assert.deepStrictEqual(rows[0].cells, { id: 'x', workflow: 'moss', keepRuntime: 'yes', stage: '1 — Pictures', caption: 'a door' });
    assert.deepStrictEqual(columnsFor(rows), ['id', 'workflow', 'stage', 'caption', 'keepRuntime']);
});
test('columns: lead, inputs in type order, settings as first seen, tail; empty ones dropped', () => {
    const rows = [
        { cells: { workflow: 'a', id: 'x', notes: 'n', image2: 'y', steps_1: '3', image: 'file:a.png' } },
        { cells: { workflow: 'b', id: 'y', video: 'x', cfg_2: '1', prompt: 'p', seed: '' } },
    ];
    assert.deepStrictEqual(columnsFor(rows), ['id', 'workflow', 'prompt', 'image', 'image2', 'video', 'steps_1', 'cfg_2', 'notes']);
});
test('input cells read and written back unchanged', () => {
    for (const v of ['', 'hero', 'hero#2', 'hero.3', 'hero.3#2', 'file:shots/a.png', 'folder:Keyframes/', 'job:3f2a9c1e#2',
        'empty', '3d_x@v1#2', 'file:clip.mp4 | frame(0) | crop(0, 0.16, 1, 0.91)', 'folder:Keyframes/ | scale(0.5)']) {
        assert.strictEqual(formatRef(parseRef(v)), v, v);
    }
    assert.deepStrictEqual(parseRef('file:a.png | scale(0.3) | jpeg(40)'), { type: 'file', path: 'a.png', steps: 'scale(0.3) | jpeg(40)' });
    assert.strictEqual(parseRef('hero | scale(0.5)').type, 'raw', 'steps on a row result are kept as typed, for the server to explain');
    assert.deepStrictEqual(parseRef('hero.3#2'), { type: 'row', row: 'hero', copy: 3, output: 2 });
    assert.deepStrictEqual(parseRef('12 bad'), { type: 'raw', raw: '12 bad' }, 'kept as typed for the server to explain');
    assert.strictEqual(formatRef({ type: 'row', row: 'hero', copy: null, output: 1 }), 'hero');
});
test('a row can take its file from rows whose card makes that kind, not from itself', () => {
    const cards = [{ id: 't2i', produces: 'image' }, { id: 'i2v', produces: 'video' }];
    const rows = [
        { uid: 'a', cells: { id: 'hero', workflow: 't2i' } },
        { uid: 'b', cells: { id: 'move', workflow: 'i2v' } },
        { uid: 'c', cells: { id: 'later', workflow: 't2i' } },
    ];
    assert.deepStrictEqual(sourceRows(rows, cards, 'a', 'image').map(r => r.cells.id), ['later']);
    assert.deepStrictEqual(sourceRows(rows, cards, 'b', 'image').map(r => r.cells.id), ['hero', 'later']);
    // A card that saves a film and a 3D model gives either.
    const idol = [...cards, { id: 'idol', produces: 'video', makes: ['video', 'model3d'] }];
    const made = [{ uid: 'd', cells: { id: 'body', workflow: 'idol' } }];
    assert.deepStrictEqual(['video', 'model3d', 'image'].map(k => sourceRows(made, idol, 'x', k).length), [1, 1, 0]);
});
test('a free id', () => {
    const rows = [{ cells: { id: 'row1' } }, { cells: { id: 'hero' } }];
    assert.strictEqual(freeId(rows), 'row2');
    assert.strictEqual(freeId(rows, 'hero'), 'hero2');
    assert.strictEqual(freeId(rows, 'move'), 'move');
});

console.log(`batchTable: ${passed} ok${process.exitCode ? ', with failures' : ''}`);
