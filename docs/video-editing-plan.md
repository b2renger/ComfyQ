# Precise video editing, and good restyles: what to build

**Status: agreed by the owner on 2027-01-02 ("yes to all": the five steps in this order, the two downloads, the public node pack if it is better than ComfyUI's own nodes, no new card on MiniMax H3). Steps 2 to 5 are done: five cards and the node pack, on 2 January, validated by the owner the same day. Step 1 is written and partly tried; no default has changed.** What each step taught: [PROJECT-HISTORY](../PROJECT-HISTORY.md), 2027-01-02. First written after a quick read; the order and the five steps
below come from the full study of the same evening: [what FreeDirector does, and what it gives our cards](reports/2027-01-01-2335-freedirector.html).

The owner, 2027-01-01: "I am interested in having precise video editing workflows inside comfyQ", and "we are struggling with a good
video edit model at speed. We need precise edits and we need good restyles." Two projects were read for it, without running them:
[FreeVideo](https://github.com/FlashML-org/FreeVideo) (24e0e4e) and
[FreeDirector](https://github.com/FlashML-org/FreeDirector) (fe05fc6).

## What the cards do today

Seconds on the RTX PRO 6000, models already loaded (`*.rtx-pro-6000.runtime.json`).

| To do | Card | Time | What is wrong |
|---|---|---|---|
| Change one thing | *Change one thing in a video* · Bernini-R | 203 s (832 × 480, 125 frames) | The edit is right and the city behind stays, a little softer (36 dB); **the face is drawn again**: other eyes, another mouth. Slow, and the clip stays small |
| Put an outfit on someone | *Copy an outfit onto a video* · Bernini-R | 575 s | The same, and slow |
| Replace a person | *Replace a person in a video with someone from a picture* · MiniMax H3 | 60 s | Good up to 5 seconds of film |
| Edit in words, with sound | *Edit a video, sound and all* · MiniMax H3 | 380 s | Slow: its four-step mode is off |
| Restyle from a picture | *Repaint a video after a style picture* · LTX 2.3, and *sharper* · LTX 2.5 | 22 s, 64 s | They copy what is in the style picture, not only its style: a paper border, a pair of glasses |
| Restyle from a picture | *Restyle a video from a style picture* · MiniMax H3 | 174 s | Slow |
| Restyle over the shapes | *Redraw a video over its outlines* · MiniMax H3; *Restyle a video, keep its layout* · LTX 2.5 | 148 s, 110 s | The style is in the words alone, unless one brings a first picture already repainted |
| Restyle over the depth, or the moves | *Restyle a video, keep its shapes*, *Copy someone's moves onto anyone* · MiniMax H3 | 176 s, 226 s | Slow: their four-step mode is off, as on the outlines card |

★ **No card where a model edits a film puts the original pixels back.** Measured on the dancer whose hoodie goes from orange to red
(Bernini-R, 1 January): the model changes the hoodie and nothing else one would notice at a glance. Enlarged, his eyes and his
mouth are those of someone else, and the city has lost its finest detail. The model understands the edit; what is missing is to keep its work where
the edit is, and the original film everywhere else.

## What FreeDirector teaches

It is not a better video model. It is a way of working around a general one: find the thing, **reuse the film's own pixels first**, draw only what is missing, lay the result
over the original, put the sound back. To change a colour it does not begin with its video model at all: it tints the surface, with its own folds and light.

Its program is not for us (Linux, weights loaded uncompressed: 92 GB free on one card; its model is a MiniMax H3). Its method is: ComfyUI 0.50.0 already finds a thing by
its name (`nodes_sam3.py`), lays one film over another with a mask (`ImageCompositeMasked`), and holds a part still while H3 draws (`SetLatentNoiseMask`, or the unused
`mask` and `source_video` of `MiniMaxH3FunControlNetApply`).

## Five steps, in this order

What became of them, with the seconds measured on the RTX PRO 6000 (models loaded):

| Step | Result | Seconds |
|---|---|---|
| 1. Settings | seven variants written, none in the library yet. ★ *Restyle a video, keep its shapes* with *Fast* on was going to be the default, after one film without a loss; a second film, a grey ship asked for in knitted wool, came back with moulded containers on three seeds, where twenty steps knitted everything (one film, of November). So *Fast* stays off and the card says what it costs: 89 s instead of 176 in ComfyQ, the shapes kept, the material followed less. Judge the others on three films too. Timed so far, the four MiniMax H3 cards with their *Fast* switch on | 59 to 62 instead of 148 and 176 (outlines, shapes), 108 instead of 380 (edit in words), 109 instead of 226 (moves) |
| 2. Restyle | *Restyle a film, one picture first* · FLUX.3 Klein, LTX 2.5. Ripple was chosen: depth lost the lips | 158 to 181 |
| 3. Made exact | *Change one thing in a film, and nothing else* · Bernini-R | 217 |
| 4. Colour | *Give a thing in a film another colour* · SAM 3.1, with [ComfyUI-PreciseVideoEdit](https://github.com/b2renger/ComfyUI-PreciseVideoEdit) | 13 to 16 |
| 5. Remove | two cards: *Take someone out of a film* · Bernini-R, and *Take signs and other still things out of a film* · LTX 2.5. To replace a thing, step 3's card | 207 to 220, 101 to 132 |

The steps as they were planned, with their estimates:

### 1. The settings of the cards we have

- *Copy an outfit onto a video* and *Move a video into a picture* (Bernini-R) draw at 832 × 832: the film's own shape at 0.4 megapixel instead. 575 s to about 210–350 on the RTX PRO 6000.
- *Change one thing in a video* crops to 832 × 480: keep the film's shape. Not faster; step 3 needs it.
- Fast mode, four steps, on the four H3 cards where it is off (video reference, outlines, shapes, moves): 380 s to about 100, 148–226 to about 40–70. H3 licence.

*Done when:* no film is cropped; each fast film stands beside the slow one on three clips and the owner has judged them; the times are written down.

### 2. A restyle card: one picture repainted, then the film follows it

FLUX.3 Klein repaints the first frame in the style asked for, the person sees it, LTX 2.5 carries it through the clip. Two ways to compare on the same picture: the
**depth** of the original (on the drive; the steadiest film of those tried on 1 January; about 120 s on the PRO 6000), and
[LTX Ripple](https://huggingface.co/WepeNerd/LTX-Ripple) (0.65 GB, LTX-2.x licence, never run here; about 75 s), which sees the film itself.

*Done when:* three styles on the three standard clips, no object of the style picture in the film, the same people and moves, the original sound, under 150 s.

### 3. *Change one thing in a video*, made exact

One more field: the name of the thing. SAM 3.1 gives the mask, a little larger; Bernini-R makes the edit; **the original pixels are put back everywhere outside the mask**,
with a soft edge. For a material, a pattern, a garment. No download, no pack, no faster. What grows past the mask is cut, so the card offers the margin.

*Done when:* the dancer's hoodie in wool and two other edits; before saving, every pixel outside the mask and its edge is the original, and 40 dB or more in the file; no edge seen when it plays; the original sound.

### 4. A colour card, with no video model

SAM 3.1 and one small node of ours that tints the thing. About 40 to 75 s for nine seconds of film at 704 × 704, and the face is never drawn again.
Tried on the processor with a mask set by hand: the eyes, the nose and the mouth stay his own; the loose mask colours the neck and leaves a thin edge.

**The node pack**: *ComfyUI-PreciseVideoEdit*, public and documented (the owner, 23:06: "If we need to publish a node pack to bring some new functionality it's ok as long as it's documented and publicly available").
One node to begin with, *Recolour a surface*; Apache 2.0, our own code, no dependency added. Published only if it beats ComfyUI's own colour nodes on the same mask.

*Done when:* three things on three films, one in 1080p; the same measure as step 3 outside the mask; no colour on the skin, no edge and no flicker.

### 5. Remove or replace a thing

Lightricks' inpainting workflow for LTX 2.5 is already in the installed ComfyUI-LTXVideo. It needs
[one file](https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-In-Outpainting) (1.31 GB, LTX-2 licence, a page to accept with an account).

*Done when:* one thing removed, one replaced, one person removed: no green mark, no visible edge, the original outside the mask.

## Afterwards, as tests only

The faster attention switches of ComfyUI on the Bernini-R cards. Bernini-R's [four-step files](https://huggingface.co/rzgar/Bernini-R-LightX2V-4step-loras) (Apache 2.0, 2.5 GB):
the card already takes six steps, so a third at most. The original pixels put back where nobody names the thing. Drawing inside a mask with MiniMax H3, only if step 5 disappoints.
From FreeVideo: films cut by frame number (with times rounded to a thousandth of a second, 333 cuts of 999 fell on the wrong frame), and a new sound for a film without touching its picture.

**Left alone**, with the reasons in the study: FreeDirector's own program and model, JoyAI-Video-Edit (Linux only from its makers), Viggle Remake, H3 Vanish Anything, Lucy-Edit, Bernini v2, MoBack-Turbo.

The licence of MiniMax H3 excludes the EU, the United Kingdom, South Korea and the USA. ComfyQ already has H3 cards, on the owner's decision. Only the fast modes of step 1 touch it; steps 2 to 5 do not use it.
