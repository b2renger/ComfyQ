// node client/src/utils/viewerSlots.test.mjs
import assert from 'node:assert/strict';
import { makeSlots } from './viewerSlots.js';

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const viewer = (name, bare = false) => ({ name, bare, hot: false, live: false, set(v) { this.live = v; } });
const names = (slots) => [...slots.live].map(s => s.name).join('');
const full = (bare = false) => {                       // two places, both taken and drawn
    const slots = makeSlots(2), a = viewer('a', bare), b = viewer('b', bare);
    slots.join(a); slots.settled(a); slots.join(b); slots.settled(b);
    return { slots, a, b };
};

check('they load one after another', () => {
    const slots = makeSlots(3), [a, b] = [viewer('a'), viewer('b')];
    slots.join(a); slots.join(b);
    assert.equal(names(slots), 'a');
    slots.settled(a);
    assert.equal(names(slots), 'ab');
});
check('a full grid makes the next one wait, and a place left is taken', () => {
    const { slots, a } = full(), c = viewer('c');
    slots.join(c);
    assert.equal(names(slots), 'ab');
    slots.leave(a);
    assert.equal(names(slots), 'bc');
});
check('the one under the pointer comes at once, in the place of the oldest', () => {
    const { slots, a } = full(), c = viewer('c');
    slots.join(c); slots.point(c, true);
    assert.equal(names(slots), 'bc');
    assert.equal(a.live, false);
});
check('the one under the pointer is never the one that goes', () => {
    const { slots, a } = full(), c = viewer('c', true);
    slots.point(a, true); slots.join(c);
    assert.equal(names(slots), 'ac');
});
check('a model without a picture takes the place of one that has left its own', () => {
    const { slots } = full(true), c = viewer('c', true), d = viewer('d');
    slots.join(c);
    assert.equal(names(slots), 'bc');
    slots.settled(c); slots.join(d);
    assert.equal(names(slots), 'bc', 'one that has a picture can wait');
});
check('one that fails or goes away while it loads does not stop the others', () => {
    const slots = makeSlots(2), [a, b] = [viewer('a'), viewer('b')];
    slots.join(a); slots.join(b); slots.leave(a);
    assert.equal(names(slots), 'b');
});
check('never more than the places there are', () => {
    const slots = makeSlots(3), all = Array.from({ length: 12 }, (_, i) => viewer(String(i), i % 2 === 0));
    for (const s of all) { slots.join(s); assert.ok(slots.live.size <= 3); }
    for (const s of all) { slots.point(s, true); slots.point(s, false); slots.settled(s); assert.ok(slots.live.size <= 3); }
});
console.log(`${n} checks passed`);
