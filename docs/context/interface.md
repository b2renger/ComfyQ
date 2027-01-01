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

- Several pictures: [ImageGallery.jsx](../../client/src/components/ui/ImageGallery.jsx). A splat and a mesh: a switch between the two 3D viewers.
- **Arrange layers** ([LayerComposer.jsx](../../client/src/components/LayerComposer.jsx), geometry in [layerCompose.js](../../client/src/utils/layerCompose.js)). ★ A click picks a visible pixel within 12 px, or the opaque box of an element that covers under 40% of the picture: a click between letters picks the title, not what is behind it.
- *Examples by speciality*: [specialities.js](../../client/src/utils/specialities.js). A tab of the timeline; an example's job has `created_by = speciality:<id>`, and its caption in `batch_label`.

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
