// The network-wide part of ComfyQ's MCP server (docs/mcp-plan.md, decision 1):
// this machine's cards plus every other ComfyQ machine it can reach, and the
// forwarding of a call that names another machine to that machine's /mcp.
//
// The peers come from ../federation/peers.js (what the beacon heard, and the
// addresses added by hand), which only lists a machine at an address it has
// checked. A forwarded call carries `x-comfyq-forwarded-by`; the machine that
// receives it answers for itself and never forwards it again (one hop).
'use strict';

const { PersonError, MAX_WAIT_SEC, DEFAULT_GENERATE_WAIT_SEC } = require('./local');

const LIST_TIMEOUT_MS = 4000;
const CALL_TIMEOUT_MS = 30_000;          // plus the wait the call asks for...
// ...but never past this: the caller's own client gives up at 60 s, and a call
// that times out here after the other machine booked would invite a second
// booking. A forwarded wait is shortened to leave the room (2026-12-23 review).
const FORWARD_MAX_MS = 58_000;
const FORWARD_MAX_WAIT_SEC = 45;
// An answer larger than this is not read: a peer's results carry at most a few
// pictures or sounds inline (16 MB each, base64).
const ANSWER_MAX_BYTES = 80 * 1024 * 1024;
const PROTOCOL_VERSION = '2025-11-25';
const FORWARD_HEADER = 'x-comfyq-forwarded-by';

const secondsWords = (sec) => !sec ? null : sec < 90 ? `about ${Math.round(sec)} s` : `about ${Math.round(sec / 60)} min`;

function createNetwork({ local, peers = null, fetchImpl = globalThis.fetch }) {
    const self = () => local.machine();

    // `address` is where the machine answers, for a program that sends a large
    // file to its POST /upload directly (docs/mcp.md).
    function localListing(baseUrl) {
        const me = self();
        const machine = { machine: me.short, name: me.name, here: true, ...(baseUrl ? { address: baseUrl } : {}) };
        if (me.mode !== 'student') return { machine: { ...machine, status: 'being set up: no bookings' }, cards: [] };
        if (me.closed) return { machine: { ...machine, status: 'running a batch: no bookings until it ends' }, cards: [] };
        const cards = local.listCards().map(c => ({
            card: `${c.workflowId}@${me.short}`,
            machine: me.name,
            title: c.title,
            model: c.model,
            kind: c.kind,
            does: c.summary,
            give: c.give,
            typical: secondsWords(c.typicalSec),
            queue: c.running || c.waiting ? `${c.running} running, ${c.waiting} waiting` : 'free',
        }));
        return { machine: { ...machine, status: me.locked ? 'serving, locked by an access password' : 'serving' }, cards };
    }

    // Why a peer takes no forwarded call, or null when it does.
    function unreachableReason(p) {
        if (p.conflict) return `not used: ${p.conflict}`;
        if (p.stale) return 'not heard from lately';
        if (!p.mcp) return 'an older ComfyQ, without this MCP server';
        if (p.mode !== 'student') return 'being set up: no bookings';
        if (p.batch) return 'running a batch: no bookings until it ends';
        if (p.locked) return 'locked by an access password: connect to it directly, with its password';
        return null;
    }

    async function call(peer, tool, args, timeoutMs) {
        const res = await fetchImpl(`${peer.url}/mcp`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                'mcp-protocol-version': PROTOCOL_VERSION,
                [FORWARD_HEADER]: self().id,
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
            signal: AbortSignal.timeout(timeoutMs),
            redirect: 'error',
        });
        if (!res.ok) throw new PersonError(`${peer.name || peer.short} answered ${res.status}.`);
        const declared = Number(res.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > ANSWER_MAX_BYTES) throw new PersonError(`${peer.name || peer.short} sent an answer too large to pass on.`);
        const raw = await res.text();
        if (raw.length > ANSWER_MAX_BYTES) throw new PersonError(`${peer.name || peer.short} sent an answer too large to pass on.`);
        let body;
        try { body = JSON.parse(raw); } catch { throw new PersonError(`${peer.name || peer.short} did not answer as a ComfyQ machine does.`); }
        if (body.error) throw new PersonError(`${peer.name || peer.short}: ${body.error.message || 'error'}`);
        return body.result;
    }

    async function listCards({ forwarded, baseUrl } = {}) {
        const mine = localListing(baseUrl);
        const machines = [mine.machine];
        const cards = [...mine.cards];
        if (forwarded || !peers) return { machines, cards };
        const others = peers.list().filter(p => p.id !== self().id);
        await Promise.all(others.map(async (p) => {
            const entry = { machine: p.short, name: p.name };
            const why = unreachableReason(p);
            if (why) { machines.push({ ...entry, status: why }); return; }
            try {
                const result = await call(p, 'comfyq_list_cards', {}, LIST_TIMEOUT_MS);
                const text = result?.content?.find(c => c.type === 'text')?.text || '{}';
                const theirs = JSON.parse(text);
                // Only that machine's own cards: a peer answers for itself.
                const own = (theirs.cards || []).filter(c => typeof c.card === 'string' && c.card.endsWith(`@${p.short}`));
                cards.push(...own);
                machines.push({ ...entry, address: p.url, status: own.length ? 'serving' : 'serving nothing now' });
            } catch (e) {
                machines.push({ ...entry, status: `did not answer (${e.name === 'TimeoutError' ? 'timed out' : e.message})` });
            }
        }));
        return { machines, cards };
    }

    async function forward(short, tool, args) {
        const p = peers?.get(short);
        if (!p) throw new PersonError(`No ComfyQ machine “${short}” is known here. List the cards again.`);
        const why = unreachableReason(p);
        if (why) throw new PersonError(`${p.name || short} takes no booking from here: ${why}.`);
        const asked = Math.min(Number(args?.wait_seconds ?? (tool === 'comfyq_generate' ? DEFAULT_GENERATE_WAIT_SEC : 0)) || 0, MAX_WAIT_SEC);
        const wait = Math.min(asked, FORWARD_MAX_WAIT_SEC);
        const sent = (tool === 'comfyq_generate' || tool === 'comfyq_job') ? { ...args, wait_seconds: wait } : args;
        try {
            return await call(p, tool, sent, Math.min(CALL_TIMEOUT_MS + wait * 1000, FORWARD_MAX_MS));
        } catch (e) {
            if (e instanceof PersonError) throw e;
            const timedOut = e.name === 'TimeoutError';
            const maybeBooked = timedOut && tool === 'comfyq_generate'
                ? ' The job may have been booked there all the same: list the cards (its queue) before booking again.' : '';
            throw new PersonError(`${p.name || short} did not answer (${timedOut ? 'timed out' : e.message}).${maybeBooked}`);
        }
    }

    return { local, listCards, forward };
}

module.exports = { createNetwork, FORWARD_HEADER, PROTOCOL_VERSION };
