// The MCP tools ComfyQ offers (docs/mcp-plan.md), and the words around them.
//
// A card is named `<workflow id>@<machine>` and a job `<job id>@<machine>`,
// where <machine> is the first 8 characters of the machine's id: one value a
// small model copies from a list. A call naming another machine is forwarded,
// as the same MCP call, to that machine's own /mcp (./network.js), once.
'use strict';

const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { PersonError, MAX_WAIT_SEC, DEFAULT_GENERATE_WAIT_SEC } = require('./local');

// ★ LlmOnLan answers Open WebUI with these words and changes some of them by exact
// match (its shell/src/main/comfyqOwn.ts): step 3, the sentence that starts “Files
// the person attaches”, “, under the person's name,” in comfyq_generate's description
// and “name (the person's), ” in howToBook. Reword one only with LlmOnLan
// (docs/mcp.md → Who depends on these words; mcp.test.js holds them).
const INSTRUCTIONS = [
    'ComfyQ makes pictures, videos, sounds and 3D models on the school\'s GPU machines.',
    'To make something: 1. comfyq_list_cards to see what each machine offers now;',
    '2. comfyq_card_guide for the chosen card: it says what to ask the person for, in order, and links its prompt guides;',
    '3. ask the person for their name (it is shown on the queue) and for what the guide lists;',
    '4. comfyq_generate; 5. comfyq_job until it is done, then do what its "next" says: the person sees only what you write.',
    'Files the person attaches (pictures, videos, sounds) are sent by their own tool with comfyq_upload, which answers with a reference to pass in "files".',
    'A result of an earlier job can feed the next one: "job:<job>#<n>" in "files".',
].join(' ');

const pretty = (obj) => JSON.stringify(obj, null, 1);
const textResult = (obj) => ({ content: [{ type: 'text', text: pretty(obj) }] });
const errorResult = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

// An object with keys of the caller's own. Not z.record: its JSON schema says `propertyNames`,
// which some model engines refuse.
const anyKeys = (value) => z.object({}).catchall(value);

// ★ A tool takes only the arguments it declares. A model that writes a card's own
// setting beside `prompt` ({ steps: 30 }) was answered as if it had been used: the
// extra key was dropped without a word (review of 2026-12-30).
const only = (shape) => z.strictObject(shape, {
    error: (issue) => issue.code === 'unrecognized_keys'
        ? 'there is no such argument here. A card\'s own settings go inside "settings", its files inside "files"' : undefined,
});

// `<id>@<machine>` → { id, machine }.
function splitRef(ref, what) {
    const s = String(ref || '').trim();
    const at = s.lastIndexOf('@');
    if (at <= 0 || at === s.length - 1) throw new PersonError(`“${s}” is not a ${what}: it looks like <id>@<machine>, as comfyq_list_cards gives it.`);
    return { id: s.slice(0, at), machine: s.slice(at + 1).toLowerCase() };
}

const secondsWords = (sec) => !sec ? null : sec < 90 ? `about ${Math.round(sec)} s` : `about ${Math.round(sec / 60)} min`;

// What a person calls a kind of card → the word the list uses for it (KIND_WORDS).
const KIND_ALIASES = {
    image: 'picture', images: 'picture', photo: 'picture', photos: 'picture', drawing: 'picture', pictures: 'picture', t2i: 'picture',
    editing: 'edit', inpaint: 'edit', inpainting: 'edit',
    videos: 'video', movie: 'video', film: 'video', clip: 'video', animation: 'video', i2v: 'video', t2v: 'video',
    audio: 'sound', sounds: 'sound', music: 'sound', song: 'sound', voice: 'sound', speech: 'sound',
    title: 'motion graphics', titles: 'motion graphics', subtitles: 'motion graphics', typography: 'motion graphics', chart: 'motion graphics',
    map: 'motion graphics', infographic: 'motion graphics', 'motion design': 'motion graphics',
    mesh: '3d', '3d model': '3d', model3d: '3d',
    mask: 'tool', segmentation: 'tool', depth: 'tool', pose: 'tool', preprocessor: 'tool',
    caption: 'description', text: 'description',
};

// What a job's state becomes for the model: the state as JSON, plus the
// pictures and sounds as items. ★ An item is not a picture in the answer: Open
// WebUI draws it inside the folded tool call only, so the model is asked to put
// the link in its answer (review of 2026-12-30).
function jobContent(state, { machineShort, baseUrl, resultBytes, note = null }) {
    const out = { job: `${state.id}@${machineShort}`, card: `${state.workflowId}@${machineShort}`, title: state.title, name: state.name, status: state.status, ...(note ? { note } : {}) };
    const items = [];
    if (state.status === 'scheduled') {
        out.ahead = state.ahead;
        out.estimatedStart = state.startsInSec ? `in ${secondsWords(state.startsInSec)}` : 'now';
        out.next = 'Waiting in line. Call comfyq_job with wait_seconds to follow it.';
    } else if (state.status === 'completed') {
        out.results = (state.outputs || []).map(o => {
            if (o.kind === 'text') return { n: o.n, kind: 'text', text: o.text };
            const r = { n: o.n, kind: o.kind, file: o.filename, link: `${baseUrl}/images/${encodeURIComponent(o.filename)}`, reuse: `job:${state.id}#${o.n}` };
            if ((o.kind === 'image' || o.kind === 'audio') && resultBytes) {
                const bytes = resultBytes(state.id, o.n);
                if (bytes) items.push({ type: o.kind, data: bytes.toString('base64'), mimeType: o.mime || (o.kind === 'image' ? 'image/png' : 'audio/mpeg') });
            }
            return r;
        });
        out.next = 'Done. The person does not see this answer: put each picture in yours as ![title](link), and give the other files as links. "reuse" feeds a result to another card on the same machine.';
    } else if (state.status === 'failed' || state.status === 'cancelled') {
        out.reason = state.reason || (state.status === 'cancelled' ? 'cancelled' : 'unknown');
    } else {
        if (state.progress) out.progress = state.progress;
        if (state.typicalSec) out.typical = secondsWords(state.typicalSec);
        out.next = 'Running. Call comfyq_job with wait_seconds to follow it.';
    }
    return { content: [{ type: 'text', text: pretty(out) }, ...items] };
}

// ctx: { network, baseUrl, forwarded, forwardedJobId }
function buildMcpServer(ctx) {
    const { network } = ctx;
    const local = network.local;
    const server = new McpServer(
        { name: 'comfyq', title: 'ComfyQ', version: '1.0.0' },
        { instructions: INSTRUCTIONS }
    );

    // Run a tool body; a PersonError is an answer for the person, anything else a fault.
    // `extra.signal` ends when the caller hangs up: a wait stops with it.
    const run = (fn) => async (args, extra) => {
        try { return await fn(args || {}, extra?.signal || null); }
        catch (e) {
            if (e instanceof PersonError) return errorResult(e.message);
            console.warn('[MCP] tool failed:', e);
            return errorResult(`ComfyQ could not do that: ${e.message}`);
        }
    };

    // A call that names another machine goes there, once.
    const onMachine = async (machine, tool, args, here) => {
        if (machine === local.machine().short) return here();
        if (ctx.forwarded) throw new PersonError(`This call was already forwarded; machine ${machine} is not this one.`);
        return network.forward(machine, tool, args);
    };

    server.registerTool('comfyq_list_cards', {
        title: 'List the cards ComfyQ machines serve now',
        description: 'Lists what every ComfyQ machine on the network can make right now: each card with its title, model, kind, what to give it in order, its typical time and its queue. Call this first. Optional "kind" filters: picture, edit, video, sound, 3D.',
        inputSchema: only({ kind: z.string().optional().describe('Optional filter on the kind, e.g. "picture", "video", "sound", "3D"') }),
        annotations: { readOnlyHint: true },
    }, run(async ({ kind }) => {
        const listing = await network.listCards({ forwarded: ctx.forwarded, baseUrl: ctx.baseUrl });
        const asked = String(kind || '').trim().toLowerCase();
        const k = KIND_ALIASES[asked] || asked;
        // String(): a card from another machine is data, and may lack either field.
        const says = (text) => [k, asked].some(w => String(text || '').toLowerCase().includes(w));
        const cards = k ? listing.cards.filter(c => says(c.kind) || says(c.title)) : listing.cards;
        return textResult({
            machines: listing.machines,
            cards,
            next: cards.length ? 'Pick a card with the person, then call comfyq_card_guide with its "card".'
                : k && listing.cards.length ? `No card of kind “${kind}” now. Kinds served now: ${[...new Set(listing.cards.map(c => String(c.kind || 'other')))].join(', ')}. Call again without "kind" to see them all.`
                    : 'No machine serves a card now: "machines" says why.',
        });
    }));

    server.registerTool('comfyq_card_guide', {
        title: 'How to use one card',
        description: 'What a card does, its prompt guides (links and tips), and its inputs in order: what to ask the person for, and the optional settings with their defaults and choices. Call it before comfyq_generate.',
        inputSchema: only({ card: z.string().describe('The card, as comfyq_list_cards gives it: <workflow>@<machine>') }),
        annotations: { readOnlyHint: true },
    }, run(async ({ card }) => {
        const { id, machine } = splitRef(card, 'card');
        return onMachine(machine, 'comfyq_card_guide', { card }, () => {
            const g = local.guide(id);
            return textResult({
                card, title: g.title, model: g.model, kind: g.kind, summary: g.summary,
                typical: secondsWords(g.typicalSec),
                promptGuides: g.promptGuides,
                askFor: g.askFor,
                inputs: g.inputs,
                howToBook: 'comfyq_generate with: card, name (the person\'s), prompt, files {input key: reference from comfyq_upload or job:<job>#<n>}, settings {input key: value} for anything to change from its default.',
                about: g.description,
            });
        });
    }));

    server.registerTool('comfyq_upload', {
        title: 'Send a file to a card\'s machine',
        description: 'For a program that has the file (the person\'s attachment): sends a picture, video, sound or 3D file, base64-encoded, to the machine that serves the card. Answers with a reference for "files" in comfyq_generate. Pictures must weigh under 30 MB and fit inside the card\'s own box ("fitInside" in its guide: at most 2048×2048, but for a card that takes long pages).',
        inputSchema: only({
            card: z.string().describe('The card the file is for: <workflow>@<machine>'),
            filename: z.string().describe('The file\'s name with its extension (.png, .jpg, .webp, .mp4, .wav, .glb…)'),
            data_base64: z.string().describe('The file\'s bytes, base64'),
        }),
    }, run(async ({ card, filename, data_base64 }) => {
        const { id, machine } = splitRef(card, 'card');
        return onMachine(machine, 'comfyq_upload', { card, filename, data_base64 }, () => {
            const buffer = Buffer.from(String(data_base64 || ''), 'base64');
            if (!buffer.length) throw new PersonError('The file is empty (no base64 data).');
            const r = local.upload(id, filename, buffer);
            return textResult({ file: r.file, kind: r.kind, card, next: 'Pass this reference in "files" of comfyq_generate, under the input it is for.' });
        });
    }));

    server.registerTool('comfyq_generate', {
        title: 'Book a job on a card',
        description: 'Books a job on a card, under the person\'s name, in the next free place in the queue (no priority). Needs what comfyq_card_guide lists. With wait_seconds (default 45, at most 55) it waits and returns the result if it is done by then; otherwise follow it with comfyq_job.',
        inputSchema: only({
            card: z.string().describe('<workflow>@<machine>, from comfyq_list_cards'),
            name: z.string().describe('The person\'s name, asked in the chat; it is shown on the queue'),
            prompt: z.string().optional().describe('What to make, in words (the card\'s main prompt)'),
            files: anyKeys(z.string()).optional().describe('Input key → file reference ("upload:…" from comfyq_upload, or "job:<job>#<n>")'),
            settings: anyKeys(z.union([z.string(), z.number(), z.boolean()])).optional().describe('Input key → value, only for what changes from its default'),
            wait_seconds: z.number().min(0).max(MAX_WAIT_SEC).optional().describe('How long to wait for the result, in seconds (default 45, at most 55)'),
        }),
    }, run(async (args, signal) => {
        const { id, machine } = splitRef(args.card, 'card');
        return onMachine(machine, 'comfyq_generate', args, async () => {
            const booked = local.generate({ workflowId: id, name: args.name, prompt: args.prompt, files: args.files, settings: args.settings, jobId: ctx.forwardedJobId });
            const state = await local.waitFor(booked.job.id, args.wait_seconds ?? DEFAULT_GENERATE_WAIT_SEC, signal);
            return jobContent(state, { machineShort: local.machine().short, baseUrl: ctx.baseUrl, resultBytes: local.resultBytes, note: booked.note });
        });
    }));

    server.registerTool('comfyq_job', {
        title: 'Follow a job',
        description: 'Where a job is: waiting (how many ahead, estimated start), running, done (a link to each result, to put in your answer) or failed (ComfyQ\'s reason). With wait_seconds (at most 55) it waits for the job to finish first; call it again while the job runs.',
        inputSchema: only({
            job: z.string().describe('<job>@<machine>, as comfyq_generate gave it'),
            wait_seconds: z.number().min(0).max(MAX_WAIT_SEC).optional().describe('How long to wait for it to finish, in seconds (default 0, at most 55)'),
        }),
        annotations: { readOnlyHint: true },
    }, run(async ({ job, wait_seconds }, signal) => {
        const { id, machine } = splitRef(job, 'job');
        return onMachine(machine, 'comfyq_job', { job, wait_seconds }, async () => {
            const state = await local.waitFor(id, wait_seconds ?? 0, signal);
            return jobContent(state, { machineShort: local.machine().short, baseUrl: ctx.baseUrl, resultBytes: local.resultBytes });
        });
    }));

    server.registerTool('comfyq_cancel', {
        title: 'Cancel a job',
        description: 'Cancels a job that waits or runs. Only the name that booked it can cancel it; a batch\'s jobs and the examples cannot be cancelled here.',
        inputSchema: only({
            job: z.string().describe('<job>@<machine>'),
            name: z.string().describe('The name the job was booked under'),
        }),
        annotations: { destructiveHint: true },
    }, run(async ({ job, name }) => {
        const { id, machine } = splitRef(job, 'job');
        return onMachine(machine, 'comfyq_cancel', { job, name }, async () => {
            const state = await local.cancel(id, name);
            return jobContent(state, { machineShort: local.machine().short, baseUrl: ctx.baseUrl, resultBytes: null });
        });
    }));

    return server;
}

module.exports = { buildMcpServer, splitRef, jobContent, INSTRUCTIONS };
