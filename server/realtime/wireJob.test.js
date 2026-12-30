// The file that stands for a job on every page. (node server/realtime/wireJob.test.js)
'use strict';
const assert = require('node:assert/strict');
const { RealtimeBus } = require('./realtimeBus');

let n = 0;
const check = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };
const face = (...outputs) => RealtimeBus.prototype._toWireJob.call({}, { id: 'j', status: 'completed', paramValues: {}, outputs }).result_filename;
const sound = (filename, type = 'output') => ({ kind: 'audio', filename, type });

// ★ ComfyUI's own order of results changes when it restarts.
check('several sounds: the first by name, whatever came first', () =>
    assert.equal(face(sound('ana_20261230_224500_0a1b2c3d~3-bass_00001_.flac'), sound('ana_20261230_224500_0a1b2c3d~1-vocals_00001_.flac'), sound('ana_20261230_224500_0a1b2c3d~2-drums_00001_.flac')), 'ana_20261230_224500_0a1b2c3d~1-vocals_00001_.flac'));
check('one sound', () => assert.equal(face(sound('a.flac')), 'a.flac'));
check('a preview only', () => assert.equal(face(sound('a.flac', 'temp')), 'a.flac'));
check('a picture comes before a sound', () => assert.equal(face(sound('a.flac'), { kind: 'image', filename: 'p.png' }), 'p.png'));
check('a film with its sound beside it keeps its place', () => assert.equal(face({ kind: 'video', filename: 'v.mp4' }, sound('a.flac')), 'v.mp4'));
check('nothing yet', () => assert.equal(face(), null));
console.log(`${n} checks passed`);
