// node tools/maintenance/repair.test.cjs
//
// The repair scripts (repair_all.py and the ones it runs), on an invented install in a
// temporary folder. COMFY_ROOT names that install, and it wins over config.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let passed = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { process.exitCode = 1; console.error('  FAIL ' + name + (extra ? '\n       ' + String(extra).slice(0, 1500) : '')); }
};
const py = ['python', 'python3'].find(p => spawnSync(p, ['-c', 'import tomllib'], { windowsHide: true }).status === 0);
if (!py) { console.log('repair scripts: no Python 3.11 or newer on this computer, not run'); process.exit(0); }

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-repair-')));
const COMFY = path.join(tmp, 'ComfyUI');
const put = (rel, text = 'x') => { const p = path.join(COMFY, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const read = (rel) => fs.readFileSync(path.join(COMFY, rel), 'utf8');
const env = { ...process.env, COMFY_ROOT: COMFY, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' };
const run = (script, args = [], more = {}) => {
    const r = spawnSync(py, [path.join(__dirname, script), ...args], { env: { ...env, ...more }, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: r.stdout + r.stderr };
};
// A few lines of Python with the scripts importable.
const ask = (code, more = {}) => {
    const r = spawnSync(py, ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(__dirname)})\n${code}`], { env: { ...env, ...more }, encoding: 'utf8', windowsHide: true });
    return (r.stdout + r.stderr).trim();
};
const repair = (...args) => run('repair_all.py', args);
// The line a repair prints about one item, with the lines under it.
const item = (out, name) => (new RegExp(`\\[([ A-Z]+)\\] ${name}[^\\n]*\\n((?: {9,}[^\\n]*\\n)*)`).exec(out) || []).slice(1).map(s => s.trim());

const T = 'custom_nodes/ComfyUI-Trellis2/';
const node = (cls, list, def, sig, body) => `class ${cls}:\n    @classmethod\n    def INPUT_TYPES(s):\n        return {"required": {\n                "resolution": (${list},{"default":${def}}),\n        }}\n\n    def process(${sig}\n${body}\n`;

try {
    put('main.py');
    put('models/x');

    console.log('\nfix_resolution_combos.py');
    const a = node('A', '[512, 1024]', '1024', 'self, mesh, resolution):', '        return resolution == 512');
    const b = node('B', '[512,1024,2048]', '1024,"tooltip":"as [512] was"', 'self, mesh,\n                resolution, seed) -> tuple:  # note', '        for i in range(3):\n            seed += 1\n        return (resolution, seed)');
    put(T + 'nodes.py', (a + '\n\n' + b).replace(/\n/g, '\r\n'));
    let r = run('fix_resolution_combos.py', ['--help']);
    check('★ --help changes nothing', r.code !== 0 && read(T + 'nodes.py') === (a + '\n\n' + b).replace(/\n/g, '\r\n'), r.out);
    r = run('fix_resolution_combos.py');
    const fixed = read(T + 'nodes.py');
    check('★ every list of numbers is converted, not four known ones', r.code === 0 && fixed.includes('["512","1024"],{"default":"1024"}') && fixed.includes('["512","1024","2048"],{"default":"1024","tooltip":"as [512] was"}'), r.out + fixed);
    check('★ the cast is the first line of the function, whatever its signature ends in', /-> tuple:  # note\r\n        resolution = int\(resolution\)\r\n        for i/.test(fixed) && /resolution\):\r\n        resolution = int\(resolution\)\r\n        return/.test(fixed), fixed);
    check('line endings stay as they were', !/[^\r]\n/.test(fixed));
    r = run('fix_resolution_combos.py');
    check('a second run changes nothing', r.code === 0 && read(T + 'nodes.py') === fixed, r.out);
    const odd = a.replace('[512, 1024]', '[512, 1024, *MORE]');
    put(T + 'nodes.py', odd);
    r = run('fix_resolution_combos.py');
    check('★ a dropdown in a form it does not know: refused, nothing written', r.code === 1 && /REFUSED/.test(r.out) && read(T + 'nodes.py') === odd, r.out);

    console.log('\nrepair_all.py');
    r = repair();
    check('...and the repair says FAIL', item(r.out, 'TRELLIS2 numeric')[0] === 'FAIL' && r.code === 1, r.out);
    const half = fixed.replace(/\r\n/g, '\n').replace('["512","1024","2048"],{"default":"1024"', '[512,1024,2048],{"default":1024');
    put(T + 'nodes.py', half);
    r = repair('--check');
    check('★ one node repaired and another not is not OK', item(r.out, 'TRELLIS2 numeric')[0] === 'MISS', r.out);
    check('--check wrote nothing', read(T + 'nodes.py') === half);

    fs.mkdirSync(path.join(COMFY, T, 'example_workflows'), { recursive: true });
    const urls = '{"a": "https://host.org/output/demo.glb", "b": "C:\\\\Git\\\\ComfyUI\\\\input\\\\pic.png", "c": "3D/x.glb"}';
    put(T + 'example_workflows/a.json', urls);
    put(T + 'example_workflows/b.json', '{"mesh": "D:/ComfyUI/output/3D/x.glb"}');
    put('models/Pixal3D/briaai_RMBG-2.0/config.json', '{}');                   // the folder is here, its birefnet.py is not
    const DA = 'custom_nodes/ComfyUI-DepthAnythingV3/';
    put(DA + 'comfy-env-root.toml', '[node_reqs]\nA = "b"\n\n[settings]\nisolate = true\nkeep = 1\n\n[more]\nisolate = true\n');
    put(DA + 'nodes/comfy-env.toml', 'x = 1\n');
    const HR = 'custom_nodes/ComfyUI-HR-Endless-Sampler/gemma4.py';
    const hr = 'import os\ndef f():\n    if 1:\n        from gemma4_mtp import create_native_mtp_llama\n\ndef _worker_environment():\n    environment = {}\n    return environment\n\nr = run(\n    encoding="utf-8",\n    env=_worker_environment(),\n)\n';
    const hrOdd = hr + 's = run(encoding="utf-8", env=_worker_environment())\n';   // a reader the fix cannot reach
    put(HR, hrOdd);
    r = repair();
    check('a path on any drive letter is made relative', item(r.out, 'TRELLIS2 example')[0] === 'FIXED' && read(T + 'example_workflows/b.json') === '{"mesh": "3D/x.glb"}', r.out);
    check('★ an address on the internet is left alone', read(T + 'example_workflows/a.json') === urls, read(T + 'example_workflows/a.json'));
    check('★ a file that is gone from a pack that is here is a FAIL, not "not installed"', item(r.out, 'Pixal3D RMBG')[0] === 'FAIL' && /Pixal3D/.test(r.out.split('Needs a human:')[1] || ''), r.out);
    const toml = read(DA + 'comfy-env-root.toml');
    check('★ upstream\'s own [settings] is edited, not doubled', item(r.out, 'DepthAnythingV3')[0] === 'FIXED' && toml.match(/^\[settings\]/gm).length === 1 && /\[settings\]\nisolate = false\ninstall_isolated = false\nkeep = 1\n/.test(toml) && /\[more\]\nisolate = true/.test(toml), toml);
    check('...and the second switch is parked', !fs.existsSync(path.join(COMFY, DA, 'nodes/comfy-env.toml')) && fs.existsSync(path.join(COMFY, DA, 'nodes/comfy-env.toml.disabled')));
    check('★ a repair that ends half way puts the file back', item(r.out, 'HR-Endless')[0] === 'FAIL' && read(HR) === hrOdd, read(HR));
    put(HR, hr);
    check('...and one that can be finished is', item(repair().out, 'HR-Endless')[0] === 'FIXED' && read(HR).split('errors="replace"').length === 2, read(HR));
    put(HR, 'import sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).resolve().parent))\ndef _worker_environment():\n    environment["PYTHONIOENCODING"] = "utf-8"\n    return environment\nr = run(\n    errors="replace",\n    env=_worker_environment(),\n)\n');
    check('★ the same repair made by the pack\'s author counts', item(repair('--check').out, 'HR-Endless')[0] === 'OK');
    check('the exit code says a human is needed', r.code === 1);
    put(DA + 'comfy-env-root.toml', '# isolate = false\n# install_isolated = false\n');
    check('★ a commented-out setting is not a setting', item(repair('--check').out, 'DepthAnythingV3')[0] === 'MISS');
    fs.rmSync(path.join(COMFY, 'models/Pixal3D'), { recursive: true });
    check('a pack that is not here is skipped', item(repair('--check').out, 'Pixal3D RMBG')[0] === 'SKIP');

    const broken = put('custom_nodes/some.py', 'x = 1\n');
    const said = ask(`import repair_all as r\ne = r.Edit(${JSON.stringify(broken)})\ne.sub('x = 1', 'x = (1')\ntry:\n    e.commit(); print('written')\nexcept RuntimeError as x: print('refused')`);
    check('★ an edit that would not parse is not written', said === 'refused' && fs.readFileSync(broken, 'utf8') === 'x = 1\n', said);

    const mods = path.join(tmp, 'mods');
    fs.mkdirSync(mods);
    for (const m of ['sageattention', 'flash_attn', 'nvdiffrast', 'torchvision', 'torchaudio']) fs.writeFileSync(path.join(mods, m + '.py'), 'print("hello")\n');
    const stack = () => ask('import repair_all as r\nr.PYEXE = sys.executable\nprint(*r.check_compiled_stack())', { PYTHONPATH: mods });
    fs.writeFileSync(path.join(mods, 'triton.py'), 'import os; os._exit(5)\n');
    check('★ a kernel that takes Python down is not "all import"', /^FAIL .*exit code 5/.test(stack()), stack());
    fs.writeFileSync(path.join(mods, 'triton.py'), '');
    check('all of them, talking while they load, is OK', /^OK /.test(stack()), stack());
    fs.writeFileSync(path.join(mods, 'triton.py'), 'raise ImportError\n');
    check('one that does not import is named', /^FAIL .*: triton /.test(stack()), stack());

    console.log('\nfix_custom_node_patches.py');
    const QW = 'custom_nodes/ComfyUI-QwenImage21-FunControlNet/nodes.py';
    const anchors = ask('import fix_custom_node_patches as f\nprint("\\n".join(a for a, _ in f.FIXES[0]["edits"][:2]))');
    const qwen = anchors.replace(/\r/g, '') + '\n\ndef g(img, args, state):\n    if 1:\n        if 1:\n' + ask('import fix_custom_node_patches as f\nprint("|" + f.QWEN21_FUNCONTROL_INJECT_ANCHOR)').replace(/\r/g, '').slice(1) + '\n';
    put(QW, qwen.replace(/\n/g, '\r\n'));
    r = run('fix_custom_node_patches.py', ['--help']);
    check('★ --help changes nothing', r.code === 2 && read(QW) === qwen.replace(/\n/g, '\r\n'), r.out);
    r = run('fix_custom_node_patches.py');
    check('★ line endings stay as they were', r.code === 0 && read(QW).includes('_pause_malloc_graph()') && !/[^\r]\n/.test(read(QW)), r.out);

    console.log('\nwhich ComfyUI (comfyq_paths.py, python-path.js)');
    const none = path.join(tmp, 'typo');
    r = run('repair_all.py', ['--check'], { COMFY_ROOT: none });
    check('★ a COMFY_ROOT that holds no install stops the script', r.code !== 0 && r.out.includes(none) && !/FIXES/.test(r.out), r.out);
    const asked = (host, cfgDrive) => ask(`import comfyq_paths as c, os
os.environ.pop('COMFY_ROOT')
beside = c.beside_checkout()[0]
configured = ${JSON.stringify(cfgDrive)} + os.path.splitdrive(beside)[1].replace('ComfyUI_windows', 'Other_windows', 1)
c._is_install = lambda d: d in (beside, configured)
c.load_config = lambda: {'comfy_ui': {'root_path': configured}, 'instance': {'hostname': ${host}}}
print('beside' if c.comfy_root() == beside else 'configured')`);
    if (process.platform === 'win32') {
        check('★ a clone on a computer with an install of its own at the old path: ours', asked("'the-other-computer'", 'Q:') === 'beside', asked("'the-other-computer'", 'Q:'));
        check('the same computer, ComfyUI on another drive on purpose: the configured one', asked('c.socket.gethostname()', 'Q:') === 'configured');
    }
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`repair scripts: ${passed} checks passed`);
