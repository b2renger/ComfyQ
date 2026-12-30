// /admin/training — LoRA training on the separate training ComfyUI (server/training).
// Reads are open like the other admin reads; everything that changes something, or starts
// the GPU, goes through the admin gate.
'use strict';
const express = require('express');
const multer = require('multer');

function makeRouter({ training, adminGate }) {
    const router = express.Router();
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 60 } });
    const handle = (fn) => async (req, res) => {
        try { res.json(await fn(req)); }
        catch (e) {
            const status = e.status || 500;
            if (status >= 500) console.warn('[Training]', e.stack || e.message);
            res.status(status).json({ error: e.message });
        }
    };
    const json = express.json({ limit: '2mb' });

    router.get('/status', handle(() => training.status()));
    router.post('/comfy/start', adminGate, handle(() => training.start()));
    router.post('/comfy/stop', adminGate, handle(() => training.stop()));
    router.post('/task/stop', adminGate, handle(() => training.stopTask()));

    router.get('/datasets', handle(() => ({ datasets: training.listDatasets() })));
    router.post('/datasets', adminGate, json, handle(req => training.createDataset(req.body?.name, req.body || {})));
    router.get('/datasets/:name', handle(req => training.getDataset(req.params.name)));
    router.put('/datasets/:name/info', adminGate, json, handle(req => { training.setDatasetInfo(req.params.name, req.body || {}); return training.getDataset(req.params.name); }));
    router.post('/datasets/:name/from-output', adminGate, json, handle(req => training.addFromOutput(req.params.name, req.body?.files, req.body || {})));
    router.post('/datasets/:name/upload', adminGate, upload.array('pictures'), handle(req => {
        const added = [];
        for (const f of req.files || []) added.push(...training.addUpload(req.params.name, { buffer: f.buffer, originalName: f.originalname, role: req.body?.role, caption: req.body?.caption || '' }).added);
        return { added };
    }));
    router.put('/datasets/:name/caption', adminGate, json, handle(req => training.setCaption(req.params.name, req.body?.file, req.body?.caption)));
    router.delete('/datasets/:name/items/:file', adminGate, handle(req => training.removeItem(req.params.name, req.params.file)));
    router.post('/datasets/:name/regularisation', adminGate, json, handle(req => training.makeRegularisation(req.params.name, req.body || {})));
    // Pictures for <img>: read-only, pinned inside the dataset / the training output.
    router.get('/datasets/:name/file/:file', (req, res) => {
        try { res.sendFile(training.datasetFile(req.params.name, req.params.file)); }
        catch (e) { res.status(e.status || 404).end(); }
    });
    router.get('/eval-file', (req, res) => {
        try { res.sendFile(training.evalFile(req.query.path)); }
        catch (e) { res.status(e.status || 404).end(); }
    });

    router.get('/output-folders', handle(() => ({ folders: training.outputFolders() })));
    router.get('/output-pictures', handle(req => ({ files: training.outputPictures(req.query.folder || '') })));

    router.post('/runs', adminGate, json, handle(req => training.startRun(req.body || {})));
    router.post('/runs/:id/stop', adminGate, handle(req => training.stopRun(req.params.id)));
    router.get('/runs/:id/default-prompts', handle(req => ({ prompts: training.defaultPrompts(training._run(req.params.id)) })));
    router.post('/runs/:id/evaluate', adminGate, json, handle(req => training.evaluate(req.params.id, req.body || {})));
    router.post('/runs/:id/publish', adminGate, json, handle(req => training.publish(req.params.id, req.body?.step)));

    return router;
}

module.exports = { makeRouter };
