// The graphs the training ComfyUI runs: one OmniLoRA training graph, and a card's OWN graph set
// for one picture (regularisation pictures and evaluation sheets use the card students will use,
// so what the sheet shows is what the card gives).
'use strict';
const fs = require('fs');
const path = require('path');
const { unlinkEmptyMedia, applyWhenEmptySet } = require('../workers/optionalMedia');
const { CARD_SETTINGS } = require('./presets');

// One training run. The trigger word lives in the subject captions, never in the loader:
// OmniLoRA prefixes `trigger_word` to EVERY caption (dataset.py), regularisation ones included,
// which teaches the trigger to everything (pilot 2026-11-18).
function trainingGraph({ preset, datasetPath, name, steps, rank, learningRate, every, loraDir, randomFlip = false }) {
    const s = Math.round(steps);
    return {
        1: { class_type: 'UNETLoader', inputs: { unet_name: preset.models.unet, weight_dtype: 'default' } },
        2: { class_type: 'CLIPLoader', inputs: { ...preset.models.clip, device: 'default' } },
        3: { class_type: 'VAELoader', inputs: { vae_name: preset.models.vae } },
        4: { class_type: 'OmniLoRADatasetLoader', inputs: {
            dataset_path: datasetPath, trigger_word: '', default_caption: '', resolution: 1024,
            batch_size: 1, num_repeats: 1, center_crop: true, aspect_ratio_bucketing: true,
            random_flip: !!randomFlip, caption_dropout: 0 } },
        5: { class_type: 'OmniLoRAPrecomputeConditioning', inputs: { dataset: ['4', 0], vae: ['3', 0], clip: ['2', 0], offload_encoders_after_cache: true } },
        6: { class_type: 'OmniLoRATrainer', inputs: {
            model: ['1', 0], cached_data: ['5', 0], model_architecture: 'auto', backend: 'auto', reserve_vram_gb: 0.5,
            optimizer: 'radamw', rank, alpha: rank, learning_rate: learningRate, lr_scheduler: 'cosine',
            warmup_steps: Math.min(50, Math.floor(s / 10)), steps: s, grad_accum_steps: 1,
            gradient_checkpointing: true, checkpoint_every_n_steps: every,
            checkpoint_prefix: name, custom_checkpoint_dir: loraDir, lora_dtype: 'bf16', seed: 42,
            ...preset.trainer } },
        7: { class_type: 'OmniLoRASave', inputs: { lora: ['6', 1], output_lora_name: name, append_step_count: false, custom_output_dir: loraDir } },
        8: { class_type: 'OmniLoRALossTracker', inputs: { training_summary: ['6', 2] } },
    };
}

// A card's graph with `values` set by param key, exactly as a booking would set them: empty
// optional slots taken out (the MOSS LoRA), then every value written to its node field.
function cardGraph({ workflowsDir, cardId, text, seed, lora, strength = 1, prefix }) {
    const settings = CARD_SETTINGS[cardId];
    if (!settings) throw new Error(`no training settings for the card ${cardId}`);
    const dir = path.join(workflowsDir, cardId);
    const api = JSON.parse(fs.readFileSync(path.join(dir, `${cardId}.api.json`), 'utf8'));
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${cardId}.meta.json`), 'utf8'));
    const params = meta.exposedParameters || [];
    const values = settings(text, seed, lora, strength);
    const byKey = new Map(params.map(p => [p.key, p]));
    for (const k of Object.keys(values)) {
        if (!byKey.has(k)) throw new Error(`${cardId}: the card has no setting "${k}" any more — update server/training/presets.js`);
    }
    let g = unlinkEmptyMedia({ apiWorkflow: api, exposedParameters: params, paramValues: values }).workflow;
    g = applyWhenEmptySet({ apiWorkflow: g, exposedParameters: params, paramValues: values }).workflow;
    for (const [k, v] of Object.entries(values)) {
        const p = byKey.get(k);
        if (v === '' || v == null) continue;
        const node = g[p.nodeId];
        if (!node) throw new Error(`${cardId}: setting "${k}" points at node ${p.nodeId}, which is not in the graph`);
        node.inputs[p.field] = v;
    }
    let saves = 0;
    for (const node of Object.values(g)) {
        if (node.inputs && Object.prototype.hasOwnProperty.call(node.inputs, 'filename_prefix')) { node.inputs.filename_prefix = prefix; saves++; }
    }
    if (!saves) throw new Error(`${cardId}: no save node to write the picture`);
    return g;
}

module.exports = { trainingGraph, cardGraph };
