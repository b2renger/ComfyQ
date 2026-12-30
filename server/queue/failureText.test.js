// The server's words for a failed job are the student page's (node server/queue/failureText.test.js).
'use strict';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const { FAILURE_TEXT, failureText } = require('./failureText');

(async () => {
    const page = path.join(__dirname, '../../client/src/utils/jobDisplay.js');
    // The table as the page has it, read from its source: the module does not export it.
    const src = fs.readFileSync(page, 'utf8');
    const table = /const FAILURE_TEXT = (\{[\s\S]*?\n\});/.exec(src);
    assert.ok(table, 'the page still has its FAILURE_TEXT table');
    const theirs = new Function(`return ${table[1]}`)();
    assert.deepStrictEqual(FAILURE_TEXT, theirs, 'the two tables say the same');
    const mod = await import(pathToFileURL(page).href).catch(() => null);
    for (const r of ['prompt-lost', 'Out of memory: …', null]) {
        if (mod?.failureText) assert.strictEqual(failureText(r), mod.failureText(r));
    }
    console.log('failureText: ok');
})().catch((e) => { console.error(e); process.exit(1); });
