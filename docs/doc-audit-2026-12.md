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

## Progress

- 2026-12-22: inventory and plan (this file).
- 2026-12-22: **the checker**, [tools/doc-check/](../tools/doc-check/check.cjs). On the 62 markdown files it checked 246
  links, 67 repo paths, 45 routes (against the 128 the server mounts), 25 npm scripts and 24 flags, plus CLAUDE.md's
  library counts. Seven findings (rows 2 to 6), all fixed; now *All hold*. A fixture doc with one wrong claim of each
  kind made each kind fire before the run was believed; `check.test.cjs` keeps that (18 checks), and both run in
  `test:storyboard` and every night ([nightly-update.md](nightly-update.md), step 1). What it cannot see: whether a
  sentence about BEHAVIOUR is true. That is the reading pass, next: `CLAUDE.md` and `README.md`.
