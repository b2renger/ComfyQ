# Quality audit — cards that do the same job, given the same tests

The library has several cards for most jobs (eight that make a picture from words, six
that edit a picture by words, five upscalers…). The audit gives every card of a group the
**same input and the same request**, measures what can be measured, and lays the results
side by side on a **blind judging page** so the owner can decide which card earns its place.

| file | what it does |
|---|---|
| [define.py](define.py) | the groups, the tests, the prompts and the expected answers, in one place. Writes `../quality-audit.suite.csv` (the runs) and `tests.json` (what the scorer checks) |
| [make_inputs.py](make_inputs.py) | inputs that need a known answer: a cane chair keyed off its studio backdrop (the TRUE matte, holes of the caning included) and pasted onto two busy photos, in `<assets>/quality-audit/` |
| [measure.py](measure.py) | one number per question, from the outputs on disk (see its header for each measure) |
| [build_page.cjs](build_page.cjs) | the judging page, written into ComfyUI's output folder beside the results |

## The tests (first pass, 2026-12-01)

| group | cards | tests | measured |
|---|---|---|---|
| Text to picture | FLUX.2 Klein, FLUX.3 Klein distilled and fine, Qwen 2.1 and its fix, P-H3, Krea 2 Turbo, MOSS-Image (+ Ideogram 4 on text) | hands close-up; three apples / two pears / a mug / a pencil; a poster with three exact lines | Gemma 4 counts the objects and copies the text |
| Edit a picture by words | Bernini-R, FLUX.2 Klein, FLUX.3 Klein distilled and fine, P-H3, Qwen 2.1 | paint the chair's frame red; remove the crates from the scale model; the cat as a watercolour | Gemma says whether it was done; how much of the rest changed; layout kept (edge correlation) |
| Enlarge and restore a picture | KandinskySR, PiD, SeedVR2 4K, SeedVR2 7B, Qwen 2511 unblur | a 2048 px crop of the cat and of the scale model, shrunk 4× and JPEG-damaged | PSNR and SSIM against the sharp crop |
| Remove the background | RMBG 3.0, WeVisOne-VL | the chair on two busy backgrounds (true matte), the glass vase, the cat's fur | IoU and alpha error against the true matte |
| Restyle a video after a style picture | LTX 2.3 and 2.5 ReStyle, H3 Style Transfer, Wan ID-V2V (given the first frame restyled by FLUX.2 Klein ref) | crayon drawing on the short dancer clip; claymation on the long one | layout kept per frame, colours of the style picture, flicker against the source |
| Text to video | LTX 2.5, H3 turbo, H3 2K, FastH3, Pika H3 Flex | three shots with cuts asked at 2.0 and 3.5 s; a spoken line in front of a sign | detected cuts against the asked times; Gemma reads the sign; sound level |

Every card runs at its own defaults except the input, the prompt (the same content, written
the way that card's guide asks), a fixed seed and, for FastH3, the 16:9 shape the others use.
The suite never changes a card's timings (`keepRuntime` on every row); a card's `vramPeakGb` goes up if a run needs more.

## Running it

```bash
<python> -I tools/test-suite/quality-audit/make_inputs.py <assets folder>     # once per assets folder
python tools/test-suite/quality-audit/define.py .                             # after editing a test
node tools/test-suite/run-suite.cjs quality-audit --data-dir server/data/quality-audit
<python> -I tools/test-suite/quality-audit/measure.py . server/data/quality-audit/library-sweep-latest.json <assets folder> server/data/quality-audit/measurements.json
node tools/test-suite/quality-audit/build_page.cjs server/data/quality-audit/measurements.json <ComfyUI output folder>
```

`<python>` is ComfyUI's (`comfy_ui.python_executable`). The machine must be in admin mode,
as for any suite. About 1 h 50 min of GPU for the first pass.

## Judging

Open `<ComfyUI output folder>/quality-audit-<date>.html` in a browser on the machine. Each
test shows its input, what to look for and the cards as **A, B, C…** in a fixed shuffled
order. Pick the best, rate each card (good / ok / poor) and add a note, then **Reveal** to see
the card names, times, VRAM and the measured numbers with their ranking. Verdicts stay in the
browser; **Export verdicts** saves them as JSON with the real card names.

The numbers answer narrow questions (did it count right, did the rest of the picture move,
how close to the sharp original). Taste, believability and sound are the judge's.
