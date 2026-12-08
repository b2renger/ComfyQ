// POST /preview/guide — a few-second look at the guide a card feeds its video
// model (SYSTMS-Pose face dots over the portrait), made from the values the
// booking form holds, before the student books the real render.
//
// The graph is the card's own, cut down by workers/guidePreview.js. It runs on
// the lane that serves the card, and only while that lane is idle: a preview
// never delays a booked job, and the executor holds its queue while a run it did
// not submit is going (see JobExecutor "holding the queue"), so a job booked
// during the few seconds of a preview waits for it instead of colliding.
//
// Files go to <output>/guide_previews/ and are deleted after an hour: they are
// glances, not results, and never become jobs.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { buildGuidePreviewGraph } = require('../workers/guidePreview');
const oc = require('../executor/outputCollector');

const SUBDIR = 'guide_previews';
const KEEP_MS = 60 * 60 * 1000;
const WAIT_MS = 120 * 1000;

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
    const router = express.Router();
    const inFlight = new Set();

    router.post('/guide', express.json({ limit: '1mb' }), async (req, res) => {
        const { workflowId, paramValues = {} } = req.body || {};
        const entry = workflowId ? registry.get(workflowId) : null;
        const gp = entry?.meta?.guidePreview;
        if (!entry || entry.unavailable || !gp) return res.status(404).json({ error: 'This card has no guide preview.' });
        const lane = lanes?.get?.(workflowId);
        if (!lane) return res.status(409).json({ error: 'This card is not being served right now.' });
        if (lane.executor?._currentJobId || lane.worker?.getStatus?.().state !== 'idle') {
            return res.status(409).json({ busy: true, error: 'The machine is rendering a job. Preview again when it is free: the timeline shows when.' });
        }
        if (inFlight.has(workflowId)) return res.status(409).json({ busy: true, error: 'A preview is being made on this machine; try again in a few seconds.' });

        inFlight.add(workflowId);
        try {
            const outDir = comfyConfig.output_dir || path.join(comfyConfig.root_path || '', 'output');
            sweepOld(path.join(outDir, SUBDIR));
            const prefix = `${SUBDIR}/preview_${Date.now()}`;
            const exposedParameters = entry.effective.exposedParameters;
            let wf;
            try {
                wf = buildGuidePreviewGraph({
                    apiWorkflow: entry.apiWorkflow, exposedParameters, paramValues, preview: gp, prefix,
                    materialize: g => lane.worker._materializeWorkflow(g, { paramValues, exposedParameters, inputs: [], filenamePrefix: prefix }),
                });
            } catch (e) {
                return res.status(400).json({ error: e.message });
            }
            let resp;
            try { resp = await lane.worker.rest.submitPrompt(wf, 'comfyq-guide-preview'); }
            catch (e) {
                const ne = e.response?.data?.node_errors;
                const first = ne && Object.values(ne)[0]?.errors?.[0];
                return res.status(400).json({ error: first ? `${first.message}${first.details ? ': ' + first.details : ''}` : `ComfyUI refused the preview: ${e.message}` });
            }
            const promptId = resp?.prompt_id;
            if (!promptId) return res.status(500).json({ error: 'ComfyUI did not accept the preview.' });
            const started = Date.now();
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
                const outs = oc.collectFromHistory(item, comfyConfig).filter(o => o.kind === 'video');
                if (outs.length) {
                    const o = outs[0];
                    const filename = o.subfolder ? `${o.subfolder}/${o.filename}` : o.filename;
                    return res.json({ url: `/images/${filename.split('/').map(encodeURIComponent).join('/')}`, seconds: Math.round((Date.now() - started) / 100) / 10 });
                }
                if (item.status?.completed) return res.status(500).json({ error: 'The preview finished without a video.' });
            }
            try { await lane.worker.rest.deleteFromQueue([promptId]); await lane.worker.rest.interrupt(promptId); } catch { /* best effort */ }
            return res.status(504).json({ error: 'The preview took too long and was stopped.' });
        } finally {
            inFlight.delete(workflowId);
        }
    });

    return router;
}

module.exports = { makeRouter, sweepOld, SUBDIR };
