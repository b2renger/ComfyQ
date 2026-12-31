// The server-side backstop on uploads: a picture must fit 2048×2048 in either
// orientation, and HEIC is refused whatever it is called. The client resizes
// first; this is what stops a bypassed or failed resize from sending a 40 MP
// phone photo to ComfyUI, where the decode plus the model load runs the GPU box
// out of memory.
// (node server/routes/uploads.test.js)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { inspectUpload, IMAGE_MAX_LONG, IMAGE_MAX_SHORT } = require('./uploads');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-uploads-'));
// A PNG header is all image-size reads: the signature and the IHDR chunk.
function png(name, w, h) {
    const b = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    b[24] = 8; b[25] = 6;
    const p = path.join(dir, name);
    fs.writeFileSync(p, b);
    return p;
}
function file(name, buf) { const p = path.join(dir, name); fs.writeFileSync(p, buf); return p; }

{
    // A painted mask comes apart again, for its ingredients and for re-editing.
    const { splitMaskFile, decodeRgba, encode, RGBA } = require('../media/maskPng');
    const px = Buffer.from([10, 20, 30, 255, 200, 100, 50, 0, 1, 2, 3, 128, 9, 8, 7, 255]);
    const parts = splitMaskFile(encode(2, 2, RGBA, px));
    check('a painted file splits', !!parts?.picture && !!parts?.mask);
    check('a non-RGBA PNG is not a painted file', splitMaskFile(png('rgb.png', 2, 2) && fs.readFileSync(path.join(dir, 'rgb.png'))) === null);
    check('a file that is no PNG is not a painted file', splitMaskFile(Buffer.from('nope')) === null);
    check('decoding gives back the same bytes', decodeRgba(encode(2, 2, RGBA, px)).pixels.equals(px));
}

check('the box is 2048×2048', IMAGE_MAX_LONG === 2048 && IMAGE_MAX_SHORT === 2048);
check('a 2048×2048 picture is accepted', inspectUpload(png('a.png', 2048, 2048), 'a.png').ok === true);
{
    // A long page passes only where the card's param takes one (owner, 2026-12-31).
    const { tallOf, checkLongPages } = require('./uploads');
    const page = png('page.png', 1440, 6000);
    const param = { key: 'shot', label: 'First screen', type: 'image', maxInputHeight: 8192 };
    check('a long page is refused without a param that takes one', inspectUpload(page, 'page.png').status === 413);
    check('a long page is accepted for a param that takes one', inspectUpload(page, 'page.png', { tall: tallOf(param) }).ok === true);
    check('8192 is the end', inspectUpload(png('p2.png', 1440, 8193), 'p2.png', { tall: tallOf({ ...param, maxInputHeight: 20000 }) }).status === 413);
    check('a wide picture gains nothing', inspectUpload(png('p3.png', 6000, 1440), 'p3.png', { tall: 8192 }).status === 413);
    const wide = inspectUpload(png('p4.png', 2049, 6000), 'p4.png', { tall: 8192 });
    check('nor one wider than 2048, and the message says both numbers', wide.status === 413 && /2048 wide and 8192 tall/.test(wide.error));
    check('only a picture param takes one', tallOf({ ...param, type: 'mask' }) === 0 && tallOf({ type: 'image' }) === 0 && tallOf(undefined) === 0);
    fs.copyFileSync(page, path.join(dir, 'comfyq_session__1_2__page.png'));
    fs.copyFileSync(png('small.png', 1440, 2048), path.join(dir, 'comfyq_session__1_3__small.png'));
    const books = (p, value) => { try { checkLongPages([p], { shot: value }, dir); return 'booked'; } catch (e) { return e.message; } };
    check('booked on the card that takes it', books(param, 'comfyq_session__1_2__page.png') === 'booked');
    check('refused on another card, by the field and the size', /First screen.*6000 pixels tall.*up to 2048/.test(books({ ...param, maxInputHeight: undefined }, 'comfyq_session__1_2__page.png')));
    for (const written of ['./comfyq_session__1_2__page.png', 'comfyq_session__1_2__page.png [input]', 'x\\..\\COMFYQ_session__1_2__page.png']) {
        check(`...also written "${written}"`, /6000 pixels tall/.test(books({ ...param, maxInputHeight: undefined }, written)));
    }
    check('a picture of the usual size books on any card', books({ ...param, maxInputHeight: undefined }, 'comfyq_session__1_3__small.png') === 'booked');
    // The booking every door goes through asks it (server/queue/booking.js).
    const { bookJob } = require('../queue/booking');
    fs.mkdirSync(path.join(dir, 'input'), { recursive: true });
    fs.copyFileSync(page, path.join(dir, 'input', 'comfyq_session__1_2__page.png'));
    const bookOn = (p) => {
        const entry = { meta: { estimatedDurationSec: 1 }, summary: {}, effective: { exposedParameters: [p] } };
        const deps = { registry: { get: () => entry }, queue: { nextFreeSlot: () => 1, insert: (j) => j }, configManager: { load: () => ({ config: { workflows: {}, comfy_ui: { root_path: dir } } }) } };
        try { return bookJob(deps, { userId: 'ana', workflowId: 'w', params: { shot: 'comfyq_session__1_2__page.png' } }).paramValues.shot; } catch (e) { return e.message; }
    };
    check('bookJob takes the page on its card and refuses it on another', bookOn(param).endsWith('page.png') && /up to 2048/.test(bookOn({ ...param, maxInputHeight: undefined })));
    check('a file that is gone is the job’s to report', books(param, 'comfyq_session__9_9__gone.png') === 'booked');
}
check('a 2048×1536 picture is accepted', inspectUpload(png('b.png', 2048, 1536), 'b.png').ok === true);
let r = inspectUpload(png('c.png', 2049, 1080), 'c.png');
check('one pixel too wide is refused with 413', r.ok === false && r.status === 413, JSON.stringify(r));
r = inspectUpload(png('d.png', 1600, 2049), 'd.png');
check('one pixel too tall is refused with 413', r.ok === false && r.status === 413, JSON.stringify(r));
r = inspectUpload(file('e.heic', Buffer.from('x')), 'e.heic');
check('a .heic name is refused with 415', r.ok === false && r.status === 415, JSON.stringify(r));
const heic = Buffer.alloc(32); heic.write('ftypheic', 4, 'ascii');
r = inspectUpload(file('f.jpg', heic), 'f.jpg');
check('a HEIC renamed to .jpg is still refused', r.ok === false && r.status === 415, JSON.stringify(r));
check('a video is not measured as a picture', inspectUpload(file('g.mp4', Buffer.alloc(64)), 'g.mp4').ok === true);
for (const name of ['logo.svg', 'logo.png']) {
    r = inspectUpload(file(name, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')), name);
    check(`an SVG called ${name} is refused, and told to come back as a PNG`, r.ok === false && r.status === 415 && /PNG/.test(r.error), JSON.stringify(r));
}
r = inspectUpload(file('h.png', Buffer.from('not a png')), 'h.png');
check('a broken picture is a 400 with a reason', r.ok === false && r.status === 400 && !!r.error, JSON.stringify(r));
r = inspectUpload(path.join(dir, 'missing.png'), 'missing.png');
check('a file that is not there is a 400', r.ok === false && r.status === 400);

fs.rmSync(dir, { recursive: true, force: true });
if (fails) { console.error(`\nuploads: ${fails} FAILED, ${passes} passed`); process.exitCode = 1; }
else console.log(`\nuploads: all ${passes} checks passed`);
