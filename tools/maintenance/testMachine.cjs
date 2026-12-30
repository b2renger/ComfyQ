/**
 * An invented ComfyQ machine in a temporary folder, for the tests of the tools here.
 *
 * These tools act on the install that config.json names, and find config.json from
 * their own place. So the tests run COPIES of them, beside a copy of server/, with a
 * config.json that names folders in the temporary one. `run` refuses to start a script
 * or to accept an install outside it: a test must not be able to reach this machine's.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SOURCE = path.resolve(__dirname, '..', '..');

function testMachine() {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-machine-')));
    const repo = path.join(tmp, 'ComfyQ');
    const portable = path.join(tmp, 'ComfyUI_windows_portable_nvidia', 'ComfyUI_windows_portable');
    const m = {
        tmp, repo, portable,
        comfy: path.join(portable, 'ComfyUI'),
        data: path.join(repo, 'server', 'data'),
        training: path.join(tmp, 'ComfyUI_windows_portable_nvidia', 'ComfyUI_windows_training'),
    };
    m.db = path.join(m.data, 'comfyq.sqlite');
    m.put = (p, text = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
    m.has = (...p) => fs.existsSync(path.join(...p));

    const skip = new Set(['node_modules', 'data']);
    fs.cpSync(path.join(SOURCE, 'server'), path.join(repo, 'server'), { recursive: true, filter: (s) => !skip.has(path.basename(s)) });
    fs.mkdirSync(path.join(repo, 'tools', 'maintenance'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'workflows'), { recursive: true });
    for (const f of fs.readdirSync(__dirname)) if (/\.(cjs|js|py)$/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(repo, 'tools', 'maintenance', f));
    const link = path.join(repo, 'server', 'node_modules');
    fs.symlinkSync(fs.realpathSync(path.join(SOURCE, 'server', 'node_modules')), link, 'junction');

    /** Forget the install, the data and the lanes; the code stays. */
    m.clear = () => {
        for (const d of [path.dirname(portable), m.data, path.join(repo, '.comfyq-lanes'), path.join(repo, 'workflows'), path.join(tmp, 'elsewhere')]) fs.rmSync(d, { recursive: true, force: true });
        fs.mkdirSync(path.join(repo, 'workflows'), { recursive: true });
        m.put(path.join(m.comfy, 'main.py'));
        fs.mkdirSync(m.data, { recursive: true });
    };
    m.config = (over = {}) => m.put(path.join(repo, 'config.json'), JSON.stringify({
        schemaVersion: 2, mode: 'admin', server: { port: 1, host: '127.0.0.1' },
        comfy_ui: { installation_type: 'portable', root_path: m.comfy, python_executable: 'python', api_port: 8188, ...over.comfy_ui },
        auth: {}, queue: { dbPath: './server/data/comfyq.sqlite', ...over.queue }, workflows: { dir: './workflows' }, ...over.top,
    }));
    /** The job history as ComfyQ itself makes it. */
    m.history = (file = m.db) => {
        const { JobQueue } = require(path.join(repo, 'server', 'queue', 'jobQueue.js'));
        const q = new JobQueue(file);
        const ins = q.db.prepare("INSERT INTO jobs (id,user_id,workflow_id,created_by,status,scheduled_at,param_values,input_files,outputs,progress,created_at) VALUES (@id,@user,@card,@by,'completed',0,'{}','[]','[]','{}',0)");
        return { add: (id, user, card, by = null) => ins.run({ id, user, card, by }), close: () => q.db.close() };
    };
    /** Run one of the copied tools. → { code, out } */
    m.run = (name, ...args) => {
        const script = path.join(repo, 'tools', 'maintenance', name);
        const cfg = JSON.parse(fs.readFileSync(path.join(repo, 'config.json'), 'utf8'));
        for (const p of [script, cfg.comfy_ui.root_path]) assert.ok(path.resolve(p).toLowerCase().startsWith(tmp.toLowerCase() + path.sep), 'not in the temporary folder: ' + p);
        return new Promise((resolve) => {
            const c = spawn(process.execPath, [script, ...args], { cwd: tmp, windowsHide: true });
            let out = '';
            c.stdout.on('data', d => { out += d; });
            c.stderr.on('data', d => { out += d; });
            c.on('close', (code) => resolve({ code, out }));
        });
    };
    m.remove = () => {
        // The link first: nothing may walk through it into the real node_modules.
        try { fs.unlinkSync(link); } catch (e) { console.error(`left in place: ${tmp} (${e.message})`); return; }
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a handle held a moment too long */ }
    };
    return m;
}

module.exports = { testMachine, SOURCE };
