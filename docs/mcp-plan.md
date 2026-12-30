# ComfyQ's MCP server: booking from Open WebUI

**Asked by the owner, 2026-12-22:** *"I would like to develop a MCP for comfyQ. I want other models from
LLMonLan (https://github.com/b2renger/LlmOnLan) to be able to book jobs on comfyQ from the OWUI interface."*

Status (2026-12-22): **steps 1 to 3 and 5 built, step 4 half done.** (2026-12-23: a blind review found 15 things, among them a batch's jobs cancellable by their reserved name and the prompt going into a switched-off field; fixed and tested, [mcp.md](mcp.md) → Checked.) Live on AN-5090-2: one job booked through
the MCP and looked at, and the same tools through the Python library Open WebUI uses. Not yet: a real Open WebUI
chat (the owner's tool for the chat's files comes with it), and a booking forwarded between two real machines
(each needs this version). (2026-12-29: LlmOnLan answers Open WebUI's ComfyQ tool with this server, through its own app
on the person's computer; one picture made that way. Not released there yet, and files from the chat wait. 2026-12-30: a
second blind review, 14 findings fixed.) The contract as built: [mcp.md](mcp.md). Changed from this plan while building: a call
waits at most 55 s, not 120 (the SDK clients give up after 60 s: measured); `comfyq_list_cards` gives each
machine's `address`, for a direct `POST /upload` of a large file.

## Decided by the owner (2026-12-22)

1. **Every machine, network-wide.** Each ComfyQ server answers MCP at `http://<machine>:3000/mcp`. Its tools
   list the cards of every ComfyQ machine it can reach (its own, the machines it hears announce themselves, and
   addresses added by hand for the other subnet) and book on the chosen one. Open WebUI needs ONE connection,
   to any machine, and the model sees one set of tools.
2. **Pictures and other files come from the chat box, through a tool the owner builds for Open WebUI** ("like
   Blender MCP"). So ComfyQ's MCP must take files from a program: an upload that answers with a reference, and
   that reference in the booking. ComfyQ does not try to reach Open WebUI's files itself.
3. **Jobs carry the person's name, asked in the chat.** The model asks for it and books under it, as the
   student page does. The name shows on the queue, to the network too (the beacon carries it).
4. The door: when a machine has an access password, the Open WebUI connection carries it as its key; when none
   is set, the MCP is open like the student page. (The owner did not ask for a separate key.)

## What Open WebUI does with an MCP server (read in its code at v0.14.3, 2026-12-22)

LlmOnLan pins Open WebUI 0.14.x and already connects it to MCP servers (`TOOL_SERVER_CONNECTIONS`,
`type: "mcp"`, its own Computer at `127.0.0.1:41995/mcp`). In `backend/open_webui/utils/`:

- **Results.** An MCP result's `image` and `audio` items become files stored in Open WebUI and shown in the
  chat (`middleware.py` `process_tool_result`). (Corrected 2026-12-30: seen for real on 0.14.0, a picture shows only
  inside the folded tool call, so the model is asked to put its link in the answer.) A `resource` with an image blob too. **Any other binary** (a video,
  a GLB) becomes a line of text: those come back as links. The text part is capped at 100,000 characters
  (`TOOL_OUTPUT_MAX_CHARS`).
- **No chat files reach an MCP tool.** A call carries the connection's own headers (the bearer key) and the
  arguments the model wrote. Open WebUI runs on each student's laptop, where ComfyQ cannot fetch from it. Hence
  decision 2.
- **Same tool names on two servers** are renamed `<server id>_<name>` (`tools.py`). Hence decision 1: one set.
- It also speaks **elicitation** (a tool can ask the person a question mid-call) and **MCP Apps** (a tool can
  show its own HTML in the chat, with `connectDomains` that may be plain `http://` addresses: `mcp/apps.py`).
  Neither is needed for the first version; noted for later.

## The tools

Names start with `comfyq_` (Open WebUI lists every server's tools together). A **card** is named by one string,
`<workflow id>@<machine>`, where `<machine>` is the first 8 characters of the machine's id, so a small model
passes one value it copied from the list. A **job** is named the same way, `<job id>@<machine>`.

| Tool | What it does |
|---|---|
| `comfyq_list_cards(kind?)` | The cards served now on every machine reached: card, title · model, what it does, kind (picture, picture edit, video, sound, 3D…), what to give in order ("a picture, then a prompt"), a typical time, how many jobs wait. Machines in admin mode and locked machines are named, with why they take no booking. |
| `comfyq_card_guide(card)` | What the card does, its prompt guides (label, link, tip), and its inputs **in order**: each with a label, a type, required or not, its default, its choices or range. Ends with what to ask the person for, in order. |
| `comfyq_upload(card, filename, data_base64)` | For a program (the owner's Open WebUI tool), not for a model to write: puts a picture, video or sound on the card's machine, checked as the student page's uploads are, and answers with a file reference for `comfyq_generate`. The same file can also go to `POST http://<machine>:3000/upload` directly. |
| `comfyq_generate(card, name, prompt?, files?, settings?, wait_seconds?)` | Books a job with no time slot (the next free one, after the jobs already waiting: no priority), under `name`. `files` maps an input to a file reference (an upload, or `job:<job>#<n>`: a result of an earlier job on the same machine, so a picture made in the chat can be edited or animated next). Checks everything a booking needs before booking (required inputs, types, choices, ranges, reserved names). Answers with the job, its place in the line and its estimated start; with `wait_seconds` (up to 55), waits and answers with the result if it is done by then. |
| `comfyq_job(job, wait_seconds?)` | Where a job is: waiting (how many ahead, estimated start), running, done, failed (ComfyQ's own message, as the student sees it), cancelled. Done: pictures and sounds as items Open WebUI shows in the chat; videos, 3D files and anything else as links; text results as text. |
| `comfyq_cancel(job, name)` | Cancels a job booked under that name (ComfyQ's own rule: your own jobs only; the reserved names are refused here too, since the review of 2026-12-23). |

## How the network-wide part works

- **Hearing the others.** The server listens on the beacon's group and port (`239.255.42.99:41999`, already sent
  every 5 s by every ComfyQ, `server/federation/beacon.js`); it never sends there beyond its own beacon. It keeps
  what it heard in memory only (stale after 30 s, dropped after 120 s, the desktop monitor's values), and asks
  `GET /federation/self` of each address added by hand in `config.federation.peers` (announcements do not cross
  the school's two subnets; a direct request does).
- **What it hears is not trusted.** Any device can send a datagram. It is read with a size limit and a strict
  shape, and a call is forwarded only to the address the datagram CAME FROM (never an address written inside it),
  on the port it gives, and only after `GET /federation/self` there answers with the same machine id.
- **Forwarding.** A call for a card on another machine is sent, as the same MCP call, to that machine's `/mcp`,
  which handles it as its own (one hop only: a machine never forwards a forwarded call). The beacon gets one new
  field, `mcp: true`, so an older ComfyQ without the server is listed and never called.
- **Locked machines.** A machine with an access password is listed as locked; its cards are booked by connecting
  to it directly, with its password as the key. Another machine never carries a password for it.
- **Admin mode** takes no booking on that machine; it still lists and forwards to the others.

## Safety

- Every booking goes through **the same function as the student page's** (today the body of `book_job` in
  `server/realtime/realtimeBus.js`, moved into one shared function first, so the two cannot drift).
- A file reference must name a file on the card's machine that ComfyQ itself wrote (`comfyq_session__` uploads,
  or a job's own result). No path, no address: ComfyQ never fetches a URL.
- Results link to `/images/…`, which is open already (an `<img>` cannot send a key).
- The name is the person's, asked in the chat (decision 3); `examples` and `storyboard` stay reserved.

## Steps

1. **One booking function** shared by the socket and the MCP, with its tests; the student page unchanged.
2. **The MCP on this machine's own cards**: the six tools, the official SDK (`@modelcontextprotocol/sdk`,
   stateless Streamable HTTP, JSON answers), tests that run it in-process with an SDK client and stand-ins, and
   never reach ComfyUI or write `server/data`.
3. **Network-wide**: the listener, `federation.peers`, forwarding, the beacon's `mcp` field; tests with two
   in-process servers and a forged datagram.
4. **Checked for real**: an SDK client against this machine (one test job, cheap card), then Open WebUI 0.14.3
   itself, connected the way LlmOnLan connects it.
5. **The contract for the owner's Open WebUI tool**, in [mcp.md](mcp.md): the tools, the file references, the
   upload, the limits.

Built in a git worktree, not in the serving checkout: nodemon restarts ComfyQ on every change under `server/`.
