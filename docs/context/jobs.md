# A job, from booking to result

Read before touching `server/queue/`, `server/executor/`, `server/media/`, `server/routes/uploads.js`, or the booking form's submit. The machine around it: [serving.md](serving.md).

## Booking

- **One way in.** The student page's socket and the MCP server both go through `bookJob` ([booking.js](../../server/queue/booking.js)), and a card's inputs through `buildParameterMap` ([parameterMap.js](../../server/workflows/parameterMap.js)). Change either there, never in a copy.
- **As soon as possible, or a time.** A booking with no time sends `scheduledTime: null`. Null or past means the earliest free place: `jobQueue.nextFreeSlot(now, durationMs, workflowId)`. A time in the future is checked with `findCollisions(…, workflowId)`. Both look only at the booked workflow's jobs, because lanes run in parallel. A time is a number, at most 24 h ahead.
- `findReady` orders by `scheduled_at`, then `created_at`. A batch or a storyboard starts after `latestActiveStart`, the latest start of every unfinished job.
- **The text shown for a job:** `pickHeadlinePrompt()` in [BookingDialog.jsx](../../client/src/components/BookingDialog.jsx) finds it at submit (a textarea first, never a negative one), and `getDisplayPrompt()` in [jobDisplay.js](../../client/src/utils/jobDisplay.js) finds it again for older jobs, whatever the field was called.
- **By design** (owner, 2026-12-23): every job reaches every student page, and any upload can be fetched by name. "A teacher can see everything."

## What goes in

- **Pictures are guarded in three layers** against running out of memory: the client refuses HEIC and pictures it cannot decode; [MediaCaptureField.jsx](../../client/src/components/capture/MediaCaptureField.jsx) says so in the form; [uploads.js](../../server/routes/uploads.js) refuses HEIC, a picture that does not fit 2048×2048 (a card whose picture field says `maxInputHeight` takes a page of up to 2048 wide and 8192 tall: only *Present an interface in a phone, a laptop or a browser*, which loads no model; the server reads that from its own copy of the card, and booking such a page on another card is refused), and an animated GIF, PNG or WebP whose frames together outweigh one. A picture is told by its first bytes as well as its name. The client fits a card with no `maxInputEdge` into 1920×1080.
- **Empty optional pictures.** ComfyUI checks every `LoadImage` of a prompt, even one only a switched-off branch reads, so [optionalMedia.js](../../server/workers/optionalMedia.js) fills an empty one with a fixed 64×64 black `comfyq_placeholder.png`. A `whenEmpty: "unlink"` slot is taken out of the graph instead, with its `unlinkWith` nodes. How a card uses this: [cards.md](cards.md#optional-pictures).
- **Uploads stay.** They go to `<comfy>/input/comfyq_session__*`, and the file name is stored in the job, so *Use these settings* binds it again without a new upload, through `GET /input-media/:filename` (names starting with `comfyq_` only, inside the input folder).
- **What is swept** ([inputUploader.js](../../server/workers/inputUploader.js), `sweepStale()`): `comfyq__` files after `queue.inputRetentionMinutes` (30), `comfyq_chain__` files (a storyboard's frames) after 24 h. Never `comfyq_session__` files nor the placeholder.

## What comes out

- **No list of node types.** [mediaTypes.js](../../server/media/mediaTypes.js) tells a file by its extension (`KIND_BY_EXT`); anything unknown is `binary`, a download. A new format needs no change to be collected, but shows in a viewer only once its extension is there (`.tif`, `.avif` and `.exr` are downloads today).
- **[outputCollector.js](../../server/executor/outputCollector.js)** takes what ComfyUI reports, and:
  - a file named only by an absolute path in any output key (`_collectMediaPaths`), when it lies under the output or temp folder and was **written during this run**. Before that rule a captioner echoing another job's path "produced" that picture, and deleting the job deleted it;
  - text (`_collectText`), sent inline as `kind: 'text'`. Beside a media output, text with no space in it is dropped as plumbing (`_keepResultText`), so a node that answers with one word next to a picture never reaches the student. When text is all the run made, it is kept;
  - never `type: 'input'` records, nor the same file twice.
- Everything that reads or deletes a job's files afterwards goes through `findOutputFile`: the output folder, the temp folders, never outside them.
- Save nodes write in subfolders: [jobExecutor.js](../../server/executor/jobExecutor.js) folds the subfolder into `filename`, so `/images/:filename(*)` serves it.
- `.svg` is a kind of its own, never fed to a LoadImage, drawn in an `<img>` on white, and served with a no-script policy; every file goes out `nosniff` (`safeFileHeaders`).
- ★ **A new kind of media is finished when every place that lists media knows it.** Search for the literal list. A filter matches on the extension when the type has no MIME family.

## Deleting

- **A job's ingredients** (`GET /jobs/:id/ingredients.zip`, [ingredientsStore.js](../../server/storage/ingredientsStore.js)): the files that went in, `settings.json`, and a `README.txt` that fills the form in. ★ `settings.json` has the keys of the graph (`size_13`), which no form shows: what a person copies is the README's list, by the labels of the card. An example has no snapshot, so its zip is made when it is asked for, from the files still in ComfyUI's `input/`. The student page offers it for every job; Discovery's Gallery for the examples only, and its window may load that one address besides the media (`mediaAllowed()` in [main.js](../../desktop/main.js)).
- Deleting a job removes its results, its ingredients (copies of the uploads) and its chained frames, through `jobCleanup.removeJobArtifacts`. Check whether a job's inputs are shared before deleting them.
- A running job is cut first (`JobExecutor.cutJob`): ComfyQ interrupts the prompt, waits until ComfyUI lets go of it (30 s at most), then removes what it wrote.
- Cleaning outputs or history removes the showcase too: decided by the owner, no exemption.

## When it fails

`humanizeFailure(message, nodeType)` in [errorMessages.js](../../server/executor/errorMessages.js) turns known errors into words a student can act on, and **passes everything else through unchanged**. Add a case there, never where it is called, and keep its condition tight: out of memory on a face node is not a missing face. The raw error goes into the job's event log (`job_events`).
