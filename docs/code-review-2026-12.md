# Code review, December 2026: blind reviews, area by area

**Asked by the owner, 2026-12-23:** *"from now on we need to consolidate, do blind reviews of our code base, and
then sync doc and code state."*

This file is the review's own record: the areas, the order, how each is reviewed, what was found and what was done.
It is updated as the work goes; when the round ends, its summary goes to PROJECT-HISTORY.

## How an area is reviewed

1. **A blind reviewer** (one subagent) gets the area's code, the docs that describe it, what to look for, and the
   rules (read-only; no running ComfyQ, ComfyUI or any network service; scratch files only in the session's
   scratchpad). It never gets the author's conclusions. It reports findings with a file and line, a concrete
   failure scenario, how it established each one (reproduced, traced, suspected), and what it checked and found
   sound.
2. **Each finding is checked against the code** before anything is changed. A finding that does not hold is
   recorded as such.
3. **Each fix gets a check that FAILS on the code before the fix** (run against the old files to see it), and the
   area's tests and `npm run test:storyboard` pass after it. A server change is made in a git worktree and merged
   only while nothing uses ComfyQ (nodemon restarts it).
4. **The docs that describe the area** (CLAUDE.md, README, docs/, the area's comments) are brought in step, with
   `tools/doc-check` run.
5. One commit per area, when the owner has asked for commits.

**Cost:** the MCP review (2026-12-23, 1,000 lines plus its context) used about 255k subagent tokens and 12 minutes.
An area here is 2,000 to 4,000 lines: count about 250k to 400k tokens per review, about 3.5M for the whole round,
plus the checking and fixing. Reviews run one at a time.

## The areas, in order (riskiest first)

| # | Area | Code | State |
|---|---|---|---|
| — | MCP server | `server/mcp/`, `server/federation/peers.js`, `server/queue/booking.js` | done 2026-12-23 (15 findings, fixed) |
| 1 | Job lifecycle | `server/queue/`, `server/executor/`, `server/realtime/`, `server/storage/` | done 2026-12-23 (16 findings: 13 fixed, 3 for the owner) |
| 2 | Lanes and ComfyUI processes | `server/lanes/`, `server/workers/`, `server/comfyui/` | done 2026-12-23 (16 findings: 15 fixed, 1 accepted) |
| 3 | HTTP routes, auth, uploads, media | `server/routes/`, `server/auth/`, `server/media/`, `server/index.js` | done 2026-12-24 (14 findings: 12 fixed, 1 accepted, 1 for area 11; 2 questions for the owner) |
| 4 | Destructive maintenance tools | `tools/maintenance/` (wipe, seed, prune, publish, repair) | |
| 5 | Batches and storyboards | `server/batch/`, `server/storyboard/` | |
| 6 | Calibration and the library sweep | `server/benchmark/` | |
| 7 | Workflow registry, parameters, config | `server/workflows/`, `server/config/` | |
| 8 | Updater, models, training | `server/maintenance/`, `server/models/`, `server/training/` | |
| 9 | Federation and the Discovery app | `server/federation/` (beacon, snapshot), `desktop/` | |
| 10 | Client: the booking form and its inputs | `client/src/components/` (BookingDialog, DynamicParamFields, capture/, composers), `client/src/utils/`, `context/`, `hooks/` | |
| 11 | Client: the admin panel and pages | `client/src/pages/`, `client/src/components/admin/`, the rest of `components/` | |
| 12 | Test-suite and provenance tools | `tools/test-suite/`, `tools/model-provenance/`, `tools/doc-check/`, the converters | |

## Findings

### Area 1: job lifecycle (review of 2026-12-23: about 300k tokens, 14 min; every finding checked in the code)

Tests: `server/executor/lifecycleReview.test.js` (30 checks; 23 of them fail on the code before the fixes, the 7 others are controls), in `test:storyboard`.

| # | Finding | State |
|---|---|---|
| 1 | ★ A text output holding another job's absolute path was collected as this job's file; deleting the job deleted it (reproduced). `resolveOutputPath` had no containment. | fixed: a path string counts only for a file written during the run; `resolveOutputPath` returns nothing outside its folder; all reads and deletions go through `findOutputFile` |
| 2 | A lane closed while its executor waited in `beforeRun` still submitted the job, which nobody collected (reproduced). | fixed: a stop during the wait is seen (a generation counter) |
| 3 | A prompt that left ComfyUI without a history entry (its queue cleared on its LAN page) kept the job EXECUTING for ever, the lane blocked. | fixed: after a minute, ComfyUI's `/queue` is asked; gone from it and from history = `prompt-lost` |
| 4 | Admin-password guesses over the socket: bcrypt (~40 ms) per event, unlimited: a freeze and a brute force. | fixed for the socket: a proven password remembered per connection, 5 wrong ones a minute per computer, then refused. The HTTP admin routes check bcrypt per request too: area 3 |
| 5 | Deleting a job (and *Clear history*) left its ingredients snapshot, copies of the uploads, for ever. | fixed: `removeJobArtifacts` (outputs, snapshot, chained frames). Deleting a job WHILE it runs: see the owner's answer 3 below |
| 6 | A booking's time was not validated: `"x"` was stored as text, never came due, and broke every later batch insert (reproduced). | fixed: a number, at most 24 h ahead; `latestActiveStart` ignores a non-number. That a batch waits behind later bookings is the documented design (batch-format.md) |
| 7 | "No face detected" fired on "surface not found", "Interface not found", a mesh's "0 faces", "10000 faces"; the raw error was stored nowhere. | fixed: whole words, the loose patterns on a face node only, never a mesh; `errorDetail` in the event log |
| 8 | ASAP slots ignore batch jobs running on the main lane under another workflow id: a student's job interleaves with a batch (model swaps). | owner's answer 1 below: no booking while a batch runs |
| 9 | The history-poll path: a collection error retried and swallowed for ever; an interruption reported as an error; no Sage recovery; one failed history read failed a finished job. | fixed |
| 10 | Outputs were written before the move to COMPLETED, and the ingredients persisted even when that move failed (an emergency-stopped job could gain outputs). | fixed |
| 11 | The output de-duplication was case-sensitive (two tiles for one video); its test passed for another reason; the path pass had no test. | fixed, with tests |
| 12 | The executor reacted to a calibration's events on its lane's worker (a calibration's Sage failure ran the job's Sage recovery). | fixed: events for another run are ignored |
| 13 | `requeue` had no state guard: a cancel racing a Sage recovery was undone. | fixed: only from the states the caller allows, in the same UPDATE |
| 14 | Deleting an extra lane's temp output looked in the install's temp. | fixed (`findOutputFile`) |
| 15 | The preview route's comment said the executor holds its queue during a preview; it does not. | fixed (the comment) |
| 16 | Drift: CLAUDE.md's "unscoped calls"; no student text for `dependency-failed`, `interrupted`, `prompt-lost`, `execution_error`; `cancelJob` said true when nothing stopped; the examples list dropped the NEWEST past 400; the ingredients comment; the chained-frame prefix is 8 hex characters (nearly unique). A submission to ComfyUI still on its way when ComfyQ dies leaves a prompt with no recorded id, which the next boot cannot cancel (rare). | fixed, except the prefix (kept: a collision needs two jobs sharing 8 hex characters) and the restart window (rare, noted) |
| — | **Observation for the owner:** every job of every student goes to every socket and to `/jobs` (prompts, settings, upload names, raw errors), and any upload can be fetched by name (`/input-media`, the ingredients zip): a student's portrait is downloadable by any other student. | owner's answer 2 below: by design |

### The owner's answers (2026-12-23)

1. **"When a batch runs, the machine should not be visible on Discovery and no job can be sent from students."** Done the same day:
   while a batch has work to do (`queue.hasOpenBatch()`), `bookJob` refuses every booking (student page, MCP) with one sentence
   (`BATCH_MESSAGE`, [booking.js](../server/queue/booking.js)). The student page gets it as `bookings_closed`, shows it in a banner and
   greys out *Schedule a job*. The beacon and `/federation/self` say `batchRunning: true`. Discovery hides such a machine and counts it
   in its subtitle ("1 hidden while running a batch", from Discovery 2.1.2). The MCP machine list gives it no card and the status
   "running a batch". An MCP call names the batch before anything about the card.
2. **"It is by design, a teacher feature: a teacher can see everything."** Every job reaches every page, and any upload can be
   fetched by name. Kept as it is; written in CLAUDE.md.
3. **"We can wait, but it would be better if we could just cut the job."** Done: deleting a running job (the student page's
   Delete, removing a batch) cuts it with `JobExecutor.cutJob`. The job's prompt is interrupted, then ComfyQ waits until ComfyUI has
   let go of it (at most 30 s). The files that prompt wrote go with the job; only files written since the job started are taken.
   An interrupt lands between steps, so a node in progress (a decode, an encode) finishes first and may still save a file. That
   is why the delete waits.

Tests: `server/queue/batchAloneAndCut.test.js` (18 checks; 14 fail on the code before, the 4 others are controls). **Live on
this machine:**

- A two-row table (*Make music or sound effects · Stable Audio 3 Medium*, then *Film a multi-shot scene from text · LTX 2.5*). While it ran: the beacon said `batchRunning: true` at once, a
  connected page received the banner text, and a booking from the page was refused with it.
- The MCP list gave this machine no card. The first MCP booking was told "Still missing: …", which is now fixed: the batch is
  named first.
- Removing the batch 35 s into the clip's render answered in 0.7 s. ComfyUI's queue was empty, nothing was left in the batch's
  output folder, and bookings reopened.

### Area 2: lanes and ComfyUI processes (review of 2026-12-23: about 334k tokens, 15 min; every finding checked in the code)

Tests: `server/lanes/lanesReview.test.js`, 30 checks, all in `test:storyboard`. 28 of them fail on the code before the fixes. One
is a control. The PowerShell read-back cannot run on the old code (its quoting function did not exist). The test uses fake
workers and no socket. `laneManager.test.js` now writes empty model files and reports their sizes: it allocated 60 GB of the
system drive per run. Five crashed runs filled C: on 2026-12-23; that day's four were removed.

| # | Finding | State |
|---|---|---|
| 1 | ★ Opening, closing, switching and the boot restore were not serialised. A restore and an admin's click opened one workflow twice: two executors, and one never stopped. Two quick opens both took the install's ComfyUI. Two *Activate & serve* closed an unrelated lane. *Stop serving* during a restore left lanes running into admin mode. A batch could start beside a lane still being restored (reproduced). | fixed: `LaneManager._serial` around every lane change. A second switch during a switch is refused (409). *Stop serving* cancels the restore. No extra lane opens beside an open batch, the restore included |
| 2 | A ComfyUI with no PID (hand-started, or #3) that died was never noticed. Every waiting job failed in turn with "connect ECONNREFUSED", and a running one stayed "executing" for ever. A hung ComfyUI with a PID failed one waiting job every 30 s (reproduced). | fixed: a submit with no answer puts the job back and the worker turns "down" until ComfyUI answers. A ComfyUI with no PID silent for 20 s counts as exited. A running job whose ComfyUI is silent for 10 min fails (`comfyui-unreachable`) |
| 3 | A lane ComfyUI adopted by its user directory had no PID: closing the lane stopped nothing and the VRAM stayed taken (reproduced). | fixed: it takes the PID on its port (`ComfyProcess.claim`), recorded and watched |
| 4 | `ComfyProcess.stop()` forgot a process that did not die. Its record was deleted while it held the port and the VRAM (reproduced). | fixed: it keeps the PID, record and watch, and throws "could not stop" |
| 5 | Closing a lane left a calibration running on its ComfyUI. With nobody listening, every calibration was refused for up to 2 h. | fixed: `_close` cancels any run still on the worker |
| 6 | An open gave up after about 6.3 min (three 2-minute waits), before the 10-minute boot patience. A fresh drive's slow first boot sent the machine to admin mode while its ComfyUI was still booting. | fixed: `bootWaitMs`, the rest of the boot patience for a ComfyUI ComfyQ started |
| 7 | A ComfyUI from another install started from its stock `.bat` reports a relative `ComfyUI\main.py`, so it was served as this install's. Uploads went to one install, results to the other (reproduced). | fixed: its own `custom_nodes` folder (`/internal/folder_paths`) names the install |
| 8 | A lane close during the restore cancelled the waiting jobs of the lanes not yet restored. | fixed: they count as served until the restore ends |
| 9 | The node-schema cache outlived ComfyUI restarts. After a pack update and a restart, a job was still refused for 10 min. | fixed: cleared at every start |
| 10 | A lane forced open with an unknown size counted as 0 GB. Admission used the static estimate when no calibration had measured the card, against CLAUDE.md. | fixed: admission on measured peaks only. A lane of unknown size makes the next `fit()` answer `lane-size-unknown`. All 112 cards are measured today, so nothing changes for them |
| 11 | PowerShell closes a single-quoted string on `‘’‚‛` too. A path such as "Atelier’s" broke the launch, and an admin setting could run as code (reproduced). | fixed: `quotePs` doubles them; a PowerShell read-back in the test |
| 12 | A student's Cancel could be recorded as a failure: ComfyUI's "interrupted" message can arrive before the `/interrupt` reply. | fixed: a marker set before the calls |
| 13 | A respawn inside its launch when its lane closed brought a ComfyUI up for nothing, and its websocket reconnected for ever. | fixed: `start()` stops it and throws when the lane closed meanwhile |
| 14 | The guide and text previews ignored a batch on the main lane, which may be set up for another card between two batch jobs. | fixed: refused during a batch (as bookings are). The previews still skip `fillOptionalImages` and `validateSelects`: latent, since no current preview card needs them. Noted, not changed |
| 15 | An adopted ComfyUI's record held no VRAM reserve, so the calibrator assumed 1.5 GB whatever it ran with. | fixed: the record carries the reserve |
| 16 | A PID reused by Windows within the 2 s exit check, then stopped, would kill an unrelated process tree. | accepted: it needs a ComfyUI death, a PID reuse within 2 s and a stop before the next check |
| — | Nit: the opener's log says version 7, its file is version 10. | left (log text only) |

**Live on this machine:**
- Two *Activate & serve* sent at once: the second was refused with "A switch is already under way".
- Two "serve alongside" for *Repaint a marked area from words · Flux2 Klein 9B* gave one lane and one ComfyUI on 8189.
- A ComfyQ restart took back both ComfyUIs, the extra one by the same PID.
- Closing the extra lane stopped its ComfyUI and removed its record.
- The machine is back on its main card.

### Area 3: HTTP routes, auth, uploads, media (review of 2026-12-24: about 281k tokens, 13 min; every finding checked in the code)

Tests: `server/routes/httpReview.test.js`, 52 checks, in `test:storyboard`. 26 of them fail on the code before the fixes. The
others are controls, or checks of a module that did not exist then. `mediaStore.test.js` now feeds names the way Express hands
them over (already decoded), and gains the `%` name and the HTML policy. A bcrypt stand-in keeps the test instant.

| # | Finding | State |
|---|---|---|
| 1 | ★ The server answered every origin (`cors()`, socket.io `origin: '*'`). Any web page a teacher or a student opened on the LAN could drive a machine with no admin password: clone a node pack into `custom_nodes`, restart ComfyUI (which imports the pack: code execution), clear the history, book or cancel over the socket. | fixed: no `cors()`; `sameOriginGuard` refuses a POST, PUT, PATCH or DELETE whose Origin is another address, and the socket refuses such a handshake (`auth/sameOrigin.js`). Behind Vite, the browser's address is X-Forwarded-Host, trusted from loopback only. Vite sends no X-Forwarded-Host on a websocket upgrade, so a handshake that comes that way passes when its Origin names this machine. **For the owner:** DNS rebinding (a site whose name resolves to the machine) is not covered; it would need a list of the machine's names checked in Host |
| 2 | An uploaded `.html` (or `.svg`) opened from its `/input-media` link ran its script on ComfyQ's origin. It could read the access token, act as the victim over the socket, or draw a fake admin login. The same was true of `/images` for an HTML file in ComfyUI's output, which ComfyUI's own `/upload/image?type=output` accepts. | fixed: `safeFileHeaders` (mediaStore): every file `nosniff`, SVG with its no-script CSP, HTML and XML `sandbox`ed; in `/input-media`, an upload of an unknown kind is sent as a download |
| 3 | The mask PNG decoder inflated without a bound (reproduced: a 65 KB file → 64 MB, 335 ms of event loop per request, ~1000×). A student could freeze the server with `?part=mask`. | fixed: at most 4096 px a side, and inflating stops at the size the header announces |
| 4 | The HTTP password checks had no limit, and each bcrypt compare blocked the event loop for about 40 ms: `adminGate`, the admin fallback of `accessGate`, `/access/login`, `/admin/verify-password`, `PUT /admin/admin-password`. That allowed a freeze and a brute force; `{"password":5}` gave a 500 with a stack. | fixed: `checkPassword` in authGate. 10 wrong passwords a minute from one computer, then a minute of 429. A password proven right is remembered as `sha256(hash\0password)`. No password, or one that is not text, is a plain 401 and is not counted. 10, not 5, because the panel's chip re-checks each time the typing pauses |
| 5 | The 2048×2048 upload cap went by extension. A 6000×4000 photo named `.jfif`, `.tif`, with no extension or a trailing space reached ComfyUI, whose LoadImage reads by content (reproduced). An animated GIF, APNG or WebP passed on one frame's size, and LoadImage stacks every frame. | fixed: a picture is told by its first bytes as well; an animation whose frames together outweigh one 2048×2048 picture is refused with a message |
| 6 | multer limited only the file size: text fields were unlimited in number and size, all kept in memory. Session uploads are never swept (by design) and there is no disk quota. | fixed: one file, 20 fields of at most 64 KB, 25 parts. **For the owner:** a quota or a free-space check for `comfyq_session__` uploads |
| 7 | mediaStore decoded the file name a second time: `100%_done.png` gave a 500, `a%41b.png` served `aAb.png` (reproduced). Its test fed encoded names, so it tested the wrong layer. | fixed, and the test feeds what Express hands over |
| 8 | Express's own error handler sent `err.stack`, with the machine's paths, for a malformed JSON body, a bad URL encoding or a throw: NODE_ENV is set nowhere. | fixed: `finalErrorHandler` (JSON, the message for a 4xx only, the stack in the log), last in both modes |
| 9 | The per-route JSON limits (1 MB preview, 2 MB training, 4 MB storyboard, 5 MB meta) do nothing: the app-wide 20 MB parser runs first (reproduced). | accepted: the 20 MB limit is what applies, and lowering it globally risks the routes that need it. Low (a 20 MB parse) |
| 10 | `PUT /admin/workflows/:id/meta` did not check its id; Express decodes `%2F` inside a parameter, so `..%2Fx` wrote `x.meta.json` outside the library (admin password needed). | fixed: the same id check as the delete route |
| 11 | Two routers had no catch for an async throw: `/storyboard` (`ctx()` outside the `try`) and `/preview` (`try/finally`). Node 26 exits on an unhandled rejection. | fixed: `guardRouter` (one guard for admin, storyboard and preview, `routes/guardAsync.js`) |
| 12 | `POST /admin/restart-server` restarted during a library sweep, which killed it and lost its report. | fixed: refused while a sweep runs, like the other restarts |
| 13 | Heavy synchronous GETs need no password: `/admin/models/usage?fresh=1`, the sweep's `report.txt`, `/workflows/refresh`. Any LAN client could stall a rig. | for area 11: the admin panel calls the three without its password (*Model prune*, *Library sweep*, the meta editor), so a gate needs the client to send it. A server-side throttle would let a rescan right after a deletion read a stale cache, which a prune must not |
| 14 | Drift. (a) On a machine with an access password and no admin password, any `X-Admin-Password` passes the access gate: everyone is admin, so the open admin routes could lift the access password anyway. README called the access password standalone. (b) CLAUDE.md's 2048 cap held for six extensions only (#5). (c) The SVG policy existed in mediaStore only (#2). (d) The `verify-password` comment said there was no rate-limit risk. (e) `/images` and `/input-media` take the ComfyUI paths at boot, unlike the calibrator. | (a)–(d) fixed in the docs and comments. (e) noted: a path saved under Manage ComfyUI reaches them at the next ComfyQ start |

**Live on this machine (2026-12-24, after the copy into the checkout):**
- A cross-site POST got 403, both straight to :3000 and through Vite on :5173. The page's own origin (localhost and the LAN address) and a request with no Origin passed.
- The socket, through Vite: the page's handshakes connected over polling and websocket-only. The three cross-site handshakes were refused (through Vite, straight to :3000, websocket-only).
- The student page in headless Chrome: it loaded, its socket polled (200) and upgraded (101), with no console errors.
- A malformed JSON body: a 400 with the parser's message, no stack. `/images/%25zz.png`: 404, no longer a 500.
- Admin mode has no socket server, so the socket checks ran after the machine served its card again.

Carried from area 2 and not in this area's code: the adopt event's reason "ComfyQ restarted; …" is also written for a live switch (text only); the opener's log version.

## Progress

- 2026-12-23: plan (this file).
- 2026-12-24: area 3 (HTTP routes, auth, uploads, media) reviewed, checked, fixed, tested and live-checked; CLAUDE.md and README in step. Built in a worktree during the nightly regression, copied in once the GPU work was done.
- 2026-12-23: area 2 (lanes and ComfyUI processes) reviewed, checked, fixed, tested and live-checked; CLAUDE.md in step.
- 2026-12-23: the owner's three answers (above): two built, tested, live-checked; committed. Discovery 2.1.2 (hiding) released the same day at the owner's yes.
- 2026-12-23: area 1 (job lifecycle) reviewed, checked, fixed and tested; CLAUDE.md in step. Applied to the live checkout while idle (ComfyQ restarted and served its lane again). Two worktree-only false alarms of the doc checker fixed on the way (the runtime `server/data` folder, scripts inside `node_modules`).
