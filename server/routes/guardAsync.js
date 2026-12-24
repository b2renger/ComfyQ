// ★ Express 4 ignores the promise an async handler returns. A throw inside one
// (POST /nodepacks/pip with no folder did it) became an unhandled rejection,
// and Node exits on those -- taking a serving rig down with the admin panel.
// A router passed through guardRouter sends every handler through guardAsync, so
// a throw answers 500 with its message instead. Error middleware (4 arguments)
// is left as it is. Used by the admin, storyboard and preview routers (the last
// two had none until the review of 2026-12-24).
function guardAsync(fn, tag = 'Route') {
    if (typeof fn !== 'function' || fn.length > 3) return fn;
    return function guarded(req, res, next) {
        const out = fn.call(this, req, res, next);
        if (out && typeof out.then === 'function') {
            out.then(undefined, (e) => {
                console.error(`[${tag}] ${req.method} ${req.originalUrl} failed:`, e);
                if (!res.headersSent) res.status(500).json({ error: e?.message || String(e) });
            });
        }
        return out;
    };
}

function guardRouter(router, tag) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        const register = router[method].bind(router);
        router[method] = (routePath, ...handlers) => register(routePath, ...handlers.map(h => guardAsync(h, tag)));
    }
    return router;
}

module.exports = { guardAsync, guardRouter };
