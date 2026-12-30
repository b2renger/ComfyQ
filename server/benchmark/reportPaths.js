// A published sweep report, read on the drive letter this machine has now.
//
// A report records where each result and each input was, as an absolute path. The
// drive it is on is cloned and moved between machines, and mounts as J: on one and
// E: on the next; boot repoints config.json and nothing repointed the reports. So
// after a letter change every recorded file "was not there": the clone wipe would
// have deleted the whole showcase it exists to keep, the examples could not be
// seeded, a part of the suite run on its own lost every input it takes from an
// earlier row, and the file links on the sweep card opened nothing.
//
// Results are found by `file`, which is relative to the output folder and is what
// /images serves. Inputs have only an absolute path, so they follow the drive letter
// by the rule the scan folders follow (configManager.followDriveLetter): only when
// the old path is gone and the same path on the install's drive is there.
const fs = require('fs');
const path = require('path');
const { followDriveLetter } = require('../config/configManager');

/** The output folder of a config: the one it names, else the install's own. */
function outputDirOf(comfyUi) {
    if (comfyUi?.output_dir) return comfyUi.output_dir;
    return comfyUi?.root_path ? path.join(comfyUi.root_path, 'output') : null;
}

/** A copy of `rows` whose paths are where the files are now. A file that is nowhere keeps its recorded path. */
function followRows(rows, comfyUi) {
    const outDir = outputDirOf(comfyUi);
    const moved = new Map();     // recorded path -> where it is now
    const key = (p) => String(p).replace(/\\/g, '/').toLowerCase();
    const here = (rec) => {
        const at = outDir && path.join(outDir, rec.file);
        if (!at || !fs.existsSync(at)) return rec.path;
        moved.set(key(rec.path), at);
        return at;
    };
    const follow = (p) => (typeof p !== 'string' || !p ? p
        : moved.get(key(p)) || followDriveLetter([p], comfyUi?.root_path)[0]);
    const withOutputs = (rows || []).map(r => ({
        ...r,
        outputs: (r.outputs || []).map(o => (o.path && o.file ? { ...o, path: here(o) } : o)),
    }));
    // Second pass: an input can be the result of a row that comes later in the list.
    return withOutputs.map(r => {
        const out = { ...r };
        if (r.ingredients) out.ingredients = r.ingredients.map(i => (i.sourcePath ? { ...i, sourcePath: follow(i.sourcePath) } : i));
        if (r.suite?.inputs) {
            const inputs = {};
            for (const [k, v] of Object.entries(r.suite.inputs)) {
                inputs[k] = v && typeof v === 'object'
                    ? { ...v, ...(v.source ? { source: follow(v.source) } : {}), ...(v.path ? { path: follow(v.path) } : {}) } : v;
            }
            out.suite = { ...r.suite, inputs };
        }
        return out;
    });
}

module.exports = { followRows, outputDirOf };
