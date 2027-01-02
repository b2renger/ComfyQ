# The ComfyUI install

Read before updating ComfyUI, touching a node pack, a Python package, a model folder, or `server/maintenance/`. The hand guide to the drive, and what to do when ComfyUI does not start: [tools/maintenance](../../tools/maintenance/README.md). The nightly run: [nightly-update.md](../nightly-update.md).

## Now

- **ComfyUI 0.50.0**, since 2026-12-31. Python 3.12, **torch 2.8.0+cu128**, comfy-kitchen 0.2.45, comfy-aimdo 0.6.2, frontend 1.62.3, templates 0.11.145. The log's yellow "PyTorch CUDA below 13.0" is expected. Keep this line true: the nightly run updates it. What each version changed, and its regression run: PROJECT-HISTORY, by version number.
- **What 0.50.0 changed for us** (2027-01-01, every card run on it): Pixal3D and the Direct3D refine take 12 to 14 % longer, on purpose (ComfyUI #18506, less memory). After hours without a restart one ComfyUI held about 140 GB of the memory Windows promises: restart it between two long uses. One black film (*Wan 2.2, four key frames*), once, cause unknown: twelve repeats were right. A result the sweep flags SUSPECT is run again before anything is blamed, and the card's `disabledPerfFlags` read first ([serving.md](serving.md#comfyui-outlives-comfyq-on-purpose)). The Dust pack must be at 06ab31c or later.
- Nothing is waited for from upstream (`tools/maintenance/comfyui-waiting.json` is empty).
- **Stable releases only** (owner): never master, never a stand-in pack.
- **Every call to ComfyUI goes to `/api/…`** (0.50.0 warns that the addresses without it "will be removed"; every version in use has both). Not `/internal/…`, nor the websocket `/ws`. [comfyRestClient.test.js](../../server/workers/comfyRestClient.test.js) fails on a call that forgets it.

## What must not move

- ★★ **torch stays at 2.8.** The compiled modules of ComfyUI-Trellis2, ComfyUI-BLIP-3D (`o_voxel`, `flex_gemm`, `cumesh`, `flash_attn`) and ComfyUI-H3-Splat (gsplat) are built for it. Never run `update_comfyui_and_python_dependencies.bat`. Those modules need an RTX 40, 50 or PRO card: not a 3090 nor an RTX A6000.
- ★★ **comfy-kitchen is patched** ([fix_comfy_kitchen.py](../../tools/maintenance/fix_comfy_kitchen.py)): without it every Qwen 3.5 prompt improver fails, RelayVSR fails on square videos, and Direct3D-V3 fails on some 3D models (one point alone in a cube of its grid; found 2026-12-30). ★ Two of the three are the same fault, a dimension of size one read as a wrong stride: suspect it first when a kitchen kernel refuses a shape. ★ 0.2.45 rewrote the line of the first fix and kept the fault: the script knows both forms, and `fix_comfy_kitchen.test.cjs` tries it on each. After an update, read its last line: a fix that finds nothing to change says FAILED. pip puts the unpatched one back, so ComfyQ's ComfyUI update and dependency install run the fix by themselves, finished or not. It is also the Maintenance task *Re-apply the comfy-kitchen fixes*.
- **Repair the ComfyUI install** ([repair_all.py](../../tools/maintenance/repair_all.py), or `REPAIR.bat`) puts back the other hand fixes after a pack update; `--check` only reports. Last needed on 2026-12-30: five menus of ComfyUI-Trellis2, which no card uses. Restart ComfyUI after it.
- Nothing on the drive may hold an absolute path or a drive letter: it mounts under other letters ([why, and what was found](../machine-memory/portable-no-drive-letters.md)). The embedded Python ignores `PYTHONPATH` ([embedded-python-pth.md](../machine-memory/embedded-python-pth.md)).

## Node packs

- ★★ **A fork exists only for portability, and is temporary** (owner, 2026-12-21): nothing to compile or install, nothing written off the drive, no absolute path. Each change has its reason and its exit condition in [forks.md](../forks.md) and in the fork's README, and goes as soon as the official way is in a stable release and works. `tools/maintenance/fork_watch.cjs` looks every night.
- A pack is pinned to a commit in the text of the cards that use it: [library.md](library.md#cards-that-need-more-than-comfyui). A change to a pack is live only after ComfyUI restarts.
- Our own packs, not workarounds: [ComfyUI-BLIP-3D](https://github.com/b2renger/ComfyUI-BLIP-3D), [ComfyUI-Face-Keyframes](https://github.com/b2renger/ComfyUI-Face-Keyframes), [ComfyUI-Song-Stems](https://github.com/b2renger/ComfyUI-Song-Stems), [ComfyUI-PreciseVideoEdit](https://github.com/b2renger/ComfyUI-PreciseVideoEdit), and [ComfyUI-Code2Video](https://github.com/b2renger/ComfyUI-Code2Video), a fork that stays: the films are ours, and the original's open agent route and its Blender are taken out ([forks.md](../forks.md)).
- ★ **3D models came out dark, or as grey metal** (ComfyUI, all versions up to 0.50.0 and its main branch of 2027-01-01): an old colour or metal number of the loaded model stayed under the new paint. [ComfyUI-MeshMaterialFix](https://github.com/b2renger/ComfyUI-MeshMaterialFix) corrects it in memory at each start and needs nothing after an update, except to read its line in ComfyUI's log: *on: paint, points, metal, white*. What it does, and when it goes: [forks.md](../forks.md). No card may need it: a card that saves an unwrapped model paints it first (`unwrappedMesh.test.js`).
- After a pack update, run the cards that use it before and after, and look: PROJECT-HISTORY 2026-12-23 d.

## Models

- Some models are **folders**, not files. The audit and the prune scan must treat them as in use: `models/whisper/whisper-large-v3-turbo/`, `models/blip3d/`, `models/facebook/dinov3-vitl16-pretrain-lvd1689m`, the TRELLIS decoders in `models/microsoft/`, `models/vggt/VGGT-1B/`, `models/wav2vec2/wav2vec2-lv-60-espeak-cv-ft-ONNX/`.
- What keeps a model alive on the drive, beyond a file name in a graph: [model-audit-usage-classes.md](../machine-memory/model-audit-usage-classes.md). The decision sheet: [model-audit](../../tools/maintenance/model-audit/README.md). The rules for anything that deletes: [lessons.md](lessons.md#tools-that-delete).

## The second install, for training

`ComfyUI_windows_training\`, beside the serving one, on the drives that have it (pilot of 2026-11-18; experimental). OmniLoRA is its only custom pack; it reads the serving models through a relative `extra_model_paths.yaml` and starts on `127.0.0.1:8190` from the admin panel's **Training** tab ([server/training/](../../server/training/)).

- ★★ **OmniLoRA is never installed in the serving ComfyUI:** it patches torch and ComfyUI's LoRA mapping as it loads. The tab refuses to start if it is there.
- Serving, batches and the sweep are refused while it runs; one training holds up to 21 GB.
- A character needs regularisation pictures, or "a woman" becomes the character. A product's captions carry the trigger word alone ("zkwatch, on a desk"), or its class turns into the product.
- A trained LoRA is published into the serving `models/loras` as `krea2_…` or `moss_…`, which is what the cards' LoRA menus look for.
