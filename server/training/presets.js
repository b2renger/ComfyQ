// What ComfyQ knows how to train a LoRA for, and how a result is tested and published.
//
// Every number here was measured in the pilots of 2026-11-18 and 2026-11-19 (PROJECT-HISTORY):
// a 32 GB RTX 5090, OmniLoRA 5c913f5, 20-22 subject pictures plus as many regularisation pictures,
// rank 32, 1024 px, a copy saved every 250 steps.
//   - Krea 2 Turbo: NaN at step 2 on every module set that holds `attn.wq` (an OmniLoRA bug), so
//     the module filter leaves it out. 4e-4 learned a person by 750 and a product by 500;
//     2.6 s/step, 21 GB.
//   - MOSS-Image Base: 4e-4 spilled the product's colours into unrelated scenes from step 750;
//     2e-4 kept the quality and removed most of it, and 750 steps were enough. 1.75 s/step, 12 GB.
//     ★ The 2e-4 run went NaN at step 943 while 4e-4 on the same data finished: chance as much as
//     setting. A run must keep its earlier copies, and the stop must say which survived.
// A published LoRA lands in the SERVING install's models/loras with the prefix its cards' LoRA
// menus filter on, which is all a card needs to offer it.
'use strict';

const PRESETS = {
    krea2: {
        key: 'krea2',
        label: 'Krea 2 Turbo',
        models: {
            unet: 'krea2_turbo_fp8_scaled.safetensors',
            clip: { clip_name: 'qwen3vl_4b_fp8_scaled.safetensors', type: 'krea2' },
            vae: 'qwen_image_vae.safetensors',
        },
        trainer: {
            enable_target_module_filter: true,
            // `blocks.2.` stands for every image block (OmniLoRA generalises the index) and no
            // text-fusion block; `attn.wq` is left out on purpose (NaN at step 2 otherwise).
            target_module_filter: 'blocks.2.mlp.,blocks.2.attn.wk,blocks.2.attn.wv,blocks.2.attn.wo,blocks.2.attn.gate',
        },
        defaults: { steps: 1250, learningRate: 4e-4, rank: 32 },
        secPerStep: 2.6,
        vramGb: 21,
        evalSecPerPicture: 6,
        publishPrefix: 'krea2_',
        // The card that renders regularisation and evaluation pictures, and the ones the LoRA serves on.
        evalCard: 'image_krea2_turbo_t2i_lora',
        cards: ['image_krea2_turbo_t2i_lora'],
    },
    moss: {
        key: 'moss',
        label: 'MOSS-Image Base',
        models: {
            unet: 'moss_image_base_int8_convrot.safetensors',
            clip: { clip_name: 'qwen3.5_9b_w4a8_gptq.safetensors', type: 'moss_image' },
            vae: 'flux2-vae_small.safetensors',
        },
        trainer: {},
        defaults: { steps: 750, learningRate: 2e-4, rank: 32 },
        secPerStep: 1.75,
        vramGb: 13,
        evalSecPerPicture: 26,
        publishPrefix: 'moss_',
        evalCard: 'image_moss_image_base_t2i',
        cards: ['image_moss_image_base_t2i', 'image_moss_image_t2i'],
    },
};

// How each evaluation card is told one picture: the param keys of its meta, and the fixed
// settings that make an evaluation comparable (square, no prompt improver, no layout).
// `lora` null means "no LoRA" (the baseline column, and regularisation pictures).
const CARD_SETTINGS = {
    image_krea2_turbo_t2i_lora: (text, seed, lora, strength) => ({
        primitivestringmultiline_value_30_19: text,
        primitiveboolean_value_30_24: false,                // prompt improver off
        resolutionselector_aspect_ratio_49: '1:1 (Square)',
        primitiveboolean_value_30_23: !!lora,               // the card's own LoRA branch
        ...(lora ? { loraloadermodelonly_lora_name_30_15: lora, loraloadermodelonly_strength_model_30_15: strength } : {}),
        ksampler_seed_30_3: seed,
    }),
    image_moss_image_base_t2i: (text, seed, lora, strength) => ({
        prompt_117: text,
        enhance_prompt_116: false,
        layout_24: '',
        aspect_ratio_19: '1:1 (Square)',
        lora_900: lora || '',                                // '' takes the loader out of the graph
        ...(lora ? { lora_strength_900: strength } : {}),
        seed_107: seed,
    }),
};
CARD_SETTINGS.image_moss_image_t2i = CARD_SETTINGS.image_moss_image_base_t2i;

// Run names become file names in two installs: keep them plain.
const NAME_RE = /^[a-z0-9][a-z0-9_]{1,39}$/;

module.exports = { PRESETS, CARD_SETTINGS, NAME_RE };
