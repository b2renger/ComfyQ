# Card names: a proposal (2026-11-27)

Owner: "Some workflows have the same kind of use case but very different names. We want to be simple but factual, and we want to know what the user should bring in to make it work."

Nothing is renamed yet. This file is the proposal to review; strike or rewrite any line, then the titles are applied in one pass (meta `title`, the summaries that quote another card's title, the suite captions and the seeded examples' labels that quote one, `batch-skill/reference/cards.md`).

## What is wrong today

- **One job, many verbs.** Restyling a video is "Restyle…", "Repaint…", "Redraw…", "Keep the moves, change everything else" and "Test a restyle side by side". Enlarging is "Enlarge…", "Rebuild a photo's detail", "Restore…", "Make a picture poster-sized" and "Sharpen…". A video from words is "Make a quick video", "Draft a longer video", "Film a multi-shot scene", "Make a polished multi-shot film" and "Make a sharp film clip".
- **What you bring is often missing.** "Bring a picture to life" says it; "Make a sharp film clip in 2K" does not say it needs only words; "Keep the moves, change everything else" does not say you bring a video.
- **The words that tell siblings apart are vague.** "polished", "sharper", "large and sharp", "in seconds", "slower but finer". "polished" means a bigger picture and a slower run: say that.

## Rules proposed

1. **A title says what you get and what you bring**: *Make a video from a picture*, *Restyle a video from a style picture*. "from words" when you bring only a prompt.
2. **One verb per job**, the same for every card that does it:
   | verb | means | you get |
   |---|---|---|
   | Make | something new | a picture, video, sound, 3D model |
   | Edit | change part of it, keep the rest | the same picture or video, changed |
   | Restyle | same content and motion, a new look, from a picture | the same video, redrawn |
   | Remake | same motion or shapes, everything else from your words | a new video |
   | Enlarge | more pixels | the same picture or video, bigger |
   | Restore | repair blur and compression, then enlarge | the same picture or video, cleaner |
   | Cut out | separate one named thing | a cut-out and its matte |
   | Describe | words about it | text |
3. **Siblings are told apart by a fact after a dash**: *— fast*, *— finer, slower*, *— 4 MP*, *— 2K*, *— up to 12 s*, *— silent*. Never "polished" or "sharper".
4. **The model is not in the title.** It is always shown beside it (*Title · Model*), so two cards that do the same job with different models may share a title: the model tells them apart (marked ⇄ below).
5. **"You bring" is shown on the card**, built from the card's own inputs (a picture, a video, a voice recording, a 3D model, words; "optional" where it is), so it can never drift from the graph. A small UI change, proposed with this list.

## The list

★ = the title changes meaning, not only wording: check it first.

### Pictures from words

| card · model | now | proposed | you bring |
|---|---|---|---|
| image_flux3_klein_distilled_t2i · FLUX.3 Klein distilled | Make a picture in seconds | Make a picture from words — fast | words (boxes optional) |
| image_flux3_klein_t2i · FLUX.3 Klein | Make a picture, slower but finer | Make a picture from words — finer, slower | words (boxes optional) |
| image_flux2_klein_9b_t2i · Flux2 Klein 9B | Make a true-to-life photo | Make a photo-real picture from words | words |
| image_p_h3_t2i · P-H3-Image | Make a large, detailed picture | Make a picture from words — 4 MP | words |
| ~~image_minimax_h3_image_t2i · MiniMax-H3-Image~~ (card deleted 2026-11-30) | Make a very large, detailed picture | Make a picture from words — up to 16 MP | words |
| image_qwen_image_2_1_t2i · Qwen Image 2.1 | Draw busy scenes exactly as described | Make a detailed scene from words, small text included | words |
| image_qwen_image_2_1_t2i_fix · Qwen Image 2.1 + Fix LoRA | Crisper close-ups from words, slower | Make a close-up from words — crisper, slower | words |
| image_ideogram4_t2i · Ideogram 4.0 | Design a poster with exact words | Make a poster from words, text spelled exactly | words and boxes |
| image_krea2_turbo_t2i_lora · Krea 2 Turbo | Pick a style, make a picture | Make a picture from words in a preset style | words, a style from the list |
| image_krea2_turbo_style_reference · Krea 2 Turbo | Copy the style of a picture | Make a picture from words in the style of your pictures | words, 1-3 pictures |
| ~~image_minimax_h3_t2i · MiniMax H3~~ (card deleted 2026-11-30) | Make a cinematic film still | Make a film still from words | words |
| image_moss_image_t2i · MOSS-Image SFT | Place text and objects with boxes | Make a picture from words and boxes — neat text | words, boxes optional, a LoRA optional |
| image_moss_image_base_t2i · MOSS-Image Base | Place characters with boxes | Make a picture from words and boxes — base model ⇄ | words, boxes optional, a LoRA optional |
| image_qwen_image_2512_360_panorama · Qwen-Image 2512 | Make a 360° look-around panorama | Make a 360° panorama from words | words |
| image_qwen_image_2_1_control_canny · Qwen Image 2.1 canny | Turn a drawing into a photo | Make a picture from words over a drawing's lines | a drawing or photo with clear lines, words |
| image_qwen_image_2_1_control_depth · Qwen Image 2.1 depth | Re-imagine a photo, keeping its space | Make a picture from words over a photo's depth | a photo, words |
| image_moss_image_color_depth_control · MOSS-Image | Reinvent a photo, keep its pose | Make a picture from words in a photo's pose | a photo, words |

### Editing pictures

| card · model | now | proposed | you bring |
|---|---|---|---|
| image_edit_flux3_klein_distilled_image_edit · FLUX.3 Klein distilled | Edit a picture in seconds | Edit a picture with words — fast | a picture, words |
| image_edit_flux3_klein_image_edit · FLUX.3 Klein | Edit a picture, slower but finer | Edit a picture with words — finer, slower | a picture, words |
| ~~image_edit_minimax_h3_image_edit · MiniMax-H3-Image~~ (card deleted 2026-11-30) | Edit a picture, large and sharp | Edit a picture with words — 4 MP result | a picture, words |
| image_p_h3_image_edit · P-H3-Image | Change a picture by asking | Edit a picture with words — same size ⇄ | a picture, words (say what stays) |
| image_edit_bernini_r_image_editing · Wan 2.2 Bernini-R | Change or remove things by asking | Edit a picture with words: add or remove things | a picture, words |
| image_edit_flux2_klein_9b_image_edit · Flux2 Klein 9B | Restyle a picture, keep its layout | Restyle a picture with words, keep its layout | a picture, words |
| image_edit_flux2_klein_inpaint_prompt · Flux2 Klein 9B | Repaint a marked area from words | Edit a marked area with words | a picture you paint on, words |
| image_edit_flux2_klein_inpaint_reference · Flux2 Klein 9B | Insert an object from a photo | Put a pictured object into a marked area | a picture you paint on, a picture of the object |
| image_edit_flux2_klein_9b_image_edit_ref · Flux2 Klein 9B | Edit using a second picture | Edit a picture with a second picture | two pictures, words |
| image_edit_bernini_r_image_editing_with_reference · Wan 2.2 Bernini-R | Replace an object using a reference | Replace an object with a pictured one | two pictures, words |
| image_qwen_image_2_1_image_edit · Qwen Image 2.1 | Edit a photo using reference pictures | Edit a picture with up to nine reference pictures | a picture, 1-9 more, words |
| image_edit_flux2_klein_ref_control_depth · Flux2 Klein 9B | Pose a character like a photo | Pose your character like a photo | a character picture, a pose photo, words |
| image_edit_qwen_2_1_relight_composite · Qwen Image 2.1 | Relight a pasted object to fit | Relight a pasted object to fit its picture | one collage picture |
| image_edit_qwen_2511_multiple_angles · Qwen Image-Edit 2511 | See your subject from another angle | See a picture from another angle | a picture, a camera position |
| image_edit_krea2_dynamic_character_sheet · Krea 2 Turbo | Make a full character design sheet | Make a character design sheet from a picture | a picture |
| image_edit_krea2_quadview · Krea 2 Turbo | Show a character from four sides | Make a four-view character sheet from a picture | a picture |

### Enlarging and restoring pictures

| card · model | now | proposed | you bring |
|---|---|---|---|
| utility_pid_image_upscale · PiD | Make a picture poster-sized, 4× bigger | Enlarge a picture 4× — clean pictures, for print | a sharp picture |
| utility_seedvr2_4k_upscale · SeedVR2 | Rebuild a photo's detail at 4K | Restore and enlarge a photo — to 4K | a photo |
| utility_seedvr2_7b_int8_image_upscale · SeedVR2 7B | Rebuild a photo's detail, fast | Restore and enlarge a photo — fast | a photo |
| utility_qwen_2511_unblur_upscale · Qwen Image Edit 2511 | Sharpen a blurry portrait | Restore a blurry portrait | a photo of a person |
| utility_kandinsky_sr_image_upscale · Kandinsky ImageSR 2.0 (added 2026-11-30) | Enlarge a picture 2× or 4×, in seconds | Restore and enlarge a picture — 2× or 4×, in seconds | a picture |
| utility_rmbg3_remove_background · RMBG 3.0 (added 2026-11-30) | Remove the background, glass and hair included | Cut out the subject — see-through parts kept | a picture (+ optional note on its materials) |
| 3d_ultratex_texture_3d_model · UltraTex (added 2026-11-30) | Paint a 3D model from a picture | Texture a 3D model from a picture | a 3D model with a UV map + a picture of the object |
| utility_image_segment_wevisone_vl · WeVisOne-VL 2B | Cut out a named thing from a picture | (unchanged) | a picture, the thing's name |

### Videos from words

| card · model | now | proposed | you bring |
|---|---|---|---|
| video_minimax_h3_t2v_turbo · MiniMax H3 | Make a quick video with sound | Make a video from words — fast, 5 s | words |
| video_fastvideo_fasth3_t2v · FastVideo FastH3 | Draft a longer video with sound | Make a video from words — up to 12 s | words |
| video_ltx2_5_t2v · LTX 2.5 | Film a multi-shot scene from text | Make a multi-shot video from words — up to 10 s | words |
| video_pika_h3_flex_t2v · Pika H3 Flex | Make a polished multi-shot film | Make a multi-shot video from words — large, up to 15 s | words |
| video_minimax_h3_t2v_2k · MiniMax H3 | Make a sharp film clip in 2K | Make a video from words — 2K, slow | words |
| video_minimax_h3_seamless_loop · MiniMax H3 | Make a video that loops forever | Make a looping video from words | words, a picture optional |
| video_minimax_h3_style_reference · MiniMax H3 Style Reference | Make a video in the style of a picture | Make a video from words in the style of a picture | a picture, words |

All of these come with sound; the one silent video card says so.

### Videos from pictures

| card · model | now | proposed | you bring |
|---|---|---|---|
| video_ltx2_5_i2v · LTX 2.5 | Bring a picture to life | Make a video from a picture ⇄ | a picture, words |
| video_minimax_h3_i2v_4step · MiniMax H3 | Make a picture move and talk | Make a video from a picture — people speak your line | a picture, words |
| video_ltx2_3_ia2v_iclora · LTX 2.3 | Make a picture speak a recording | Make a picture speak your voice recording | a picture, a voice recording, words |
| video_ltx2_5_flf2v · LTX 2.5 | Make a video between two pictures | Make a video between two pictures ⇄ | two pictures, words |
| video_pika_h3_flex_fl2va · Pika H3 Flex | Animate between two pictures, polished | Make a video between two pictures — large, slower | a first picture, a last one optional, words |
| video_fastvideo_fasth3_i2v · FastVideo FastH3 | Start or end on your picture | Make a video that starts or ends on a picture | a first and/or a last picture, words |
| video_wan22_4_key_frames · Wan 2.2 | Animate through four key frames | Make a video through four pictures — silent | four pictures, words |
| video_fastvideo_fasth3_omniref_r2v · FastVideo FastH3 OmniRef | Put your pictures in a video | Make a video with your pictures in it — fast | 1-4 pictures, words |
| video_pika_h3_flex_ref2va · Pika H3 Flex | Make a polished film from pictures | Make a video with your pictures in it — large, slower | 1-4 pictures, words |
| video_ltx2_3_ic_lora_ingredients · LTX 2.3 IC-LoRA | Turn a reference sheet into video | Make a video from a reference sheet | one sheet (character, prop, place), words |
| video_minimax_h3_seamless_loop_fasth3 · FastH3-Omni | Loop a picture into endless motion | Make a looping video from a picture | a picture, words |
| video_liveportrait_image2video · LivePortrait | Copy facial expressions onto a portrait | Copy a video's facial expressions onto a portrait — silent | a portrait, a video of a face |

### Editing videos

| card · model | now | proposed | you bring |
|---|---|---|---|
| video_edit_minimax_h3_v2v_video_reference · MiniMax H3 | Edit a video, sound and all | Edit a video with words — new sound | a video, words |
| video_edit_bernini_r_video_editing · Wan 2.2 Bernini-R | Change one thing in a video | Edit one thing in a video with words | a short video, words |
| video_edit_bernini_r_video_editing_with_reference · Wan 2.2 Bernini-R | Copy an outfit onto a video | Dress the person in a video in a pictured outfit | a video, a picture of clothes, words |
| video_edit_wan21_scail2_character_replacement · SCAIL-2 | Replace a person in a video | Replace the person in a video with your character | a character picture, a video |
| video_edit_wan_animate2 · Wan Animate 2 ★ | Give a character a video's moves | Make your character do a video's moves, in its own picture | a character picture, a video |
| video_edit_bernini_r_video_editing_ref_autoprompt · Wan 2.2 Bernini-R ★ | Move a video into a picture | Make your character follow a video's moves loosely — no prompt | a character-in-a-place picture, a video |

### Remaking a video from words (motion or shapes kept)

| card · model | now | proposed | you bring |
|---|---|---|---|
| video_edit_ltx2_5_iclora_pose_control · LTX 2.5 IC-LoRA ★ | Keep the moves, change everything else | Remake a video from words, keep the moves ⇄ | a video of someone moving, words |
| video_edit_minimax_h3_fun_controlnet_union · MiniMax H3 ControlNet ★ | Copy someone's moves onto anyone | Remake a video from words, keep the moves ⇄ | a video of someone moving, words |
| video_edit_ltx2_5_iclora_canny_control · LTX 2.5 IC-LoRA | Restyle a video, keep its outlines | Remake a video from words, keep its outlines ⇄ | a video, words |
| video_edit_minimax_h3_fun_controlnet_canny · MiniMax H3 ControlNet | Redraw a video over its outlines | Remake a video from words, keep its outlines ⇄ | a video, words |
| video_edit_minimax_h3_fun_controlnet_depth · MiniMax H3 ControlNet | Restyle a video, keep its shapes | Remake a video from words, keep its 3D shapes | a video, words |
| video_edit_ltx2_5_iclora_union_control · LTX 2.5 IC-LoRA | Restyle a video, keep its layout | Remake a video from words, keep its layout | a video, a repainted first frame optional, words |
| video_edit_minimax_h3_loop_restyle · MiniMax H3 | Repaint a loop, keep it seamless | Remake a looping video from words, still looping | a looping video, words |

### Restyling a video from a picture (content and motion kept)

| card · model | now | proposed | you bring |
|---|---|---|---|
| video_edit_minimax_h3_style_transfer · MiniMax H3 Style Transfer | Restyle a video from a style picture | Restyle a video from a style picture ⇄ | a video, a style picture, words |
| video_edit_ltx2_5_restyle_iclora · LTX 2.5 ReStyle IC-LoRA | Repaint a video after a style picture, sharper | Restyle a video from a style picture — 2× size ⇄ | a video, a style picture, words |
| video_edit_ltx2_3_restyle_iclora · LTX 2.3 ReStyle IC-LoRA | Repaint a video after a style picture | Restyle a video from a style picture ⇄ | a video, a style picture, words |
| ~~video_edit_wan_idv2v_restyle_hires~~ (deleted 2026-12-11) · Wan 2.1 ID-V2V | Restyle a video from one frame | Restyle a video from its repainted first frame | a video, its first frame repainted |
| video_edit_wan_idv2v_restyle_compare · Wan 2.1 ID-V2V | Test a restyle side by side | Restyle a video from its repainted first frame — side-by-side test | a video, its first frame repainted |
| video_edit_ltx2_5_layout_to_render · LTX 2.5 Layout to Render ★ | Turn a 3D layout animation into a finished shot | Render a grey 3D animation from a look picture ⇄ | a grey 3D animation, its first frame as it should look, words |
| video_edit_ltx2_3_3dreal_vid2vid · LTX 2.3 3DReal ★ | Turn a rough 3D render photoreal | Render a grey 3D animation from a look picture ⇄ | a grey 3D animation, its first frame as it should look, words |

The last two do the same job (2.5 is the successor), hence one title.

### Enlarging, restoring and cutting out videos

| card · model | now | proposed | you bring |
|---|---|---|---|
| utility_relayvsr_video_x2_upscale · RelayVSR | Enlarge a video twice, in one pass | Enlarge a video 2× — fast | a video (1-5 s used) |
| utility_relayvsr_video_x4_upscale · RelayVSR | Enlarge a small video four times, in one pass | Enlarge a small video 4× — fast | a small video (1-5 s used) |
| utility_ltx2_5_video_deblur_upscale · LTX 2.5 | Enlarge a video 2×, adding detail | Enlarge a video 2×, inventing detail | a video with sound, a first frame optional |
| utility_seedvr2_3b_int8_video_upscale · SeedVR2 3B | Restore and enlarge a video ×2 | Restore and enlarge a video — 2× | a short video |
| utility_seedvr2_hd_upscale · SeedVR2 | Restore a video to 1080p | Restore and enlarge a video — to 1080p | a short video |
| utility_video_frame_interpolation · FILM | Make a video smoother or slow-motion | Add in-between frames to a video: smoother or slow motion | a video |
| utility_video_segment_sam3 · SAM3 | Isolate a named object in video | Cut out a named thing from a video | a video, the thing's name |

### 3D, sound, descriptions

| card · model | now | proposed | you bring |
|---|---|---|---|
| 3d_triposplat_image_to_gaussian_splat · TripoSplat | Turn a picture into 3D, fast | Make a 3D splat from a picture — fast | a picture |
| 3d_idol_image_to_gaussian_splat · IDOL | Turn a picture into 3D, with a turntable video | Make a 3D splat and a turntable video from a picture | a picture |
| 3d_pixal3d_trellis2_image_to_model · Pixal3D / TRELLIS.2 | Turn a picture into textured 3D | Make a textured 3D model from a picture | a picture |
| 3d_pixal3d_multi_views · Pixal3D Multi-View | Turn four views into 3D | Make a textured 3D model from four views | four pictures: front, sides, back |
| 3d_mesh_remesh_decimate · Remesh & decimate | Turn a 3D model low-poly | Simplify a 3D model to low-poly | a 3D model |
| 3d_mesh_uv_unwrap · UV unwrap & bake AO | Prepare a 3D model for texturing | (unchanged) | a 3D model |
| audio_stable_audio_3_medium · Stable Audio 3 | Make music or sound effects | Make music or sound effects from words | words |
| audio_yue2_music_cover · YuE2 | Cover a song in another style | (unchanged) | a song, new words or a style |
| describe_gemma4_image_description · Gemma 4 | Describe a picture in words | (unchanged) | a picture |
| describe_gemma4_video_description · Gemma 4 | Describe a video in words | (unchanged) | a video |

## To decide

1. The verbs table: "Remake" for words-driven video changes beside "Restyle" for picture-driven ones; or one word for both.
2. Shared titles (⇄) where only the model differs, or a fact after a dash on every card.
3. The "You bring" line built from the card's inputs: yes or no.
