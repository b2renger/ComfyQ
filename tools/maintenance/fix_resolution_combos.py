r"""Restore the TRELLIS2 numeric-COMBO fixes in ComfyUI-Trellis2/nodes.py.

WHY: ComfyUI's frontend submits a numeric COMBO widget value as a STRING, but the
pack declares `resolution` / `to_resolution` dropdowns with INTEGER options, so every
run fails prompt-validation with e.g. "Value not in list: '1024' not in [512, 1024]".

FIX (what this script (re)applies, idempotently):
  * declare those dropdown options as STRINGS, whatever the numbers are, and
  * cast the value back with int(...) inside the node's process(), so downstream
    `== 512` comparisons and INT outputs keep working.

All or nothing: a dropdown it cannot convert, a process() it cannot cast, or a
result Python cannot parse, and nothing is written (exit code 1, with the reason).

WHEN TO RUN: after updating the ComfyUI-Trellis2 pack (an update overwrites nodes.py
and reverts these edits). It is idempotent, so re-running when nothing is broken is a
no-op. It does NOT touch the example-workflow .json files (see portablize_paths.py for
those) and it does NOT touch any model.

Then RESTART ComfyUI and hard-refresh the browser (INPUT_TYPES is read at startup and
the browser caches /object_info).

PORTABLE: the install is read from ComfyQ's own config (comfyq_paths.py), not from
this file's position on the disk, so it works under any drive letter and from
anywhere in the repo. It lives in ComfyQ\tools\maintenance\. repair_all.py imports
patch() from here, so "is it still fixed?" and "fix it" cannot disagree.
"""
import ast
import os
import re
import sys

PARAMS = ("resolution", "to_resolution")
NAME = r'"(?:to_)?resolution"'
# "resolution": ([512, 1024], {"default": 1024 ...
DECL = re.compile(r'(' + NAME + r'\s*:\s*\(\s*)\[\s*(\d+(?:\s*,\s*\d+)*)\s*,?\s*\](\s*,\s*\{\s*"default"\s*:\s*)(\d+)')
LEFT = re.compile(NAME + r'\s*:\s*\(\s*\[\s*\d')


def _is_cast(stmt, name):
    """`name = int(name)`, exactly."""
    return (isinstance(stmt, ast.Assign) and len(stmt.targets) == 1
            and ast.dump(stmt) == ast.dump(ast.parse(f"{name} = int({name})").body[0]))


def patch(text):
    """nodes.py as it should be -> (text, dropdowns converted, casts added).

    `text` uses \n line endings. Raises ValueError when it cannot be sure.
    """
    text, decls = DECL.subn(
        lambda m: m.group(1) + "[" + ",".join(f'"{n.strip()}"' for n in m.group(2).split(",")) + "]"
        + m.group(3) + f'"{m.group(4)}"', text)
    left = LEFT.search(text)
    if left:
        raise ValueError(f"line {text.count(chr(10), 0, left.start()) + 1} declares a dropdown in a form "
                         "this fix does not know")

    # Read as Python, not by the look of the lines: a signature that ends in
    # `) -> tuple:` used to send the cast into the next line that ended in `):`.
    lines = text.split("\n")
    insert = []
    for cls in ast.parse(text).body:
        if not isinstance(cls, ast.ClassDef):
            continue
        for fn in cls.body:
            if not isinstance(fn, ast.FunctionDef) or fn.name != "process":
                continue
            have = {a.arg for a in fn.args.posonlyargs + fn.args.args + fn.args.kwonlyargs}
            first = fn.body[0]
            for p in PARAMS:
                if p not in have or any(_is_cast(s, p) for s in fn.body):
                    continue
                before = lines[first.lineno - 1][:first.col_offset]
                if before.strip():
                    raise ValueError(f"{cls.name}.process() is written on one line (line {fn.lineno})")
                insert.append((first.lineno - 1, f"{before}{p} = int({p})"))
    for at, stmt in sorted(insert, reverse=True):
        lines.insert(at, stmt)
    text = "\n".join(lines)
    ast.parse(text)
    return text, decls, len(insert)


def main():
    # It writes as soon as it runs, so an option (it has none) stops it: --help
    # must not be the way to find that out.
    if len(sys.argv) > 1:
        print(__doc__)
        return "It takes no options. Nothing was changed."
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from comfyq_paths import comfy_root, write_whole

    nodes = os.path.join(comfy_root(), "custom_nodes", "ComfyUI-Trellis2", "nodes.py")
    if not os.path.isfile(nodes):
        return (f"ERROR: nodes.py not found at:\n  {nodes}\n"
                f"Check the ComfyUI path under Manage ComfyUI, or set COMFY_ROOT.")
    data = open(nodes, "rb").read()
    crlf = b"\r\n" in data
    orig = data.decode("utf-8").replace("\r\n", "\n")
    try:
        text, decls, casts = patch(orig)
    except (ValueError, SyntaxError) as exc:
        return f"REFUSED: {exc}.\nThe pack has changed since this fix was written. Nothing was changed:\n  {nodes}"
    print(f"declarations converted: {decls}")
    print(f"int() casts inserted:   {casts}")
    if text == orig:
        print("no change (already patched).")
    else:
        write_whole(nodes, (text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))
        print(f"written: {nodes}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
