// Job ingredients — what the "Download ingredients (.zip)" button returns.
//
// Drives the real /jobs/:id/ingredients.zip route over HTTP against a throwaway
// ComfyUI folder, and reads the zip back byte for byte.
//
// Run with:  node server/storage/ingredientsStore.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const ingredients = require('./ingredientsStore');
const { makeRouter } = require('../routes/jobs');

let fails = 0;
async function test(name, fn) {
    try { await fn(); console.log(`  ok   ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); fails++; }
}

// A zip's entries, read from its central directory (archiver writes sizes there
// even when it streams, so local headers may carry zeros).
function unzip(buf) {
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.ok(eocd >= 0, 'not a zip');
    const count = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    const out = new Map();
    for (let i = 0; i < count; i++) {
        const method = buf.readUInt16LE(off + 10);
        const csize = buf.readUInt32LE(off + 20);
        const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
        const lho = buf.readUInt32LE(off + 42);
        const name = buf.subarray(off + 46, off + 46 + nlen).toString('utf8');
        const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
        const data = buf.subarray(start, start + csize);
        if (!name.endsWith('/')) out.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
        off += 46 + nlen + xlen + clen;
    }
    return out;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-ingredients-'));
const comfyConfig = { root_path: root };
const input = path.join(root, 'input');
fs.mkdirSync(input);
const put = (name, body) => fs.writeFileSync(path.join(input, name), body);
put('comfyq_session__1_2__Woman.png', 'PNG-woman');
put('comfyq_session__1_3__clip.mp4', 'MP4-clip');
put('comfyq_session__1_4__Woman.png', 'PNG-other-woman');
// A painted mask: the colour under the transparent pixel is the original picture.
const { encode, RGBA, decodeRgba } = require('../media/maskPng');
put('comfyq_session__1_5__mask-base.png', encode(2, 1, RGBA, Buffer.from([10, 20, 30, 255, 200, 100, 50, 0])));
// A file outside the input folder that a crafted value would try to reach.
fs.writeFileSync(path.join(root, 'config.json'), 'SECRET');

const jobs = {
    // A showcase example: seeded, never ran through the executor, so no snapshot.
    example: {
        id: 'example-0001', userId: 'examples', workflowId: 'video_x', createdBy: 'library-sweep',
        batchLabel: 'The picture becomes the first frame.', prompt: 'a woman walks',
        paramValues: { image: 'comfyq_session__1_2__Woman.png', video: 'comfyq_session__1_3__clip.mp4', prompt: 'a woman walks', seed: 42 },
    },
    gone: {
        id: 'gone-0001', userId: 'ana', workflowId: 'image_x',
        paramValues: { image: 'comfyq_session__9_9__Gone.png', ref: 'comfyq_session__1_2__Woman.png' },
    },
    noMedia: { id: 'nomedia-0001', userId: 'ana', workflowId: 'image_t2i', paramValues: { prompt: 'a lighthouse', seed: 7 } },
    escape: { id: 'escape-0001', userId: 'ana', workflowId: 'image_x', paramValues: { image: 'comfyq_/../../config.json' } },
    sameName: {
        id: 'same-0001', userId: 'ana', workflowId: 'image_x',
        paramValues: { a: 'comfyq_session__1_2__Woman.png', b: 'comfyq_session__1_4__Woman.png' },
    },
    masked: { id: 'mask-0001', userId: 'ana', workflowId: 'image_inpaint', paramValues: { base: 'comfyq_session__1_5__mask-base.png', other: 'comfyq_session__1_3__clip.mp4' } },
    filled: {
        id: 'filled-0001', userId: 'examples', workflowId: 'image_form', createdBy: 'library-sweep',
        paramValues: { seed_7: 42, size_13: '4', again_9: 'comfyq_session__1_2__Woman.png', prompt_6: 'a woman\nwalks', image_1: 'comfyq_session__1_2__Woman.png', ref_2: 'comfyq_session__9_9__Gone.png', sharp_3: false, mask_4: '', old_1: 1 },
    },
    snapshot: { id: 'snap-0001', userId: 'ana', workflowId: 'image_x', paramValues: { image: 'comfyq_session__1_2__Woman.png' } },
};
const queue = { get: (id) => Object.values(jobs).find(j => j.id === id) || null };
const registry = { get: (id) => ({
    summary: { name: 'Card ' + id, category: 'i2v', title: id === 'image_form' ? 'Draw a person' : 'Card ' + id },
    effective: { exposedParameters: id === 'image_form' ? [
        { key: 'seed_7', label: 'Seed', type: 'number', order: 5 }, { key: 'prompt_6', label: 'Prompt', type: 'textarea', order: 1 },
        { key: 'image_1', label: 'Your picture', type: 'image', order: 0 }, { key: 'again_9', label: 'The same one again', type: 'image', order: 2 },
        { key: 'size_13', label: 'Size', type: 'select', options: [1, 4], optionLabels: ['Small', 'Large (4 MP)'], order: 3 },
        { key: 'sharp_3', label: 'Sharpen', type: 'checkbox', order: 4 }, { key: 'ref_2', label: 'Reference', type: 'image', order: 6 },
        { key: 'mask_4', label: 'Mask', type: 'image', order: 7 }, { key: 'new_1', label: 'Newer than the job', type: 'number', order: 8 },
    ] : id === 'image_inpaint' ? [{ key: 'base', type: 'mask' }, { key: 'other', type: 'video' }] : [] },
}) };

(async () => {
    const app = express();
    app.use('/jobs', makeRouter({ queue, comfyConfig, registry }));
    const server = await new Promise(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    const base = `http://127.0.0.1:${server.address().port}/jobs/`;
    const zipOf = async (id) => {
        const r = await fetch(base + id + '/ingredients.zip');
        assert.strictEqual(r.status, 200);
        return unzip(Buffer.from(await r.arrayBuffer()));
    };

    await test('a job with no snapshot still gets the media that is on disk (the showcase examples)', async () => {
        const z = await zipOf(jobs.example.id);
        assert.strictEqual(String(z.get('media/Woman.png')), 'PNG-woman');
        assert.strictEqual(String(z.get('media/clip.mp4')), 'MP4-clip');
        const s = JSON.parse(z.get('settings.json'));
        assert.deepStrictEqual(s.imported_media.map(m => m.file), ['Woman.png', 'clip.mp4']);
        assert.strictEqual(s.seed.seed, 42);
        assert.doesNotMatch(String(z.get('README.txt')), /no longer|Not included/);
    });

    await test('a showcase example carries what it shows', async () => {
        const s = JSON.parse((await zipOf(jobs.example.id)).get('settings.json'));
        assert.strictEqual(s.shows, 'The picture becomes the first frame.');
        const t = JSON.parse((await zipOf(jobs.noMedia.id)).get('settings.json'));
        assert.strictEqual(t.shows, undefined);
    });

    await test('the README names only the files that are really gone', async () => {
        const z = await zipOf(jobs.gone.id);
        assert.strictEqual(String(z.get('media/Woman.png')), 'PNG-woman');
        const readme = String(z.get('README.txt'));
        assert.match(readme, /image: Gone\.png/);
        assert.doesNotMatch(readme, /ref:/);
    });

    // settings.json has the keys (`size_13`), and no form shows them.
    await test('the README fills the form in: each field by its name there, top to bottom', async () => {
        const readme = String((await zipOf(jobs.filled.id)).get('README.txt'));
        assert.ok(readme.includes(['The card: Draw a person (Card image_form)', 'What to put in its form, from top to bottom (leave a field that is not named here as it is):', '',
            '  Your picture: media/Woman.png', '  Prompt: a woman\n    walks', '  The same one again: media/Woman.png', '  Size: Large (4 MP)', '  Sharpen: off', '  Seed: 42',
            '  Reference: Gone.png (not included, see below)', '  Mask: (left empty)', ''].join('\n')), readme);
        assert.ok(readme.indexOf('ref_2: Gone.png') > readme.indexOf('Mask:'), 'the lost file is not named below');
        const dir = ingredients.persist({ comfyConfig, job: jobs.filled, registry });
        assert.strictEqual(fs.readFileSync(path.join(dir, 'README.txt'), 'utf8'), readme, 'kept with the job, it says something else');
        // A card that has left the library: the keys are all there is.
        assert.doesNotMatch(ingredients.readmeFor(jobs.filled, { get: () => { throw new Error('unknown'); } }, [], []), /The card|undefined/);
    });

    await test('a job that imported nothing gets settings and a plain README, no apology', async () => {
        const z = await zipOf(jobs.noMedia.id);
        assert.deepStrictEqual([...z.keys()].sort(), ['README.txt', 'settings.json']);
        assert.doesNotMatch(String(z.get('README.txt')), /no longer|Not included/);
    });

    await test('a value that climbs out of the input folder is never read', async () => {
        const z = await zipOf(jobs.escape.id);
        for (const [name, data] of z) assert.ok(!String(data).includes('SECRET'), `${name} leaked the file`);
        assert.ok(![...z.keys()].some(n => n.startsWith('media/')));
        assert.match(String(z.get('README.txt')), /Not included/);
        const dir = ingredients.persist({ comfyConfig, job: jobs.escape, registry });
        assert.ok(!fs.existsSync(path.join(dir, 'media')), 'persist copied it');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('two uploads with the same original name both survive', async () => {
        const z = await zipOf(jobs.sameName.id);
        assert.strictEqual(String(z.get('media/Woman.png')), 'PNG-woman');
        assert.strictEqual(String(z.get('media/Woman_1.png')), 'PNG-other-woman');
    });

    await test('a persisted snapshot is served as written, and outlives its input', async () => {
        assert.ok(ingredients.persist({ comfyConfig, job: jobs.snapshot, registry }));
        fs.renameSync(path.join(input, 'comfyq_session__1_2__Woman.png'), path.join(root, 'moved.png'));
        try {
            const z = await zipOf(jobs.snapshot.id);
            assert.strictEqual(String(z.get('media/Woman.png')), 'PNG-woman');
            assert.doesNotMatch(String(z.get('README.txt')), /Not included/);
        } finally {
            fs.renameSync(path.join(root, 'moved.png'), path.join(input, 'comfyq_session__1_2__Woman.png'));
        }
    });

    await test('persist and the live zip name the files the same way', async () => {
        const live = await zipOf(jobs.sameName.id);
        ingredients.persist({ comfyConfig, job: jobs.sameName, registry });
        const snap = await zipOf(jobs.sameName.id);
        const media = (z) => [...z.keys()].filter(n => n.startsWith('media/')).sort();
        assert.deepStrictEqual(media(snap), media(live));
    });

    await test('the seed block holds the node-numbered seed keys, and nothing that merely contains "seed"', async () => {
        const s = ingredients.buildSettings({
            id: 'seeds', workflowId: 'w',
            paramValues: {
                ksampler_seed_3: 5, seed_7: 1, seed_52_3: 9, randomnoise_noise_seed_75_73: 11,
                seedvr2postprocessing_color_correction_method_66_59: 'lab'
            }
        }, registry);
        assert.deepStrictEqual(s.seed, { ksampler_seed_3: 5, seed_7: 1, seed_52_3: 9, randomnoise_noise_seed_75_73: 11 });
    });

    await test('a painted mask also comes as its picture and its mask, in the zip and the snapshot', async () => {
        const check = (entries) => {
            assert.ok(entries.has('media/mask-base.png'), 'the file ComfyUI got is still there');
            assert.ok(entries.has('media/mask-base.picture.png'), 'the picture');
            assert.ok(entries.has('media/mask-base.mask.png'), 'the mask');
            assert.ok(![...entries.keys()].some(k => k.startsWith('media/clip.')&& k !== 'media/clip.mp4'), 'only a mask param is split');
        };
        
        const live = await zipOf('mask-0001');
        check(live);
        const settings = JSON.parse(live.get('settings.json').toString());
        assert.deepStrictEqual(settings.imported_media.filter(m => m.role).map(m => m.role), ['picture', 'mask']);
        ingredients.persist({ comfyConfig, job: jobs.masked, registry });
        const dir = path.join(ingredients.jobDir(comfyConfig, 'mask-0001'), 'media');
        assert.ok(fs.existsSync(path.join(dir, 'mask-base.picture.png')) && fs.existsSync(path.join(dir, 'mask-base.mask.png')));
    });

    await test('an unknown job is a 404', async () => {
        const r = await fetch(base + 'nope/ingredients.zip');
        assert.strictEqual(r.status, 404);
    });

    server.close();
    fs.rmSync(root, { recursive: true, force: true });
    if (fails) { console.error(`\n${fails} failing`); process.exit(1); }
    console.log('\ningredientsStore: all passed');
})();
