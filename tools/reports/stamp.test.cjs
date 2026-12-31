const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { rename, indexPage, reportsIn, STAMPED } = require('./stamp.cjs');

const REAL = path.join(__dirname, '../../docs/reports');
const page = (title, asks, link = '') => `<h1>${title}</h1>\n<p>About ${title}.</p><a href="#questions">To answer (${asks})</a>${link}`;

test('a report is named after its last change, links follow, and the index is newest first', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cq-reports-'));
    const git = (args, env) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { env: { ...process.env, ...env }, stdio: 'pipe' });
    try {
        const dir = path.join(root, 'docs/reports');
        fs.mkdirSync(dir, { recursive: true });
        const write = (name, text, at) => { const f = path.join(dir, name); fs.writeFileSync(f, text); if (at) fs.utimesSync(f, new Date(at), new Date(at)); };
        git(['init', '-q']);
        // Committed at 10:00, then pulled: its own time is now, which is the pull's, not the report's.
        write('2026-03-01.html', page('Pulled', 0));
        git(['add', '.']);
        git(['commit', '-qm', 'a'], { GIT_COMMITTER_DATE: '2026-03-01T10:00:00', GIT_AUTHOR_DATE: '2026-03-01T10:00:00' });
        // Not committed yet, and it links to the other one, whose name is the start of its own.
        write('2026-03-01-cards.html', page('Cards', 2, '<a href="2026-03-01.html">before</a>'), '2026-03-02T18:55:00');
        fs.writeFileSync(path.join(root, 'HISTORY.md'), '[a](docs/reports/2026-03-01.html) [b](docs/reports/2026-03-01-cards.html)');

        rename(root, dir);
        assert.deepStrictEqual(reportsIn(dir), ['2026-03-01-1000-report.html', '2026-03-02-1855-cards.html']);
        assert.strictEqual(fs.readFileSync(path.join(root, 'HISTORY.md'), 'utf8'), '[a](docs/reports/2026-03-01-1000-report.html) [b](docs/reports/2026-03-02-1855-cards.html)');
        assert.match(fs.readFileSync(path.join(dir, '2026-03-02-1855-cards.html'), 'utf8'), /href="2026-03-01-1000-report\.html"/);
        // Its link was rewritten a moment ago: that is not a change of the report.
        assert.deepStrictEqual(rename(root, dir), []);

        const index = indexPage(dir);
        assert.ok(index.indexOf('>Cards</a>') < index.indexOf('>Pulled</a>'), 'newest first');
        assert.strictEqual(index.match(/to answer/g).length, 1);

        // Changed again: it takes the new time, and leaves the old one.
        write('2026-03-01-1000-report.html', page('Pulled', 1), '2026-03-03T09:07:00');
        assert.deepStrictEqual(rename(root, dir), [['2026-03-01-1000-report.html', '2026-03-03-0907-report.html']]);
        // Two reports of one name, changed in the same minute: the second would have replaced the first.
        write('2026-03-04-evening.html', page('One', 0), '2026-03-05T17:01:00');
        write('2026-03-05-evening.html', page('Two', 0), '2026-03-05T17:01:30');
        assert.throws(() => rename(root, dir), /2026-03-05-evening\.html: 2026-03-05-1701-evening\.html exists already/);
        assert.deepStrictEqual(reportsIn(dir).filter((n) => /evening/.test(n)), ['2026-03-04-evening.html', '2026-03-05-evening.html']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('every report of docs/reports has its time in its name, and is in the index', () => {
    assert.deepStrictEqual(reportsIn(REAL).filter((n) => !STAMPED.test(n)), [], 'run node tools/reports/stamp.cjs');
    const read = (s) => s.replace(/\r\n/g, '\n');
    assert.strictEqual(read(fs.readFileSync(path.join(REAL, 'index.html'), 'utf8')), read(indexPage(REAL)), 'run node tools/reports/stamp.cjs');
});
