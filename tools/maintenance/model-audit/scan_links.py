r"""The model <-> workflow link graph, with the exact spot each name sits in.

`rescan.py` answers "is this model used at all". This answers "where exactly",
which is what you need to (a) show a workflow's bill of materials and (b) edit
a model name in place without touching anything else.

A "site" is one editable location: a file, a node, and the widget slot or input
key holding the filename. Notes and ComfyUI's properties.models download hints
are deliberately NOT sites -- rewriting those would change documentation, not
what runs.

A ComfyQ bundle counts as ONE workflow spanning up to three files
(<id>.api.json runs, <id>_template.json is what opens in the editor,
<id>.meta.json holds the exposed parameters). A swap edits the first two together,
and says when the third still names the old model.

Imported by audit_ui.py and swap_model.py; run it directly to dump links.json.
"""
import json, io, os, sys
from collections import defaultdict

BS = chr(92)
WEIGHT_EXT = {'.safetensors', '.ckpt', '.pt', '.pth', '.bin', '.gguf', '.onnx',
              '.sft'}
NOTE_TYPES = {'Note', 'MarkdownNote', 'Note Plus (mtb)'}
LOADER_KEYS = ('widgets_values', 'widgets_values_named', 'inputs')


def collections(here):
    """The workflow folders to scan, from ComfyQ's config.

    This used to name 'ComfyUI_windows_portable_nvidia' outright, which is
    the folder name on one particular disk image.
    """
    import sys as _sys, os as _os
    _sys.path.insert(0, _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__))))
    from comfyq_paths import comfy_root, labelled_workflow_dirs
    return labelled_workflow_dirs(), comfy_root(required=False)


def _walk(base):
    # Skips folders switched off in Maintenance, like every other walker here.
    try:
        from comfyq_paths import walk_workflows
        return walk_workflows(base)
    except ImportError:
        return os.walk(base)


def is_model_name(text):
    if not isinstance(text, str) or not text or len(text) > 400:
        return False
    return os.path.splitext(text.strip())[1].lower() in WEIGHT_EXT


def basename(text):
    return os.path.basename(text.replace(BS, '/').strip()).lower()


def _node_type(node):
    return node.get('type') or node.get('class_type') or '?'


def sites_in_node(node, nid, relfile):
    """Every editable model-name slot on one node."""
    out = []
    if not isinstance(node, dict) or _node_type(node) in NOTE_TYPES:
        return out
    ntype = _node_type(node)
    title = (node.get('title')
             or (node.get('_meta') or {}).get('title') or '')
    for key in LOADER_KEYS:
        val = node.get(key)
        if isinstance(val, list):
            for i, v in enumerate(val):
                if is_model_name(v):
                    out.append({'file': relfile, 'node': nid, 'node_type': ntype,
                                'node_title': title, 'where': key, 'slot': i,
                                'value': v})
        elif isinstance(val, dict):
            for k, v in val.items():
                if is_model_name(v):
                    out.append({'file': relfile, 'node': nid, 'node_type': ntype,
                                'node_title': title, 'where': key, 'slot': k,
                                'value': v})
    return out


def iter_nodes(obj, key='', listed=False):
    """(id, node) for every node at any depth -- subgraph definitions too -- each once
    and always in the same order. In an API file the id is the key.

    ★ A site names its node by its place in this order (`at`), not by its id: two
    subgraphs can each have a node 5. swap_model.py walks with this same function,
    so what was found and what is edited cannot differ."""
    if isinstance(obj, dict):
        if listed or 'widgets_values' in obj or ('class_type' in obj and 'inputs' in obj):
            yield str(obj.get('id', obj.get('ID', key))), obj
        for k, v in obj.items():
            if k == 'nodes' and isinstance(v, list):
                for n in v:
                    yield from iter_nodes(n, k, isinstance(n, dict))
            else:
                yield from iter_nodes(v, k)
    elif isinstance(obj, list):
        for v in obj:
            yield from iter_nodes(v, key)


def scan_file(path, relfile):
    try:
        doc = json.load(io.open(path, encoding='utf-8-sig'))
    except Exception:
        return []
    return [{**s, 'at': at} for at, (nid, node) in enumerate(iter_nodes(doc))
            for s in sites_in_node(node, nid, relfile)]


def bundle_key(collection, relpath):
    """One workflow, however many files it is stored in."""
    rel = relpath.replace(BS, '/')
    if collection == 'comfyq' and '/' in rel:
        folder = rel.split('/')[0]
        if folder == '_candidate_workflows':
            return 'candidate', rel.split('/', 1)[1]
        return 'comfyq', folder
    if collection == 'comfyq':
        return 'comfyq', rel
    return collection, rel


def build(here, models_root, unit_by_name=None):
    """-> {"workflows": [...], "by_model": {basename: [workflow ids]}}"""
    dirs, _comfy = collections(here)
    unit_by_name = unit_by_name or {}

    groups = defaultdict(lambda: {'files': [], 'sites': []})
    for base, collection in dirs:
        if not os.path.isdir(base):
            continue
        for root, _d, files in _walk(base):
            for f in files:
                if not f.lower().endswith('.json'):
                    continue
                p = os.path.join(root, f)
                rel = os.path.relpath(p, base).replace(BS, '/')
                coll, name = bundle_key(collection, rel)
                wid = coll + ':' + name
                g = groups[wid]
                g['collection'] = coll
                g['dir'] = base
                g['files'].append(rel)
                g['sites'].extend(scan_file(p, rel))

    workflows = []
    by_model = defaultdict(set)
    for wid, g in sorted(groups.items()):
        models = defaultdict(lambda: {'sites': []})
        for s in g['sites']:
            bn = basename(s['value'])
            models[bn]['sites'].append(s)
        entries = []
        for bn, m in sorted(models.items()):
            unit = unit_by_name.get(bn)
            entries.append({
                'name': bn,
                'present': unit is not None,
                'relpath': ('models/' + unit['relpath']) if unit else '',
                'gb': round(unit['bytes'] / 2 ** 30, 2) if unit else 0.0,
                'category': unit['category'] if unit else '',
                'sites': m['sites'],
            })
            by_model[bn].add(wid)
        if not entries:
            continue
        workflows.append({
            'id': wid,
            'collection': g['collection'],
            'name': wid.split(':', 1)[1],
            'dir': g['dir'],
            'files': sorted(set(g['files'])),
            'models': entries,
            'gb': round(sum(e['gb'] for e in entries), 2),
            'missing': sorted(e['name'] for e in entries if not e['present']),
        })
    return {'workflows': workflows,
            'by_model': {k: sorted(v) for k, v in by_model.items()}}


if __name__ == '__main__':
    if len(sys.argv) > 1:
        sys.exit(__doc__ + '\nIt takes no options. Nothing was changed.')
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    HERE = os.path.dirname(os.path.abspath(__file__))
    inv = json.load(io.open(os.path.join(HERE, 'inventory.json'), encoding='utf-8'))
    units = {u['name'].lower(): u for u in inv['units']}
    data = build(HERE, inv['models_root'], units)
    io.open(os.path.join(HERE, 'links.json'), 'w', encoding='utf-8').write(
        json.dumps(data, indent=1))
    nsites = sum(len(m['sites']) for w in data['workflows'] for m in w['models'])
    print(str(len(data['workflows'])) + ' workflows, '
          + str(len(data['by_model'])) + ' distinct models, '
          + str(nsites) + ' editable sites')
