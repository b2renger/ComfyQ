/**
 * Clear a workshop's residue so the drive can be cloned as a master image.
 *
 * What makes this safe is that it does not guess which outputs to keep: the
 * files it spares are exactly the ones the PUBLISHED sweep reports point at:
 * the library's and each speciality suite's (server/data/specialities/<key>/).
 * Those are the examples, so keeping them and keeping the reports consistent
 * are the same act. Everything else under the output dir is a student's work
 * from a past session.
 *
 * Nothing is removed until everything that could stop it half way has been looked
 * at: ComfyQ must be closed, the showcase must really be on the disk, and the job
 * history must open. The history, which holds people's names and prompts, goes
 * first; the files follow.
 *
 * Deliberately NOT touched, and each for a reason:
 *   - the files in ComfyUI/input that ComfyQ did not put there: the owner's own
 *     test material, not workshop residue. Reported, never deleted.
 *   - what LoRA training keeps (people's pictures, copied into its own install)
 *     and ComfyUI's own logs and database: reported, with where they are.
 *   - comfyq_model_access.jsonl: the record of which weights have actually been
 *     loaded on this machine. It can only ever PROTECT a model from pruning,
 *     and a cloned rig starts with no history of its own.
 *   - comfyq_removed_workflows.jsonl: which models each deleted workflow named.
 *     It is what lets the access log STOP protecting a deleted workflow's own
 *     weights, so it must travel with that log or the protection comes back.
 *   - pruned-models.jsonl: how to get a pruned model back. The difference
 *     between "deleted" and "lost".
 *   - config.json: not changed. The run warns (naming the key, never the value)
 *     when a HuggingFace token or a password hash is still set in it, because
 *     whatever is in it travels to every machine written from the image.
 *   - in .comfyq-lanes: whatever belongs to a ComfyUI that is still running --
 *     its entry in processes.json, its log files, its lane folder (see
 *     laneResidue.cjs). Everything else there goes.
 *
 * Usage: node wipe_for_clone.cjs [--dry] [--other-drive] [--accept-missing]
 *   --dry             say what would go; remove nothing (ComfyQ may be running)
 *   --other-drive     ComfyQ and ComfyUI (or its output folder) are on two drives on purpose
 *   --accept-missing  go on although some files the reports name are not on the disk
 */
const fs = require('fs');
const path = require('path');

const { localConfig, REPO } = require(path.join(__dirname, 'localConfig.cjs'));
// A tool that deletes by default must not treat a flag it does not know as "go
// ahead": `--help` used to run the wipe.
{
    const known = new Set(['--dry', '--other-drive', '--accept-missing']);
    const asked = process.argv.slice(2);
    const unknown = asked.filter(a => !known.has(a));
    if (unknown.length) {
        console.error(`Usage: node wipe_for_clone.cjs [--dry] [--other-drive] [--accept-missing]\n` +
            (unknown.every(a => /^(-h|--help|\/\?)$/.test(a)) ? '' : `Unknown option: ${unknown.join(' ')}. Nothing was changed.\n`));
        process.exit(1);
    }
}
const DRY = process.argv.includes('--dry');
const refuse = (why) => { console.error(`Refusing: ${why}\nNothing was changed.`); process.exit(1); };
let local;
try { local = localConfig(); } catch (e) { refuse(e.message + '.'); }
const { cfg, comfy: COMFY, out: OUT, input: INP } = local;
const DATA = path.join(REPO, 'server', 'data');
const { planLaneWipe } = require(path.join(__dirname, 'laneResidue.cjs'));

// This script deletes in the install config.json NAMES, not beside itself. A copy
// of ComfyQ staged on another drive still names the source, so running it there
// would wipe the source. A rig with ComfyQ and ComfyUI on two drives on purpose
// passes --other-drive. (Same-drive copies cannot be told apart: see
// tools/maintenance/backup-and-move.md.) The output folder is asked about on its
// own: it can be set to another drive, or to a share, while the install is here.
const driveOf = (p) => path.parse(path.resolve(p)).root.toLowerCase();
const isIn = (parent, p) => { const r = path.relative(parent, p); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };
for (const [what, folder] of [['an install', COMFY], ['an output folder', OUT], ['a job history', local.db]]) {
    if (DRY || driveOf(REPO) === driveOf(folder) || process.argv.includes('--other-drive')) continue;
    refuse(`this ComfyQ is at ${REPO}, but its config.json names ${what} on another drive:\n  ${folder}\nIf this is a staged copy, do not run the wipe here (it would delete on that drive). See tools/maintenance/backup-and-move.md.\nIf they really are on two drives, add --other-drive.`);
}
// Everything under the output folder goes except the showcase, so it must be one.
if (isIn(OUT, COMFY) || isIn(OUT, REPO)) refuse(`the output folder config.json names holds the install itself: ${OUT}`);

const gb = (b) => (b / 1e9).toFixed(2) + ' GB';
let freed = 0, removed = 0;
const notes = [];

function rmFile(p) {
    let size = 0;
    try { size = fs.statSync(p).size; } catch { return; }
    if (!DRY) { try { fs.unlinkSync(p); } catch (e) { notes.push(`could not remove ${p}: ${e.message}`); return; } }
    freed += size; removed++;
}
function treeSize(p) {
    let n = 0, b = 0;
    const walk = (d) => {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            const q = path.join(d, e.name);
            if (e.isDirectory()) walk(q);
            else { try { b += fs.statSync(q).size; n++; } catch { /* vanished */ } }
        }
    };
    if (fs.existsSync(p)) walk(p);
    return { n, b };
}
/** Remove a folder; count only what really went (a file held open stays). */
function rmTreeQuiet(p, label) {
    const before = treeSize(p);
    if (DRY) { freed += before.b; removed += before.n; return before; }
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { notes.push(`${label}: ${e.message}`); }
    const left = treeSize(p);
    const gone = { n: before.n - left.n, b: before.b - left.b };
    freed += gone.b; removed += gone.n;
    return gone;
}
function rmTree(p, label) {
    if (!fs.existsSync(p)) { console.log('  ' + label.padEnd(34) + ' absent'); return; }
    const { n, b } = rmTreeQuiet(p, label);
    console.log('  ' + label.padEnd(34) + ' ' + String(n).padStart(5) + ' files  ' + gb(b));
}

async function main() {
// ------------------------------------------------------------------ is it idle
// ★ With ComfyQ running, a sweep, a training run, a batch or a download can be in
// the middle of the very files this removes, and an open job history keeps deleted
// names and prompts readable in its file. It must be closed before imaging anyway.
if (!DRY) {
    const port = cfg.server.port;
    let running = false;
    try { running = !!(await (await fetch(`http://127.0.0.1:${port}/admin/mode`, { signal: AbortSignal.timeout(3000) })).json()).mode; }
    catch { /* nothing there, or not a ComfyQ */ }
    if (running) refuse(`ComfyQ is running (port ${port}). Close its window first; "Manage ComfyUI → Stop ComfyUI" before that also lets ComfyUI's own logs go.`);
}

// ---------------------------------------------------------------- the showcase
const pubPath = path.join(DATA, 'library-sweep-latest.json');
if (!fs.existsSync(pubPath)) refuse('there is no published sweep report. Run the test suite before wiping, or the examples have nothing to point at.');
let pub;
try { pub = JSON.parse(fs.readFileSync(pubPath, 'utf8')); }
catch (e) { refuse(`the published sweep report cannot be read (${e.message}), so its outputs would be deleted:\n  ${pubPath}`); }
// ★ By `file`, which is relative to the output folder, never by the recorded
// `path`: that one is absolute, and a report made while this drive was J: names
// J:\... for ever. On the drive as E: not one of 121 paths matched, and the wipe
// would have deleted the showcase after announcing "121 output files to keep".
const keep = new Set(), lost = [];
const keepRows = (rows) => {
    for (const r of (rows || [])) {
        for (const o of (r.outputs || [])) {
            if (!o.path || !o.file) continue;               // a text result has no file
            const at = path.resolve(OUT, o.file);
            keep.add(at.toLowerCase());
            if (!fs.existsSync(at)) lost.push(`${r.id}: ${o.file}`);
        }
    }
};
keepRows(pub.results);
console.log('showcase    %d bundles in the report, %d output files to keep', (pub.results || []).length, keep.size);
// ★ The speciality suites publish their own reports (server/data/specialities/<key>/),
// and their examples are seeded from them (seed_examples.cjs --speciality <key>),
// their chained inputs re-staged from earlier rows' OUTPUTS. Until 2026-12-23 only
// the library report was read here, so a wipe deleted all 82 speciality results.
const SPEC = path.join(DATA, 'specialities');
for (const key of (fs.existsSync(SPEC) ? fs.readdirSync(SPEC) : []).sort()) {
    const rp = path.join(SPEC, key, 'library-sweep-latest.json');
    if (!fs.existsSync(rp)) continue;
    let rep;
    try { rep = JSON.parse(fs.readFileSync(rp, 'utf8')); }
    catch (e) { refuse(`${path.relative(REPO, rp)} cannot be read (${e.message}), so its outputs would be deleted.`); }
    const before = keep.size;
    keepRows(rep.results);
    console.log('speciality  %s: %d runs in the report, %d more output files to keep', key, (rep.results || []).length, keep.size - before);
}
if (lost.length) {
    const what = `${lost.length} of the ${keep.size} files the reports name are not in ${OUT}:\n`
        + lost.slice(0, 8).map(l => '  ' + l).join('\n') + (lost.length > 8 ? `\n  … and ${lost.length - 8} more` : '');
    if (!DRY && !process.argv.includes('--accept-missing')) {
        refuse(`${what}\nIf the output folder is not the one the sweep wrote to, correct it in ComfyQ first. If those files were deleted on purpose, add --accept-missing: their examples cannot be made.`);
    }
    notes.push(what + (DRY ? '\n  The real run stops here unless --accept-missing is given.' : ''));
}
console.log('');

// ------------------------------------------------------------- the job history
// First, because it is what must not travel: if anything later fails, the names and
// the prompts are gone and the pictures can be wiped again.
console.log('JOB HISTORY');
let seededExamples = 0;
{
    let Database;
    try { Database = require(path.join(REPO, 'server', 'node_modules', 'better-sqlite3')); new Database(':memory:').close(); }
    catch (e) { refuse(`the job history cannot be opened by this Node (${process.version}): ${e.message.split('\n')[0]}\nRun "npm install" in the server folder (docs/troubleshooting.md), then try again.`); }
    // The one in use, and one left at the default place by a config that has moved it.
    const files = [...new Set([local.db, path.join(DATA, 'comfyq.sqlite')].map(p => path.resolve(p)))].filter(p => fs.existsSync(p));
    if (!files.length) console.log('  none yet');
    for (const dbPath of files) {
        const before = fs.statSync(dbPath).size;
        const db = new Database(dbPath, { readonly: DRY, timeout: 2000 });
        if (!DRY) {
            // Leaving WAL needs the file to itself: it fails while any other program
            // has it open, which is exactly what must be known before the first DELETE.
            // (With it open, VACUUM cannot rewrite the file, and what was deleted stays
            // readable in it.) ComfyQ goes back to WAL when it next opens it.
            try { db.pragma('journal_mode = DELETE'); }
            catch (e) { refuse(`another program has the job history open (${e.message}):\n  ${dbPath}\nClose ComfyQ, and anything that reads the file, then try again.`); }
        }
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name).filter(t => !t.startsWith('sqlite_'));
        const counts = {};
        for (const t of tables) counts[t] = db.prepare(`SELECT COUNT(*) c FROM "${t}"`).get().c;
        if (tables.includes('jobs')) seededExamples += db.prepare("SELECT COUNT(*) c FROM jobs WHERE user_id = 'examples'").get().c;
        console.log('  %s', dbPath);
        console.log('  tables: %s', JSON.stringify(counts));
        if (!DRY) {
            db.pragma('secure_delete = ON');
            db.transaction(() => { for (const t of tables) db.prepare(`DELETE FROM "${t}"`).run(); })();
            db.exec('VACUUM');
        }
        db.close();
        const after = DRY ? before : fs.statSync(dbPath).size;
        console.log('  ' + 'cleared'.padEnd(34) + ' ' + String(Object.values(counts).reduce((a, c) => a + c, 0)).padStart(5)
            + ' rows     ' + gb(before) + ' -> ' + gb(after));
        freed += before - after;
    }
}

// ------------------------------------------------------------------- the wipe
console.log('OUTPUT  (keeping only what the report points at)');
{
    let n = 0, b = 0, kept = 0;
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const q = path.join(d, e.name);
            if (e.isDirectory()) { walk(q); continue; }
            if (keep.has(path.resolve(q).toLowerCase())) { kept++; continue; }
            try { b += fs.statSync(q).size; } catch { continue; }
            n++; rmFile(q);
        }
    };
    if (fs.existsSync(OUT)) walk(OUT);
    // A folder left empty still carries its name, and those are people's batch titles.
    const prune = (d, top) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) prune(path.join(d, e.name), false);
        if (!top && !fs.readdirSync(d).length) { try { fs.rmdirSync(d); } catch (e) { notes.push(`could not remove ${d}: ${e.message}`); } }
    };
    if (!DRY && fs.existsSync(OUT)) prune(OUT, true);
    console.log('  ' + 'past sessions + stale sweeps'.padEnd(34) + ' ' + String(n).padStart(5)
        + ' files  ' + gb(b) + '   (' + kept + ' kept as examples)');
}

console.log('\nINPUT  (ComfyQ uploads only)');
{
    // What ComfyQ stages in ComfyUI/input: students' uploads (comfyq_session__),
    // the per-run copies (comfyq__), a storyboard's chained frames, copied from
    // students' results (comfyq_chain__), and what a batch was preparing when it was
    // cut (comfyq_batchprep_). comfyq_placeholder.png stays: it is infrastructure.
    const STAGED = /^comfyq_(session|chain)__|^comfyq__|^comfyq_batchprep_/;
    let n = 0, b = 0;
    if (fs.existsSync(INP)) for (const e of fs.readdirSync(INP, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        if (!STAGED.test(e.name)) continue;
        const q = path.join(INP, e.name);
        try { b += fs.statSync(q).size; } catch { continue; }
        n++; rmFile(q);
    }
    console.log('  ' + 'uploads + storyboard frames'.padEnd(34) + ' ' + String(n).padStart(5) + ' files  ' + gb(b));
    // ★ The examples' inputs are staged under the same `comfyq_session__` prefix
    // a real booking uses, which is the whole point of them -- so a wipe run
    // AFTER seeding strips them and leaves every example pointing at a file that
    // is not there. Say so rather than leaving it to be discovered.
    if (seededExamples) {
        // The job history is emptied further down, so the example jobs themselves
        // go too -- not only their inputs.
        notes.push(`${seededExamples} seeded examples were in the job history; the history has been emptied `
            + `and their input files cleared with everybody else's. Run tools/maintenance/seed_examples.cjs --replace `
            + `again to put them back, and seed_examples.cjs --speciality <key> --replace for each speciality `
            + `(docs/cloning-the-drive.md, step 4) -- seeding belongs AFTER this script, not before.`);
    }
    rmTree(path.join(INP, 'clipspace'), "ComfyUI's mask-editor scratch");
    let own = 0, ownB = 0;
    const walkOwn = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const q = path.join(d, e.name);
            if (e.isDirectory()) { if (e.name !== 'clipspace') walkOwn(q); continue; }
            // Skip what the wipe removes above (still there in a --dry run) and
            // the placeholder; a file that only LOOKS like ComfyQ's is counted.
            if (STAGED.test(e.name) || e.name === 'comfyq_placeholder.png') continue;
            try { ownB += fs.statSync(q).size; own++; } catch { /* ignore */ }
        }
    };
    if (fs.existsSync(INP)) walkOwn(INP);
    if (own) notes.push(`left alone: ${own} files (${gb(ownB)}) in ComfyUI/input that ComfyQ did not put there — `
        + `the owner's own test material. Delete by hand if the clone should not carry it.`);
}
// ★ Not removed, but named: these can hold people's pictures and names too, and
// nothing said so until 2026-12-30.
{
    const training = path.resolve(COMFY, '..', '..', 'ComfyUI_windows_training');
    const kept = [
        [path.join(training, 'datasets'), 'training pictures and their captions'],
        [path.join(training, 'ComfyUI', 'output'), 'pictures made to test the trained styles, and the training checkpoints'],
        [path.join(training, 'logs'), "the training ComfyUI's logs"],
        [path.join(DATA, 'training'), 'the list of training runs and datasets'],
    ].map(([p, what]) => ({ p, what, ...treeSize(p) })).filter(t => t.n);
    if (kept.length) notes.push('left alone: what the Training tab made, which may show people or their work:\n'
        + kept.map(t => `    ${t.p}  (${t.n} files, ${gb(t.b)}: ${t.what})`).join('\n')
        + '\n  Delete by hand what the clone should not carry.');
    const user = path.join(COMFY, 'user');
    const own = (fs.existsSync(user) ? fs.readdirSync(user) : []).filter(f => /^comfyui.*\.(log|db|db-shm|db-wal|db\.bkp)$/i.test(f));
    if (own.length) notes.push(`left alone: ComfyUI's own logs and database, ${own.length} files in ${user} (comfyui*.log, comfyui.db*). `
        + `They name past results, and a result is named after the person who booked it. With ComfyUI stopped they can be deleted: it makes new ones.`);
}

console.log('\nELSEWHERE');
rmTree(path.join(COMFY, 'comfyq_ingredients'), 'per-job ingredient snapshots');
rmTree(path.join(COMFY, 'temp'), "ComfyUI's temp dir");
// .comfyq-lanes also holds the registry and the console logs of the ComfyUI
// that is running right now (the main one included), which outlives ComfyQ.
// Those stay; the lanes and logs of ComfyUIs that are gone are residue.
{
    const lanesDir = path.join(REPO, '.comfyq-lanes');
    const label = 'lane state + ComfyUI logs';
    if (!fs.existsSync(lanesDir)) console.log('  ' + label.padEnd(34) + ' absent');
    else {
        const plan = planLaneWipe(lanesDir);
        let n = 0, b = 0;
        for (const p of plan.remove) {
            let isDir = false;
            try { isDir = fs.statSync(p).isDirectory(); } catch { continue; }
            if (isDir) { const g = rmTreeQuiet(p, label); n += g.n; b += g.b; }
            else {
                const before = removed, size = (() => { try { return fs.statSync(p).size; } catch { return 0; } })();
                rmFile(p);
                if (removed > before) { n++; b += size; }
            }
        }
        console.log('  ' + label.padEnd(34) + ' ' + String(n).padStart(5) + ' files  ' + gb(b)
            + (plan.livePorts.length ? `   (kept: the running ComfyUI on port ${plan.livePorts.join(', ')})` : ''));
        // A running ComfyUI's console names the results it writes, as its own log does.
        if (plan.livePorts.length) notes.push('ComfyUI is running, so its console log was kept. Stop it (Manage ComfyUI → Stop ComfyUI) and run this again before imaging.');
        if (plan.unreadable) notes.push(`.comfyq-lanes was left as it is: its processes.json cannot be read, so whether a ComfyUI is running is unknown. With every ComfyUI stopped, delete the folder by hand: ${lanesDir}`);
    }
}
rmTree(path.join(REPO, 'logs'), 'old logs/ (nothing writes it now)');

// Stale per-run sweep records: they describe libraries that no longer match
// (two of them still list bundles that have since been removed).
{
    // ★ Keep the run records BEHIND the published report, drop the ones it
    // superseded. Keying this on a field of the report was wrong: a merged
    // report does not carry `recoveredFrom`, so the rule would have deleted
    // today's own records along with the stale ones. The report's earliest row
    // is a fact it always has.
    const oldestRow = (pub.results || []).reduce((min, r) => {
        const t = Date.parse(r.startedAt || '');
        return t && (!min || t < min) ? t : min;
    }, 0);
    const keepAfter = oldestRow ? oldestRow - 3600e3 : 0;   // an hour of slack
    let n = 0, b = 0;
    for (const f of fs.readdirSync(DATA)) {
        if (!/^library-sweep-.*\.jsonl$/.test(f)) continue;
        try { if (keepAfter && fs.statSync(path.join(DATA, f)).mtimeMs >= keepAfter) continue; }
        catch { continue; }
        const q = path.join(DATA, f);
        try { b += fs.statSync(q).size; } catch { continue; }
        n++; rmFile(q);
    }
    console.log('  ' + 'superseded sweep run records'.padEnd(34) + ' ' + String(n).padStart(5) + ' files  ' + gb(b));
}

// ------------------------------------------------- partial downloads
// A cancelled or failed download leaves <name>.part (and .part.json) under models/. It is ours, it
// is never a model (only a finished download is renamed), and a clone gains
// nothing from half a file.
{
    console.log('\nMODELS  (partial downloads)');
    let n = 0, b = 0;
    const walk = (d) => {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            const q = path.join(d, e.name);
            if (e.isDirectory()) { walk(q); continue; }
            if (!e.isFile() || !/\.part(\.json)?$/i.test(e.name)) continue;
            try { b += fs.statSync(q).size; } catch { continue; }
            n++; rmFile(q);
        }
    };
    walk(path.join(COMFY, 'models'));
    console.log('  ' + '.part files'.padEnd(34) + ' ' + String(n).padStart(5) + ' files  ' + gb(b));
}

// --------------------------------------------------------------- serving state
{
    const marker = path.join(DATA, '.serving');
    const oneShot = path.join(DATA, '.boot-student');
    for (const [p, label] of [[marker, '.serving (standing intent)'], [oneShot, '.boot-student (one-shot)'], [path.join(DATA, '.serve-error'), '.serve-error (why serving last failed)']]) {
        if (fs.existsSync(p)) { if (!DRY) fs.unlinkSync(p); console.log('\n  %s %s', DRY ? 'would remove' : 'removed', label); }
    }
    if (!fs.existsSync(marker)) console.log('\nserving     marker absent: a cloned machine boots into admin mode');
}

// ------------------------------------------------------------------- secrets
// Not cleared here -- whether a clone should carry them is the owner's call --
// but never let one travel unnoticed. The key is named, never the value.
for (const [key, val] of [
    ['comfy_ui.hf_token', cfg.comfy_ui?.hf_token],
    ['auth.adminPasswordHash', cfg.auth?.adminPasswordHash],
    ['auth.accessPasswordHash', cfg.auth?.accessPasswordHash],
]) {
    if (val) notes.push(`config.json still carries ${key}. It travels to every machine written from this `
        + `image (docs/cloning-the-drive.md, step 5) -- clear it before imaging if the clones should not have it.`);
}
// configManager keeps earlier copies beside config.json (config.json.v1.bak when
// it archives an old format, config.json.broken-<n>.bak when it sets a broken one
// aside) and writes through config.json.tmp; a hand-made config.json.bak is the
// same thing. Any of them can hold the same secrets. Named, never deleted: same
// owner's call as above.
for (const name of fs.readdirSync(REPO)) {
    if (/^config\.json\.(.*\.)?bak$/.test(name) || name === 'config.json.tmp') {
        notes.push(`${name} is a kept copy of an earlier config.json and may carry the same secrets (password `
            + `hashes, hf_token). It travels to every machine written from this image; delete it before imaging `
            + `if the clones should not have it.`);
    }
}

console.log('\n----------------------------------------------------------------');
console.log((DRY ? 'WOULD REMOVE ' : 'removed ') + removed + ' files, ' + gb(freed) + ' reclaimed');
for (const n of notes) console.log('\n! ' + n);
if (DRY) console.log('\n(dry run - nothing was deleted)');
if (notes.some(n => n.startsWith('could not remove'))) process.exitCode = 1;
}
main().catch(e => { console.error(`\nStopped: ${e.message}\nThe job history is cleared first and the files after it, so running this again finishes the work.`); process.exit(1); });
