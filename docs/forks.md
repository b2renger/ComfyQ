# Forks and fix packs: kept only for portability, dropped as soon as possible

Written 2026-12-21. Machine-readable version: [tools/maintenance/fork-watch.json](../tools/maintenance/fork-watch.json). Re-check: `node tools/maintenance/fork_watch.cjs` (run every night by [nightly-update.md](nightly-update.md) step 1).

## The rule (owner, 2026-12-16 and 2026-12-21)

The ComfyUI install lives on a removable drive that moves between machines and mounts under any letter. **Nothing non-portable is accepted**: nothing to compile or install on a machine, nothing written outside the ComfyUI folder, no absolute path. When a node pack breaks that rule, we fork it (or write a small fix pack) under [github.com/b2renger](https://github.com/b2renger), make it portable, and pin the commit in the cards that use it.

A fork is temporary. **We track ComfyUI's development (stable releases AND master) and each upstream pack, to know whether the fork is still needed.** When ComfyUI or the upstream offers a clean, portable, official way, we switch to it as soon as it is in a stable ComfyUI release (the owner's rule: never master, never a stand-in) and works on the portable build, then retire the fork.

## What is watched, and how

`fork_watch.cjs` reads only (apart from `git fetch`):
- **ComfyUI**: the installed release (HEAD) and master (`origin/master`), searched for each signal (a class, a requirement, a scheduler...). A signal in the release is **SIGNAL** (test the official way now); on master only it is **COMING** (it will be in a release soon: prepare the test).
- **Each upstream pack**: its default branch, searched for signs that it fixed the problem itself, and the list of its commits not merged into our fork.
- ★ Every search runs a **control** first (a class every ComfyUI release has, a function each upstream has). A failed control, fetch or search is **UNKNOWN**, never "quiet". Each signal's pattern is tested against an example line in `fork_watch.test.cjs` (in `test:storyboard`), so a pattern that can never match fails the tests.
- Exit 0: every fork still needed. 2: a signal fired. 1: some check could not run.

**On a signal:** test the official way on the card(s) the pack serves (same inputs, look at the outputs), in the daytime. If it works and is in a stable release, switch the cards, retire the fork's change, update this file and `fork-watch.json`. A signal on master is written in the nightly report and waits for the release.

## The packs

### ComfyUI-H3-Splat — fork of tazmannner's pack

[b2renger/ComfyUI-H3-Splat](https://github.com/b2renger/ComfyUI-H3-Splat), pinned at **af9cdf5** (forked at 93058d1). Serves *Turn a picture into a 3D splat you can see from every side · H3 Splat*. Each change, its reason and its exit condition are in the fork's README ("Why this fork"); in short:

| Change | Why (portability) | Drop when |
|---|---|---|
| gsplat's CUDA module shipped prebuilt (Python 3.12 + torch 2.8.0+cu128, sm_86/89/120 + PTX) | upstream compiles it at first use with nvcc + Visual Studio; no portable install has them | ComfyUI core trains splats or installs gsplat, or upstream ships a Windows module |
| `run_script.py` puts `lib/` and `scripts/` on `sys.path` | upstream uses `PYTHONPATH`, which `python_embeded` ignores | upstream stops relying on `PYTHONPATH` |
| `h3_portable.py`: ffmpeg from imageio-ffmpeg, ffprobe from PyAV | upstream needs both on PATH | upstream finds ffmpeg itself |
| VGGT-1B in `models/vggt/VGGT-1B/` | upstream keeps 5 GB inside the pack folder | upstream reads `models/`, or core loads VGGT |
| core `SPLAT` output; `keep_work_files` / `also_remove` | ComfyUI's own nodes save .spz/.ply/mesh; a job leaves nothing in `output/h3splat/` | upstream outputs `SPLAT` and cleans up |

★ The module is tied to torch 2.8, like the TRELLIS kernels: moving torch off 2.8 means rebuilding it ([tools/windows-gsplat/build_windows.bat](https://github.com/b2renger/ComfyUI-H3-Splat/blob/af9cdf5/tools/windows-gsplat/build_windows.bat) in the fork). Card-level change, not the fork: the author's `beta57` scheduler (RES4LYF, not in ComfyUI) is core `BetaSamplingScheduler` with alpha 0.5, beta 0.7, the same schedule.

### comfyui-dust — fork of Sandflow's pack

[b2renger/comfyui-dust](https://github.com/b2renger/comfyui-dust), pinned at **4a6f839** (forked at 7f1299c, upstream merged up to f8e4e27). Serves the two Dust cards. One change, in `execute/env.py`: the executor (Python 3.13 + Blender's bpy + sand3d) is a standalone Python in `python_dust\` beside `python_embeded\`. **Why:** upstream builds a uv venv in `%LOCALAPPDATA%` (1.2 GB on C:), and a venv names its base interpreter by absolute path, so it breaks when the drive letter changes. **Drop when:** upstream builds a relocatable executor on the drive, or ComfyUI isolates node packs itself in a portable way (watched: `pyisolate` in ComfyUI). It is the owner's own repo; no pull request to Sandflow unless the owner decides (2026-12-15). The fork's README ("Portable ComfyUI (this fork)") gives each change, its reason and its exit condition.

**Pip requirement: uv** (since upstream's f8e4e27, merged 2026-12-21 at the owner's request): `pip install -r custom_nodes/comfyui_dust/requirements.txt` with `python_embeded`, so uv lives in `python_embeded\Scripts\`, on the drive (0.14.0 here; it replaced 0.7.12, which `comfy-env` had installed and which accepts any uv ≥ 0.4). The executor build uses it, then a uv on PATH; upstream dropped its private uv download, and so did the fork. uv is needed only to build `python_dust\` (first use, or a changed `requirements.lock`); a drive that already carries `python_dust\` never calls it.

### ComfyUI-CrossDriveViewFix — our own fix pack

[b2renger/ComfyUI-CrossDriveViewFix](https://github.com/b2renger/ComfyUI-CrossDriveViewFix), at **2cbccdc**. A `prestartup_script.py` makes `os.path.commonpath` return `""` on "Paths don't have the same drive", so ComfyUI's `/view` answers 403 instead of crashing with a 500 when a 3D path was stored under another drive letter. **Drop when:** core's `/view` handles paths on another drive (watched: the unguarded `commonpath` line in `server.py` changing). Still needed on 0.49.3 and on master (checked 2026-12-21).

## Not forks, tracked elsewhere

- Hand patches to ComfyUI's own files waiting for a release: [tools/maintenance/comfyui-waiting.json](../tools/maintenance/comfyui-waiting.json), checked by ComfyQ's updater.
- comfy-kitchen fixes (upstream issue #274 and the window-attention cache): [tools/maintenance/fix_comfy_kitchen.py](../tools/maintenance/fix_comfy_kitchen.py), re-applied by the updater.
- Our own packs that are not workarounds (ComfyUI-BLIP-3D, ComfyUI-Face-Keyframes) are not watched here.
