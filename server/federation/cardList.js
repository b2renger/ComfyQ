// The cards this machine serves now, for Discovery (GET /federation/cards): what each
// one needs and gives (workflows/cardIngredients.js), and its showcase example, what went
// in and what came out.
//
// ★ Read without the machine's access password, like /federation/self, so an example is
// only ever a job the example maker wrote itself (tools/maintenance/seed_examples.cjs,
// from the test files): never a file or a word of a person's job.
// ★ Never part of buildSnapshot: a multicast packet must stay small.
'use strict';
const fs = require('fs');
const path = require('path');
const { servedWorkflows } = require('./statusSnapshot');
const { ingredientsOf } = require('../workflows/cardIngredients');
const { findOutputFile } = require('../executor/outputCollector');
const { isAccessLocked } = require('../auth/authGate');

const SHOWN_AS = { image: 'image', svg: 'image', video: 'video', audio: 'audio', model3d: 'model3d', splat: 'model3d' };

// The showcase job of each served card: the one the page shows (Scheduler.jsx,
// `exampleFor`), without a speciality. Only a machine that serves has a queue.
function exampleJobs({ runtime }) {
    const out = new Map();
    for (const j of runtime?.queue?.list?.({ userId: 'examples', status: 'completed', limit: 5000 }) || []) {
        if (j.userId === 'examples' && j.status === 'completed' && j.createdBy === 'library-sweep' && !out.has(j.workflowId)) out.set(j.workflowId, j);
    }
    return out;
}

// A staged input of an example: a bare name, as /input-media serves it, still on disk.
function inputFile(value, comfyConfig) {
    if (typeof value !== 'string' || !value.startsWith('comfyq_') || path.basename(value) !== value || !comfyConfig?.root_path) return null;
    return fs.existsSync(path.join(comfyConfig.root_path, 'input', value)) ? value : null;
}

// The picture of a 3D model of an example, drawn once by tools/maintenance/example_stills.cjs:
// a card of Discovery cannot load a model of forty megabytes to show it.
const stillFile = (file) => `comfyq_stills/${path.posix.basename(file)}.webp`;
function withStill(thing, comfyConfig) {
    if (thing.kind !== 'model3d') return thing;
    const [subfolder, filename] = stillFile(thing.file).split('/');
    return findOutputFile({ filename, subfolder, type: 'output' }, comfyConfig) ? { ...thing, still: { file: stillFile(thing.file), from: 'output' } } : thing;
}

function exampleOf(job, ingredients, comfyConfig) {
    if (!job || !ingredients) return null;
    const needs = [];
    for (const { key, kind } of ingredients.needs) {
        const value = job.paramValues?.[key];
        if (kind === 'text' || kind === 'table') {
            if (typeof value === 'string' && value.trim()) needs.push({ key, kind: 'text', text: value });
            continue;
        }
        const file = inputFile(value, comfyConfig);
        if (file) needs.push(withStill({ key, kind, file, from: 'input' }, comfyConfig));
    }
    const saysText = ingredients.gets.some(g => g.kind === 'text');
    const gets = [];
    for (const o of job.outputs || []) {
        if (o.kind === 'text' && typeof o.text === 'string') {
            if (saysText && o.text.trim()) gets.push({ kind: 'text', text: o.text });
        } else if (SHOWN_AS[o.kind] && findOutputFile(o, comfyConfig)) {
            gets.push(withStill({ kind: SHOWN_AS[o.kind], file: [o.subfolder, o.filename].filter(Boolean).join('/').replace(/\\/g, '/'), from: 'output' }, comfyConfig));
        }
    }
    return gets.length ? { caption: job.batchLabel || '', needs, gets } : null;
}

// ctx: { config (paths resolved), registry, runtime }
function cardList(ctx) {
    const examples = exampleJobs(ctx);
    const cards = [];
    for (const w of servedWorkflows(ctx)) {
        const entry = ctx.registry.get(w.id);
        const ingredients = ingredientsOf(entry);
        if (!ingredients) continue;      // a card this machine cannot read now
        cards.push({
            id: w.id, name: w.name, title: w.title, summary: w.summary, description: w.description,
            category: w.category, estimatedDurationSec: w.estimatedDurationSec,
            promptGuides: entry.summary?.promptGuides || [],
            resultViewer: entry.summary?.resultViewer || null,       // 'layers': its pictures are one, cut in layers
            ingredients,
            example: exampleOf(examples.get(w.id), ingredients, ctx.config.comfy_ui),
        });
    }
    return { v: 1, cards };
}

// The access gate, with one exception: GET /input-media/<file> for a file that
// /federation/cards lists, or Discovery could show what came out of a locked machine and
// not what went in. The exact name of an example's own input, nothing else: a person's
// upload still asks for the password.
const openExampleInputs = (access, ctx) => (req, res, next) => (isAccessLocked(ctx.configManager) && isExampleInput(req, ctx) ? next() : access(req, res, next));

function isExampleInput(req, ctx) {
    const m = /^\/input-media\/([^/]+)$/.exec(req.path || '');
    // With Network presence off, /federation/cards says nothing either.
    if (req.method !== 'GET' || !m || (ctx.configManager.load().config.federation || {}).enabled === false) return false;
    let name;
    try { name = decodeURIComponent(m[1]); } catch { return false; }
    return cardList(ctx).cards.some(c => c.example?.needs.some(n => n.from === 'input' && n.file === name));
}

module.exports = { cardList, openExampleInputs, stillFile };
