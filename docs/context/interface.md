# The pages

Read before touching `client/src/`. After a change to a page, a form or the admin panel: `npm run test:ui`. The fields of the booking form: [cards.md](cards.md#fields).

## No secure context

The pages are plain HTTP on the network, so anything behind `window.isSecureContext` is missing there. Copy with `copyToClipboard()` ([clipboard.js](../../client/src/utils/clipboard.js)), never `navigator.clipboard` directly. No webcam: pictures and videos are uploaded as files, and a phone's file picker still offers to take a photo.

In development Vite serves the page and passes the rest on: a new top-level route needs its line in the proxy list of [vite.config.js](../../client/vite.config.js).

## Colours

The theme is a class on `<html>` over the tokens of [index.css](../../client/src/index.css). ★ `--color-white` is mapped to the text colour so old `text-white` stays readable in light mode; on a solid accent (`bg-primary`, `bg-danger`) that is dark on dark: use `text-on-primary` / `bg-on-primary` there. New surfaces use `bg-background`, `bg-surface`, `text-foreground`, `text-muted`.

## Open in ComfyUI

The admin's button hands a card's editable graph to ComfyUI ([useComfyOpener.js](../../client/src/hooks/useComfyOpener.js)). ComfyUI has no address that opens a workflow, so ComfyQ installs a small extension in it ([opener/](../../server/comfyui/opener/), by [openerExtension.js](../../server/comfyui/openerExtension.js), its file named after `OPENER_VERSION` so that a change is a new address).

- `POST /admin/workflows/:id/open-in-comfyui` saves the template as `<id>_template.json` in ComfyUI's own workflows and makes sure the extension is loaded, restarting ComfyUI once if needed; the tab opens `?comfyq_open=<id>_template`.
- It writes over `<id>_template.json` each time, and never touches an admin's own `<id>.json`. To keep an edit, export it back into the bundle.
- A ComfyUI ComfyQ cannot restart: it opens, and the admin picks the workflow in its sidebar. No template: the file is downloaded.

## Results

One reading of a job for every place that draws it: `readResult(job, resultViewer)` in [jobDisplay.js](../../client/src/utils/jobDisplay.js) says what kind of result it is and which file is the main one, by the kind first (a film before its plate, a 3D model before its maps, a picture before a mask), then by the name (`basecolor` first). A new kind of result is a line there, with its test, then a case in the two components:

- **[ResultView.jsx](../../client/src/components/ResultView.jsx)**, large: the result window of the page ([ImageLightbox.jsx](../../client/src/components/ImageLightbox.jsx) adds the words and the downloads) and the large view of Discovery.
- **[ResultTile.jsx](../../client/src/components/ResultTile.jsx)**, small: every job card, the examples (what went in, an arrow, what came out) and Discovery. Whole, never cropped (owner, 2027-01-02): a poster, a screen and a square stand side by side. A thumbnail of one file is [MediaPreview.jsx](../../client/src/components/ui/MediaPreview.jsx).
- **Transparent and dark results.** `Whole` ([Whole.jsx](../../client/src/components/ui/Whole.jsx)) puts a light checkerboard under what is transparent, a dark one when the marks themselves are light ([pixels.js](../../client/src/utils/pixels.js)), white under an SVG, and a hairline around it all. ★ What stays black in the light theme (the frame of a film, the full-size inspector) has the class `on-black`: without it its buttons are black on black.
- **Layers** open on *All the layers*, the picture they make together ([Layers.jsx](../../client/src/components/ui/Layers.jsx)): the front one alone is often almost empty. In a tile they stand apart, and come together under the pointer: together they look like the picture that went in, and the tile would say nothing.
- **3D.** A mesh ([ModelViewer.jsx](../../client/src/components/ui/ModelViewer.jsx)) draws only when something changed; a splat ([SplatViewer.jsx](../../client/src/components/ui/SplatViewer.jsx)) needs a loop, which sleeps in a tile. Both frame the thing with [modelFrame.js](../../client/src/utils/modelFrame.js), and light and ground are those of the stills ([example_stills.cjs](../../tools/maintenance/example_stills.cjs)): change them together. ★ A browser keeps about 16 WebGL contexts and kills the oldest without a word, so a grid has at most eight viewers alive ([viewerSlots.js](../../client/src/utils/viewerSlots.js)), loaded one after another, on the screen only; the others show their still or the last picture of themselves and come alive under the pointer. ★ `dispose()` does not give a context back: `forceContextLoss()` does.
- **Films** in a tile show the fullest of five moments ([filmStill.js](../../client/src/utils/filmStill.js)), since the first frame of an animation is often empty, and play under the pointer; with `play`, by themselves while they are on the screen.
- Several pictures, large: [ImageGallery.jsx](../../client/src/components/ui/ImageGallery.jsx). A splat and a mesh: a switch between the two 3D viewers.
- **Arrange layers** ([LayerComposer.jsx](../../client/src/components/LayerComposer.jsx), geometry in [layerCompose.js](../../client/src/utils/layerCompose.js)). ★ A click picks a visible pixel within 12 px, or the opaque box of an element that covers under 40% of the picture: a click between letters picks the title, not what is behind it.
- *Examples by speciality*: [specialities.js](../../client/src/utils/specialities.js). A tab of the timeline; an example's job has `created_by = speciality:<id>`, and its caption in `batch_label`. *Benchmark* holds those of no speciality.
- A prompt in a tile, a card or a line of a list goes through `inWords()` ([jobDisplay.js](../../client/src/utils/jobDisplay.js)): `<image2>` reads "picture 2", and a caption in JSON its first sentence. The result window shows it as it was typed.
- **Discovery's Gallery** ([gallery.js](../../desktop/renderer/gallery.js), a plain script, no React) draws each job with these same components, through `window.ComfyQView` (`draw`, `clear`, `onDownload`): change one and the Gallery changes with it. It redraws only when the job or the theme did, and clears a tile that leaves the page. The cards of *Machines and workflows* and *More information* draw their example the same way (`exampleJob()` in [renderer.js](../../desktop/renderer/renderer.js)); `flowHtml()` is for a card without an example.
  - ★ An example is called by the first clause of its caption, cut at the first full stop or colon followed by a space: write it so that it stands alone ("The poster in six layers: the word, the triangle").
- **The person's name** is `comfyq_username` in the page's localStorage ([UsernameModal.jsx](../../client/src/components/UsernameModal.jsx)). Discovery writes it there as the page arrives, before the page's script reads it, and takes over one typed in the page (`lookAtName()` in [main.js](../../desktop/main.js)): rename the key, or change the two refused names, in both.

### The same components in Discovery

`npm --prefix client run build:discovery` builds [view.jsx](../../client/src/discovery/view.jsx) into one classic script, `desktop/renderer/viewer/view.js` (not committed): `window.ComfyQView.draw(el, { job, compact, theme, play })`, `clear(el)`, `onDownload(fn)`; the head of the file says what each takes. Each tile is a shadow root with the page's own styles, so neither page's CSS reaches the other.

- What opens above everything goes through [Overlay.jsx](../../client/src/components/ui/Overlay.jsx): in the page a portal, in Discovery a `<dialog>` of its own, or an open dialog of Discovery would cover it. A `position: fixed` written elsewhere breaks there.
- A download goes through [saveFile.js](../../client/src/utils/saveFile.js), which Discovery takes over.
- ★ Its page is a file with a strict policy. The components need `connect-src http: blob: data:` (models, the textures inside them, the splat viewer's WebAssembly), `img-src http: blob: data:` (film stills, last pictures of a 3D model, pictures given as data), `media-src http:`, workers from `blob:` (the splats' sorting), and `Access-Control-Allow-Origin` on the files of the machines. If the page ever gets a `script-src`, it must add `'wasm-unsafe-eval'`, and `worker-src blob:`. Nothing else, and no address but the files of the jobs.
- It weighs 5.8 MB, 2 MB with gzip, read from the disk. 4.9 MB is the splat viewer: its library holds the same 2 MB of WebAssembly twice, for itself and for its worker. three.js is in it once.

## The booking form's checklist

[Ingredients.jsx](../../client/src/components/Ingredients.jsx): what a card needs, does and gives ([cards.md](cards.md#words-on-a-card)), open on the cards whose meta says what ComfyQ does (`ingredients.does`: Code2Video, Stem Fission), folded to one line on the others. A line ticks when its field holds a file or a person's own words; a box that still holds the card's example says so and is not ticked. A click goes to the field (`data-param`, `focusParam`), never to the button that takes its file away (`data-removes`).

★ One list says what is missing, `missingFields()` in [ingredients.js](../../client/src/utils/ingredients.js): the checklist, the button (*Still needed: a clip*) and the check before the upload read it. The button stays enabled, and pressing it goes to the first missing field.

## Text boxes

A prompt box remembers the height a student drags it to (`comfyq.promptBoxHeight.…`, per browser). Keep `transition-colors` on it, not `transition-all`: animating the height makes the drag lag.

## Rules learned here

- ★ Never declare a component inside a render: React rebuilds the DOM node and kills whatever the person was doing.
- ★ A feature that is built, routed and tested is not shipped until something on the page calls it.
- ★ A race is not tested by a fast machine: slow the CPU down. A check that does not scroll to its target measures the window.
- A field that looks governed by a shared Save button must be, or must not sit in that card. A card that shows nothing while it loads reads as never built.
- Where a feature goes is settled by where someone reaches for it. A failure is reported where the person is looking.
- Check "replaced", not "changed", before undoing anything on someone's screen, and stop when they act.
- A control that looks continuous but works in steps shows its steps.
- "Unchanged", for a file another program saves again, is a comparison of graphs, not of bytes.
