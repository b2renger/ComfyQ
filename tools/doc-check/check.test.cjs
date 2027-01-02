// The doc checker's matchers (node tools/doc-check/check.test.cjs).
//
// A fixture doc in a temp folder holds one right and one wrong claim of each
// kind; the wrong ones must be found and the right ones must not. Then the
// route reader on the real server/index.js: a reader that found nothing would
// make every route claim look wrong, or, worse, every check look clean.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkDoc, coreTooLong, routeShape, mountedRoutes } = require('./check.cjs');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};

// The real name: Windows gives the temp folder a short one (ATELIE~1), and letter case is compared.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'doc-check-test-')));
fs.mkdirSync(path.join(root, 'docs', 'sub'), { recursive: true });
fs.mkdirSync(path.join(root, 'tools', 'x'), { recursive: true });
fs.mkdirSync(path.join(root, 'server'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'other.md'), '# other');
fs.writeFileSync(path.join(root, 'server', 'real.js'), '');
fs.writeFileSync(path.join(root, 'tools', 'x', 'run.cjs'), "if (argv.includes('--real')) {}");
fs.writeFileSync(path.join(root, 'docs', 'sub', 'doc.md'), [
    '[good](../other.md) [bad](../missing.md) [web](https://example.org) [anchor](#here--now) [far](../other.md#other)',
    '## Here & now',
    '[dead](#gone) [deadfar](../other.md#gone-too)',
    '`server/real.js` and `server/gone.js` and `server/data/anything.json` and `desktop/dist/` and `desktop/renderer/viewer/view.js` and `workflows/<id>/x.json`',
    'GET /workflows/:id/parameters and GET /workflows/<id>/parameters and POST /workflows/:id/parameters',
    'GET /images/some/sub/file.png and DELETE /nowhere and POST /api/v1/users/x (another program)',
    'npm run dev, npm --prefix .. run nope',
    '`node tools/x/run.cjs --real --fake` and `node tools/x/missing.cjs`',
].join('\n'));

const found = [];
const checked = { link: 0, path: 0, route: 0, npm: 0, flag: 0 };
checkDoc('docs/sub/doc.md', {
    root, checked,
    routes: [{ method: 'GET', path: '/workflows/:id/parameters' }, { method: 'GET', path: '/images/:filename(*)' }],
    scripts: new Set(['dev']),
    add: (file, line, kind, text) => found.push({ line, kind, text }),
});
const has = (kind, re) => found.some(f => f.kind === kind && re.test(f.text));

console.log('\nwrong claims are found');
check('a link to a missing file', has('link', /missing\.md/));
check('a link to a heading that does not exist, here and in another file', has('link', /#gone: no/) && has('link', /other\.md#gone-too/));
check('a repo path that does not exist', has('path', /server\/gone\.js/));
check('a route with the wrong method', has('route', /^POST \/workflows/));
check('a route nobody mounts', has('route', /DELETE \/nowhere/));
check('an npm script that does not exist', has('npm', /nope/));
check('a flag the script does not read', has('flag', /--fake/));
check('a script that does not exist', has('path', /missing\.cjs/));

console.log('\nright claims are not');
check('a link that exists, a web link, an anchor', !found.some(f => f.kind === 'link' && /other\.md(#other)?( |:)|example|#here/.test(f.text)));
check('a path that exists; runtime data, build output and placeholders are skipped', !has('path', /real\.js|server\/data|dist|view\.js|<id>/));
check('a route, written with :id or <id>', found.filter(f => f.kind === 'route' && /^GET \/workflows/.test(f.text)).length === 0);
check('a route under a wildcard (/images/…)', !has('route', /images/));
check('another program\'s route is left alone', !has('route', /api\/v1/));
check('a script that exists; a flag it reads', !has('npm', /dev/) && !has('flag', /--real/));
check('every kind was counted', Object.values(checked).every(n => n > 0), JSON.stringify(checked));
check('exactly the nine wrong claims', found.length === 9, JSON.stringify(found));

// The review of 2026-12-30: claims that passed though they were wrong.
found.length = 0;
fs.writeFileSync(path.join(root, 'docs', 'a b.md'), '# a b');
fs.writeFileSync(path.join(root, 'tools', 'x', 'run.cjs'), "if (argv.includes('--mark-gated')) {}");
fs.writeFileSync(path.join(root, 'docs', 'sub', 'doc2.md'), [
    'GET /jobs/1 and GET /jobs/1/not-there and GET /images/a/b.png',
    '`node tools/x/run.cjs --mark` and `node tools/x/run.cjs --mark-gated`',
    '[case](../Other.md) and `server/Real.js`',
    '[angle](<../a b.md>) [angle](<../a c.md>)',
    '[ref]: ../gone-ref.md',
    '[good]: ../other.md',
    '<img src="../gone.png"> <img src="https://example.org/x.png">',
    'write `[text](../not-a-link.md)` like this',
].join('\n'));
checkDoc('docs/sub/doc2.md', {
    root, checked, scripts: new Set(),
    routes: [{ method: 'GET', path: '/jobs/:id' }, { method: 'GET', path: '/images/:filename(*)' }],
    add: (file, line, kind, text) => found.push({ line, kind, text }),
});
console.log('\nand these, which used to pass');
check('":id" is one part of a path, not everything after it', has('route', /not-there/) && found.filter(f => f.kind === 'route').length === 1, JSON.stringify(found));
check('part of a flag is not the flag', has('flag', /read --mark$/) && found.filter(f => f.kind === 'flag').length === 1);
check('a name in another letter case, which only Windows opens', has('link', /Other\.md/) && has('path', /Real\.js/));
check('a link in angle brackets, a reference link, an image', has('link', /a c\.md/) && has('link', /gone-ref/) && has('link', /gone\.png/));
check('and nothing else', found.length === 7, JSON.stringify(found));

console.log('\nthe routes the real server mounts');
check('":id", "<id>" and "{id}" have one shape', routeShape('/a/:id/b') === routeShape('/a/<id>/b') && routeShape('/a/{id}/b') === '/a/*/b');
const routes = mountedRoutes();
const r = (m, p) => routes.some(x => x.method === m && routeShape(x.path) === routeShape(p));
check('more than 100 routes are read', routes.length > 100, routes.length);
check('they include routes of several routers, with their prefixes',
    r('POST', '/mcp') && r('GET', '/federation/self') && r('POST', '/admin/activate-workflow') && r('GET', '/workflows/:id/parameters') && r('POST', '/upload'),
    routes.slice(0, 5).map(x => `${x.method} ${x.path}`).join(', '));

console.log('\nCLAUDE.md, which every session loads whole');
check('16 KB is allowed', coreTooLong('x'.repeat(16 * 1024)) === null);
check('one byte more is not, and bytes are counted, not letters', /over 16/.test(coreTooLong('x'.repeat(16 * 1024 + 1)) || '') && !!coreTooLong('é'.repeat(9 * 1024)));

try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* temp */ }
console.log(`\ndoc-check: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
process.exit(fails ? 1 : 0);
