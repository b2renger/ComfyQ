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
| 2 | Lanes and ComfyUI processes | `server/lanes/`, `server/workers/`, `server/comfyui/` | |
| 3 | HTTP routes, auth, uploads, media | `server/routes/`, `server/auth/`, `server/media/`, `server/index.js` | |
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

## Progress

- 2026-12-23: plan (this file).
- 2026-12-23: the owner's three answers (above): two built, tested, live-checked; committed. Discovery 2.1.2 (hiding) waits for its release.
- 2026-12-23: area 1 (job lifecycle) reviewed, checked, fixed and tested; CLAUDE.md in step. Applied to the live checkout while idle (ComfyQ restarted and served its lane again). Two worktree-only false alarms of the doc checker fixed on the way (the runtime `server/data` folder, scripts inside `node_modules`).
