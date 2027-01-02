# The standard test files

Every card that takes a picture, a film, a sound or a 3D model is measured and tested on a
file of this folder. They come with git, so after a `git pull` any machine can press the
gauge on any card, or run the whole library, with no assets folder, and two machines time
the same job.

A card names its files in the `warmupParams` of its `meta.json`, as `asset:standard/<file>`.
That name always means this folder, never a folder called `standard` in the machine's own
assets folder. `tools/test-suite/standard.test.cjs` fails when an input of a card names no
file, or when a file here is used by no card.

**All of it is made by machine: nobody here exists**, and nothing was taken from a photo, a
film or a stock library. The pictures are from FLUX.2 Klein 9B, the films and the voice from
LTX 2.5, the song from ACE Music v1 Flash, the chair in 3D from TRELLIS.2 Turbo; the licences
of the four leave their results free to publish (read on 2026-12-30). `layout.mp4` and
`loop.mp4` are drawn by scripts. The files say so in their EXIF or their `comment`: keep that
mark when you change one.

⚠ Make no file of this folder with MiniMax H3 (or a card built on it: FastH3, Pika H3,
P-H3-Image): its licence excludes the European Union, the United Kingdom, South Korea and the
USA, for its results too, and this repository is public. Put no photo of a real person here
either, nor a file from the assets folder.

| file | what it is | made by |
|---|---|---|
| `person.jpg` | a whole character, from the front | row `person` |
| `portrait.jpg` | a face, from the front | row `portrait` |
| `room.jpg` | an interior by day | row `room` |
| `room-evening.jpg` | the same room at night: the last frame, where `room.jpg` is the first | row `room-evening`, an edit of it |
| `room-hole.webp` | the room with a see-through hole in the empty wall: the mask of the inpainting cards | from `room.jpg` |
| `room-composite.jpg` | the chair pasted flat into the room, to be relit | from `room.jpg` and `chair.jpg` |
| `sheet.jpg` | a reference sheet: character, face, chair and room, edge to edge | from those four |
| `chair.jpg` | one object on white | row `chair` |
| `chair.glb` | the chair in 3D, 100,000 triangles, with its UV map and textures | TRELLIS.2 Turbo, from `chair.jpg` |
| `chair-front.jpg`, `chair-left.jpg`, `chair-back.jpg`, `chair-right.jpg` | its four sides, seen square on | [chair_views.py](../assets/chair_views.py), from `chair.glb` |
| `chair-clay.jpg`, `chair-rough.glb` | a grey render, and a rough model to refine | the same script |
| `cat.jpg` | fine fur, to enlarge | row `cat` |
| `damaged.jpg` | the cat, small, blurred, noisy and badly compressed | from `cat.jpg` |
| `glass.jpg` | glass and thin stems, to cut out | row `glass` |
| `drawing.jpg` | flat shapes and thick outlines | row `drawing` |
| `style.jpg` | a linocut: a style to copy | row `style` |
| `texture.jpg` | a floor from straight above | row `texture` |
| `poster.jpg` | words and flat shapes | row `poster` |
| `dancer.mp4` | a whole body that moves, with sound, 9 s | row `dancer` |
| `dancer-look.jpg` | its first frame, repainted | row `dancer-look` |
| `pose-1.jpg`, `pose-2.jpg`, `pose-3.jpg`, `pose-4.jpg` | four of its poses, in line | rows `pose-1` to `pose-4` |
| `actor.mp4` | a face that acts, 10 s | row `actor` |
| `expression-1.jpg`, `expression-2.jpg` | two frames of it | from `actor.mp4` |
| `clip.mp4` | a small film with sound, 5 s, to enlarge | row `clip` |
| `layout.mp4` | a grey 3D street, a car and a moving camera, 10 s | [layout_clip.py](../assets/layout_clip.py) |
| `layout-look.jpg` | its first frame as it should look | row `layout-look` |
| `loop.mp4` | a depth pass that loops without a seam | [tunnel_depth_loop.py](../assets/tunnel_depth_loop.py) |
| `voice.mp3` | one voice, close and dry | row `speaker`, its sound |
| `talk.mp4` | the man of `portrait.jpg` saying `voice.mp3`, 8 s, to be subtitled | row `talk`, from those two |
| `song.mp3` | a song, 40 s | row `song` |

## The source pictures of the examples by speciality

Each field the school teaches starts from its own pictures, so that its examples do not all show the same room and the
same chair (the owner, 2027-01-02). A file here is made by the row of the same name in `sources-<field>.suite.csv`, with
FLUX.2 Klein 9B, and used by `speciality-<field>.suite.csv` only: no card's gauge needs it.

**Scenography** ([rows](../sources-scenography.suite.csv))

| file | what it is |
|---|---|
| `stage-model.jpg` | the white card model of an opera set on a table, for its stage, its light cue and its film |
| `paper-theatre.jpg` | a small theatre of cut paper in layers, for a show on stage and a looping projection |
| `costume-sketch.jpg` | an ink and watercolour costume drawing, for the costume, its film and its 3D model |
| `gallery-empty.jpg` | an empty museum gallery, for an exhibition, its visitors and a walk through it |
| `automaton.jpg` | one museum object on white, a clockwork rhinoceros, for its 3D model, its glass case and its poster |
| `stand-sketch.jpg` | the line drawing of an exhibition stand seen from above, for its model and its 3D model |

**Interior architecture** ([rows](../sources-interior.suite.csv))

| file | what it is |
|---|---|
| `massing-model.jpg` | the grey card model of a library between its neighbours, for the building, its winter evening and its film |
| `facade-sketch.jpg` | the pencil sketch of a narrow façade, for the photo of the house and its tiled version |
| `zellige.jpg` | a wall of handmade yellow tiles, flat and evenly lit, for its maps and for a façade |
| `block-plan.jpg` | the coloured plan of a city block, for its view from the air |
| `street-before.jpg` | a grey street with parked cars and an empty plot, for a building, a new street and a walk down it |
| `pavilion.jpg` | a small building on white, the same on its four sides, for its 3D model and its second version |

**Industrial design** ([rows](../sources-industrial.suite.csv))

| file | what it is |
|---|---|
| `synth-sketch.jpg` | the marker sketch of a small synthesizer, for its photograph, its exploded view, its film and its 3D model |
| `drill-drawing.jpg` | the clean side outline of a cordless drill, for its photograph, which the joiner then holds |
| `rescue-lamp-clay.jpg` | the grey clay render of a rescue lamp, for its photograph, its 3D model and its poster |
| `espresso-machine.jpg` | one household machine on white, with its cup, for two 3D models, a new colour and a film |
| `knit-shoe.jpg` | one knitted sports shoe on white, for its 3D model, its turning film and its box |

**Transportation design** ([rows](../sources-transportation.suite.csv))

| file | what it is |
|---|---|
| `moto-sketch.jpg` | the marker sketch of an electric motorbike, for its photograph, its 3D model, its second colour and its film |
| `tram-outline.jpg` | the clean outline of a tram, for its photograph, its 3D model, its stop at nightfall and its film |
| `plane-clay.jpg` | the grey clay render of a small electric airplane, for its livery, its 3D model, its flight and its film |
| `cargo-bike-prototype.jpg` | the phone snapshot of a rough cargo bike in a workshop, for the finished bike, its colours and its street |
| `ferry-model.jpg` | the painted scale model of a river ferry, for its 3D model, the real ferry and its film |

**UX/UI design** ([rows](../sources-uxui.suite.csv))

| file | what it is |
|---|---|
| `hike-wireframe.jpg` | the paper wireframe of a phone screen, without a word, for the cards that follow a drawing |
| `trail-phone.jpg` | a phone with an empty screen held up on a mountain path, for the cards that bring a screen into a photo |
| `greenhouse-wireframe.jpg` | the sketch of a wide dashboard, without a word, for the cards that follow a drawing |
| `greenhouse-desk.jpg` | a large empty monitor on a workbench in a greenhouse, for the cards that bring a screen into a photo |
| `ticket-machine.jpg` | a ticket machine with an empty screen and a finger in front of it, for the cards that change one part of a photo |
| `new-flat.jpg` | a young woman with a lampshade under a ceiling that is too high, the person of a user scenario |

**Graphic and motion design** ([rows](../sources-graphic-motion.suite.csv))

| file | what it is |
|---|---|
| `badger-rough.jpg` | the pencil rough of a picture-book page, for the cards that finish a drawing |
| `artichoke.jpg` | a snapshot of a flowering artichoke in a vegetable garden, a plant to draw |
| `blank-tin.jpg` | an unprinted metal tin on white, a blank package to dress |
| `pears.jpg` | a snapshot of three pears in a kitchen, a photo to art-direct |
| `pleated-skirt.jpg` | a fashion photo of a dancer in a wide pleated skirt, for the films and the titles |
| `swim-logo.jpg` | a flat logo of four solid shapes on white, for the card that draws a logo |

## Making one again

The rows are those of [standard.suite.csv](../standard.suite.csv), with their prompts and seeds.
The files here are the standard, not the recipe: another version of a model gives another
picture from the same row, and a changed file changes the time and the memory measured on it.
So change one only for a reason, measure its cards again, and look at the result.

From the root of ComfyQ, in admin mode, with ComfyUI's python as `<python>`:

```bash
node tools/test-suite/run-suite.cjs standard --only image_flux2_klein_9b_t2i@cat --data-dir <a scratch folder>
<python> -I tools/test-suite/assets/standard_files.py <that folder>/library-sweep-latest.json [blender.exe]
```

The source pictures of a speciality are made the same way from `sources-<field>`, a whole field or one row with `--only`.

The second command writes what the report holds, and what is made from it. Rows that start from
a finished file (the edits) come after it. Blender is needed for the chair's views only.
