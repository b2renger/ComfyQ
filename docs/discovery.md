# ComfyQ Discovery

A small desktop app that shows every ComfyQ machine on the network: what each one can make, with an example, how busy it is, and one click to book on it. Its **Gallery** shows what you made, whatever the machine, and what everybody made. Teachers use it to see the whole building; students use it to find a free machine. It needs no setup and no central server.

It only looks, downloads and opens pages: it sends no command to a machine. A machine's page opens in a tab of the app, and it is the normal ComfyQ page, so you book there as in a browser.

## Install

You need **Windows 10** or newer, **macOS 13** (Ventura) or newer, or **Linux** (Ubuntu 22.04 or similar). On Windows and Linux: an ordinary 64-bit PC, not one with an ARM processor. Take the newest installer from the [Releases page](https://github.com/b2renger/ComfyQ/releases):

| System | File | The first time |
|---|---|---|
| **Windows** | `.exe` | *Windows protected your PC* appears: click **More info → Run anyway**. |
| **Mac, Apple chip** (M1 and later) | `.dmg` with `-arm64` in its name | Right-click the app → **Open** → **Open**. On macOS 15 (Sequoia): **System Settings → Privacy & Security → Open Anyway**. |
| **Mac, Intel** | `.dmg` without `-arm64` | The same. |
| **Linux** | `.AppImage` | Make it executable (`chmod +x`), then run it. |

The warnings appear because the app is not signed with a paid certificate.

- **Mac with macOS 12 (Monterey):** take [version 2.1.2](https://github.com/b2renger/ComfyQ/releases/tag/v2.1.2), the last one that opens there.

- **Mac, macOS 15 or newer:** when it asks whether ComfyQ Discovery may find devices on your local network, press **Allow**. Without it the list stays empty. To change it later: **System Settings → Privacy & Security → Local Network**.
- **Mac, still blocked?** Run `xattr -cr '/Applications/ComfyQ Discovery.app'` in a terminal.
- **Linux, nothing happens or a FUSE error?** Install FUSE 2: `sudo apt install libfuse2` (Ubuntu 22.04, Mint 21) or `libfuse2t64` (Ubuntu 24.04, Mint 22). Or run it without FUSE: `./ComfyQ-Discovery-<version>.AppImage --appimage-extract-and-run`. If it complains about the SUID sandbox, add `--no-sandbox`.

**Updates.** On Windows and Linux the app downloads a new version by itself. Then **Restart to update** appears at the top of the window; if you do not press it, the update is installed when you close the app. On a Mac the button says **Download** and opens the page with the new version. **⚙ Settings** shows the version and has **Check for updates**.

## What you see

![ComfyQ Discovery with three machines: one with its queue opened, one that needs a password, one that works with sound](images/discovery.webp)

### Your name

The first time it starts, the app asks for your name. Every machine you open from it then knows you: you book under that name without typing it again, and the Gallery finds your results on all of them. It is no password: everybody on the network can see it.

- **Later** closes the question. The Gallery asks again when you press **Mine**.
- **⚙ Settings → Your name** changes it. A machine that is already open keeps the old name until you close its tab and open it again.
- On a computer you share, press **Not you?** in the page of a machine, or change the name in Settings. A name typed in a page becomes the one of the whole app, which says so.

### Machines and workflows

One card for each workflow a machine serves. From top to bottom:

- **What goes in → what comes out**: a real example, made with this card, whole and drawn as in the page of the machine. A film plays without sound, a sound has a small player, a 3D model turns under the mouse, and the layers of a picture stand apart and join under the pointer. When the machine has no example of the card, the one of another machine is shown. An icon stands there when none has one.
- **What it is for**, then the name of the model, then two lines about it.
- **Free now**, or how many wait; how long one result takes; which machine it is. **Password required** means the machine is kept for one group.
- **Open** shows the machine's page in a tab, to book there. A click anywhere on the card does the same.
- **More information** explains the card: the example in large, what you give, what you get, and links to the guides that help you write a good prompt.
- **Machine and queue**, folded: the computer's name and address, its graphics card and memory, how many people are connected, and the jobs that run and wait. **Copy the student link** copies the address of this card's page, to send to a class.

**Find a card.** The filters above the cards add up:

- **All machines**: the cards of one machine.
- **You give**: what you have, for example *Picture*. Choose two for a card that takes both. Then **Only cards that ask for nothing else** appears beside the machines: with *Prompt or text*, it leaves the cards that start from words alone.
- **You get**: what you want, in the same way: *Film* and *Sound* together leave the cards that give both.

The number on each button says how many cards it would leave, and **All** empties its row. **Clear the filters** shows every card again.

*This machine* marks the computer you are on. A machine that serves nothing is below, under *Nothing to book here right now*. Its small card says why:

| It says | It means |
|---|---|
| **On standby (admin)** | A teacher is setting it up. |
| **Ready** | It is on, but serves no card. |
| **Not responding** (also on the large cards) | Nothing heard for 30 seconds: off, asleep or restarting. The card is dimmed, and goes after 2 minutes (10 for a machine you added yourself). |

A machine running a teacher's batch takes no booking, so it is hidden until the batch ends; the line under the title counts it (*1 hidden while running a batch*).

Click a card again if its page did not open: a machine that was restarting is then loaded again.

### Gallery

![The Gallery of ComfyQ Discovery, on the examples of transportation design: each tile shows what went in, a sketch or a photo, and what came out: a picture, a 3D model or a film](images/discovery-gallery.webp)

The second tab shows the results of every machine in the list, the newest first: pictures, films, sounds, 3D models and texts. A job is one tile, with all it gave. You use a result where it is: turn a 3D model, play a sound, let a film run under the pointer.

- **Mine or everyone's:** the tab opens on **Mine**, what was made under your name on any machine. Capitals and accents do not matter. **Everyone's** shows all of it, and adds a list of persons to choose from.
- **Find one:** type a word of the prompt, a card or a model; under *Everyone's* a person's name too. You can also choose a kind, a machine or a card; the choices add up.
- **Look at one:** click it. You see it in large, as on the machine's own page, with its prompt, who made it, where and when. The ← and → keys go to the one before and the one after. **Download** saves the file; a result of several files, such as the tracks of a song, has a button for each. **Copy the text** copies what was written.
- **Make an example again:** open it, then **Download the ingredients**. The zip holds the files that went in, every setting and the seed, and a `README.txt` that fills the form in with the names it shows. Open the same card on any machine that has it, upload the files and copy the values. Every example and every Benchmark result has the button. People's own work does not: the Gallery never shows what they sent.
- **See the examples:** the results made to show what a card does are hidden at first, because they are nobody's work. Each shows what went in, an arrow, and what came out. The block **Examples** has two rows. **Display** shows them with the rest, or **Only examples**. **Speciality** keeps those made for one field of study, such as *Scenography*; with *Only examples* they are in the order of the field's project. **Benchmark** keeps those made for no field: each card, tried in the same way. The number counts what the other filters leave: a field with *0* has nothing that fits them. Click **Examples** to fold the block; it then still says what is chosen.

An example that several machines have is shown once. Choose a machine to see those it has.

Everybody on the network sees these results, as on the machine's own page. Of people's work it shows the results only, never the files they sent. A line under the filters names each machine whose results are missing: it needs a password, a teacher is setting it up, or it did not answer. A result deleted on its machine goes from the Gallery too, at the latest when you press **Refresh**. Of a machine with a long history you see about the 2,000 newest; the examples, and what was made under your name as you write it now, go further back.

### Two machines, one identity

**⚠ Shares its identity with another machine** means two machines have the same ComfyQ id, usually after copying a drive between computers with the same Windows name. On one of the two: close ComfyQ, delete the `"id"` line under `"instance"` in `config.json`, and start ComfyQ again. Renaming the machine in the admin panel does not change its id.

## A machine is missing?

Go down the list and stop when it appears:

1. **Is ComfyQ running on it?** Its page must open: `http://<machine>:5173`.
2. **Is it announced?** In its admin panel, **Manage server → Network presence** must be on. Off, the machine does not answer the search either.
3. **Wait two minutes.** The app searches again every minute, and one search takes about 50 seconds, up to about 2 minutes on a large network. **⚙ Settings → Refresh** starts one at once (it is grey while one is running).
4. **Firewall of the machine:** allow **Node.js** on *Private* networks, or open **TCP 5173** (the page) and **TCP 3000** (the search, the pictures and the Gallery).
5. **Firewall of your own computer:** if Windows asks about *ComfyQ Discovery*, allow it on *Private* networks: the announcements come in on **UDP 41999**. On a Mac, see *Local Network* above.
6. **Another network?** Open **⚙ Settings** and use **Add a machine** with its address, or the address of its page. The app remembers it. To search a whole range, set **Search range** and press **Apply**.

*Network problem: bind …* at the top means that another program on your computer holds the port of the announcements. The search still finds the machines. Restarting the computer usually frees it.

If two networks have no route between them, no setting helps: the machine must be reachable. Test it with `http://<machine>:3000/federation/self` in a browser: it should answer with a page of text.

---

The rest of this page is for technicians and developers.

## How machines are found

The app looks in three ways at once, because school networks often block broadcasts:

1. **Announcements.** Every ComfyQ machine sends a small status message about every 5 seconds, by UDP: once to the multicast group `239.255.42.99:41999`, by the network card the system picks, and to the broadcast address of each of its networks.
2. **A search.** The app asks `http://<address>:3000/federation/self` at each address, in this order: its own /24, the **Search range**, the built-in range `10.10.14.1`–`10.10.18.254` (the lab where ComfyQ was made), then the rest of each local network. It asks at most **4,096 addresses**; on a larger network, the end of the list is skipped. Machines it found are then asked every 5 seconds. The cards and the machine's examples are asked for when it appears, serves something else or leaves its admin mode, then every hour; the results only while the Gallery is open. A machine with an older ComfyQ cannot describe its cards: the app then reads the booking form and the examples, and asks again every ten minutes, in case it was updated. Turn the search off with **Find machines automatically**.
3. **Machines you added** by address or by name, asked every 5 seconds.

What a machine sends is data from the network, and any device can send some. So a card's link goes to the address the message came from, not to one written in it, and a message that copies another machine's id gets a card of its own. What a machine answers about its cards (`/federation/cards`) and its results (`/jobs`) is cut to a fixed shape before it is shown, and the window loads nothing but the files (`/images`, `/input-media`) of the machines in its list, by name. Your name is kept in `fleet-config.json` and goes to the pages you open, into the same place where the page itself keeps it. The page in a tab may use the full screen and the clipboard, nothing else (no camera, no microphone), and a link to another site opens in your browser.

The Search range **adds** to the search; it cannot narrow it. For a fixed installation, add ranges with the `COMFYQ_FED_SCAN` environment variable (comma-separated, for example `10.10.16.0/23`) or a `scanRanges` list in `fleet-config.json`. That file is in the app's data folder: a `ComfyQ Discovery` or `comfyq-desktop` folder under `%APPDATA%` (Windows), `~/Library/Application Support` (macOS) or `~/.config` (Linux).

On the machine's side, announcing is on by default, in admin mode too. **Network presence** in the admin panel, or `federation.enabled: false` in `config.json`, turns it off: no announcement, and `/federation/self` answers 404. The group, port and interval are under `config.federation`; if you change the group or the port, give the app the same with `COMFYQ_FED_GROUP` and `COMFYQ_FED_PORT`.

## Run it from the source

```bash
npm run desktop:install   # once: installs Electron in desktop/ (the main install leaves it out)
npm run desktop           # start the app
```

*"Electron failed to install correctly"*: run `npm run desktop:install` again.

The Gallery draws results with the components of the student page, built into one file beside the page of the app. `npm run desktop` builds it each time. Without that file the app works, and the Gallery draws each result simply: a still for a 3D model, a player for a sound.

## Building and releasing (maintainers)

The desktop app is packaged with **electron-builder** and updates via **electron-updater**, pulling
releases from this public GitHub repo (no token needed on the client). Cutting a release is one
command, run from `desktop/` on `main`:

```bash
cd desktop
npm run release:patch     # or release:minor / release:major
```

That bumps `desktop/package.json`, commits the version bump, tags `vX.Y.Z`, and pushes **`main`
together with the tag**, both or neither — so every unpushed commit on `main`
goes to GitHub with it; push or set aside anything that is not ready first. It refuses to run on any
branch but `main`, or when `main` on GitHub has commits this copy lacks. A GitHub Actions
workflow ([.github/workflows/release.yml](../.github/workflows/release.yml)) then runs the app's test,
builds the viewers of the Gallery from `client/` (a release without them stops there),
builds installers for **Windows, macOS, and Linux** into a **draft** release, checks that every file the
`latest*.yml` update manifests name is there, and publishes it. If one system fails, the draft stays a
draft and nobody is offered it: re-run the failed job on GitHub. Installed apps pick the update up on
their next launch.

Notes:
- `release:*` runs [desktop/scripts/release.mjs](../desktop/scripts/release.mjs), which first checks you are
  on `main`, that the version files are clean and that GitHub's `main` holds nothing new (an abort changes nothing, so re-running after it does
  not skip a version), then bumps with `npm version --no-git-tag-version` and does the commit/tag/push
  itself (`npm version`'s own git step is unreliable here). The release commit holds only `package.json`
  and `package-lock.json`; any other change, staged or not, stays out of it.
- A local `npm run dist` (in `desktop/`) builds an unsigned installer for the host OS only, in
  `desktop/dist/`: handy for a quick check. Add `-- -c.extraMetadata.version=<x.y.z>` to give it a number
  between the current release and the next, so that it updates itself to the next one.
- **Code signing.** Windows + Linux are **unsigned** (SmartScreen/Gatekeeper warn on first run). macOS is
  **ad-hoc code-signed** in CI ([desktop/scripts/afterPack.cjs](../desktop/scripts/afterPack.cjs)) so the app
  launches with a one-time bypass instead of the dead-end *"damaged"* error — but it is **not notarized /
  not Developer-ID**, so **macOS auto-update still won't apply** (Squirrel.Mac needs a stable signature);
  Mac users re-download from Releases to update. Add a real Developer-ID cert + notarization as CI secrets
  to enable macOS auto-update. Windows + Linux auto-update fine.

---
