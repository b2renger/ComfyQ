// node tools/maintenance/model-audit/scripts.test.cjs
//
// The scripts here that change something, on invented files in a temporary folder:
// prune-models.ps1 (dry run only), the audit (rescan, build_csv, verify), swap_model.py,
// ../portablize_paths.py, and ../output_stats.py.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let passed = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { process.exitCode = 1; console.error('  FAIL ' + name + (extra ? '\n       ' + String(extra).slice(0, 900) : '')); }
};
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-audit-')));
const put = (rel, text = 'x') => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const read = (rel) => fs.readFileSync(path.join(tmp, rel), 'utf8');
// COMFY_ROOT wins over config.json in all of them: it must name the invented install.
const env = { ...process.env, COMFY_ROOT: path.join(tmp, 'ComfyUI'), PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };

try {
    put('package.json', '{}');
    put('ComfyUI/main.py');
    put('ComfyUI/models/diffusion_models/new_card.safetensors');
    put('ComfyUI/models/diffusion_models/really_unused.safetensors');
    put('workflows/image_new/image_new.api.json', JSON.stringify({ 1: { class_type: 'UNETLoader', inputs: { unet_name: 'sub\\New_Card.safetensors' } } }));
    put('workflows/image_new/image_new.runtime.json', JSON.stringify({ seen: 'really_unused.safetensors' }));

    if (process.platform === 'win32') {
        console.log('\nprune-models.ps1 (a dry run)');
        fs.mkdirSync(path.join(tmp, 'tools', 'audit'), { recursive: true });
        fs.copyFileSync(path.join(__dirname, 'prune-models.ps1'), path.join(tmp, 'tools', 'audit', 'prune-models.ps1'));
        const prune = (name, ...args) => {
            const csv = put('sheet.csv', `ACTION;gb;name;status;verdict;used_by;category;backup;risk;relpath\nDELETE;19.03;${name};UNUSED;REVIEW;;diffusion_models;no;low;models/diffusion_models/${name}\n`);
            const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(tmp, 'tools', 'audit', 'prune-models.ps1'), '-Csv', csv, ...args], { env, encoding: 'utf8', windowsHide: true });
            return { code: r.status, out: r.stdout + r.stderr };
        };
        let r = prune('new_card.safetensors');
        check('★ a model the sheet calls UNUSED and a card loads today is blocked', r.code === 1 && /BLOCKED/.test(r.out) && /image_new/.test(r.out), r.out);
        r = prune('new_card.safetensors', '-AllowInUse');
        check('...unless that is asked for', r.code === 0 && !/BLOCKED/.test(r.out), r.out);
        r = prune('really_unused.safetensors');
        check('one no workflow names is not (a calibration record is not a use)', r.code === 0 && !/BLOCKED/.test(r.out), r.out);
        check('a dry run moved nothing', fs.existsSync(path.join(tmp, 'ComfyUI/models/diffusion_models/really_unused.safetensors')));
    }

    const py = ['python', 'python3'].find(p => spawnSync(p, ['--version'], { windowsHide: true }).status === 0);
    if (!py) console.log('\n  --  no python on this computer: swap_model.py and portablize_paths.py were not run');
    else {
        console.log('\nswap_model.py');
        const audit = path.join(tmp, 'tools/maintenance/model-audit');
        fs.mkdirSync(audit, { recursive: true });
        // Not this machine's own scans, which git ignores: the tests below look whether one is written.
        const scans = ['inventory.json', 'links.json', 'nodes.json', 'object_info.json'];
        for (const [from, to] of [['..', path.dirname(audit)], ['.', audit]]) {
            for (const f of fs.readdirSync(path.join(__dirname, from))) if (/\.(py|json)$/.test(f) && !scans.includes(f)) fs.copyFileSync(path.join(__dirname, from, f), path.join(to, f));
        }
        const node = (name) => ({ class_type: 'UNETLoader', inputs: { unet_name: name } });
        // The sites as the scan finds them, on the files as they were when `scan` was called.
        const pyAsk = (code, ...args) => {
            const r = spawnSync(py, ['-c', 'import sys, json; sys.path[:0] = [sys.argv[1], sys.argv[2]]\n' + code, __dirname, path.dirname(__dirname), ...args], { env, encoding: 'utf8', windowsHide: true, cwd: tmp });
            try { return JSON.parse(r.stdout); } catch { return { error: r.stdout + r.stderr }; }
        };
        const scan = (files) => Object.fromEntries(files.map(f => [f, pyAsk('import scan_links; print(json.dumps(scan_links.scan_file(sys.argv[3], sys.argv[4])))', path.join(tmp, 'wf', f), f)]));
        const swap = (from, to, files, sites = scan(files), all = files) => pyAsk('import swap_model; print(json.dumps(swap_model.apply(json.loads(sys.argv[3]), write=True)))',
            JSON.stringify({ workflow: { dir: path.join(tmp, 'wf'), files: all }, old: from, new_name: to, new_value: to, per_file: sites, sites: 0 }));
        const first = JSON.stringify({ '30:19': node('one.safetensors') }, null, 2) + '\n';
        put('wf/a.api.json', first);
        put('wf/a_template.json', first.replace(/\n/g, '\r\n'));
        let r = swap('one.safetensors', 'two.safetensors', ['a.api.json', 'a_template.json']);
        check('★ both files are changed, whatever number the node has', Array.isArray(r) && r.every(x => x.changed === 1 && x.backup), JSON.stringify(r));
        check('★ line endings stay as they were', read('wf/a.api.json') === first.replace('one.', 'two.') && read('wf/a_template.json') === first.replace('one.', 'two.').replace(/\n/g, '\r\n'));
        swap('two.safetensors', 'three.safetensors', ['a.api.json', 'a_template.json']);
        check('★ a second swap keeps the original beside the file', read('wf/a.api.json.bak') === first && read('wf/a.api.json.bak2') === first.replace('one.', 'two.'));
        const was = read('wf/a.api.json');
        const before = scan(['a.api.json', 'a_template.json']);
        put('wf/a_template.json', first);            // it no longer names the model the other one does
        r = swap('three.safetensors', 'four.safetensors', ['a.api.json', 'a_template.json'], before);
        check('★ when one file cannot be changed, neither is', read('wf/a.api.json') === was && r.some(x => /NOT written/.test(x.note)), JSON.stringify(r));

        const ui = (...sub) => JSON.stringify({ nodes: [{ id: 5, type: 'A', widgets_values: ['one.safetensors'] }], definitions: { subgraphs: sub.map(v => ({ nodes: [{ id: 5, type: 'A', widgets_values: v }] })) } });
        put('wf/b_template.json', ui(['one.safetensors', 1], ['other.safetensors']));
        r = swap('one.safetensors', 'sub\\one.safetensors', ['b_template.json'], { 'b_template.json': scan(['b_template.json'])['b_template.json'].filter(s => s.value === 'one.safetensors') });
        check('★ two nodes with one number, in two subgraphs, and a replacement of the same name', r[0]?.changed === 2 && read('wf/b_template.json') === ui(['sub\\one.safetensors', 1], ['other.safetensors']).replace('["one.', '["sub\\\\one.'), JSON.stringify(r) + read('wf/b_template.json'));
        put('wf/b.meta.json', JSON.stringify({ exposedParameters: [{ default: 'Two.safetensors' }] }));
        put('wf/b.api.json', first.replace('one.', 'two.'));
        r = swap('two.safetensors', 'five.safetensors', ['b.api.json'], undefined, ['b.api.json', 'b.meta.json']);
        check('★ a card whose own sheet still names the old model is named', r.length === 2 && r[0].backup && /b\.meta\.json/.test(r[1].file) && /still names/.test(r[1].note), JSON.stringify(r));

        console.log('\nthe audit: rescan.py, build_csv.py, verify_audit.py');
        const run2 = (script, ...args) => { const q = spawnSync(py, [path.join(audit, script), ...args], { env, encoding: 'utf8', windowsHide: true }); return { code: q.status, out: q.stdout + q.stderr }; };
        const M = 'ComfyUI/models/', U = 'ComfyUI/user/default/workflows/';
        const names = ["Painter's touch.safetensors", 'Ghibli, v2.safetensors', 'in a list.safetensors', 'bom.safetensors'];
        for (const n of [...names, 'style_v1.safetensors', 'style_v2.safetensors', 'required.safetensors', 'film_fp16.safetensors', 'film_fp8.safetensors']) put(M + 'loras/' + n);
        put(M + 'vae/film_bf16.safetensors');
        put(M + 'LLM/Reader-2.0/model-00001-of-00002.safetensors');
        const load = (v) => JSON.stringify({ 1: { class_type: 'X', inputs: { v } } });
        put(U + 'a.json', load(names[0])); put(U + 'b.json', load(names[1])); put(U + 'c.json', load('LLM/Reader-2.0'));
        put(U + 'd.json', load(JSON.stringify([{ lora: names[2], note: 'x'.repeat(500) }])));
        put(U + 'e.json', '\ufeff' + load(names[3]));
        put('workflows/image_new/image_new.meta.json', JSON.stringify({ requirements: { models: [{ file: 'required.safetensors' }] }, exposedParameters: [{ type: 'select', options: ['film_fp8.safetensors'] }] }));
        put('config.json', JSON.stringify({ maintenance: { workflowScanDirs: ['my_flows'] } }));
        r = run2('rescan.py', '--help');
        check('★ --help scans nothing', r.code === 1 && !fs.existsSync(path.join(audit, 'inventory.json')), r.out);
        const rebuild = () => ['rescan.py', 'build_csv.py'].map(s => run2(s)).map(x => (x.code ? x.out : '')).join('');
        check('the sheet is built', rebuild() === '');
        const sheetPath = path.join(audit, 'model-audit.csv');
        const sheet = () => fs.readFileSync(sheetPath, 'utf8').replace(/^\ufeff/, '');
        const status = (n) => (sheet().split(/\r?\n/).find(l => l.includes(`;${n};`)) || '').match(/;(LOADED|PICKABLE|AUTO-DOWNLOAD|MENTIONED|UNUSED);/)?.[1];
        for (const n of names) check(`★ in use: ${n}`, status(n) === 'LOADED', sheet());
        check('★ a model chosen by its folder is one model, in use', status('Reader-2.0') === 'LOADED' && !sheet().includes('00001-of'), sheet());
        check('★ what a card requires or offers is not unused', status('required.safetensors') === 'PICKABLE' && status('film_fp8.safetensors') === 'PICKABLE', status('required.safetensors') + ' ' + status('film_fp8.safetensors'));
        check('one nothing names is', status('style_v1.safetensors') === 'UNUSED');
        const dup = (n) => sheet().split(/\r?\n/).find(l => l.includes(';' + n)) || '';
        check('★ v1 and v2 are not "the same weights"', !/;BUILD;/.test(dup('style_v1')), dup('style_v1'));
        check('two precisions are, in one folder only', /;BUILD;/.test(dup('film_fp16')) && !/bf16/.test(dup('film_fp16').split(';BUILD;')[1]), dup('film_fp16'));
        r = run2('verify_audit.py');
        check('★ a folder that is listed and gone fails the check', r.code === 1 && /my_flows/.test(r.out) && !/12 models|added  ->|changed  ->/.test(r.out), r.out);
        put('ComfyUI/my_flows/x.json', '{}');
        rebuild();
        r = run2('verify_audit.py');
        check('...and nothing else did', r.code === 0, r.out);
        put('ComfyUI/my_flows/broken.json', '{');
        put(M + 'loras/new.safetensors');
        fs.utimesSync(path.join(tmp, 'ComfyUI/my_flows/broken.json'), new Date(Date.now() + 60000), new Date(Date.now() + 60000));
        r = run2('verify_audit.py');
        check('★ a workflow and a model added since the scan fail it', r.code === 1 && /changed {2}-> broken\.json/.test(r.out) && /added {2}-> loras\/new/.test(r.out), r.out);
        rebuild();
        r = run2('verify_audit.py');
        check('★ and so does a workflow that cannot be read', r.code === 1 && /could be read {2}-> broken\.json/.test(r.out), r.out);

        const mark = (text) => text.replace(/^;(.*style_v1)/m, 'DELETE;$1').replace(/^;(.*style_v2)/m, 'KEEP;$1');
        const marks = () => (sheet().match(/^(DELETE|KEEP);/gm) || []).length;
        fs.writeFileSync(sheetPath, Buffer.from(mark(sheet()).replace('style_v1', 'style_v1'), 'latin1'));
        rebuild();
        check('marks are carried over', marks() === 2);
        fs.writeFileSync(sheetPath, Buffer.from(sheet().replace('film_fp16', 'film_\u00e9'), 'latin1'));
        rebuild();
        check('★ from a sheet Excel saved in the Windows alphabet', marks() === 2, sheet().slice(0, 300));
        fs.writeFileSync(sheetPath, sheet().split(/\r?\n/).map(l => l.split(';').map(c => (c.includes(',') ? `"${c}"` : c)).join(',')).join('\r\n'));
        rebuild();
        check('★ or with commas', marks() === 2 && sheet().startsWith('ACTION;'), sheet().slice(0, 300));
        check('the sheet before is kept', fs.readFileSync(sheetPath + '.bak', 'utf8').startsWith('ACTION,'));
        fs.writeFileSync(sheetPath, 'something else');
        r = run2('build_csv.py');
        check('★ a file that is not the sheet stops the rebuild', r.code === 1 && /Nothing was changed/.test(r.out) && sheet() === 'something else', r.out);
        fs.copyFileSync(sheetPath + '.bak', sheetPath);
        const inv = path.join(audit, 'inventory.json');
        fs.writeFileSync(inv, JSON.stringify({ ...JSON.parse(fs.readFileSync(inv, 'utf8')), units: [] }));
        const had = sheet();
        r = run2('build_csv.py');
        check('★ a scan that found nothing does not empty the sheet', r.code === 1 && sheet() === had, r.out);
        const saved = spawnSync(py, ['-c', 'import sys, json; sys.path[:0] = [sys.argv[1], sys.argv[1] + "/.."]\nimport audit_ui as a\nrows, _ = a.load_rows()\nrel = [r["relpath"] for r in rows if "film_fp8" in r["relpath"]][0]\nprint(a.save_actions({rel: "KEEP"}))', audit], { env, encoding: 'utf8', windowsHide: true });
        check('★ Save writes what was changed on the page, and only that', /^\(1, /.test(saved.stdout) && marks() === 3, saved.stdout + saved.stderr);

        console.log('\noutput_stats.py');
        const stats = (code) => { const q = spawnSync(py, ['-c', 'import sys; sys.path.insert(0, sys.argv[1])\nimport output_stats as o\n' + code, path.dirname(__dirname), tmp], { env, encoding: 'utf8', windowsHide: true }); return q.stdout.trim() || q.stderr; };
        const mesh = (name, text) => { put('mesh/' + name, text); return stats(`print(o.describe_mesh(sys.argv[2] + '/mesh/${name}'))`); };
        check('★ a good .obj, .gltf or .stl is not suspect', [mesh('a.obj', '# made by x\nv 0 0 0\n'), mesh('a.gltf', ' {"asset":{}}'), mesh('a.stl', 'solid x\n'), mesh('b.stl', Buffer.alloc(84))].every(x => /'flags': \[\]/.test(x)));
        check('one that is something else is', /unrecognised/.test(mesh('c.obj', 'error: no mesh')) && /unrecognised/.test(mesh('c.stl', Buffer.alloc(90))));
        check('★ a number that is not one does not cost the others', stats('print(o.finite({"a": [float("nan"), 1.5], "b": {"c": float("inf")}}))') === "{'a': [None, 1.5], 'b': {'c': None}}");

        console.log('\nportablize_paths.py');
        const wf = 'ComfyUI/custom_nodes/ComfyUI-Trellis2/example_workflows/x.json';
        const body = '{"mesh": "C:/Git/ComfyUI/output/3D/Pistol_00101_.glb"}';
        put(wf, body);
        const run = (...args) => spawnSync(py, [path.join(__dirname, '..', 'portablize_paths.py'), ...args], { env, encoding: 'utf8', windowsHide: true });
        let p = run('--help');
        check('★ --help changes nothing', p.status !== 0 && read(wf) === body, p.stdout + p.stderr);
        p = run();
        check('without options it makes the path relative', p.status === 0 && read(wf) === '{"mesh": "3D/Pistol_00101_.glb"}', p.stdout + p.stderr);
    }
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`model-audit scripts: ${passed} checks passed`);
