// The name each result of a job is saved under. (node server/workers/saveNames.test.js)
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LocalComfyUIWorker } = require('./localComfyUIWorker');

let n = 0;
const check = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };
const JOB = 'ana_20261230_224500_0a1b2c3d';
const names = graph => Object.values(LocalComfyUIWorker.prototype._materializeWorkflow.call({}, graph, { paramValues: {}, exposedParameters: [], inputs: [], filenamePrefix: JOB }))
    .filter(x => x.inputs && 'filename_prefix' in x.inputs).map(x => x.inputs.filename_prefix).sort();
const save = filename_prefix => ({ class_type: 'SaveImage', inputs: { filename_prefix } });
const card = id => JSON.parse(fs.readFileSync(path.join(__dirname, '../../workflows', id, id + '.api.json'), 'utf8'));

check('one result has the job\'s name', () => assert.deepEqual(names({ 1: save('ComfyUI') }), [JOB]));
check('several results of one name too: ComfyUI numbers them', () => assert.deepEqual(names({ 1: save('3d/x'), 2: save('3d/x') }), [JOB, JOB]));
check('several names stay, each after the job\'s', () => assert.deepEqual(names({ 1: save('a/one'), 2: save('b\\two %date%') }), [`${JOB}~one`, `${JOB}~two_date_`]));
check('a prefix that comes from another node is replaced', () => assert.deepEqual(names({ 1: save(['7', 0]), 2: save('two') }), [JOB, `${JOB}~two`]));
check('the four parts of a song', () => assert.deepEqual(names(card('audio_stem_fission_split_song')), ['1-vocals', '2-drums', '3-bass', '4-other'].map(s => `${JOB}~${s}`)));
console.log(`${n} checks passed`);
