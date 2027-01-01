# Making or changing a card

Read before touching anything in `workflows/`, the fields of a booking form, a calibration or a test-suite row. What is in the library today, and what each card needs: [library.md](library.md). The files of a bundle, one by one: [development.md](../development.md#workflow-folder-layout). The schema, with a comment on each field: [schemas.js](../../server/config/schemas.js).

## The recipe for a new card

1. Download the weights; give every model its source with [tools/model-provenance](../../tools/model-provenance/README.md) (`url`, `source` or `auto`). Never write a direct `url` by hand. ★ A link that answers is not a link that is right.
2. Convert with [tools/ui-to-api/convert.mjs](../../tools/ui-to-api/convert.mjs) (ComfyUI's own `graphToPrompt`), never by hand. Keep only the final outputs, and rewire a preview that sits in the path. Check the fields against `/object_info`.
3. Write the meta: `"experimental": true`, title, summary, description, `ingredients` when the fields do not say it well enough (below), `warmupParams` (a standard test file for each input: see Calibration).
4. Add a library suite row and run it. That is also its calibration.
5. **Open the output.** A black picture reports success; `tools/maintenance/output_stats.py` finds the black, flat and silent ones, and nothing else. Write the caption only after looking, and listening.
6. `npm run test:storyboard`.

`experimental` is a label: the card calibrates and serves like any other. **Validate** in the admin library clears it and writes the meta, so the owner's sign-off is committed. A new local template from a ComfyUI release goes the same way at night: [nightly-update.md](../nightly-update.md).

## Files

- **API format only** for what runs. Two files always: `<id>.api.json`, and `<id>_template.json`, the editable graph whose notes hold the download links (or, for a card that has only an api.json, one made by [tools/api-to-ui](../../tools/api-to-ui/README.md)). `test:storyboard` fails otherwise.
- The template is never read to run or to find fields: it is for *Open in ComfyUI* and the prune scan.
- The admin's metadata editor and **Validate** write `<id>.meta.json` itself (`PUT /admin/workflows/:id/meta`, `PUT /admin/workflows/:id/experimental`). An optional `<id>.config.meta.json` is still merged, though nothing writes one.
- `workflows/_candidate_workflows/` is the owner's staging: leave it alone.

## Words on a card

- `title` and `summary` are plain words, `name` is the model, `description` is technical. Student pages and Discovery lead with the title, the admin panel with the name.
- ★ **Wherever a card is named, its model is named too** (owner): `cardLabel()` ([cardLabel.js](../../client/src/utils/cardLabel.js)) gives "Title · Model"; a card text or caption that points at another card gives its model in brackets.
- ★ A caption is a claim about the result. A vendor's claim is a hypothesis here.
- A non-commercial or territorial licence is no reason to hold a card back (owner): its text names the licence.
- `promptGuides: [{ label, url, tip? }]` shows the maker's prompting guide on the card and at the top of the booking form. Open each URL before writing it.
- **What a person must bring** is the checklist at the top of the booking form (*You give*, *ComfyQ does*, *You get*), the line under the card's summary, and what Discovery shows. [cardIngredients.js](../../server/workflows/cardIngredients.js) works it out from the fields: the files, the prompt, the texts marked `required`. The meta's `ingredients` says it better, and every Code2Video card has it: `{ "needs": { "<param key>": { "label", "hint"?, "required"?, "kind"?: "table" } }, "does", "gets": [{ "kind", "label" }] }`.
  - `needs` is then the whole list: what to bring or write, plus the optional things that change the result a lot. Never a setting with a good default. A label reads alone and inside a sentence (*A clip where someone speaks*); a text with a form of its own has a one-line example in its hint.
  - `required` follows the field. Write `false` only for the main text of a card that runs well without it (the title of a chart).
  - `test:storyboard` fails on a key that is no field of the card, and on a field the booking waits for that the list leaves out.

## Fields

The form is one component, [DynamicParamFields.jsx](../../client/src/components/DynamicParamFields.jsx), used by the booking form and by the admin's preview. **A new type** is added there once, in the enum of [schemas.js](../../server/config/schemas.js), and in `PARAM_TYPES` of [WorkflowMetaEditor.jsx](../../client/src/components/admin/WorkflowMetaEditor.jsx), which is a copy.

| In the meta | What it does |
|---|---|
| `disabledWhen: { param, equals }` | greys a field while another holds a value; it is still sent, and the graph's switch ignores it. It survives the editor, which cannot change it |
| `whenEmpty: "unlink"`, `unlinkWith: [node]` | takes an empty picture's loader, and the nodes named with it, out of the graph |
| `whenEmptySet` | sets other fields when this one is empty: an optional input that must change the graph uses this, not a visible toggle |
| `type: "lora"`, `optionsFilter`, `optionsDir` | a menu built at booking time from the files on the disk ([modelOptions.js](../../server/workflows/modelOptions.js)), kept to a prefix such as `krea2_`. `noneLabel` adds "none" |
| `maxInputHeight` (image fields) | lets a long page through: up to this tall (8192 at most), its width still inside `maxInputEdge`. Every other card stops at 2048. Only for a card with no model, because ComfyUI unpacks the picture whole; [uploadBox.test.mjs](../../client/src/components/capture/uploadBox.test.mjs) refuses it elsewhere. It survives the editor, which cannot change it |
| `type: "mask"` | paint on a picture; see below |
| `type: "keyframes"` | the keyframe studio; its value is the text our ComfyUI-Face-Keyframes node reads |
| `guidePreview: { node, output, fps, background }` | a "Preview the face guide" button: `POST /preview/guide` runs the card's own graph cut at that node, on an idle lane only; the files go after an hour |
| `textDraft: { node, fillParam, label }` | a button that fills a text field from the card's graph (`POST /preview/text`) |
| `resultViewer: "layers"` | *Arrange layers* on a card whose results are RGBA layers, the first in front |
| `hiddenOutputNodes` | drops everything a node reports, for a preview that cannot be switched off |
| `requirements.disabledPerfFlags` | speed-ups that blacken this card: [serving.md](serving.md#comfyui-outlives-comfyq-on-purpose) |

- **Masks.** The painted area is transparent in one RGBA file, and ComfyUI's `LoadImage` gives `MASK = 1 − alpha`: white means repaint. ★ A canvas cannot write that file (an alpha of 0 loses the colour), so [maskPng.js](../../client/src/components/capture/maskPng.js) writes the PNG from bytes, and [its server half](../../server/media/maskPng.js) takes it apart. A new place that lists media types must know `mask` behaves as `image`.
- **Keyframes.** ★ The node is the authority: [faceKeyframes](../../client/src/utils/faceKeyframes/index.js) copies its parser and is tested against curves the node made (`spec.js`, written by the pack's `export_spec.py`). Change the node first.
- **Ideogram and MOSS captions:** [ideogramCaption.js](../../client/src/utils/ideogramCaption.js) recovers a pasted JSON (`recoverJson`) and keeps it only if it is a caption.

### Optional pictures

`required: false`, on a picture or a mask only: nothing neutral exists for a video or a sound. ★ **The graph must guarantee the placeholder is never used:** every node that reads the picture sits behind a switch or a `bypass` driven by the same control. When in doubt, use `whenEmpty: "unlink"`. `isMediaNeeded()` decides what the form asks for.

## Rules learned on graphs

- An api literal is what every unattended run uses: keep it equal to the card's default.
- When two nodes must agree, show one control and link the other. When one control feeds several fields, the mapping is in the meta.
- A mandatory trigger word goes in the graph, not in a default prompt.
- Several outputs of one card are told apart by how they look, never by position: ComfyUI's order of save nodes changes when it restarts.
- A PreviewImage can be in the path: prune by graph, not by class name. Keep whatever reports a count when a node can silently return nothing.
- A model's training resolution is not the size to feed its reference: when the output looks like the training data, the input is too thin. An author's "recommended checkpoint" is meant for the base they trained on; ours are int8-convrot repacks.
- When a model copies its reference, compare the reference with the vendor's example before touching a setting.
- A control read frame for frame and written at a fixed rate changes the clip's speed: compare frame rate and cut times with the source.
- An ingredient recorded for a field with several parts records the whole value.

## Calibration

[benchmarkService.js](../../server/benchmark/benchmarkService.js) runs the card **once** after a `/free`, and splits the run at the first sampler step: before it `modelLoadSec`, after it `warmDurationSec` (also `estimatedDurationSec`, what the timeline uses), the whole `coldDurationSec`. It also writes the memory figures, `vramPeakGb` first, into the file of the graphics card it ran on. The gauge button goes through [adminCalibrator.js](../../server/benchmark/adminCalibrator.js).

- ★ **One file for each graphics card**, `<id>.<gpu>.runtime.json` ([runtimes.js](../../server/workflows/runtimes.js)): a machine writes its own and never another's, and git carries them between machines. The registry picks for every reader: the **time** is this graphics card's own, or the newest there is; the **memory** is the highest of them all on today's graph, because lane admission rests on it. The admin's card lists every one, this machine's first. `otherInputs: true` marks a time taken before the standard test files, on other ones: the next calibration on that graphics card takes the mark away.
- ★ **Never add a second, "warm" run.** ComfyUI returns its cached result in a second, and a 25 s job was recorded as 1 s. Every seed is drawn again for the same reason.
- ★ **The warm-up runs the card's default job, on an input of realistic size.** `warmupParams` names one of [the standard test files](../../tools/test-suite/standard/README.md) for every picture, film, sound or 3D model the card takes, as `asset:standard/<file>`, or `null` for an optional slot the default job leaves empty. They come with git, so every machine measures the same job. [standard.test.cjs](../../tools/test-suite/standard.test.cjs) fails on a card that names none: it would get whatever file the machine has, and its figure could not be repeated (`pickedInputs` in its `runtime.json` then says which one, and the admin's card shows it). When no standard file suits a new card, add one, made the way that page says. **A named file that is missing stops the run**, and a sweep skips the card. Before trusting a figure, open the output.
- ★ **On a graphics card larger than 32 GB, a card is measured with a 5090's room** (30.3 GB, `gaugeReserveGb` in [launchSettings.js](../../server/workers/launchSettings.js)). ComfyUI keeps models loaded while there is room, so the same job, at the same speed, peaked at 45.5 GB on a 96 GB card and 29.7 GB on a 5090, and the peak decides what the smaller machines may serve. The admin gauge and a sweep restart ComfyUI with that reserve by themselves; the next launch for anything else gives the whole card back. A ComfyUI that serves, or that somebody started without the reserve, is refused, and one working on a job from its own page is not restarted.
- A graphics card's peak **only goes up** while the graph is the same (`keepHighestVram`); a changed graph starts again. `vramLastPeakGb` is what the last run used.
- The split assumes the first progress event is the first sampler step. A node whose bar counts tiles or frames (PiD's) bills its first unit as model load: measure those by hand.
- A run at other settings, a comparison or a hand-measured card keeps the timings (`keepRuntime`) and can only raise the peak (`raiseVram`). On a graphics card with no time yet, a sweep leaves none after such a run, nor for a card timed by hand elsewhere (PiD): only the memory, when it is more than was known. Press **Calibrate** on the card to have a time.
- `AdminCalibrator` reads the paths from `configManager` at every use. Do not bring back a snapshot in its constructor: it ignored a path the admin had just saved.
- The assets folder is `config.assets.dir` (`_assets` on the drive). No gauge needs it. The showcase (`library.suite.csv`), the speciality suites and batches do, and it is not in git: `node tools/test-suite/run-suite.cjs library --check` lists what a drive lacks.

## Test suites

How to run one, the showcase, the speciality suites and the regression test: [tools/test-suite](../../tools/test-suite/README.md). What bites:

- An input neither the row nor `warmupParams` names gets a stand-in, optional or not: write `empty` in the row.
- A speciality suite runs with `--data-dir server/data/specialities/<key>`; run-suite refuses without it. `--only` there takes run ids (`card@topic`).
- ⚠ **Open defect:** a published report keeps any old row the new run did not plan, even after a full run, unless its card was deleted (`LibrarySweep._merged`). A suite row whose id changes stays, and becomes an example. Take the stale row out by hand.
- Quality audit, where cards that do the same job get the same tests: [quality-audit](../../tools/test-suite/quality-audit/README.md). ★ A measure that ranks must be checked by eye against what it claims to rank: "layout kept" put first the card that barely restyled.
