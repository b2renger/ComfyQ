r"""Replace one model with another inside a workflow, in place.

Only loader slots are touched -- the exact (node, widget) positions
scan_links.py found. Note text and ComfyUI's properties.models download hints
are left alone: rewriting those would edit documentation, not what runs.

A ComfyQ bundle is edited as a unit. <id>.api.json is what actually executes
and <id>_template.json is what opens in the ComfyUI editor; changing one alone
leaves the bundle disagreeing with itself, which is a genuinely confusing bug
to chase later. So nothing is written unless every file of it can be.

Every file is copied beside itself before it is changed (<file>.bak, then .bak2,
.bak3: a second swap must not overwrite the original), and the rewrite is
byte-faithful apart from the changed values, line endings included.

    python swap_model.py <workflow-id> <old-name> <new-name>       # dry run
    python swap_model.py <workflow-id> <old-name> <new-name> --go  # write
"""
import json, io, os, shutil, sys

# ComfyUI's embedded Python leaves this script's own folder off sys.path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan_links

HERE = os.path.dirname(os.path.abspath(__file__))


# Files differ in how they were written: indent width, and whether non-ASCII was
# escaped or left raw. Re-dumping in the wrong style rewrites every emoji and
# arrow in the file, burying the one line that actually changed.
_STYLES = [
    {'indent': 2, 'ensure_ascii': False},
    {'indent': 2, 'ensure_ascii': True},
    {'indent': 4, 'ensure_ascii': False},
    {'indent': 4, 'ensure_ascii': True},
    {'indent': None, 'separators': (', ', ': '), 'ensure_ascii': False},
    {'indent': None, 'separators': (',', ':'), 'ensure_ascii': True},
    {'indent': None, 'separators': (',', ':'), 'ensure_ascii': False},
]


def detect_style(raw, doc):
    """The dump options that reproduce this exact file, if any."""
    for kw in _STYLES:
        out = json.dumps(doc, **kw)
        if out == raw or out + '\n' == raw or out == raw.rstrip('\n'):
            return kw, True
    return _STYLES[0], False


def _dump(doc, style=None):
    return json.dumps(doc, **(style or _STYLES[0]))


def _edit_node(node, where, slot, old_lower, new_value, hits):
    val = node.get(where)
    if isinstance(val, list):
        if isinstance(slot, int) and 0 <= slot < len(val):
            if scan_links.basename(str(val[slot])) == old_lower:
                val[slot] = new_value
                hits.append(1)
    elif isinstance(val, dict):
        if slot in val and scan_links.basename(str(val[slot])) == old_lower:
            val[slot] = new_value
            hits.append(1)


def plan(links, workflow_id, old_name, new_name, new_value):
    """What would change, grouped per file. Nothing is written."""
    wf = next((w for w in links['workflows'] if w['id'] == workflow_id), None)
    if wf is None:
        return None, 'no such workflow: ' + workflow_id
    entry = next((m for m in wf['models']
                  if m['name'] == old_name.lower()), None)
    if entry is None:
        return None, old_name + ' is not loaded by ' + workflow_id
    per_file = {}
    for s in entry['sites']:
        per_file.setdefault(s['file'], []).append(s)
    return {'workflow': wf, 'old': old_name.lower(), 'new_name': new_name,
            'new_value': new_value, 'per_file': per_file,
            'sites': len(entry['sites'])}, None


def _free_backup(path):
    n = 1
    while os.path.exists(path + '.bak' + ('' if n == 1 else str(n))):
        n += 1
    return path + '.bak' + ('' if n == 1 else str(n))


def apply(p, write=False):
    """Perform the plan. Returns a per-file report."""
    wf = p['workflow']
    report = []
    ready = []          # (rec, path, text) -- written together, once all are known good
    for relfile, sites in sorted(p['per_file'].items()):
        path = os.path.join(wf['dir'], relfile.replace('/', os.sep))
        rec = {'file': relfile, 'path': path, 'changed': 0, 'expected': len(sites),
               'backup': '', 'note': ''}
        if not os.path.exists(path):
            rec['note'] = 'file missing'
            report.append(rec)
            continue
        with io.open(path, encoding='utf-8', newline='') as f:
            raw = f.read()
        crlf = '\r\n' in raw
        raw = raw.replace('\r\n', '\n')
        try:
            doc = json.loads(raw)
        except Exception as exc:
            rec['note'] = 'unreadable: ' + str(exc)[:60]
            report.append(rec)
            continue

        # work out the file's own formatting BEFORE editing it
        style, faithful = detect_style(raw, json.loads(raw))

        hits = []
        nodes = [node for _id, node in scan_links.iter_nodes(doc)]
        for s in sites:
            if s['at'] < len(nodes):
                _edit_node(nodes[s['at']], s['where'], s['slot'], p['old'],
                           p['new_value'], hits)
        rec['changed'] = len(hits)

        if rec['changed'] != rec['expected']:
            rec['note'] = ('matched ' + str(rec['changed']) + ' of '
                           + str(rec['expected']) + ' sites -- file NOT written')
            report.append(rec)
            continue

        # Preferred output: a text substitution, which keeps the file's exact
        # layout. Only accepted if re-parsing it yields the same document the
        # JSON edit produced -- so a Note mentioning the same filename makes
        # the two differ and we fall back rather than rewriting documentation.
        out = None
        literals = sorted({str(site['value']) for site in sites}, key=len,
                          reverse=True)
        candidate = raw
        for lit in literals:
            candidate = candidate.replace(json.dumps(lit, ensure_ascii=False),
                                          json.dumps(p['new_value'],
                                                     ensure_ascii=False))
            candidate = candidate.replace(json.dumps(lit, ensure_ascii=True),
                                          json.dumps(p['new_value'],
                                                     ensure_ascii=True))
        if candidate != raw:
            try:
                if json.loads(candidate) == doc:
                    out = candidate
                    rec['note'] = 'formatting preserved'
            except Exception:
                out = None

        if out is None:
            if faithful:
                out = _dump(doc, style)
                if raw.endswith('\n'):
                    out += '\n'
            else:
                out = _dump(doc, style)
                if raw.endswith('\n'):
                    out += '\n'
                rec['note'] = ('rewritten with standard formatting -- this file '
                               'keeps arrays inline, which json cannot reproduce '
                               '(content is identical)')

        if rec['changed']:
            ready.append((rec, path, out.replace('\n', '\r\n') if crlf else out))
        report.append(rec)

    whole = all(r['changed'] == r['expected'] for r in report)
    if write and not whole:
        for rec, _path, _text in ready:
            rec['changed'] = 0
            rec['note'] = 'NOT written: another file of this workflow could not be changed with it'
    elif write:
        for rec, path, text in ready:
            bak = _free_backup(path)
            shutil.copyfile(path, bak)
            rec['backup'] = os.path.basename(bak)
            tmp = path + '.tmp'
            with io.open(tmp, 'w', encoding='utf-8', newline='') as f:
                f.write(text)
            os.replace(tmp, path)

    # The card's own sheet is not edited: a required model there carries the address it
    # is downloaded from. But a default or a choice in it is what students get.
    for relfile in wf.get('files', []):
        path = os.path.join(wf['dir'], relfile.replace('/', os.sep))
        if relfile.endswith('.meta.json') and os.path.exists(path):
            with io.open(path, encoding='utf-8-sig') as f:
                if p['old'] in f.read().lower():
                    report.append({'file': relfile, 'path': path, 'changed': 0, 'expected': 0, 'backup': '',
                                   'note': 'still names ' + p['old'] + ' (required models, choices or default): '
                                           'change it there by hand, the default is what a booking uses'})
    return report


def main(argv):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    names = [a for a in argv if a != '--go']
    if len(names) != 3 or any(a.startswith('-') for a in names):
        print(__doc__)
        return 2
    argv = names + (['--go'] if '--go' in argv else [])
    wid, old, new = argv[0], argv[1], argv[2]
    write = '--go' in argv

    inv = json.load(io.open(os.path.join(HERE, 'inventory.json'), encoding='utf-8'))
    units = {u['name'].lower(): u for u in inv['units']}
    target = units.get(new.lower())
    if target is None:
        print('The replacement is not on this drive: ' + new)
        return 1
    import variants
    new_value = variants.value_for(target)

    links = scan_links.build(HERE, inv['models_root'], units)     # as the files are now
    p, err = plan(links, wid, old, new, new_value)
    if err:
        print(err)
        return 1

    print(('WRITING' if write else 'DRY RUN') + '  ' + wid)
    print('  ' + p['old'] + '  ->  ' + new_value)
    print('  ' + str(p['sites']) + ' site(s) across '
          + str(len(p['per_file'])) + ' file(s)')
    print('')
    report = apply(p, write=write)
    for rec in report:
        flag = 'ok ' if rec['changed'] == rec['expected'] else 'SKIP'
        print('  [' + flag + '] ' + rec['file']
              + '   ' + str(rec['changed']) + '/' + str(rec['expected']) + ' site(s)'
              + ('  backup: ' + rec['backup'] if rec['backup'] else ''))
        if rec['note']:
            print('         ' + rec['note'])
    if not write:
        print('')
        print('  nothing written -- add --go to apply')
    return 0 if all(r['changed'] == r['expected'] for r in report) else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
