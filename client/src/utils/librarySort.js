// The admin library's order and its "added" filter (owner, 2026-12-16: "filter
// models by date added (filter, newest or oldest first)").
//
// `w.added` comes from GET /workflows: { at: ISO date, from: 'git' | 'file' }
// (server/workflows/addedDates.js). A card without a date sorts after the dated
// ones in both directions and is kept only by "Any time", so an unknown date is
// never taken for a new or an old card.

export const SORT_ORDERS = [
    { key: 'name', label: 'Model name, A–Z' },
    { key: 'newest', label: 'Newest added first' },
    { key: 'oldest', label: 'Oldest added first' },
];

export const ADDED_WITHIN = [
    { days: 0, label: 'Added: any time' },
    { days: 7, label: 'Added in the last 7 days' },
    { days: 30, label: 'Added in the last 30 days' },
    { days: 90, label: 'Added in the last 90 days' },
];

const cardName = (w) => w.name || w.title || w.id;
const byName = (a, b) => cardName(a).localeCompare(cardName(b), undefined, { sensitivity: 'base', numeric: true });
const addedMs = (w) => {
    const t = Date.parse(w?.added?.at || '');
    return Number.isFinite(t) ? t : null;
};

// A new array; ties (and the "name" order) by model name.
export function sortCards(cards, order = 'name') {
    const list = [...cards];
    if (order !== 'newest' && order !== 'oldest') return list.sort(byName);
    const dir = order === 'newest' ? -1 : 1;
    return list.sort((a, b) => {
        const ta = addedMs(a), tb = addedMs(b);
        if (ta == null || tb == null) return ta == null && tb == null ? byName(a, b) : (ta == null ? 1 : -1);
        return ta === tb ? byName(a, b) : dir * (ta - tb);
    });
}

export function addedWithin(card, days, now = Date.now()) {
    if (!days) return true;
    const t = addedMs(card);
    return t != null && now - t <= days * 86400000;
}

// "16 Dec 2026", and a tooltip that says where the date comes from.
export function addedLabel(card) {
    const t = addedMs(card);
    if (t == null) return null;
    const text = new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const title = card.added.from === 'git'
        ? `Added to the library on ${new Date(t).toLocaleString()} (the commit that added it)`
        : `Not committed yet: the date its files were created on this machine, ${new Date(t).toLocaleString()}`;
    return { text, title };
}
