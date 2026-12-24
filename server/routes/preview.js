// Quick looks before booking, made from the values the booking form holds:
//
//   POST /preview/guide  the guide a card feeds its video model (SYSTMS-Pose face
//                        dots over the portrait) as a few-second video
//   POST /preview/text   a draft for one of its text fields (Gemma's layer lines
//                        for the Ming-Image card), which the form puts in the field
//
// The graph is the card's own, cut down by workers/guidePreview.js. It runs on
// the lane that serves the card, and only while that lane is idle. It is posted
// straight to ComfyUI (rest.submitPrompt), so the lane's worker stays idle and
// the executor does not hold: a job that comes due during a preview is queued in
// ComfyUI behind it, and waits for it (a few seconds; WAIT_MS, 180 s, at most).
// (Corrected 2026-12-23: this said the executor holds its queue.)
//
// Guide videos go to <output>/guide_previews/ and are deleted after an hour: they
// are glances, not results, and never become jobs. A text draft writes no file.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { buildGuidePreviewGraph, buildTextDraftGraph } = require('../workers/guidePreview');
const { guardRouter } = require('./guardAsync');
const oc = require('../executor/outputCollector');
const { bookingsClosedReason } = require('../queue/booking');

const SUBDIR = 'guide_previews';
const KEEP_MS = 60 * 60 * 1000;
const WAIT_MS = 180 * 1000;       // a cold Gemma load is ~40 s; a guide ~5 s

function sweepOld(dir, now = Date.now()) {
    let removed = 0;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    for (const name of names) {
        // Only what this route writes: preview_<ms>_<n>_.mp4 and the like.
        if (!/^preview_\d+/.test(name)) continue;
        const p = path.join(dir, name);
        try { if (now - fs.statSync(p).mtimeMs > KEEP_MS) { fs.unlinkSync(p); removed++; } } catch { /* gone */ }
    }
    return removed;
}

function makeRouter({ lanes, registry, comfyConfig, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    // An async throw answers 500 instead of taking Node down (guardAsync.js):
    // run() had a finally and no catch (review of 2026-12-24).
    const router = guardRouter(express.Router(), 'Preview');
    const inFlight = new Set();

    // One preview: find the card and its idle lane, build, submit, wait for what
    // `collect` accepts. `kind` names the meta field and the graph builder.
    async function run(req, res, kind) {
        const { workflowId, paramValues = {} } = req.body || {};
        const entry = workflowId ? registry.get(workflowId) : null;
        const spec = kind === 'guide' ? entry?.meta?.guidePreview : entry?.meta?.textDraft;
        if (!entry || entry.unavailable || !spec) return res.status(404).json({ error: kind === 'guide' ? 'This card has no guide preview.' : 'This card has no text draft.' });
        const lane = lanes?.get?.(workflowId);
        if (!lane) return res.status(409).json({ error: 'This card is not being served right now.' });
        // A batch runs alone: a preview is a small job, and between two of the
        // batch's jobs the lane may be set up for another card (area 2).
        const closed = bookingsClosedReason(lanes?.queue);
        if (closed) return res.status(409).json({ busy: true, error: closed });
        if (lane.executor?._currentJobId || lane.worker?.getStatus?.().state !== 'idle') {
            return res.status(409).json({ busy: true, error: 'The machine is rendering a job. Try again when it is free: the timeline shows when.' });
        }
        if (inFlight.has(workflowId)) return res.status(409).json({ busy: true, error: 'A preview is being made on this machine; try again in a few seconds.' });

        inFlight.add(workflowId);
        try {
            const exposedParameters = entry.effective.exposedParameters;
            const prefix = `${SUBDIR}/preview_${Date.now()}`;
            const materialize = g => lane.worker._materializeWorkflow(g, { paramValues, exposedParameters, inputs: [], filenamePrefix: prefix });
            let wf;
            try {
                if (kind === 'guide') {
                    const outDir = comfyConfig.output_dir || path.join(comfyConfig.root_path || '', 'output');
                    sweepOld(path.join(outDir, SUBDIR));
                    wf = buildGuidePreviewGraph({ apiWorkflow: entry.apiWorkflow, exposedParameters, paramValues, preview: spec, prefix, materialize });
                } else {
                    wf = buildTextDraftGraph({ apiWorkflow: entry.apiWorkflow, exposedParameters, paramValues, draft: spec, materialize });
                }
            } catch (e) {
                return res.status(400).json({ error: e.message });
            }
            let resp;
            try { resp = await lane.worker.rest.submitPrompt(wf, `comfyq-${kind}-preview`); }
            catch (e) {
                const ne = e.response?.data?.node_errors;
                const first = ne && Object.values(ne)[0]?.errors?.[0];
                return res.status(400).json({ error: first ? `${first.message}${first.details ? ': ' + first.details : ''}` : `ComfyUI refused the preview: ${e.message}` });
            }
            const promptId = resp?.prompt_id;
            if (!promptId) return res.status(500).json({ error: 'ComfyUI did not accept the preview.' });
            const started = Date.now();
            const seconds = () => Math.round((Date.now() - started) / 100) / 10;
            while (Date.now() - started < WAIT_MS) {
                await sleep(700);
                let h;
                try { h = await lane.worker.rest.getHistory(promptId); } catch { continue; }
                const item = h?.[promptId];
                if (!item) continue;
                if (item.status?.status_str === 'error') {
                    const msg = item.status.messages?.find(m => m[0] === 'execution_error')?.[1];
                    return res.status(400).json({ error: msg?.exception_message ? String(msg.exception_message).split('\n')[0] : 'The preview failed.' });
                }
                const outs = oc.collectFromHistory(item, comfyConfig);
                if (kind === 'guide') {
                    const v = outs.find(o => o.kind === 'video');
                    if (v) {
                        const filename = v.subfolder ? `${v.subfolder}/${v.filename}` : v.filename;
                        return res.json({ url: `/images/${filename.split('/').map(encodeURIComponent).join('/')}`, seconds: seconds() });
                    }
                } else if (item.status?.completed || outs.length) {
                    const t = outs.find(o => o.kind === 'text');
                    if (t && String(t.text).trim()) return res.json({ text: String(t.text).trim(), fillParam: spec.fillParam, seconds: seconds() });
                    if (item.status?.completed) return res.status(500).json({ error: 'The draft came back empty: try again, or write it yourself.' });
                }
                if (item.status?.completed) return res.status(500).json({ error: 'The preview finished without a result.' });
            }
            try { await lane.worker.rest.deleteFromQueue([promptId]); await lane.worker.rest.interrupt(promptId); } catch { /* best effort */ }
            return res.status(504).json({ error: 'The preview took too long and was stopped.' });
        } finally {
            inFlight.delete(workflowId);
        }
    }

    router.post('/guide', express.json({ limit: '1mb' }), (req, res) => run(req, res, 'guide'));
    router.post('/text', express.json({ limit: '1mb' }), (req, res) => run(req, res, 'text'));
    return router;
}

module.exports = { makeRouter, sweepOld, SUBDIR };
