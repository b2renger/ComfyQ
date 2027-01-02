# The library, as it is

Read before adding, removing, replacing or judging a card, and before touching the examples. How a card is made: [cards.md](cards.md). A card's whole story: `grep` its id in [PROJECT-HISTORY.md](../../PROJECT-HISTORY.md), always before removing it or a model.

The numbers of cards are in [CLAUDE.md](../../CLAUDE.md) and checked by `tools/doc-check`. The experimental ones are those whose meta says so.

## Cards that need more than ComfyUI

| Cards | Pack, and the commit | Good to know |
|---|---|---|
| The two Dust cards (`3d_dust_…`) | [comfyui-dust](https://github.com/b2renger/comfyui-dust), our fork, 06ab31c | non-commercial. A model writes a program that the pack runs, confined, in `python_dust\` beside `python_embeded\`; the program is saved beside the model as `.txt` |
| The two BLIP-3D cards | [ComfyUI-BLIP-3D](https://github.com/b2renger/ComfyUI-BLIP-3D), ours, 4db3283 | non-commercial. Shares ComfyUI-Trellis2's compiled modules |
| `3d_h3splat_image_to_gaussian_splat` | [ComfyUI-H3-Splat](https://github.com/b2renger/ComfyUI-H3-Splat), our fork, af9cdf5 | about 43 minutes a job |
| TRELLIS.2 and Pixal3D | ComfyUI-Trellis2 | [how it was installed](../machine-memory/pixal-trellis-portable-install.md) |
| The six SYSTMS face cards (`video_ltx2_5_systms_…`) | [ComfyUI-SYSTMS-Pose](https://github.com/b2renger/ComfyUI-SYSTMS-Pose), our fork, a88ec1d; ComfyUI-Sapiens2 (kijai), 5090003 | Sapiens2's licence forbids biometric identification and impersonation: every card says so |
| `video_ltx2_5_systms_face_keyframes` | also [ComfyUI-Face-Keyframes](https://github.com/b2renger/ComfyUI-Face-Keyframes), ours, 2c39b0e | |
| `utility_unlimited_svg_image_to_svg` | ComfyUI-UnlimitedSVG (Nynxz), b33d9f0 | results are `.svg` |
| The twelve Code2Video cards (`video_code2video_…`, `video_edit_code2video_…`) | [ComfyUI-Code2Video](https://github.com/b2renger/ComfyUI-Code2Video), our fork, 009a2ad | GPL-3.0. Films drawn by a program, not by a model: every word and figure is the one typed. Needs ComfyUI 0.50.0 and the pack's `requirements.txt`, 15 packages; the subtitles card also needs transformers 4.56 or later, while ComfyUI itself is content with 4.50.3. It draws on the graphics card; without one it is 15 to 25 times slower |
| `video_minimax_h3_t2v_2k` | ComfyUI-Open-H3-Regenerate-2K (1038lab), 5552c70 | fills a 5090 |
| `video_edit_ltx2_5_stereograft_video_to_stereo` | ComfyUI-StereoGraft, f3a0df9 | *Depth strength* works in steps of 32 |
| `video_edit_sam3_recolour_surface` | [ComfyUI-PreciseVideoEdit](https://github.com/b2renger/ComfyUI-PreciseVideoEdit), ours, 834617d | Apache 2.0. No model draws: the surface SAM 3.1 finds takes another colour, and keeps its folds and its light. The check of the node needs no graphics card |
| `audio_stem_fission_split_song` | [ComfyUI-Song-Stems](https://github.com/b2renger/ComfyUI-Song-Stems), ours, ae2fc2e | 5.9 GB of weights in `models/stem_fission/`. *Best* takes about twice the length of the song, *Fast* a few seconds. Its four results have a player each |

Every other card runs on ComfyUI's own nodes. *Enlarge a picture 2× or 4×, in seconds · Kandinsky ImageSR 2.0* is one of them since 0.50.0: ComfyUI-FL-KandinskySR and its folder `models/kandinsky_sr/` (9.8 GB) serve no card any more. They are deleted on the RTX PRO 6000 computer (owner, 2026-12-31); another machine may delete them once it has 0.50.0 and the new file. The adapter of the LTX 2.5 deblur card is Lightricks' *Pixel Spatial Upscaler* (no trigger word), not their Deblur LoRA. ComfyUI-QwenImage21-FunControlNet is installed and no card uses it since 2026-12-19.

## Waiting for the owner

- The cards flagged experimental, to try and validate. Their names: [card-names-proposal-2026-11-27.md](../card-names-proposal-2026-11-27.md).
- *Turn a 3D layout animation into a finished shot · LTX 2.5 Layout to Render* does not replace the 2.3 card yet: more blockouts and first frames to test first.
- Style transfer: the owner wants LTX 2.5 ReStyle kept, and 2.3 dropped in the end.
- Ideogram 4.0's card stays until 4.6 is tested further.
- Five cards still have an optional slot the gauge fills with a stand-in ([cards.md](cards.md#calibration)): the three LTX 2.5 IC-LoRA controls (canny, pose, union), the LTX 2.5 deblur, and FastH3 image to video.

## Removed by the owner: do not bring back

*Restyle a video from one frame · Wan 2.1 ID-V2V* (2026-12-11: it lost the graphics card in three full runs). MiniMax-H3-Image, text to image and edit, and MiniMax H3 text to image (2026-11-30: Qwen Image 2.1 and FLUX.3 Klein took their place).

## The examples students see

- One captioned example a card (user `examples`), from the last full run of the library: 2026-12-11, on ComfyUI 0.48.0, 140 of 140 clean. The cards added since have theirs from their own first run. Archives: `tools/test-suite/results/`.
- **108 examples by speciality**, five or six projects for each field the school teaches (scenography, interior, industrial, transportation, UX/UI, graphic and motion): `tools/test-suite/speciality-<key>.suite.csv`. Made a third time on 2027-01-02 on ComfyUI 0.50.0 (owner), from [the standard test files](../../tools/test-suite/standard/README.md) and the 34 source pictures beside them (`sources-<key>.suite.csv`): they need nothing from the assets folder. ★ Their seeds are fixed, so they are the regression test of a ComfyUI update. ⚠ None comes from MiniMax H3, whose licence excludes the European Union: keep it so, they go in the public repository.
- A release can change what a seed draws, at the same quality: 0.48 did, for FLUX.3 Klein, Ideogram 4.0, MOSS-Image, Pika H3, Bernini-R and Pixal3D. *Use these settings* on an older example then gives another picture.
- ComfyUI's order of outputs can change with a release, which changes an example's thumbnail.
- The owner's listening pass goes in [showcase-feedback-2026-11-09.md](../showcase-feedback-2026-11-09.md). The research behind the prompts: [showcase-research/](../showcase-research/README.md).
- The files the examples start from are in the assets folder of the drive, not in git. On 2026-12-30 this drive lacked 13 of them, so the showcase rows of seven cards are skipped on it (the owner copies the files over after 4 January 2027): `node tools/test-suite/run-suite.cjs library --check` lists them. The gauge and the plain sweep need none of them: they run on [the standard test files](../../tools/test-suite/standard/README.md), which come with git.

## The admin library

Sorted by model name, or by date added, with an "added in the last N days" filter. The date is the commit that added the card's meta ([addedDates.js](../../server/workflows/addedDates.js), `--no-renames`), else the file's date, shown with a *.
