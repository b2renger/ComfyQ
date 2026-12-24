const os = require('os');

// ★ A web page from another site must not drive this server (review of
// 2026-12-24). The server used to answer every origin (`cors()`, socket.io
// `origin: '*'`), so a page anyone opened on the LAN could install a node pack
// and restart ComfyUI on a machine with no admin password, which runs the
// pack's code. No ComfyQ client needs another origin: the pages are served by
// Vite and reach the API through its proxy (client/src/utils/api.js), and
// Discovery, MCP clients and our tools are not browsers.
//
// A browser always sends `Origin` on a cross-site request that changes
// something (any POST, PUT, PATCH, DELETE) and on a websocket handshake, and
// cannot forge it. So: no Origin → allowed (curl, Node, a same-origin GET);
// an Origin must name the address the browser used for this request.
//
// Behind Vite's proxy (`changeOrigin`) the Host header is the backend's
// (localhost:3000); the browser's own is in X-Forwarded-Host (`xfwd`), trusted
// only from loopback, like X-Forwarded-For (index.js 'trust proxy'). Vite adds
// no X-Forwarded-Host to a websocket upgrade: a handshake that comes that way
// is accepted when its Origin names this machine (our client handshakes over
// polling first, which carries the header; this keeps a websocket-first client
// working).
//
// Not covered: DNS rebinding (a site whose name resolves to this machine sends
// its own name in Origin and Host alike). That needs a list of the machine's
// names in Host; see docs/code-review-2026-12.md, area 3.

const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

function ownHostnames() {
    const names = new Set(['localhost', '127.0.0.1', '[::1]', os.hostname().toLowerCase()]);
    for (const list of Object.values(os.networkInterfaces())) {
        for (const i of list || []) names.add(i.family === 'IPv6' || i.family === 6 ? `[${i.address.toLowerCase()}]` : i.address);
    }
    return names;
}

// The host:port the browser addressed.
function requestHost(req) {
    const fromProxy = isLoopback(req.socket?.remoteAddress || '');
    const fwd = fromProxy ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() : '';
    return { host: (fwd || String(req.headers.host || '')).toLowerCase(), viaProxyWithoutHost: fromProxy && !fwd };
}

function originAllowed(req) {
    const origin = req.headers.origin;
    if (origin === undefined || origin === '') return true;
    let url;
    try { url = new URL(origin); } catch { return false; }  // "null" (a sandboxed page, a file) is refused
    const { host, viaProxyWithoutHost } = requestHost(req);
    if (url.host.toLowerCase() === host) return true;
    return viaProxyWithoutHost && ownHostnames().has(url.hostname.toLowerCase());
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REFUSED = 'A page from another address cannot change this machine. Open ComfyQ from its own address.';

// Express middleware: refuses a cross-site request that changes something.
function sameOriginGuard(req, res, next) {
    if (!UNSAFE.has(req.method) || originAllowed(req)) return next();
    return res.status(403).json({ error: REFUSED });
}

// socket.io / engine.io `allowRequest` (called on the handshake only).
function allowSocketRequest(req, callback) {
    if (originAllowed(req)) return callback(null, true);
    return callback(REFUSED, false);
}

module.exports = { originAllowed, sameOriginGuard, allowSocketRequest, requestHost, ownHostnames };
