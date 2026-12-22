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
| 1 | `docs/comfyui-idv2v.md`, `tools/maintenance/integrations/idv2v.md` | Say ID-V2V is "installed, working"; its card was deleted by the owner on 2026-12-11 (PROJECT-HISTORY 2026-12-11 b). | open |

## Progress

- 2026-12-22: inventory and plan (this file).
