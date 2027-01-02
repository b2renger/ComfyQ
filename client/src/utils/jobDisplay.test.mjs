// node client/src/utils/jobDisplay.test.mjs
import assert from 'node:assert/strict';
import { deriveViewLabel, exampleInputs, firstClause, getSounds, inWords, readResult } from './jobDisplay.js';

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
    assert.equal(deriveViewLabel('bench_utility_rmbg3_remove_background_1798652869968_00002_.png'), '');
    assert.equal(deriveViewLabel('bench_image_tatami_text_to_pbr_1798723658982~tatami_ao_00001.png'), 'tatami ao');
});
check('a job with one sound is unchanged', () => {
    const one = { outputs: [sound('audio/YuE2_cover_00003_.flac')] };
    assert.equal(getSounds(one).length, 1);
});
check('a preview in the temp folder is not a result', () => {
    assert.equal(getSounds({ outputs: [sound('a_00001_.flac', 'temp'), sound('b_00001_.flac')] }).length, 1);
});
check('no outputs', () => { assert.deepEqual(getSounds(null), []); assert.deepEqual(getSounds({}), []); });

// ---- which of several files is the result. The lists are those of the examples of a
// real machine, in the order ComfyUI gave them.
const out = (kind, name, more) => ({ kind, filename: `bench_1798~${name}`, type: 'output', ...more });
const stands = (outputs, viewer) => { const r = readResult({ outputs }, viewer); return `${r.type} ${(r.file?.filename || r.main[0]?.filename || '').split('~').pop()}`; };
check('a 3D model comes before its maps, whatever was saved first (UltraTex, UV)', () => {
    assert.equal(stands([out('image', 'a_00001.png'), out('image', 'b_00002.png'), out('image', 'c_00003.png'), out('model3d', 'chair_00004_.glb')]), 'model3d chair_00004_.glb');
    assert.equal(stands([out('image', 'ao_00001_.png'), out('model3d', 'mesh_uv_00001_.glb'), out('image', 'uv_layout_00001_.png')]), 'model3d mesh_uv_00001_.glb');
});
check('a film comes before its picture (words in a picture) and before its text (subtitles)', () => {
    assert.equal(stands([out('image', 'finished_picture_00001_.png'), out('video', 'words_00001_.mp4')]), 'film words_00001_.mp4');
    assert.equal(stands([out('binary', 's_00001.txt'), out('video', 's_00002_.mp4'), { kind: 'text', text: '1' }]), 'film s_00002_.mp4');
    const names = (...o) => readResult({ outputs: o }).others.map(x => x.filename.split('~').pop());
    assert.deepEqual(names(out('image', 'finished_picture_00001_.png'), out('video', 'words_00001_.mp4')), ['finished_picture_00001_.png']);
    assert.deepEqual(names(out('video', 'pair_00001_.mp4'), out('video', 'right_00002_.mp4')), ['right_00002_.mp4'], 'a second film can be saved too');
});
check('a splat, its mesh and its .ply: both viewers, and the .ply is never the one shown', () => {
    const r = readResult({ outputs: [out('model3d', 'c.ply'), out('splat', 'b.spz'), out('model3d', 'a.glb'), out('image', 'views.png')] });
    assert.deepEqual([r.type, r.mesh.filename, r.splat.filename], ['model3d', 'bench_1798~a.glb', 'bench_1798~b.spz']);
    assert.deepEqual(r.others, []);
});
check('the maps of a material: the base colour first, not the ambient occlusion', () => {
    const maps = ['ao', 'basecolor', 'height', 'normal', 'roughness'].map(m => out('image', `tatami_${m}_00001.png`));
    assert.equal(stands(maps), 'pictures tatami_basecolor_00001.png');
    assert.equal(readResult({ outputs: maps }).main.length, 5);
    assert.equal(readResult({ outputs: maps }).pictures[0].filename, maps[0].filename, 'the result window keeps the order of the job');
});
check('a mask is never the result', () => {
    assert.deepEqual(readResult({ outputs: ['boxes', 'cutout', 'matte'].map(m => out('image', `wevisone_${m}_00001_.png`)) }).main.map(o => o.filename), ['bench_1798~wevisone_cutout_00001_.png']);
    assert.equal(stands([out('image', 'mask_00001_.png'), out('image', 'matte_00001_.png')]), 'pictures mask_00001_.png');
});
check('a picture before the JSON it was made from; a text when there is nothing else', () => {
    assert.equal(stands([{ kind: 'text', text: '{}' }, out('image', 'poster_00001_.png')]), 'picture poster_00001_.png');
    assert.equal(stands([{ kind: 'text', text: 'A cat.' }]), 'text ');
    assert.equal(stands([out('image', 'pano.png'), out('binary', 'pano.exr')]), 'picture pano.png');
});
check('layers only when the card says so', () => {
    const two = [out('image', 'a.png'), out('image', 'b.png')];
    assert.equal(readResult({ outputs: two }, 'layers').type, 'layers');
    assert.equal(readResult({ outputs: two }).type, 'pictures');
});
check('a preview only when there is no kept file', () => {
    assert.equal(stands([out('image', 'p.png', { type: 'temp' }), out('image', 'k.png')]), 'picture k.png');
    assert.equal(stands([out('image', 'p.png', { type: 'temp' })]), 'picture p.png');
    assert.equal(readResult({ outputs: [] }).type, null);
});
check('whole addresses, as in Discovery', () => {
    const at = 'http://10.0.0.5:3000/images/song/a%20b~2-drums_00001.flac?x=1';
    assert.equal(deriveViewLabel(at), '2 drums');
    assert.equal(readResult({ outputs: [{ kind: 'file', filename: at }] }).type, 'file');
});
check('the title of an example is the first clause of its caption', () => {
    assert.equal(firstClause('The poster in six layers you can move: the words, the cat.'), 'The poster in six layers you can move');
    assert.equal(firstClause('Three short lines, one after the other. Press play'), 'Three short lines, one after the other');
    assert.equal(firstClause('At 1.5 m: a chair'), 'At 1.5 m');
    assert.equal(firstClause(null), '');
});
check("an example's inputs: its staged files, then its words", () => {
    const job = { prompt: 'make it red', params: { a: 'comfyq_session__0_0__chair.glb', b: 'comfyq_session__0_1__room.jpg', c: '../comfyq_x.png', n: 4 } };
    assert.deepEqual(exampleInputs(job, (v) => `/input-media/${v}`).map(i => i.kind), ['model3d', 'image', 'text']);
});
check('a prompt in a tile reads as words', () => {
    assert.deepEqual(['In <ref_image_0>, put the screen of <image2>.', '<Subject 1> says: <d>Oh</d>, as in <Video 1>', 'a < b > c', '{ "high_level_description": "Nine \\"blue\\" icons.", "style":', '{ "high_level_description": "cut h', null].map(inWords),
        ['In picture 1, put the screen of picture 2.', 'Subject 1 says: Oh, as in film 1', 'a < b > c', 'Nine "blue" icons.', '{ "high_level_description": "cut h', '']);
});
console.log(`${n} checks passed`);
