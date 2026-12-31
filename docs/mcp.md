# ComfyQ's MCP server: the contract

For whoever connects to it: LlmOnLan (for Open WebUI), Open WebUI directly, a program that sends files, or any
other MCP client. Why it is built this way, and the owner's decisions: [mcp-plan.md](mcp-plan.md). The code:
[server/mcp/](../server/mcp/), [server/federation/peers.js](../server/federation/peers.js).

## Connecting

- **Address:** `http://<any ComfyQ machine>:3000/mcp`. Every machine answers, in admin mode too, and lists the cards of
  every ComfyQ machine it can reach, so one connection is enough.
- **Transport:** Streamable HTTP, `POST` only, stateless: no session, and every answer is plain JSON
  (`GET` and `DELETE` answer 405). MCP protocol 2025-11-25 (the official JS SDK 1.32.3). Checked with the Python
  `mcp` 2.3.0 library, which Open WebUI 0.14.3 uses, connecting the way Open WebUI connects (it first probes for
  the newer stateless protocol, then falls back to the handshake).
- **Key:** none while the machine has no access password. With one: `Authorization: Bearer <the access password>`,
  or the token `POST /access/login` gives for it, or that token as `x-access-token`. A wrong or missing key: 401,
  answered before the request's body is read. After 10 refused requests in a minute from one address, that address is
  answered 429 for a minute (`Retry-After`).
- **Origin:** a request carrying an `Origin` header from another address than the one it reached is refused (403): a
  web page a student opens cannot drive the tools. Programs (Open WebUI's server, the SDK clients, a forwarding
  machine) send no `Origin`.
- **Through LlmOnLan** (built 2026-12-29, not released yet; its [owui-contract.md](https://github.com/b2renger/LlmOnLan/blob/main/docs/context/owui-contract.md)).
  Open WebUI talks to LlmOnLan's app on the same computer (`http://127.0.0.1:41995/comfyq`), and the app calls a ComfyQ
  machine's `/mcp`. It books every job under the name **LlmOnLan**, leaves out `comfyq_upload`, and writes the picture's
  line for the answer itself.
- **Open WebUI directly**: a tool server in its `TOOL_SERVER_CONNECTIONS`, `{"type": "mcp", "url":
  "http://<machine>:3000/mcp", "auth_type": "bearer", "key": "<access password, or empty>", "config": {"enable": true},
  "info": {"id": "comfyq", "name": "ComfyQ", "description": "Make pictures, videos, sounds and 3D models on the school's
  ComfyQ machines."}}`. Not tried in a real Open WebUI this way (see "Checked" below).

### Who depends on these words

LlmOnLan changes four phrases of this server by exact match (`shell/src/main/comfyqOwn.ts` there), so that no person is
asked for a name. Reword them only together with LlmOnLan; `mcp.test.js` holds them:

- in the instructions, *"ask the person for their name (it is shown on the queue) and for what the guide lists"*, and
  the whole sentence that starts *"Files the person attaches"*;
- in `comfyq_generate`'s description, *", under the person's name,"*;
- in the guide's `howToBook`, *"name (the person's), "*.

It also replaces `next` for a finished job, and reads the text item as JSON.

Its next client (after v0.2.34) asks the person for a card's files itself, and reads these too:

- in the list, a card's `give` (*"a picture (Source image), then a prompt"*) and each machine's `machine`, `name` and `address`;
- in the guide, `inputs` (`key`, `label`, `type`, `file`, `required`, `fitInside`) and the `askFor` lines, *"<n>. <label>: a <type>"*;
- the name `comfyq_upload` in the description of `files` (`comfyq_generate`) and in `howToBook`;
- `POST /upload` on the card's own machine, with the field `file`, which answers `{"filename"}`;
- the refusal *"no job <id> on this machine"*.

## Names

| Thing | Form | Example |
|---|---|---|
| A machine | the first 8 characters of its id | `f9097458` |
| A card | `<workflow id>@<machine>` | `video_edit_ltx2_5_layout_to_render@f9097458` |
| A job | `<job id>@<machine>` | `034fd1d8-deb4-4f6d-abd6-ed318ed3efc5@f9097458` |
| An uploaded file | `upload:<name ComfyQ gave it>` | `upload:comfyq_session__1797957579418_981071__photo.png` |
| A result of a job | `job:<job id>#<n>`, n from 1, on the same machine | `job:034fd1d8-deb4-4f6d-abd6-ed318ed3efc5#1` |

## The tools

Every answer is one text item holding JSON (always valid JSON: a remark is the field `note`), plus, for a finished job,
its pictures and sounds as MCP `image` and `audio` items. A refusal is an `isError` result whose text is a sentence for
the person (what is missing, what to change). An argument a tool does not declare is refused, not dropped: a card's own
settings go inside `settings`, its files inside `files`. Most answers end with `next`, what the model should do now.

| Tool | Arguments | Answer |
|---|---|---|
| `comfyq_list_cards` | `kind?` (a word matched against the kind and the title: "picture", "video", "sound", "3D"…; "photo", "music", "title", "chart", "map", "subtitles" and the like are understood) | `machines`: each with `machine`, `name`, `status` (serving, being set up, running a batch, locked, older ComfyQ without MCP, did not answer…), `here` for the machine that answers, and `address` for those that can be called. `cards`: `card`, `machine`, `title`, `model`, `kind`, `does`, `give` (what to give, in order), `typical`, `queue`. |
| `comfyq_card_guide` | `card` | `title`, `model`, `kind`, `summary`, `typical`, `promptGuides` (label, url, tip), `askFor` (numbered: what to ask the person for, in order), `inputs` (each: `key`, `label`, `type`, and `file`/`required`/`fitInside` for a file, or `isThePrompt`/`optional`, `format`, `default`, `choices`, `min`/`max`/`step`, `seed`, `leaveDefault`; `onlyWhen` for either), `howToBook` (the arguments of `comfyq_generate`, in words), `about` (the technical description). |
| `comfyq_upload` | `card`, `filename` (with its extension), `data_base64` | `file` (an `upload:` reference), `kind`. The file lands on the card's machine. |
| `comfyq_generate` | `card`, `name`, `prompt?`, `files?` {input key: reference}, `settings?` {input key: value}, `wait_seconds?` (default 45, at most 55) | The job's state (below). Booked in the next free place on that card's queue, after the jobs already waiting. |
| `comfyq_job` | `job`, `wait_seconds?` (default 0, at most 55) | `job`, `card`, `title`, `name`, `status`, `note?`, and by status: `scheduled`: `ahead`, `estimatedStart` ("in about 4 min", or "now"); `uploading-inputs`, `submitted`, `executing`, `collecting-outputs` (it runs): `progress` ("2/3"), `typical`; `completed`: `results` (each `n`, `kind`, `file`, `link`, `reuse`; text results as `text`); `failed`, `cancelled`: `reason` (the words the student page shows). |
| `comfyq_cancel` | `job`, `name` | The job's state. Only the name that booked it; never a batch's, a storyboard's or the examples' jobs (`storyboard` and `examples` are refused as names here, as at booking). A running job no lane runs is refused with the student page's words. |

The server's `instructions` tell a model the order: list, guide, ask the person for their name and what the guide
lists, generate, follow the job, then do what its `next` says.

## Booking, as the student page books

`comfyq_generate` fills the job exactly as the booking form does, through the same function
([server/queue/booking.js](../server/queue/booking.js)):

- every setting not given takes its default; every seed is drawn fresh for the job; numbers snap to their step and
  bounds; a choice is accepted as its value, as the words the form shows for it, or as the guide writes it ("768
  (small)"); on/off as true/false (or yes/no);
- `prompt` goes into the card's main prompt: among its text fields that are switched ON by the values booked (a card
  with an AI-enhanced and an as-is prompt behind a toggle gets the words in the one the toggle uses), the one the form
  treats as the prompt (`prompt`, then a "positive" key, then a "prompt" key; never a negative one). A main prompt
  with a sample text refuses a booking without words, rather than running the sample; one whose default is empty is
  optional (`optional: true` in the guide), and the card runs without it. A card with no such field but one short
  text field (the cut-out cards' "What to segment") takes the words there. Words given to a card whose prompt is
  switched off are not used, and the answer says so in `note`;
- **the other texts that open on a sample** (a song's lyrics, what the person in a video does, whom to replace) are in
  `askFor` too, to be passed in `settings`. Left out, the card's sample is used, and `note` names it so that the person
  is told. `""` leaves the text empty: a song without lyrics;
- a text value (the prompt included) is at most 50,000 characters;
- a picture must fit the box the booking form fits it into: 1920×1080 either way round for most cards, or the card's
  own square (`fitInside` in the guide); the student page resizes, a program must resize before sending. A result of
  an earlier job is held to the same box, and cannot be resized here: it has to be made again smaller, or fed to a
  card with a larger box;
- a mask (`type`: a picture whose transparent area is what to repaint) without any transparency is refused;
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
  within 2048×2048 pixels at upload; at booking, within the card's box (`fitInside`: 1920×1080 either way round
  unless the card says otherwise; one card takes a page up to 2048 wide and 8192 tall, and its upload through HTTP
  names it: `/upload?card=<workflow>&param=<input key>`; the student page resizes pictures before sending them, a program must too); HEIC/HEIF
  refused; videos `.mp4 .webm .mov .mkv .avi`, sounds
  `.wav .mp3 .flac .ogg .aac .m4a`, 3D `.glb .gltf .obj .fbx .ply`.
- A file stays on the machine it was sent to (ComfyUI's `input/` folder, never swept): upload it to the card's machine.
- A result of an earlier job feeds the next card on the same machine with `job:<job>#<n>` (the `reuse` of a result),
  copied into the inputs (150 MB at most) once everything else about the booking is accepted, and found where the
  result links find it (an extra lane's temporary files too).

## Results

- Pictures and sounds of up to 16 MB come back as MCP `image` and `audio` items. ★ That does not put them in the
  answer a person reads: Open WebUI draws such a picture only inside the folded tool call. So `next` asks the model to
  write each picture's `link` as a Markdown image, and the other files as links.
- Every file also has a `link`, `http://<the address the caller used>/images/<file>`, open without a key (as the
  student page's results are). Videos, 3D files and the rest come back as links only: Open WebUI turns any other
  binary item into a line of text.

## The network

- A machine lists itself and every other ComfyQ machine it knows: those it hears on the status beacon
  (`239.255.42.99:41999`, every 5 s), used only after `GET /federation/self` at the address the datagram came from
  answers with the same id; and the addresses in `config.json` → `federation.peers` (`["10.10.17.20",
  "10.10.17.21:3000"]`), for the other subnet, where announcements do not reach, each asked every 10 s. There is no
  panel for that list yet. An address taken off the list, and `federation.enabled`, take effect within seconds.
  A machine with *Network presence* off is in nobody's list, even by an address typed by hand: it does not answer.
- A call for a card or a job on another machine is forwarded, as the same call, to that machine's `/mcp`, once. The
  wait it asks for is shortened to 45 s, so the answer comes back inside the caller's 60 s. An answer larger than 80 MB
  is not passed on.
- **A booking whose answer is lost on the way** may have been taken all the same. The forwarding machine chooses the
  job's id and sends it along (`x-comfyq-job-id`), so the message names the job: `comfyq_job` then says whether it is
  there. A machine that does not know this yet (its status has no `mcpBookingId: true`) is not given an id, and the
  message says to look at its queue. A machine that refused the connection booked nothing, and the message says no more.
- Not booked through another machine: one being set up (admin mode), one running a batch (no booking until it ends),
  one locked by an access password (connect to it directly, with its key), an older ComfyQ without this server (its
  status has no `mcp: true`), one not heard from for 30 s, and one in conflict (below). **A job already booked** on a
  machine that now runs a batch, is being set up or went quiet is still followed and cancelled: the machine is asked,
  and answers for itself.
- **Conflict:** a machine id is not a secret, so a machine that was checked and is still heard never moves to another
  address. A second address claiming its id, or two machines whose ids start with the same 8 characters, put it in
  conflict, and no call goes to it until that stops (2 min). Its own other addresses (two network cards, a host name in
  `federation.peers`) are not a conflict: its checked status lists them. A machine that really moves is used at its new
  address once its old one has been quiet for 30 s.
- What a datagram says about a checked machine (serving or not, locked or not) is not taken: the check at its address
  is repeated every 30 s, and three failed ones in a row take it off the list until one succeeds. At most 64 machines
  are remembered, 4 checks run at once, one per address per 30 s.
- With `federation.enabled` false, nothing is heard, polled or listed: the machine answers for itself only.

- **Not covered:** a web page that makes a browser take ComfyQ's address for its own (DNS rebinding) passes the Origin
  check, on a machine without an access password. It could book and read the queue, as anyone on the network can.

## What a booking shows and keeps

The person's name and the start of their prompt are shown on the machine's queue, to anyone who opens it, and on its
status beacon, to the network, while the job waits or runs. The machine keeps the job (name, prompt, settings,
uploaded files, results) in its history until its operator clears it.

## Checked

- `server/mcp/mcp.test.js` (105 checks): ComfyQ stand-ins on loopback, driven through the official SDK client:
  listing across machines, guides, every refusal, uploads, booking values, chaining, waiting, cancelling,
  forwarding and its one-hop rule, the key, admin mode, and the review of 2026-12-23 (a batch's job by its reserved
  name, the prompt behind a toggle, an optional prompt, the picture box, a long prompt, the key before the body, the
  wrong-key limit, Origin) and of 2026-12-30 (sample texts, unknown arguments, masks, a lost answer, a job followed
  during a batch). `server/federation/peers.test.js` (50): forged datagrams, an address answering for another machine,
  an impostor of a checked machine, one machine at two addresses, a slow one, two machines with the same short id,
  moving after going quiet, a flood, addresses added by hand, federation switched off and on again.
- **Two blind reviews** (one reviewer each, given the code and not the author's conclusions): 2026-12-23, 15 findings
  (PROJECT-HISTORY, 2026-12-23 b); 2026-12-30, 14 more, on the code as fixed
  ([code-review-2026-12.md](code-review-2026-12.md)). Each check added for them failed on the code before its fix.
- Live on AN-5090-2, 2026-12-22: the six tools through the JS SDK client; one job booked on *Turn a 3D layout
  animation into a finished shot · LTX 2.5 Layout to Render* with the suite's two inputs uploaded through
  `comfyq_upload`: done in about 3 min, a 4.8 s 1984×1088 video with sound, looked at. AN-4090-2 was heard and
  listed as an older ComfyQ. The same tools through Python `mcp` 2.3.0, as Open WebUI connects.
- Through LlmOnLan in a real Open WebUI chat (their records): read only on 0.14.0 and 0.14.3, 2026-12-24; one real
  picture (a FLUX card) on 0.14.3, 2026-12-29.
- **Not yet:** Open WebUI connected directly; a forwarded booking between two real machines; the fixes of 2026-12-30 on
  a real machine (tested with stand-ins only).
