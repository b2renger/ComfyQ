// What a card needs, what it does and what comes out, in a student's words: the
// checklist at the top of the booking form, the line under a card's summary, and what
// Discovery shows (GET /federation/cards). One builder for the three.
//
// Worked out from the card itself: the files it takes, the fields where a person writes
// words (the MCP server's own rules, mcp/local.js), the kinds of file its graph saves.
// A setting with a good default (a colour, a size, a length) is not an ingredient. The
// meta's optional `ingredients` block says it better, field by field (config/schemas.js).
'use strict';
const { MEDIA_KIND_FOR, headlinePromptKey, sampleTextKeys, orderedParams, defaultValues, isMediaNeeded } = require('../mcp/local');
const { predictOutputKinds } = require('../storyboard/storyboardPlanner');

const isText = (p) => p.type === 'text' || p.type === 'textarea';

// What a card saves, as a kind and its words. A vector drawing is shown like a picture.
const GETS = {
    video: ['video', 'A video'], image: ['image', 'A picture'], audio: ['audio', 'A sound'],
    model3d: ['model3d', 'A 3D model'], svg: ['image', 'A vector drawing (SVG)'], text: ['text', 'A text'],
};

// "Prompt (scene / action / sound)" -> the name, and the help after it. Whether a field is
// optional is said beside it, so the word goes.
function splitLabel(label) {
    const s = String(label).replace(/^optional:\s*/i, '').replace(/,? \(optional\)|, optional\b/i, '');
    const m = /^(.+?)( \u2014 | - |: | \()(.+)$/s.exec(s);
    const name = (m ? m[1] : s).trim();
    let hint = m ? m[3].trim() : '';
    if (m?.[2] === ' (') hint = hint.replace(/^([^()]*(?:\([^()]*\)[^()]*)*)\)/, '$1');   // the bracket that opened it closes it
    hint = hint.replace(/^optional\b[\s,;\u2014]*/i, '').replace(/^\((.*)\)$/, '$1');
    return { label: name.charAt(0).toUpperCase() + name.slice(1), hint };
}

/**
 * -> { needs: [{ key, kind, label, hint, required }], does, gets: [{ kind, label }] }
 * Needs come with the required ones first, then in the form's order. `does` is null on a
 * card whose meta has no `ingredients` block.
 */
function ingredientsOf(entry) {
    if (!entry || entry.unavailable) return null;
    const map = Object.fromEntries((entry.effective?.exposedParameters || []).filter(p => p.enabled !== false).map(p => [p.key, p]));
    const said = entry.meta?.ingredients || {};
    const values = defaultValues(map);
    const promptKey = headlinePromptKey(map);
    const words = new Set([promptKey, ...sampleTextKeys(map)]);

    const isNeed = (key, p) => (said.needs ? key in said.needs : !!MEDIA_KIND_FOR[p.type] || words.has(key) || (isText(p) && p.required === true));
    // A file the booking refuses to go without; words the card says it needs.
    const isRequired = (key, p) => (MEDIA_KIND_FOR[p.type]
        ? isMediaNeeded(p, values, map)
        : p.required === true);

    const needs = orderedParams(map).filter(([key, p]) => isNeed(key, p)).map(([key, p]) => {
        const own = said.needs?.[key] || {};
        return {
            key,
            kind: own.kind || (p.type === 'mask' ? 'mask' : MEDIA_KIND_FOR[p.type] || 'text'),
            ...(own.label ? { label: own.label, hint: own.hint || '' } : splitLabel(p.label || key)),
            required: own.required ?? isRequired(key, p),
        };
    });
    const saved = predictOutputKinds(entry);
    return {
        needs: [...needs.filter(n => n.required), ...needs.filter(n => !n.required)],
        does: said.does || null,
        // The text some cards save beside their picture is not what they are for.
        gets: said.gets || saved.filter(k => k !== 'text' || saved.length === 1).map(k => ({ kind: GETS[k][0], label: GETS[k][1] })),
    };
}

module.exports = { ingredientsOf };
