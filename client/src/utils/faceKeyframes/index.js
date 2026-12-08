// Face keyframes: the text the ComfyUI-Face-Keyframes node reads, as an editable
// model for the studio (KeyframeStudio.jsx).
//
//   smile: 0s 0, 1s 1 linear, 3s 1, 3.8s 0
//
// ★ The node (keyframes.py) is the authority. This file mirrors its parsing and
// its sampling; faceKeyframes.test.mjs checks both against cases the node itself
// sampled (spec.js, written by the pack's export_spec.py). Change the node first,
// regenerate spec.js, then this file.
import SPEC from './spec.js';

export { SPEC };
export const EASES = SPEC.eases;                    // smooth, linear, hold, ease_in, ease_out
export const OUTPUTS = SPEC.outputs;
export const ALIASES = SPEC.aliases;                // name -> [[output, sign], ...]
export const CONTROL_INFO = Object.fromEntries(SPEC.controls.map(c => [c.name, c]));

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)`;
const KEY = new RegExp(String.raw`^\s*(${NUM})\s*(s|sec|f|fr)?\s*(?:=|\s)\s*(${NUM})(?:\s+([a-z_]+))?\s*$`, 'i');

// -> { model: { tracks: [{ control, keys: [{ t, v, ease }] }] }, error: { line, message } | null }
// t is in seconds; frames ("36f") are converted with `fps`. Comments are dropped.
export function parse(text, fps = 24) {
    const tracks = [];
    const lines = String(text ?? '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const ln = i + 1;
        const line = lines[i].split('#', 1)[0].trim();
        if (!line) continue;
        const colon = line.indexOf(':');
        if (colon < 0) return fail(ln, `expected "control: time value, …"`, tracks);
        const control = line.slice(0, colon).trim().toLowerCase().replace(/[ -]/g, '_');
        if (!ALIASES[control]) return fail(ln, `unknown control "${control}"`, tracks);
        const keys = [];
        for (const part of line.slice(colon + 1).split(',').filter(p => p.trim())) {
            const m = KEY.exec(part);
            if (!m) return fail(ln, `cannot read the key "${part.trim()}" (write "1.5s 0.8", "36f 0.8" or "1.5s 0.8 linear")`, tracks);
            const t = parseFloat(m[1]), unit = (m[2] || 's').toLowerCase(), v = parseFloat(m[3]);
            const ease = (m[4] || '').toLowerCase() || null;
            if (ease && !EASES.includes(ease)) return fail(ln, `unknown ease "${ease}"; valid: ${EASES.join(', ')}`, tracks);
            keys.push({ t: unit.startsWith('f') ? t / fps : t, v, ease, _frame: unit.startsWith('f') ? t : t * fps });
        }
        if (!keys.length) return fail(ln, `${control} has no keys`, tracks);
        keys.sort((a, b) => a._frame - b._frame);
        tracks.push({ control, keys: keys.map(({ t, v, ease }) => ({ t, v, ease })) });
    }
    return { model: { tracks }, error: null };
}
function fail(line, message, tracks) { return { model: { tracks }, error: { line, message } }; }

// Two decimals for everything the studio writes (owner, 2026-12-08: what the
// timeline shows is what the job receives). A key typed in frames, 10f at 24 fps,
// becomes 0.42 s: a hundredth of a second is finer than a frame.
export const r2 = x => { const v = Math.round(x * 100) / 100; return Object.is(v, -0) ? 0 : v; };
// Canonical text: one line per track, seconds with "s", times and values to 2 decimals (r2).
export function serialize(model) {
    return (model?.tracks || [])
        .filter(tr => tr.keys.length)
        .map(tr => `${tr.control}: ` + [...tr.keys].sort((a, b) => a.t - b.t)
            .map(k => `${r2(k.t)}s ${r2(k.v)}${k.ease ? ' ' + k.ease : ''}`).join(', '))
        .join('\n');
}

function easeU(u, ease) {
    if (ease === 'hold') return 0;
    if (ease === 'smooth') return u * u * (3 - 2 * u);
    if (ease === 'ease_in') return u * u;
    if (ease === 'ease_out') return 1 - (1 - u) * (1 - u);
    return u;
}

// One track's value at frame x (frames, not seconds), as the node samples it.
export function valueAt(keys, x, fps, ease = 'smooth') {
    if (!keys.length) return 0;
    const ks = [...keys].map(k => ({ ...k, f: k.t * fps })).sort((a, b) => a.f - b.f);
    if (ks.length === 1 || x <= ks[0].f) return ks[0].v;
    const last = ks[ks.length - 1];
    if (x >= last.f) return last.v;
    let j = 0;
    while (j + 1 < ks.length && ks[j + 1].f <= x) j++;          // = searchsorted(side='right') - 1
    const span = ks[j + 1].f - ks[j].f;
    const u = span <= 0 ? 0 : (x - ks[j].f) / span;
    return ks[j].v + (ks[j + 1].v - ks[j].v) * easeU(u, ks[j].ease || ease);
}

// -> { [output]: number[] } for the outputs any track drives (the node's build()).
export function sample(model, frames, fps = 24, ease = 'smooth') {
    const n = Math.max(1, Math.floor(frames));
    const out = {};
    for (const tr of model?.tracks || []) {
        const curve = Array.from({ length: n }, (_, i) => valueAt(tr.keys, i, fps, ease));
        for (const [o, sign] of ALIASES[tr.control]) {
            const acc = out[o] || (out[o] = new Array(n).fill(0));
            for (let i = 0; i < n; i++) acc[i] += sign * curve[i];
        }
    }
    return out;
}

// The face/head state at time t (seconds): every output, 0 where nothing drives it.
export function stateAt(model, t, fps = 24, ease = 'smooth') {
    const s = Object.fromEntries(OUTPUTS.map(o => [o, 0]));
    for (const tr of model?.tracks || []) {
        const v = valueAt(tr.keys, t * fps, fps, ease);
        for (const [o, sign] of ALIASES[tr.control]) s[o] += sign * v;
    }
    return s;
}

// Range of a track's value: the widest range among the outputs it drives.
export function rangeOf(control) {
    const outs = ALIASES[control] || [];
    const r = Math.max(...outs.map(([o]) => CONTROL_INFO[o]?.range ?? 1.5));
    const lowZero = outs.every(([o]) => ['eye_squint', 'mouth_open', 'nose_scrunch'].includes(o));
    return lowZero ? { min: 0, max: r } : { min: -r, max: r };
}

// The names the studio offers when adding a track: friendly name first, then what it drives.
export const STUDIO_CONTROLS = [
    { group: 'Mouth', items: [['smile', 'Smile (+) / frown (−)'], ['mouth_open', 'Open the mouth (jaw)'], ['pucker', 'Pucker'], ['mouth_shift', 'Mouth to one side'], ['sneer', 'Sneer']] },
    { group: 'Eyes', items: [['blink', 'Blink (1 = closed)'], ['wink_l', 'Wink, subject\'s left eye'], ['wink_r', 'Wink, subject\'s right eye'], ['eyes', 'Eyes open (−1 closed, +1 wide)'], ['squint', 'Squint'], ['look_x', 'Look left (−) / right (+)'], ['look_y', 'Look up (−) / down (+)']] },
    { group: 'Brows and nose', items: [['brows', 'Both brows up (+) / down (−)'], ['brow_l', 'Left brow'], ['brow_r', 'Right brow'], ['frown', 'Frown between the brows'], ['brow_wave', 'Wave across the brows'], ['nose', 'Scrunch the nose'], ['ears', 'Wiggle the ears']] },
    { group: 'Head', items: [['head_turn', 'Turn (degrees)'], ['nod', 'Nod, + = chin down (degrees)'], ['head_tilt', 'Tilt (degrees)'], ['head_x', 'Sway sideways'], ['head_y', 'Bob up and down']] },
];
export const STUDIO_LABEL = Object.fromEntries(STUDIO_CONTROLS.flatMap(g => g.items));
