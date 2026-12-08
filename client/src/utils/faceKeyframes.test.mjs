// node client/src/utils/faceKeyframes.test.mjs
// The studio's parser and sampler against curves the ComfyUI node itself produced
// (spec.js, from ComfyUI-Face-Keyframes/export_spec.py).
import assert from 'node:assert/strict';
import { SPEC, parse, serialize, sample, stateAt, rangeOf, STUDIO_CONTROLS, ALIASES } from './faceKeyframes/index.js';
import { PRESETS, presetText } from './faceKeyframes/presets.js';

let n = 0;
const ok = (what, cond) => { assert.ok(cond, what); n++; console.log('  ok ', what); };

console.log('same curves as the node');
for (const c of SPEC.cases) {
    const { model, error } = parse(c.text, c.fps);
    ok(`parses: ${c.text.split('\n')[0]}`, !error);
    const got = sample(model, c.frames, c.fps, c.ease);
    const outs = Object.keys(c.curves);
    ok(`  drives the same outputs (${outs.join(', ')})`, JSON.stringify(Object.keys(got).sort()) === JSON.stringify(outs.sort()));
    let worst = 0;
    for (const o of outs) for (let i = 0; i < c.frames; i++) worst = Math.max(worst, Math.abs(got[o][i] - c.curves[o][i]));
    ok(`  every frame within 1e-9 (worst ${worst.toExponential(1)})`, worst < 1e-9);
    // The studio writes times and values to 2 decimals (owner, 2026-12-08).
    const text = serialize(model);
    ok('  every number written has at most 2 decimals', !/\d\.\d{3,}/.test(text));
    ok('  writing it again gives the same text', serialize(parse(text, c.fps).model) === text);
    const back = parse(text, c.fps).model;
    if (!/\d+f\b/.test(c.text)) {
        // keys typed in seconds with 2 decimals or fewer: nothing moves
        const again = sample(back, c.frames, c.fps, c.ease);
        let w2 = 0;
        for (const o of outs) for (let i = 0; i < c.frames; i++) w2 = Math.max(w2, Math.abs(again[o][i] - c.curves[o][i]));
        ok(`  serialize -> parse keeps the curves (worst ${w2.toExponential(1)})`, w2 < 1e-9);
    } else {
        // keys typed in frames land on the nearest hundredth of a second
        const moved = Math.max(...model.tracks.flatMap((tr, i) => tr.keys.map((k, j) => Math.abs(k.t - back.tracks[i].keys[j].t))));
        ok(`  frame-typed keys move by at most 0.005 s (moved ${moved.toFixed(4)} s)`, moved <= 0.005 + 1e-12);
    }
}

console.log('errors carry the line, as the node does');
for (const [text, line, words] of [['smile: 0 0\ngrin: 0 1', 2, 'unknown control'], ['smile 0 1', 1, 'expected'], ['smile: soon 1', 1, 'cannot read'], ['smile:', 1, 'no keys'], ['smile: 0 0 bounce', 1, 'unknown ease']]) {
    const { error } = parse(text);
    ok(`${JSON.stringify(text)} -> line ${line}, "${words}"`, error && error.line === line && error.message.includes(words));
}

console.log('state and ranges');
const { model } = parse('blink: 0 0, 1 1\nhead_turn: 0 0, 1 20');
const s = stateAt(model, 1);
ok('blink 1 closes both eyes (eye_open -1)', s.eye_l_open === -1 && s.eye_r_open === -1);
ok('head turn 20 degrees', s.yaw_deg === 20);
ok('mouth_open range starts at 0', rangeOf('mouth_open').min === 0);
ok('head_turn range is ±55 degrees', rangeOf('head_turn').max === 55);
ok('every studio control is a name the node knows', STUDIO_CONTROLS.every(g => g.items.every(([name]) => ALIASES[name])));

console.log('presets');
for (const p of PRESETS) {
    const text = presetText(p, 4);
    const { error, model: m } = parse(text);
    ok(`"${p.label}" parses`, !error);
    ok(`  every key inside 0..4 s`, m.tracks.every(tr => tr.keys.every(k => k.t >= 0 && k.t <= 4 + 1e-9)));
    ok(`  every value inside its control's range`, m.tracks.every(tr => tr.keys.every(k => k.v >= rangeOf(tr.control).min - 1e-9 && k.v <= rangeOf(tr.control).max + 1e-9)));
}
const stretched = parse(presetText(PRESETS[0], 8)).model;
ok('a preset stretches to the clip length', Math.max(...stretched.tracks.flatMap(tr => tr.keys.map(k => k.t))) > 4);

console.log(`faceKeyframes: all ${n} checks passed`);
