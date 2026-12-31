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
// ★ The 3D shot saves its film and the film's first frame: the pages showed the
// still picture, and the owner read it as "did not produce a film" (2026-12-31).
check('a film comes before a picture saved beside it', () => assert.equal(face({ kind: 'image', filename: 'first.png' }, { kind: 'video', filename: 'v.mp4' }), 'v.mp4'));
check('a film in the temp folder does not', () => assert.equal(face({ kind: 'video', filename: 't.mp4', type: 'temp' }, { kind: 'image', filename: 'p.png' }), 'p.png'));
check('a 3D result keeps its picture, whatever film is beside it', () => assert.equal(face({ kind: 'splat', filename: 's.spz' }, { kind: 'video', filename: 'v.mp4' }, { kind: 'image', filename: 'p.png' }), 'p.png'));
// ★ The 3D shot saves its film and the film's first frame: the pages showed the
// still picture, and the owner read it as "did not produce a film" (2026-12-31).
check('a film comes before a picture saved beside it', () => assert.equal(face({ kind: 'image', filename: 'first.png' }, { kind: 'video', filename: 'v.mp4' }), 'v.mp4'));
check('a film in the temp folder does not', () => assert.equal(face({ kind: 'video', filename: 't.mp4', type: 'temp' }, { kind: 'image', filename: 'p.png' }), 'p.png'));
check('a 3D result keeps its picture, whatever film is beside it', () => assert.equal(face({ kind: 'model3d', filename: 's.spz' }, { kind: 'video', filename: 'v.mp4' }, { kind: 'image', filename: 'p.png' }), 'p.png'));
check('nothing yet', () => assert.equal(face(), null));
console.log(`${n} checks passed`);
