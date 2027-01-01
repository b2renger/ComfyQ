// The checklist of the booking form ("You give / ComfyQ does / You get") and its one
// line under a card's summary. The server works the ingredients out of each card
// (server/workflows/cardIngredients.js); here is what a form makes of them.

// Param types whose value is an uploaded file, as opposed to a plain form value. 'mask'
// is an image the person paints on in the form (MaskDrawField), then uploaded like one.
export const MEDIA_TYPES = ['image', 'video', 'audio', 'mask', 'model3d'];

// A field is greyed out while its `disabledWhen` toggle holds the given value.
export const isParamDisabled = (config, values = {}) => {
    const dw = config?.disabledWhen;
    return !!dw && values[dw.param] === dw.equals;
};

// Does the booking need an upload for this media param? Media is mandatory
// unless the meta says `required: false`. An optional upload gated by
// `disabledWhen` is needed only while its toggle switches it on (a gate whose
// toggle isn't in the form counts as off) — same rule as the server's
// optionalMedia.js, which stages a placeholder for the ones left empty.
export const isMediaNeeded = (config, values = {}, paramMap = {}) => {
    if (isParamDisabled(config, values)) return false;
    if (config?.required !== false) return true;
    const dw = config.disabledWhen;
    return !!dw && Object.prototype.hasOwnProperty.call(paramMap, dw.param);
};

/**
 * Where each field a person fills stands:
 *   given     a file is there, or words of their own
 *   example   the box still holds the card's own example, which would run as it is
 *   missing   the booking waits for it
 *   optional  empty, and may stay so
 *   off       a switch of the form has it unused
 * `hasFile(key)`: a file is added, or reused from an earlier job.
 */
export function fieldState(key, { paramMap, values = {}, hasFile, needs = [] }) {
    const config = paramMap?.[key];
    if (!config || isParamDisabled(config, values)) return 'off';
    if (MEDIA_TYPES.includes(config.type)) {
        return hasFile(key) ? 'given' : isMediaNeeded(config, values, paramMap) ? 'missing' : 'optional';
    }
    const text = String(values[key] ?? '').trim();
    if (!text) return config.required === true || needs.find(n => n.key === key)?.required ? 'missing' : 'optional';
    return text === String(config.default ?? '').trim() ? 'example' : 'given';
}

// "A clip where someone speaks" inside a sentence; "GLB file" and "3D model" as they are.
export const inSentence = (label) => String(label).replace(/^[A-Z](?=[a-z]|\s)/, (c) => c.toLowerCase());

// What the booking waits for, the checklist's order first: [{ key, label, media }].
export function missingFields(form) {
    const { paramMap, needs = [] } = form;
    const place = new Map(needs.map((n, i) => [n.key, i]));
    return Object.entries(paramMap || {})
        .filter(([, c]) => MEDIA_TYPES.includes(c.type) || c.type === 'text' || c.type === 'textarea')
        .filter(([key]) => fieldState(key, form) === 'missing')
        .sort(([a, ca], [b, cb]) => (place.get(a) ?? 1e6) - (place.get(b) ?? 1e6) || (ca.order || 0) - (cb.order || 0))
        .map(([key, c]) => ({ key, label: needs[place.get(key)]?.label || c.label || key, media: MEDIA_TYPES.includes(c.type) }));
}

export const stillNeeded = (missing) => `Still needed: ${inSentence(missing[0].label)}${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}`;

const KIND = {
    image: ['a picture', 'pictures'], mask: ['a picture you paint on', 'pictures you paint on'], video: ['a video', 'videos'],
    audio: ['a sound', 'sounds'], model3d: ['a 3D model', '3D models'], text: ['a prompt', 'texts'], table: ['a table', 'tables'],
};
const counted = (list) => {
    const n = {};
    for (const { kind } of list) n[kind] = (n[kind] || 0) + 1;
    return Object.entries(n).map(([k, c]) => (c === 1 ? KIND[k][0] : `${c} ${KIND[k][1]}`));
};
const uniq = (list) => [...new Set(list)];

/**
 * One line of it: { give, get }, e.g. "a picture, a prompt (if you want: a sound)" and
 * "a video". A card whose meta names its ingredients gives those names, the others the kinds.
 */
export function ingredientsLine({ needs, does, gets }) {
    const say = (list) => (does ? list.map(n => inSentence(n.label)) : counted(list)).join(', ');
    const must = say(needs.filter(n => n.required)), may = say(needs.filter(n => !n.required));
    return {
        give: must ? `${must}${may ? ` (if you want: ${may})` : ''}` : may ? `only what you want: ${may}` : 'nothing',
        get: uniq(gets.map(g => inSentence(g.label))).join(', '),
    };
}
