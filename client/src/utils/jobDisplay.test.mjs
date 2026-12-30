// node client/src/utils/jobDisplay.test.mjs
import assert from 'node:assert/strict';
import { deriveViewLabel, getSounds } from './jobDisplay.js';

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const sound = (filename, type = 'output') => ({ kind: 'audio', filename, type });
// ComfyUI's own order of results changes when it restarts: any order must do.
// The names are those of a real job: the job's own, then the card's (server/workers/saveNames.test.js).
const JOB = 'ana_20261230_224500_0a1b2c3d';
const stems = ['3-bass', '1-vocals', '4-other', '2-drums'];
const job = { outputs: stems.map(f => sound(`${JOB}~${f}_00001_.flac`)) };

check('the sounds come in the order of their numbers, without the number', () => {
    assert.deepEqual(getSounds(job).map(s => s.label), ['vocals', 'drums', 'bass', 'other']);
});
check('a name says what the workflow called the file, never the job', () => {
    assert.equal(deriveViewLabel(`${JOB}~tatami_roughness_00001_.png`), 'tatami roughness');
    assert.equal(deriveViewLabel('song/003_verse__audio_stem_fission_split_song~2-drums_00001.flac'), '2 drums');
    assert.equal(deriveViewLabel(`${JOB}_00002_.png`), '');
    assert.equal(deriveViewLabel('ComfyUI-close_up_00001_.png'), 'close up');
});
check('a job with one sound is unchanged', () => {
    const one = { outputs: [sound('audio/YuE2_cover_00003_.flac')] };
    assert.equal(getSounds(one).length, 1);
});
check('a preview in the temp folder is not a result', () => {
    assert.equal(getSounds({ outputs: [sound('a_00001_.flac', 'temp'), sound('b_00001_.flac')] }).length, 1);
});
check('no outputs', () => { assert.deepEqual(getSounds(null), []); assert.deepEqual(getSounds({}), []); });
console.log(`${n} checks passed`);
