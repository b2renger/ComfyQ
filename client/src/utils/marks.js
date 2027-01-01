// The three marks the cards' explanations are written with: **bold**, *the name of a
// card* and `code`. Everything else stays as it is typed: this is not Markdown.
// Discovery reads the same three (desktop/renderer/renderer.js, marked()).
const MARKS = /\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*[^*\s])\*|`([^`\n]+)`/g;

/** The text in pieces: `{ text, as }`, where `as` is 'strong', 'em', 'code' or null. */
export function marks(text) {
    const out = [];
    let from = 0;
    for (const m of String(text || '').matchAll(MARKS)) {
        if (m.index > from) out.push({ text: text.slice(from, m.index), as: null });
        out.push({ text: m[1] || m[2] || m[3], as: m[1] ? 'strong' : m[2] ? 'em' : 'code' });
        from = m.index + m[0].length;
    }
    if (from < String(text || '').length) out.push({ text: text.slice(from), as: null });
    return out;
}
