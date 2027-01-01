// The marks in a card's explanation. (node --test client/src/utils/marks.test.mjs)
import test from 'node:test';
import assert from 'node:assert';
import { marks } from './marks.js';

test('bold, a card name and code are read, and nothing else is', () => {
    const say = (t) => marks(t).map(p => (p.as ? `<${p.as}>${p.text}</>` : p.text)).join('');
    assert.equal(say('**The words.** 1 to 4 lines.\n\n**Time.** `gap: 4`, then *Edit a picture · FLUX.3*.'), '<strong>The words.</> 1 to 4 lines.\n\n<strong>Time.</> <code>gap: 4</>, then <em>Edit a picture · FLUX.3</>.');
    for (const plain of ['2 * 3 * 4 = 24', 'a *', '**', '* one\n* two', '']) assert.equal(say(plain), plain);
    assert.deepEqual(marks(undefined), []);
});
