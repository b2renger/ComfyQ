import { useEffect, useRef, useState } from 'react';

// Who of a grid may hold a live 3D viewer. A browser kills the oldest of about sixteen
// WebGL contexts without a word, and a model can weigh forty megabytes: so eight at a
// time, loaded one after another.
//
// Three rules, in this order: the model under the pointer comes at once; one that has no
// picture yet comes before one that has; and when the eight are taken, the oldest that
// nobody points at gives its place to a model without a picture. Every viewer leaves a
// picture behind (ui/LiveModel.jsx), so in the end no tile is an empty cube.
export function makeSlots(max) {
    const live = new Set(), waiting = new Set();   // both oldest first
    let loading = null;

    const give = (s) => { waiting.delete(s); live.add(s); s.set(true); };
    const take = (s) => { live.delete(s); if (loading === s) loading = null; waiting.add(s); s.set(false); };
    // Somebody may be turning the one under the pointer; the one that loads is not wasted.
    const spare = () => [...live].find(s => !s.hot && s !== loading && !s.bare);

    function next() {
        if (loading || !waiting.size) return;
        const bare = [...waiting].find(s => s.bare), s = bare || [...waiting][0];
        if (live.size >= max) {
            const old = bare && spare();
            if (!old) return;
            take(old);
        }
        loading = s;
        give(s);
    }
    return {
        join(s) { waiting.add(s); next(); },
        leave(s) { live.delete(s); waiting.delete(s); if (loading === s) loading = null; next(); },
        /** It is drawn, or it failed: the next one may load. */
        settled(s) { s.bare = false; if (loading === s) { loading = null; next(); } },
        point(s, on) {
            s.hot = on;
            if (!on || !waiting.has(s)) { next(); return; }
            if (live.size >= max) take(spare() || [...live].find(o => !o.hot) || [...live][0]);
            give(s);
        },
        live,
    };
}

const grid = makeSlots(8);

/** -> [may it draw now, call it when it is drawn or has failed] */
export function useViewerSlot({ wanted, hot, bare }) {
    const [live, setLive] = useState(false);
    const me = useRef(null);
    if (!me.current) me.current = { set: setLive, hot: false, bare };
    useEffect(() => {
        const s = me.current;
        if (!wanted) return undefined;
        grid.join(s);
        return () => { grid.leave(s); setLive(false); };
    }, [wanted]);
    useEffect(() => { if (wanted) grid.point(me.current, hot); else me.current.hot = hot; }, [hot, wanted]);
    return [live && wanted, () => grid.settled(me.current)];
}
