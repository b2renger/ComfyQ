// Every call to ComfyUI goes to its /api address. ComfyUI 0.50 still answers without /api, with
// a warning that those addresses "will be removed": a missed call would break ComfyQ on an update.
//
// Run with:  node server/workers/comfyRestClient.test.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ComfyRestClient } = require('./comfyRestClient');

const ROOT = path.join(__dirname, '..', '..');
const ROUTES = 'system_stats|object_info|prompt|queue|history|interrupt|free|extensions|view|upload|omni_lora';

// A ComfyUI of tomorrow: nothing without /api, except /internal (never under /api).
async function calls() {
    const seen = [];
    const server = http.createServer((req, res) => {
        const ok = req.url.startsWith('/api/') || req.url === '/internal/folder_paths';
        seen.push(req.url);
        res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
        const rest = new ComfyRestClient({ host: '127.0.0.1', port: server.address().port });
        await rest.ping();
        await rest.submitPrompt({}, 'c');
        await rest.getObjectInfo('KSampler');
        await rest.getFolderPaths();
        await rest.getQueue();
        await rest.getHistory('p1');
        await rest.interrupt('p1');
        await rest.interrupt();
        await rest.deleteFromQueue(['p1']);
        // free() takes a 404 for an old ComfyUI without it: only the address tells.
        await rest.free();
    } finally { server.closeAllConnections(); server.close(); }
    assert.deepStrictEqual(seen, ['/api/system_stats', '/api/prompt', '/api/object_info/KSampler', '/internal/folder_paths',
        '/api/queue', '/api/history/p1', '/api/interrupt', '/api/interrupt', '/api/queue', '/api/free']);
    console.log('  ok   the client calls /api for everything but /internal');
}

// The calls made elsewhere, read from the source: an address built on a port or on `this.base`.
function sources() {
    const files = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (['node_modules', 'data', 'dist', 'results'].includes(e.name)) continue;
            const at = path.join(dir, e.name);
            if (e.isDirectory()) walk(at);
            else if (/\.(c|m)?jsx?$|\.ps1$|\.py$/.test(e.name) && !/\.test\./.test(e.name)) files.push(at);
        }
    };
    for (const d of ['server', 'client/src', 'tools', 'desktop']) walk(path.join(ROOT, d));
    const old = new RegExp(`(?:ort\\}|\\$comfyPort|base\\}|8188)/(?:${ROUTES})\\b`);
    const found = files.flatMap(f => fs.readFileSync(f, 'utf8').split('\n')
        .map((line, i) => (old.test(line) ? `${path.relative(ROOT, f)}:${i + 1}: ${line.trim()}` : null)).filter(Boolean));
    assert.ok(files.length > 100, `only ${files.length} files read`);
    assert.deepStrictEqual(found, [], 'calls to ComfyUI without /api');
    console.log(`  ok   no address without /api in ${files.length} source files`);
}

(async () => { await calls(); sources(); })().catch(e => { console.error(`  FAIL ${e.message}`); process.exit(1); });
