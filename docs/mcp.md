# ComfyQ's MCP server: the contract

For whoever connects to it: Open WebUI (through LlmOnLan), the Open WebUI tool that sends the chat's files, or
any MCP client. Why it is built this way, and the owner's decisions: [mcp-plan.md](mcp-plan.md). The code:
[server/mcp/](../server/mcp/), [server/federation/peers.js](../server/federation/peers.js).

## Connecting

- **Address:** `http://<any ComfyQ machine>:3000/mcp`. Every machine answers, in admin mode too, and lists the cards of
  every ComfyQ machine it can reach, so one connection is enough.
- **Transport:** Streamable HTTP, `POST` only, stateless: no session, and every answer is plain JSON
  (`GET` and `DELETE` answer 405). MCP protocol 2025-11-25 (the official JS SDK 1.32.3). Checked with the Python
  `mcp` 2.3.0 library, which Open WebUI 0.14.3 uses, connecting the way Open WebUI connects (it first probes for
  the newer stateless protocol, then falls back to the handshake).
- **Key:** none while the machine has no access password. With one: `Authorization: Bearer <the access password>`,
  or the token `POST /access/login` gives for it, or that token as `x-access-token`. A wrong or missing key: 401.
- **Open WebUI** (LlmOnLan's shell sets its tool servers in `TOOL_SERVER_CONNECTIONS`, [docs/context/owui-contract.md](https://github.com/b2renger/LlmOnLan/blob/main/docs/context/owui-contract.md)
  in LlmOnLan). An entry like the Computer's: `{"type": "mcp", "url": "http://<machine>:3000/mcp", "auth_type":
  "bearer", "key": "<access password, or empty>", "config": {"enable": true}, "info": {"id": "comfyq", "name":
  "ComfyQ", "description": "Make pictures, videos, sounds and 3D models on the school's ComfyQ machines."}}`.
  **Not yet tried in a real Open WebUI** (see "Checked" below).

## Names

| Thing | Form | Example |
|---|---|---|
| A machine | the first 8 characters of its id | `f9097458` |
| A card | `<workflow id>@<machine>` | `video_edit_ltx2_5_layout_to_render@f9097458` |
| A job | `<job id>@<machine>` | `034fd1d8-deb4-4f6d-abd6-ed318ed3efc5@f9097458` |
| An uploaded file | `upload:<name ComfyQ gave it>` | `upload:comfyq_session__1797957579418_981071__photo.png` |
| A result of a job | `job:<job id>#<n>`, n from 1, on the same machine | `job:034fd1d8-deb4-4f6d-abd6-ed318ed3efc5#1` |

## The tools

Every answer is one text item holding JSON (Open WebUI parses it), plus, for a finished job, its pictures and
sounds as MCP `image` and `audio` items, which Open WebUI stores and shows in the chat. A refusal is an `isError`
result whose text is a sentence for the person (what is missing, what to change).

| Tool | Arguments | Answer |
|---|---|---|
| `comfyq_list_cards` | `kind?` (a word matched against the kind and the title: "picture", "video", "sound", "3D"…) | `machines`: each with `machine`, `name`, `status` (serving, being set up, locked, older ComfyQ without MCP, did not answer…) and `address` for those that answer. `cards`: `card`, `machine`, `title`, `model`, `kind`, `does`, `give` (what to give, in order), `typical`, `queue`. |
| `comfyq_card_guide` | `card` | `title`, `model`, `kind`, `summary`, `typical`, `promptGuides` (label, url, tip), `askFor` (numbered: what to ask the person for, in order), `inputs` (each: `key`, `label`, `type`, and `file`/`required`/`fitInside` for a file, or `isThePrompt`, `default`, `choices`, `min`/`max`/`step`, `seed`, `onlyWhen`), `about` (the technical description). |
| `comfyq_upload` | `card`, `filename` (with its extension), `data_base64` | `file` (an `upload:` reference), `kind`. The file lands on the card's machine. |
| `comfyq_generate` | `card`, `name`, `prompt?`, `files?` {input key: reference}, `settings?` {input key: value}, `wait_seconds?` (default 45, at most 55) | The job's state (below). Booked in the next free place on that card's queue, after the jobs already waiting. |
| `comfyq_job` | `job`, `wait_seconds?` (default 0, at most 55) | `job`, `card`, `title`, `name`, `status`, and: waiting: `ahead`, `estimatedStart`; running: `progress` ("2/3"), `typical`; done: `results` (each `n`, `kind`, `file`, `link`, `reuse`, `shown` when it came as an item; text results as `text`); failed or cancelled: `reason` (ComfyQ's own message, as the student page shows it). |
| `comfyq_cancel` | `job`, `name` | The job's state. Only the name that booked it. |

The server's `instructions` tell a model the order: list, guide, ask the person for their name and what the guide
lists, generate, follow the job.

## Booking, as the student page books

`comfyq_generate` fills the job exactly as the booking form does, through the same function
([server/queue/booking.js](../server/queue/booking.js)):

- every setting not given takes its default; every seed is drawn fresh for the job; numbers snap to their step and
  bounds; a choice is accepted as its value or as the words the form shows for it; on/off as true/false (or yes/no);
- `prompt` goes into the card's main prompt (the one the form shows first, never a negative one). A card with a
  main prompt refuses a booking without one, rather than running its sample prompt;
- the files the card needs are checked before booking, with the form's rule for optional ones (an optional picture
  switched on by a toggle is needed only while it is on);
- an unknown setting or file input is refused, naming the card's real ones;
- the name: up to 40 characters, never `examples` or `storyboard`; it is shown on the queue (and the start of the
  prompt with it, on the network's status beacon).

## Files from the chat

ComfyQ never fetches a file from anywhere: the program that has the file sends it.

- **Through MCP:** `comfyq_upload`. The request body may be up to 64 MB, so a picture of up to 30 MB, or a short video.
- **Through HTTP, for anything larger:** `POST <machine address>/upload`, multipart, field `file` (150 MB at most; the
  access token as `x-access-token` on a locked machine). It answers `{"filename": "comfyq_session__…"}`; pass it as
  `upload:<filename>`. The machine's address is in `comfyq_list_cards` → `machines[].address`.
- **The same checks as the student page's uploads:** pictures (`.png .jpg .jpeg .webp .bmp .gif`) at most 30 MB and
  within 2048×2048 pixels (a card's input may say smaller, `fitInside`: the student page resizes pictures before
  sending them, a program must too); HEIC/HEIF refused; videos `.mp4 .webm .mov .mkv .avi`, sounds
  `.wav .mp3 .flac .ogg .aac .m4a`, 3D `.glb .gltf .obj .fbx .ply`.
- A file stays on the machine it was sent to (ComfyUI's `input/` folder, never swept): upload it to the card's machine.
- A result of an earlier job feeds the next card on the same machine with `job:<job>#<n>` (the `reuse` of a result).

## Results

- Pictures and sounds of up to 16 MB come back as MCP `image` and `audio` items: Open WebUI shows them in the chat.
- Every file also has a `link`, `http://<the address the caller used>/images/<file>`, open without a key (as the
  student page's results are). Videos, 3D files and the rest come back as links only: Open WebUI turns any other
  binary item into a line of text.

## The network

- A machine lists itself and every other ComfyQ machine it knows: those it hears on the status beacon
  (`239.255.42.99:41999`, every 5 s), used only after `GET /federation/self` at the address the datagram came from
  answers with the same id; and the addresses in `config.json` → `federation.peers` (`["10.10.17.20",
  "10.10.17.21:3000"]`), for the other subnet, where announcements do not reach. There is no panel for that list yet.
- A call for a card or a job on another machine is forwarded, as the same call, to that machine's `/mcp`, once.
- Not booked through another machine: one being set up (admin mode), one locked by an access password (connect to it
  directly, with its key), an older ComfyQ without this server (its beacon has no `mcp: true`), one not heard from
  for 30 s.

## What a booking shows and keeps

The person's name and the start of their prompt are shown on the machine's queue, to anyone who opens it, and on its
status beacon, to the network, while the job waits or runs. The machine keeps the job (name, prompt, settings,
uploaded files, results) in its history until its operator clears it.

## Checked

- `server/mcp/mcp.test.js` (67 checks): two ComfyQ stand-ins on loopback, driven through the official SDK client:
  listing across machines, guides, every refusal, uploads, booking values, chaining, waiting, cancelling,
  forwarding and its one-hop rule, the key, admin mode. `server/federation/peers.test.js` (25): forged datagrams,
  an address answering for another machine, moving, going quiet, addresses added by hand.
- Live on AN-5090-2, 2026-12-22: the six tools through the JS SDK client; one job booked on *Turn a 3D layout
  animation into a finished shot · LTX 2.5 Layout to Render* with the suite's two inputs uploaded through
  `comfyq_upload`: done in about 3 min, a 4.8 s 1984×1088 video with sound, looked at. AN-4090-2 was heard and
  listed as an older ComfyQ. The same tools through Python `mcp` 2.3.0, as Open WebUI connects.
- **Not yet:** a real Open WebUI chat; a forwarded booking between two real machines (both need this version).
