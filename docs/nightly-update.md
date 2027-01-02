# Nightly: new ComfyUI release, new local templates, regression (02:00 → 07:00)

Asked by the owner on 2026-12-15: "automatically check every night (from 2am to 7am) new comfyUI versions, check the new local template available and build new experimental cards if new workflows are available, test for regression, fix what need fixing with the new version."

Until something on the machine runs it by itself, it is a Claude Code session job (`CronCreate`, daily at about 02:00 local). Such a job lives only while that session stays open and idle, and expires after 30 days. A night that finds nothing new does no more than steps 0 and 1 and says so.

## Hard limits (unattended)

- **The window ends at 07:00.** Start nothing after 06:15 that cannot finish by 06:45. By 07:00 the machine is back the way it was found (step 7) and the report is written.
- **Never during a class.** Step 0 decides; when in doubt, do nothing and report.
- **Allowed:**
  - the stable updater (`update.py --stable`, through ComfyQ's updater);
  - restarting ComfyUI in admin mode;
  - downloading the weights a new local template names, through the provenance tool and the token in `config.json` (never printed);
  - editing and creating bundles in `workflows/`, suite rows, `comfyui-waiting.json`, docs and PROJECT-HISTORY;
  - re-applying a fix that `comfyui-waiting.json` or `tools/maintenance/fix_comfy_kitchen.py` already describes.
- **Not unattended; left for the owner in the report:**
  - editing `server/` or `client/` (nodemon restarts ComfyQ, which watches `server/`);
  - `pip install` of ComfyUI's requirements (`/admin/updates/comfyui-deps`: it can move torch, held at 2.8.0+cu128);
  - updating node packs;
  - patching ComfyUI's own files with anything new;
  - deleting cards, models or outputs;
  - reseeding examples or changing captions;
  - commits and pushes.
- **A GPU that stops answering** (`nvidia-smi` errors, "GPU is lost", `comfyui-process-exited` twice) ends the night. Write the report, and leave serving off, saying so: a machine with a lost GPU cannot serve.
- The GPU power limit is the owner's to set (it needs admin rights): do not change it, check it or report on it. If something in the night suggests it should change (a lost GPU, for instance), ask the owner in the report. Keep a GPU log (`nvidia-smi --query-gpu=… -l 1` into `server/data/gpu-telemetry/<date>.csv`). Stop it by the PID you started, never `taskkill /IM nvidia-smi.exe`: that stops every nvidia-smi on the machine (done once on 2026-12-17).

## 0. Can the night run? (decide at the moment, every night)

- Is ComfyQ up (`GET /admin/mode`, `GET /admin/lanes`)?
- Are any jobs unfinished (`GET /jobs`: anything not completed, failed or cancelled)?
- Is a batch open?
- Is the training ComfyUI running (`GET /admin/training/status`)?

Then:

- **Something is running or waiting** (a job, a batch, training): do nothing. Report it.
- **Serving, every lane idle, nothing queued:**
  1. Record the lanes: the main lane's `workflowId` first, then every other lane's.
  2. `POST /admin/reset-to-admin`.
  3. Go on.

  This is the precedent of 2026-12-10, when the owner asked for it. Restore it in step 7.
- **ComfyQ down:** `server/data/.serving` says whether it would serve on its next start.
  - Do not start ComfyQ to serve.
  - Admin mode is set offline the way *Reset to admin* does it (`configManager.update(mode='admin')` + `setServingIntent(false)`, PROJECT-HISTORY 2026-12-11).
  - Record that, and put it back in step 7.

## 1. Is there a new release?

- `gh release list -R comfyanonymous/ComfyUI -L 3`, and the installed version (`ComfyUI/comfyui_version.py`).
- `POST /admin/updates/check`: it fetches, and says for each entry of [comfyui-waiting.json](../tools/maintenance/comfyui-waiting.json) whether a release holds it.
- `node tools/doc-check/check.cjs`: do the living docs still match the code (links, repo paths, routes, npm scripts, the flags given to our tools, CLAUDE.md's library counts)? Every night. Copy what it prints into the report; a broken link or path may be fixed unattended (docs are the night's to change), a claim about what the code DOES goes to the owner ([doc-audit-2026-12.md](doc-audit-2026-12.md)). Exit 2 means a check could not run: say so, never "all hold".
- `node tools/maintenance/fork_watch.cjs`: is each fork or fix pack still needed ([forks.md](forks.md))? Every night, a night with nothing new included. It searches ComfyUI's installed release and master, and each upstream pack, for an official portable way. Copy its SIGNAL, COMING and UNKNOWN lines, and the upstream commits not merged, into the report. A SIGNAL is tested in the daytime with the owner, never switched unattended (it changes packs and cards).
- **No newer stable release:** report "nothing new" and go to step 7. Master is not a release. Never take a dev commit or a stand-in pack (see the owner's rule in machine memory).

Read the release notes (`gh release view vX -R comfyanonymous/ComfyUI`). Note every line that touches a model family a card uses. That list says which library rows to rerun in step 4.

## 2. What new LOCAL templates come with it?

- The release pins `comfyui-workflow-templates`. List what the template repo added between the installed pin and the new one:

  ```
  gh api repos/Comfy-Org/workflow_templates/compare/v<old>...v<new> -q '.files[] | select(.status=="added") | .filename'
  ```

- A template is **local** when no node in it (subgraphs included) is a partner/API node.
  - `api_*` templates are API.
  - So are nodes named after a vendor's service (e.g. `ByteDanceSeed3DImageToMesh`): check `/object_info` for `api_node: true` after the update.
- Also look at **modified** local templates of models we already serve. A vendor-changed default is a lead for step 6, not a change to make blindly.

## 3. Update ComfyUI

1. Before: `GET /admin/updates`. Note `comfy.dirty`, ComfyUI's own modified files.
   - Accept the stash (`acceptStash: true`) **only** if every dirty file is a hand-applied fix whose `comfyui-waiting.json` entry is now in the new release (it replaces the patch).
   - Anything else dirty: stop, report.
2. `POST /admin/updates/comfyui`, then poll `GET /admin/updates` until `run.status` is no longer `running`, for 40 minutes at most. Only `done` is a success. On `failed`, stop and report `run.error`; on `cancelled`, `run.verdict`: they say where ComfyUI stands. It is also `failed`, with *ComfyQ stopped while ComfyUI was being updated*, when ComfyQ was restarted in the middle: run the same update once more. On `done`, read:
   - `run.verdict` (before → after),
   - `run.kitchenFixes` (must be `ok`: the comfy-kitchen fixes are re-applied by the updater),
   - `run.requirements.pending`: `true` when the vendor updater, which runs pip itself, could not install ComfyUI's list. Left for the owner (no pip unattended), and the first thing to report.
3. `POST /admin/comfyui/restart`. Then check:
   - the log in `.comfyq-lanes/logs/` has no `IMPORT FAILED`;
   - the node count;
   - torch is still `2.8.0+cu128`;
   - the versions of frontend, templates, comfy-kitchen and comfy-aimdo.
4. For each `comfyui-waiting.json` entry the release now holds, do its `then`, and remove the entry.

## 4. Regression

The six speciality suites have pinned seeds, so they are the pixel test. ★ They were made again on 2027-01-02, on ComfyUI 0.50.0 and from [source pictures of each field](../tools/test-suite/standard/README.md): nothing older compares with them. Run each into a scratch folder, never into the live reports:

```
node tools/test-suite/run-suite.cjs speciality-<key> --data-dir server/data/regression-<date>/<key>
```

Then compare each with the live report, on decoded content:

```
<ComfyUI python_embeded>/python.exe -s tools/test-suite/compare_runs.py \
    server/data/specialities/<key>/library-sweep-latest.json \
    server/data/regression-<date>/<key>/library-sweep-latest.json
```

- **FAIL** is a regression: find out why (step 6).
- **CHANGED** is expected on a release that touches a model family. Then:
  - open the changed pictures, frames and renders;
  - judge whether quality held;
  - note which examples' "Use these settings" no longer reproduce.
- **SAME** on everything a release did not touch is the control.

Then the library rows of cards the release notes name, into another scratch folder: `run-suite.cjs library --only <card> --data-dir server/data/regression-<date>/library`. The whole library (140 runs took 5 h 2 min on 2026-12-11, in three parts because the GPU was lost twice; it has about 160 now) does not fit in a night beside the rest; propose it in the report when the release is broad.

## 5. A card for each new local template

Follow [the recipe for a new card](context/cards.md#the-recipe-for-a-new-card) and the rules on that page:

1. Download the weights the template names; every model gets its source via `tools/model-provenance`.
2. Convert with `tools/ui-to-api/convert.mjs`.
3. Write the meta: `experimental: true`, title, summary, description and `warmupParams` (one of [the standard test files](../tools/test-suite/standard/README.md) for each input, never a file of this drive only). Name the model on every mention (`cardLabel`).
4. Keep the template's own graph as `<id>_template.json`: its notes hold the download links step 1 reads. (`tools/api-to-ui` is for a card that has only an api.json.)
5. Add a library suite row, run it (`--only`), and **open the output** (look; listen to sound).
6. Write the caption only after that.
7. Run `npm run test:storyboard`.

A card that needs a new param type, a viewer or any `server/`/`client/` change stops at a working api.json plus a note in the report.

## 6. Fix what broke

- First, PROJECT-HISTORY: grep the card, the node and the error.
- Then the release's commits for the node (`gh api repos/comfyanonymous/ComfyUI/commits?path=<file>`).
- Re-run before believing a fix.
- A fix that fits the allowed list is made, and its row is rerun.
- A fix that needs an upstream change is described in the report:
  - add a `comfyui-waiting.json` entry once the upstream commit exists;
  - a hand patch to ComfyUI's own files is the owner's call (2026-12-14).

## 7. Put the machine back, and report (by 07:00)

- **If it was serving:**
  - `POST /admin/activate-workflow {workflowId: <main>}`, then `POST /admin/lanes {workflowId}` for each other lane.
  - Check that `GET /admin/lanes` lists the same workflows, idle.
- **If ComfyQ was down with `.serving` set:** set it back the way it was.
- **Write the report**, a page for the owner to open in a browser (asked on 2026-12-30: *"I would like the daily reports to be html they could include images, videos and other type of assets, they should tell what as been done, what needs to be answered and what is next"*):
  - `docs/reports/<date>-<name>.html`, copied from [reports/template.html](reports/template.html), styled by the [report.css](reports/report.css) beside it. Its parts, by their fixed ids, which later nights search: `done`, `questions` (each with what is recommended, and what happens without an answer), `next`, then `details` (`not-done`, `found`, `run`).
  - Its pictures and films go in `docs/reports/assets/<date>/`: a card's new result, a before and after of the regression, a screen that changed. They are published with the repository: our own test results only, nothing about a person; a picture under 500 KB, a film under 5 MB, at most 10 MB a report.
  - Then `node tools/reports/stamp.cjs`, after every change of a report (asked on 2026-12-31: *"I want their names timestaped to the laatest modifications and I want an index that references all those by newest first"*). It names the file after the time of its last change (`2026-12-31-2103-cards.html`), makes every link follow, and writes [reports/index.html](reports/index.html). `test:storyboard` fails while a report has no time in its name or is not in the index.
  - Look at the page once in a headless browser before the end: every picture and film loads.
  - The long account stays a dated PROJECT-HISTORY entry at the top (`## <date>: Nightly …`). It says what was found, what was updated, the comparison tallies per suite, what was looked at, what was built, what failed, and what waits for the owner.
  - If the version moved, change the number in CLAUDE.md (*Now*) and the versions in [context/comfyui.md](context/comfyui.md#now), and nothing more there: what the release changed goes in the PROJECT-HISTORY entry. A new card adds one to the counts in CLAUDE.md, and a line to [context/library.md](context/library.md#cards-that-need-more-than-comfyui) only if it needs a pack.
- Nothing is committed.
