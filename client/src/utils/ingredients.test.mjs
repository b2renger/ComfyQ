// The booking form's checklist: what is given, what is missing, and its one line.
// (node --test client/src/utils/ingredients.test.mjs)
import test from 'node:test';
import assert from 'node:assert';
import { fieldState, missingFields, stillNeeded, ingredientsLine, inSentence } from './ingredients.js';

const paramMap = {
    title: { type: 'text', label: 'Title', default: 'My film', order: 0 },
    clip: { type: 'video', label: 'Clip', required: true, order: 2 },
    words: { type: 'textarea', label: 'Words', order: 1 },
    ref: { type: 'image', label: 'Reference', required: false, order: 3 },
    useSound: { type: 'checkbox', order: 4 },
    sound: { type: 'audio', label: 'Your sound', required: false, disabledWhen: { param: 'useSound', equals: false }, order: 5 },
    size: { type: 'select', options: ['a'], order: 6 },
};
const needs = [
    { key: 'clip', kind: 'video', label: 'A clip where someone speaks', required: true },
    { key: 'words', kind: 'text', label: 'The words', required: true },
    { key: 'title', kind: 'text', label: 'A title', required: false },
];
const form = (values = {}, files = []) => ({ paramMap, needs, values: { title: 'My film', useSound: false, ...values }, hasFile: (k) => files.includes(k) });

test('a line ticks when its own field is filled, not when the card\'s example is still in it', () => {
    const at = (f) => ['clip', 'words', 'title', 'ref', 'sound'].map(k => fieldState(k, f)).join(' ');
    assert.equal(at(form()), 'missing missing example optional off');
    assert.equal(at(form({ words: '  ', title: '' })), 'missing missing optional optional off');
    assert.equal(at(form({ words: 'Open day', title: 'Workshops', useSound: true }, ['clip', 'ref'])), 'given given given given missing');
});

test('what the booking waits for, in the checklist\'s order, then the rest', () => {
    assert.deepEqual(missingFields(form({ useSound: true })).map(m => m.key), ['clip', 'words', 'sound']);
    assert.equal(stillNeeded(missingFields(form())), 'Still needed: a clip where someone speaks and 1 more');
    assert.equal(stillNeeded(missingFields(form({}, ['clip']))), 'Still needed: the words');
    assert.deepEqual(missingFields(form({ words: 'x' }, ['clip'])), []);
    // A machine that says nothing of the card's ingredients still refuses a missing file.
    assert.deepEqual(missingFields({ ...form(), needs: undefined }), [{ key: 'clip', label: 'Clip', media: true }]);
});

test('one line: the names a card gives them, or the kinds', () => {
    const gets = [{ kind: 'video', label: 'The clip with its subtitles' }];
    assert.deepEqual(ingredientsLine({ needs, does: 'Listens.', gets }), {
        give: 'a clip where someone speaks, the words (if you want: a title)', get: 'the clip with its subtitles',
    });
    const pic = (required) => ({ kind: 'image', label: 'Picture', required });
    const two = [{ kind: 'model3d', label: 'A 3D model' }, { kind: 'model3d', label: 'A 3D model' }];
    assert.deepEqual(ingredientsLine({ needs: [pic(true), pic(true), { kind: 'text', required: true }, pic(false)], does: null, gets: two }),
        { give: '2 pictures, a prompt (if you want: a picture)', get: 'a 3D model' });
    assert.equal(ingredientsLine({ needs: [pic(false)], does: null, gets }).give, 'only what you want: a picture');
    assert.equal(inSentence('GLB file'), 'GLB file');
});
