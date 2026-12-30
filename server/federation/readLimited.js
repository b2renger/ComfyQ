// The text of another machine's answer, never more than `max` bytes of it: the
// reading stops there, so an answer without a declared length cannot fill the
// memory (review of 2026-12-30: the size was looked at once all of it was read).
'use strict';

async function readLimited(res, max, message = 'answer too large') {
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > max) { res.body?.cancel?.().catch(() => {}); throw new Error(message); }
    if (!res.body?.getReader) {                 // a stand-in in a test
        const text = await res.text();
        if (Buffer.byteLength(text) > max) throw new Error(message);
        return text;
    }
    const reader = res.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { reader.cancel().catch(() => {}); throw new Error(message); }
        parts.push(value);
    }
    return Buffer.concat(parts).toString('utf8');
}

module.exports = { readLimited };
