# test-suite — the library, run on purpose

A **suite** is the library sweep run in a deliberate order with chosen inputs —
and, for `library`, the library's **showcase**: each run is an example of what
its card is uniquely good at, chosen from research into the model (model card,
paper, official prompting guide, ComfyUI template notes), with a `note` saying
what to look at. `seed_examples.cjs` turns the runs into the `examples` jobs, the
note becomes the example's caption ("What this example shows"), and each card on
the scheduling page offers **See an example**.

The plain sweep (**Run the whole library**) feeds every workflow the
[standard test files](standard/README.md) its card names and its own literal
prompt: that answers *does it run*, on any machine after a `git pull`, and nothing
else. A suite says, for every workflow, **what to ask it and
which earlier result to feed it**:

- a picture made from words becomes what an edit card edits, what a character
  sheet is drawn from, what the captioner reads, the face LivePortrait animates
  and the frame a video ends on — the pipeline a student would build;
- where a card's power only shows on a real or a damaged input — a restorer, a
  pose transfer, frame interpolation — it gets one: a real photo made noisy, a
  dancer's clip, two fast seconds of motion (`derive` from an asset);
- cards that do the same job get the **same inputs** (the two SeedVR2 image
  cards, the two video upscalers, SCAIL-2 and Wan Animate, LTX 2.5 depth and
  pose on the same dancer clip), so they compare;
- every prompt is written the way that model's makers document (Ideogram's JSON
  with a box per element, FLUX.3's long captions, H3's shot lists with sound,
  trigger words where an adapter needs one).

The results are published as the sweep report the admin panel's *Run the whole
library* card (Maintenance) shows, and [`seed_examples.cjs`](../maintenance/seed_examples.cjs) turns
them into the `examples` jobs students can browse in the **Examples** tab.

| file | what it is |
|---|---|
| [`library.suite.csv`](library.suite.csv) | every workflow in the library, in five stages with a showcase example each, then the comparisons and the options (rebuilt 2026-11-04 from per-family research). Since 2026-11-09 a batch table ([docs/batch-format.md](../../docs/batch-format.md)): open, edit, save and run it from the admin panel's **Batches** tab, nothing to upload. One row per run; its id is the card, or `card@variant`; the suite's own columns are `stage`, `caption` and `keepRuntime`; an input is `file:NAME`, with steps when it is prepared (`file:clip.mp4 \| frame(0) \| crop(0, 0.16, 1, 0.91)`), or `empty` to leave it empty on purpose. The JSON it replaced is in git history |
| `speciality-<key>.suite.csv` | one suite per field the school teaches (2026-11-16, made again on 2027-01-02 from source pictures of each field's own, which come with git): [scenography](speciality-scenography.suite.csv), [interior architecture](speciality-interior.suite.csv), [industrial design](speciality-industrial.suite.csv), [transportation design](speciality-transportation.suite.csv), [UX/UI design](speciality-uxui.suite.csv), [graphic and motion design](speciality-graphic-motion.suite.csv). Not every card, but the projects a student of that field would do: see *Speciality suites* below |
| [`standard/`](standard/README.md) | the standard test files: what every card is measured and swept on, made by machine, published with the repository. [`standard.test.cjs`](standard.test.cjs) holds the rule that every input of every card names one |
| [`standard.suite.csv`](standard.suite.csv) | the recipe of the standard files, not a test of the library: run it only to make them again (see [their page](standard/README.md)) |
| [`archive_report.cjs`](archive_report.cjs) | keeps a run's REPORT in the repo, not its media: `node tools/test-suite/archive_report.cjs` writes the library report and every speciality report to [`results/`](results/) as `<date>-<suite>.json` (settings, seeds, inputs, timings, VRAM, output sizes), absolute paths rewritten as `output/`, `input/`, `assets/`; it never overwrites an archive. The pictures, videos and 3D files stay on the drive (about 1 GB a full run) |
| [`to_table.cjs`](to_table.cjs) | writes a JSON suite as a table and proves the table reads back the same, run by run (`node tools/test-suite/to_table.cjs <name>`; refuses to overwrite a table) |
| [`run-suite.cjs`](run-suite.cjs) | runs a suite from the command line |
| [`suiteAssets.cjs`](suiteAssets.cjs) | lists every assets-folder file a suite names and which are missing, so `--check` and `--dry` can show them before the GPU is booked (tested by `suiteAssets.test.cjs`) |
| [`derive_input.py`](derive_input.py) | makes an input from an output or an asset: a frame, a crop, a hole, a circle, a paste-in, damage (blur, noise, JPEG), a trimmed / shrunk / muted clip |
| [`assets/tunnel_depth_loop.py`](assets/tunnel_depth_loop.py) | makes the perfectly seamless depth-pass loop the loop-restyle card reads as `asset:tunnel_depth_loop.mp4`. Run it with ComfyUI's python (it needs numpy and PyAV) and give it the output path: `<python> -I tools/test-suite/assets/tunnel_depth_loop.py <assets folder>/tunnel_depth_loop.mp4`, where `<python>` is `comfy_ui.python_executable` and the assets folder is `assets.dir` in config.json |

## Running it

```bash
node tools/test-suite/run-suite.cjs library --check          # validate against the library
node tools/test-suite/run-suite.cjs library --dry            # print every run and where each input comes from
node tools/test-suite/run-suite.cjs library                  # everything (about 6 h on a 5090: 163 runs; on 2026-12-11, 140 runs took 5 h 2 min)
node tools/test-suite/run-suite.cjs library --only a,b       # just these cards (with their variants), in suite order; a@v is one run; a name the suite does not have stops it
node tools/test-suite/run-suite.cjs library --from <id>      # resume: this run and every run after it, nothing earlier
node tools/test-suite/run-suite.cjs library --data-dir <dir> # an experiment: the report goes to <dir>
node tools/maintenance/seed_examples.cjs --replace           # then: the results become the examples
```

`--data-dir <dir>` writes the report (`library-sweep-latest.json` and the run's
`.jsonl`) into `<dir>` instead of `server/data`, so the published report — and
the examples `seed_examples.cjs` makes from it — stay as they were. It combines
with `--only` and `--from`. Inputs a run takes from an earlier result then come
from **`<dir>`'s own** last report, not the published one: in an empty folder a
run whose input comes from a bundle outside this run is skipped (or given its
`fallback`). Derived inputs go to `<dir>/suite-inputs/<sweep start time>/`,
beside the report.

It still calibrates: the `runtime.json` (timings and VRAM peak) of every bundle
it runs is rewritten, the one of this machine's graphics card and no other. A run marked `keepRuntime` leaves the timings as they were, but if
it needs more graphics memory than the card's figure, that figure (`vramPeakGb`) goes
up. To leave no trace, discard those changes afterwards
(`git checkout -- "workflows/*/*.runtime.json"`, which also discards any other
uncommitted `runtime.json` change). On a graphics card the library was never measured
on, the files are new and git leaves them: `git status --short workflows` lists them.

Since 2026-11-04 ComfyUI outlives the process that started it, so the ComfyUI
a suite starts is left running at the end and the next ComfyQ adopts it. A suite
groups the cards that need a speed-up switched off so ComfyUI restarts as rarely as possible.

While a suite runs in a terminal, the panel's ComfyQ knows it (`server/data/.sweep-running`):
it refuses to serve, sweep, calibrate, train, update, or run a script that writes into the
install. The other way round the terminal sees only a sweep, so do not start a
suite while the panel updates ComfyUI or trains a LoRA. A suite that was killed stops counting
after two minutes.

The machine must be in **admin mode** (not serving) — the same rule as the
panel's sweep, because a suite holds the GPU for hours and restarts ComfyUI
between workflows that need different performance flags. From the panel: Admin →
Maintenance → *Run the whole library* → **Run the test suite**, then **Start the
test suite** (it sends `POST /admin/library-sweep/run {"suite": "library"}`,
which needs the admin password if one is set).

It runs through `AdminCalibrator`, one workflow at a time, so each workflow's
`disabledPerfFlags` are masked and each run **is** a calibration: the `runtime.json`
of this graphics card gets the measured times and VRAM. On a graphics card larger than 32 GB, ComfyUI is held to
the memory of an RTX 5090 for the whole run ([why](../../docs/context/cards.md#calibration)). Suite settings are each card's defaults except
prompts, inputs, and choices that leave the job's cost about the same: an aspect
ratio, a width/height at about the same pixel count, a LoRA, colour-correction or
time-of-day choice, an optional input switched off. So those times describe the
job a student books. A run that changes the cost (a longer or shorter clip, more
or fewer pixels or steps, a lighter input than a student's) sets
`"keepRuntime": true`.

**Seeds: an example can be repeated exactly.** A seed set in this file is the seed
that runs. An exposed seed it does not set gets a fresh value, and the sweep report
and the example record it (the report marks it "calibration"). Seeds hidden in the
graph stay as they are, which is what a booking gets, so "Use these settings" on an
example gives back the same result. ComfyUI's cache cannot answer a repeat: every
run starts with a `/free`, which empties it. A plain sweep, with no suite, still
randomises every seed.

## Speciality suites

The library suite shows what each card is best at; a speciality suite shows the
cards on the projects of one field of study, so a scenography student opens a
model box lit for a cue and a UX student a paper wireframe turned into a screen.
Each is five or six short projects told in stages: a source picture of that field (a card model,
a sketch, a clay render, a phone snapshot; [standard files](standard/README.md)), then the
edits, the 3D model and the films made FROM it. The sources are made by `sources-<key>.suite.csv`.

- **They start from the committed files** (owner, 2027-01-01), so any machine can run
  them after a `git pull`: an input is a standard file or the result of a row above
  (`suitePlan.test.js`). At most two rows of a field start from words alone, where the
  card takes no file.
- **A row may take an earlier row's result** (`image: image_edit_flux2_klein_9b_image_edit@marker-sketch`,
  `#2` for its second output): the row it names must be above it, because a suite
  runs in the order written. The library suite does not chain, so each of its runs
  stands alone; a speciality is a chain on purpose.
- **Rows are `card@topic`**, so one card can appear twice, and **every row keeps the
  card's timings** (`keepRuntime`, checked by `suitePlan.test.js`): the library suite
  owns calibration. Only the graphics memory figure can go up.
- **Every row needs a caption**, written after looking at its result: each run becomes
  an example. Begin it with `DRAFT` until then (`suitePlan.test.js` fails on that word).
- **An option a row leaves empty takes the card's `warmupParams`**, the values a timed
  run uses, where a booking would leave it empty. Give the row its own words: the title
  of a show once came out with a second word, DAYS, that belonged to the measurement.
- **What the runs of 2027-01-02 taught**, before you write a row:
  - *From a sketch to a photo* (`image_qwen_image_2_1_control_canny` and `_depth`): at the trained strength, 1.0, a sketch stays a
    sketch and blank paper stays blank. Set `controlnet_strength_903` to 0.6 (0.75 for a stage seen in a photo), and describe what
    the drawing shows, with its numbers: two floors, six round windows, three sections.
  - **Look at a 3D model from four sides.** One that is right from the front had three wheels, or a folded tram, from behind. Full wheels
    come out better than spokes. Fine lettering is garbled by the image-to-3D cards: make the model without it, then paint it with
    `3d_ultratex_texture_3d_model`, from a picture whose label is narrower than half the object (each side is painted for itself,
    and wide labels meet and overlap).
  - **A film does what its words name**, also after *no* or *never*: say where the second hand is, not that it must not come near.
    Between two very different pictures `video_ltx2_5_flf2v` cross-fades; start from the last one and walk into it instead.
- **Run each into its own report**, never the library's:

```bash
node tools/test-suite/run-suite.cjs speciality-scenography --data-dir server/data/specialities/scenography
node tools/maintenance/seed_examples.cjs --speciality scenography --replace
```

- **The table decides what is shown, and in what order**: a run whose row is no longer in the table is left out, and a row run again keeps its place (`seed_examples.cjs`). A table that cannot be read whole stops the seeding, and no example is lost.

The examples are seeded BESIDE the cards' showcase (`created_by` = `speciality:<key>`),
and the showcase's own `--replace` never removes them. Students see them as
*Examples by speciality* on each card, their own field first, and alone in the
**Examples** tab, in the order of the suite, once they press their field there
(remembered in the browser).
The keys and labels are in [client/src/utils/specialities.js](../../client/src/utils/specialities.js).

**As a regression test.** The speciality seeds are pinned, so rerunning a suite
into a scratch `--data-dir` after a ComfyUI update and comparing it with the live
report shows what the update changed. [compare_runs.py](compare_runs.py) does that
on decoded content: pixels, frames and samples, never bytes, because an MP3 or an
EXR differs in bytes at every run. It reads archives in `results/` too. Run it with
ComfyUI's `python_embeded`: `python.exe -s tools/test-suite/compare_runs.py <old report> <new report>`.
It prints SAME, CHANGED (with the PSNR or the sample difference), NEW, GONE, FAIL
or MISSING per run. 3D results are compared by bytes only: render them and look.
The nightly routine ([docs/nightly-update.md](../../docs/nightly-update.md)) runs
it after every update.

## The file

```jsonc
{ "name": "library", "description": "…",
  "stages": [ { "name": "1 — Text to image", "runs": [
    { "workflow": "<bundle id>", "note": "why these inputs",
      "params": {
        "<param key>": "a literal",
        "<image key>": "asset:Woman.png",                     // a file in the assets dir
        "<image key>": "output:image_qwen_image_2_1_t2i",     // that run's first output of this kind
        "<image key>": "output:image_qwen_image_2_1_t2i#2",   // its second one
        "<image key>": { "from": "video_ltx2_5_t2v", "kind": "video",
                         "derive": [ { "op": "frame", "index": 0 } ] },
        "<video key>": { "from": "video_ltx2_5_t2v", "fallback": "asset:dancer.mp4" },
        "<image key>": { "from": "asset:Mariette1.jpg", "derive": [ { "op": "noise", "sigma": 8 }, { "op": "jpeg", "quality": 30 } ] },
        "<video key>": { "from": "asset:dancer.mp4", "derive": [ { "op": "trim", "start": 3, "duration": 2 }, { "op": "mute" } ] },
        "<image key>": null                                   // leave an optional input empty
      } } ] } ] }
```

- **Each bundle's main run appears once**, since the report is keyed by bundle id. A
  run with a `variant` is a further run of the same card, reported as
  `<bundle>@<variant>`. It keeps `runtime.json` as it was and is never seeded as an
  example. Stage 6 compares cards on one input, and stage 7 exercises options a
  default run never reaches.
- **Every run stands alone.** The library suite reads only from the assets folder,
  so `--only` gives the same result as a full run, whatever ran before. Results that
  feed other cards were frozen in `suite-inputs/` in the assets folder on 2026-11-06.
  A test fails if an `output:` input comes back. The sweep still understands
  `output:`, for a suite of your own.
- A run whose input cannot be found is **skipped with the reason**, never fed a
  random asset. `--check` (and `--dry`) list every asset the suite names that is
  missing, before the GPU is booked.
- `from` can name a bundle (its output) or `asset:<file>` (a file in the assets
  folder, sub-folders allowed); `ops` is accepted for `derive`.
- **Image** `derive` ops (`derive_input.py`, the result is a PNG): `frame {index}`,
  `crop {box: [x0,y0,x1,y1]}` (fractions), `flip`, `scale {factor}`,
  `blur {radius}`, `transparent {shape: ellipse|rect, box}` (how ComfyQ's mask
  painter marks *inpaint here* — `LoadImage`'s MASK is 1 − alpha),
  `circle {box, color, width}` (an outline, how Qwen-Image-Edit is shown *this
  thing*), `composite {overlay, box, key}` (paste a cut-out, its white background
  keyed out), `jpeg {quality}`, `noise {sigma, seed}`.
- **Video** `derive` ops (the result is an `.mp4`, audio trimmed with it):
  `trim {start, duration}`, `vscale {factor}` (applied in order, so a down-scale
  then an up-scale softens), `vblur {radius}`, `mute`, `encode {crf}` (16 clean,
  34–36 blocky). `--check` refuses a video derive into a picture input.
- Derived files go to `suite-inputs/<sweep start time>/<bundle>__<param>.png`
  (or `.mp4`) in the data dir, `server/data` or the `--data-dir` folder: for
  example `suite-inputs/2026-11-04T18-16-50-602Z/image_edit_flux2_klein_9b_image_edit__loadimage_image_76.png`.
- A mesh input takes a `.glb`/`.gltf`/`.obj` before a `.ply`: TripoSplat writes a
  splat `.ply` beside its mesh.
- `--check` refuses an unknown bundle or parameter key, a duplicate, a select value
  outside its options, and a reference to a bundle that runs later.

`validateSuite` and the resolver are pinned by
[`server/benchmark/suitePlan.test.js`](../../server/benchmark/suitePlan.test.js).
