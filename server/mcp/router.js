// POST /mcp: ComfyQ's MCP server over Streamable HTTP (docs/mcp-plan.md).
//
// Stateless: each request gets its own server and transport, and the answer is
// plain JSON (no session, no stream), so any machine can forward a call with
// one POST and a restart loses nothing. Mounted before the app's 20 MB JSON
// parser: an upload carries a picture as base64 (30 MB → 40 MB of text).
'use strict';

const crypto = require('crypto');
const express = require('express');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { buildMcpServer } = require('./tools');
const { FORWARD_HEADER, JOB_ID_HEADER } = require('./network');
const { isAccessLocked, verifyAccessToken, loginWithAccessPassword } = require('../auth/authGate');

const BODY_LIMIT = '64mb';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A bearer that proved to be the access password is remembered, as a hash of
// itself and the stored password hash (a new password forgets it): bcrypt takes
// about 40 ms here and blocks the event loop, and it ran on every request.
const proven = new Map();
const PROVEN_MAX = 64;
// Wrong keys: after FAIL_LIMIT in FAIL_WINDOW_MS from one address, that address
// is answered 429 for FAIL_BLOCK_MS without a password check (2026-12-23 review).
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 60_000;
const FAIL_BLOCK_MS = 60_000;
const failures = new Map();

// The machine's access password (or the token /access/login gives for it), as
// `Authorization: Bearer …` or `x-access-token`. Open when no password is set.
// Reads headers only, so it runs BEFORE the body is parsed.
function accessCheck(req, configManager, now = Date.now()) {
    if (!isAccessLocked(configManager)) return { ok: true };
    const ip = req.socket?.remoteAddress || '';
    const f = failures.get(ip);
    if (f && f.until > now) return { ok: false, status: 429, retryAfterSec: Math.ceil((f.until - now) / 1000) };
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1]?.trim() || '';
    const token = req.headers['x-access-token'] || bearer;
    if (token && verifyAccessToken(token, configManager)) return { ok: true };
    if (bearer) {
        const hash = configManager.load().config.auth?.accessPasswordHash || '';
        const key = crypto.createHash('sha256').update(`${hash}\0${bearer}`).digest('hex');
        if (proven.has(key)) return { ok: true };
        if (hash && loginWithAccessPassword(bearer, configManager).token !== '') {
            if (proven.size >= PROVEN_MAX) proven.delete(proven.keys().next().value);
            proven.set(key, true);
            failures.delete(ip);
            return { ok: true };
        }
    }
    const rec = f && now - f.first < FAIL_WINDOW_MS ? f : { n: 0, first: now, until: 0 };
    rec.n++;
    if (rec.n >= FAIL_LIMIT) rec.until = now + FAIL_BLOCK_MS;
    if (failures.size > 1000) for (const [k, v] of failures) if (now - v.first > FAIL_WINDOW_MS && v.until <= now) failures.delete(k);
    failures.set(ip, rec);
    return { ok: false, status: 401 };
}
const accessOk = (req, configManager) => accessCheck(req, configManager).ok;

// A browser page from another site must not drive the tools (the MCP transport
// spec: servers validate Origin). A program (Open WebUI's server, the SDK
// clients, a forwarding machine) sends no Origin; a page on this machine's own
// address sends its own.
function originOk(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); }
    catch { return false; }
}

// The address the caller reached us at, for the links in results. Only a host
// and a port: anything else falls back to the machine's own address.
function baseUrlOf(req, fallbackHost) {
    const host = String(req.headers.host || '');
    return /^[A-Za-z0-9.\-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:]+\](:\d{1,5})?$/.test(host)
        ? `http://${host}` : `http://${fallbackHost}`;
}

function makeMcpRouter({ network, configManager }) {
    const router = express.Router();
    const jsonRpcError = (res, status, code, message) =>
        res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

    // ★ Before the body is read: a locked machine used to parse up to 64 MB of
    // JSON from anyone before answering 401 (2026-12-23 review).
    const gate = (req, res, next) => {
        if (!originOk(req)) return jsonRpcError(res, 403, -32001, 'A web page from another address cannot use this MCP server.');
        const a = accessCheck(req, configManager);
        if (a.ok) return next();
        if (a.status === 429) {
            res.set('Retry-After', String(a.retryAfterSec));
            return jsonRpcError(res, 429, -32001, `Too many wrong keys from this address: try again in ${a.retryAfterSec} s.`);
        }
        return jsonRpcError(res, 401, -32001, 'This ComfyQ machine needs its access password as the connection key (Authorization: Bearer <password>).');
    };

    router.post('/', gate, express.json({ limit: BODY_LIMIT }), async (req, res) => {
        const cfg = configManager.load().config;
        const forwardedBy = req.headers[FORWARD_HEADER];
        const server = buildMcpServer({
            network,
            baseUrl: baseUrlOf(req, `localhost:${cfg.server?.port || 3000}`),
            forwarded: !!forwardedBy,
            // The id the forwarding machine gave the booking (./network.js).
            forwardedJobId: forwardedBy && UUID.test(req.headers[JOB_ID_HEADER] || '') ? req.headers[JOB_ID_HEADER] : null,
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (e) {
            console.warn('[MCP] request failed:', e.message);
            if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal error');
        }
    });

    // No server-to-client stream and no session to end: stateless.
    const notAllowed = (req, res) => res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    router.get('/', notAllowed);
    router.delete('/', notAllowed);

    return router;
}

module.exports = { makeMcpRouter, accessOk, accessCheck, originOk, baseUrlOf, _resetAccessMemory: () => { proven.clear(); failures.clear(); } };
