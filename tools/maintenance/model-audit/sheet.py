"""model-audit.csv, read and written in one place.

The ACTION column is somebody's work: it decides what is deleted, and it exists nowhere
else. So a sheet that cannot be read stops the script instead of counting as an empty
one, and the old file is kept beside the new one (.bak).
"""
import csv, io, os, shutil

DELIM = ';'                 # prune-models.ps1 reads this file: the shape must not drift
ENCODING = 'utf-8-sig'


def read_sheet(path):
    """-> (rows, column names). Also what Excel makes of it on saving: the Windows
    alphabet, and a comma for a separator. Raises ValueError when it is not the sheet."""
    with open(path, 'rb') as fh:
        raw = fh.read()
    try:
        text = raw.decode(ENCODING)
    except UnicodeDecodeError:
        text = raw.decode('cp1252', 'replace')
    first = text.split('\n', 1)[0]
    delim = max(DELIM + ',\t', key=first.count)
    rd = csv.DictReader(io.StringIO(text, newline=''), delimiter=delim)
    fields = rd.fieldnames or []
    if 'ACTION' not in fields or 'relpath' not in fields:
        raise ValueError('it has no ACTION and relpath columns')
    return [r for r in rd if r.get('relpath')], fields


def write_sheet(path, rows, fields):
    out = io.StringIO(newline='')
    w = csv.DictWriter(out, fieldnames=fields, delimiter=DELIM, extrasaction='ignore')
    w.writeheader()
    w.writerows(rows)
    if os.path.exists(path):
        shutil.copyfile(path, path + '.bak')
    with open(path + '.tmp', 'wb') as fh:
        fh.write(out.getvalue().encode(ENCODING))
    os.replace(path + '.tmp', path)
