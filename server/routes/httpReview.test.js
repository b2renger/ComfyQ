// Area 3 of the December 2026 review (HTTP routes, auth, uploads, media): one
// check per fix, each written to FAIL on the code before it, plus controls that
// must pass on both. (node server/routes/httpReview.test.js)
//
// No real service is reached: every server here listens on 127.0.0.1:0 and
// lives in this process; files go to a temp folder removed at the end.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Module = require('module');
const express = require('express');

const REPO = path.resolve(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-http-review-'));
// A path relative to the repository exists only on its own drive: with the repository on E:
// and the temporary folder on C:, the made-up library goes in node_modules, which git ignores.
const sameDrive = path.parse(REPO).root.toLowerCase() === path.parse(tmp).root.toLowerCase();
const libHome = sameDrive ? tmp : fs.mkdtempSync(path.join(REPO, 'node_modules', '.comfyq-http-review-'));
process.on('exit', () => { for (const d of new Set([tmp, libHome])) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } });

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};
const tryRequire = (p) => { try { return require(p); } catch (e) { return { _missing: e.message }; } };

// An async throw the old routers did not catch would end this process: record it.
const rejections = [];
process.on('unhandledRejection', (e) => { rejections.push(e); });

// bcrypt stand-in: instant, counts its calls, and throws on a non-string like bcryptjs.
const bcryptCalls = { compare: 0 };
const fakeBcrypt = {
    hashSync: (pw) => `h:${pw}`,
    compareSync: (pw, hash) => {
        if (typeof pw !== 'string' || typeof hash !== 'string') throw new Error('Illegal arguments: ' + typeof pw + ', ' + typeof hash);
        bcryptCalls.compare++;
        return hash === `h:${pw}`;
    },
};
const bcryptPath = require.resolve('bcryptjs', { paths: [path.join(REPO, 'server')] });
require.cache[bcryptPath] = Object.assign(new Module(bcryptPath), { id: bcryptPath, filename: bcryptPath, loaded: true, exports: fakeBcrypt });

const authGate = require('../auth/authGate');
const sameOrigin = tryRequire('../auth/sameOrigin');
const finalError = tryRequire('./finalError');
const maskPng = require('../media/maskPng');
const uploads = require('./uploads');

const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const baseOf = (s) => `http://127.0.0.1:${s.address().port}`;

// ---------------------------------------------------------------- PNG / GIF makers
function crcTable() { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; }
const CRC = crcTable();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = CRC[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
}
function png({ width, height, colour = 6, raw = null, extra = [] }) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = colour;
    const idat = zlib.deflateSync(raw || Buffer.alloc(((colour === 6 ? 4 : 3) * width + 1) * height));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
function gif(width, height, frames) {
    const head = Buffer.alloc(13);
    head.write('GIF89a', 0, 'ascii'); head.writeUInt16LE(width, 6); head.writeUInt16LE(height, 8); head[10] = 0;
    const parts = [head];
    for (let i = 0; i < frames; i++) {
        parts.push(Buffer.from([0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00]));      // graphic control
        const d = Buffer.alloc(10); d[0] = 0x2C; d.writeUInt16LE(width, 5); d.writeUInt16LE(height, 7); d[9] = 0;
        parts.push(d, Buffer.from([0x02, 0x02, 0x4C, 0x01, 0x00]));                     // code size, one sub-block, end
    }
    parts.push(Buffer.from([0x3B]));
    return Buffer.concat(parts);
}

(async () => {
    // ============================================================ 1. cross-site requests
    console.log('\n1. a page from another site cannot drive the server');
    check('server/auth/sameOrigin.js exists', !sameOrigin._missing, sameOrigin._missing);
    const indexSrc = fs.readFileSync(path.join(REPO, 'server', 'index.js'), 'utf8');
    const busSrc = fs.readFileSync(path.join(REPO, 'server', 'realtime', 'realtimeBus.js'), 'utf8');
    check('index.js no longer answers every origin (no cors())', !/app\.use\(\s*cors\(/.test(indexSrc));
    check('index.js mounts the same-origin guard', /app\.use\(\s*sameOriginGuard\s*\)/.test(indexSrc));
    check('the socket server checks the handshake origin, not origin: \'*\'',
        /allowRequest:\s*allowSocketRequest/.test(busSrc) && !/origin:\s*'\*'/.test(busSrc));
    if (!sameOrigin._missing) {
        const app = express();
        app.set('trust proxy', 'loopback');
        app.use(sameOrigin.sameOriginGuard);
        app.all('/admin/x', (req, res) => res.json({ ok: true }));
        const s = await listen(app);
        const port = s.address().port;
        const hit = (method, headers) => fetch(`${baseOf(s)}/admin/x`, { method, headers }).then(r => r.status);
        check('a POST from another site is refused (403)', await hit('POST', { Origin: 'http://evil.example' }) === 403);
        check('a DELETE from another site is refused', await hit('DELETE', { Origin: 'http://evil.example' }) === 403);
        check('a sandboxed page (Origin: null) is refused', await hit('POST', { Origin: 'null' }) === 403);
        check('control: a POST with no Origin (curl, Node, Discovery) passes', await hit('POST', {}) === 200);
        check('control: a POST from the page\'s own address passes', await hit('POST', { Origin: `http://127.0.0.1:${port}` }) === 200);
        check('control: behind Vite (loopback + X-Forwarded-Host) the browser\'s own address passes',
            await hit('POST', { Origin: 'http://10.1.2.3:5173', 'X-Forwarded-Host': '10.1.2.3:5173' }) === 200);
        check('behind Vite, another site is refused even with the forwarded host',
            await hit('POST', { Origin: 'http://evil.example:5173', 'X-Forwarded-Host': '10.1.2.3:5173' }) === 403);
        check('control: a GET from another site passes the guard (it changes nothing)', await hit('GET', { Origin: 'http://evil.example' }) === 200);
        s.close();

        // The socket handshake: Vite adds no X-Forwarded-Host to a websocket upgrade.
        const fake = (origin, host, remote, xfh) => ({ headers: { origin, host, ...(xfh ? { 'x-forwarded-host': xfh } : {}) }, socket: { remoteAddress: remote } });
        const allow = (req) => new Promise((r) => sameOrigin.allowSocketRequest(req, (err, ok) => r(!!ok)));
        check('a handshake from another site straight to :3000 is refused',
            !(await allow(fake('http://evil.example', '10.1.2.3:3000', '10.9.9.9'))));
        check('a handshake from another site through the proxy is refused',
            !(await allow(fake('http://evil.example:5173', 'localhost:3000', '127.0.0.1'))));
        check('control: a handshake through the proxy from this machine\'s own address passes',
            await allow(fake('http://localhost:5173', 'localhost:3000', '127.0.0.1')));
        const ip = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
        if (ip) check('control: ... and from its LAN address', await allow(fake(`http://${ip}:5173`, 'localhost:3000', '127.0.0.1')));
        check('control: a polling handshake with no Origin passes', await allow(fake(undefined, 'localhost:3000', '127.0.0.1')));
    }

    // ============================================================ 4. password checks
    console.log('\n4. HTTP password checks: a limit, no bcrypt per request, no throw');
    let adminHash = 'h:secret', accessHashV = 'h:door';
    const cm = {
        load: () => ({ config: { auth: { adminPasswordHash: adminHash, accessPasswordHash: accessHashV }, instance: { name: 'rig' } } }),
        update: (fn) => fn({ auth: {} }),
    };
    authGate._resetPasswordLimits?.();
    {
        const app = express();
        app.set('trust proxy', 'loopback');
        app.post('/gated', authGate.adminGate(cm), (req, res) => res.json({ ok: true }));
        app.use('/access', require('./access').makeRouter({ configManager: cm }));
        if (!finalError._missing) app.use(finalError.finalErrorHandler);
        const s = await listen(app);
        const post = (p, headers, body) => fetch(baseOf(s) + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

        let statuses = [];
        for (let i = 0; i < 12; i++) statuses.push((await post('/gated', { 'X-Admin-Password': 'guess' + i, 'X-Forwarded-For': '10.0.0.7' })).status);
        check('wrong admin passwords from one computer are refused with 429 after 10', statuses.slice(0, 10).every(x => x === 401) && statuses[10] === 429 && statuses[11] === 429, statuses.join(','));
        const before = bcryptCalls.compare;
        await post('/gated', { 'X-Admin-Password': 'guess-more', 'X-Forwarded-For': '10.0.0.7' });
        check('a blocked computer\'s guess costs no bcrypt', bcryptCalls.compare === before);
        let r = await post('/gated', { 'X-Admin-Password': 'secret', 'X-Forwarded-For': '10.0.0.8' });
        check('control: another computer with the right password passes', r.status === 200, String(r.status));
        const c1 = bcryptCalls.compare;
        for (let i = 0; i < 5; i++) await post('/gated', { 'X-Admin-Password': 'secret', 'X-Forwarded-For': '10.0.0.8' });
        check('a password proven right is not checked with bcrypt again', bcryptCalls.compare === c1, `${bcryptCalls.compare - c1} more`);
        statuses = [];
        for (let i = 0; i < 12; i++) statuses.push((await post('/gated', { 'X-Forwarded-For': '10.0.0.9' })).status);
        check('control: requests with no password are 401, never counted as guesses', statuses.every(x => x === 401), statuses.join(','));

        statuses = [];
        for (let i = 0; i < 11; i++) statuses.push((await post('/access/login', { 'X-Forwarded-For': '10.0.0.10' }, { password: 'nope' + i })).status);
        check('wrong access passwords at /access/login are limited too', statuses[10] === 429, statuses.join(','));
        r = await post('/access/login', { 'X-Forwarded-For': '10.0.0.11' }, { password: 5 });
        const text = await r.text();
        check('a password that is not text is a plain 401, not a 500 with a stack', r.status === 401 && !/\bat\s+\S+\s+\(/.test(text), `${r.status} ${text.slice(0, 80)}`);
        r = await post('/access/login', { 'X-Forwarded-For': '10.0.0.12' }, { password: 'door' });
        check('control: the right access password gives a token', r.status === 200 && !!(await r.json()).token);
        s.close();
    }

    // ============================================================ 8. no stack traces
    console.log('\n8. errors answer JSON without a stack trace');
    check('server/routes/finalError.js exists', !finalError._missing, finalError._missing);
    check('index.js mounts the final error handler', (indexSrc.match(/app\.use\(\s*finalErrorHandler\s*\)/g) || []).length >= 2);
    if (!finalError._missing) {
        const app = express();
        app.use(express.json());
        app.post('/x', (req, res) => res.json({ ok: true }));
        app.get('/boom', () => { throw new Error(`secret path ${REPO}`); });
        app.use(finalError.finalErrorHandler);
        const s = await listen(app);
        let r = await fetch(`${baseOf(s)}/x`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
        let t = await r.text();
        check('a malformed JSON body is a 400 with no stack', r.status === 400 && !/\bat\s+\S+\s+\(/.test(t) && /^\{/.test(t), `${r.status} ${t.slice(0, 100)}`);
        const origErr = console.error; console.error = () => {};
        r = await fetch(`${baseOf(s)}/boom`);
        console.error = origErr;
        t = await r.text();
        check('a thrown handler is a 500 that names no path of this machine', r.status === 500 && !t.includes(REPO), t.slice(0, 100));
        s.close();
    }

    // ============================================================ 3. mask decoder
    console.log('\n3. the mask PNG decoder is bounded');
    const okMask = png({ width: 8, height: 8 });
    check('control: a small RGBA mask still decodes', !!maskPng.decodeRgba(okMask));
    const bomb = png({ width: 100, height: 100, raw: Buffer.alloc(8 * 1024 * 1024) });   // 8 MB inflates from a ~8 KB file
    check('a file whose data inflates past its header\'s size is refused', maskPng.decodeRgba(bomb) === null);
    const huge = Buffer.concat([png({ width: 8, height: 8 }).subarray(0, 8), chunk('IHDR', (() => { const h = Buffer.alloc(13); h.writeUInt32BE(5000, 0); h.writeUInt32BE(5000, 4); h[8] = 8; h[9] = 6; return h; })()),
        chunk('IDAT', zlib.deflateSync(Buffer.alloc(16))), chunk('IEND', Buffer.alloc(0))]);
    const t0 = Date.now();
    check('a header over 4096 px a side is refused before inflating', maskPng.decodeRgba(huge) === null && Date.now() - t0 < 200);

    // ============================================================ 5. upload guard by content
    console.log('\n5. the upload guard reads the content, not the name');
    const big = png({ width: 6000, height: 4000, colour: 2, raw: Buffer.alloc(1) });   // header says 6000×4000
    const put = (name, buf) => { const p = path.join(tmp, 'up_' + Math.random().toString(36).slice(2)); fs.writeFileSync(p, buf); return p; };
    check('control: a 6000×4000 picture named .png is refused', uploads.inspectUpload(put('a', big), 'photo.png').status === 413);
    for (const name of ['photo.jfif', 'photo.tif', 'photo', 'photo.png ']) {
        const v = uploads.inspectUpload(put('a', big), name);
        check(`a 6000×4000 picture named "${name}" is refused too`, !v.ok && v.status === 413, JSON.stringify(v));
    }
    check('control: a 1000×800 picture with no extension is accepted', uploads.inspectUpload(put('b', png({ width: 1000, height: 800, colour: 2, raw: Buffer.alloc(1) })), 'photo').ok);
    check('control: a text file that begins with "BM" is not taken for a picture', uploads.inspectUpload(put('c', Buffer.from('BMW notes: the car is blue and the bike is red.')), 'notes.txt').ok);
    check('control: a one-frame 1000×1000 GIF is accepted', uploads.inspectUpload(put('d', gif(1000, 1000, 1)), 'a.gif').ok);
    const anim = uploads.inspectUpload(put('e', gif(1000, 1000, 12)), 'a.gif');
    check('a 12-frame 1000×1000 GIF (LoadImage stacks every frame) is refused', !anim.ok && anim.status === 413, JSON.stringify(anim));
    const actl = Buffer.alloc(8); actl.writeUInt32BE(30, 0); actl.writeUInt32BE(0, 4);
    const apng = uploads.inspectUpload(put('f', png({ width: 800, height: 800, colour: 2, raw: Buffer.alloc(1), extra: [chunk('acTL', actl)] })), 'a.png');
    check('a 30-frame 800×800 animated PNG is refused', !apng.ok && apng.status === 413, JSON.stringify(apng));

    // ============================================================ 2 + 6. /input-media and /upload
    console.log('\n2, 6. uploads are never run on this origin; multer holds a bounded request');
    {
        const root = path.join(tmp, 'ComfyUI');
        fs.mkdirSync(path.join(root, 'input'), { recursive: true });
        fs.writeFileSync(path.join(root, 'input', 'comfyq_session__1_2__evil.html'), '<script>alert(1)</script>');
        fs.writeFileSync(path.join(root, 'input', 'comfyq_session__1_2__drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        fs.writeFileSync(path.join(root, 'input', 'comfyq_session__1_2__pic.png'), png({ width: 4, height: 4 }));
        const app = express();
        const cards = { pages: [{ key: 'shot', type: 'image', maxInputHeight: 8192 }, { key: 'other', type: 'image' }], photo: [{ key: 'shot', type: 'image' }] };
        app.use(uploads.makeRouter({ comfyConfig: { root_path: root }, registry: { get: (id) => cards[id] && { effective: { exposedParameters: cards[id] } } } }));
        const s = await listen(app);
        let r = await fetch(`${baseOf(s)}/input-media/comfyq_session__1_2__evil.html`);
        check('an uploaded HTML file is sent as a download, never as a page',
            /attachment/.test(r.headers.get('content-disposition') || '') && !/text\/html/.test(r.headers.get('content-type') || '')
            && r.headers.get('x-content-type-options') === 'nosniff', `${r.headers.get('content-type')} / ${r.headers.get('content-disposition')}`);
        r = await fetch(`${baseOf(s)}/input-media/comfyq_session__1_2__drawing.svg`);
        check('an uploaded SVG carries the no-script policy', /default-src 'none'/.test(r.headers.get('content-security-policy') || ''), String(r.headers.get('content-security-policy')));
        r = await fetch(`${baseOf(s)}/input-media/comfyq_session__1_2__pic.png`);
        check('control: an uploaded picture is shown inline', r.status === 200 && /image\/png/.test(r.headers.get('content-type') || '') && !r.headers.get('content-disposition'));
        const fd = new FormData();
        for (let i = 0; i < 40; i++) fd.append('f' + i, 'x');
        fd.append('file', new Blob([Buffer.from('hello')]), 'a.txt');
        r = await fetch(`${baseOf(s)}/upload`, { method: 'POST', body: fd });
        check('an upload carrying 40 text fields is refused (multer had no field limit)', r.status === 400, String(r.status));
        const fd2 = new FormData();
        fd2.append('file', new Blob([Buffer.from('hello')]), 'a.txt');
        r = await fetch(`${baseOf(s)}/upload`, { method: 'POST', body: fd2 });
        check('control: a plain one-file upload is accepted', r.status === 200, String(r.status));
        // How tall a picture may be is read from the server's own card, never from the sender.
        const send = async (query) => {
            const f = new FormData();
            f.append('file', new Blob([png({ width: 1440, height: 6000 })]), 'a.txt.png');
            return (await fetch(`${baseOf(s)}/upload${query}`, { method: 'POST', body: f })).status;
        };
        check('a long page is taken for the field that takes one', await send('?card=pages&param=shot') === 200);
        for (const q of ['', '?card=pages', '?card=pages&param=other', '?card=photo&param=shot', '?card=nobody&param=shot', '?card=photo&param=shot&maxInputHeight=8192', '?card=pages&param=shot&param=other']) {
            check(`...and refused for ${q || 'an upload that names no card'}`, await send(q) === 413);
        }
        s.close();
        for (const f of fs.readdirSync(path.join(root, 'input'))) if (/__a\.txt(\.png)?$/.test(f)) fs.unlinkSync(path.join(root, 'input', f));
    }

    // ============================================================ 10, 12. admin routes
    console.log('\n10, 12. the meta write checks its id; a restart waits for a sweep');
    {
        authGate._resetPasswordLimits?.();
        let sweepState = 'running';
        const restarts = [];
        const wfDir = path.join(libHome, 'library', 'workflows');
        const outside = path.dirname(wfDir);
        fs.mkdirSync(wfDir, { recursive: true });
        fs.writeFileSync(path.join(outside, 'x.api.json'), '{}');   // a target OUTSIDE the library
        const stored = { mode: 'admin', comfy_ui: { root_path: tmp }, federation: {}, instance: {}, workflows: { dir: wfDir }, maintenance: {} };
        const cm2 = { load: () => ({ config: { ...stored, auth: { adminPasswordHash: '', accessPasswordHash: '' } } }), update: (fn) => fn(stored), resolvePaths: (c) => c, detectComfyPaths: () => null };
        const router = require('./admin').makeRouter({
            configManager: cm2, registry: { get: () => null, list: () => [], summaries: () => [], discover() {} },
            adminGate: authGate.adminGate(cm2), exitForRestart: (to) => restarts.push(to),
            runtime: { sweep: { status: () => ({ state: sweepState }), lastReport: () => null } },
        });
        const app = express();
        app.use(express.json());
        app.use('/admin', router);
        const s = await listen(app);
        // A real card's meta, so the old code gets as far as the write (a payload the
        // schema refuses would be a 400 there too, for the wrong reason).
        const realMeta = JSON.parse(fs.readFileSync(path.join(REPO, 'workflows', 'audio_ace_music_v1_flash', 'audio_ace_music_v1_flash.meta.json'), 'utf8'));
        let r = await fetch(`${baseOf(s)}/admin/workflows/..%2Fx/meta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(realMeta) });
        check('PUT /workflows/..%2Fx/meta is refused (it wrote outside the library)', r.status === 400 && !fs.existsSync(path.join(outside, 'x.meta.json')), `${r.status} ${fs.existsSync(path.join(outside, 'x.meta.json'))}`);
        // `workflows.dir: "workflows"`, without a leading dot, is a folder of the repository
        // too: the metadata editor looked for it under the folder node was started in.
        stored.workflows.dir = `server/../${path.relative(REPO, wfDir).replace(/\\/g, '/')}`;
        const here = process.cwd();
        const card = path.join(wfDir, 'audio_ace_music_v1_flash');
        fs.mkdirSync(card, { recursive: true });
        for (const f of ['api', 'meta']) fs.copyFileSync(path.join(REPO, 'workflows', 'audio_ace_music_v1_flash', `audio_ace_music_v1_flash.${f}.json`), path.join(card, `audio_ace_music_v1_flash.${f}.json`));
        process.chdir(path.parse(REPO).root);
        r = await fetch(`${baseOf(s)}/admin/workflows/audio_ace_music_v1_flash/meta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...realMeta, title: 'Saved from elsewhere' }) });
        process.chdir(here);
        check('the metadata editor finds a card whatever folder node was started in', r.status === 200
            && JSON.parse(fs.readFileSync(path.join(card, 'audio_ace_music_v1_flash.meta.json'), 'utf8')).title === 'Saved from elsewhere', `${r.status} ${(await r.text()).slice(0, 120)}`);
        stored.workflows.dir = wfDir;
        r = await fetch(`${baseOf(s)}/admin/restart-server`, { method: 'POST' });
        await new Promise(res => setTimeout(res, 400));
        check('POST /restart-server is refused while a sweep runs', r.status === 409 && restarts.length === 0, `${r.status} restarts=${restarts.length}`);
        sweepState = null;
        r = await fetch(`${baseOf(s)}/admin/restart-server`, { method: 'POST' });
        await new Promise(res => setTimeout(res, 400));
        check('control: with no sweep it restarts', r.status === 200 && restarts.length === 1, `${r.status} restarts=${restarts.length}`);
        s.close();
    }

    // ============================================================ 11. async throws
    console.log('\n11. an async throw in the storyboard or preview routes answers 500');
    {
        const cm3 = { load: () => ({ config: { mode: 'admin', auth: { adminPasswordHash: '' } } }), resolvePaths: () => { throw new Error('the queue could not open'); } };
        const app = express();
        app.use(express.json());
        app.use('/storyboard', require('./storyboard').makeRouter({ configManager: cm3, registry: { get: () => null, list: () => [] }, adminGate: (req, res, next) => next(), runtime: null }));
        const lanes = { get: () => ({ executor: {}, worker: { getStatus: () => ({ state: 'idle' }), submit: () => Promise.reject(new Error('ComfyUI went away')) } }), queue: { hasOpenBatch: () => false } };
        const registry = { get: () => ({ meta: { guidePreview: { node: '1', output: 0 } }, paths: {} }) };
        app.use('/preview', require('./preview').makeRouter({ lanes, registry, comfyConfig: { root_path: tmp, output_dir: tmp } }));
        const s = await listen(app);
        const origErr = console.error; console.error = () => {};
        const before = rejections.length;
        let r = await Promise.race([
            fetch(`${baseOf(s)}/storyboard/batches/abc`, { method: 'DELETE' }).catch(e => ({ status: 'no answer: ' + e.message })),
            new Promise(res => setTimeout(() => res({ status: 'no answer in 3 s' }), 3000)),
        ]);
        await new Promise(res => setTimeout(res, 100));
        console.error = origErr;   // a FAIL line goes to console.error: never check while it is muted
        check('DELETE /storyboard/batches/:id answers 500 when the queue cannot open (was an unhandled rejection)',
            r.status === 500 && rejections.length === before, `${r.status}, ${rejections.length - before} unhandled`);
        const b2 = rejections.length;
        console.error = () => {};
        r = await Promise.race([
            fetch(`${baseOf(s)}/preview/guide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workflowId: 'w', paramValues: {} }) }),
            new Promise(res => setTimeout(() => res({ status: 'no answer in 3 s' }), 3000)),
        ]);
        await new Promise(res => setTimeout(res, 100));
        console.error = origErr;
        check('a preview whose graph or submit throws answers 500 (was an unhandled rejection)',
            r.status === 500 && rejections.length === b2, `${r.status}, ${rejections.length - b2} unhandled`);
        s.closeAllConnections?.();
        s.close();
    }

    // ==================================================== the gauge asks first
    {
        // ★ A card could be calibrated beside a LoRA training run, an update or a suite
        // in a terminal: its time and its memory were then the two together.
        let why = 'A library sweep is running from a terminal on this machine.', ran = 0;
        const app = express();
        app.use('/workflows', require('./workflows').makeRouter({ registry: {}, configManager: cm, adminGate: (req, res, next) => next(),
            benchmarkService: { calibrate: async () => { ran++; return {}; } }, blocker: async () => why }));
        const s = await listen(app);
        const go = () => fetch(`${baseOf(s)}/workflows/a/calibrate`, { method: 'POST' });
        let r = await go();
        check('a calibration beside something that has the card is refused, with the reason',
            r.status === 409 && (await r.json()).error === why && ran === 0, `${r.status}, ran ${ran}`);
        why = null;
        r = await go();
        check('control: with nothing in the way it runs', r.status === 200 && ran === 1);
        s.closeAllConnections?.();
        s.close();
    }

    if (fails) { console.error(`\nhttpReview: ${fails} FAILED, ${passes} passed`); process.exitCode = 1; }
    else console.log(`\nhttpReview: all ${passes} checks passed`);
    setTimeout(() => process.exit(), 50).unref();
})().catch((e) => { console.error('httpReview: the test itself threw:', e); process.exit(1); });
