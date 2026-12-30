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
| — | MCP server | `server/mcp/`, `server/federation/peers.js`, `server/queue/booking.js` | done 2026-12-23 (15 findings, fixed), and again 2026-12-30 (14, fixed) |
| 1 | Job lifecycle | `server/queue/`, `server/executor/`, `server/realtime/`, `server/storage/` | done 2026-12-23 (16 findings: 13 fixed, 3 for the owner) |
| 2 | Lanes and ComfyUI processes | `server/lanes/`, `server/workers/`, `server/comfyui/` | done 2026-12-23 (16 findings: 15 fixed, 1 accepted) |
| 3 | HTTP routes, auth, uploads, media | `server/routes/`, `server/auth/`, `server/media/`, `server/index.js` | done 2026-12-24 (14 findings: 13 fixed, the last on 2026-12-30, 1 accepted; 2 questions for the owner) |
| 4 | Destructive maintenance tools | `tools/maintenance/` (wipe, seed, prune, publish, repair) | 4a, the tools that delete, move or publish, and the updater: done 2026-12-30 (12 findings and 9 small ones). 4b, the repair and audit scripts: done 2026-12-30 (18 findings, all fixed) |
| 5 | Batches and storyboards | `server/batch/`, `server/storyboard/` | done 2026-12-30 (18 findings: 17 fixed, 1 in part) |
| 6 | Calibration, the library sweep and the test suite | `server/benchmark/`, `tools/test-suite/` | done 2026-12-30 (11 findings, all fixed; one after the owner's answer) |
| 7 | Workflow registry, parameters, config | `server/workflows/`, `server/config/`, the texts of the 115 cards | done 2026-12-30 (10 findings, all fixed; twenty cards corrected) |
| 8 | Updater, models, training | `server/maintenance/`, `server/models/`, `server/training/` | done 2026-12-30 (17 findings, all fixed; 1 question, answered) |
| 9 | Federation and the Discovery app | `server/federation/` (beacon, snapshot), `desktop/` | done 2026-12-30 (25 findings: 24 fixed, 2 of them after the owner's answer, 1 in the guide) |
| 10 | Client: the booking form and its inputs | `client/src/components/` (BookingDialog, DynamicParamFields, capture/, composers), `client/src/utils/`, `context/`, `hooks/` | done 2026-12-30 (21 findings, all fixed) |
| 11 | Client: the admin panel and pages | `client/src/pages/`, `client/src/components/admin/`, the rest of `components/` | done 2026-12-30 (17 findings, all fixed) |
| 12 | Provenance tools and converters | `tools/model-provenance/`, `tools/card-links/`, `tools/doc-check/`, `tools/deps-check.cjs`, the converters, `batch-skill/` | done 2026-12-30 (17 findings, all fixed) |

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
| 13 | Heavy synchronous GETs need no password: `/admin/models/usage?fresh=1`, the sweep's `report.txt`, `/workflows/refresh`. Any LAN client could stall a rig. | fixed 2026-12-30: the first two take the admin password, and the panel sends it (*Save the report* is a download through the page now, not a plain link). `/workflows/refresh` is gone: each save already rereads the library, and nothing else called it |
| 14 | Drift. (a) On a machine with an access password and no admin password, any `X-Admin-Password` passes the access gate: everyone is admin, so the open admin routes could lift the access password anyway. README called the access password standalone. (b) CLAUDE.md's 2048 cap held for six extensions only (#5). (c) The SVG policy existed in mediaStore only (#2). (d) The `verify-password` comment said there was no rate-limit risk. (e) `/images` and `/input-media` take the ComfyUI paths at boot, unlike the calibrator. | (a)–(d) fixed in the docs and comments. (e) noted: a path saved under Manage ComfyUI reaches them at the next ComfyQ start |

**Live on this machine (2026-12-24, after the copy into the checkout):**
- A cross-site POST got 403, both straight to :3000 and through Vite on :5173. The page's own origin (localhost and the LAN address) and a request with no Origin passed.
- The socket, through Vite: the page's handshakes connected over polling and websocket-only. The three cross-site handshakes were refused (through Vite, straight to :3000, websocket-only).
- The student page in headless Chrome: it loaded, its socket polled (200) and upgraded (101), with no console errors.
- A malformed JSON body: a 400 with the parser's message, no stack. `/images/%25zz.png`: 404, no longer a 500.
- Admin mode has no socket server, so the socket checks ran after the machine served its card again.

Carried from area 2 and not in this area's code: the adopt event's reason "ComfyQ restarted; …" is also written for a live switch (text only); the opener's log version.

## The MCP server again (2026-12-30): fourteen findings, all reproduced or read in the code

One blind reviewer (read-only, 12 min), on `server/mcp/`, `server/federation/peers.js`, `server/queue/booking.js` and [mcp.md](mcp.md), as they stood after the first review. Every finding held. Each fix has a check in `mcp.test.js`, `peers.test.js`, `emptyText.test.js` or `failureText.test.js`; run on the code before the fix, 35 of the new checks fail.

| # | Finding | State |
|---|---|---|
| 1 | A card's text fields that open on a sample were filled in without a word: the chat's words were dropped on the two cut-out cards (they cut out "person" and "human"), and songs were sung with the sample's lyrics. **The student page had the same fault:** an emptied text was read as "not given" by the worker, so "leave empty for an instrumental" sang the sample, and a batch table's `empty` did nothing for a text. | fixed: the words go into a card's only text field; the guide asks for the others; a booking names what was left at its sample; `""` is empty, in the chat, the form and a batch |
| 2 | A forwarded booking whose answer was lost for another reason than a timeout (connection cut, answer unreadable) said nothing about the job that may exist. | fixed: the forwarding machine chooses the job's id and names it, so that `comfyq_job` can tell |
| 3 | A job on another machine could not be followed or cancelled while that machine ran a batch or was being set up. | fixed: only a new booking is refused |
| 4 | A machine with two network cards, or added by its host name, was put in conflict with itself, and no call went to it. | fixed: its checked status lists its own addresses |
| 5 | One failed check (a machine busy loading a model) took it off the list, and freed its address for a device claiming its id. | fixed: three in a row; the address stays pinned while it is heard |
| 6 | A remark was added after the JSON, which made the answer unreadable for a program. | fixed: the field `note` |
| 7 | The model was told that pictures show in the chat. In Open WebUI they show only inside the folded tool call. | fixed: `next` asks for the link as a Markdown image |
| 8 | A result too large for the next card was refused with "resize it and send it again", which nobody can do. | fixed (the words) |
| 9 | Each refused booking that used an earlier result left a copy of it in `input/`. | fixed: copied last, removed if the booking fails |
| 10 | A setting written beside the prompt was dropped without a word. | fixed: refused, saying where it goes |
| 11 | Small ones a model trips on: a choice written as the guide writes it, "music" for sound, a clock time for the start, a bare code as the reason of a failure. | fixed |
| 12 | A machine being set up answered "No job" for a job it keeps. | fixed |
| 13 | A mask without transparency was booked, and repainted nothing. | fixed: refused |
| 14 | The list of machines: an address taken off `federation.peers` stayed 10 minutes, one that stopped was named twice, switching federation needed a restart, an answer was measured once it was all in memory. | fixed |

The documents did not say what LlmOnLan does with this server (it calls it from its own app, books as "LlmOnLan" and replaces four of its phrases by exact match): now in [mcp.md](mcp.md), and a check holds the phrases. **Not checked live:** a forwarded booking between two real machines, and the emptied text in ComfyUI itself.

## ComfyQ Discovery (2026-12-30): twenty-five findings, all checked in the code

One blind reviewer (read-only, 18 min, 268k tokens) on `desktop/`, the beacon, the release script and workflow, and
[discovery.md](discovery.md). All held. The checks are in `desktop/discovery.test.js` and
`server/federation/federation.test.js`: 30 of them fail on the code of the day before. Then the real app was run, old and
new, on Electron 42.5 and 45.7, against made-up machines on this computer's own loopback address. The app's fixes reach
people with the next Discovery release.

| # | Finding | State |
|---|---|---|
| 1 | ★ Any device on the network could decide where a card's link goes: a status with the port `5173@evil.example` sent the click, and the copied student link, to another site. One that copied a machine's id and address replaced its card. | fixed: `cleanSnap()` reads a status into a fixed shape; the link goes to the address it was heard from; two addresses are one machine only if each lists the other; at most 256 cards |
| 2 | A tab was granted whatever its page asked for (seen in the real app: microphone, place, notifications), could start other programs by their links, and followed a link to any site. | fixed: full screen and clipboard only; another site opens in the browser |
| 3 | With *Network presence* off, a machine still answered the search and was listed. | fixed: 404 |
| 4 | The Search range could not be typed: each update put the old number back. *Apply* during a search did nothing for a minute; a wrong base was saved; without a network the default made addresses of five numbers. | fixed |
| 5 | Clicks were lost: a machine heard by announcement and by search rebuilt all cards every few seconds. | fixed: not a change any more, and no rebuild while the button is held |
| 6 | The first address of a machine could be WSL's or Hyper-V's: a dead link on its card. The same list made the addresses printed at the start and those of ComfyUI's page. | fixed: one list, network cards first |
| 7 | One empty entry in a machine's lists stopped the whole page (seen in the real app). | fixed: cleaned, and each card is drawn on its own |
| 8 | A tab whose page did not come stayed empty for ever; clicking the card again did nothing. | fixed |
| 9 | Electron 42 gets no more security fixes since 2026-10-20. | fixed the same day, on the owner's answer: Electron 45.8.2, which needs macOS 13 instead of 12. ★ Since Electron 44 `clipboard.writeText` answers later: the copy button said "copied" whatever became of it, so it now waits |
| 10 | An unreadable settings file was replaced by an empty one (Notepad's invisible mark was enough); two copies of the app overwrote each other's. | fixed: kept as `.bak`, written beside then moved, one copy at a time |
| 11 | *Add a machine* took anything: a pasted page address never answered, and a machine added by its name was never "responding". | fixed: read as meant, or refused with words |
| 12 | `release.mjs` reported success when GitHub took the tag or the branch only (reproduced). | fixed: checks before the bump, pushes both or neither |
| 13 | A release was public from its first file: if one system failed, its users got "Update check failed" until the next release. | fixed in `release.yml`: a draft, published when every file is there. **Not run**: it runs at the next release. Its check was run on the files of v2.1.2 |
| 14 | Two cloned machines sharing a virtual address were folded into one card. | fixed with 1 |
| 15–17 | A machine that changed address was marked as two; with every machine in a batch the page said none was found; a silent machine was called ready. | fixed |
| 18 | After a change of Wi-Fi or a sleep, no announcement was heard until the app restarted. | fixed; the change of network itself was not tried on a laptop |
| 19 | A removed machine kept its card for 10 minutes. | fixed |
| 20–21 | An answer sent one letter at a time never ended, and the search with it; an accent cut between two packets was damaged. | fixed |
| 22 | *Restart to update* was only in ⚙ Settings, and a failed download read as a failed check. | fixed: a button at the top |
| 23 | On some Linux systems the app needs `--no-sandbox`. | in the guide |
| 24 | electron-builder 25 has a known flaw, fixed in 26.15. | fixed with 9: electron-builder 26.18.1, electron-updater 6.8.12 |
| 25 | On a machine with a password, the padlock of the last line filled the width of the card. Found while taking the guide's picture, not by the reading. | fixed |

The guide said the opposite of the app in twelve places (the copied link is the student's, not the admin panel's; what
each state means; which computer needs which port; what macOS 15 asks). Corrected with the code.

## The tools that delete, move or publish (2026-12-30): twelve findings and nine small ones, all checked in the code

One blind reviewer (read-only, 12 min, 243k tokens) on the clone wipe, the example seeder, the two report rescuers, the
prune script, the updater and the script runner, and their guides. None of the three clone scripts had a test of its main
part. They have now: `testMachine.cjs` invents a machine in a temporary folder, and the tests run copies of the scripts on
it. On the code of the day before, 16 of the 28 checks of the wipe fail, and 7 of the seeder's, before it stops.

★ Finding 1 was not a scenario: on this very drive (made as `J:`, now `E:`) the published report named 121 files, 0 of
them at the recorded path and 121 of them in the output folder. The wipe of the clone checklist would have deleted the
whole showcase, after printing "121 output files to keep".

| # | Finding | State |
|---|---|---|
| 1 | ★ The reports keep absolute paths, and nothing repointed them after a change of drive letter. The wipe then deleted the showcase; no example could be seeded; a part of the suite run alone lost every input it takes from an earlier row; the sweep card's file links opened nothing. | fixed once, where the report is read (`benchmark/reportPaths.js`); the wipe keeps by the name relative to the output folder, and refuses when a named file is not there |
| 2 | ★ *Activate & serve*, *Reset to admin* and a batch could restart ComfyQ in the middle of a ComfyUI update, a repair or a node pack install, and a class was then served on what was left. Nothing told of it afterwards. An update could also start during a suite, and a repair while students were served. | fixed: one list of what is running (`maintenance/busy.js`) asked by every route that restarts and by every service that starts; a note on disk while an update runs, shown at the next start |
| 3 | The wipe's "other drive" guard looked at the install, not at the output folder it deletes in. | fixed: the install, the output folder and the job history; and an output folder that holds the install is refused |
| 4 | Training pictures with their captions, and ComfyUI's own logs and database, stay on a cloned drive, and nothing said so. | fixed: named with their size, and in the guide. Deleting them stays the owner's choice |
| 5 | The wipe did not check that the machine was idle. With another program holding the job history, about 415 names and prompts stayed readable in the emptied file, and the script called that "Harmless". | fixed: ComfyQ must be closed, the file must be free, and it is overwritten |
| 6 | When the database step failed, the pictures were gone and the names remained. A job history kept elsewhere (`queue.dbPath`) was not found. | fixed: the history goes first, both places are looked at |
| 7 | `recover_sweep --write` published an empty or cut report over a full one. | fixed: `--write` needs `--since`; it merges, and keeps the old report |
| 8 | `seed_examples --replace` deleted the old examples before knowing that new ones could be made, and said "its old example is kept". | fixed: made first, replaced in one step, and a card that gets none keeps its own |
| 9 | A time limit and *Stop* ended git, not what git had started: a 2 s limit took 14 s, and Stop answered "nothing is running" during the fetch before a pack's update. | fixed (`maintenance/childTree.js`), for the node pack installer and the repair scripts too |
| 10 | `prune-models.ps1` believed a sheet that is weeks old: two models of a card added since (19 GB one of them) passed as unused. | fixed: it also reads the library as it is now |
| 11 | A clone on a computer with a ComfyUI of its own at the old path served, repaired and updated that one. | fixed: on the first start on another computer, the install beside ComfyQ is taken |
| 12 | `publish_partial_sweep <file> --dry-run` published. A last line cut in half, the normal end of a killed run, stopped it. | fixed; the replaced report is kept |
| 13 | Small: empty folders named after people's batches; a cut batch's half-made inputs; `swap_model.py` lost the original on a second swap, changed line endings, and wrote one file of a pair; `portablize_paths.py --help` rewrote files; a failed update did not say where it left ComfyUI; a restore between two drives did not check its copy; an unreadable registry made the running ComfyUI's logs residue. | fixed |

**Not done:** none of the real scripts was run on the real install, and the updater was not run against the real ComfyUI.

## The repair and audit scripts (2026-12-30): eighteen findings, all checked in the code

One blind reviewer (read-only, 18 min, 147k tokens) on `repair_all.py` and the fixes it runs, `comfyq_paths.py`, the model
audit and its editor, `fork_watch.cjs`, `output_stats.py`, and their guides. Before this round only `fork_watch.cjs` had a test.
Now `repair.test.cjs` (29 checks) and `model-audit/scripts.test.cjs` (37) run all of them on made-up installs. On the code
of the day before, 21 of the first one's first 27 fail; the second stops at its first swap, and with that stop taken out, 22 fail before the next one.

★ Three of these were true of this drive, not scenarios:
- *Repair* said the TRELLIS2 dropdowns were fine. On a copy of the installed pack, five of them still held integers (nodes
  no card uses). The new repair converts them, and a second run changes nothing.
- *Replace a model* in the audit editor refused 444 of the 536 swaps it could be asked for in the library's 95 workflow
  files (dry run): it looked for the node by its number, and most cards number theirs `30:19`. It now accepts all 536.
- The nightly question "is this fork still needed?" could only be answered *unknown*: the packs on this drive have no
  link to their original project. The three were fetched into a scratch folder with the new code: all quiet, every control
  true. No fork can be dropped yet.

| # | Finding | State |
|---|---|---|
| 1 | ★ A sheet saved by Excel (its own alphabet, or commas) lost every mark at the next rebuild, in silence. | fixed (`sheet.py`): both are read; a file that is not the sheet stops the rebuild; the old sheet is kept beside the new |
| 2 | ★ `COMFY_ROOT` with a typo repaired another install. The scripts did not know the rule for a clone that ComfyQ's boot now follows (4a, finding 11). | fixed: a wrong `COMFY_ROOT` stops; same rule in the Python and the `.bat` files |
| 3 | A fix that failed half way left its files half changed, and the file was checked after it was written. | fixed: parsed first, written in one step, every file put back on failure |
| 4 | A pack that had lost the file to fix read "not installed", and the run ended well. | fixed: FAIL. SKIP only when the pack is not there |
| 5 | ★ The TRELLIS2 dropdown fix knew three lists of numbers and called the others fine. | fixed: it reads the code, any list, all or nothing |
| 6 | A CUDA library that takes Python down with it read as "all import". | fixed: only a finished check counts |
| 7 | The path fix rewrote web addresses in the example workflows, and knew `C:` only. | fixed |
| 8 | ★ Models in use read UNUSED: names holding `'`, `,` or `;`, or inside a longer text; folders with a dot in the name; files beginning with a BOM; and what a card requires or offers. | fixed. On this drive the same 9 models are UNUSED before and after (35.2 GB), and 6 move from AUTO-DOWNLOAD to PICKABLE |
| 9 | v1 and v2 of a model, and files of two folders, were "the same weights, safe swap". | fixed: same folder, format and version only |
| 10 | ★ The swap found its place by node number: refused on `30:19`, and wrong when two subgraphs use one number. | fixed: by the place in the file |
| 11 | After a swap the card's own sheet still asked for the old model, and nobody was told. | the report says so. Changing it stays a person's work |
| 12 | *Verify* passed with unreadable workflows, a missing folder, or a library newer than the scan. | fixed: each one fails it |
| 13 | A scan that found nothing emptied the sheet. | fixed: refused |
| 14 | *Save* in the editor wrote back the whole page, over marks made meanwhile. | fixed: only what was changed |
| 15 | `--help` ran the script, for five of them. | fixed: refused, nothing written |
| 16 | ★ The fork watch needed a remote that is not on the drive; a watched file that had disappeared read "quiet". | fixed: fetched by the address in `fork-watch.json`; a vanished path is UNKNOWN |
| 17 | One unreadable number, or a good `.obj`, `.stl` or `.gltf`, spoiled a sweep's output check. | fixed |
| 18 | On the *Maintenance scripts* card a line, or an accent, could arrive cut in two; without ComfyUI the rebuild stopped before the sheet. | fixed: whole lines; the step that needs ComfyUI comes last |

The guides still described the ID-V2V repair removed on 2026-11-06, in four places; and left out the comfy-kitchen fix.
Corrected: `notice.md`, both READMEs, both ID-V2V notes, `forks.md`, two machine notes.

**Not done:** the repairs were not run on the real install (*Repair the ComfyUI install* will convert the five dropdowns:
restart ComfyUI after it), and the audit sheet in the repo was not rebuilt: it is behind the library. The editor was not
opened in a browser. **Left as they are:** `REPAIR.bat --check` ends with 0 when something is to repair; a script has no
time limit; the editor page has no password (it answers only this computer); of two models with one file name in two
folders, the editor shows the last.

## Batches and storyboards (2026-12-30): eighteen findings, all checked in the code

One blind reviewer (read-only, 16 min, 295k tokens) on `server/batch/`, `server/storyboard/`, their routes, the Batches tab, the
batch skill and the two format guides. Every fix has a check that fails on the code of the day before.

| # | Finding | State |
|---|---|---|
| 1 | ★ *Stop & remove* walked the list while it waited up to 30 s for the running job to stop. The lane started the next one, which was then deleted while it rendered. | fixed: what waits is cancelled first, in one go |
| 2 | ★ *Clean all outputs* during a batch deleted pictures its next jobs were made from. They all failed, and so did a retry. | fixed: kept, and the answer says how many |
| 3 | ★ One booking for the evening held a batch until then, and nobody could book in the meantime. Nothing said so. | fixed: the preview says when it would start, and what to do |
| 4 | ★ A `.csv` saved by Excel lost its accents without a word, here and in the editor. | fixed: UTF-8, the Windows alphabet and UTF-16 are read; what the editor exports opens well in Excel; letters already lost are a warning |
| 5 | A retry of an old batch ran before every student who was waiting, and beside extra lanes. | fixed: behind them; refused beside lanes |
| 6 | ★ A restart failed the job that was running and, with it, every job that uses its result. | fixed: back in the queue, once |
| 7 | ★ A name that said more than a card's id ran the shorter one: `…_t2i_distilled` ran the card that is not distilled. | fixed: refused, with "Did you mean" |
| 8 | `job:<id>#2` was checked by one rule and run by another. | fixed: one rule |
| 9 | The SVG card was announced as making nothing known, so a wrong link was found only at the run. | fixed |
| 10 | ★ `-45°` chose 45, and `45°` chose -45 on another card: signs and decimal points were dropped to match a choice. | fixed: they count, and a match must be the only one |
| 11 | Each job waited for its estimated time, so the machine sat idle, closed to bookings, whenever one ended early. | fixed: back to back. The *Timeline* menu is gone: it chose between that and this |
| 12 | *Activate* and *Reset to admin* said nothing of a batch half way. | fixed: the question says how many jobs are left |
| 13 | Prose for the Ideogram card, which answers with a gray picture, warned in a storyboard and not in a table. | fixed: one function for both |
| 14 | The second seed of three cards was offered by the editor and refused by the planner. | fixed |
| 15 | A table refused for a picture too large said "1 job from 1 row, 1 model load". | fixed |
| 16 | Cancelled jobs were counted as failed: *Retry failed (3)* retried none. *Remove* asked nothing, and left the finished jobs in the list. | fixed: two counts, two buttons, a question |
| 17 | Said nothing: a filled column with no name, a `#` row that names a card, `1,280` read as 1.28, the 501st job at preview. | fixed |
| 18 | In the editor: an id with `@` refused, the short name of a card not recognised, `hero#2` on a card that makes one picture. | the first two fixed. The third still plans, and fails at the run: the planner does not know how many files a card makes |

The guides said: alias and output rules that were not the code's, that a row is moved down (the one it uses is pulled up), that a
folder's jobs always share a seed, that the AI prompt improvers fail (fixed on 2026-11-12), a *Storyboard batch* card that
is a tab, and a sample answer from another file. The admin guide did not have the Batches tab. All corrected.

**Not done:** no batch was run on the GPU, and no file was saved by Excel itself: the bytes it writes were made by the tests.

## Calibration, the sweep and the test suite (2026-12-30): eleven findings, all checked in the code

One blind reviewer (read-only, 13 min, 190k tokens) on `server/benchmark/`, `tools/test-suite/`, the sweep card and their documents.

| # | Finding | State |
|---|---|---|
| 1 | ★ *Run every workflow* pressed while a card's gauge was running was accepted. Every bundle then failed as "another calibration is running", over the rows of the last good sweep. | fixed: refused before anything is written |
| 2 | ★ A run marked `keepRuntime` puts the card's old figures back, the VRAM peak too, even when it has just measured a higher one. Seven cards needed over 0.5 GB more in a later run than their calibration says (SCAIL-2 character replacement: 22.27 against 19.81). | fixed the same day, on the owner's answer: the memory figure goes up, the timings stay (`raiseVram`). The seven cards now carry the highest figure a recorded run measured on the graph they have today |
| 3 | A card's variant wrote its prepared input over the one of the card's main run, so the report showed the wrong input. | fixed: a file for each run |
| 4 | A result nobody could measure (no Python, a time-out) was listed as good. | fixed: flagged `unmeasured` |
| 5 | ★ A card calibrated while another lane worked was given the other one's memory too, and the highest figure is the one kept. | fixed: refused at the start; if the other begins later, only what this run itself holds is counted |
| 6 | An assets folder saved in Settings was not used by the gauge until ComfyUI restarted. | fixed |
| 7 | ★ A suite run from a terminal was invisible to the panel, which could serve, update or sweep over it; so was a gauge run. | fixed: both are seen, and the gauge asks before it starts as well |
| 8 | ★ *Restart & take over* on a ComfyUI that ComfyQ had not started left the calibration waiting for two hours. | fixed: it ends, with the reason |
| 9 | ★ A LoRA training run could start during a sweep or a calibration (the other way round was refused). | fixed |
| 10 | A sweep's row showed the highest VRAM the card ever needed as the figure of that run. | fixed |
| 11 | Small: a run ComfyUI had lost was waited for until the two-hour limit, and one that passed the limit went on in ComfyUI; running one card again made a stopped sweep read "done"; `--only` with a mistyped name ran nothing and said nothing; two different 16-bit height maps were compared as equal. | fixed |

Every fix has a check that fails on the code of the day before, but for two tried by hand: the mistyped `--only` (a test would write
a `config.json`) and the 16-bit comparison (it needs ComfyUI's Python).

The documents gave four durations for one sweep, from 2 to 5 hours. Measured on 2026-12-11: 3 h 15 min for 103 cards, 5 h 2 min for
the 140 runs of the suite; with today's library, 3 to 4 hours and about 6. They also said that cards are fed each other's results
(only the speciality suites do that), that a suite's result becomes the example by itself, and that a drive may be cloned only with
no suspect output, which the last good run did not have.

**Not done:** no sweep, calibration or training was run with the new guards: they need the GPU.

## Workflows, settings and card texts (2026-12-30): ten findings, all checked in the code

One blind reviewer (read-only, 14 min, 101k tokens) on `server/workflows/`, `server/config/`, the 115 cards and their documents.

| # | Finding | State |
|---|---|---|
| 1 | ★ *Models on disk* counted only what the graph names. BLIP-3D read "1 model on disk" with six others missing, and the first person's job failed. | fixed: the models a card declares are counted too, folders included (7 models, 31 GB on this drive) |
| 2 | ★ A `config.json` saved by Notepad as "UTF-8 with BOM" or UTF-16 was taken for a broken one: ComfyQ started afresh, with no password. | fixed: read, and written back as plain UTF-8 |
| 3 | ★ The model audit offered as unused a LoRA that only a *Power Lora Loader* names, and the parts of a model chosen by its folder. | fixed |
| 4 | A new card whose sampler or scheduler was not in ComfyQ's short list got a menu without it, and ran with another. | fixed: the graph's own value is in the list, first |
| 5 | ★ The audit passed over a workflow it could not read, and a linked folder, without a word: what only they use read "unused, sure". | fixed: the links are followed, an unreadable file is named, and no removal is "sure" until it is read |
| 6 | An old-format `config.json` was archived under one fixed name: a second one replaced the first. | fixed: each keeps its own file |
| 7 | A VRAM figure measured before the card's graph was changed was shown as today's. | fixed: the label ends with "before a change". Five cards carry it: `video_edit_minimax_h3_loop_restyle` and the four `video_ltx2_5_systms_face_*`. **For the owner**: calibrate them again |
| 8 | *Hide infrastructure* left the checkpoint and LoRA boxes that are typed text. | fixed |
| 9 | A card's files were written in place: a cut in the middle left half a card. | fixed: written beside, then renamed |
| 10 | `workflows.dir` written without a leading dot was looked for under the folder node was started in by the metadata editor, and in the repository by the rest. | fixed |

**The cards.** Texts that no longer matched their workflow: the start image of four LTX 2.5 cards (no switch any more), the prompt
writer of the P-H3 cards (it runs), the times of Direct3D-V3 (2 to 10 minutes) and UltraTex (about a minute), Bernini, 3DREAL and
RelayVSR. Width and height of Bernini and 3DREAL now have limits. Two cards that take several pictures fit them to 2048 px.

Findings 1 to 7 and 10 have checks that fail on the code of the day before; 8 was tried
in the page (18 boxes, 8 left, no weight among them); 9 was read, not run.

**Known gap:** a model in the wrong folder of `models/` still counts as present: the index goes by file name.
**Not done:** the option lists of the cards were not compared with a running ComfyUI, and the new sizes were not rendered.

## Updates, model downloads and training (2026-12-30): seventeen findings, all checked in the code

One blind reviewer (read-only, 11 min, 83k tokens) on `server/maintenance/`, `server/models/`, `server/training/`, their pages and
their documents. It ran its probes on invented repositories, stand-in programs and servers on this computer only.

| # | Finding | State |
|---|---|---|
| 1 | ★ A training ComfyUI that died while it made a sheet or regularisation pictures left the machine "busy" for ever: no serving, no batch, no sweep, and nothing said that ComfyQ had to be restarted. | fixed: the task ends and says why, and it has a **Stop** |
| 2 | ★ An update of ComfyUI that failed half way, run again as advised, ended with "Nothing needs restarting" over a ComfyUI that still ran the old code. | fixed: the second run counts from where the first began |
| 3 | A sheet or a set of pictures that failed said nothing, and had already replaced the last sheet. | fixed |
| 4 | One late answer declared a training run lost, for good. | fixed: three in a row, thirty when it holds its port and is only silent |
| 5 | Two clicks on *Start training* sent two runs and lost the first from the list; a start without an answer stayed "queued" and kept its name. | fixed |
| 6 | Two pips could write into the one shared Python at once. | fixed: one at a time |
| 7 | ★ A download went on from what another link had left under the same name: one file made of two, of the right size, installed. | fixed: a note beside the partial file says what it is the beginning of |
| 8 | A web page could be installed as a model. | fixed: refused; the address of a file's page on HuggingFace is turned into the file's |
| 9 | The pose model of the six face cards could not be fetched into its folder. | fixed: the folder is known, and read from the card's own note |
| 10 | An update that failed or was stopped left comfy-kitchen without its fixes, unsaid. | fixed: they are re-applied whatever became of the update |
| 11 | A pip that had failed could not be run again, and "read it before running pip" led to no button. | fixed: *Run pip again*, and **pip** beside each installed pack |
| 12 | A pack left on one commit was offered an update that always failed. | fixed: said instead |
| 13 | The check went on offering what had just been installed; a release tag moved upstream read as "could not reach the remote". | fixed |
| 14 | `photo.jpg` and `photo.png` shared one caption; a subject picture called `Reg-01` became a regularisation picture. | fixed |
| 15 | The last save of a run was not listed when the steps are not a multiple of "save a copy every". | fixed; not seen with the real trainer |
| 16 | "Press retry to resume", without a retry; *Activate & serve* cut a download without a word; a finished download replaced a file that had arrived meanwhile. | fixed: **Resume**; the restart routes ask; the file there is left alone |
| 17 | ★ The vendor's updater runs pip itself, hides its failure and exits 0: ComfyQ said "Updated", and its own *Run pip* installed the old list. | fixed: the failure is seen, and the list is ComfyUI's own |

Every fix of the server has a check that fails on the code the reviewer read. The pages were built, and looked at with invented data.

**The owner's answer (2026-12-30):** a node pack's pip could run while the machine served a class, into the Python that class was
using. It is now refused, as an update of ComfyUI is, and both buttons are off. A pack can still be cloned then: nothing loads it
before a restart.

**Not done:** no real update, pip, training or download was run with the new code. The training install is not on this drive.

## The command-line tools and the batch skill (2026-12-30): seventeen findings, all checked in the code

| # | Finding | State |
|---|---|---|
| 1 | ★ `exclusive.cjs` said "safe to delete" of a model the panel marked suspicious: a workflow file or a folder that could not be read, a folder switched off, a second file of the same name were not printed. A `config.json` with a comma too many read as "no config", and the folders it names were left out. | fixed: the panel and the command line call one function, `usageWithConfidence`; only a file with no doubt is called safe; a config that cannot be read stops it |
| 2 | `api-to-ui` replaced a template made by hand (62 of 115, 53 with the download links the harvest reads), also with a mistyped `--check`. | fixed: refused without `--force`; an unknown argument stops it |
| 3 | A comma too many in `known-sources.json` read as "no corrections": `harvest --write` put the wrong link back on 22 cards. | fixed: a file that does not parse stops it before the first card is written |
| 4 | `verify --fix --olny x` ran on the whole library. | fixed in all five tools, with Node's own `parseArgs` |
| 5 | A dead link in one card's note hid the good one in another's, and the count said "100% sourced". | fixed |
| 6 | On the 3D-to-real card, a table's `prompt` filled the box that is switched off by default. | fixed: that box is chosen last; the only card of the 115 concerned |
| 7 | A table was refused when it used a card's second kind of output (the Idol card's 3D model, the UV layout). | fixed in the planner, the batch editor and `cards.md` |
| 8 | A HuggingFace repo that no longer exists was reported as gated, and marked so on the card. | fixed. ★ Asked without an account: a gated repo answers 401 with `X-Error-Code: GatedRepo`; a repo that does not exist answers 401 with no code at all, not the `RepoNotFound` the reviewer expected. The model download says it too |
| 9 | `--mark-gated --only` could remove a right flag. | fixed |
| 10 | Dead links, or no network at all, ended with exit 0. | fixed: 1 and 2 |
| 11 | `doc-check` accepted a route with a part too many after an `:id`, `--mark` for `--mark-gated`, a wrong letter case, and did not read three kinds of link. | fixed; the living docs still hold |
| 12 | A pull that changes a lockfile only installed nothing. | fixed. Every machine runs `npm install` once at its next start |
| 13 | The skill's offline check read a file as UTF-8, the server as Excel saves it. | fixed, and run on two such files |
| 14 | Eight models with a source were listed as needing one. | fixed |
| 15 | A comment with a comma in it was reported as a row that does not run (the documented example, twice). | fixed |
| 16 | `cards.md` cut a list after eight choices, and did not say that a LoRA setting takes a file. | fixed |
| 17 | `ui-to-api` had no check for a node pack that is missing. | fixed: a node without a class fails; tried with a stand-in browser, not with ComfyUI |

The documents followed: the nightly recipe told to rebuild a template from its api.json, which loses the notes the first step needs.
`tools/provenance-tools.test.cjs` runs the tools as a person does, in a small copy with an invented library; 23 of its 26 checks fail on
the code the reviewer read, the other three hold on both.

**Not done:** no conversion in a real ComfyUI, and no run of the link checkers over the real links.

## The booking form and the student page (2026-12-30): twenty-one findings, all checked in the code

| # | Finding | State |
|---|---|---|
| 1 | ★ *Cancel* while the button read "Booking…" booked the job all the same, and the end of that booking closed the form opened after it, with its text. | fixed: closing the form ends its uploads, and nothing is booked |
| 2 | ★ A picture replaced or removed while a preview or a draft was uploading came back: the job ran on the old one. | fixed: only the files the form still holds are kept |
| 3 | ★ One click beside the form dropped a painted mask and a long prompt without a word; Escape did it in the layout composer. | fixed: closing asks when something would be lost, there, in the composer and in *Arrange layers* |
| 4 | The number boxes of *Arrange layers* and of the keyframe studio rewrote what was typed: −30 gave 30, 0.5 gave 1.5. A key could be put after the end of the clip. | fixed |
| 5 | In the full-size view, the arrows did not answer the mouse. | fixed |
| 6 | In the layout composer, a click on the words "Color palette" removed the first colour. | fixed |
| 7 | A job that failed could not be opened, so its text and settings had to be typed again. | fixed: it opens, says why, and has *Use these settings* |
| 8 | On the dashboard, "kill this job?" deleted a finished result and its files; on another person's job it did nothing. | fixed: one question for each case, the same as on the cards, with the password when it is another's |
| 9 | The dashboard could not be scrolled: on a laptop the end of its table was out of reach. | fixed |
| 10 | Without a mouse, no picture could be added and no result opened; Tab walked out of the windows; Escape closed none; no field was tied to its label. | fixed |
| 11 | An SVG was accepted, shown, booked, and failed in ComfyUI. | fixed on the page and on the server |
| 12 | The face guide and the draft of the last form showed in the next. | fixed |
| 13 | On a shared computer, the name typed first could not be changed: the next person booked, and could delete, under it. | fixed: *not you?* |
| 14 | On the mask cards, the transparent parts of a PNG were repainted though nobody had painted them. | fixed: the picture is laid on white |
| 15 | A file of the wrong kind was dropped without an answer; a film over 150 MB was refused after it had been sent. | fixed: said at once |
| 16 | Backspace in the time field turned the booking into "as soon as possible". | fixed |
| 17 | A time already past read "Slot is available". | fixed |
| 18 | On the schedule, the initials had lost the colour of their student, and a prompt with `<` in it was cut. | fixed |
| 19 | The dashboard gave the card's estimate as the average time, counted tabs as people, and ended every name with "...". | fixed |
| 20 | While bookings are closed, a double-click on the schedule and *Use these settings* opened a form that would be refused. | fixed |
| 21 | *Arrange layers* could be lost to the five-minute pause of an unused tab. | fixed |

Seen on the way, and fixed: a text a card needs, emptied by hand, was booked empty (the form now says "Please add", as for a picture);
the hours of the schedule stayed hidden for some ten seconds after it was opened; under every window, a strip of the page showed.

Checked in a real browser on the real page, with the real queue and upload route and no ComfyUI. The client had no check of its
screens at all: they are now a command, `npm run test:ui` ([tools/ui-check](../tools/ui-check/check.cjs)), 53 checks in sixteen
groups for this area. Run one by one on the code the reviewer read, 42 fail; the 11 others are controls, true of both.

**Not done:** no phone or pen, no Firefox or Safari, no screen reader; the forms were booked, not run.

## The admin panel (2026-12-30): seventeen findings, all checked in the code

| # | Finding | State |
|---|---|---|
| 1 | ★ *Close lane*, *Stop serving* and a change of card cancelled every job booked for the card without a word: the panel asked only when a job was running. | fixed: it says how many are running and how many wait, and asks |
| 2 | ★ The password was sent at every letter typed. A long one used up the ten tries a minute, and the right password was then refused for a minute. | fixed: sent when the typing pauses; a wrong one and a wait are said in words |
| 3 | ★ In the batch editor, renaming the row `look1` to `look2` passed through `look`, and the rows that used the real `look` followed: the batch ran on another picture. | fixed: the rename is done on leaving the box, and never when two rows share the name |
| 4 | ★ After *Edit metadata* was saved, or after a look at another tab, *Activate & start* served the card that was active before, not the one picked. | fixed |
| 5 | *Stop ComfyUI* and *Restart ComfyUI* cut a calibration or a sweep from a terminal in half; so did a call without the panel. | fixed: the server refuses with the reason, the panel asks |
| 6 | After *Queue*, the button was there again, and a second click booked the whole batch again. | fixed: it reads *Queued* and asks |
| 7 | *Import .csv* replaced the rows without asking, where *New batch* asks. | fixed |
| 8 | In the card editor, Escape or a click beside it dropped every change; a card that failed to load showed the form of the card before it, and *Save* wrote that over it; in a menu's options a comma could not be typed; the reason for a refused save was out of sight, at the top. | fixed |
| 9 | A training's learning rate typed as `0,0001` or left empty trained at another rate, without a word. | fixed: read as typed, or refused |
| 10 | *Train* did not list a dataset just made; the pictures a task had made did not appear; the bin deleted a picture and its caption at one click. | fixed |
| 11 | After a refused pip install, the row that accepts the risk did not show until the page was reloaded. | fixed |
| 12 | After a change of the admin password, the panel went on with the old one, and every button failed. | fixed |
| 13 | Opening the test suite and saving it deleted its comment rows. | fixed: kept, also through a reload |
| 14 | Two files chosen quickly in *Upload a batch*: the slower answer won, and the plan of the first stood under the name of the second. | fixed |
| 15 | An uploaded card did not appear in the library until its editor was saved. | fixed |
| 16 | After *Check for updates*, packs whose server had not answered were counted among those "level with their remotes". | fixed |
| 17 | On a phone, *Stop & kill all* was past the edge of the screen; without a mouse, no card could be picked and its buttons stayed invisible; fields had no name. | fixed |

Five sentences of the guides did not match the panel, and are corrected. Seen while taking pictures, and fixed: icons stuck to their
text in some buttons, words of a sentence laid out in columns, a batch name box too narrow for its name.

`npm run test:ui` now covers the panel too, with 41 checks in fourteen groups on the real admin, batch and training routes; only ComfyUI is a
stand-in. On the code the reviewer read, 36 fail, 3 are controls, true of both, and 2 are not reached: the old panel had
stopped ComfyUI by then. The learning rate (9) and the count of waiting jobs (1) have unit tests. Writing them found three faults more, all fixed: the comment rows of
13 were saved with the draft and not read back, one field still had no name, and on a phone the library's sort and date menus were cut off
at the edge of their card.

**Not done:** a real restart of the server under the panel, two panels open at once, the contrast of the colours, a real training,
pip install, sweep or calibration.

## Progress

- 2026-12-30: **the second round is finished**: areas 4 to 12 and the MCP server again, 189 findings, 183 fixed. Areas 1 to 3 were reviewed on 23 and 24 December; tonight only what changed in them was read. A last blind reviewer read the code of the whole change (13,621 lines, without the tests, the documents and the cards) for serious regressions only, and found none. After the owner's yes, one card was served and one job ran on a real ComfyUI, booked through the student page (13:33 to 13:41); a batch and a calibration come next. The review did not look at the packages: `npm audit` names 12 high and 1 critical in the server, 10 high and 2 critical in the client.
- 2026-12-30: second round, asked by the owner: *"blind reviews of the full comfyQ ecosystem and mcp … check the code against the docs, everything needs to be in sync … review the readme"*. The MCP server again (booking, peers and the key check changed after its first review), then areas 4 to 12. The reviewers read a copy of the code without this file, the history or `config.json`. Built in a worktree; no live check, no GPU.
  - **The tests first.** `test:storyboard` was one `&&` chain: on a machine without a `J:` drive it stopped at `launchSettings.test.js`, and the 73 commands after it never ran. That test built its worker on a hard-coded install path on `J:`, so where the drive exists it wrote into the install; it now uses its own folder. `trainingService.test.js` never exited, because of a real fault: *Stop* did not end the wait for the training ComfyUI, and for 3 minutes *Start* answered "starting" and started nothing (fixed, with a check that fails on the old code). The command now uses Node's own runner: every test file, each failure named, about 16 s.
  - **The README** is now for its users: what ComfyQ is, who uses which part, what the server and the clients need (memory and disk measured from the library), how to start. The rest moved to [student-guide.md](student-guide.md), [admin-guide.md](admin-guide.md), [discovery.md](discovery.md), [troubleshooting.md](troubleshooting.md) and [development.md](development.md).
  - **Pictures** of the student page, the booking form and Discovery are in the README and the guides: the real page and the real card library, an invented queue. Taking them showed three faults that reading had not: the padlock of a reserved machine in Discovery (25 above); in *My Generations*, a card's label wider than the panel, with a sideways scrollbar; and on the job cards, a long label that pushed the person's name out of sight. All three fixed.
  - **The doc checker** now follows links to headings; it found one dead one.
- 2026-12-23: plan (this file).
- 2026-12-24: area 3 (HTTP routes, auth, uploads, media) reviewed, checked, fixed, tested and live-checked; CLAUDE.md and README in step. Built in a worktree during the nightly regression, copied in once the GPU work was done.
- 2026-12-23: area 2 (lanes and ComfyUI processes) reviewed, checked, fixed, tested and live-checked; CLAUDE.md in step.
- 2026-12-23: the owner's three answers (above): two built, tested, live-checked; committed. Discovery 2.1.2 (hiding) released the same day at the owner's yes.
- 2026-12-23: area 1 (job lifecycle) reviewed, checked, fixed and tested; CLAUDE.md in step. Applied to the live checkout while idle (ComfyQ restarted and served its lane again). Two worktree-only false alarms of the doc checker fixed on the way (the runtime `server/data` folder, scripts inside `node_modules`).
