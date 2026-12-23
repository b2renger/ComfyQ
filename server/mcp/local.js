// What THIS machine offers through ComfyQ's MCP server (docs/mcp-plan.md).
//
// Everything here reads the same objects the student page uses: the lanes for
// what is served, the registry for a card, buildParameterMap for its inputs, the
// queue for jobs, and bookJob for a booking. The MCP tools (./tools.js) only put
// words around what this returns; the network part (./network.js) calls the same
// functions on other machines through their own /mcp.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sm = require('../queue/jobStateMachine');
const { bookJob, isReservedUserId, RESERVED_NAME_MESSAGE } = require('../queue/booking');
const { buildParameterMap } = require('../workflows/parameterMap');
const { isAuthorizedForJob } = require('../auth/authGate');
const { inspectUpload } = require('../routes/uploads');
const { _resolveSafe, LANES_DIR } = require('../media/mediaStore');
const sizeOf = require('image-size');
const { classify } = require('../media/mediaTypes');
const { isSeedParam } = require('../benchmark/benchmarkService');

// What a student reads for a card's category.
const KIND_WORDS = {
    't2i': 'picture from text',
    'image-edit': 'picture edit',
    'i2i': 'picture to picture',
    'i2v': 'video',
    'video-edit': 'video edit',
    'audio': 'sound',
    '3d': '3D',
    'preprocessor': 'tool (masks, depth, poses…)',
    'description': 'description (text from a picture or a video)',
    'other': 'other',
};

// Param types that take a file, and the media kind each accepts (mediaTypes.js).
const MEDIA_KIND_FOR = { image: 'image', mask: 'image', video: 'video', audio: 'audio', model3d: 'model3d' };
const TYPE_WORDS = {
    image: 'picture', mask: 'picture whose TRANSPARENT area is what to repaint (a PNG with alpha)',
    video: 'video', audio: 'sound', model3d: '3D model (.glb, .gltf, .obj, .ply, .fbx)',
    text: 'text', textarea: 'text', number: 'number', select: 'choice', lora: 'choice (a LoRA)',
    checkbox: 'on/off', camera: 'camera position (leave to its default)',
    keyframes: 'keyframes (leave to its default)',
};
// A file reference is one of these; nothing else is accepted (never a path, never an address).
const UPLOAD_NAME = /^comfyq_session__[A-Za-z0-9._-]+$/;
// A call waits at most this long: the official SDK clients give up on a request
// after 60 s by default (Open WebUI waits up to 300 s). Measured 2026-12-22: a
// 120 s wait timed out in the JS SDK's client while the job ran on.
const MAX_WAIT_SEC = 55;
const DEFAULT_GENERATE_WAIT_SEC = 45;
const INLINE_MAX_BYTES = 16 * 1024 * 1024;   // larger results come back as links only
const NAME_MAX = 40;
// A text value longer than this is refused. The socket the student page books
// through stops at 1 MB; a chat's model has no reason to send more than this.
const TEXT_MAX_CHARS = 50_000;
// The largest result file a chained job may copy into the inputs (the upload
// route's own ceiling).
const CHAIN_MAX_BYTES = 150 * 1024 * 1024;
// The box the booking form fits a picture into before it is sent
// (client/src/components/capture/uploadBox.js): 1920×1080 in either orientation
// for a card that declares no maxInputEdge, else a square of that edge, at most
// the server's 2048. The form resizes; a program cannot be resized for, so a
// picture that does not fit is refused with the box (2026-12-23 review).
function pictureBox(p) {
    if (p?.maxInputEdge == null) return { long: 1920, short: 1080 };
    const e = Math.min(Number(p.maxInputEdge) || 2048, 2048);
    return { long: e, short: e };
}
const boxWords = (b) => b.long === b.short ? `${b.long}×${b.short}` : `${b.long}×${b.short} (either way round)`;

class PersonError extends Error {}   // a message for the person, not a crash
const refuse = (msg) => { throw new PersonError(msg); };

// --- what the booking form does, server side -------------------------------

// Same rule as the form's isMediaNeeded (client/src/components/DynamicParamFields.jsx).
function isMediaNeeded(config, values, paramMap) {
    const dw = config?.disabledWhen;
    if (dw && values[dw.param] === dw.equals) return false;
    if (config?.required !== false) return true;
    return !!dw && Object.prototype.hasOwnProperty.call(paramMap, dw.param);
}

// The form's clampToBounds and randomSeed (client/src/components/DynamicParamFields.jsx).
function clampToBounds(raw, config = {}) {
    const { min, max, step } = config;
    let v = typeof raw === 'number' ? raw : parseFloat(raw);
    if (!Number.isFinite(v)) v = Number.isFinite(config.default) ? config.default : (Number.isFinite(min) ? min : 0);
    if (Number.isFinite(step) && step > 0) {
        const base = Number.isFinite(min) ? min : 0;
        v = base + Math.round((v - base) / step) * step;
        if (!Number.isInteger(step) || !Number.isInteger(base)) v = Math.round(v * 1e6) / 1e6;
    }
    if (Number.isFinite(min) && v < min) v = min;
    if (Number.isFinite(max) && v > max) v = max;
    return v;
}
const SEED_CEILING = 4294967294;
function randomSeed(config) {
    const lo = Number.isFinite(config?.min) ? Math.ceil(config.min) : 0;
    const hi = Math.min(Number.isFinite(config?.max) ? Math.floor(config.max) : SEED_CEILING, SEED_CEILING);
    if (hi <= lo) return lo;
    return lo + crypto.randomInt(0, Math.min(hi - lo + 1, 2 ** 48 - 1));
}
const seedish = (key, config) => isSeedParam({ key, field: config?.field });

// Whether a field is switched off by another one's value (the form greys it out).
const isOff = (p, values) => !!p?.disabledWhen && values[p.disabledWhen.param] === p.disabledWhen.equals;

// The textarea the person's words go into: the form's headline prompt
// (BookingDialog pickHeadlinePrompt: `prompt` first, then a "positive" key, then a
// "prompt" key, never a negative one), among the fields NOT switched off by the
// values being booked. ★ A card whose prompt has an AI-enhanced and an as-is
// field behind a toggle (LTX 2.3 3DReal) used to get the words in the switched-off
// one, and ran its sample prompt (2026-12-23 review). Ties go to the form's order.
function headlinePromptKey(paramMap, values = null) {
    const vals = values || defaultValues(paramMap);
    const score = (k) => (k === 'prompt' ? -1 : /positive/i.test(k) ? 0 : /prompt/i.test(k) ? 1 : 2);
    return Object.entries(paramMap)
        .filter(([k, p]) => p?.type === 'textarea' && !/negative|neg/i.test(k) && !isOff(p, vals))
        .sort(([ka, a], [kb, b]) => score(ka) - score(kb) || (a.order ?? 0) - (b.order ?? 0))
        .map(([k]) => k)[0] || null;
}
// A prompt field whose default is empty is optional (RMBG 3.0's "what it is made
// of"): the card runs without it. One with a sample prompt needs the person's words.
const promptOptional = (p) => !(typeof p?.default === 'string' && p.default.trim());

// The values the form opens with, for choosing the prompt field before any setting.
function defaultValues(paramMap) {
    const v = {};
    for (const [k, p] of Object.entries(paramMap)) if (p && p.default !== undefined) v[k] = p.default;
    return v;
}

function orderedParams(paramMap) {
    return Object.entries(paramMap)
        .sort(([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0));
}

// A choice given as its value or as the words the form shows for it.
function matchChoice(value, config) {
    const opts = config.options || [];
    if (opts.includes(value)) return value;
    const labels = config.optionLabels || {};
    const s = String(value).trim().toLowerCase();
    for (const o of opts) {
        const label = Array.isArray(labels) ? labels[opts.indexOf(o)] : labels[o];
        if (String(o).toLowerCase() === s || (label && String(label).toLowerCase() === s)) return o;
    }
    return undefined;
}

// --- this machine ----------------------------------------------------------

function createLocal({ runtime, registry, configManager, getSysInfo }) {
    const cfg = () => configManager.load().config;
    const comfyConfig = () => cfg().comfy_ui;
    const inputDir = () => path.resolve(comfyConfig().root_path, 'input');
    const serving = () => cfg().mode === 'student' && runtime.lanes && runtime.queue;

    function machine() {
        const c = cfg();
        const id = c.instance?.id || getSysInfo?.()?.id || '';
        return {
            id,
            short: id.replace(/-/g, '').slice(0, 8),
            name: c.instance?.name || getSysInfo?.()?.name || '',
            mode: c.mode,
            locked: !!c.auth?.accessPasswordHash,
        };
    }

    function usableEntry(workflowId) {
        const lanes = runtime.lanes?.list?.() || [];
        if (!serving()) refuse(`${machine().name || 'This machine'} is not taking bookings right now (it is being set up).`);
        if (!lanes.some(l => l.workflowId === workflowId)) {
            refuse(`The card “${workflowId}” is not served on ${machine().name || 'this machine'} right now. List the cards again.`);
        }
        const entry = registry.get(workflowId);
        if (!entry || entry.unavailable) refuse(`The card “${workflowId}” is not available: ${entry?.reason || 'unknown card'}.`);
        return entry;
    }
    const paramMapOf = (entry) => buildParameterMap(entry.effective.exposedParameters, comfyConfig()?.root_path);

    // How many jobs run or wait before a given time on a lane.
    function lineFor(workflowId, beforeJob = null) {
        const active = (runtime.queue?.listActive?.() || [])
            .filter(j => j.workflowId === workflowId && !sm.isTerminal(j.status));
        const running = active.filter(j => sm.isInFlight(j.status));
        const waiting = active.filter(j => j.status === sm.STATES.SCHEDULED);
        if (!beforeJob) return { running: running.length, waiting: waiting.length };
        const ahead = running.filter(j => j.id !== beforeJob.id).length +
            waiting.filter(j => j.id !== beforeJob.id && (j.scheduledAt < beforeJob.scheduledAt ||
                (j.scheduledAt === beforeJob.scheduledAt && (j.createdAt || 0) < (beforeJob.createdAt || 0)))).length;
        return { running: running.length, waiting: waiting.length, ahead };
    }

    // What to give, in order, in plain words: "a picture, then a prompt".
    function needsInWords(paramMap) {
        const words = [];
        const promptKey = headlinePromptKey(paramMap);
        for (const [key, p] of orderedParams(paramMap)) {
            if (MEDIA_KIND_FOR[p.type] && p.required !== false) words.push(`a ${p.type === 'mask' ? 'picture with a painted area' : TYPE_WORDS[p.type]} (${p.label || key})`);
            else if (key === promptKey) words.push(promptOptional(p) ? 'a prompt (optional)' : 'a prompt');
        }
        return words.join(', then ') || 'nothing (only optional settings)';
    }

    function listCards() {
        if (!serving()) return [];
        return (runtime.lanes.list() || []).map(l => {
            const entry = registry.get(l.workflowId);
            if (!entry || entry.unavailable) return null;
            const s = entry.summary || {};
            const line = lineFor(l.workflowId);
            return {
                workflowId: l.workflowId,
                title: s.title || s.name || l.workflowId,
                model: s.name || l.workflowId,
                summary: s.summary || '',
                kind: KIND_WORDS[s.category] || s.category || 'other',
                give: needsInWords(paramMapOf(entry)),
                typicalSec: s.estimatedDurationSec || null,
                busy: !!l.busy,
                running: line.running,
                waiting: line.waiting,
            };
        }).filter(Boolean);
    }

    function describeInput(key, p, promptKey) {
        const out = {
            key,
            label: p.label || key,
            type: TYPE_WORDS[p.type] || p.type,
        };
        if (MEDIA_KIND_FOR[p.type]) {
            out.file = true;
            out.required = p.required !== false;
            if (p.disabledWhen) out.onlyWhen = `${p.disabledWhen.param} is not ${JSON.stringify(p.disabledWhen.equals)}`;
            if (MEDIA_KIND_FOR[p.type] === 'image') out.fitInside = boxWords(pictureBox(p));
        } else {
            if (key === promptKey) {
                out.isThePrompt = true;
                if (promptOptional(p)) out.optional = true;
            }
            if (p.format) out.format = p.format;
            if (seedish(key, p)) out.seed = 'a new random seed for each job unless given';
            else if (p.default !== undefined && p.default !== '' && key !== promptKey) out.default = p.default;
            if (Array.isArray(p.options) && p.options.length) {
                const labels = p.optionLabels || {};
                out.choices = p.options.map((o, i) => {
                    const label = Array.isArray(labels) ? labels[i] : labels[o];
                    return label && label !== o ? `${o} (${label})` : o;
                });
            }
            if (Number.isFinite(p.min)) out.min = p.min;
            if (Number.isFinite(p.max)) out.max = p.max;
            if (Number.isFinite(p.step)) out.step = p.step;
            if (p.disabledWhen) out.onlyWhen = `${p.disabledWhen.param} is not ${JSON.stringify(p.disabledWhen.equals)}`;
            if (p.type === 'camera' || p.type === 'keyframes') out.leaveDefault = true;
        }
        return out;
    }

    function guide(workflowId) {
        const entry = usableEntry(workflowId);
        const s = entry.summary || {};
        const map = paramMapOf(entry);
        const promptKey = headlinePromptKey(map);
        const inputs = orderedParams(map).map(([k, p]) => describeInput(k, p, promptKey));
        const ask = [];
        for (const i of inputs) {
            if (i.file && i.required) ask.push(`${ask.length + 1}. ${i.label}: a ${i.type}${i.fitInside ? `, fitting inside ${i.fitInside} pixels` : ''}`);
            else if (i.isThePrompt) ask.push(`${ask.length + 1}. ${i.label}: what to make, in words${i.optional ? ' (optional: the card runs without it)' : ''}${i.format ? ` (written as ${i.format}: see the prompt guides)` : ''}`);
        }
        return {
            workflowId,
            title: s.title || s.name || workflowId,
            model: s.name || workflowId,
            kind: KIND_WORDS[s.category] || s.category || 'other',
            summary: s.summary || '',
            description: s.description || '',
            typicalSec: s.estimatedDurationSec || null,
            promptGuides: (s.promptGuides || []).map(g => ({ label: g.label, url: g.url, ...(g.tip ? { tip: g.tip } : {}) })),
            inputs,
            askFor: ask,
            optional: inputs.filter(i => !(i.file && i.required) && !i.isThePrompt).map(i => i.key),
        };
    }

    // --- files -------------------------------------------------------------

    // A finished job's file, looked up where /images finds it (server/media/mediaStore.js):
    // the output folder, the install's temp, then each extra lane's temp, never outside them.
    function outputFile(o) {
        const c = comfyConfig() || {};
        const roots = [c.output_dir || path.join(c.root_path || '', 'output'), path.resolve(c.root_path || '', 'temp')];
        try {
            for (const d of fs.readdirSync(LANES_DIR, { withFileTypes: true })) if (d.isDirectory()) roots.push(path.join(LANES_DIR, d.name, 'temp'));
        } catch { /* no lanes folder */ }
        for (const r of roots) {
            let abs = null;
            try { abs = _resolveSafe(r, o.filename); } catch { abs = null; }
            if (abs && fs.existsSync(abs)) return abs;
        }
        return null;
    }

    // A picture that does not fit the box the form would have fitted it into.
    function checkPictureBox(abs, p, label) {
        let dim = null;
        try { dim = sizeOf(fs.readFileSync(abs)); } catch { return; }   // the upload check read it already
        if (!dim?.width || !dim?.height) return;
        const box = pictureBox(p);
        const long = Math.max(dim.width, dim.height), short = Math.min(dim.width, dim.height);
        if (long > box.long || short > box.short) {
            refuse(`${label}: the picture is ${dim.width}×${dim.height}; this card takes pictures that fit inside ${boxWords(box)}. Resize it (keeping its proportions) and send it again.`);
        }
    }

    function writeUpload(filename, buffer) {
        const dir = inputDir();
        fs.mkdirSync(dir, { recursive: true });
        const safe = String(filename || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'file';
        const name = `comfyq_session__${Date.now()}_${crypto.randomInt(0, 1e6)}__${safe}`;
        const abs = path.join(dir, name);
        fs.writeFileSync(abs, buffer, { flag: 'wx' });
        const verdict = inspectUpload(abs, safe);
        if (!verdict.ok) {
            try { fs.unlinkSync(abs); } catch { /* best effort */ }
            refuse(verdict.error);
        }
        return name;
    }

    // A result copied into the inputs under an upload's name, file to file (a
    // video result is not read into memory), then checked like an upload.
    function copyIntoInputs(filename, srcAbs) {
        const dir = inputDir();
        fs.mkdirSync(dir, { recursive: true });
        const safe = String(filename || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'file';
        const name = `comfyq_session__${Date.now()}_${crypto.randomInt(0, 1e6)}__${safe}`;
        const abs = path.join(dir, name);
        fs.copyFileSync(srcAbs, abs, fs.constants.COPYFILE_EXCL);
        const verdict = inspectUpload(abs, safe);
        if (!verdict.ok) {
            try { fs.unlinkSync(abs); } catch { /* best effort */ }
            refuse(verdict.error);
        }
        return name;
    }

    // An upload for a card on this machine. `buffer` is the file's bytes.
    function upload(workflowId, filename, buffer) {
        usableEntry(workflowId);
        const kind = classify(filename).kind;
        if (!['image', 'video', 'audio', 'model3d'].includes(kind)) {
            refuse(`“${filename}” is not a picture, video, sound or 3D file ComfyQ takes (by its extension).`);
        }
        const name = writeUpload(filename, buffer);
        return { file: `upload:${name}`, kind };
    }

    // A file reference → the input file name a job reads, checked against the
    // kind of file the input takes.
    const kindWords = (k) => ({ image: 'a picture', video: 'a video', audio: 'a sound', model3d: 'a 3D model', svg: 'an SVG drawing', json: 'a JSON file', text: 'text' }[k] || `a ${k} file`);
    function resolveFileRef(ref, wantKind, label, p = null) {
        const s = String(ref || '').trim();
        let m;
        if ((m = /^upload:(.+)$/.exec(s)) || UPLOAD_NAME.test(s)) {
            const name = m ? m[1] : s;
            if (!UPLOAD_NAME.test(name)) refuse(`${label}: “${s}” is not a file ComfyQ received. Upload it first.`);
            const abs = path.join(inputDir(), name);
            if (!fs.existsSync(abs)) refuse(`${label}: the file “${name}” is not on this machine (uploads stay on the machine they were sent to).`);
            const kind = classify(name.replace(/^comfyq_session__\d+_\d+__/, '')).kind;
            if (kind !== wantKind) refuse(`${label} needs ${kindWords(wantKind)}, and “${name}” is ${kindWords(kind)}.`);
            if (wantKind === 'image') checkPictureBox(abs, p, label);
            return name;
        }
        if ((m = /^job:([0-9a-f-]{36})#(\d+)$/i.exec(s))) {
            const job = runtime.queue?.get?.(m[1]);
            if (!job) refuse(`${label}: no job ${m[1]} on this machine.`);
            if (job.status !== sm.STATES.COMPLETED) refuse(`${label}: job ${m[1]} has no result yet (${job.status}).`);
            const files = (job.outputs || []).filter(o => o.filename);
            const o = files[Number(m[2]) - 1];
            if (!o) refuse(`${label}: job ${m[1]} has ${files.length} result file(s); there is no #${m[2]}.`);
            const kind = classify(o.filename).kind;
            if (kind !== wantKind) refuse(`${label} needs ${kindWords(wantKind)}, and result #${m[2]} of that job is ${kindWords(kind)}.`);
            const abs = outputFile(o);
            if (!abs) refuse(`${label}: that result's file is gone from this machine.`);
            if (fs.statSync(abs).size > CHAIN_MAX_BYTES) refuse(`${label}: that result is larger than ${CHAIN_MAX_BYTES / 1024 / 1024} MB, more than an input may be.`);
            if (wantKind === 'image') checkPictureBox(abs, p, label);
            return copyIntoInputs(`job_${m[1].slice(0, 8)}_${m[2]}${path.extname(o.filename)}`, abs);
        }
        refuse(`${label}: “${s}” is not a file reference. Give an upload (upload:…) or a result of an earlier job (job:<id>#<n>).`);
    }

    // --- booking -----------------------------------------------------------

    // The form's values for a booking: defaults, fresh seeds, the prompt, the
    // files and the settings given, each checked as the form would.
    function bookingValues(entry, { prompt, files = {}, settings = {} }) {
        const map = paramMapOf(entry);
        const values = {};
        const unknown = Object.keys(settings).filter(k => !map[k] || MEDIA_KIND_FOR[map[k].type]);
        if (unknown.length) refuse(`Unknown setting(s): ${unknown.join(', ')}. This card's settings: ${Object.keys(map).filter(k => !MEDIA_KIND_FOR[map[k].type]).join(', ') || 'none'}.`);
        const unknownFiles = Object.keys(files).filter(k => !map[k] || !MEDIA_KIND_FOR[map[k].type]);
        if (unknownFiles.length) refuse(`Unknown file input(s): ${unknownFiles.join(', ')}. This card's file inputs: ${Object.keys(map).filter(k => MEDIA_KIND_FOR[map[k].type]).join(', ') || 'none'}.`);

        for (const [key, p] of Object.entries(map)) {
            if (MEDIA_KIND_FOR[p.type]) continue;
            const given = Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined;
            if (given === undefined || given === null || given === '') {
                if (seedish(key, p)) values[key] = randomSeed(p);
                else if (p.type === 'number' && p.default !== undefined && p.default !== '') values[key] = clampToBounds(p.default, p);
                else if (Array.isArray(p.options) && p.options.length) values[key] = matchChoice(p.default, p) ?? p.options[0];
                else values[key] = p.default !== undefined ? p.default : '';
                continue;
            }
            const label = p.label || key;
            if (p.type === 'number') {
                const n = typeof given === 'number' ? given : parseFloat(given);
                if (!Number.isFinite(n)) refuse(`${label} must be a number.`);
                values[key] = clampToBounds(n, p);
            } else if (p.type === 'checkbox') {
                if (typeof given === 'boolean') values[key] = given;
                else if (/^(true|yes|on|1)$/i.test(String(given))) values[key] = true;
                else if (/^(false|no|off|0)$/i.test(String(given))) values[key] = false;
                else refuse(`${label} is on or off (true or false).`);
            } else if (Array.isArray(p.options) && p.options.length) {
                const v = matchChoice(given, p);
                if (v === undefined) refuse(`${label} is one of: ${p.options.join(', ')}.`);
                values[key] = v;
            } else if (typeof given === 'string' || typeof given === 'number') {
                if (String(given).length > TEXT_MAX_CHARS) refuse(`${label} is too long (at most ${TEXT_MAX_CHARS} characters).`);
                values[key] = String(given);
            } else {
                refuse(`${label} takes text.`);
            }
        }

        // The prompt goes where the form puts it: the field that is switched ON by
        // the values just set (a setting can turn the AI-enhanced prompt on).
        const promptKey = headlinePromptKey(map, values);
        const text = typeof prompt === 'string' ? prompt.trim() : '';
        if (text.length > TEXT_MAX_CHARS) refuse(`The prompt is too long (at most ${TEXT_MAX_CHARS} characters).`);
        if (promptKey) {
            const givenInSettings = typeof settings[promptKey] === 'string' && settings[promptKey].trim();
            if (!text && !givenInSettings && !promptOptional(map[promptKey])) {
                refuse('This card needs a prompt: say what to make.');
            }
            if (text) values[promptKey] = text;
        }

        // Files, after the values: a file's need can depend on a toggle.
        const missing = [];
        for (const [key, p] of orderedParams(map)) {
            if (!MEDIA_KIND_FOR[p.type]) continue;
            const label = p.label || key;
            if (files[key]) values[key] = resolveFileRef(files[key], MEDIA_KIND_FOR[p.type], label, p);
            else if (isMediaNeeded(p, values, map)) missing.push(`${label} (${key})`);
        }
        if (missing.length) refuse(`Still missing: ${missing.join(' · ')}. Upload ${missing.length > 1 ? 'them' : 'it'} and pass the reference in “files”.`);
        return { values, headline: promptKey ? values[promptKey] : '', ignoredPrompt: !promptKey && !!text };
    }

    function checkName(name) {
        const n = String(name || '').trim();
        if (!n) refuse('A name is needed: ask the person for the name to book under (it is shown on the queue).');
        if (n.length > NAME_MAX) refuse(`The name is too long (at most ${NAME_MAX} characters).`);
        if (isReservedUserId(n)) refuse(RESERVED_NAME_MESSAGE);
        return n;
    }

    function generate({ workflowId, name, prompt, files, settings }) {
        const entry = usableEntry(workflowId);
        const userId = checkName(name);
        const { values, headline, ignoredPrompt } = bookingValues(entry, { prompt, files: files || {}, settings: settings || {} });
        let job;
        try {
            job = bookJob({ registry, queue: runtime.queue, lanes: runtime.lanes, configManager }, {
                userId, workflowId, prompt: headline, params: values, scheduledTime: null, createdBy: 'mcp',
            });
        } catch (e) { refuse(e.message); }
        return { job: jobState(job.id), ignoredPrompt };
    }

    // --- jobs --------------------------------------------------------------

    function jobState(jobId) {
        const job = runtime.queue?.get?.(jobId);
        if (!job) refuse(`No job ${jobId} on this machine.`);
        const entry = registry.get(job.workflowId);
        const out = {
            id: job.id,
            workflowId: job.workflowId,
            title: entry?.summary?.title || job.workflowId,
            name: job.userId,
            status: job.status,
        };
        if (job.status === sm.STATES.SCHEDULED) {
            const line = lineFor(job.workflowId, job);
            out.ahead = line.ahead;
            out.estimatedStart = new Date(Math.max(job.scheduledAt, Date.now())).toISOString();
        } else if (sm.isInFlight(job.status)) {
            out.startedAt = job.startedAt ? new Date(job.startedAt).toISOString() : null;
            const p = job.progress || {};
            if (Number.isFinite(p.stepsDone) && Number.isFinite(p.stepsTotal) && p.stepsTotal > 0) {
                out.progress = `${p.stepsDone}/${p.stepsTotal}`;
            }
            const typical = entry?.summary?.estimatedDurationSec;
            if (typical) out.typicalSec = typical;
        } else if (job.status === sm.STATES.COMPLETED) {
            out.finishedAt = job.finishedAt ? new Date(job.finishedAt).toISOString() : null;
            out.outputs = (job.outputs || []).map((o, i) => o.filename
                ? { n: i + 1, kind: o.kind || classify(o.filename).kind, filename: o.filename, mime: o.mime || classify(o.filename).mime, sizeBytes: o.sizeBytes || null }
                : { n: i + 1, kind: 'text', text: o.text || '' });
        } else {
            out.reason = job.errorReason || null;
        }
        return out;
    }

    // `signal`: the request's, so a caller that hangs up stops the wait.
    async function waitFor(jobId, waitSec, signal = null) {
        const until = Date.now() + Math.min(Math.max(0, Number(waitSec) || 0), MAX_WAIT_SEC) * 1000;
        let state = jobState(jobId);
        while (!sm.isTerminal(state.status) && Date.now() < until && !signal?.aborted) {
            await new Promise(r => setTimeout(r, 1000));
            state = jobState(jobId);
        }
        return state;
    }

    // The bytes of a finished job's result, for the results Open WebUI shows
    // inline (pictures, sounds); null when it is too large or gone.
    function resultBytes(jobId, n) {
        const job = runtime.queue?.get?.(jobId);
        const o = job?.outputs?.[n - 1];
        if (!o?.filename) return null;
        const abs = outputFile(o);
        if (!abs) return null;
        try {
            const st = fs.statSync(abs);
            if (st.size > INLINE_MAX_BYTES) return null;
            return fs.readFileSync(abs);
        } catch { return null; }
    }

    async function cancel(jobId, name) {
        const job = runtime.queue?.get?.(jobId);
        if (!job) refuse(`No job ${jobId} on this machine.`);
        const n = String(name || '').trim();
        // ★ The reserved names (a batch's or a storyboard's jobs, the examples) are
        // refused here as at booking: on the socket they need the admin password, and
        // a job's owner is public (2026-12-23 review: "storyboard" cancelled a batch).
        if (isReservedUserId(n)) refuse('Jobs of a batch, a storyboard or the examples cannot be cancelled from here: ask an admin.');
        const auth = isAuthorizedForJob({ socketUserId: n, providedPassword: null, job, configManager });
        if (!auth.allowed) refuse('Only the name that booked a job can cancel it here.');
        if (sm.isTerminal(job.status)) return jobState(jobId);
        const executor = runtime.lanes?.get?.(job.workflowId)?.executor || runtime.executor;
        const done = await executor?.cancelJob?.(jobId);
        const now = runtime.queue.get(jobId);
        if (!done && now && sm.isInFlight(now.status)) {
            refuse('This job could not be stopped from here: no lane on this machine is running it. If it does not stop on its own in a moment, it will be marked failed the next time this machine starts serving.');
        }
        return jobState(jobId);
    }

    return { machine, listCards, guide, upload, generate, jobState, waitFor, resultBytes, cancel };
}

module.exports = { createLocal, PersonError, KIND_WORDS, MAX_WAIT_SEC, DEFAULT_GENERATE_WAIT_SEC, TEXT_MAX_CHARS, headlinePromptKey, isMediaNeeded, pictureBox };
