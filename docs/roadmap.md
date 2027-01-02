# Roadmap

What is planned next. The owner decides the order. Written 2026-11-06, after the
project review. The history up to July is in
[implementation_plan.md](../implementation_plan.md), which is frozen.

## Next

**Batch feature (Phase G).** The storyboard planner is experimental and gets
reworked into a batch feature with job dependencies. Plan:
[batch-feature-plan.md](batch-feature-plan.md). Stages 1, 2 and a first table editor
are in (2026-11-09), and the test suite is a batch table.

**Motion graphics cards (Code2Video).** The owner, 2026-12-31: yes to cards on our copy of the pack
([b2renger/ComfyUI-Code2Video](https://github.com/b2renger/ComfyUI-Code2Video), no Blender, no agent endpoint). No card may need
an application outside ComfyUI. In order: a chart from a table; text over a clip (a title, a label or a short piece of information);
screens in a device; words in motion; subtitles from speech; words behind a person; from a 3D model to a rendered shot; looping
screens for a set; a still picture into a slow camera move; a logo drawn line by line; a route on a map. The realistic 3D turntable
is LOL Motion's, on the person's own computer. The ideas with their pictures: [the page of the day](reports/2026-12-31-2106-code2video-ideas.html).

**Convincing examples by speciality.** Done on 2027-01-02, and accepted by the owner the same day: 108 examples in six fields, each from its own source
pictures, shown in the components ComfyQ shows a finished job with, in the student page and in the Gallery; a *Benchmark* category; no *Open on its
machine*; the ingredients of each to download. Discovery 2.4.0 shows them.

**Precise video editing, and restyles.** Asked for by the owner on 2027-01-01, who agreed on 2027-01-02 to a card that borrows from FreeDirector
and runs on our models, and to the two small downloads of LTX 2.5. Done the same day: five cards, validated by the owner, and a small public
node pack. Left: the faster settings of seven older cards, each on three films. The first one tried on a second film lost the material that was
asked for, and stays slow: [video-editing-plan.md](video-editing-plan.md).

**A grey film drawn by code, finished by a video model.** Asked by the owner on 2027-01-02 about
[code-driven-h3](https://github.com/xxheyu/code-driven-h3) (read, not run). Not as it is: it needs a cloud model for its scenes, about 210 GB of weights and two
graphics cards. Its method fits: LOL Motion draws a rough film with the timing, a picture gives the look, and *Turn a 3D layout animation into a finished
shot · LTX 2.5 Layout to Render* finishes it. ComfyQ has the last step today. To build, if the owner says yes: a guide film at 24 frames a second and a way
to send a film to a card (LOL Motion's side), then a test of that card on guides with fast events.

**Test on an RTX 3090.** The README says tested on 4090 and 5090. Run one full
sweep on a 3090 before promising more. The 3D packs need a newer card, and they
hold the torch pin, so they stay installed.

**Node 26.** The master runs it since 2026-11-12; the other lab machines follow
when they move to the new LTS. See [the Node note in the development guide](development.md#prerequisites).

**Discovery release.** Done: v2.1.1 (2026-11-17) carries the scan order, the rename
message and the Mac update link; v2.1.2 (2026-12-23) hides a machine running a batch; v2.2.0 (2026-12-30) moves to
Electron 45 (macOS 13 at least) and carries the fixes of the review; v2.3.0 (2027-01-01) shows an example
on each card and has the Gallery; v2.4.0 (2027-01-02) draws results with the components of the student page, opens the Gallery on
one's own work, and gives the ingredients of every example.

**MCP server, the rest** ([mcp-plan.md](mcp-plan.md)). Built and live-tested on one
machine on 2026-12-22, and used from Open WebUI through LlmOnLan on 2026-12-29 (one
picture; LlmOnLan has not released it yet). Still to do: files from the chat (LlmOnLan
hides `comfyq_upload` for now), a booking passed between two real machines, and a
panel for `federation.peers`.

## Later

**Phase H: parallel workflows on one GPU.** This is what lanes already do: several
workflows, each on its own ComfyUI, on one card. The idea of several ComfyQ
instances on one machine is retired. What is left is narrower, such as pinning a
lane to a GPU on a machine that has two.

**One of Qwen plain and Qwen fix goes.** The owner finds the fix has no real value
and prefers the originals. The comparison stage of the test suite shows the two
side by side first.

**Federation, F3 to F6.** Deferred (the MCP server of 2026-12-22 already lists and
books across machines, through the beacon and `federation.peers`). Cluster secret, cross-instance admin actions, a
panel in the admin page, a station picker for students. The design decisions are in
the Phase F section of implementation_plan.md. The original plan file is gone.

## Open questions

Question 38 of [the review](review-2026-11-05.md) waits for the batch rework: what
"Retry failed" should do about cancelled shots.
