// What a card says a person must give, and what comes out (cardIngredients.js).
// (node --test server/workflows/cardIngredients.test.js)
const test = require('node:test');
const assert = require('node:assert');
const { ingredientsOf } = require('./cardIngredients');

const P = (key, type, label, more = {}) => ({ key, nodeId: '1', field: key, type, label, ...more });
const card = (exposedParameters, meta = {}) => ({ id: 'w', meta, effective: { exposedParameters }, paths: {}, summary: {} });
const keys = (e) => ingredientsOf(e).needs.map(n => `${n.key}${n.required ? '*' : ''}`).join(' ');

test('worked out from the fields: the files and the words, not the settings', () => {
    const e = card([
        P('seconds', 'number', 'Length', { default: 5 }),
        P('colour', 'text', 'Colour', { default: '#ff0000' }),
        P('ref', 'image', 'Style picture (optional)', { required: false }),
        P('source', 'video', 'Your clip (mp4 or mov)', { required: true }),
        P('prompt', 'textarea', 'Prompt', { default: 'A cat', required: true }),
    ]);
    assert.equal(keys(e), 'source* prompt* ref');
    const { needs, does } = ingredientsOf(e);
    assert.deepEqual(needs[0], { key: 'source', kind: 'video', label: 'Your clip', hint: 'mp4 or mov', required: true });
    assert.equal(needs[2].label, 'Style picture', '"optional" is said beside the name, not in it');
    assert.equal(does, null);
});

test('words are needed when the card says so, and only then', () => {
    assert.equal(keys(card([P('prompt', 'textarea', 'Prompt', { required: true }), P('subject', 'text', 'Subject', { required: true })])), 'prompt* subject*');
    assert.equal(keys(card([P('prompt', 'textarea', 'Prompt', { default: 'A cat', required: false })])), 'prompt');
});

test('the card\'s own block says it better, and is the whole list', () => {
    const e = card([
        P('table', 'textarea', 'Table', { required: true }), P('prompt', 'textarea', 'Title'), P('source', 'text', 'Source line'),
    ], { ingredients: {
        needs: { prompt: { label: 'A title', required: false }, table: { kind: 'table', label: 'A table of names and numbers', hint: 'Paste it' } },
        does: 'Draws the chart.', gets: [{ kind: 'video', label: 'A film of the chart' }],
    } });
    assert.deepEqual(ingredientsOf(e), {
        needs: [
            { key: 'table', kind: 'table', label: 'A table of names and numbers', hint: 'Paste it', required: true },
            { key: 'prompt', kind: 'text', label: 'A title', hint: '', required: false },
        ],
        does: 'Draws the chart.', gets: [{ kind: 'video', label: 'A film of the chart' }],
    });
});

test('a card the library cannot read says nothing', () => {
    assert.equal(ingredientsOf(null), null);
    assert.equal(ingredientsOf({ id: 'w', unavailable: true, reason: 'x' }), null);
});
