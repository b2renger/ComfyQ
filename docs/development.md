# ComfyQ: how it is built, and working on it

## Prerequisites

- **Node.js 26 LTS** — what the master runs since 2026-11-12, pinned in [.nvmrc](../.nvmrc). Node 24 LTS ("Krypton") and 22 LTS ("Jod", from 22.12: Vite 7 needs it) also work. ComfyQ deliberately tracks an **LTS** line for broad machine compatibility; the odd-numbered "Current" releases (23, 25, …) are not supported. npm's `engines` check (`^22.12.0 || ^24.0.0 || ^26.0.0`, in all four `package.json`) warns on any other version, so 23 and 25 warn. With [nvm](https://github.com/nvm-sh/nvm) or [fnm](https://github.com/Schniz/fnm), run `nvm use` / `fnm use` in the repo root to pick up `.nvmrc` automatically. ★ winget has two packages: `OpenJS.NodeJS` is the wrong one (Current); use `OpenJS.NodeJS.LTS`. To swap: `winget uninstall --id OpenJS.NodeJS --exact`, then `winget install --id OpenJS.NodeJS.LTS --exact` (needs an administrator). Move `.nvmrc` when the master moves.
- **Git for Windows** — needed for `git pull`, the once-per-machine `safe.directory` command below, and the admin panel's update checks and node-pack installs (they run `git fetch`, `git pull --ff-only` and `git clone`). The drive does not carry git: `winget install --id Git.Git --exact`.
- ComfyUI installed and able to run on the same machine. Tested on RTX 4090 and 5090 with portable ComfyUI installs. An RTX 3090 has not been tested with this library, and the 3D packs need a newer card (see [tools/maintenance/README.md](../tools/maintenance/README.md)).
- C++ build tools available to npm — only needed as a **fallback** for `better-sqlite3`. On a supported LTS `npm install` downloads a prebuilt binary for your Node version (no compile), so most machines need nothing extra. That binary only works with the Node major version that installed it: `Start-ComfyQ.bat` notices another Node and fetches it again (it needs the internet for that); if you start with `npm run dev`, run `node tools/deps-check.cjs` first. If a prebuild isn't available for your platform, the install falls back to compiling from source: on Windows that needs Visual Studio Build Tools (C++ workload). It is the only native dependency; the four lockfiles are committed, so every machine installs the same versions.

## Install & run

```bash
git clone <repo>           # the default `main` branch is the active line
cd ComfyQ
npm install        # postinstall also installs client + server deps
npm run dev        # concurrently starts server (port 3000) + client (vite :5173, HTTP)
```

**Once per machine, on a cloned drive or in a repo folder another Windows user created:** run `git config --global --add safe.directory "*"` before the first `git pull`. Windows records the folders as belonging to the account that set them up, and git refuses to work in them ("detected dubious ownership") until this is set. Git reads the setting only from your own user config, so it cannot travel on the drive.

On Windows you can instead **double-click `Start-ComfyQ.bat`** in the repo folder. It checks that Node is installed, runs `npm install` when a `node_modules` folder is missing or a pull changed the dependencies ([tools/deps-check.cjs](../tools/deps-check.cjs)), starts `npm run dev`, and opens the page once it answers; double-clicking it again while ComfyQ is running just opens the page. Keep its window open — closing it (or Ctrl+C) stops ComfyQ, but not ComfyUI. To stop ComfyUI too, do it before closing the window: **Reset to admin** (if the machine is serving), then **Manage ComfyUI → Stop ComfyUI**. If the window is already closed, double-click `Start-ComfyQ.bat` again and stop ComfyUI the same way; with `comfy_ui.autoStart` off there is one extra step, described under *ComfyUI outlives ComfyQ* in the [admin guide](admin-guide.md#the-two-modes).

Open **`http://localhost:5173`** (or one of the `http://<lan-ip>:5173` URLs printed at boot). Vite serves plain HTTP and proxies the backend, so the page, the API, and the websocket all share a single origin. No certificate, no warning — students just open the URL. On first boot the server starts in **admin mode** and redirects to `/admin`. Once the ComfyUI paths are set (on a standard portable install they are found automatically), it also starts ComfyUI in the background; set `comfy_ui.autoStart: false` in `config.json` to turn that off.

> Why plain HTTP? A self-signed HTTPS cert can't be trusted across Safari + Chrome + phones in a BYOD workshop without installing a CA root on every device — and Safari won't even extend a click-through to the websocket or to downloads. HTTP removes all of that. The only feature HTTPS would have enabled — in-browser webcam capture (`getUserMedia`) — has been removed; image/video inputs are uploaded as files instead (a phone's file picker still offers "Take Photo").

## Workflow folder layout

```
workflows/
└── image_flux2_klein_9b_t2i/
    ├── image_flux2_klein_9b_t2i.api.json         the workflow ComfyQ runs (API format, REQUIRED)
    ├── image_flux2_klein_9b_t2i.meta.json        the metadata: card text, exposed fields (REQUIRED)
    ├── image_flux2_klein_9b_t2i_template.json    the editable ComfyUI graph (REQUIRED — Open in ComfyUI and the prune scan read it)
    ├── image_flux2_klein_9b_t2i.rtx-5090.runtime.json   measured timing + VRAM, one file for each graphics card,
    │                                             written by calibration (committed)
    └── image_flux2_klein_9b_t2i.config.meta.json (optional, per-deployment overrides — no bundle ships one)
```

All of these files are tracked by git, so they travel with the repo. The admin panel writes `meta.json` itself — **Edit metadata**, **Validate** (which clears the `experimental` flag) and **Add workflow** — and calibration writes the `runtime.json` of this machine's graphics card. Both are committed files, so a rig where someone edited or calibrated a workflow has local changes, and a later `git pull` may refuse to overwrite them until they are committed or discarded. Two machines with different graphics cards never write the same `runtime.json`; commit it on the machine that made it, and every other one can read it after a pull. `config.meta.json` is read if present, to override a field's label, default, order or visibility, or to hide the workflow, but nothing in the admin panel writes it.

The schema of a `meta.json`, with a comment on each field: [server/config/schemas.js](../server/config/schemas.js).

## Architecture (one-line tour)

```
HTTP/Socket.IO  →  routes + RealtimeBus  →  JobQueue (sqlite — every lane's jobs)
                                                 ▲
                                                 │  each lane's executor claims only its own workflow's jobs
LaneManager — one lane per served workflow       │
   └─ lane:  JobExecutor ────────────────────────┘
               │
               ▼
             LocalComfyUIWorker  →  ComfyUI (its own port; started detached by comfyLauncher,
               │                     so it outlives ComfyQ; logs + PIDs in .comfyq-lanes/)
               ▼
             ComfyRestClient + ComfyWsClient (auto-reconnect)

WorkflowRegistry  ──── reads ────▶  workflows/<id>/{api,meta,_template,runtime,config.meta}.json
```

One lane runs on the install's own ComfyUI (the configured port, the install's own folders); any other lane gets its own ComfyUI on the next free port, with its own user and temp folders under `.comfyq-lanes/`. The bus, the admin routes and calibration reach the *main* lane through live proxies, so nothing holds on to a lane that has been closed.

How each part works now: [serving.md](context/serving.md) (the machine, lanes, batches), [jobs.md](context/jobs.md), [cards.md](context/cards.md), [library.md](context/library.md), [comfyui.md](context/comfyui.md), [interface.md](context/interface.md) and [lessons.md](context/lessons.md). [CLAUDE.md](../CLAUDE.md) is the short core Claude Code loads, with the rules for working here. [implementation_plan.md](../implementation_plan.md) is the original plan, kept as it was.

## Configuration

`config.json` (v2) is generated automatically and updated through the admin UI. Its schema and defaults: [server/config/schemas.js](../server/config/schemas.js). It is per-deployment and not committed (see `.gitignore`).

A previous v1 config is automatically renamed to `config.json.v1-<n>.bak` on first boot.

## Development

```
npm run dev              # full stack (server with nodemon + client with vite)
npm run server           # server only
npm run client           # client only
npm run test:storyboard  # every unit test (server + client utils); no ComfyUI or GPU needed
npm run test:ui          # the student page, its form and the admin panel, in a real browser; no ComfyUI or GPU needed
npm --prefix client run build:discovery   # the page's result viewers as one file, for Discovery's Gallery
```

`build:discovery` writes `desktop/renderer/viewer/view.js`, which is not committed: `npm run desktop` and `npm run dist` build it first, and so does the release. It needs the client's packages (the main install has them). What it draws, and what its page must allow: [interface.md](context/interface.md#the-same-components-in-discovery).

Despite its name, `test:storyboard` is the whole unit-test suite, and there is no `npm test`. It runs every `*.test.js`, `*.test.mjs` and `*.test.cjs` file it finds with Node's own test runner, so a new test needs no registration, and one failure does not hide the others; then the doc checker and two checks of generated files.

`test:ui` ([tools/ui-check](../tools/ui-check/check.cjs)) builds the client into a temporary folder, serves it on 127.0.0.1 with the real queue, bus and routes over a copy of the cards, and clicks and types in it with the Chrome or Edge of the machine, in a window nobody sees. It takes under four minutes. Run it after touching the student page, the booking form, the admin panel, or a window one of them opens. `--only cancel,adminBatch` runs some groups, `--shots <folder>` keeps pictures.

Two heavier checks are run by hand and need the ComfyUI install: `node server/lanes/lanes.integration.js` boots real CPU-only ComfyUIs on ports 8199 and up to test parallel lanes (run it after touching the lane manager or how ComfyUI is started), and the library test suite ([tools/test-suite](../tools/test-suite/README.md), see *Run the test suite* in the [admin guide](admin-guide.md#maintaining-the-install)) holds the GPU for hours.

Server logs appear in your terminal. ComfyUI stdout/stderr is forwarded with `[ComfyUI]` / `[ComfyUI!]` prefixes when ComfyQ launches it; if you have an external ComfyUI already running on the configured port, ComfyQ attaches to it without spawning its own.
