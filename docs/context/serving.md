# How the machine runs

Read before touching `server/lanes/`, `server/workers/`, `server/auth/`, `server/batch/`, `server/storyboard/`, `server/federation/`, or anything that starts, stops or restarts ComfyUI. How a job goes through it: [jobs.md](jobs.md). A drawing of the parts: [development.md](../development.md#architecture-one-line-tour).

## Modes and serving

- **Two modes.** Admin mode schedules nothing; student mode serves. `server/data/.serving` makes a restarted machine resume serving; *Reset to admin* and the emergency stop clear it. Serving opens the student page in its own tab (named `comfyq-student`, reused) and leaves the admin tab on the panel. Starred cards: `config.workflows.favorites`, per machine. An idle student tab stops itself only when an admin turns that on (`server.park_idle_tabs`).
- **Plain HTTP, decided.** Vite serves the page on :5173 and proxies the backend. Do not bring back `@vitejs/plugin-basic-ssl` or `https: true` in [vite.config.js](../../client/vite.config.js): a self-signed certificate cannot be trusted across students' own Safari, Chrome and phones, and Safari refuses the websocket and the downloads even after a click-through. What that costs the pages: [interface.md](interface.md#no-secure-context).
- **ComfyUI's port stays open on the network**, decided by the owner.

## ComfyUI outlives ComfyQ, on purpose

- [comfyLauncher.js](../../server/workers/comfyLauncher.js) starts it through PowerShell `Start-Process` with its output in `.comfyq-lanes/logs/`, records port → PID, user folder and flags in `.comfyq-lanes/processes.json`, and [ComfyProcess](../../server/workers/comfyProcess.js) adopts it at the next start. It survives Ctrl+C: stop it from the admin panel. Why it must be so: [lessons.md](lessons.md#processes-and-windows).
- Five unexpected exits in 15 minutes pause respawning for 10. A start waits for the rest of a 10-minute boot patience for a ComfyUI ComfyQ started (`bootWaitMs`). A stop that leaves the process alive keeps its PID and record, and says so. A lane's ComfyUI recognised only by its user folder takes the PID on its port (`ComfyProcess.claim`), so closing the lane stops it.
- **A reused ComfyUI is checked against today's settings.** [launchSettings.js](../../server/workers/launchSettings.js) compares its command line with what the lane would start. A flag that would break output relaunches it whoever started it; any other difference relaunches only a ComfyUI ComfyQ started; no difference, no restart.
- **Speed-ups some models cannot take.** `use_sage_attention` and `fp16_accumulation` can make a model save black pictures without any error. A card lists them in `requirements.disabledPerfFlags`, and [perfFlags.js](../../server/workers/perfFlags.js) masks them for the ComfyUI that serves or calibrates it. A black output: toggle one flag at a time before blaming the graph.
- **`--reserve-vram 1.5` on every ComfyUI ComfyQ starts** (`comfy_ui.reserve_vram`, `reserve_vram_gb`), compared at reuse like the flags. Only the gauge uses a larger one, on a card of more than 32 GB ([cards.md](cards.md#calibration)); serving puts the setting back. The 5090 also drives the screens, and its driver has stopped answering under full load.
- **Another install on the port** is refused and left running. It is told by its absolute `main.py`, or by its own `custom_nodes` folder when started from a stock `.bat` with a relative one; the reason shows at the top of the admin panel (`server/data/.serve-error`). The port is a startup option, locked while serving.

## Lanes

A lane is one workflow, its own ComfyUI and its own executor ([laneManager.js](../../server/lanes/laneManager.js)). "Base" is where it runs (the install's ComfyUI); "main" is `activeWorkflowId`. They are different properties of a lane.

- **Light cards share one ComfyUI** (owner, 31 Dec: *"tick the ones we want and serve the ticked one with a single button"*). Every card of the category `motion-graphics` joins the ComfyUI of the first one served, unless its meta masks a performance flag (`sharesComfyUI`): one port, one executor, one job at a time, and they count once in the graphics memory, as the largest of them. Such a lane has a `host`; `queueOf(id)` gives the cards that wait for each other, and the slots, the waiting times and the student page go by it. Closing one card leaves the ComfyUI to the others. `POST /admin/activate-workflow` takes the other ticked cards as `also`, and refuses one that cannot share. [sharedLane.test.js](../../server/lanes/sharedLane.test.js) runs them on the real queue and executor.
- Any lane can close while others serve. *Activate & serve* while serving is a live switch on the warm ComfyUI. Closing a lane stops its running job and cancels the jobs waiting for that workflow, with a reason the student sees (never a batch's job); so does a boot that cannot restore a lane. It also stops a calibration running on its ComfyUI.
- During a live switch bookings are refused, and a switch that would not fit beside the extra lanes is refused before anything closes.
- **What fits is decided on the measured VRAM peak alone** (`measuredVram`, the highest of all the graphics cards' figures), never the static estimate, which is wrong by more than the slack on a 32 GB card. A card never calibrated, or beside a lane of unmeasured size, is refused unless forced (`force: true` on `POST /admin/lanes`; the page has no button for it). A light card that joins an open ComfyUI is let in unmeasured, and counts as no larger than the ones it joins. The first lane is always allowed. How the peak is measured: [cards.md](cards.md#calibration).
- Opening, closing, switching and the boot restore run one at a time (`LaneManager._serial`; a second *Activate & serve* during a switch is refused). A close during the restore counts the lanes still to restore as served, and *Stop serving* cancels the restore.
- `server/lanes/lanes.integration.js` tests this on real ComfyUIs and is run by hand.

## When something stops

- **ComfyQ restarts during a job:** the job fails with `server-restart` and its prompt is cancelled in ComfyUI, on every lane, by id. A batch's job goes back in the queue instead, once. A finished result is not collected.
- **ComfyUI no longer has the prompt** (its queue was cleared from its own page): the job fails with `prompt-lost` after a minute.
- **ComfyUI stops answering:** a submit with no answer puts its job back and the worker turns "down" until ComfyUI answers. A ComfyUI with no PID, silent for 20 s, counts as exited: its job fails and the lane brings one back. A running job whose ComfyUI is silent for 10 minutes fails with `comfyui-unreachable`.
- **One thing at a time has the card.** Sweep, gauge, training, update, repair script, pack install and serving each ask [busy.js](../../server/maintenance/busy.js) before they start; a suite run from a terminal is seen through `server/data/.sweep-running`. A new long task that uses the card or writes into the install gets its line in `CHECKS` there. The emergency stop never asks.

## Batches and storyboards

- **A batch runs alone** (owner, 2026-12-23). While one has work to do (`queue.hasOpenBatch()`), `bookJob` refuses every booking, the student page shows `bookings_closed`, and the beacon says `batchRunning`, so Discovery and the MCP machine list hide the machine. It starts behind every booking already made (the preview warns past 15 minutes), then runs back to back: `findReady` does not hold a batch's job to its estimated time. A retry goes behind the bookings made since.
- **A batch does not use lanes.** The main lane alone takes its jobs, whatever workflow each names, one at a time and in order, because later jobs use what earlier ones made. Between workflows it unloads the models and sets the flags the next one can run with (`LaneManager._prepareRun`). A batch is refused beside extra lanes, and an extra lane beside an unfinished batch; light cards on the batch's own ComfyUI are no second one, so they may stand beside it, and join it (after a restart too). While others stand there, the main card cannot be switched to one of another ComfyUI: two batch jobs would run at once.
- **The order** is the one with the fewest model loads and restarts its inputs allow ([runOrder.js](../../server/batch/runOrder.js)), unless the admin keeps the table's. A test suite keeps its own.
- The table: [batch-format.md](../batch-format.md); the plan and what is left of it: [batch-feature-plan.md](../batch-feature-plan.md). One small batch has run on a real graphics card (2026-12-30: two pictures, two edits of the first); a failed job, a retry and a ComfyUI restarted between two workflows have only run on stand-ins. The skill that writes tables, [batch-skill/](../../batch-skill/README.md), has a card list made by `batch-skill/tools/cards.cjs`: `test:storyboard` fails when it is out of date.
- **Storyboards are experimental**, to be reworked as batches with dependencies: a markdown document becomes a batch ([storyboard-format.md](../storyboard-format.md), [server/storyboard/](../../server/storyboard/)).

## Passwords

- The **admin password** gates every `/admin` route that changes something, and fails open when unset. The **access password** reserves a machine (the socket handshake, `/jobs`, uploads) and means something only beside an admin password: with none, everyone is admin. Neither covers ComfyUI's own port.
- Every HTTP password check goes through `checkPassword` ([authGate.js](../../server/auth/authGate.js)): ten wrong ones a minute from one computer, then a minute refused.
- A request that changes something from another site's page is refused, and so is a socket handshake ([sameOrigin.js](../../server/auth/sameOrigin.js); there is no `cors()`). DNS rebinding is not covered.
- A node pack's pip is refused while the machine serves (`NodePackInstaller`, `mode`); a clone is allowed, since nothing loads it before a restart.

## What the network sees

- **The beacon** is a UDP multicast status message sent with Node's own `dgram`, on by default and gated by `config.federation.enabled` (off: no beacon, and `GET /federation/self` answers 404, at once). Both come from one `buildSnapshot()` in [server/federation/](../../server/federation/). For users and for cutting a release: [discovery.md](../discovery.md).
- ★ **What a beacon says is data from any device on the network.** Discovery reads it through `cleanSnap()` and links only to the address it was heard from. A new field is added there too. A card's copy button gives the student link of its lane (`/user?workflow=<id>`), never the admin panel.
- `config.instance` and `config.federation` are optional with defaults, so an existing `config.json` stays valid. State that should be readable across machines goes through `buildSnapshot()` or a `/federation/*` route. mDNS, a cluster secret and admin actions across machines are not built, and wait for the owner.
- **The MCP server** ([mcp.md](../mcp.md), [server/mcp/](../../server/mcp/)): every machine answers `POST /mcp` with six `comfyq_` tools, for every ComfyQ machine it reaches (those it hears, and `config.federation.peers` for another subnet: [peers.js](../../server/federation/peers.js)), and forwards a call for another machine once. A call waits at most 55 s, because clients give up after 60.
  - A machine id is not a secret: a checked machine never moves to an address that claims its id while it is still heard.
  - LlmOnLan replaces four phrases of the server's words by exact match ([mcp.md](../mcp.md) → *Who depends on these words*): reword them only together.
