#!/usr/bin/env node
// Print the path to ComfyUI's bundled python, from ComfyQ's own config.
//
// AUDIT.bat needs the interpreter before it can run any Python, so it cannot
// ask comfyq_paths.py — and a .bat cannot read JSON. Node is already a hard
// requirement for ComfyQ, so this is the smallest reliable bridge.
// Prints nothing (and exits 1) when it cannot be determined, which is the
// caller's cue to fall back.
const fs = require('fs');
const os = require('os');
const path = require('path');

let dir = __dirname;
let root = null;
for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'workflows'))) {
        root = dir;
        break;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
}

// An install beside this checkout, in the two layouts ComfyQ's own boot
// looks for first (comfyCandidates in server/config/configManager.js; the same
// list as comfyq_paths.beside_checkout). config.json is only rewritten when
// ComfyQ boots, so a clone under a new drive letter, or a restored ISO, is
// found here before ComfyQ has ever run on that machine.
const parent = path.dirname(root || path.resolve(__dirname, '..', '..'));
const beside = [
    path.join(parent, 'ComfyUI_windows_portable_nvidia', 'ComfyUI_windows_portable', 'ComfyUI'),
    path.join(parent, 'ComfyUI_windows_portable', 'ComfyUI'),
].filter(c => fs.existsSync(path.join(c, 'main.py')));

let configured = null;
if (root) {
    try {
        const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
        configured = cfg.comfy_ui?.root_path || null;
        // A cloned drive on its first run here, and this computer has a ComfyUI of its
        // own at the recorded path: the one beside this checkout is ours. The same rule
        // as comfyRedetectReason in configManager.js and comfyq_paths._is_cloned.
        const known = cfg.instance?.hostname;
        const drive = (p) => path.parse(path.resolve(p)).root.toLowerCase();
        if (configured && known && known.toLowerCase() !== os.hostname().toLowerCase()
            && drive(configured) !== drive(root) && beside.length) configured = null;
    } catch { /* no config on this machine */ }
}
// COMFY_ROOT alone when it is set: the scripts stop when it names no install.
const candidates = process.env.COMFY_ROOT ? [process.env.COMFY_ROOT] : [configured, ...beside].filter(Boolean);

for (const c of candidates) {
    const py = path.resolve(c, '..', 'python_embeded', 'python.exe');
    if (fs.existsSync(py)) { console.log(py); process.exit(0); }
}
process.exit(1);
