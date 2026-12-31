// Names each report of docs/reports/ after its last change, and writes the index, newest first
// (owner, 2026-12-31). Run it after writing or changing a report:  node tools/reports/stamp.cjs
//
//   2026-01-05-1655-example.html, last changed at 18:55  ->  2026-01-05-1855-example.html
//
// Every link to a renamed report, in the documents and in the other reports, follows it.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NOT_A_REPORT = new Set(['index.html', 'template.html']);
const STAMPED = /^(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)-(.+)\.html$/;
const TEXT = /\.(md|html|c?js|mjs|jsx|json)$/;

const two = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
const slugOf = (name) => (STAMPED.exec(name)?.[4] || name.replace(/\.html$/, '').replace(/^\d{4}-\d\d-\d\d-?/, '') || 'report');
const reportsIn = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.html') && !NOT_A_REPORT.has(f)).sort();

const git = (root, ...args) => {
    try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};

// A pull gives every file the time of the pull, so a file's own time counts only while git sees a change in it.
function lastChange(root, file) {
    const own = fs.statSync(file).mtime;
    if (git(root, 'status', '--porcelain', '--', file)) return { changed: true, at: own };
    const committed = git(root, 'log', '-1', '--format=%cI', '--', file);
    return { changed: !committed, at: committed && new Date(committed) < own ? new Date(committed) : own };
}

function rename(root, dir) {
    const renamed = [];
    for (const name of reportsIn(dir)) {
        const { changed, at } = lastChange(root, path.join(dir, name));
        if (STAMPED.test(name) && !changed) continue;
        const next = `${stampOf(at)}-${slugOf(name)}.html`;
        if (next === name) continue;
        // Another report of this run may take the same name: the second would replace the first.
        if (fs.existsSync(path.join(dir, next)) || renamed.some(([, b]) => b === next)) throw new Error(`${name}: ${next} exists already`);
        renamed.push([name, next, at]);
    }
    for (const [a, b, at] of renamed) {
        fs.renameSync(path.join(dir, a), path.join(dir, b));
        fs.utimesSync(path.join(dir, b), at, at); // git does not know the new name yet: the next run goes by this
    }
    if (renamed.length) followLinks(root, renamed);
    return renamed.map(([a, b]) => [a, b]);
}

function followLinks(root, renamed) {
    const files = git(root, 'ls-files', '-co', '--exclude-standard').split('\n').filter((f) => TEXT.test(f));
    for (const rel of new Set(files)) {
        const file = path.join(root, rel);
        if (!fs.existsSync(file)) continue;
        const before = fs.readFileSync(file, 'utf8');
        let after = before;
        for (const [a, b] of renamed) after = after.replace(new RegExp(`(?<![\\w-])${a.replace(/\./g, '\\.')}`, 'g'), b);
        if (after === before) continue;
        const { atime, mtime } = fs.statSync(file);
        fs.writeFileSync(file, after);
        fs.utimesSync(file, atime, mtime); // a link that follows a new name is not a new version of the page
    }
}

const plain = (html) => (html || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

function indexPage(dir) {
    const days = new Map();
    for (const name of reportsIn(dir).filter((n) => STAMPED.test(n)).reverse()) {
        const [, day, h, m] = STAMPED.exec(name);
        const page = fs.readFileSync(path.join(dir, name), 'utf8');
        const title = plain(/<h1>([\s\S]*?)<\/h1>/.exec(page)?.[1]) || slugOf(name);
        const says = plain(/<\/h1>\s*<p>([\s\S]*?)<\/p>/.exec(page)?.[1]);
        const asks = Number(/To answer \((\d+)\)/.exec(page)?.[1] || 0);
        if (!days.has(day)) days.set(day, []);
        days.get(day).push(`<article>
<p class="when"><time datetime="${day}T${h}:${m}">${h}:${m}</time>${asks ? ` · <b>${asks} to answer</b>` : ''}</p>
<h3><a href="${name}">${title}</a></h3>${says ? `\n<p>${says}</p>` : ''}
</article>`);
    }
    const long = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ComfyQ: every report, newest first</title>
<link rel="stylesheet" href="report.css">
</head>
<body>
<header>
<h1>ComfyQ's reports</h1>
<p>Newest first. The day and the time are those of each report's last change, and its file is named after them.</p>
</header>
<main>
${[...days].map(([day, list]) => `<section>\n<h2><time datetime="${day}">${long(day)}</time></h2>\n${list.join('\n')}\n</section>`).join('\n')}
</main>
<footer>Written by tools/reports/stamp.cjs. The long account: PROJECT-HISTORY.md, at the root of the repository.</footer>
</body>
</html>
`;
}

const writeIndex = (dir) => fs.writeFileSync(path.join(dir, 'index.html'), indexPage(dir));

module.exports = { rename, indexPage, writeIndex, reportsIn, STAMPED };

if (require.main === module) {
    const root = path.join(__dirname, '../..');
    const dir = path.join(root, 'docs/reports');
    for (const [a, b] of rename(root, dir)) console.log(`${a} -> ${b}`);
    writeIndex(dir);
    console.log(`docs/reports/index.html: ${reportsIn(dir).length} reports`);
}
