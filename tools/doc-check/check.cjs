#!/usr/bin/env node
// Do the docs and the code tell the same story? (docs/doc-audit-2026-12.md)
//
//   node tools/doc-check/check.cjs            check the living docs, print what does not hold
//   node tools/doc-check/check.cjs --json     the same, as JSON
//   node tools/doc-check/check.cjs --all      also list what the dated records point at (never fails)
//
// Reads only. Checks, in every living doc (the list below):
//   - every relative link (its #heading too), and every repo path written in backticks, exists;
//   - every route written as `GET /x/:id` is one the server mounts (read from
//     server/index.js and the routers it mounts);
//   - every `npm run <script>` is a script of one of the package.json files;
//   - every --flag given to one of our own scripts (`node tools/….cjs --flag`) is
//     a flag that script reads;
//   - the counts CLAUDE.md states for the library (bundles, experimental cards), and
//     the library size README.md states;
//   - CLAUDE.md, which every session loads whole, stays short.
// Exit 0: all hold. 1: something does not. 2: a check could not run (loud, never "nothing found").
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const ARGS = require.main === module ? process.argv.slice(2) : [];
const KNOWN = new Set(['--json', '--all']);
const unknown = ARGS.filter(a => !KNOWN.has(a));
if (unknown.length) {
    console.error(`doc-check: unknown argument(s): ${unknown.join(' ')}. Known: ${[...KNOWN].join(' ')} (it only reads; usage is at the top of this file).`);
    process.exit(2);
}
const AS_JSON = ARGS.includes('--json');
const ALL = ARGS.includes('--all');

// Dated records: they say what was true on their date (docs/doc-audit-2026-12.md).
const DATED = [
    /^PROJECT-HISTORY\.md$/, /^implementation_plan\.md$/, /^docs\/review-2026-11-05\.md$/,
    /^docs\/worklist-2026-11-04\.md$/, /^docs\/showcase-research\//, /^docs\/showcase-feedback-2026-11-09\.md$/,
    /^docs\/workflow-assessment\.md$/, /^docs\/workflow-redundancy\.md$/, /^docs\/card-names-proposal-2026-11-27\.md$/,
    /^tools\/maintenance\/model-audit\/completeness-review\.md$/, /^batch-skill\/examples\//, /^server\/storyboard\/fixtures\//,
    /^docs\/doc-audit-2026-12\.md$/, /^workflows\/_candidate_workflows\//,
];
const isDated = (rel) => DATED.some(re => re.test(rel));

const problems = [];      // { file, line, kind, text }
const checkedCount = { link: 0, path: 0, route: 0, npm: 0, flag: 0 };   // how many claims of each kind were looked at
const notes = [];         // same shape, for dated records (--all)
const cannot = [];        // checks that could not run
const addFinding = (rel, line, kind, text) => (isDated(rel) ? notes : problems).push({ file: rel, line, kind, text });

function gitFiles(pattern) {
    const { execFileSync } = require('child_process');
    try {
        return execFileSync('git', ['ls-files', '-z', '--', pattern], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    } catch (e) {
        cannot.push(`git ls-files failed: ${e.message}`);
        return [];
    }
}

// --- the routes the server mounts ---------------------------------------------

function mountedRoutes() {
    const indexSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
    const requireOf = new Map();          // identifier → file
    for (const m of indexSrc.matchAll(/const\s+(?:\{\s*([^}]+)\}|(\w+))\s*=\s*require\('(\.[^']+)'\)/g)) {
        const file = path.join(ROOT, 'server', m[3].replace(/^\.\//, '') + (m[3].endsWith('.js') ? '' : '.js'));
        if (m[2]) requireOf.set(m[2], file);
        if (m[1]) for (const part of m[1].split(',')) {
            const [orig, alias] = part.split(':').map(s => s.trim());
            if (orig) requireOf.set(alias || orig, file);
        }
    }
    const routes = [];
    for (const m of indexSrc.matchAll(/app\.use\(\s*(?:'([^']*)'\s*,\s*)?(?:[\w.]+\s*,\s*)*(\w+)(?:\.makeRouter)?\(/g)) {
        const prefix = m[1] || '';
        const file = requireOf.get(m[2]);
        if (!file || !fs.existsSync(file)) continue;
        const src = fs.readFileSync(file, 'utf8');
        for (const r of src.matchAll(/router\.(get|post|put|delete|patch)\(\s*'([^']+)'/g)) {
            routes.push({ method: r[1].toUpperCase(), path: (prefix + (r[2] === '/' ? '' : r[2])) || '/', file: path.relative(ROOT, file) });
        }
    }
    if (routes.length < 50) cannot.push(`only ${routes.length} routes found in server/index.js's routers: the route reader is broken`);
    return routes;
}

// "/admin/workflows/:id/meta" and "/admin/workflows/<id>/meta" → the same shape.
const routeShape = (p) => p.split('?')[0].replace(/\(\*\)$/, '').replace(/\/+$/, '').split('/')
    .map(seg => (/^(:|<|\{)/.test(seg) || seg === '*' ? '*' : seg)).join('/') || '/';

// --- package scripts and flags --------------------------------------------------

function npmScripts() {
    const out = new Set();
    for (const dir of ['', 'server', 'client', 'desktop']) {
        const p = path.join(ROOT, dir, 'package.json');
        try { Object.keys(JSON.parse(fs.readFileSync(p, 'utf8')).scripts || {}).forEach(s => out.add(s)); }
        catch { if (dir === '') cannot.push(`cannot read ${p}`); }
    }
    return out;
}

// --- the library's counts ------------------------------------------------------

function libraryCounts() {
    const dir = path.join(ROOT, 'workflows');
    let bundles = 0, experimental = 0;
    for (const id of fs.readdirSync(dir)) {
        if (id.startsWith('_') || id.startsWith('.')) continue;
        const meta = path.join(dir, id, `${id}.meta.json`);
        if (!fs.existsSync(meta)) continue;
        bundles++;
        try { if (JSON.parse(fs.readFileSync(meta, 'utf8')).experimental === true) experimental++; }
        catch { problems.push({ file: path.relative(ROOT, meta), line: 1, kind: 'meta', text: 'not valid JSON' }); }
    }
    return { bundles, experimental };
}

// Every session loads CLAUDE.md whole. It was cut from 540 KB to 43 on 2026-11-06, with a
// line that said "keep it small", and was 86 KB on 2026-12-30: so the limit is checked.
const CORE_MAX_BYTES = 16 * 1024;
function coreTooLong(text) {
    const size = Buffer.byteLength(text);
    return size <= CORE_MAX_BYTES ? null
        : `is ${Math.round(size / 1024)} KB, over ${CORE_MAX_BYTES / 1024}: move the detail to a file of docs/context/, and what happened to PROJECT-HISTORY.md`;
}

// --- one doc -------------------------------------------------------------------

// Windows opens README.MD for readme.md; GitHub and Linux do not. (A path that goes
// through a junction has another real name: only the letter case is compared.)
function existsAsWritten(p) {
    if (!fs.existsSync(p)) return false;
    const real = fs.realpathSync.native(p), said = path.resolve(p);
    return real.toLowerCase() !== said.toLowerCase() || real.slice(1) === said.slice(1);
}

// Every link of a line of markdown: [x](a.md), [x](<a b.md>), [ref]: a.md, src="a.png", href="a.md".
const LINK_RX = [/\]\(<([^>]+)>(?:\s+"[^"]*")?\)/g, /\]\(([^)\s<]+)(?:\s+"[^"]*")?\)/g, /^\s*\[[^\]^][^\]]*\]:\s*<?([^\s>]+)>?/g, /\b(?:src|href)="([^"]+)"/g];

const REPO_ROOTS = /^(server|client|tools|docs|workflows|desktop|batch-skill)\//;

// The anchors GitHub gives a markdown file's headings: lower case, punctuation dropped,
// each space a dash, a repeated heading numbered.
function anchorsOf(file) {
    const seen = new Map(), out = new Set();
    let fence = false;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (/^\s*```/.test(line)) { fence = !fence; continue; }
        const h = !fence && /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
        if (!h) continue;
        const slug = h[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
        const k = seen.get(slug) || 0;
        seen.set(slug, k + 1);
        out.add(k ? `${slug}-${k}` : slug);
    }
    return out;
}

// ctx: { routes, scripts, root?, add?, checked? } (the last three for tests).
function checkDoc(rel, ctx) {
    const root = ctx.root || ROOT;
    const add = ctx.add || addFinding;
    const checked = ctx.checked || checkedCount;
    const abs = path.join(root, rel);
    const text = fs.readFileSync(abs, 'utf8');
    const lines = text.split(/\r?\n/);
    let inFence = false;
    lines.forEach((line, i) => {
        const n = i + 1;
        if (/^\s*```/.test(line)) { inFence = !inFence; }

        // Relative links.
        for (const m of inFence ? [] : LINK_RX.flatMap(rx => [...line.replace(/`[^`]*`/g, '').matchAll(rx)])) {
            let target = m[1];
            if (/^(https?:|mailto:|data:)/.test(target)) continue;
            const hash = decodeURI(target.split('#')[1] || '');
            target = decodeURI(target.split('#')[0]);
            const resolved = target ? path.resolve(path.dirname(abs), target) : abs;
            checked.link++;
            if (!existsAsWritten(resolved)) add(rel, n, 'link', `${m[1]} does not exist`);
            else if (hash && /\.md$/i.test(resolved) && !anchorsOf(resolved).has(hash)) add(rel, n, 'link', `${m[1]}: no such heading`);
        }

        // Repo paths in backticks.
        for (const m of line.matchAll(/`([^`\s]+)`/g)) {
            const p = m[1].replace(/[.,;:)]+$/, '');
            if (!REPO_ROOTS.test(p)) continue;
            // server/data (the runtime folder) and what a build makes are gitignored: absent from a fresh checkout or a worktree.
            if (/[<>*{}…|]|\.\.\.|^(server\/data|(client|server|desktop)\/dist|desktop\/renderer\/viewer)(\/|$)/.test(p) || /node_modules/.test(p)) continue;
            const clean = p.split(/[#?]/)[0].replace(/:\d+(-\d+)?$/, '');
            checked.path++;
            if (!existsAsWritten(path.join(root, clean))) add(rel, n, 'path', `\`${p}\` does not exist`);
        }

        // Routes.
        for (const m of line.matchAll(/\b(GET|POST|PUT|DELETE|PATCH)\s+`?(\/[A-Za-z0-9_\-/:.<>{}()*]*)/g)) {
            const shape = routeShape(m[2]);
            if (/^\/(api\/v1|lol|api)\//.test(m[2])) continue;          // another program's routes (Open WebUI, LlmOnLan)
            checked.route++;
            const said = shape.split('/');
            const hit = ctx.routes.some(r => {
                if (r.method !== m[1]) return false;
                const is = routeShape(r.path).split('/');
                // ":id" is one part of the path; only a route mounted as "/x/:path(*)" takes what follows.
                const rest = /\*\)?$/.test(r.path);
                return (rest ? said.length >= is.length : said.length === is.length) && is.every((seg, i) => seg === '*' || seg === said[i]);
            });
            if (!hit) add(rel, n, 'route', `${m[1]} ${m[2]} is not a route the server mounts`);
        }

        // npm scripts.
        for (const m of line.matchAll(/npm(?:\s+--prefix\s+\S+)?\s+run\s+([A-Za-z0-9:_-]+)/g)) {
            checked.npm++;
            if (!ctx.scripts.has(m[1])) add(rel, n, 'npm', `npm run ${m[1]}: no such script in any package.json`);
        }

        // Flags given to our own scripts.
        for (const m of line.matchAll(/node\s+((?:tools|server|batch-skill|desktop)\/[^\s`'"]+\.(?:c?js|mjs))([^`\n]*)/g)) {
            // A script inside node_modules is an installed package's (not ours, and absent from a fresh checkout).
            if (/node_modules/.test(m[1])) continue;
            const script = path.join(root, m[1]);
            if (!fs.existsSync(script)) { add(rel, n, 'path', `${m[1]} does not exist`); continue; }
            const src = fs.readFileSync(script, 'utf8');
            for (const f of m[2].matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)/g)) {
                checked.flag++;
                // The whole flag: --mark is not --mark-gated.
                if (!new RegExp(`${f[1]}(?![\\w-])`).test(src)) add(rel, n, 'flag', `${m[1]} does not read ${f[1]}`);
            }
        }
    });
    return text;
}

// --- run -----------------------------------------------------------------------

if (require.main !== module) {
    module.exports = { checkDoc, coreTooLong, routeShape, mountedRoutes, isDated };
    return;
}
const checked = checkedCount;
let routes = [], scripts = new Set();
try { routes = mountedRoutes(); } catch (e) { cannot.push(`reading the routes failed: ${e.message}`); }
try { scripts = npmScripts(); } catch (e) { cannot.push(`reading the npm scripts failed: ${e.message}`); }
const docs = gitFiles('*.md').filter(f => !/node_modules/.test(f));
if (!docs.length) cannot.push('no markdown file found through git');
for (const rel of docs) {
    if (isDated(rel) && !ALL) continue;
    try { checkDoc(rel, { routes, scripts }); }
    catch (e) { cannot.push(`${rel}: ${e.message}`); }
}

// The counts CLAUDE.md states, and its size.
try {
    const c = libraryCounts();
    const claude = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
    const long = coreTooLong(claude);
    if (long) problems.push({ file: 'CLAUDE.md', line: 1, kind: 'size', text: long });
    const said = /\*\*(\d+) bundles\*\* in `workflows\/`, \*\*(\d+) flagged experimental/.exec(claude);
    if (!said) cannot.push('CLAUDE.md no longer states "**N bundles** in `workflows/`, **N flagged experimental**": update this check');
    else {
        if (Number(said[1]) !== c.bundles) problems.push({ file: 'CLAUDE.md', line: claude.slice(0, said.index).split('\n').length, kind: 'count', text: `says ${said[1]} bundles; workflows/ has ${c.bundles}` });
        if (Number(said[2]) !== c.experimental) problems.push({ file: 'CLAUDE.md', line: claude.slice(0, said.index).split('\n').length, kind: 'count', text: `says ${said[2]} experimental; ${c.experimental} metas say experimental: true` });
    }
    // README states the size of the library once, in its opening lines (2026-12-23:
    // it said 104 there, 80 and 109 elsewhere; the other mentions now give no number).
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const rsaid = /\*\*(\d+) ready-made workflows\*\*/.exec(readme);
    if (!rsaid) cannot.push('README.md no longer states "**N ready-made workflows**": update this check');
    else if (Number(rsaid[1]) !== c.bundles) problems.push({ file: 'README.md', line: readme.slice(0, rsaid.index).split('\n').length, kind: 'count', text: `says ${rsaid[1]} workflows; workflows/ has ${c.bundles}` });
} catch (e) { cannot.push(`counting the library failed: ${e.message}`); }

if (AS_JSON) {
    console.log(JSON.stringify({ problems, notes: ALL ? notes : undefined, cannot, checked, routes: routes.length, docs: docs.length }, null, 1));
} else {
    const show = (list) => list.forEach(p => console.log(`  ${p.file}:${p.line}  [${p.kind}]  ${p.text}`));
    console.log(`doc-check: ${docs.length} markdown files, ${routes.length} routes mounted. Checked: ${Object.entries(checked).map(([k, v]) => `${v} ${k}s`).join(', ')}.`);
    if (problems.length) { console.log(`\n${problems.length} thing(s) the living docs say that do not hold:`); show(problems); }
    if (ALL && notes.length) { console.log(`\n${notes.length} in dated records (kept as written):`); show(notes); }
    if (cannot.length) { console.log('\nCOULD NOT CHECK:'); cannot.forEach(c => console.log('  ' + c)); }
    if (!problems.length && !cannot.length) console.log('All hold.');
}
process.exit(cannot.length ? 2 : problems.length ? 1 : 0);
