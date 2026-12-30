# Cloning the drive

The workshop drive is duplicated with a physical disk cloner, so **everything on
it travels** — including the things you would never deliberately copy to another
machine: a term's worth of student pictures, 2 000 per-job ingredient snapshots,
a quarantine batch full of models you meant to delete, and a marker that makes
the clone boot straight into serving a workflow nobody chose.

This is the checklist. It takes five to six hours, nearly all of it the test
suite in step 1.

---

## 1. Verify the library still runs

**Admin → Maintenance → Run the whole library → Run the test suite**, in admin
mode (press *Stop serving* first if the machine is serving). About 6 hours on an
RTX 5090: the last full run (2026-12-11, 140 runs) took 5 h 2 min, in three parts
because the GPU was lost twice, and the suite has about 160 runs now.
From a terminal, the same run is `node tools/test-suite/run-suite.cjs library`.

Press **Run the test suite**, not **Run every workflow**. Both run every bundle
once, so either one verifies the library. But only the test suite feeds each
workflow the prompts and inputs chosen to show what it is good at, and writes
the caption each example carries. Step 4 makes the examples from whatever this
step publishes: after *Run every workflow* they have no captions and show
generic sample inputs, and the wipe in step 3 then deletes the test suite's
earlier results, because the report no longer points at them.

This is the only step that cannot be hurried, and it is the one that earns the
clone: an image built on an unverified library propagates a broken bundle to
every machine it is written to. The last three sweeps each found something —
twice a bundle that had silently stopped working, once two captioners that had
stopped captioning while reporting success.

> ⚠ **Do not edit anything under `server/` while it runs.** nodemon restarts
> ComfyQ and the sweep dies with its in-memory state. This has happened twice.
> If it does, you do not have to start again. Take the newest
> `library-sweep-<stamp>.jsonl` in `server/data`, look at what it would publish,
> then publish it:
>
> ```
> node tools/maintenance/publish_partial_sweep.cjs server/data/library-sweep-<stamp>.jsonl --dry
> node tools/maintenance/publish_partial_sweep.cjs server/data/library-sweep-<stamp>.jsonl
> ```
>
> That publishes the rows that did finish and prints the bundles still to run,
> then a `resume` line: run that command (`run-suite.cjs library --from <the
> run it stopped in>`). It redoes the run that was going and every run after
> it, the comparison and option runs (`<card>@<variant>`) included, and nothing
> that already finished. The report merges the two halves into one complete
> run. A `failed` line names a run that failed earlier, to re-run with `--only`.
>
> **Run the remaining N of the test suite** on the sweep card counts missing
> *cards*, so it skips the card whose row is a failure and every variant run
> that was never reached (on 2026-11-10: the crashed card and 24 of 25). After
> a run that stopped part-way, use the `resume` line instead.
>
> If the continuation is interrupted too, rescue it the same way from its own
> `.jsonl`: a killed subset run keeps the rows already published and adds its
> own, so the two rescues add up.

Read the report before continuing. Its RESULT line should end in
`0 failed · 0 with suspect output · 0 produced nothing` (on the card, the
*failed* and *suspect output* tiles both at 0), and the line under the title
must carry nothing in square brackets after the finished date, such as
`[partial]` or `[stopped]` (on the card, no *Run the remaining N* button). A
run that was cut short ends in the same zeros while covering only part of the
library: run the remainder first (see the box above), or the whole test suite
again if the card offers no remainder. Only a complete run is worth imaging.

A *suspect output* is a result to open, not always a fault. The run of
2026-12-11 had three that were as they should be: the clipping of Stable Audio 3,
and two flat layers of the Ming layer separation card. Open each one: if it is
what the card should make, go on. A failure or a run that produced nothing has
to be repaired first.

## 2. Empty the model quarantine

**Admin → Maintenance → Quarantined models.** A prune *moves* rather than
deletes, so a quarantine batch is still on the disk and still in the image — you
would clone the very files you decided you did not want, and every machine
written from the image would carry them.

Emptying it cannot be undone, and neither can the wipe in step 3. Do it with the
step-1 report in front of you, which is why it comes after step 1.

## 3. Clear the workshop's residue

**Stop ComfyUI and ComfyQ first**: **Manage ComfyUI → Stop ComfyUI**, then close
ComfyQ's black window. With ComfyQ open the wipe refuses to run: a sweep, a
training run or a download could be using the files it removes, and names stay
readable inside a job history that another program holds open. Steps 3 and 4 do
not need either of them.

```
node tools/maintenance/wipe_for_clone.cjs --dry     # always read this first
node tools/maintenance/wipe_for_clone.cjs
```

Roughly 5 GB on a drive that has run a few sessions. It looks at everything that
could stop it before it removes anything, and clears the job history first. If it
answers *Refusing*, nothing was changed, and the line says why. The one to take
seriously is *n of the files the reports name are not in …*: the showcase is not
where it should be, and step 4 would have nothing to show. It clears:

| | why |
|---|---|
| the job history (`comfyq.sqlite`) | students' names, prompts and results |
| everything in `ComfyUI/output`… | past sessions, and the stale output of every earlier sweep |
| …**except** what the reports point at | the library's report and each speciality's (`server/data/specialities/<key>/`): those become the step-4 examples |
| ComfyQ's uploads and storyboard frames in `ComfyUI/input` | `comfyq_session__*`, `comfyq__*`, `comfyq_batchprep_*` and `comfyq_chain__*` (a storyboard's chained frames, copied from students' results) |
| `*.part` files under `models/` | downloads that never finished |
| ComfyQ's old `logs/` folder | nothing writes it any more |
| `clipspace/` | ComfyUI's mask-editor scratch |
| ComfyUI's `temp/` | preview scratch, which ComfyUI also empties at every start |
| `comfyq_ingredients/` | the per-job snapshots behind *Download ingredients* |
| `.comfyq-lanes/` | lane folders and logs of ComfyUIs that are not running. A running ComfyUI's entry in `processes.json`, its log files and its lane folder are kept, or the next ComfyQ would not recognise it as its own |
| superseded sweep run records | they describe libraries that no longer match |
| `.serving` / `.boot-student` | so the clone boots into **admin**, not into serving |

> ⚠ **This must run BEFORE the examples are seeded, not after.** It empties
> the whole job history and clears every input ComfyQ staged, so a wipe
> afterwards deletes the examples themselves, along with their input files
> (staged under the same `comfyq_session__` prefix as every upload). The script
> notices seeded examples and tells you to seed them again.

### What it deliberately leaves alone

- **Files in `ComfyUI/input` that ComfyQ did not put there.** On this drive
  that is several hundred files going back to June 2025 — reference images, test meshes,
  somebody's working material. Not residue, and not the script's to delete. It
  reports the count and size; remove them by hand if the image should not carry
  them.
- **What the Training tab made.** The pictures a style was trained on, their
  captions, the test pictures and the checkpoints are in
  `ComfyUI_windows_training` beside the install, and can show people. The script
  names each folder with its size. Delete by hand what the clones should not carry.
- **ComfyUI's own logs and database** (`ComfyUI/user/comfyui*.log`,
  `comfyui.db*`). They name past results, and a result is named after the person
  who booked it. With ComfyUI stopped they can be deleted; it makes new ones.
- **`comfyq_model_access.jsonl`** — the record of which weights have actually
  been loaded here. It can only ever *protect* a model from being pruned, and a
  fresh clone starts with no history of its own, so it is worth carrying.
- **`pruned-models.jsonl`** — how to fetch a pruned model back. The difference
  between "deleted" and "lost".

## 4. Keep one example per workflow *(optional, recommended)*

```
node tools/maintenance/seed_examples.cjs --dry --replace      # look first
node tools/maintenance/seed_examples.cjs --replace
```

`--replace` takes away the earlier example of each workflow that gets a new one, so
the step can be repeated without leaving two examples per workflow. A workflow that
gets none (its run failed, or its result is not on the disk) keeps the one it had.
Only the `examples` jobs are touched, never anyone else's.

Then the examples by speciality, one command per field (the wipe kept their
results; `--replace` above never touches them):

```
node tools/maintenance/seed_examples.cjs --speciality scenography --replace
node tools/maintenance/seed_examples.cjs --speciality interior --replace
node tools/maintenance/seed_examples.cjs --speciality industrial --replace
node tools/maintenance/seed_examples.cjs --speciality transportation --replace
node tools/maintenance/seed_examples.cjs --speciality uxui --replace
node tools/maintenance/seed_examples.cjs --speciality graphic-motion --replace
```

(each with `--dry` first, to look).

The test suite has just run every workflow once and kept what each produced,
but it runs through the calibrator rather than the queue, so none of it is a job
and none of it is visible in the interface. This writes one completed job per
workflow, under the user **`examples`**, pointing at the suite's own result, the
settings that produced it, and the suite's caption saying what it shows.

Students see them on the main page, which exists only while a workflow is
served: **All jobs** → pick `examples` in the user filter, and every workflow in
the library has a result you can click into — the picture or clip it made, the
prompt, the parameters, the input files and the caption. The card of the
workflow being served also has a **See an example** link. *Use these settings*
appears only on the example of the workflow the page books (the booking form
has to match it); every example offers *Download ingredients (.zip)*. It is the
fastest way for somebody new to the rig to see what it can actually do.

To check them before imaging, start ComfyQ, serve any workflow (**Activate &
serve**), look, then press **Reset to admin**: serving writes
`server/data/.serving`, which step 5 needs to be gone.

It re-stages each example's input files under the durable `comfyq_session__`
prefix, because the run's own staged copies carry the `comfyq__` prefix that
the uploader sweeps away after thirty minutes.

## 5. Last look before imaging

From the ComfyQ folder, in PowerShell or Git Bash:

```
ls server/data/.serving                          # must not exist
git status --short                               # must print nothing
```

- **Commit and push the recalibration from step 1 before imaging.** The test suite
  writes the `runtime.json` of this machine's graphics card in nearly every bundle,
  and all of them are tracked.
  An image taken with those changes uncommitted carries them to every clone, and
  the next `git pull` there stops with "Your local changes would be overwritten".

- **`config.json` must hold no secrets.** It is gitignored, so it travels.
  Check `auth.adminPasswordHash`, `auth.accessPasswordHash` and
  `comfy_ui.hf_token` are all empty — a token in there is handed to every
  machine written from the image. `wipe_for_clone.cjs` warns, naming the key,
  when one is still set. Any `config.json…bak` or `config.json.tmp` beside it
  (a kept copy of an earlier or unreadable config; the wipe names each one)
  carries the same secrets; delete it before imaging.
- **The drive letter looks after itself.** This drive mounts as `J:` on one
  machine and something else on the next, so nothing may depend on the letter.
  On boot ComfyQ notices the configured ComfyUI root has no `main.py`, finds the
  install on whatever letter it is now, and repoints the ComfyUI paths, the
  assets folder, the workflow scan folders and the quarantine folder. The test
  suite's reports are read under the new letter too. A computer that has a ComfyUI
  of its own at the old path does not confuse it: on the first start on another
  computer ComfyQ takes the ComfyUI that lies beside it. Nothing to do by hand.
- **Machine identity re-mints itself — except a typed name.** `config.instance`
  carries an ID, a name, the GPU and the VRAM. On first boot, if the recorded
  hostname is not this machine's, the ID is re-minted and the GPU and VRAM are
  detected again, so each clone gets its own card in ComfyQ Discovery. The name
  follows the computer's name, unless one was typed under **Manage server →
  Network presence → This machine is called**: a typed name is kept on every
  clone. Press **Use computer name** there before imaging.

**Then stop everything that runs from the drive, and only then take it out** (if
you started them again to look at the examples). **Manage ComfyUI → Stop ComfyUI**
first: closing ComfyQ alone leaves ComfyUI
running, with its log files open on the drive (a ComfyUI started by hand: close
its own window). Then close ComfyQ's black window and eject the drive (*Safely
Remove Hardware*) before putting it in the cloner. If Windows says the drive is
still in use, close any terminal or Explorer window open on the drive first
(including the one you ran this checklist in). If that is not enough, a
`python.exe` from it is still running: end it in Task Manager. Its number is the
`pid` under `procs` in `.comfyq-lanes/processes.json`.

---

## After writing the image

Nothing to do on the drive itself: the first boot on the new machine repoints
its paths, re-mints its identity and starts in admin mode. Each machine the
drive goes into still needs a few things that cannot travel on it (they are
also in `Readme.txt` at the root of the drive):

1. **Windows 10 or 11 and a supported NVIDIA card** — see *Hardware floor* in
   [tools/maintenance/README.md](../tools/maintenance/README.md).
2. **Node.js 26 LTS and Git for Windows installed.**
3. **`git config --global --add safe.directory "*"`**, run once before the
   first `git pull` or the admin panel's update check. It is a setting of the
   Windows user, not of the drive.
4. **An admin password**, on any machine that will be used in a room — the
   panel is reachable from the LAN by anyone who knows the URL, and it is the
   password, not the absence of a link, that is the boundary.
