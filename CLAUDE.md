# ComfyQ — project memory

ComfyQ lets a class share one machine's ComfyUI: students pick a card, book a job and get the result in a browser; a teacher runs the machine from an admin panel. Discovery (`desktop/`) is the app that finds the machines on the network.

**This file is the core, loaded in every session: what is true now, the owner's decisions, and the rules that must work before you open another file.** `tools/doc-check` fails when it grows past 16 KB. The detail is in the files below: read the ones your task touches, before you act. Paths are relative to the repo, and the drive changes letter between machines: never write one.

## Read what the task touches

| Working on | Read first |
|---|---|
| Starting, stopping, serving, lanes, batches, passwords, the beacon, MCP | [docs/context/serving.md](docs/context/serving.md) |
| Booking, uploads, results, failures, deleting a job | [docs/context/jobs.md](docs/context/jobs.md) |
| A card: its graph, meta, fields, calibration, suite rows | [docs/context/cards.md](docs/context/cards.md) |
| What is in the library: packs and pins, what waits, what was removed, the examples | [docs/context/library.md](docs/context/library.md) |
| ComfyUI itself: updates, patches, node packs, models, training | [docs/context/comfyui.md](docs/context/comfyui.md) |
| The pages: `client/src/` | [docs/context/interface.md](docs/context/interface.md) |
| A test, a check, a tool that deletes, a Windows process | [docs/context/lessons.md](docs/context/lessons.md) |
| Setting up, Node, the architecture, the commands | [docs/development.md](docs/development.md) |
| Anything that feels familiar; before changing a default or removing a card or a model | `grep` [PROJECT-HISTORY.md](PROJECT-HISTORY.md): the dated log, too long to read whole |
| What comes next | [docs/roadmap.md](docs/roadmap.md), [docs/mcp-plan.md](docs/mcp-plan.md); older open points: [docs/review-2026-11-05.md](docs/review-2026-11-05.md) |
| The night's run and its report | [docs/nightly-update.md](docs/nightly-update.md) |

For users, changed together with the behaviour they describe: [README.md](README.md) and the guides, [student](docs/student-guide.md), [admin](docs/admin-guide.md), [Discovery](docs/discovery.md), [MCP](docs/mcp.md), [troubleshooting](docs/troubleshooting.md).

**Keep it so.** One of these files is true or it is fixed: a change to the code it describes changes it in the same commit. What happened, and why, is a dated entry at the top of PROJECT-HISTORY.md, never here.

## Now

- **135 bundles** in `workflows/`, **49 flagged experimental**, waiting for the owner to try them.
- **ComfyUI 0.50.0** on torch 2.8.0+cu128.
- **Discovery 2.4.0**, released 2027-01-02 (results shown with the components of the student page, *Mine* first, the ingredients of every example).
- **The MCP server** answers on every machine ([docs/mcp.md](docs/mcp.md)); in LlmOnLan it is tested, not released.
- **Consolidation is the priority** (owner, since 2026-12-23): every area has had its blind review ([docs/code-review-2026-12.md](docs/code-review-2026-12.md)). New features only when the owner asks.
- `main` is the active code. The `v2` branch is an old copy; `poc1` and `poc2` hold version 1.
- The machines: two RTX 4090, two RTX 5090, an RTX A6000, an RTX PRO 6000. The library is measured at a 5090's 32 GB.

## The owner's decisions

They stand; do not raise them again.

- Every job is visible to every student, and an upload can be fetched by name: "a teacher can see everything". Names are not checked.
- Plain HTTP on the network, never HTTPS. ComfyUI's own port stays open.
- A batch runs alone: no booking meanwhile, and the machine is hidden.
- Cleaning outputs or history removes the showcase too.
- Non-commercial and territorial licences are fine: the work is teaching and research, and the card's text names the licence.
- The installers are not signed, and the lab's address range is built into Discovery.
- The scan folders stay as they are, and so do the 12 cards with a higher memory peak in the git history.
- A node pack's pip is refused while the machine serves. A `keepRuntime` run can raise a card's memory figure, never its times.
- A fork of a node pack exists only for portability, and goes as soon as it can. Stable ComfyUI releases only.
- A report is an HTML page: what was done, what needs an answer, what is next ([docs/reports/](docs/reports/template.html)). After writing or changing one, run `node tools/reports/stamp.cjs`: it names the file after its last change and writes the index, newest first (31 Dec).

## Rules for working here

- **Commit or push only when the owner asks.** Work sequentially; no multi-agent workflow unless the owner asks for one in that request, with its cost stated first.
- **After any change:** `npm run test:storyboard` (every unit test, then the doc checker). After a change to a page, a form or the admin panel: `npm run test:ui`, a real browser on the real routes. Neither needs ComfyUI or a GPU. **A fix comes with a check that fails without it.**
- ★★ **Never edit `server/` while a long job runs.** nodemon restarts ComfyQ and clears its memory; it killed a sweep at bundle 32 of 61, and again at 37. The edit always feels too small to matter.
- ★★★ **A flag can start a script.** Read how it parses its arguments before running it with any flag, `--help` included: `--help` once ran a repair that rewrote 23 files.
- ★★★ **A calibration runs the card's default job**, on its real inputs, at a 5090's memory; and nothing is measured until its output has been opened. A black picture reports success.
- ★★ **Two files a card, always:** `<id>.api.json` and `<id>_template.json`.
- ★★ **torch stays at 2.8, and OmniLoRA stays out of the serving ComfyUI.** Either one breaks the install.
- ★★ **A test never reaches a real service and never writes into `server/data`.**
- `workflows/_candidate_workflows/` is the owner's staging: leave it alone.
- `config.json` holds a Hugging Face token: never print it. The repository is public.
- ★★★ A rule you wrote does not protect you: the guard has to work at the moment of the action.
- ★★ Every round of fixes makes new text and code to review. Raise the bar and stop; do not loop until the count is zero.
- ★★ **Every night, 02:00 to 07:00** (owner, 2026-12-15): a new stable ComfyUI is installed, its new local templates become experimental cards, and the six speciality suites are rerun and compared. The [runbook](docs/nightly-update.md) says when the night does nothing, what it may change alone, and what waits for the owner. It is a cron of a Claude Code session, so it runs only while that session stays open.
