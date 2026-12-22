// POST /mcp: ComfyQ's MCP server over Streamable HTTP (docs/mcp-plan.md).
//
// Stateless: each request gets its own server and transport, and the answer is
// plain JSON (no session, no stream), so any machine can forward a call with
// one POST and a restart loses nothing. Mounted before the app's 20 MB JSON
// parser: an upload carries a picture as base64 (30 MB → 40 MB of text).
'use strict';

const express = require('express');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { buildMcpServer } = require('./tools');
const { FORWARD_HEADER } = require('./network');
const { isAccessLocked, verifyAccessToken, loginWithAccessPassword } = require('../auth/authGate');

const BODY_LIMIT = '64mb';

// The machine's access password (or the token /access/login gives for it), as
// `Authorization: Bearer …` or `x-access-token`. Open when no password is set.
function accessOk(req, configManager) {
    if (!isAccessLocked(configManager)) return true;
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1]?.trim() || '';
    const token = req.headers['x-access-token'] || bearer;
    if (token && verifyAccessToken(token, configManager)) return true;
    return !!bearer && loginWithAccessPassword(bearer, configManager).token !== '';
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

    router.post('/', express.json({ limit: BODY_LIMIT }), async (req, res) => {
        if (!accessOk(req, configManager)) {
            return jsonRpcError(res, 401, -32001, 'This ComfyQ machine needs its access password as the connection key (Authorization: Bearer <password>).');
        }
        const cfg = configManager.load().config;
        const forwardedBy = req.headers[FORWARD_HEADER];
        const server = buildMcpServer({
            network,
            baseUrl: baseUrlOf(req, `localhost:${cfg.server?.port || 3000}`),
            forwarded: !!forwardedBy,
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

module.exports = { makeMcpRouter, accessOk, baseUrlOf };
