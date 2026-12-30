# ComfyQ: when something goes wrong

For whoever runs the machine. Each title is the message or the symptom.

## `'better-sqlite3' build failed during install`
On a supported LTS, `better-sqlite3` (v12+) normally installs a prebuilt binary for the running Node version, with no compilation; loading it under a different Node major version (for example a drive cloned from a Node-24 machine) fails until you delete the `node_modules` folders and run `npm install` again. If you see this error you're either on an **unsupported Node version** (check `node --version` against [.nvmrc](../.nvmrc) — run `nvm use`/`fnm use`) or on a platform with no prebuild, which falls back to a source build. For the source build, install the native toolchain: Visual Studio Build Tools with the C++ workload (Windows) or `build-essential` + `python3` (Linux), then `npm install` again.

## `npm WARN EBADENGINE Unsupported engine` (or wrong Node version)
ComfyQ targets an LTS Node line (26, 24 "Krypton" or 22 "Jod"). npm prints this warning on any other Node, which includes the odd-numbered "Current" releases (23, 25, …). Switch with `nvm use` / `fnm use` (reads [.nvmrc](../.nvmrc)), or install Node 26 LTS from [nodejs.org](https://nodejs.org/) (on Windows, `winget install --id OpenJS.NodeJS.LTS --exact`; `OpenJS.NodeJS` is the Current line).

## `Litegraph format detected. ComfyQ v2 requires API format.`
You uploaded a workflow saved with the standard "Save" button. v2 deliberately does not auto-convert. Re-export with **File → Export (API)** in ComfyUI (older ComfyUI menus: enable **Settings → Dev mode**, then **Save (API Format)**). (Why: [implementation_plan.md](../implementation_plan.md#why-v2).)

## `Workflow unavailable: Missing workflow file: <id>.api.json`
The folder `workflows/<id>/` has a `meta.json` but no API workflow. Drop your `<id>.api.json` next to the meta and click **Refresh** in the admin Workflow library.

## Server starts in admin mode unexpectedly
Admin mode is the normal boot. A machine starts serving only after **Activate & serve**, after a storyboard batch is queued while the machine is in admin mode (it then serves the batch's first workflow), or when it was serving when ComfyQ last stopped (the `server/data/.serving` marker — see [After a restart](admin-guide.md#after-a-restart) in the admin guide). **Stop serving**, **Reset to admin** and **Stop & kill all** clear that marker on purpose, and setting `"mode"` in `config.json` by hand does not change how the machine boots. If it should have resumed serving and did not:
- **ComfyUI failed to start.** The server console says `ComfyUI would not start after several attempts — reverting to admin mode`; the lines just before it say why.
- **The ComfyUI paths are empty and auto-detect found no install** (`ComfyUI paths are not configured`). Set them in **Manage ComfyUI → ComfyUI Settings**.

(Separately: v2 archives a v1 `config.json` to `config.json.v1-<n>.bak` on first boot.)

## `ComfyQ stopped while ComfyUI was being updated`
On the update card (Maintenance), after ComfyQ was closed or crashed in the middle of an update. ComfyUI may stand between two versions, with local edits set aside on a branch named `backup_branch_<date>`. Press the same **Update** button again before you serve: it carries on from where the install stands. Then restart ComfyUI: the card says so, even if the second run had nothing left to move. The message goes when any update has finished, or when you dismiss it.

## `Python executable not found: ...\python_embeded\python.exe` (or similar)
The portable ComfyUI bundle nests `main.py` inside a `ComfyUI/` subdirectory. Set `root_path` to the inner folder (e.g. `F:\ComfyUI_windows_portable_nvidia\ComfyUI_windows_portable\ComfyUI`), **not** the wrapper. With that root, `python_executable: ../python_embeded/python.exe` resolves correctly.

## Activating a workflow does nothing / server stuck after "Exiting for restart"
Make sure you're running with `npm run dev` (which uses nodemon). v2's `exitForRestart()` bumps the mtime of `server/index.js` so nodemon's watcher picks it up; if you've replaced nodemon with a different supervisor, point it at `server/` and trigger restart on file change.

## Job stuck in `processing` forever
v2 reconciles in-flight jobs to `failed: server-restart` on every server boot, and cancels what they left running in ComfyUI, so a restart loses the job but does not leave the GPU busy with it. If a job is genuinely stuck during a run, click **Stop & kill all** in admin (cancels every job, kills ComfyUI if ComfyQ started it — one started by hand is left running — and restarts in admin mode; ComfyUI then starts again, empty, unless `comfy_ui.autoStart` is off — to keep it stopped, use **Manage ComfyUI → Stop ComfyUI** afterwards), or kill ComfyUI manually — the worker emits a failure event and the job moves to `failed: comfyui-process-exited`.

## Sampling is hundreds of times slower when ComfyQ spawns ComfyUI than when you launch it standalone
Symptom: 800+ s/iter on a high-end GPU; nvidia-smi shows the model loaded but no GPU activity. Almost always a Python environment leak: the Node/nodemon parent inherits a conda or venv activation, and the activated env's `site-packages` shadows the portable's torch with a CPU-only or wrong-CUDA build. ComfyQ now strips `PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`, `VIRTUAL_ENV`, `CONDA_PREFIX`, `CONDA_DEFAULT_ENV`, `CONDA_PROMPT_MODIFIER`, `CONDA_SHLVL`, `CONDA_PYTHON_EXE` before spawn and scrubs any conda-prefix directories from `PATH`. Watch for `[ComfyProcess] Stripped env vars: …` and `[ComfyProcess] Removed N env-prefix entries from PATH` near the spawn line — if anything is listed, that was the culprit. Cleanest long-term fix: launch ComfyQ from a shell with no conda/venv active.

## Sampling stalls / no step progress on a near-VRAM-budget model (LTX-AV, Flux2 9B at high res)
ComfyQ does **not** pass `--highvram` to ComfyUI. On a 24 GB card running a 23.8 GB model, `--highvram` forces full-load mode, which then thrashes against the text encoder (~11 GB) on every step. The default dynamic-VRAM loader (what `run_nvidia_gpu.bat` uses) handles near-budget models far better. If your rig has 48+ GB of VRAM and you specifically want the perf bump from highvram, edit [server/workers/comfyProcess.js](../server/workers/comfyProcess.js) and add `'--highvram'` back to `comfyArgs`.

## A ComfyUI browser tab pops open every time the server spawns ComfyUI
ComfyQ passes `--disable-auto-launch`. If you still see the tab, you're either attached to an external ComfyUI instance (start ComfyQ first, then it spawns its own) or your ComfyUI build ignores the flag — verify with the spawn line in the server log.

## How do students get a photo into an image-input workflow?
Image and video parameters render a file-upload widget — click to browse or drag-and-drop. There's no in-app webcam capture (removed 2026-05-19; it needed an HTTPS secure context the plain-HTTP workshop setup can't provide). On a phone the OS file picker offers **Take Photo** directly, so camera input still works; on desktop, drag in any image file.

## `/admin` shows a blank page or 404
The `/admin` path is overloaded — the SPA owns the bare path, the Express API owns every sub-path (`/admin/mode`, `/admin/config`, …). Vite's proxy needs a `bypass` hook to let the bare path fall through to the SPA; we ship one in [client/vite.config.js](../client/vite.config.js). If you ever see a 404 here, check that vite.config.js still has the `bypass(req)` handler on the `/admin` proxy entry. The fix only takes effect after a dev-server restart (`Ctrl+C`, then `npm run dev` — HMR doesn't pick up vite.config.js changes).

## Workflow validation: `Invalid image file: <filename>`
ComfyUI couldn't find that filename in its `input/` directory. Two common causes: (1) the workflow's hardcoded default doesn't exist on this rig — re-upload an image in the booking form before submitting, or (2) the input file was removed from `ComfyUI/input` (the clone wipe, or the folder cleared by hand) — re-upload it. Student uploads (`comfyq_session__…`) are never swept on a timer; only the copies calibration stages (`comfyq__…`, 30 min) and storyboard chain frames (24 h) are.

## `sage_sdpa_prequantized: quantized tensors and output must be contiguous`
*Add fine detail to a rough 3D model · Direct3D-V3* stops with this on some 3D models and not on others: a fault of comfy-kitchen, a library of ComfyUI, when one point of the model is alone in a cube of the grid. ComfyQ carries the fix. In the admin panel, **Maintenance → Maintenance scripts → Re-apply the comfy-kitchen fixes**, then restart ComfyUI. A ComfyUI update made from ComfyQ does it by itself.

## Calibration uses sample media from an assets directory
Calibration runs the workflow for real, so workflows with image, video, audio or 3D inputs need a sample file. **The library's cards bring theirs**: they name a file of `tools/test-suite/standard/`, which comes with ComfyQ, and need nothing on the drive. If one is missing you'll see `This card is measured on the image "standard/…", which is not in …`: run `git pull`.

A card you add yourself can name a file too: set `meta.warmupParams.<key>` to `"asset:standard/<file>"` for one of [the standard files](../tools/test-suite/standard/README.md), or to `"asset:<file name>"` for one of yours in the **assets directory** (`assets.dir` in `config.json`, default `D:\_assets`, or the `_assets` folder at the root of the drive ComfyUI was auto-detected on). Choose it well when the content matters: a face to animate, a person to track, a 1 MP picture whose size sets the output size. A named file is never replaced by another. When a card names none, ComfyQ picks one from the assets directory: a typical-sized image or mesh (the median file), the smallest video or audio clip. The card then says **measured on** and the file's name, because its time and memory are those of that file. If a video, audio or 3D input can't be satisfied you'll see `Cannot calibrate: no <type> asset available …`: drop a file of that type into the assets dir or set `meta.warmupParams` for that key. Image inputs fall back to a built-in reference PNG when the assets dir has no image.

## Calibration can be run from the admin panel
The per-workflow **gauge** button works in admin mode too: it uses the ComfyUI that admin mode starts at boot (or starts one if none is running, e.g. with `comfy_ui.autoStart: false`), and that instance is reused for later calibrations and left running so activating a workflow afterwards attaches instantly. It does **one real run** (with all model VRAM freed first) and splits it at the first sampler step into **model-load** time and **generation** time — reporting a first-run figure (incl. load) and the recurring generation figure the timeline uses. The run gets a fresh random seed so it never returns ComfyUI's cached result (an identical re-submission would finish in ~1s and report a bogus duration). If the ComfyUI paths aren't set yet, you'll get `Configure the ComfyUI paths … before calibrating`. *(In student mode the calibration runs on the served workflow's own ComfyUI (the main lane's, for a workflow that is not being served): jobs that come due while it runs wait for it to finish instead of failing. It is refused while a job is already running there. It is also refused when the ComfyUI it would run on was started with a performance flag the workflow lists in `disabledPerfFlags` — for example the SeedVR2 7B int8 upscaler while fp16 accumulation is on. Calibrate that workflow from admin mode, which relaunches ComfyUI without the flag, or open a lane for it with **Serve alongside**.)*

## `git pull` refuses because of a `runtime.json`
This machine calibrated some cards, and nobody committed the figures. Since 31 December 2026 each graphics card has its own file (`<id>.rtx-5090.runtime.json`), so this happens once, on the pull that brings the change, or between two machines with the same graphics card. To keep this machine's figures, in PowerShell, from the ComfyQ folder:

```
git diff --name-only -- "workflows/*/*.runtime.json" | ForEach-Object { Copy-Item $_ ($_ -replace '\.runtime\.json$', '.kept.runtime.json') }
git checkout -- "workflows/*/*.runtime.json"
git pull
```

ComfyQ reads the `.kept.` files as this graphics card's figures. To share them, give them their real names first: `node server/workflows/bundleCompleteness.test.js` lists them. To drop the figures instead, run the last two lines alone and calibrate again. Avoid `git stash pop` here: it puts this machine's figures into another graphics card's file.

## "This graphics card has 96 GB and this ComfyUI may fill it"
On a graphics card larger than 32 GB, ComfyUI keeps more models loaded than the same job needs, and the memory figure would be too high for a smaller machine. In admin mode the gauge takes care of it: it restarts ComfyUI with the room of a 32 GB card, and the next launch gives it the whole card back. You see this message when ComfyQ may not restart it: while serving, or when ComfyUI was started outside ComfyQ. Stop serving, close that ComfyUI, and press the gauge in admin mode. If ComfyUI is working on a job started from its own page, the gauge asks you to wait for it.
