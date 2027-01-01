# ComfyQ: the admin guide

For whoever sets up the machine and runs the session. Installing ComfyQ and starting it are in the [README](../README.md#get-started). This guide starts at the admin panel, `http://<machine>:5173/admin`.

## Before the first class

1. **The paths.** ComfyQ finds a portable ComfyUI on your drives by itself. To set it by hand, open **Manage ComfyUI → ComfyUI Settings**; the root path is the folder that holds `main.py` (`…\ComfyUI_windows_portable\ComfyUI`), not the folder around it. **Auto-detect** searches again, **Check paths** tests what is typed, and **Drive letter** changes the letter in every path at once.
2. **An admin password**, under **Manage server → Admin password**. ⚠ Without one, anyone on the network can use this panel: stop the class, change the settings, clear the history.
3. **The models.** Each card in **Workflows** says how many of its models are on the disk. Fetch the missing ones ([how](#getting-models-onto-the-machine)).
4. **One test.** Press the gauge icon on the card (**Calibrate**). ComfyQ runs it once with a sample input, measures its time and its memory, and the timeline uses that time. The library's cards come measured on an RTX 5090, on an RTX PRO 6000 held to the memory of one, or on both, so do this if your graphics card is another one: each graphics card keeps its own figures, and yours never replace theirs. The sample files come with ComfyQ; a card you made yourself can need one of yours ([what to do](troubleshooting.md#calibration-uses-sample-media-from-an-assets-directory)).
5. **Serve it:** **Activate & serve**. Give the class the address, and check that the page opens from another computer.

**Forgot the admin password?** Close ComfyQ's window, open `config.json` in the ComfyQ folder with a text editor and, under `auth`, set `"adminPasswordHash": ""` (keep the comma after it). Start ComfyQ again and set a new one. If the file has a mistake in it (a missing comma or quote), ComfyQ sets it aside as `config.json.broken-<n>.bak` and starts with its default settings, **without any password**: correct the copy, close ComfyQ, and put it back as `config.json`. A forgotten *student* password needs none of this: set a new one in the panel.

## The two modes

| | **Admin mode** | **Student mode** |
|---|---|---|
| The machine is | being prepared | serving a class |
| Jobs | nobody can book | everyone books and runs jobs |
| Cards | you prepare any of them | one is served, or several side by side |
| ComfyUI | running, empty | running, with the card's models loaded |

**Activate & serve** goes to student mode; **Stop serving** or **Reset to admin** goes back. The student page opens in its own browser tab and the panel stays where it is. If the browser blocks that tab, press **Student page** at the top once the machine is serving. The panel works in both modes, so you can fix something during a class.

### After a restart

**ComfyQ comes back serving** what it served before a crash, a Windows update or a power cut, but only once someone starts it: close its window if it is still open, then double-click `Start-ComfyQ.bat`. *Stop serving*, *Reset to admin* and *Stop & kill all* make it start in admin mode instead.

### ComfyUI outlives ComfyQ

ComfyUI is a separate program with no window. It keeps running when ComfyQ is closed or restarted, so the models do not have to load again. **To free the graphics card or unplug the drive:**

1. **Reset to admin**, if the machine is serving.
2. **Manage ComfyUI → Stop ComfyUI**.
3. Close ComfyQ's window.

Window already closed? Start ComfyQ again and do the same: it finds the ComfyUI it started. If `comfy_ui.autoStart` is off in `config.json`, the panel shows ComfyUI as stopped although it runs: press **Launch ComfyUI on network** first (it only reconnects, and turns *Expose ComfyUI to the LAN* on), then **Stop ComfyUI**.

The **Running** card says how many times ComfyUI started in the last 24 hours, and why. Its output is in `.comfyq-lanes/logs/`.

### Who can get in

- **The admin password** protects every action that changes something. The panel's address is not a secret, so the password is what protects it.
- **A student access password** keeps the machine for one group: the page, booking, uploads and the job list. It needs an admin password beside it; without one, everybody is an admin and can remove it.
- **Neither covers ComfyUI's own page** (port 8188, and 8189 and up for more cards). With **Expose ComfyUI to the LAN** on, anyone on the network can use the graphics card there. Turn it off to reserve the machine. The change applies when ComfyUI next starts: in admin mode press **Restart ComfyUI**; while serving, it waits for the next change of card or restart of ComfyQ.
- **Discovery** shows the name and the start of the prompt of each waiting job, on a reserved machine too. Its Gallery shows everybody's results, with their names and prompts, but none from a reserved machine.
- **A name is not a login.** Someone who types another person's name can manage that person's jobs. Until an admin password exists, nobody can cancel another person's job. The names `examples` and `storyboard` are reserved.

### The buttons at the top

- **Reset to admin** stops serving. A job that is running stops, and its student reads "Stopped: this workflow stopped being served on this machine while the job was running." The jobs booked for later are cancelled. When there are any of either, the panel says how many and asks first; closing a lane and changing card ask in the same way. To change card you do not need it: select the other card and press **Activate & start student mode**.
- **Stop & kill all** is the emergency stop. It cancels every waiting job, fails the running ones, stops ComfyUI and returns to admin mode, where ComfyUI starts again, empty. To keep it stopped, use **Manage ComfyUI → Stop ComfyUI** after that.
- **Clean all outputs**, in the Cleanup card, deletes the result files of finished jobs. The jobs and their prompts stay in the history.

## Add your own workflow

1. In ComfyUI, open the workflow and use **File → Export (API)**. In older versions, turn on **Settings → Dev mode Options**, then **Save (API Format)**.
2. In **Workflows → Add workflow**, drop the file. ComfyQ makes a card that shows every setting it finds, and opens the editor.
3. In the editor, press **Hide infrastructure** (it hides model files and technical fields), write the labels and defaults your students will see, and choose a category. The pencil icon opens the editor again later.
4. Calibrate the card, then serve it.

⚠ The upload does not make the card's editable graph, `<id>_template.json`, which **Open in ComfyUI** needs. Save the workflow normally in ComfyUI (not the API export) and copy it to `workflows/<id>/<id>_template.json`, or make one with `node tools/api-to-ui/convert.mjs <id>` (run `npm install` in `tools/api-to-ui` once; ComfyUI must be running).

## The tabs

### 1. Workflows
The library, and what is running.

- **Running** — one row per lane: the workflow, its port, whether it is busy, and its resident VRAM. The light cards (see *Motion graphics* below) stand together in one block, because they run on one ComfyUI: each can be closed alone, or all of them at once. While several lanes run, **any** of them can be closed on its own (the main one too — another becomes main); *Stop serving* appears on the last one. A lane on the install's own ComfyUI keeps that ComfyUI running, models unloaded, so the next workflow you serve starts warm. Closing a lane stops the job it is running and cancels the jobs booked for it; the panel names both and asks first.
- **Workflow library** — every bundle, searchable, filtered by type (Image generation · Image editing · Video generation · Video editing · Motion graphics (Code2Video) · 3D · Audio · Description · Utilities). Each card shows the measured duration, a **VRAM chip** judged against *this* machine's card, and whether its models are on disk. Under them, one line for each graphics card it was measured on: its time and its memory, this machine's first. The duration is this machine's own, or the newest there is, and then it says *not measured on this machine*. *Memory only* means that a test needed more memory there than was known, and that the card itself was never timed on it. *On other test files* means that figure was taken on another input, so do not compare it with the others; calibrate on that machine to bring it up to date. A figure made on one machine reaches the others through git, once its `runtime.json` is committed and pulled. Per card: *Activate & serve*, *Open in ComfyUI*, *Calibrate*, *Edit*, *Validate*, *Delete*, and a ☆ to star it: the **Favourites** chip (beside *Experimental*, the two combine) then lists only the starred cards. Stars belong to the machine (`config.workflows.favorites`), so they are the same from localhost and from the LAN address; whether the filter is on is remembered per browser. The workflow served last stays the active one after **Reset to admin**, so its *Delete* stays greyed out until another workflow has been activated.
  While a workflow is being served, the other cards show **Serve alongside** instead of *Activate & serve*: it opens a parallel lane on its own ComfyUI, and is greyed out when its VRAM will not fit beside what is running. To *replace* the main workflow instead, select its card and press **Activate & start student mode** under the library — that switches in place, without a restart. The switch closes the old main lane, with its running job and the jobs booked for it, after the same question.
- **Motion graphics: tick, then serve them together.** The Code2Video cards (titles, charts, maps, subtitles, screens) need little memory, so each has a tick box. Tick the ones you want, or press **Tick all**, then **Serve the … ticked cards**: they open together on one ComfyUI and share one queue, one job at a time. It works from admin mode, and beside a card that is already served. The ticks are remembered in this browser.
- **Add workflow** — drop in a new ComfyUI API-format export.

### 2. Batches
Many jobs at once, from a table (a `.csv`, one row per job) or a storyboard (a `.md`, experimental). [What a table may say](batch-format.md) · [The storyboard format](storyboard-format.md)

- **Batch editor** — write the table here, or open a `.csv` in it. Every change is checked as you go. It also opens, saves and runs the test suite.
- **Upload a batch, and its progress** — drop a file, read the preview (jobs, model loads, time, problems by row), then **Queue**. The list below shows what each job is doing, with **Retry failed** and **Stop & remove**.

⚠ **A batch takes the machine for itself.** It starts after every booking already made, the latest included, and from the moment it is queued until its last job ends nobody can book. The preview warns when a later booking would hold it back. Close the extra lanes first. Queueing one in admin mode starts serving the batch's first workflow.

### 3. Training (experimental)
LoRA training on a **separate** ComfyUI copy, `ComfyUI_windows_training\` beside the serving install, with OmniLoRA as its only custom pack (it patches torch and ComfyUI's LoRA loading at import, so it never goes into the serving install; the tab refuses to start if it finds it there). Admin mode only: serving, batches and the library sweep are refused while the training ComfyUI runs, because one run holds up to 21 GB of the card.

1. **Datasets** — pictures made with ComfyQ (any output folder, a batch's included) or uploaded, one caption each. Subject captions are the trigger word and the scene only ("zkwatch, on a desk by a window"); regularisation pictures (the same kind of thing, not your subject, made by the base model with no LoRA, as many as the subject pictures) never carry the trigger. The tab blocks a run whose captions break these rules.
2. **Train** — Krea 2 Turbo or MOSS-Image Base, with the settings that worked in the pilots; a copy is saved every 250 steps, because the training can stop mid-run when its numbers go out of range, and the copies are then what is left.
3. **Evaluate and publish** — a sheet of the same prompts at each copy, through the card's own graph, controls without the trigger included; **Publish** puts one copy into the serving LoRA folder as `krea2_…` or `moss_…`, which is all the Krea 2 Turbo and MOSS-Image cards need to list it in their LoRA menu. Students write the trigger word in their prompt.

Making regularisation pictures or a sheet can be stopped (**Stop**, beside *Busy*): what is made so far is kept. If one of them does not finish, the tab says why.

### 4. Manage server
- **Student access** — optional password reserving the machine for one group. It does not cover ComfyUI's own page (port 8188, and 8189 and up for each extra lane — see *The two modes* above).
- **Admin password** — gates every destructive action. ⚠ **Set one before any class** (and before a prune session); without it, anyone on the LAN who knows the URL can reach the admin routes. A web page from another site cannot (since 2026-12-24 the server refuses a cross-site request that changes something), and wrong passwords are limited: 10 a minute from one computer, then a minute's wait.
- **Network presence** — whether this machine announces itself to ComfyQ Discovery.
- **Cleanup** and **Clear job history**. Both leave alone the results that a waiting job of a batch still needs.

### 5. Manage ComfyUI
- **Stop ComfyUI** and **Restart ComfyUI** (admin mode) ask first when something is using it or changing it: a calibration, a library sweep, an update, a node pack being installed.
- **ComfyUI settings** — install paths, Python, output dir, VRAM budget. The ComfyUI port is under **Startup options** on the backend card, beside the performance flags. A **drive-letter swap** repoints every absolute path at once, and **Auto-detect** finds a portable install by itself — both there because this drive is cloned between machines that mount it under different letters.
- **VRAM reserve** — on by default: ComfyUI is started with `--reserve-vram 1.5`, so 1.5 GB of the card stays free for Windows and the screens (ComfyUI alone keeps 0.7 GB on Windows). The amount (0.5–8 GB) and the switch are under Manage ComfyUI → Startup options, and apply like the flags below.
- **Performance flags** — Sage attention and fp16 accumulation, off by default. Individual workflows can opt out of a flag they produce black images under, and ComfyQ relaunches ComfyUI without it for that workflow. A change takes effect the next time ComfyUI is started: in admin mode, press **Restart ComfyUI**; while serving, at the next switch to another workflow or the next restart of ComfyQ (re-activating the workflow already being served does not apply it).
- **HuggingFace token** — needed only for gated repositories. Write-only; never sent back to the browser.
- **Node packs** — which node classes your bundles need, which are missing, and who provides them. Installing is a `git clone` into `custom_nodes`; ⚠ **pip is a separate, explicit step**, because one Python environment is shared by every workflow on the drive. ComfyQ sets ComfyUI-Manager to offline (`network_mode = offline` in `ComfyUI/user/__manager/config.ini`) each time it starts ComfyUI, so a ComfyUI you launch yourself has Manager offline too; Manager has no setting for it in its own menus, so to go online edit `network_mode` back to `public` in that file (with that ComfyUI closed), and ComfyQ resets it at its next start.

### 6. Maintenance
Everything that changes the install. See [Maintaining the install](#maintaining-the-install) below.

## Getting models onto the machine

This is the part that most often goes wrong on a fresh rig, so it has its own section.

Every workflow card that needs models says whether they are present. ComfyQ reads **the graph**, what the workflow actually loads, and the card's own list for what a graph cannot name (a whole folder, a file that a node pack opens by itself). A missing model shows red.

Expand the chip and each missing file offers:

- **fetch to rig** — downloads it **onto this machine**, into the folder the workflow will look in, under the name the workflow expects. This is the one you want. When neither the link nor the card names the folder, it asks you. It checks free space first, and renames the file into place only once it has as many bytes as the server announced, so a half-downloaded file is never mistaken for an installed one. A link that answers with a web page is refused. Progress appears under **Maintenance → Model downloads**, where a download that was cut or stopped has a **Resume** button: it goes on from what has arrived, if the server still has the same file. While one runs, *Activate & serve* and *Stop serving* ask you to wait or to stop it.
- **to my computer** — a plain browser link to the source. It saves to *the machine you are reading this on*, under the repo's own filename. Useful for a gated repo you must fetch by hand; **not** how you install a model on the rig.

> ⚠ **Why the distinction matters:** the admin panel is routinely open on a laptop, not on the rig. A browser download lands on the laptop with the wrong filename in the wrong folder — which is exactly the failure the server-side downloader exists to prevent.

**Gated repositories** (some FLUX.2 and LTX-2.5 weights) answer 401 until you accept the licence on HuggingFace and paste a read token under *Manage ComfyUI*. A download that fails with "renamed, removed or made private" is another matter: its link is dead, and no licence brings it back.

**Eleven cards fetch a model by themselves**, the first time they run: their node pack downloads it, and the chip lists it as *fetched automatically*. Run each of these once before a class, with the internet on: *Turn a picture into a 3D splat* (5 GB), *Enlarge a picture 2× or 4×* (10 GB), the two SeedVR2 cards (*Rebuild a photo's detail at 4K*, *Restore a video to 1080p*), *Copy facial expressions onto a portrait*, *Make a portrait speak a recording*, *Keep the moves, change everything else*, *Make a sharp film clip in 2K* (9 GB), and the three seamless loops.

Amber, not red, means that the card runs, but another choice in one of its menus needs a model that is not here. **One known gap:** the check goes by file name, so a file in the wrong model folder counts as present, and ComfyUI does not find it.

## Maintaining the install

All of it is admin-only, and the destructive parts sit behind the admin password.

To bring another machine up to this repository, step by step: [Bringing another machine up to date](updating-a-machine.md).

**Updates.** The installed ComfyUI version is always on screen. *Check for updates* reaches the remotes and says in a sentence whether a newer release exists; every node pack that is a real git clone gets its own **Update** button, lists the commits that would land *before* you take them, and is fast-forwarded only.
- A run that changes nothing says so. `--stable` lands on the newest *release*, which may well be the one you already have.
- A pack with uncommitted local changes is not offered — it is a working copy, and a pull must not decide that for you.
- Roughly half of installed packs are copies ComfyUI-Manager unpacked rather than clones, so they have no remote; the card says which.
- ⚠ On a cloned drive, until `git config --global --add safe.directory "*"` has been run on this machine, every node-pack row shows no commit and no behind count, because git refuses to read folders another Windows account set up. Run that command once per machine (see [Install & run](development.md#install--run)).
- The update also installs the Python packages the new ComfyUI asks for. If that fails, the card says so, and **Run pip** installs them; it asks first, because the list names `torch`, and an install can be deliberately pinned to a build some node packs need.
- An update that failed or was stopped half way can be run again. The message then still says what the ComfyUI that is running lacks, and that it must be restarted.
- A pack whose own `requirements.txt` changed: if it no longer loads after a restart, press **pip** beside it (**Manage ComfyUI → Node packs**, *installed*). One pip runs at a time, because every pack shares the same Python.
- A pack that stands on one commit rather than on a branch is not offered: it has nothing to pull onto.
- An update, a repair, a node pack install, a LoRA training run and a run of the library do not run together, and none of them starts while the machine serves (a node pack can be cloned then, and waits for a restart of ComfyUI; its pip cannot run until you stop serving). While one runs, *Activate & serve* and queueing a batch answer that it must finish or be stopped first: they restart ComfyQ, which would cut it in half.
- If ComfyQ was closed or crashed in the middle of an update, the card says so at the next start: *ComfyQ stopped while … was being updated*. Run the same update again before serving.
- ⚠ **After updating ComfyUI or a node pack** (here or in ComfyUI-Manager), open **Maintenance → Maintenance scripts**, press **Repair the ComfyUI install** and **Re-apply the custom-node fixes**, then restart ComfyUI. Updates silently revert the local fixes some packs need. A pack whose only local change is one of those fixes shows as having uncommitted changes: stash it, update, then re-apply.

**Run the whole library.** One button runs every bundle once with sample inputs — about **3 to 4 hours** on an RTX 5090 (on 2026-12-11, 103 cards took 3 h 15 min) — and answers the two questions nothing else can: does each bundle still work, and which model files the library actually opens. Every output is *measured* (size, luminance, spread, frame count) and anything black, flat, empty or single-framed is named for you to open, because a workflow can report success and save black images. **Copy report** gives a plain-text report you can paste to someone: every failure carries its full error, its traceback, and the performance flags ComfyUI was actually running with.

**Run the test suite.** The same run, but on purpose: [tools/test-suite/library.suite.csv](../tools/test-suite/README.md) gives every workflow one example of what it is uniquely good at, chosen from research into the model, with a note saying what to look at. Pictures made from words feed the edit cards, the character sheets, the captioner, LivePortrait and some video frames; real or deliberately damaged photos and footage go to the cards whose strength only shows on them (restorers, pose transfer, frame interpolation, the video restyles); and cards that do the same job get the same inputs (the two SeedVR2 image cards, the two video upscalers, SCAIL-2 and Wan Animate, LTX 2.5 depth vs pose on the same dancer clip), so they can be compared. After each card's main run come `<card>@<variant>` runs that compare cards on one input or exercise an option (about 160 runs in all, about **6 hours**; on 2026-12-11, 140 runs took 5 h 2 min); a variant never rewrites the card's measured timing, and neither do the main runs that cost more or less than the job a student books by default (a bigger picture, a longer or shorter clip, a lighter input), marked `keepRuntime`. Afterwards `node tools/maintenance/seed_examples.cjs --replace` turns the results into the **examples** students browse. It runs from the sweep card (**Run the test suite**) or from a terminal: `node tools/test-suite/run-suite.cjs library`. What the last run found is on the sweep card itself (**Copy report**). [workflow-assessment.md](workflow-assessment.md) is the card-by-card reading of the runs of November 2026.

Only one thing at a time has the graphics card: a sweep, a calibration, a LoRA training run, an update of ComfyUI and *Activate & serve* each refuse to start while another of them runs, and say which one. A suite started from a terminal counts too.

**Download models** — see [the section above](#getting-models-onto-the-machine).

**Prune unused models.** Finds weight files nothing references, scored by confidence with its reasons in plain words. ⚠ Three things to know:
- **A prune MOVES, it does not delete.** Files go to `_model_quarantine\<batch>\` on the same drive — instant and reversible. It does **not** free space until you empty a batch from the **Quarantined models** card.
- **A quarantine batch travels in a cloned drive image.** Empty it before imaging a master drive.
- **"Nothing references it" is weaker than it sounds.** A model nobody happened to exercise leaves no trace either, so read the reason on each row. Each list shows the 25 largest rows until you press *Show all*. In the **Confident** and **Freed by removed workflows** groups, one click selects the rows shown (suspicious rows left out). **Worth a look** has the same button, enabled only after ticking *I have read the reason on each row*. **Suspicious** rows are ticked one by one, and the server refuses them unless you also tick the extra acknowledgement.

**Re-apply the custom-node fixes.** A few node packs need a local fix to run on this ComfyUI. The patches live in the repo rather than only on the rig that was fixed, so a cloned machine can be brought up to them with one button. Safe to press twice, and it **refuses loudly** if a pack has changed under its patch instead of guessing.

**Audit and repair.** Rebuild the model audit, verify it, repair the install, and fix the TRELLIS2 pack's example-workflow paths (the pack author's own absolute paths; run it after updating that pack). These are ordinary Python in [tools/maintenance](../tools/maintenance/), resolving the install from `config.json` so they work under any drive letter. None of them repairs a drive-letter change: for that, use the **Drive letter** swap under Manage ComfyUI.

**Preparing a drive to be cloned.** This drive is duplicated with a physical cloner, so whatever is on it travels — including a term of student pictures and a quarantine batch full of models you meant to delete. [Cloning the drive](cloning-the-drive.md) is the checklist, in this order: verify the library, empty the quarantine, close ComfyQ and clear the residue, **then** keep one example per workflow. The order matters — the wipe deletes the jobs and input files the examples are made of, so seeding them first would lose them. Three scripts under [tools/maintenance](../tools/maintenance/) do the mechanical parts — `wipe_for_clone.cjs`, `seed_examples.cjs` and `publish_partial_sweep.cjs` — and each has a `--dry` mode that shows you the damage before you accept it (`publish_partial_sweep.cjs` is only needed to recover an interrupted sweep).
