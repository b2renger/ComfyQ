# Bringing another machine up to date

For a machine that already has ComfyQ and ComfyUI on its drive, and is behind this repository. Written 2027-01-01 for the step to
ComfyUI 0.50.0. A new machine, or one you would rather replace whole, gets a copy of the drive: [Copying a prepared drive](cloning-the-drive.md).

Most of it is waiting for downloads, about 8 GB of models. Nobody can book on the machine meanwhile.

## 1. Free the machine

On the machine's admin page (`http://localhost:5173/admin`): **Stop serving**, if it serves. Then **Manage ComfyUI → Stop ComfyUI**.
Close the ComfyQ window.

## 2. Get the new ComfyQ

In a terminal, in the `ComfyQ` folder of the drive:

```
git config --global --add safe.directory "*"
git pull
```

The first line is needed once for each Windows account: without it, git refuses a drive that another computer prepared.

If `git pull` refuses because of files that end in `.runtime.json`, they are the times measured on that machine. What to do, in three lines:
[Troubleshooting](troubleshooting.md#git-pull-refuses-because-of-a-runtimejson). Do not use `git stash pop` for them.

Then double-click **Start-ComfyQ.bat**. It installs what changed by itself, and opens the page.

## 3. Update ComfyUI

**Maintenance → Updates**, in admin mode:

1. **Check for updates**, then **Update ComfyUI**. It lands on the newest stable release; the cards of today are tested on **0.50.0**.
   If a later one is offered, read [the ComfyUI notes](context/comfyui.md) first.
2. Under **Node packs** on the same panel: **Update** beside **comfyui_dust**. The Dust cards stop with an error on ComfyUI 0.50.0 until it is done.

Do **not** run the portable's own `update_comfyui_and_python_dependencies.bat`: it replaces torch, and the 3D cards stop working.

## 4. Install the three new packs

**Manage ComfyUI → Node packs** lists what the library needs and does not find. Three came lately: one for the
twelve *Motion graphics* cards, one for *Give a thing in a film another colour · SAM 3.1*, and one that no card asks for, so that list does
not name it: it corrects the 3D models that ComfyUI saves too dark ([what it does](forks.md)). Under **Install a pack by URL**, one after the other:

```
https://github.com/b2renger/ComfyUI-Code2Video
https://github.com/b2renger/ComfyUI-PreciseVideoEdit
https://github.com/b2renger/ComfyUI-MeshMaterialFix
```

Then press **pip** beside **ComfyUI-Code2Video** in the list of installed packs: it needs about twenty small packages, and none of them touches torch.
The two others need none.

## 5. Put the repairs back, and restart

**Maintenance → Maintenance scripts**, in this order: **Repair the ComfyUI install**, **Re-apply the custom-node fixes**,
**Re-apply the comfy-kitchen fixes**. Read the last line of each: it says what was done, or FAILED with the reason.
Then **Restart ComfyUI**. Its log then has the line `[MeshMaterialFix] on: paint, points, metal, white.`

## 6. Fetch the missing models

In the library, a card with a red label lacks a model: open the label, and press **fetch to rig**. Coming from the library of
30 December 2026, it is about 8 GB:

| Card | File, in `ComfyUI/models/` | Size |
|---|---|---|
| Enlarge a picture 2× or 4×, in seconds · Kandinsky ImageSR 2.0 | `diffusion_models/Kandinsky-ImageSR-2.0-INT8-ConvRot.safetensors` | 4.0 GB |
| the same | `vae/ae.safetensors` | 0.3 GB |
| Write subtitles under a clip from what is said in it | the folder `whisper/whisper-large-v3-turbo/` | 1.6 GB |
| Replace a person in a video with someone from a picture · MiniMax H3 | `loras/h3_character_swap_v1.5.safetensors` | 0.2 GB |
| Restyle a film, one picture first · FLUX.3 Klein, LTX 2.5 | `loras/LTX25_Ripple_v11.safetensors` | 0.7 GB |
| Take signs and other still things out of a film · LTX 2.5 | `loras/ltx-2.3-22b-ic-lora-in-outpainting-0.9.safetensors` | 1.3 GB |

The last one is behind a licence page, accepted on 2 January 2027 with the account whose token ComfyQ uses. On a machine with the token of another
account, accept it first on [its page](https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-In-Outpainting).

The Whisper folder cannot be fetched with the button, because it is a folder. Copy it from a machine that has it, or take the files from
[its page](https://huggingface.co/openai/whisper-large-v3-turbo/tree/main): `model.safetensors` and the small `.json` and `.txt` files,
not the `.bin` nor the `.fp32` ones. Its card also needs `transformers` 4.56 or later, which ComfyUI does not ask for:

```
ComfyUI_windows_portable\python_embeded\python.exe -s -m pip install transformers==4.57.3
```

Once the Kandinsky card works, its old folder `models/kandinsky_sr/` (9.8 GB) and its old pack `ComfyUI-FL-KandinskySR` serve nothing.

## 7. Check

- **Manage ComfyUI → Node packs** says that every node is installed, and no card in the library has a red label.
- Run one card of each kind that the class will use. To be sure of all of them: **Maintenance → Run the whole library**, for a night.
- A card without a time for this machine's graphics card still works. **Calibrate** gives it one.
- **Activate & serve** a card, book it from a phone or another computer, and look at the result.

## ComfyQ Discovery, on each person's computer

It is not part of the machine. On Windows and Linux the app finds version 2.4.0 by itself at its next start, and asks to restart. On a Mac, download it
again from the [Releases page](https://github.com/b2renger/ComfyQ/releases/latest). It works with machines that are not updated yet: those show fewer pictures.

## What a pull does not bring

**The examples.** The *Examples* tab of the student page shows results kept on each machine's drive: the pictures and films are
not in git. To have the examples by speciality on another machine, run them there (two hours for the six fields on an RTX PRO 6000),
in admin mode, with nobody using the machine:

```
node tools/test-suite/run-suite.cjs speciality-interior --data-dir server/data/specialities/interior
node tools/maintenance/seed_examples.cjs --speciality interior --replace
```

and the same for `industrial`, `scenography`, `transportation`, `uxui` and `graphic-motion`. They need no file but what came with the pull.
Or copy the drive.
