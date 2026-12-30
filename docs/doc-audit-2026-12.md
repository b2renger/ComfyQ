# Documentation audit, December 2026

**Asked by the owner, 2026-12-22:** *"for the few next days audit and check what we have. I want you to update
the documentation throughout the whole project. Be sure that the documentation and code tell the same story and
are in sync."* Each finished part is committed and pushed (the owner, the same day).

This file is the audit's own record: what is checked, how, what was found and fixed. It is updated as the work
goes. When the audit ends, its summary goes to PROJECT-HISTORY and this file stays as the record.

## What counts

59 tracked markdown files (2.4 MB), plus the text inside the 110 bundles' `meta.json` (a card's description is
documentation a student reads), plus the comments that state a rule in the code.

**Living docs** must say what the code does now. They are audited and corrected.

| Group | Files |
|---|---|
| Core | `CLAUDE.md`, `README.md`, `client/README.md` |
| Formats and features | `docs/batch-format.md`, `docs/batch-feature-plan.md`, `docs/storyboard-format.md`, `docs/storyboard-smoke.md` |
| Running the machines | `docs/nightly-update.md`, `docs/forks.md`, `docs/cloning-the-drive.md`, `docs/roadmap.md`, `docs/machine-memory/*` |
| Tools | `tools/*/README.md`, `tools/maintenance/*.md`, `tools/maintenance/model-audit/{README,MODEL-AUDIT}.md`, `tools/maintenance/integrations/*` |
| The batch skill | `batch-skill/README.md`, `SKILL.md`, `reference/*.md` (`cards.md` is generated: checked by `test:storyboard`) |
| Cards | the `title`, `summary`, `description`, parameter labels and `promptGuides` of every `workflows/*/*.meta.json` |

**Dated records** say what was true on their date. They are not rewritten; one whose subject is gone gets a line
at its top saying so and pointing to what replaced it: `PROJECT-HISTORY.md`, `implementation_plan.md` (frozen),
`docs/review-2026-11-05.md`, `docs/worklist-2026-11-04.md`, `docs/showcase-research/*`,
`docs/showcase-feedback-2026-11-09.md`, `docs/workflow-assessment.md`, `docs/workflow-redundancy.md`,
`docs/card-names-proposal-2026-11-27.md` (waits for the owner), `tools/maintenance/model-audit/completeness-review.md`,
the batch skill's `examples/` and the storyboard fixtures (content, not claims).

## How

1. **A checker that runs every night** (`tools/doc-check/`), so the docs stay in step after this audit: every
   relative link and every repo path named in a living doc exists; every HTTP route a doc names is mounted; every
   npm script it names is in a `package.json`; every command-line flag it gives a tool is one the tool parses;
   every config key it names is in the schema; the counts `CLAUDE.md` and `README.md` give (bundles,
   experimental cards, examples) match the repo. A check that cannot run fails loudly.
2. **A reading pass, one doc at a time**: each claim against the code it describes. What changed is fixed in the
   doc; a claim the code contradicts because the CODE is wrong is listed below for the owner, not "fixed" in the doc.
3. **The cards**: each meta's text against its graph, its `runtime.json` (times, memory) and its licence.

## Order

1. The checker, and what it finds across every living doc.
2. `CLAUDE.md` and `README.md` (read most).
3. `docs/` (formats, running the machines).
4. `tools/` READMEs and the maintenance notes.
5. The batch skill and `client/README.md`.
6. The 110 cards' texts.

## Findings

| # | Where | What | State |
|---|---|---|---|
| 1 | `docs/comfyui-idv2v.md`, `tools/maintenance/integrations/idv2v.md` | Written on day one as "say ID-V2V is installed, working; its card was deleted". **Wrong:** only the hires card was deleted on 2026-12-11; *Test a restyle side by side · Wan 2.1 ID-V2V* is still served, and both notes already carry a dated line about the deletion. A claim noted before reading is a hypothesis. | withdrawn |
| 2 | `docs/forks.md:35` | Wrote the H3 Splat fork's build script as a ComfyQ path. Now a link to it in the fork, at the pinned commit. | fixed |
| 3 | `docs/machine-memory/comfyq-text-path-output-and-pixal3d.md:11`, `portable-no-drive-letters.md:19` | Three links written from the repo root, broken from their own folder. | fixed |
| 4 | `tools/maintenance/integrations/idv2v.md:23` | Linked `patches/comfyui-idv2v-pr15139.patch`, removed on 2026-11-06 (`0efab4b`). Now says so. | fixed |
| 5 | `tools/maintenance/integrations/idv2v.md:161` | The deleted hires bundle written as a repo path, in the sentence that says it was deleted. Now its id only. | fixed |
| 6 | `docs/mcp.md:17` (written the same day) | LlmOnLan's `docs/context/owui-contract.md` written as a ComfyQ path. Now a link to LlmOnLan. | fixed |
| 7 | `CLAUDE.md`, the `lora` pattern | Said `realtimeBus.js _buildParameterMap` builds the options; it moved to `server/workflows/parameterMap.js` on 2026-12-22 (the MCP work, which did not update the doc). | fixed |
| 8 | `CLAUDE.md`, Calibration | Named the assets folder by a drive letter (`D:\_assets`); the drive mounts under other letters. | fixed |
| 9 | `CLAUDE.md`, Prompt guides | "67 of 80 do as of 2026-11-05": 85 of 110 on 2026-12-23, the 25 without listed. | fixed |
| 10 | `README.md` | Three different library sizes: 104 (intro), 80, 109. Now one number, 110, in the intro, and `doc-check` checks it every night (a planted 111 made it fail). | fixed |
| 11 | `README.md`, `docs/cloning-the-drive.md` | The test suite "about 2½–3 hours for 80 bundles", "15 of the 80 runs" keepRuntime: the last full run (2026-12-11) was 140 runs, 5 h 2 min of generation; the suite has 156 runs, 16 main runs keepRuntime. | fixed |
| 12 | `README.md`, `docs/cloning-the-drive.md` | Node 24 as the master's version and `engines` without `^26`: the master runs Node 26 since 2026-11-12, all four `package.json` accept it. | fixed |
| 13 | `README.md`, Troubleshooting | "39 of the 95 bundles" name a calibration asset: 47 of 110. | fixed |
| 14 | `docs/batch-format.md` | The yes/no words lacked `on`/`off`; `composite` has two more options (`key`, `feather`); the model-load figures. | fixed |
| 15 | `docs/storyboard-format.md` | Model loads "5 to 55 s" (2026-11-04): up to 135 s, median 13 s; Sage is switched back on under *Manage ComfyUI → Startup options*, not "ComfyUI backend → Performance". | fixed |
| 16 | `client/README.md` | The file layout predated the composers, the viewers, the layer composer, the access gate and most utils. | fixed |
| 17 | `docs/roadmap.md` | Node 26 and the Discovery release still "next" (both done); the MCP server missing. | fixed |
| 18 | ★ `tools/maintenance/wipe_for_clone.cjs` (code) and `docs/cloning-the-drive.md` | The clone wipe kept only the files the LIBRARY report points at, so it would have deleted all 82 speciality results, and step 4 seeded only the showcase. The wipe now also keeps every speciality report's outputs (dry run: 305 files kept instead of 210), its reminder and step 4 name `seed_examples.cjs --speciality <key> --replace`. | fixed |
| 19 | 4 cards' descriptions | *Cut out a named thing from a picture · WeVisOne-VL 2B*, *Enlarge a picture 2× or 4×, in seconds · Kandinsky ImageSR 2.0*, *Enlarge a video twice, in one pass · RelayVSR* and *Enlarge a small video four times, in one pass · RelayVSR* still ended with "Experimental." after the owner validated them (2026-11-23, 2026-12-08). Removed. A mechanical scan of the 110 metas (title, summary, model, description present; the timings a text states against its `runtime.json`) found nothing else: the twelve timing phrases it flagged were clip lengths, the AI improver's extra time and sizes measured by hand, each read in context. | fixed |
| 20 | 38 cards' graphs (`*.api.json`) | ComfyUI's *Create Video* node gained an optional `chroma_subsampling` input (default `auto`); 38 of the 51 graphs that use it do not write it, so `api-to-ui --check` reports a round-trip difference on them (found on the MiniMax H3 loop restyle, 2026-12-23). No effect on a run: an omitted optional input takes its default. Left for the owner: write `"auto"` into the 38 graphs, or leave it. | open |

## Progress

- 2026-12-22: inventory and plan (this file).
- 2026-12-22: **the checker**, [tools/doc-check/](../tools/doc-check/check.cjs). On the 62 markdown files it checked 246
  links, 67 repo paths, 45 routes (against the 128 the server mounts), 25 npm scripts and 24 flags, plus CLAUDE.md's
  library counts. Seven findings (rows 2 to 6), all fixed; now *All hold*. A fixture doc with one wrong claim of each
  kind made each kind fire before the run was believed; `check.test.cjs` keeps that (18 checks), and both run in
  `test:storyboard` and every night ([nightly-update.md](nightly-update.md), step 1). What it cannot see: whether a
  sentence about BEHAVIOUR is true. That is the reading pass, next: `CLAUDE.md` and `README.md`.
- 2026-12-23: **the reading pass**, part 2. `CLAUDE.md` (How the machine runs, Key implementation patterns: each named file,
  function, constant, route and number looked up), `README.md` (whole), `client/README.md`, `docs/batch-format.md`,
  `docs/storyboard-format.md` (endpoints, run order, limits), `docs/roadmap.md`, `docs/cloning-the-drive.md`. Rows 7 to 18.
  Most claims held (the crash-loop breaker's 5 exits in 15 min, the beacon's 5 s and Discovery's 30 s / 2 min, the media
  kinds, the prompt box's 208/104 px, the layer picking's 12 px and 40 %, the upload limits, the retention times, the env
  vars stripped before ComfyUI starts, ...). Still to read: `docs/` (forks, nightly-update, machine-memory), `tools/`
  READMEs and the maintenance notes, the batch skill, then the cards.
- 2026-12-30: **finished**, inside the second round of [code-review-2026-12.md](code-review-2026-12.md). Each area's reviewer read the
  area's documents against its code: the forks, the nightly recipe, the machine notes, the `tools/` READMEs, the maintenance notes, the
  batch skill, and the texts of the 115 cards. `README.md` is rewritten for its users, with five guides beside it. This file stays as the record.
