// The last handler of the app (index.js mounts it after every route).
//
// ★ Express's own handler sent `err.stack`, with this machine's absolute paths,
// to whoever sent a malformed JSON body, a bad URL encoding or a request that
// made a handler throw: NODE_ENV is set nowhere, so it ran in its development
// mode (review of 2026-12-24). Now: JSON, the message only for a client error
// (4xx, the way body-parser and Express mark them), and the stack in our log.
function finalErrorHandler(err, req, res, next) {
    const raw = Number(err?.status || err?.statusCode);
    const status = raw >= 400 && raw < 600 ? raw : 500;
    if (status >= 500) console.error(`[ComfyQ] ${req.method} ${req.originalUrl || req.url} failed:`, err?.stack || err);
    if (res.headersSent) return next(err);   // Express then closes the connection
    const clientError = status < 500 && err?.expose !== false;
    res.status(status).json({ error: clientError ? String(err?.message || 'Bad request') : 'The server hit an error: its log says what.' });
}

module.exports = { finalErrorHandler };
