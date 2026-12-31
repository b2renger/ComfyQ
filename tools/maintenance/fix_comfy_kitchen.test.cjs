// node tools/maintenance/fix_comfy_kitchen.test.cjs
//
// kitchen writes the decode gate differently in 0.2.44 and 0.2.45: the fix must know both,
// say so the second time, keep the file's line endings, and refuse a form it does not know.
const { spawnSync } = require('child_process');

const py = ['python', 'python3'].find(p => spawnSync(p, ['-c', ''], { windowsHide: true }).status === 0);
if (!py) { console.log('comfy-kitchen fixes: no Python on this computer, not run'); process.exit(0); }
const code = `
import os, sys, tempfile
sys.path.insert(0, ${JSON.stringify(__dirname)})
import fix_comfy_kitchen as fk
fix = fk.FIXES[0]

def state(gate, eol="\\n"):
    with tempfile.TemporaryDirectory() as root:
        path = os.path.join(root, fix["file"])
        def write(text):
            with open(path, "w", encoding="utf-8", newline="") as fh:
                fh.write(text)
        body = "def decode(q):\\n" + gate + "        pass\\n\\n\\ndef merge(q):\\n" + fk.MERGE_GATE_ANCHOR + "        pass\\n"
        write(body.replace("\\n", eol))
        first, _, patched = fk.plan_fix(root, fix)
        if patched is None:
            return first, None, ""
        write(patched)
        return first, fk.plan_fix(root, fix)[0], patched

for name, gate in (("0.2.44", fk.DECODE_GATE_ANCHOR), ("0.2.45", fk.DECODE_GATE_ANCHOR_0245)):
    for eol in ("\\n", "\\r\\n"):
        first, second, patched = state(gate, eol)
        assert (first, second) == ("missing", "already"), (name, first, second)
        assert patched.count("1 in (batch, query_length)") == 1 and patched.count("1 in (q.shape[0], q.shape[2])") == 1, name
        assert ("\\r\\n" in patched) == (eol == "\\r\\n"), name
assert "(128, 256)" in state(fk.DECODE_GATE_ANCHOR_0245)[2], "the 0.2.45 gate must keep its heads of 128"
assert state("    if somebody_changed_it_again:\\n")[0] == "failed"
`;
const r = spawnSync(py, ['-c', code], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', windowsHide: true });
if (r.status !== 0) { console.error('  FAIL ' + (r.stdout + r.stderr).slice(-1500)); process.exit(1); }
console.log('comfy-kitchen fixes: both versions of the decode gate are known, a third is refused');
