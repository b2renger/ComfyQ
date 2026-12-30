# ComfyQ Discovery

A small desktop app that shows every ComfyQ machine on the network: which card each one serves, how busy it is, and one click to book on it. Teachers use it to see the whole building; students use it to find a free machine. It needs no setup and no central server.

It only looks and opens pages: it sends no command to a machine. A machine's page opens in a tab of the app, and it is the normal ComfyQ page, so you book there as in a browser.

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

![ComfyQ Discovery with three machines: one serving a picture card with a queue, one reserved behind a password, one on standby](images/discovery.png)

One tile for each card a machine serves; a machine that serves nothing has one tile too.

- **Name and address.** The button beside the address copies the link to the student page of this card, to send to a class. A machine that serves nothing has no link to copy. *This machine* marks the computer you are on.
- **What it serves**, with a short description, the jobs running and waiting, and how many people are connected. Click the tile to book.
- **The graphics card and the memory**, and **🔒 Password required** when the machine is kept for one group.
- **Its state:**

| It says | It means |
|---|---|
| **Running a workflow** | It serves this card. You can book, also when nobody is using it at the moment. |
| **On standby (admin)** | A teacher is setting it up. Nothing to book. |
| **Ready** | It is on, but serves no card. Nothing to book. |
| **Not responding** | Nothing heard for 30 seconds: off, asleep or restarting. The tile is dimmed, and goes after 2 minutes (10 for a machine you added yourself). |

A machine running a teacher's batch takes no booking, so it is hidden until the batch ends; the line under the title counts it (*1 hidden while running a batch*).

Click a tile again if its page did not open: a machine that was restarting is then loaded again.

**⚠ Shares its identity with another machine** means two machines have the same ComfyQ id, usually after copying a drive between computers with the same Windows name. On one of the two: close ComfyQ, delete the `"id"` line under `"instance"` in `config.json`, and start ComfyQ again. Renaming the machine in the admin panel does not change its id.

## A machine is missing?

Go down the list and stop when it appears:

1. **Is ComfyQ running on it?** Its page must open: `http://<machine>:5173`.
2. **Is it announced?** In its admin panel, **Manage server → Network presence** must be on. Off, the machine does not answer the search either.
3. **Wait two minutes.** The app searches again every minute, and one search takes about 50 seconds, up to about 2 minutes on a large network. **⚙ Settings → Refresh** starts one at once (it is grey while one is running).
4. **Firewall of the machine:** allow **Node.js** on *Private* networks, or open **TCP 5173** (the page) and **TCP 3000** (the search).
5. **Firewall of your own computer:** if Windows asks about *ComfyQ Discovery*, allow it on *Private* networks: the announcements come in on **UDP 41999**. On a Mac, see *Local Network* above.
6. **Another network?** Open **⚙ Settings** and use **Add a machine** with its address, or the address of its page. The app remembers it. To search a whole range, set **Search range** and press **Apply**.

*Network problem: bind …* at the top means that another program on your computer holds the port of the announcements. The search still finds the machines. Restarting the computer usually frees it.

If two networks have no route between them, no setting helps: the machine must be reachable. Test it with `http://<machine>:3000/federation/self` in a browser: it should answer with a page of text.

---

The rest of this page is for technicians and developers.

## How machines are found

The app looks in three ways at once, because school networks often block broadcasts:

1. **Announcements.** Every ComfyQ machine sends a small status message about every 5 seconds, by UDP: once to the multicast group `239.255.42.99:41999`, by the network card the system picks, and to the broadcast address of each of its networks.
2. **A search.** The app asks `http://<address>:3000/federation/self` at each address, in this order: its own /24, the **Search range**, the built-in range `10.10.14.1`–`10.10.18.254` (the lab where ComfyQ was made), then the rest of each local network. It asks at most **4,096 addresses**; on a larger network, the end of the list is skipped. Machines it found are then asked every 5 seconds. Turn the search off with **Find machines automatically**.
3. **Machines you added** by address or by name, asked every 5 seconds.

What a machine sends is data from the network, and any device can send some. So a tile's link goes to the address the message came from, not to one written in it, and a message that copies another machine's id gets a tile of its own. The page in a tab may use the full screen and the clipboard, nothing else (no camera, no microphone), and a link to another site opens in your browser.

The Search range **adds** to the search; it cannot narrow it. For a fixed installation, add ranges with the `COMFYQ_FED_SCAN` environment variable (comma-separated, for example `10.10.16.0/23`) or a `scanRanges` list in `fleet-config.json`. That file is in the app's data folder: a `ComfyQ Discovery` or `comfyq-desktop` folder under `%APPDATA%` (Windows), `~/Library/Application Support` (macOS) or `~/.config` (Linux).

On the machine's side, announcing is on by default, in admin mode too. **Network presence** in the admin panel, or `federation.enabled: false` in `config.json`, turns it off: no announcement, and `/federation/self` answers 404. The group, port and interval are under `config.federation`; if you change the group or the port, give the app the same with `COMFYQ_FED_GROUP` and `COMFYQ_FED_PORT`.

## Run it from the source

```bash
npm run desktop:install   # once: installs Electron in desktop/ (the main install leaves it out)
npm run desktop           # start the app
```

*"Electron failed to install correctly"*: run `npm run desktop:install` again.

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
