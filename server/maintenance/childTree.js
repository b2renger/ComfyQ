// Ending a program that has started others, and knowing when it has ended.
//
// `git fetch` starts git-remote-https, pip starts git and compilers. child.kill()
// ends only the first of them on Windows, and Node's `close` waits for every process
// that still holds the output pipes: a fetch stopped after 2 s was reported ended
// after 14 s, when its own child had finished, and one waiting for ever never was.
const { execFile } = require('child_process');

const GRACE_MS = 3000;

/** End a program and everything it started. */
function endTree(child) {
    if (!child || child.exitCode != null || child.signalCode != null) return;
    const plain = () => { try { child.kill(); } catch { /* already gone */ } };
    if (process.platform !== 'win32' || !child.pid) return plain();
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (e) => { if (e) plain(); });
}

/**
 * Call `done(code)` once: when the output is complete, or GRACE_MS after the program
 * itself has ended while something it started still holds the pipes.
 */
function whenEnded(child, done, graceMs = GRACE_MS) {
    let timer = null, settled = false;
    const settle = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        done(code == null ? 1 : code);
    };
    child.on('exit', (code) => {
        timer = setTimeout(() => {
            child.stdout?.destroy();
            child.stderr?.destroy();
            settle(code);
        }, graceMs);
    });
    child.on('close', settle);
}

module.exports = { endTree, whenEnded };
