#!/usr/bin/env node
'use strict';
// One picture of each 3D model that an example takes or gives. Discovery's cards show it
// (server/federation/cardList.js, `still`), and its Gallery: a page cannot load ten models
// of forty megabytes to draw a grid. seed_examples.cjs runs this at its end.
//
//   node tools/maintenance/example_stills.cjs [--redraw]
//
// Drawn in this computer's own browser with the library of the student page's viewer
// (client/src/components/ui/ModelViewer.jsx), from the same side, on a transparent ground.
// Written in ComfyUI's output folder, under comfyq_stills/. GLB and glTF only.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { localConfig, REPO } = require('./localConfig.cjs');
const rig = require('../ui-check/rig.cjs');
const { stillFile } = require('../../server/federation/cardList');
const Database = rig.need('better-sqlite3');

const SIZE = 640;
const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(${SIZE}, ${SIZE});
renderer.setPixelRatio(2);          // then reduced, as the viewer does: one point of a 4096 texture in six left specks
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const light = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment()).texture;
window.draw = async (url) => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
    scene.environment = light;
    const model = (await new GLTFLoader().loadAsync(url)).scene;
    scene.add(model);
    const ball = new THREE.Box3().setFromObject(model).getBoundingSphere(new THREE.Sphere());
    model.position.sub(ball.center);
    const far = ball.radius / Math.sin(Math.PI / 12) * 1.02;
    camera.position.set(1, 0.4, 1).setLength(far);
    camera.near = far / 100; camera.far = far * 100; camera.lookAt(0, 0, 0); camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const small = document.createElement('canvas'), pen = small.getContext('2d');
    small.width = small.height = ${SIZE};
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(renderer.domElement, 0, 0, ${SIZE}, ${SIZE});
    return small.toDataURL('image/webp', 0.88);
};
</script>`;

/** The 3D files of the examples: [{ name, from }]. */
function modelsOf({ db, input, out }) {
    const is3d = (n) => typeof n === 'string' && /\.(glb|gltf)$/i.test(n);
    const files = new Map();
    for (const j of db.prepare("SELECT param_values, outputs FROM jobs WHERE user_id = 'examples' AND status = 'completed'").all()) {
        for (const v of Object.values(JSON.parse(j.param_values || '{}'))) if (is3d(v) && path.basename(v) === v) files.set(path.join(input, v), v);
        for (const o of JSON.parse(j.outputs || '[]')) if (is3d(o.filename)) files.set(path.join(out, o.subfolder || '', o.filename), o.filename);
    }
    return [...files].filter(([from]) => fs.existsSync(from)).map(([from, name]) => ({ from, name }));
}

async function main() {
    const { input, out, db: dbFile } = localConfig();
    const db = new Database(dbFile, { readonly: true });
    const all = modelsOf({ db, input, out });
    db.close();
    const to = (m) => path.join(out, stillFile(m.name));
    const due = all.filter(m => process.argv.includes('--redraw') || !fs.existsSync(to(m)) || fs.statSync(to(m)).mtimeMs < fs.statSync(m.from).mtimeMs);
    console.log(`stills      ${all.length} 3D models in the examples, ${due.length} to draw`);
    if (!due.length) return;
    const exe = rig.findBrowser();
    if (!exe) throw new Error('No Chrome, Edge or Chromium on this computer (BROWSER_PATH names one).');

    const express = rig.need('express');
    const app = express();
    app.get('/', (q, r) => r.type('html').send(PAGE));
    app.use('/three', express.static(path.join(REPO, 'client', 'node_modules', 'three')));
    app.get('/model/:n', (q, r) => (due[q.params.n] ? r.sendFile(due[q.params.n].from) : r.sendStatus(404)));
    const server = http.createServer(app);
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    const home = rig.tmpHome();
    let browser, failed = 0;
    try {
        browser = await rig.startBrowser(exe, home);
        const page = await rig.openPage(browser, { url: `http://127.0.0.1:${server.address().port}` }, '/', { width: SIZE, height: SIZE, ready: 'window.draw' });
        for (const [n, m] of due.entries()) {
            try {
                const picture = await page.ev(`draw('/model/${n}')`);
                fs.mkdirSync(path.dirname(to(m)), { recursive: true });
                fs.writeFileSync(to(m), Buffer.from(picture.split(',')[1], 'base64'));
            } catch (e) { failed++; console.log(`            ⚠ ${m.name}: ${String(e.message).split('\n')[0]}`); }
        }
    } finally {
        if (browser) await browser.close();
        server.closeAllConnections(); server.close();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
    console.log(`            ${due.length - failed} drawn${failed ? `, ${failed} not: Discovery shows a plain 3D sign for these` : ''}`);
}

main().catch(e => { console.error(`stills      none drawn: ${e.message}`); process.exit(1); });
