// A card's exposed parameters as the booking form receives them (the
// `parameter_map` of the student page's state) and as the MCP server describes
// them. One builder, so the two can never offer different inputs.
// (Moved out of RealtimeBus on 2026-12-22, unchanged.)
'use strict';
const { listModelFiles, withoutExcluded, loraChoices } = require('./modelOptions');

function buildParameterMap(exposed, comfyRoot) {
    const out = {};
    for (const p of exposed) {
        if (p.enabled === false) continue;
        const entry = {
            node_id: p.nodeId,
            field: p.field,
            type: p.type,
            label: p.label,
            default: p.default,
            enabled: true,
            order: p.order,
            options: p.options,
            optionLabels: p.optionLabels,
            min: p.min,
            max: p.max,
            step: p.step,
            maxInputEdge: p.maxInputEdge,
            maxInputHeight: p.maxInputHeight,
            disabledWhen: p.disabledWhen,
            format: p.format,
            camera: p.camera,
            keyframes: p.keyframes,
            required: p.required
        };
        // A `lora` param's dropdown is filled at broadcast time by scanning
        // ComfyUI's model dir, filtered to a family by `optionsFilter`. We
        // also send prettified labels (extension stripped). If the scan
        // finds nothing (dir missing off-rig), keep the default selectable
        // so the field never renders empty.
        if (p.type === 'lora') {
            const files = withoutExcluded(listModelFiles(comfyRoot, p.optionsDir || 'loras', p.optionsFilter || ''), p.optionsExclude);
            // Show a linked trigger word next to the LoRA it belongs to.
            const hints = (p.linkedValues || []).find(l => l.map && Object.values(l.map).some(v => typeof v === 'string' && v));
            const choices = loraChoices(p, files,
                f => (hints && typeof hints.map[f] === 'string' && hints.map[f] ? ` — ${hints.map[f]}` : ''));
            entry.options = choices.options;
            entry.optionLabels = choices.labels;
        }
        out[p.key] = entry;
    }
    return out;
}

module.exports = { buildParameterMap };
