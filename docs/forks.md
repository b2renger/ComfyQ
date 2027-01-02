# Forks and fix packs: kept only for portability, dropped as soon as possible

Written 2026-12-21. Machine-readable version: [tools/maintenance/fork-watch.json](../tools/maintenance/fork-watch.json). Re-check: `node tools/maintenance/fork_watch.cjs` (run every night by [nightly-update.md](nightly-update.md) step 1).

## The rule (owner, 2026-12-16 and 2026-12-21)

The ComfyUI install lives on a removable drive that moves between machines and mounts under any letter. **Nothing non-portable is accepted**: nothing to compile or install on a machine, nothing written outside the ComfyUI folder, no absolute path. When a node pack breaks that rule, we fork it (or write a small fix pack) under [github.com/b2renger](https://github.com/b2renger), make it portable, and pin the commit in the cards that use it.

A fork is temporary. **We track ComfyUI's development (stable releases AND master) and each upstream pack, to know whether the fork is still needed.** When ComfyUI or the upstream offers a clean, portable, official way, we switch to it as soon as it is in a stable ComfyUI release (the owner's rule: never master, never a stand-in) and works on the portable build, then retire the fork.

## What is watched, and how

`fork_watch.cjs` reads only, apart from `git fetch`, which takes each address from `fork-watch.json` (the clone needs no `upstream` remote):
- **ComfyUI**: the installed release (HEAD) and master (`origin/master`), searched for each signal (a class, a requirement, a scheduler...). A signal in the release is **SIGNAL** (test the official way now); on master only it is **COMING** (it will be in a release soon: prepare the test).
- **Each upstream pack**: its default branch, searched for signs that it fixed the problem itself, and the list of its commits not merged into our fork.
- ★ Every search runs a **control** first (a class every ComfyUI release has, a function each upstream has). A failed control, fetch or search, or a watched file or folder that no longer exists, is **UNKNOWN**, never "quiet". Each signal's pattern is tested against an example line in `fork_watch.test.cjs` (in `test:storyboard`), so a pattern that can never match fails the tests.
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

[b2renger/comfyui-dust](https://github.com/b2renger/comfyui-dust), pinned at **06ab31c** (forked at 7f1299c, upstream merged up to f8e4e27). Serves the two Dust cards. ★ **ComfyUI 0.50.0 needs this version**: an older one stops with an error, because ComfyUI's own tokenizer does not know `clean_up_tokenization_spaces` (`generate/engine.py`; drop it when upstream no longer passes it). The other change, in `execute/env.py`: the executor (Python 3.13 + Blender's bpy + sand3d) is a standalone Python in `python_dust\` beside `python_embeded\`. **Why:** upstream builds a uv venv in `%LOCALAPPDATA%` (1.2 GB on C:), and a venv names its base interpreter by absolute path, so it breaks when the drive letter changes. **Drop when:** upstream builds a relocatable executor on the drive, or ComfyUI isolates node packs itself in a portable way (watched: `pyisolate` in ComfyUI). It is the owner's own repo; no pull request to Sandflow unless the owner decides (2026-12-15). The fork's README ("Portable ComfyUI (this fork)") gives each change, its reason and its exit condition.

**Pip requirement: uv** (since upstream's f8e4e27, merged 2026-12-21 at the owner's request): `pip install -r custom_nodes/comfyui_dust/requirements.txt` with `python_embeded`, so uv lives in `python_embeded\Scripts\`, on the drive (0.14.0 here; it replaced 0.7.12, which `comfy-env` had installed and which accepts any uv ≥ 0.4). The executor build uses it, then a uv on PATH; upstream dropped its private uv download, and so did the fork. uv is needed only to build `python_dust\` (first use, or a changed `requirements.lock`); a drive that already carries `python_dust\` never calls it.

### ComfyUI-SYSTMS-Pose — fork of SYSTMS's pack

[b2renger/ComfyUI-SYSTMS-Pose](https://github.com/b2renger/ComfyUI-SYSTMS-Pose), pinned at **a88ec1d** (forked at f64d711, upstream 0.2.0; 2026-12-23, at the owner's request). Serves the six SYSTMS cards; only *Make a portrait speak a recording · LTX 2.5 IC-LoRA + SYSTMS-Pose Voice Lipsync* uses the change. One function in `engine_lipsync.py` (`_onnx_model_files`): Voice Lipsync's Wav2Vec2 model (`onnx/model_int8.onnx`, 318 MB, and `vocab.json`, Apache-2.0) is read from `models/wav2vec2/wav2vec2-lv-60-espeak-cv-ft-ONNX/` (a `wav2vec2` entry of `extra_model_paths.yaml` first) and downloaded there with `local_dir` when missing; outside ComfyUI (the pack's tests) nothing changes. **Why:** upstream calls `hf_hub_download` with no folder, into the user's Hugging Face cache on C:, off the drive, again on every machine, and invisible to the model audit (which must treat that folder as in use). **Drop when:** upstream reads the model from ComfyUI's models folder or downloads it there (watched: `local_dir`, `folder_paths.models_dir` or `get_folder_paths` in upstream's `engine_lipsync.py`; the pattern fires on our fork's code and not on upstream's). Checked: the pack's 29 tests pass; two runs of the talking card on the Wav2Vec2 engine left nothing in `~/.cache/huggingface`. The fork's README ("Why this fork") gives the change, its reason and its exit condition.

### ComfyUI-CrossDriveViewFix — our own fix pack

[b2renger/ComfyUI-CrossDriveViewFix](https://github.com/b2renger/ComfyUI-CrossDriveViewFix), at **2cbccdc**. A `prestartup_script.py` makes `os.path.commonpath` return `""` on "Paths don't have the same drive", so ComfyUI's `/view` answers 403 instead of crashing with a 500 when a 3D path was stored under another drive letter. **Drop when:** core's `/view` handles paths on another drive (watched: the unguarded `commonpath` line in `server.py` changing). Still needed on 0.49.3 and on master (checked 2026-12-21).

### ComfyUI-MeshMaterialFix — our own fix pack, for 3D models that come out dark

[b2renger/ComfyUI-MeshMaterialFix](https://github.com/b2renger/ComfyUI-MeshMaterialFix), at **cbea5c1**. Not for portability: for a fault of ComfyUI (the owner, 2027-01-02: "an external fix documented, publicly released and re-appliable after each comfy update"). The report with the pictures: [2027-01-02-1554-dark-3d-models.html](reports/2027-01-02-1554-dark-3d-models.html).

ComfyUI carries a model's material (colour, metal and roughness, as plain numbers) from a loaded file to the saved one, also when the picture those numbers belong to has changed. The rule of the pack: **a factor belongs to its picture; it leaves when that picture is replaced or cannot be saved, and is never touched otherwise.** It wraps three functions in memory when ComfyUI starts, and changes no file of ComfyUI.

| Correction, as the log names it | The fault | Drop when |
|---|---|---|
| `paint` | a painted model keeps its old colour, which multiplies the paint (ComfyUI's grey for a bare model is 0.22: the paint shows at 22 % of its light) | ComfyUI's draft [pull request 18720](https://github.com/Comfy-Org/ComfyUI/pull/18720) is in a stable release: it has the same rule |
| `points` | the same, with the colours kept at the points of the shape (a mesh made from a splat) | *Apply Texture to Mesh* drops them itself |
| `metal` | a textured model that is reduced or remeshed loses its metal map and keeps its "metal 1": all of it is metal | ComfyUI drops the two numbers with the map |
| `white` | a plain white model is saved in ComfyUI's grey | *Get 3D Components* keeps white |

★ **It tests itself at every start**, on one triangle. Each correction whose fault is gone stays off, and the log says so: `[MeshMaterialFix] on: paint, points, metal, white.` is the normal line; "ComfyUI does this itself now: …" and "This node pack can be removed." are the signs to retire it. When ComfyUI's code has changed too much for the trial, the correction stays off and the line says "look for a new version". So after a ComfyUI update: read that line. `fork_watch.cjs` only says when to look: it searches the source of ComfyUI for a change near each fault (none of its own for `points`), and a correction made elsewhere would not wake it.

★ **No card may need it.** A class machine can be without the pack, and the files travel between machines: the UV card keeps the neutral paint in its own graph, and `server/workflows/unwrappedMesh.test.js` stays. The pack's node *Repair a dark 3D model* is for graphs made by hand in ComfyUI, not for a card.

Files already saved: `python_embeded\python.exe -s ComfyUI\custom_nodes\ComfyUI-MeshMaterialFix\repair.py --check ComfyUI\output` names the faulty ones; without `--check` it writes a `-repaired.glb` beside each.

## Not forks, tracked elsewhere

- Hand patches to ComfyUI's own files waiting for a release: [tools/maintenance/comfyui-waiting.json](../tools/maintenance/comfyui-waiting.json), checked by ComfyQ's updater.
- comfy-kitchen fixes (upstream issue #274, the same fault in the two-step INT8 attention, not reported, and the window-attention cache): [tools/maintenance/fix_comfy_kitchen.py](../tools/maintenance/fix_comfy_kitchen.py), re-applied by the updater.
- Our own packs that are not workarounds (ComfyUI-BLIP-3D, ComfyUI-Face-Keyframes, ComfyUI-Song-Stems, ComfyUI-PreciseVideoEdit) are not watched here.
- [ComfyUI-Code2Video](https://github.com/b2renger/ComfyUI-Code2Video) is a fork that is not a workaround and stays: its films (`code2video/films/`) are ours. From the original (jtydhr88, v1.3.1) it takes the renderer, and it leaves out the agent route, which has no login and runs Python scripts, and Blender. Merge a new release of the original by hand, when a card needs something in it.
