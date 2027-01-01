/**
 * Turn the library sweep into a browsable showcase.
 *
 * The sweep runs every workflow once and keeps what each produced, but it runs
 * through the calibrator rather than the queue -- so none of it is a JOB, and
 * none of it appears in the client's all-jobs view. This writes one COMPLETED
 * job per workflow pointing at the sweep's own result and the settings that
 * produced it, under a dedicated `examples` user, so anyone opening a freshly
 * cloned machine can see what the rig can do and exactly how each was made.
 *
 * Four things make it durable, each of which a naive version gets wrong:
 *
 *  - The sweep stages its media inputs under the `comfyq__` prefix
 *    (`comfyq__<run token>__<name>`): calibration deletes them when the run
 *    ends, and the `comfyq__` prefix is what InputUploader.sweepStale() deletes
 *    after ~30 minutes anyway. So each input is re-staged from its ORIGINAL
 *    source file under the durable `comfyq_session__` prefix -- the prefix a
 *    real booking uses and the one the sweeper leaves alone.
 *  - The staged name follows ComfyQ's own upload convention
 *    (`comfyq_session__<n>_<n>__<original>`), because ingredientsStore parses
 *    the original filename back out of it for the "Imported media" list.
 *  - The output's kind comes from ComfyQ's classifier, not the sweep's: the
 *    sweep calls a `.spz` Gaussian splat `model3d`, which would route it to
 *    the mesh viewer instead of the splat viewer.
 *  - A parameter's value must be the staged filename, not the asset's path,
 *    because that is what the form recalls and what /input-media serves.
 *
 * No ingredients snapshot is written: these jobs never pass through the
 * executor, and the "Download ingredients" zip is built live from the staged
 * inputs instead (routes/jobs.js) — one copy on disk however many examples
 * share it.
 *
 * Usage: node seed_examples.cjs [--dry] [--only a,b] [--replace] [--speciality <key>]
 *
 *  --replace  delete the `examples` jobs of every bundle that gets a new one, in
 *             the same step that writes the new ones, so a re-run REPLACES that
 *             bundle's example instead of adding a second one. A bundle that gets
 *             none (its run failed, or its result is not on the disk) keeps the
 *             example it had. Only the job rows go: their inputs stay staged
 *             (another example may share one) and their outputs stay on disk.
 *             The showcase never deletes a speciality's examples.
 *  --speciality <key>  seed the examples of a field of study instead of the
 *             showcase: every clean run of tools/test-suite/speciality-<key>.suite.csv,
 *             read from server/data/specialities/<key>/ (run-suite --data-dir), a
 *             card's second and third runs included. They sit BESIDE the card's
 *             showcase example, marked created_by "speciality:<key>". With
 *             --replace, a card's earlier examples for that speciality go together
 *             (an example does not record which run made it, so --only cannot
 *             narrow a replace here, and the two are refused together), and so do
 *             those of a card its suite no longer has.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { localConfig, REPO } = require(path.join(__dirname, 'localConfig.cjs'));
const Database = require(path.join(REPO, 'server', 'node_modules', 'better-sqlite3'));
const { classify } = require(path.join(REPO, 'server', 'media', 'mediaTypes'));
const { followRows } = require(path.join(REPO, 'server', 'benchmark', 'reportPaths'));
// It writes into the queue by default, so an option it does not know (a typo,
// --help) stops it before anything is touched.
{
    const args = process.argv.slice(2);
    const bad = args.filter((a, i) => a.startsWith('-') && !['--dry', '--replace', '--only', '--speciality'].includes(a) && !a.startsWith('--only='));
    const onlyAt = args.indexOf('--only');
    const specAt = args.indexOf('--speciality');
    const why = bad.length ? `Unknown option ${bad.join(', ')}.`
        : onlyAt >= 0 && (!args[onlyAt + 1] || args[onlyAt + 1].startsWith('-')) ? '--only needs a list of bundles.'
        : specAt >= 0 && !/^[a-z][a-z-]*$/.test(args[specAt + 1] || '') ? '--speciality needs a key (scenography, interior, ...).'
        : specAt >= 0 && args.includes('--replace') && (onlyAt >= 0 || args.some(a => a.startsWith('--only='))) ? '--replace with --speciality replaces the whole speciality; it cannot be narrowed with --only.'
        : null;
    if (why) {
        console.error(why + ' Nothing was written.');
        console.error('Usage: node tools/maintenance/seed_examples.cjs [--dry] [--only a,b] [--replace] [--speciality <key>]');
        process.exit(1);
    }
}
const DRY = process.argv.includes('--dry');
let local;
try { local = localConfig(); } catch (e) { console.error(`${e.message}. Nothing was written.`); process.exit(1); }
const { input: INP, db: DB } = local;
const USER = 'examples';
// `--only a,b,c` seeds just those bundles. Seeding INSERTS rather than
// replaces, so when a few bundles are added to an existing showcase, re-running
// the whole thing would duplicate every example and orphan every input it had
// already staged. Naming the new ones avoids both.
const onlyArg = (process.argv.find(a => a.startsWith('--only=')) || '').slice('--only='.length)
    || (process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '');
const ONLY = onlyArg ? new Set(onlyArg.split(',').map(s => s.trim()).filter(Boolean)) : null;
const REPLACE = process.argv.includes('--replace');
// A field of study (tools/test-suite/speciality-<key>.suite.csv), or null for the showcase.
const SPECIALITY = process.argv.includes('--speciality') ? process.argv[process.argv.indexOf('--speciality') + 1] : null;
const CREATED_BY = SPECIALITY ? `speciality:${SPECIALITY}` : 'library-sweep';
if (SPECIALITY && !fs.existsSync(path.join(REPO, 'tools', 'test-suite', `speciality-${SPECIALITY}.suite.csv`))) {
    console.error(`no suite tools/test-suite/speciality-${SPECIALITY}.suite.csv. Nothing was written.`);
    process.exit(1);
}

// The run the sweep published is the showcase: one row per bundle, merged over
// previous runs, which is exactly the 61-row picture the report serves.
const latest = SPECIALITY
    ? path.join(REPO, 'server', 'data', 'specialities', SPECIALITY, 'library-sweep-latest.json')
    : path.join(REPO, 'server', 'data', 'library-sweep-latest.json');
if (!fs.existsSync(latest)) { console.error('no published sweep at ' + latest); process.exit(1); }
const pub = JSON.parse(fs.readFileSync(latest, 'utf8'));
// The files where they are now: the report may have been made under another drive letter.
let rows = followRows(pub.results || pub.rows || [], local.cfg.comfy_ui);
console.log('sweep       %s  (%d bundles, finished %s)', path.basename(latest), rows.length, pub.finishedAt || '?');

// Captions are read from the suite FILE at seeding time, not only from the run
// record: a caption is a claim about the result, and it is often only after a
// run has been looked at that its wording can be made true (a purr that came out
// inaudible, a crop the caption promised away). ★ But only when the published row
// IS the run that file entry describes — same prompts, same inputs. A row left
// over from an older version of the suite keeps its own note; the current file's
// caption would describe a different result. Every caption taken from the file
// is printed.
const { loadSuite } = require(path.join(REPO, 'server', 'benchmark', 'suitePlan'));
// The same-run check and the output filter live in exampleRules.cjs, where they
// are tested (exampleRules.test.cjs).
const { sameRun, showableOutputs, wholeValue } = require(path.join(__dirname, 'exampleRules.cjs'));
// A speciality is a project told in the order of its table. The report keeps every run it ever saw, in the order
// they ran: a row taken out of the table would come back, and one run again would be shown after the end.
if (SPECIALITY) {
    const suite = loadSuite(`speciality-${SPECIALITY}`);
    // A row that cannot be read would pass for one taken out, and --replace would remove its example.
    if (suite.loadErrors?.length) { console.error(`the table of the speciality has errors: ${suite.loadErrors.slice(0, 5).join('; ')}. Nothing was written.`); process.exit(1); }
    const table = suite.runs.map(run => run.id);
    const gone = rows.filter(r => !table.includes(r.id)).map(r => r.id);
    if (gone.length) console.log('left out    %d run(s) the table no longer has: %s', gone.length, gone.join(', '));
    rows = table.map(id => rows.find(r => r.id === id)).filter(Boolean);
    // --replace would empty the speciality.
    if (!rows.length) { console.error('no run of this report is in the table of the speciality. Nothing was written.'); process.exit(1); }
}
const suiteRuns = new Map();
const captionFor = (r) => {
    const name = r.suite?.name;
    if (!name) return null;
    if (!suiteRuns.has(name)) {
        const m = new Map();
        // Keyed by run id: a card's own run is its card id, so the showcase reads
        // it as before, and a speciality's `card@variant` runs are found too.
        try { for (const run of loadSuite(name).runs) m.set(run.id, run); }
        catch { /* the suite file is gone: keep the run's own notes */ }
        suiteRuns.set(name, m);
    }
    const fileRuns = suiteRuns.get(name);
    const fileRun = fileRuns.get(r.id);
    if (fileRun && fileRun.note && sameRun(fileRun, r, { rows, fileRuns })) return fileRun.note;
    return r.suite?.note || null;
};
const captionsChanged = [];

// Graph literals, for the one case the sweep row cannot answer: a prompt over
// 2000 characters is truncated in the report.
const literalOf = (id, node) => {
    try {
        const g = JSON.parse(fs.readFileSync(path.join(REPO, 'workflows', id, id + '.api.json'), 'utf8'));
        const parts = String(node).split('.');
        const field = parts.pop();
        const nodeId = parts.join('.');
        return g[nodeId] && g[nodeId].inputs ? g[nodeId].inputs[field] : undefined;
    } catch { return undefined; }
};

// Stage an input durably, sharing one copy between every example that used it.
let stageN = 0;
const stagedCache = new Map();
function stage(src) {
    if (stagedCache.has(src)) return stagedCache.get(src);
    const base = path.basename(src);
    const size = fs.statSync(src).size;
    let name = 'comfyq_session__0_0__' + base;
    for (let i = 1; ; i++) {
        const dest = path.join(INP, name);
        if (!fs.existsSync(dest)) { if (!DRY) { fs.copyFileSync(src, dest); stageN++; } break; }
        if (fs.statSync(dest).size === size) break;            // already there, same file
        name = 'comfyq_session__0_' + i + '__' + base;         // same name, different file
    }
    stagedCache.set(src, name);
    return name;
}

// A dry run reads it too, to say what would be replaced.
const db = fs.existsSync(DB) ? new Database(DB, { readonly: DRY }) : null;
if (!db && !DRY) { console.error(`there is no job history at ${DB} yet: start ComfyQ once and serve a workflow. Nothing was written.`); process.exit(1); }
const insert = !DRY && db.prepare(
    'INSERT INTO jobs (id,user_id,workflow_id,workflow_version,status,scheduled_at,'
    + 'started_at,finished_at,prompt_id,prompt,param_values,input_files,outputs,progress,'
    + 'current_node,error_reason,error_phase,created_by,created_at,batch_label) '
    + "VALUES (@id,@user_id,@workflow_id,NULL,'completed',@at,@at,@fin,NULL,@prompt,"
    + "@param_values,'[]',@outputs,@progress,NULL,NULL,NULL,@created_by,@at,@caption)");

let made = 0, noOutput = 0, failedRow = 0, replaced = 0;
const lostInputs = [];
const skipped = [];

// A value a report from before 2026-11-09 cut short, made whole only when that
// can be known (exampleRules.wholeValue): three of four long prompts would
// otherwise have been seeded with the card's default prompt.
const wholeOf = (r, ing) => wholeValue(ing, literalOf(r.variantOf || r.id, ing.node));

// The card's hiddenOutputNodes: what a student's job never shows (outputCollector)
// is not shown on its example either.
const hiddenOf = (id) => {
    try {
        const m = JSON.parse(fs.readFileSync(path.join(REPO, 'workflows', id, id + '.meta.json'), 'utf8'));
        return Array.isArray(m.hiddenOutputNodes) ? m.hiddenOutputNodes : [];
    } catch { return []; }
};
const cutBeyondRepair = (r) => (r.ingredients || []).filter(ing => ing.truncated && wholeOf(r, ing) === null);

// A speciality seeds every run of its suite, a card's variants included: each
// one is an example made for that field.
const seedsRow = (r) => (SPECIALITY || !r.variantOf) && (!ONLY || ONLY.has(r.id));
const cardOf = (r) => r.variantOf || r.id;
// Every new example is made here first; the database is touched once, at the end.
const fresh = [];
for (const r of rows) {
    if (!seedsRow(r)) continue;    // a showcase variant is a test-only run: it never becomes an example
    if (!r.ok) { failedRow++; skipped.push(r.id + (r.skipped ? ' (a test-suite input was missing)' : ' (the sweep run failed)')); continue; }
    const cut = cutBeyondRepair(r);
    if (cut.length) {
        skipped.push(`${r.id} (the report cut ${cut.map(i => `${i.key} at ${String(i.value || '').length} of ${i.truncated} characters`).join(', ')})`);
        continue;
    }

    // Outputs. `file` is already output-root-relative, which is what /images
    // serves; kind and mime come from ComfyQ's classifier so each result lands
    // in the right viewer. Stray text tiles ("3", a tensor shape) and VHS's
    // first-frame PNG are left out: a student opening the example should see
    // what the card is for.
    const outputs = [];
    for (const o of showableOutputs(r.outputs, hiddenOf(r.variantOf || r.id))) {
        if (o.kind === 'text') {
            const m = String(o.file || '').match(/node (\S+)/);
            outputs.push({
                kind: 'text', mime: 'text/plain', filename: null, subfolder: '',
                type: 'output', nodeId: m ? m[1] : null, sizeBytes: null, text: o.text,
            });
            continue;
        }
        if (!o.file || !o.path || !fs.existsSync(o.path)) continue;
        const c = classify(o.file);
        outputs.push({
            kind: c.kind, mime: c.mime, filename: o.file, subfolder: '',
            type: 'output', nodeId: null,
            sizeBytes: o.bytes != null ? o.bytes : fs.statSync(o.path).size,
        });
    }
    if (!outputs.length) { noOutput++; skipped.push(r.id + ' (produced nothing to show)'); continue; }

    // Parameters: the EFFECTIVE values the sweep recorded -- which is the point,
    // because calibration sends only the media and a seed, so most values are
    // the graph's own literal and would be blank in a list built from the sent
    // parameters alone.
    const params = {};
    let prompt = null;
    for (const ing of (r.ingredients || [])) {
        let v = ing.value;
        if (ing.truncated) v = wholeOf(r, ing);   // never null here: such rows were skipped
        const isMedia = ['image', 'video', 'audio', 'mask', 'model3d'].includes(ing.type);
        if (ing.sourcePath && fs.existsSync(ing.sourcePath)) {
            v = stage(ing.sourcePath);
        } else if (isMedia && typeof v === 'string' && /^comfyq_/.test(v)) {
            // ★ The value is the sweep's own staged copy, under the `comfyq__`
            // prefix the uploader sweeps away -- and the wipe removes it too. With
            // no original to re-stage from, recording it would leave the example
            // pointing at a file that is not there. Say so instead.
            lostInputs.push(r.id + ' / ' + ing.key);
            continue;
        }
        if (v === undefined) continue;
        params[ing.key] = v;
        if (!prompt && ing.type === 'textarea' && typeof v === 'string' && v.trim()
            && !/negative/i.test(ing.key) && !/negative/i.test(ing.label || '')) prompt = v;
    }

    const at = Date.parse(r.startedAt || '') || Date.parse(pub.startedAt || '') || 0;
    const fin = Date.parse(r.finishedAt || '') || at + (r.wallSec || 10) * 1000;
    if (!at) { skipped.push(r.id + ' (no timestamp)'); continue; }
    const steps = r.steps || 1;
    const caption = captionFor(r);
    if (caption && r.suite?.note && caption !== r.suite.note) captionsChanged.push(r.id);
    fresh.push({
        id: crypto.randomUUID(), user_id: USER, workflow_id: r.variantOf || r.id,
        created_by: CREATED_BY,
        at, fin, prompt,
        param_values: JSON.stringify(params),
        outputs: JSON.stringify(outputs),
        progress: JSON.stringify({ stepsDone: steps, stepsTotal: steps }),
        // What this example shows — the test suite's note for the run, so a
        // student opening it learns what to look at (shown in the lightbox
        // and on the card's "See an example").
        caption,
    });
    made++;
}
// The pages show a speciality by date: each example is at least a second after the one before it in the table.
if (SPECIALITY) fresh.forEach((e, i) => {
    const late = i ? fresh[i - 1].at + 1000 - e.at : 0;
    if (late > 0) { e.at += late; e.fin += late; }
});

// ★ Replace, then write, in one step. The earlier examples used to be deleted first,
// for every row that looked seedable; a row whose result was not on the disk then
// lost its example and got none, and a speciality lost them all while the run said
// "its old example is kept". After a change of drive letter that was every one.
const newCards = new Set(fresh.map(f => f.workflow_id));
const inReport = new Set(rows.filter(seedsRow).map(cardOf));
let keptOld = 0;
if (db) {
    // ★ The showcase never touches a card's speciality examples: they sit beside it
    // and are replaced by their own --speciality run.
    const mine = db.prepare('SELECT id, workflow_id, created_by FROM jobs WHERE user_id = ?').all(USER)
        .filter(j => (SPECIALITY ? j.created_by === CREATED_BY : !String(j.created_by || '').startsWith('speciality:')));
    const old = !REPLACE ? [] : mine.filter(j => newCards.has(j.workflow_id) || (SPECIALITY && !inReport.has(j.workflow_id)));
    replaced = old.length;
    if (REPLACE) keptOld = mine.filter(j => inReport.has(j.workflow_id) && !newCards.has(j.workflow_id)).length;
    if (!DRY) {
        const del = db.prepare('DELETE FROM jobs WHERE id = ?');
        db.transaction(() => { for (const j of old) del.run(j.id); for (const f of fresh) insert.run(f); })();
    }
}

if (REPLACE) console.log('replaced    %d earlier example job(s)%s', replaced, DRY ? ' would go' : '');
if (keptOld) console.log('kept        %d earlier example job(s) of cards that got no new one', keptOld);
if (captionsChanged.length) {
    console.log('captions    %d corrected in the suite file since their run: %s',
        captionsChanged.length, captionsChanged.join(', '));
}
console.log('examples    %d jobs written as user "%s"%s', made, USER, SPECIALITY ? ` for the speciality ${SPECIALITY}` : '');
console.log('inputs      %d media files staged durably (%d distinct sources)', stageN, stagedCache.size);
if (lostInputs.length) {
    console.log('            ⚠ %d input(s) had no original to re-stage and were left out of their example:',
        lostInputs.length);
    for (const l of lostInputs) console.log('              - ' + l);
}
if (skipped.length) {
    console.log('skipped     %d (%d failed runs, %d nothing to show)', skipped.length, failedRow, noOutput);
    for (const s of skipped) console.log('              - ' + s);
}
if (DRY) console.log('\n(dry run - nothing written)');
// The pictures of the examples' 3D models, for Discovery's cards and its Gallery. Without a browser on this
// computer it says so, and the examples are made all the same.
else require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'example_stills.cjs')], { stdio: 'inherit' });
