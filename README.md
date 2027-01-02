# ComfyQ

**ComfyQ lets a whole class share one powerful graphics card to make pictures, videos, sounds and 3D models with AI.**

One computer in the room has the graphics card. ComfyQ runs on it. Everyone else opens a web page, picks a free time on a shared timeline, fills in a short form and gets the result back in the page. They install nothing and need no account. Any number of people can book: the machine works through the jobs one after another.

![The page a student sees: what the machine makes at the moment, the button to schedule a job, the timeline of everyone's jobs, and their own results on the right](docs/images/student-page.webp)

Under the hood the work is done by [ComfyUI](https://github.com/comfyanonymous/ComfyUI), a well-known tool for running open AI models. ComfyUI is made for one expert at a time. ComfyQ adds what a class needs: a queue, simple forms, and a library of **135 ready-made workflows**. Everything runs on your own machine; no prompt (the text you write) and no picture is sent to an online AI service.

A few words used everywhere:

| Word | Meaning |
|---|---|
| **Machine** (or server) | The computer with the graphics card, where ComfyQ and ComfyUI run. |
| **Card** (or workflow) | One thing the machine can do, such as *Repaint a marked area from words*. It says what it does, what to give it and how long it takes. Not to be confused with the *graphics card*. |
| **Model** | The large file a card needs to do its work, often tens of gigabytes. |
| **Job** | One run of a card, booked by one person. |
| **Serving** | The machine has a card loaded and accepts bookings. |

## Which part is for you?

| You want to… | Use | Install |
|---|---|---|
| **make something** (student, participant) | the machine's web page, `http://<machine>:5173` | nothing |
| **run the session** (teacher, technician) | the admin panel, `http://<machine>:5173/admin` | ComfyQ and ComfyUI, on the machine only |
| **see every machine in the building** and open the right one | the **ComfyQ Discovery** desktop app | the app, on your own computer |
| **book by talking to a chat assistant** | any chat tool that can use outside tools through **MCP** (a common standard for that), such as Open WebUI | nothing on the machine; one connection to add in the chat tool |

`<machine>` is the machine's address on the network, for example `192.168.1.20`. ComfyQ prints it when it starts; students get it from their teacher.

## What you need

### The machine that runs ComfyQ (the server)

| | Needed | Good to know |
|---|---|---|
| **System** | Windows 10 or 11 | The code has paths for Linux, but we do not run or test it there. |
| **Graphics card** | NVIDIA, **RTX 40 series, 50 series or RTX PRO** | Ours: two RTX 4090, two RTX 5090, one RTX PRO 6000, and an older RTX A6000. The library is measured on an RTX 5090, or on the RTX PRO 6000 held to the memory of a 5090. On the older ones (RTX 30 series, RTX A6000), the workflows that make 3D models do not run, and we have not measured the others. |
| **Graphics memory (VRAM)** | **24 GB** for about half the library, **32 GB** for all of it | See the table below. |
| **Memory (RAM)** | Our machines have **128 GB** | We have not tried with less. The models (about 30 GB for a typical card) pass through it on their way to the graphics card. |
| **Disk** | About **30 GB of models** for a typical card, about **1 TB** for all of them | An SSD: loading a model reads all of it. |
| **ComfyUI** | The [Windows portable version](https://docs.comfy.org/installation/comfyui_portable_windows) (one folder, nothing to install) | Tested with 0.50.0, which 14 cards need. Some cards also need *node packs* (add-ons for ComfyUI); the admin panel lists what is missing and installs it. |
| **Node.js** | **26 LTS** (24 LTS also works, and 22 LTS from 22.12) | Not the odd-numbered releases (23, 25). |
| **Git for Windows** | To get ComfyQ, to update it and to add node packs | Not needed while it runs. |
| **Internet** | To install, to update and to fetch models | Not needed to make things, with one exception: eleven cards fetch a model the first time they run. Run a card once before the class. |

How many of the 135 cards fit, from the most graphics memory each one used when we ran it on our machines:

| Graphics memory | Cards that fit | What that covers |
|---|---|---|
| 12 GB | 43 | sound, captions, most 3D, the films drawn without AI, a few image cards |
| 16 GB | 48 | the same, and five more |
| 24 GB | 71 | most image generation and editing, almost all 3D |
| 32 GB | 135 | all of them |

ComfyUI can move part of a model to normal memory when the graphics memory is too small, so some of the others may still run, more slowly. We have not measured that.

### Everyone else (the clients)

| | Needed |
|---|---|
| **Student page and admin panel** | A recent Chrome, Edge, Firefox or Safari, on a computer, a tablet or a phone, on the same network as the machine. |
| **ComfyQ Discovery** | **Windows 10** or newer, **macOS 13** (Ventura) or newer, or **Linux** (Ubuntu 22.04 or similar), on an ordinary 64-bit PC or any Mac from those years. No graphics card needed. |
| **A chat tool** | One that accepts an MCP connection of the type *Streamable HTTP*. |

### The network

Everyone must be on the same local network as the machine: it does not work from home. The first time ComfyQ starts, Windows may ask whether **Node.js** may use the network: allow it on *Private* networks. If the page still does not open from another computer, open these ports in the machine's firewall:

| Port | Used for | Needed |
|---|---|---|
| TCP **5173** | the student page and the admin panel | always |
| TCP **3000** | Discovery (its search, its pictures, its Gallery), and chat tools (MCP) | for Discovery and chat |
| UDP **41999** | the machines' announcements. Open it on the computers that receive them: those with Discovery, and the other ComfyQ machines | recommended |
| TCP **8188** and up | ComfyUI's own page | only if you turn on *Expose ComfyUI to the LAN* |

⚠ ComfyQ is made for a **trusted local network**. It uses plain HTTP, and anyone who can open the page sees every job, its prompt and its pictures. Do not put it on the internet.

## Get started

### Set up the machine

1. Install [Node.js 26 LTS](https://nodejs.org/) and [Git for Windows](https://git-scm.com/download/win). Unpack the [ComfyUI portable version](https://docs.comfy.org/installation/comfyui_portable_windows) on a drive with room for the models, for example as `D:\ComfyUI_windows_portable`.
2. Get ComfyQ. Open the folder it should go in (`D:\` for example), right-click in it, choose *Open in Terminal* (on Windows 10, *Open Git Bash here*), and type:

   ```bash
   git clone https://github.com/b2renger/ComfyQ.git
   ```

3. Double-click **`Start-ComfyQ.bat`** in the ComfyQ folder. The first start installs what it needs, which takes a few minutes. Then the admin panel opens. Keep the black window open: closing it stops ComfyQ.
4. ComfyQ looks for ComfyUI on your drives by itself. If it does not find it, give the paths under **Manage ComfyUI → ComfyUI settings** and press **Check paths**.
5. Set a password under **Manage server → Admin password**. Without one, anyone on the network can use the admin panel.
6. Under **Workflows**, choose a card. A small label on it says whether its models are on the disk. If not, open the label and press **fetch to rig** beside each missing one: it downloads to this machine, which can take an hour or more on a slow connection.
7. Press **Activate & serve**. Give your class the address printed in the black window.

The whole admin panel is described in the [admin guide](docs/admin-guide.md). Did you receive a drive with everything on it? Install only Node.js and Git, skip step 2 and go on with step 3: ComfyQ, ComfyUI and the models are already on the drive.

### Book a job

1. Open `http://<machine>:5173` and type your name. (If you see an admin panel instead, the machine is not serving yet: ask your teacher.)
2. Read what the card does, and press **See an example**.
3. Press **Schedule a job**, choose *as soon as possible* or a free time, and fill in the form.
4. Follow your job on the page: it waits its turn, then shows the time left. When it is done, open it to look at it, download it or start again from the same settings. **Download what you want to keep**: the results on the machine can be cleared between classes.

More in the [student guide](docs/student-guide.md).

### Find every machine: ComfyQ Discovery

Download the installer from the [Releases page](https://github.com/b2renger/ComfyQ/releases) (`.exe` for Windows, `.dmg` for macOS, `.AppImage` for Linux) and open it. Each machine appears with what it can make, an example of it, and how busy it is; click one to book on it. The **Gallery** tab shows what you made on any of them, and what everybody made.

![ComfyQ Discovery with three machines: one with its queue opened, one that needs a password, one that works with sound](docs/images/discovery.webp)

![The Gallery of ComfyQ Discovery, on the examples of transportation design: each tile shows what went in, a sketch or a photo, and what came out: a picture, a 3D model or a film](docs/images/discovery-gallery.webp)

The app is not signed, so Windows and macOS warn you the first time. [The Discovery guide](docs/discovery.md) says what to press, and what to do on a school network that hides the machines.

### Book from a chat

Add an MCP connection in your chat tool:

- **Address:** `http://<machine>:3000/mcp`. One machine is enough: through it, the assistant also sees the other machines it can reach.
- **Type:** Streamable HTTP.
- **Key:** none, unless the machine has a student access password: then that password (as a *Bearer* token).

Then ask in your own words, for example *"What can the machines make?"* or *"Make a poster of a lighthouse at night, my name is Ada."* The assistant chooses a card, books it and waits up to a minute; if the job takes longer, ask it again later. It gives you your picture, and links to sounds, videos and 3D models. Details and limits: [docs/mcp.md](docs/mcp.md).

## How a session works

The machine is always in one of two modes:

- **Admin mode:** you are preparing it. Nobody can book.
- **Student mode:** it is *serving*. One card is loaded and everyone can book it. If the graphics card has room, **Serve alongside** adds a second one with its own queue, and both work at the same time. The motion graphics cards (titles, charts, maps, subtitles) are light: tick the ones you want and serve them all with one button.

**Activate & serve** starts serving; **Stop serving** or **Reset to admin** stops it. Three things are worth knowing before a class:

- **ComfyQ does not start with Windows.** After a restart, double-click `Start-ComfyQ.bat`; it goes back to serving the same card.
- **Closing the black window does not stop ComfyUI**, which keeps the graphics card busy. To free the card: **Reset to admin**, then **Manage ComfyUI → Stop ComfyUI**, then close the window.
- **A name is not a login.** People type any name they like, and someone who types yours can manage your jobs. To keep a machine for one group, set a student access password under **Manage server → Student access**.

## Something is wrong?

| What you see | Try |
|---|---|
| The page does not open from another computer | Check the address and the firewall (*The network*, above). Both must be on the same network. |
| Discovery shows no machine | Many school networks block announcements: add the machine by its address ([how](docs/discovery.md)). |
| The machine started in admin mode | That is normal, unless it was serving when it stopped ([why](docs/troubleshooting.md#server-starts-in-admin-mode-unexpectedly)). |
| A card says models are missing | Open that label and press **fetch to rig** ([more](docs/admin-guide.md#getting-models-onto-the-machine)). |
| A job never ends | **Stop & kill all** in the admin panel. It cancels every job. |

The full list: [troubleshooting](docs/troubleshooting.md).

## All the guides

| For | Guide |
|---|---|
| Students | [Student guide](docs/student-guide.md) |
| Teachers and technicians | [Admin guide](docs/admin-guide.md) · [Troubleshooting](docs/troubleshooting.md) · [Discovery](docs/discovery.md) · [Bringing another machine up to date](docs/updating-a-machine.md) · [Copying a prepared drive](docs/cloning-the-drive.md) |
| Choosing a card | [Which workflow for which job](docs/workflow-assessment.md) (measured in November 2026) |
| Many jobs at once | [Batch tables](docs/batch-format.md) · [Storyboards](docs/storyboard-format.md) (experimental) |
| Chat tools | [The MCP server](docs/mcp.md) |
| Developers | [How it is built, and working on it](docs/development.md) · [CLAUDE.md](CLAUDE.md) (project memory) · [PROJECT-HISTORY.md](PROJECT-HISTORY.md) (engineering log) |

## Thanks

[ComfyUI](https://github.com/comfyanonymous/ComfyUI) · [vis-timeline](https://visjs.github.io/vis-timeline/docs/timeline/) · [Lucide](https://lucide.dev/), and the authors of every model and node pack the cards use.
