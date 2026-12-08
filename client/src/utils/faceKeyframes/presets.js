// Starting points for the keyframe studio: each is keyframe text written for a
// 4-second clip, stretched to the clip's length when loaded (presetText).
//
// Written from what the LTX 2.5 face cards follow (PROJECT-HISTORY 2026-12-08 c):
// the mouth, the smile, the brows and the head follow keys well; the eyelids do
// not, so no preset relies on a blink alone. Changes last at least 0.3 s.
import { parse, serialize } from './index.js';

export const BASE_SECONDS = 4;

export const PRESETS = [
    { id: 'smile', label: 'A slow, warm smile', text: `
smile: 0 0, 1.2 1, 3.2 1, 4 0.4
squint: 0 0, 1.2 0.4, 3.2 0.4, 4 0.1
brows: 0 0, 1.2 0.25, 3.2 0.25, 4 0
head_tilt: 0 0, 1.5 6, 4 3` },
    { id: 'wink', label: 'A wink and a grin', text: `
wink_l: 0.8 0, 1.3 1, 2.1 1, 2.6 0
smile: 0.6 0, 1.3 1, 2.6 1, 3.4 0.3
brow_l: 0.8 0, 1.3 -0.6, 2.1 -0.6, 2.6 0
squint: 0.8 0, 1.3 0.5, 2.6 0.5, 3.2 0
head_tilt: 0.6 0, 1.4 7, 3 7, 4 0` },
    { id: 'surprised', label: 'Surprised', text: `
brows: 0 0, 0.6 1, 3 1, 3.8 0.2
eyes: 0 0, 0.6 0.8, 3 0.8, 3.8 0
mouth_open: 0 0, 0.6 0.7, 2.6 0.6, 3.6 0.1
nod: 0 0, 0.6 -6, 3 -6, 4 0` },
    { id: 'laugh', label: 'A laugh', text: `
smile: 0 0, 0.5 1.2, 3.5 1.2, 4 0.6
mouth_open: 0 0, 0.5 0.6, 0.9 0.3, 1.3 0.7, 1.7 0.3, 2.1 0.7, 2.5 0.3, 2.9 0.6, 3.5 0.2, 4 0.1
squint: 0 0, 0.5 0.8, 3.5 0.8, 4 0.3
nod: 0 0, 0.5 -8, 0.9 -3, 1.3 -8, 1.7 -3, 2.1 -8, 2.5 -3, 3.5 -2, 4 0
head_tilt: 0 0, 1 8, 4 4` },
    { id: 'talking', label: 'Talking', text: `
mouth_open: 0 0, 0.3 0.4, 0.6 0.1, 0.9 0.5, 1.2 0.15, 1.5 0.35, 1.8 0.05, 2.1 0.45, 2.4 0.1, 2.7 0.4, 3 0.2, 3.3 0.5, 3.6 0.1, 4 0
pucker: 1.2 0, 1.5 0.4, 1.8 0, 3 0, 3.3 0.3, 3.6 0
brows: 0 0, 0.9 0.4, 1.5 0, 2.1 0.5, 2.7 0, 4 0
nod: 0 0, 0.9 4, 1.8 0, 2.7 5, 4 0` },
    { id: 'skeptical', label: 'Skeptical', text: `
brow_l: 0 0, 1 0.9, 3.2 0.9, 4 0.2
brow_r: 0 0, 1 -0.5, 3.2 -0.5, 4 0
mouth_shift: 0 0, 1.2 0.6, 3.2 0.6, 4 0.1
smile: 0 0, 1.2 -0.3, 3.2 -0.3, 4 0
head_tilt: 0 0, 1.2 -8, 3.4 -8, 4 0
look_x: 0 0, 1.2 0.5, 3.4 0.5, 4 0` },
    { id: 'look-around', label: 'Looking around', text: `
look_x: 0 0, 0.8 -1, 1.8 -1, 2.6 1, 3.4 1, 4 0
head_turn: 0 0, 1 -12, 1.9 -12, 2.8 12, 3.5 12, 4 0
brows: 0 0, 1 0.3, 3.5 0.3, 4 0` },
    { id: 'nod-yes', label: 'Nodding yes', text: `
nod: 0 0, 0.5 10, 1 -2, 1.5 10, 2 -2, 2.5 8, 3 0, 4 0
smile: 0 0, 0.8 0.5, 3.2 0.5, 4 0.3
brows: 0 0, 0.8 0.3, 3.2 0.3, 4 0` },
    { id: 'shake-no', label: 'Shaking the head no', text: `
head_turn: 0 0, 0.5 -12, 1 12, 1.5 -12, 2 12, 2.5 -8, 3 0, 4 0
frown: 0 0, 0.6 0.6, 3 0.6, 4 0
smile: 0 0, 0.6 -0.4, 3 -0.4, 4 0` },
    { id: 'angry', label: 'Angry', text: `
frown: 0 0, 0.8 1, 3.4 1, 4 0.3
brows: 0 0, 0.8 -0.7, 3.4 -0.7, 4 -0.2
sneer: 0 0, 1 0.6, 3.4 0.6, 4 0
nose: 0 0, 1 0.6, 3.4 0.6, 4 0
smile: 0 0, 0.8 -0.6, 3.4 -0.6, 4 -0.2
nod: 0 0, 0.8 6, 3.4 6, 4 0` },
    { id: 'sad', label: 'Sad', text: `
smile: 0 0, 1.2 -0.8, 3.4 -0.8, 4 -0.5
brows: 0 0, 1.2 0.3, 3.4 0.3, 4 0.2
look_y: 0 0, 1.4 0.6, 3.6 0.6, 4 0.4
nod: 0 0, 1.4 10, 3.6 10, 4 8
head_tilt: 0 0, 1.4 -5, 4 -5` },
    { id: 'disgust', label: 'Disgusted', text: `
nose: 0 0, 0.8 1, 3 1, 3.8 0.2
sneer: 0 0, 0.8 0.8, 3 0.8, 3.8 0
smile: 0 0, 0.8 -0.5, 3 -0.5, 3.8 0
squint: 0 0, 0.8 0.5, 3 0.5, 3.8 0
nod: 0 0, 0.8 -6, 3 -6, 4 0
head_turn: 0 0, 0.8 -8, 3 -8, 4 0` },
    { id: 'kiss', label: 'Blowing a kiss', text: `
pucker: 0 0, 1 1, 2.6 1, 3.2 0
eyes: 0 0, 1 -0.6, 2.6 -0.6, 3.2 0
head_tilt: 0 0, 1 9, 2.8 9, 4 2
smile: 2.6 0, 3.4 0.6, 4 0.4` },
    { id: 'thinking', label: 'Thinking', text: `
look_y: 0 0, 1 -0.8, 3 -0.8, 3.8 0
look_x: 0 0, 1 0.6, 3 0.6, 3.8 0
mouth_shift: 0 0, 1.2 0.5, 3 0.5, 3.8 0
pucker: 0 0, 1.2 0.3, 3 0.3, 3.8 0
brow_r: 0 0, 1 0.5, 3 0.5, 3.8 0
head_tilt: 0 0, 1.2 6, 3.2 6, 4 0` },
];

// The preset's text with its times stretched from 4 s to `seconds`.
export function presetText(preset, seconds = BASE_SECONDS) {
    const { model } = parse(preset.text);
    const k = seconds / BASE_SECONDS;
    return serialize({ tracks: model.tracks.map(tr => ({ ...tr, keys: tr.keys.map(key => ({ ...key, t: key.t * k })) })) });
}
