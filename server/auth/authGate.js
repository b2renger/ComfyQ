const bcrypt = require('bcryptjs');
const crypto = require('crypto');

// AuthGate — verifies the admin password for destructive routes / socket
// actions. Classroom trust model: a single admin password gates cross-user
// actions. If `adminPasswordHash` is empty, gating is disabled (everyone
// is admin — useful for solo dev).

function setAdminPassword(plaintext, configManager) {
    if (!plaintext) {
        configManager.update(c => { c.auth.adminPasswordHash = ''; return c; });
        return;
    }
    const hash = bcrypt.hashSync(plaintext, 10);
    configManager.update(c => { c.auth.adminPasswordHash = hash; return c; });
}

// ★ One bcrypt compare costs about 40 ms of the event loop, and the HTTP routes
// checked one per request with no limit: anyone could freeze the server or try
// passwords as fast as it answered (review of 2026-12-24). Every HTTP password
// check goes through here:
//   * a password already proven right is remembered as sha256(hash \0 password),
//     never as text, so the admin panel's requests cost one bcrypt per process;
//   * 10 wrong passwords in a minute from one computer block it for a minute,
//     without a check. 10, not 5: the admin page's chip re-checks each time the
//     typing pauses, so a slow typist sends a few wrong ones on the way;
//   * anything but a non-empty string is wrong at once (bcrypt threw on a number).
// The socket (realtimeBus authorizeJob) and MCP (mcp/router accessCheck) keep
// their own limits.
const PW_LIMIT = 10;
const PW_WINDOW_MS = 60_000;
const PW_BLOCK_MS = 60_000;
const PROVEN_MAX = 64;
const pwFailures = new Map();   // computer → { n, first, until }
const pwProven = new Map();     // sha256(hash \0 password) → true

function _resetPasswordLimits() { pwFailures.clear(); pwProven.clear(); }

// -> { ok: true } | { ok: false, status: 401 } | { ok: false, status: 429, retryAfterSec }
function checkPassword(hash, plaintext, who = '', now = Date.now()) {
    // No password (or not text) is not a guess and costs no bcrypt: refused, not counted.
    if (typeof plaintext !== 'string' || !plaintext) return { ok: false, status: 401 };
    const f = who ? pwFailures.get(who) : null;
    if (f && f.until > now) return { ok: false, status: 429, retryAfterSec: Math.ceil((f.until - now) / 1000) };
    const proof = crypto.createHash('sha256').update(`${hash}\0${plaintext}`).digest('hex');
    if (pwProven.has(proof)) return { ok: true };
    if (bcrypt.compareSync(plaintext, hash)) {
        if (pwProven.size >= PROVEN_MAX) pwProven.delete(pwProven.keys().next().value);
        pwProven.set(proof, true);
        if (who) pwFailures.delete(who);
        return { ok: true };
    }
    if (who) {
        const rec = f && now - f.first < PW_WINDOW_MS ? f : { n: 0, first: now, until: 0 };
        rec.n++;
        if (rec.n >= PW_LIMIT) rec.until = now + PW_BLOCK_MS;
        if (pwFailures.size > 1000) {
            for (const [k, v] of pwFailures) if (now - v.first > PW_WINDOW_MS && v.until <= now) pwFailures.delete(k);
        }
        pwFailures.set(who, rec);
    }
    return { ok: false, status: 401 };
}

// The computer a request comes from: behind Vite's proxy, the browser's own
// address (index.js trusts X-Forwarded-For from loopback only).
const requester = (req) => String(req?.ip || req?.socket?.remoteAddress || '');

const tooMany = (res, r, what) => {
    res.set('Retry-After', String(r.retryAfterSec));
    return res.status(429).json({ error: `Too many wrong ${what} passwords from this computer: try again in ${r.retryAfterSec} s.` });
};

// Without `who` (a caller that has no request) the check is not counted.
function checkAdminPassword(plaintext, configManager, who = '') {
    return adminPasswordVerdict(plaintext, configManager, who).ok;
}

function adminPasswordVerdict(plaintext, configManager, who = '') {
    const { config } = configManager.load();
    const hash = config.auth.adminPasswordHash || '';
    if (!hash) return { ok: true }; // gating disabled
    return checkPassword(hash, plaintext, who);
}

function adminGate(configManager) {
    return (req, res, next) => {
        const r = adminPasswordVerdict(req.headers['x-admin-password'], configManager, requester(req));
        if (r.ok) return next();
        if (r.status === 429) return tooMany(res, r, 'admin');
        return res.status(401).json({ error: 'admin password required' });
    };
}

// Helper for socket events: returns { allowed, reason }.
// Acting on your OWN job is always allowed. Foreign actions REQUIRE an admin
// password — and if no password is configured the foreign action is refused
// (no silent "everyone is admin" mode for cross-user deletes).
function isAuthorizedForJob({ socketUserId, providedPassword, job, configManager }) {
    if (job.userId === socketUserId) return { allowed: true };
    const { config } = configManager.load();
    const hash = config.auth.adminPasswordHash || '';
    if (!hash) return { allowed: false, reason: 'admin password not set — cross-user actions are disabled' };
    if (!providedPassword) return { allowed: false, reason: 'admin password required for this action' };
    if (!bcrypt.compareSync(providedPassword, hash)) return { allowed: false, reason: 'wrong admin password' };
    return { allowed: true, asAdmin: true };
}

// ---------------------------------------------------------------------------
// Access password — "who may use this machine at all"
// ---------------------------------------------------------------------------
// Independent from the admin password. Use case: an admin serves a workflow on
// a rig but wants it reserved for one group of students, so they set an access
// password; the client asks for it before connecting. Empty hash = open access
// (the default, and byte-for-byte the old behavior).
//
// Clients never store the plaintext. On a correct password the server hands
// back a TOKEN derived deterministically from the stored bcrypt hash, so:
//   * verifying a token is a cheap sha256 compare (bcrypt at cost 10 is ~100ms,
//     far too slow for a socket handshake + every upload),
//   * tokens survive a server restart (no session table to rebuild),
//   * changing or clearing the password rotates the hash, which invalidates
//     every token already handed out.

function setAccessPassword(plaintext, configManager) {
    if (!plaintext) {
        configManager.update(c => { c.auth.accessPasswordHash = ''; return c; });
        return;
    }
    const hash = bcrypt.hashSync(plaintext, 10);
    configManager.update(c => { c.auth.accessPasswordHash = hash; return c; });
}

function accessHash(configManager) {
    const { config } = configManager.load();
    return config.auth?.accessPasswordHash || '';
}

// True when this machine requires a password before anyone can use it.
function isAccessLocked(configManager) {
    return !!accessHash(configManager);
}

function tokenFromHash(hash) {
    if (!hash) return '';
    return crypto.createHash('sha256').update(`comfyq-access-v1:${hash}`).digest('hex');
}

// Returns the access token for a correct password, or '' when the password is
// wrong. When no password is configured the machine is open: returns ''.
// `who` (the computer asking) counts a wrong password toward the limit; a 429
// comes back as { ok: false, status: 429, retryAfterSec }.
function loginWithAccessPassword(plaintext, configManager, who = '') {
    const hash = accessHash(configManager);
    if (!hash) return { ok: true, token: '' };            // open machine
    const r = checkPassword(hash, plaintext, who);
    if (!r.ok) return { ok: false, token: '', status: r.status, retryAfterSec: r.retryAfterSec };
    return { ok: true, token: tokenFromHash(hash) };
}

function verifyAccessToken(token, configManager) {
    const hash = accessHash(configManager);
    if (!hash) return true;                               // open machine
    if (!token) return false;
    const expected = tokenFromHash(hash);
    const a = Buffer.from(String(token));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Accept the token from a header (normal fetch calls) or a query param — plain
// <a href> downloads (the job "ingredients" zip) can't set headers.
function tokenFromRequest(req) {
    return req.headers?.['x-access-token'] || req.query?.access_token || '';
}

// Express middleware for student-facing routes. Passes when the machine is
// open, when a valid access token is presented, or when the caller proves it
// is the admin (so the admin panel keeps working on a locked machine).
// ★ With NO admin password set, everyone is admin (the owner's choice), so any
// X-Admin-Password header passes here: an access password then reserves the
// student page and the socket, not the HTTP routes. Said in README → Passwords.
function accessGate(configManager) {
    return (req, res, next) => {
        if (!isAccessLocked(configManager)) return next();
        if (verifyAccessToken(tokenFromRequest(req), configManager)) return next();
        const adminPw = req.headers['x-admin-password'];
        if (adminPw) {
            const r = adminPasswordVerdict(adminPw, configManager, requester(req));
            if (r.ok) return next();
            if (r.status === 429) return tooMany(res, r, 'admin');
        }
        return res.status(401).json({ error: 'access password required', accessRequired: true });
    };
}

module.exports = {
    setAdminPassword, checkAdminPassword, adminPasswordVerdict, adminGate, isAuthorizedForJob,
    setAccessPassword, isAccessLocked, loginWithAccessPassword, verifyAccessToken,
    tokenFromRequest, accessGate, requester, tooMany, _resetPasswordLimits, PW_LIMIT
};
