// node client/src/utils/librarySort.test.mjs
import assert from 'assert';
import { sortCards, addedWithin, addedLabel } from './librarySort.js';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
const DAY = 86400000;
const NOW = Date.parse('2026-12-16T12:00:00Z');
const card = (id, name, daysAgo, from = 'git') => ({
    id, name, added: daysAgo == null ? null : { at: new Date(NOW - daysAgo * DAY).toISOString(), from },
});
const CARDS = [card('b', 'Beta', 40), card('a', 'alpha 10', 2, 'file'), card('c', 'alpha 9', 2), card('u', 'Undated', null), card('z', 'Zeta', 400)];
const ids = (l) => l.map(c => c.id).join(',');

console.log('librarySort');
check('name order is case-insensitive and natural (9 before 10)', () => {
    assert.strictEqual(ids(sortCards(CARDS, 'name')), 'c,a,b,u,z');
});
check('newest first; a tie falls back to the name; an undated card goes last', () => {
    assert.strictEqual(ids(sortCards(CARDS, 'newest')), 'c,a,b,z,u');
});
check('oldest first keeps the undated card last too', () => {
    assert.strictEqual(ids(sortCards(CARDS, 'oldest')), 'z,b,c,a,u');
});
check('sorting does not reorder the array it was given', () => {
    const copy = [...CARDS];
    sortCards(CARDS, 'newest');
    assert.deepStrictEqual(CARDS, copy);
});
check('"added in the last N days" keeps the dated cards inside it, never an undated one', () => {
    assert.strictEqual(ids(CARDS.filter(c => addedWithin(c, 30, NOW))), 'a,c');
    assert.strictEqual(ids(CARDS.filter(c => addedWithin(c, 90, NOW))), 'b,a,c');
    assert.strictEqual(CARDS.filter(c => addedWithin(c, 0, NOW)).length, CARDS.length);
});
check('the label says whether the date is a commit or a file date', () => {
    assert.match(addedLabel(CARDS[0]).title, /commit/);
    assert.match(addedLabel(CARDS[1]).title, /Not committed yet/);
    assert.strictEqual(addedLabel(CARDS[3]), null);
});
console.log(`${passed} passed`);
