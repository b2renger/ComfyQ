const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { imageSize: sizeOf } = require('image-size');

// Session-scoped uploads. Files land in ComfyUI/input/ with a comfyq_session__
// prefix, which the InputUploader's TTL sweep deliberately does NOT match (it
// sweeps only comfyq__ and comfyq_chain__), so recalled uploads stay available.
//
// Upload caps — the backstop that keeps a too-big image from crashing the rig.
// The booking dialog already fits images client-side inside this box (1920×1080
// by default, up to 2048×2048 for a card that asks for it through maxInputEdge:
// see client/src/components/capture/uploadBox.js), so a legitimate upload lands
// within these limits. The caps exist for when that client resize is
// bypassed or fails — HEIC/HEIF photos (it can't decode them), a corrupt image,
// or any non-browser client. Without them a full-resolution phone photo (40+ MP)
// reaches ComfyUI, whose LoadImage decode (~0.5 GB RAM per copy) plus the model
// load OOMs the GPU box. HEIC is rejected outright (ComfyUI's PIL often can't
// read it either, and we can't downscale it here without a heavy native dep).
const UPLOAD_MAX_BYTES = 150 * 1024 * 1024; // multer hard ceiling (covers video)
const IMAGE_MAX_BYTES = 30 * 1024 * 1024;   // 30 MB for a still image
// Images must fit a 2048×2048 box. The client already downscales to fit this;
// the cap is the backstop for bypassed/failed client resizes. 32 image params
// ask for 2048: a smaller box starves Qwen 2.1 edit, whose output follows image 1.
const IMAGE_MAX_LONG = 2048;
const IMAGE_MAX_SHORT = 2048;
// ★ The one exception (owner, 2026-12-31): a long page, on a card whose image param
// says maxInputHeight. Its width stays inside IMAGE_MAX_SHORT.
const IMAGE_MAX_TALL = 8192;
const tallOf = (param) => (param?.type === 'image' && param.maxInputHeight ? Math.min(Number(param.maxInputHeight) || 0, IMAGE_MAX_TALL) : 0);

const { splitMaskFile } = require('../media/maskPng');
const { classify } = require('../media/mediaTypes');
const { safeFileHeaders } = require('../media/mediaStore');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const HEIC_EXTS = new Set(['.heic', '.heif']);

// ISO-BMFF 'ftyp' brand sniff for HEIC/HEIF (bytes 4..12), so a mislabeled or
// extension-less HEIC is still caught.
function isHeicBuffer(buf) {
    if (!buf || buf.length < 12) return false;
    if (buf.toString('ascii', 4, 8) !== 'ftyp') return false;
    const brand = buf.toString('ascii', 8, 12);
    return ['heic', 'heix', 'heif', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand);
}

// ★ A picture is told by its first bytes, not its name (review of 2026-12-24):
// ComfyUI's LoadImage reads by content, and a 6000×4000 photo named .jfif,
// .tif, with no extension or with a trailing space walked past the caps.
function imageMagic(b) {
    if (!b || b.length < 12) return false;
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return true;                       // JPEG
    if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return true;                  // PNG
    if (b.toString('ascii', 0, 4) === 'GIF8') return true;                                  // GIF
    if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return true;
    if (b.toString('ascii', 0, 2) === 'BM' && b.readUInt32LE(6) === 0) return true;          // BMP (reserved bytes zero)
    const t = b.toString('latin1', 0, 4);
    return t === 'II*\0' || t === 'MM\0*';                                                   // TIFF
}

// How many pictures LoadImage would stack from this file: it reads EVERY frame
// of an animated GIF, PNG or WebP (ImageSequence), so a long animation at an
// allowed size is many pictures' worth of memory.
function frameCount(b, type) {
    try {
        if (type === 'gif') {
            let at = 13, frames = 0;
            if (b[10] & 0x80) at += 3 * (1 << ((b[10] & 7) + 1));
            while (at < b.length) {
                const t = b[at];
                if (t === 0x3B) break;                       // trailer
                if (t === 0x21) {                            // extension: label, sub-blocks
                    at += 2;
                    while (at < b.length && b[at] !== 0) at += b[at] + 1;
                    at += 1;
                } else if (t === 0x2C) {                     // an image
                    frames++;
                    if (at + 10 > b.length) break;
                    const f = b[at + 9];
                    at += 10;
                    if (f & 0x80) at += 3 * (1 << ((f & 7) + 1));
                    at += 1;                                 // LZW code size
                    while (at < b.length && b[at] !== 0) at += b[at] + 1;
                    at += 1;
                } else break;
            }
            return Math.max(1, frames);
        }
        if (type === 'png') {
            for (let at = 8; at + 8 <= b.length;) {
                const len = b.readUInt32BE(at);
                const kind = b.toString('ascii', at + 4, at + 8);
                if (kind === 'acTL') return Math.max(1, b.readUInt32BE(at + 8));
                if (kind === 'IDAT' || kind === 'IEND') break;
                at += 12 + len;
            }
            return 1;
        }
        if (type === 'webp') {
            let frames = 0;
            for (let at = 12; at + 8 <= b.length;) {
                const kind = b.toString('ascii', at, at + 4);
                const len = b.readUInt32LE(at + 4);
                if (kind === 'ANMF') frames++;
                at += 8 + len + (len & 1);
            }
            return Math.max(1, frames);
        }
    } catch { /* a damaged file: LoadImage decides */ }
    return 1;
}

const HEIC_MSG = 'HEIC/HEIF images aren’t supported. On iPhone, take a new photo with the camera button (it saves as JPEG), or pick a JPEG/PNG/WebP from your gallery.';

const SVG_MSG = 'SVG drawings aren’t supported here. Export yours as a PNG and add that.';

function readHeader(absPath, n) {
    const fd = fs.openSync(absPath, 'r');
    try {
        const buf = Buffer.alloc(n);
        const bytes = fs.readSync(fd, buf, 0, n, 0);
        return buf.subarray(0, bytes);
    } finally {
        fs.closeSync(fd);
    }
}

// Inspect a just-uploaded file. Returns { ok: true } to accept, or
// { ok: false, status, error } to reject (caller deletes the file). Reads only
// a header (+ stat) for the cheap checks; the full image is read only when we
// actually need its pixel dimensions — so a 150 MB video isn't slurped into
// memory just to confirm it isn't an image.
// `tall`: how tall a long page may be for the param this file is for (tallOf).
function inspectUpload(absPath, originalName, { tall = 0 } = {}) {
    const ext = path.extname(originalName || absPath).toLowerCase();

    let header, stat;
    try {
        stat = fs.statSync(absPath);
        header = readHeader(absPath, 4096);
    } catch {
        return { ok: false, status: 400, error: 'Could not read the uploaded file.' };
    }

    if (HEIC_EXTS.has(ext) || isHeicBuffer(header)) {
        return { ok: false, status: 415, error: HEIC_MSG };
    }
    // Pillow, which ComfyUI opens pictures with, reads no SVG: the job would fail.
    if (ext === '.svg' || ext === '.svgz') return { ok: false, status: 415, error: SVG_MSG };

    // Only pictures get the dimension/size cap; videos and other inputs are
    // bounded by the multer file-size ceiling alone. A picture is a picture by
    // its name OR its first bytes.
    if (!IMAGE_EXTS.has(ext) && !imageMagic(header)) return { ok: true };

    if (stat.size > IMAGE_MAX_BYTES) {
        return {
            ok: false,
            status: 413,
            error: `Image file is too large (${Math.round(stat.size / 1024 / 1024)} MB). Please use one under ${IMAGE_MAX_BYTES / 1024 / 1024} MB.`
        };
    }

    let dim, whole;
    try {
        whole = fs.readFileSync(absPath);
        dim = sizeOf(whole);
    } catch {
        return { ok: false, status: 400, error: 'Could not read this image. Please use a standard JPEG, PNG, or WebP.' };
    }
    if (dim && (dim.type === 'heic' || dim.type === 'heif')) {
        return { ok: false, status: 415, error: HEIC_MSG };
    }
    if (dim?.type === 'svg') return { ok: false, status: 415, error: SVG_MSG };
    // A photo's file can be stored on its side: LoadImage turns it, so it is measured turned.
    if (dim?.orientation >= 5) dim = { ...dim, width: dim.height, height: dim.width };
    const longest = Math.max(dim?.width || 0, dim?.height || 0);
    const shortest = Math.min(dim?.width || 0, dim?.height || 0);
    const longPage = dim?.width <= IMAGE_MAX_SHORT && dim?.height <= tall;
    if (!longPage && (longest > IMAGE_MAX_LONG || shortest > IMAGE_MAX_SHORT)) {
        const most = tall ? `${IMAGE_MAX_SHORT} wide and ${tall} tall` : `${IMAGE_MAX_LONG}×${IMAGE_MAX_SHORT}`;
        return {
            ok: false,
            status: 413,
            error: `Image is too large (${dim.width}×${dim.height}). Maximum is ${most}. Please resize it and try again.`
        };
    }
    const frames = frameCount(whole, dim?.type);
    if (frames > 1 && frames * (dim.width || 0) * (dim.height || 0) > IMAGE_MAX_LONG * IMAGE_MAX_SHORT) {
        return {
            ok: false,
            status: 413,
            error: `This picture is animated (${frames} frames at ${dim.width}×${dim.height}): every frame would be loaded. Save one frame as a PNG or JPEG and upload that.`
        };
    }
    return { ok: true };
}

// ★ Checked again at booking: a long page sent for the card that takes one, then
// booked on another card, would reach a model that loads it whole. Throws the
// sentence the person reads. Only ComfyQ's own uploads are looked at.
function checkLongPages(params, values, inputDir) {
    for (const p of params || []) {
        // Found inside what was sent: ComfyUI also opens "./<name>" and "<name> [input]".
        const name = ['image', 'mask'].includes(p.type) && /comfyq_session__[\w.-]+/i.exec(String(values?.[p.key]))?.[0];
        if (!name) continue;
        let dim;
        try { dim = sizeOf(fs.readFileSync(path.join(inputDir, name))); } catch { continue; }   // missing or damaged: the job says so
        const height = dim.orientation >= 5 ? dim.width : dim.height;
        if (height > Math.max(IMAGE_MAX_LONG, tallOf(p))) {
            throw new Error(`${p.label || p.key}: this picture is ${height} pixels tall, and this card takes pictures up to ${Math.max(IMAGE_MAX_LONG, tallOf(p))}. Add it again from your files: the form makes it smaller.`);
        }
    }
}

// registry: the server's own copy of the cards, which says how tall a picture may be.
function makeRouter({ comfyConfig, registry = null }) {
    const router = express.Router();
    const inputDir = path.resolve(comfyConfig.root_path, 'input');
    fs.mkdirSync(inputDir, { recursive: true });

    const storage = multer.diskStorage({
        destination: (req, file, cb) => cb(null, inputDir),
        filename: (req, file, cb) => {
            const ts = Date.now();
            const rand = Math.floor(Math.random() * 1e6);
            const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
            cb(null, `comfyq_session__${ts}_${rand}__${safe}`);
        }
    });
    // One file per request, and a bound on everything else multer would hold in
    // memory (text fields were unlimited in number and size).
    const upload = multer({ storage, limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 } });

    // Wrap multer so its errors (notably LIMIT_FILE_SIZE) come back as clean
    // JSON the client can surface, instead of a 500.
    function runUpload(field) {
        return (req, res, next) => {
            upload.single(field)(req, res, (err) => {
                if (err) {
                    if (err.code === 'LIMIT_FILE_SIZE') {
                        return res.status(413).json({ error: `File too large. Maximum upload size is ${UPLOAD_MAX_BYTES / 1024 / 1024} MB.` });
                    }
                    return res.status(400).json({ error: err.message || 'Upload failed.' });
                }
                next();
            });
        };
    }

    function handleUpload(req, res) {
        if (!req.file) return res.status(400).json({ error: 'no file' });
        // Which field of which card the file is for (/upload?card=…&param=…). Without
        // them, or for any other card, the usual limit holds.
        const params = registry?.get?.(String(req.query.card || ''))?.effective?.exposedParameters || [];
        const tall = tallOf(params.find(p => p.key === req.query.param));
        const verdict = inspectUpload(req.file.path, req.file.originalname, { tall });
        if (!verdict.ok) {
            try { fs.unlinkSync(req.file.path); } catch { /* best effort */ }
            return res.status(verdict.status).json({ error: verdict.error });
        }
        res.json({ filename: req.file.filename });
    }

    router.post('/upload', runUpload('file'), handleUpload);

    // Serve a previously-uploaded INPUT file back to the client so "Use these
    // settings" can preview/play the reused asset. Restricted to ComfyQ's own
    // uploads (the `comfyq_` prefix) and pinned inside the input dir — never a
    // path-traversal vector or a way to read arbitrary ComfyUI inputs.
    router.get('/input-media/:filename', (req, res) => {
        const name = path.basename(req.params.filename || '');
        if (!name.startsWith('comfyq_')) return res.status(404).end();
        const full = path.join(inputDir, name);
        if (!full.startsWith(inputDir + path.sep) || !fs.existsSync(full)) return res.status(404).end();
        // An upload's name carries its timestamp, so it is immutable too: let the
        // browser keep it instead of re-fetching a phone video every time a
        // recalled job's preview is rendered.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        // A painted mask is one file for ComfyUI. Re-editing it needs the two apart.
        const part = req.query.part;
        if (part === 'picture' || part === 'mask') {
            const parts = splitMaskFile(fs.readFileSync(full));
            if (!parts) return res.status(404).end();
            return res.type('png').send(parts[part]);
        }
        // ★ Never run on this origin (review of 2026-12-24): an uploaded .html or
        // .svg opened from its link ran its script here. A picture, video, sound or
        // model is shown; anything else is sent as a download.
        const info = classify(name);
        safeFileHeaders(res, info);
        if (info.kind === 'binary') {
            res.type('application/octet-stream');
            res.setHeader('Content-Disposition', 'attachment');
        }
        res.sendFile(full, { cacheControl: false });
    });

    return router;
}

module.exports = { makeRouter, inspectUpload, tallOf, checkLongPages, imageMagic, frameCount, IMAGE_MAX_LONG, IMAGE_MAX_SHORT, IMAGE_MAX_BYTES, UPLOAD_MAX_BYTES };
