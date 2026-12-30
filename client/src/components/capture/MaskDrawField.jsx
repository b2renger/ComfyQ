import React, { useRef, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Upload, X, Brush, Eraser, Undo2, Trash2, Loader2, AlertTriangle, RotateCw, Pencil, Check, Contrast } from 'lucide-react';
import { resizeImageFile } from '../../utils/imageResize';
import { uploadBox } from './uploadBox';
import { joinPictureAndMask, encodeRgbaPng } from './maskPng';
import { getInputUrl } from '../../utils/api';

// MaskDrawField — paint-a-mask input widget for BookingDialog (param type
// 'mask'). The user uploads a base image, brushes over the region they want
// the workflow to REPLACE, and we join that into a single RGBA PNG where the
// painted area is TRANSPARENT. ComfyUI's LoadImage derives its MASK output as
// `1 - alpha`, so transparent (alpha 0) → mask 1.0 → "inpaint here", and opaque
// (alpha 255) → mask 0.0 → "keep". The IMAGE output (0) is the RGB base, the
// original picture everywhere, under the painted area too (maskPng.js says why a
// canvas cannot write that). One file carries both — no graph rewiring needed —
// and the server can take it apart again: a job's ingredients hold the picture
// and the mask separately, and a mask reused from a job can be edited.
//
// Painting happens in a NEAR-FULLSCREEN modal (opened on upload, reopened via
// "Edit mask") so the canvas gets the whole viewport instead of being squashed
// into the booking form — precise masking needs room. The booking form itself
// shows a small composited preview (base + translucent mask overlay). A live
// brush-outline cursor tracks the pointer so the user sees the exact stroke size.
//
// The produced File (image/png, alpha intact) is handed up via onChange(file)
// exactly like an uploaded image, so the rest of the pipeline (POST /upload →
// generic materializer → LoadImage) is unchanged. We deliberately compose at
// the final, box-fitted resolution and do NOT re-run resizeImageFile on the
// result — a second canvas pass would antialias the hard mask edges.
//
// Mask convention:
//  - paint:   strokes drawn opaque onto an offscreen mask canvas
//  - export:  the picture's pixels, with alpha lowered wherever the mask is opaque
//             (joinPictureAndMask) → transparency exactly under the painted region.

const MAX_UNDO = 24;
// The brush colour is purely for on-screen visibility — pick whatever contrasts
// with the picture. On export only the ALPHA matters, so the colour never changes
// the produced mask.
const DEFAULT_MASK_COLOR = '#ef4444'; // red-500
const MASK_COLOR_PRESETS = ['#ef4444', '#22c55e', '#3b82f6', '#eab308', '#ffffff'];

async function fileToBitmap(file) {
    if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch { try { return await createImageBitmap(file); } catch { /* fall through */ } }
    }
    return await new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
    });
}

const MaskDrawField = ({
    paramKey,
    label,
    maxInputEdge,   // optional long-edge cap; falls back to the 1920×1080 box
    preview,        // data/server URL — used only to thumbnail a recalled mask
    recalledName,   // set when a mask from a prior job is being reused
    recalledFile,   // that mask's stored file name, to fetch its picture and mask
    onChange,       // (file: File) => void — the composited RGBA PNG
    onRemove        // () => void
}) => {
    const displayRef = useRef(null);  // the big, paint-on canvas (in the modal)
    const maskRef = useRef(null);     // offscreen: opaque strokes = the mask
    const baseRef = useRef(null);     // ImageBitmap/Image of the base picture
    const undoStack = useRef([]);     // ImageData snapshots (pre-stroke)
    const drawing = useRef(false);
    const lastPt = useRef(null);
    const hoverPt = useRef(null);     // cursor pos (canvas coords) for the brush outline
    const brushRef = useRef(48);      // mirrors `brush` so redraw() reads it without a dep
    const fileInputRef = useRef(null);

    const [dims, setDims] = useState(null);     // { w, h } once a base is loaded
    const [brush, setBrush] = useState(48);
    const [erase, setErase] = useState(false);
    const [brushColor, setBrushColor] = useState(DEFAULT_MASK_COLOR);
    const [strokes, setStrokes] = useState(0);
    const [processing, setProcessing] = useState(false);
    const [error, setError] = useState('');
    const [dragActive, setDragActive] = useState(false);
    const [editing, setEditing] = useState(false);   // is the paint modal open?
    const [previewUrl, setPreviewUrl] = useState(''); // inline composited preview

    // Never larger than the box the server accepts (uploadBox.js).
    const { maxLong, maxShort } = uploadBox(maxInputEdge);
    const reusing = !!recalledName && !dims;

    useEffect(() => { brushRef.current = brush; }, [brush]);

    // Redraw the big canvas: base picture + a translucent overlay of the painted
    // mask, plus a brush-outline cursor at the pointer so strokes land precisely.
    const redraw = useCallback(() => {
        const cv = displayRef.current, base = baseRef.current, mask = maskRef.current;
        if (!cv || !base || !mask) return;
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, cv.width, cv.height);
        ctx.drawImage(base, 0, 0);
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.drawImage(mask, 0, 0);
        ctx.restore();
        const hp = hoverPt.current;
        if (hp) {
            const r = Math.max(1, brushRef.current / 2);
            ctx.save();
            ctx.beginPath(); ctx.arc(hp.x, hp.y, r, 0, Math.PI * 2);
            ctx.lineWidth = Math.max(1.5, cv.width / 500); ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.stroke();
            ctx.beginPath(); ctx.arc(hp.x, hp.y, r, 0, Math.PI * 2);
            ctx.lineWidth = Math.max(0.75, cv.width / 1000); ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke();
            ctx.restore();
        }
    }, []);

    // Join the picture and the mask into an RGBA PNG (painted → transparent) and
    // emit it. Once when a picture loads and once on leaving the editor, not per
    // stroke: encoding 4 MP takes a moment, and the editor covers the booking
    // button, so the file is always current by the time anything can be booked.
    const commit = useCallback(async () => {
        const base = baseRef.current, mask = maskRef.current;
        if (!base || !mask) return;
        const w = mask.width, h = mask.height;
        const flat = document.createElement('canvas');
        flat.width = w; flat.height = h;
        const fctx = flat.getContext('2d', { willReadFrequently: true });
        fctx.drawImage(base, 0, 0);
        const picture = fctx.getImageData(0, 0, w, h).data;
        const painted = mask.getContext('2d').getImageData(0, 0, w, h).data;
        const blob = await encodeRgbaPng(w, h, joinPictureAndMask(picture, painted));
        onChange(new File([blob], `mask-${paramKey}.png`, { type: 'image/png' }));
    }, [onChange, paramKey]);

    // Build the small inline preview (base + translucent mask overlay) shown in
    // the booking form while the paint modal is closed.
    const renderPreview = useCallback(() => {
        const base = baseRef.current, mask = maskRef.current;
        if (!base || !mask) { setPreviewUrl(''); return; }
        const c = document.createElement('canvas');
        c.width = base.width; c.height = base.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(base, 0, 0);
        ctx.save(); ctx.globalAlpha = 0.45; ctx.drawImage(mask, 0, 0); ctx.restore();
        setPreviewUrl(c.toDataURL('image/png'));
    }, []);

    // Size the big canvas to the base resolution whenever the modal opens.
    useEffect(() => {
        if (!dims || !editing) return;
        const cv = displayRef.current;
        if (!cv) return;
        cv.width = dims.w; cv.height = dims.h;
        redraw();
    }, [dims, editing, redraw]);

    const closeEditor = useCallback(async () => {
        hoverPt.current = null;
        renderPreview();
        setProcessing(true);
        try { await commit(); }
        catch (e) { setError(e?.message || 'Couldn’t save this mask. Try a smaller picture.'); }
        finally { setProcessing(false); setEditing(false); }
    }, [renderPreview, commit]);

    // While the modal is open: Escape closes it, and the background doesn't scroll.
    useEffect(() => {
        if (!editing) return;
        // Captured and stopped: the booking form underneath listens for Escape too.
        const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); } };
        window.addEventListener('keydown', onKey, true);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', onKey, true); document.body.style.overflow = prev; };
    }, [editing, closeEditor]);

    const loadBase = async (file) => {
        if (!file) return;
        setError('');
        if (fileInputRef.current) fileInputRef.current.value = '';
        setProcessing(true);
        try {
            // resizeImageFile rejects HEIC / oversize and fits the box; it keeps
            // PNG sources as PNG. We only need a box-fitted bitmap to paint on.
            const fitted = await resizeImageFile(file, maxLong, { maxShort });
            const bmp = await fileToBitmap(fitted);
            const w = bmp.width || bmp.naturalWidth;
            const h = bmp.height || bmp.naturalHeight;
            if (!w || !h) throw new Error('Couldn’t read this image. Use a standard JPEG or PNG.');
            // On white. The mask travels in the transparency of the file, so what
            // is transparent in the picture would be repainted without having
            // been painted, and nothing on screen would say so.
            const flat = document.createElement('canvas');
            flat.width = w; flat.height = h;
            const fctx = flat.getContext('2d');
            fctx.fillStyle = '#ffffff'; fctx.fillRect(0, 0, w, h);
            fctx.drawImage(bmp, 0, 0);
            bmp.close?.();
            baseRef.current = flat;
            const mask = document.createElement('canvas');
            mask.width = w; mask.height = h;
            maskRef.current = mask;
            undoStack.current = [];
            setStrokes(0);
            setDims({ w, h });
            // Emit the image right away (empty mask → base unchanged) so the field
            // is satisfied like a normal upload, render its preview, and drop the
            // user straight into the big paint modal.
            await commit();
            renderPreview();
            setEditing(true);
        } catch (e) {
            setError(e?.message || 'Couldn’t process this image. Use a smaller JPEG or PNG.');
        } finally {
            setProcessing(false);
        }
    };

    // Back in the editor with a mask from a prior job: the server takes the stored
    // file apart, and the mask's grey level becomes the painted layer.
    const editRecalled = async () => {
        if (!recalledFile) return;
        setError('');
        setProcessing(true);
        try {
            const [picture, painted] = await Promise.all(['picture', 'mask'].map(async (part) => {
                const res = await fetch(getInputUrl(recalledFile, part));
                if (!res.ok) throw new Error('This mask can’t be edited. Draw a new one.');
                return fileToBitmap(await res.blob());
            }));
            const w = picture.width, h = picture.height;
            const layer = document.createElement('canvas');
            layer.width = w; layer.height = h;
            const lctx = layer.getContext('2d', { willReadFrequently: true });
            lctx.drawImage(painted, 0, 0);
            const px = lctx.getImageData(0, 0, w, h);
            const [r, g, b] = [1, 3, 5].map(i => parseInt(brushColor.slice(i, i + 2), 16));
            for (let i = 0; i < px.data.length; i += 4) {
                const alpha = px.data[i];   // grey: white = repaint
                px.data[i] = r; px.data[i + 1] = g; px.data[i + 2] = b; px.data[i + 3] = alpha;
            }
            lctx.putImageData(px, 0, 0);
            baseRef.current = picture;
            maskRef.current = layer;
            undoStack.current = [];
            setStrokes(1);
            setDims({ w, h });
            await commit();
            renderPreview();
            setEditing(true);
        } catch (e) {
            setError(e?.message || 'This mask can’t be edited. Draw a new one.');
        } finally {
            setProcessing(false);
        }
    };

    // ---- pointer painting (on the big modal canvas) ----
    const ptFromEvent = (e) => {
        const cv = displayRef.current;
        const rect = cv.getBoundingClientRect();
        return {
            x: (e.clientX - rect.left) * (cv.width / rect.width),
            y: (e.clientY - rect.top) * (cv.height / rect.height),
        };
    };

    const strokeTo = (pt) => {
        const mask = maskRef.current;
        if (!mask) return;
        const ctx = mask.getContext('2d');
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = brush;
        // Eraser removes painted mask; brush adds it. Both only matter by alpha.
        ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
        ctx.strokeStyle = brushColor; ctx.fillStyle = brushColor;
        const from = lastPt.current || pt;
        ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(pt.x, pt.y); ctx.stroke();
        ctx.beginPath(); ctx.arc(pt.x, pt.y, brush / 2, 0, Math.PI * 2); ctx.fill(); // round the tip / single taps
        ctx.globalCompositeOperation = 'source-over';
        lastPt.current = pt;
        redraw();
    };

    const onPointerDown = (e) => {
        if (!dims) return;
        e.preventDefault();
        try { displayRef.current.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
        // Snapshot the mask BEFORE this stroke so Undo can restore it.
        try {
            const mask = maskRef.current;
            const snap = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height);
            undoStack.current.push(snap);
            if (undoStack.current.length > MAX_UNDO) undoStack.current.shift();
        } catch { /* getImageData can throw on tainted canvas; never here (same-origin) */ }
        drawing.current = true;
        lastPt.current = null;
        hoverPt.current = ptFromEvent(e);
        strokeTo(hoverPt.current);
    };
    const onPointerMove = (e) => {
        const pt = ptFromEvent(e);
        hoverPt.current = pt;
        if (drawing.current) { e.preventDefault(); strokeTo(pt); }
        else redraw(); // just move the brush outline
    };
    const endStroke = () => {
        if (!drawing.current) return;
        drawing.current = false;
        lastPt.current = null;
        setStrokes((n) => n + 1);
    };
    const onPointerLeave = () => {
        hoverPt.current = null;
        endStroke();
        redraw(); // clear the brush outline
    };

    const undo = () => {
        const mask = maskRef.current;
        if (!mask) return;
        const snap = undoStack.current.pop();
        const ctx = mask.getContext('2d');
        if (snap) ctx.putImageData(snap, 0, 0);
        else ctx.clearRect(0, 0, mask.width, mask.height);
        setStrokes((n) => Math.max(0, n - 1));
        redraw();
    };

    // Change the mask colour. Recolours the already-painted strokes too, via
    // source-in (result = newColour where the mask is opaque, alpha preserved),
    // so the whole region stays one colour. Cosmetic only: the alpha geometry —
    // and therefore the exported PNG — is unchanged.
    const applyColor = (color) => {
        setBrushColor(color);
        const mask = maskRef.current;
        if (!mask) return;
        const ctx = mask.getContext('2d');
        ctx.save();
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, mask.width, mask.height);
        ctx.restore();
        redraw();
    };

    // Invert the mask — swap the painted (replace) and unpainted (keep) regions.
    // Useful for "paint what to keep, then flip to replace everything else"
    // (e.g. mask the subject, invert → replace the background). Builds the
    // inverse alpha by knocking the current mask out of a fully-painted layer.
    const invertMask = () => {
        const mask = maskRef.current;
        if (!mask) return;
        try {
            const snap = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height);
            undoStack.current.push(snap);
            if (undoStack.current.length > MAX_UNDO) undoStack.current.shift();
        } catch { /* getImageData never throws here (same-origin) */ }
        const tmp = document.createElement('canvas');
        tmp.width = mask.width; tmp.height = mask.height;
        const tctx = tmp.getContext('2d');
        tctx.fillStyle = brushColor;
        tctx.fillRect(0, 0, tmp.width, tmp.height);
        tctx.globalCompositeOperation = 'destination-out';
        tctx.drawImage(mask, 0, 0); // knock out where the mask is currently opaque
        const ctx = mask.getContext('2d');
        ctx.clearRect(0, 0, mask.width, mask.height);
        ctx.drawImage(tmp, 0, 0);
        setStrokes((n) => n + 1); // an undoable op — keeps undo/clear enabled
        redraw();
    };

    const clearMask = () => {
        const mask = maskRef.current;
        if (!mask) return;
        mask.getContext('2d').clearRect(0, 0, mask.width, mask.height);
        undoStack.current = [];
        setStrokes(0);
        redraw();
    };

    const reset = () => {
        baseRef.current = null; maskRef.current = null; undoStack.current = [];
        hoverPt.current = null;
        setDims(null); setStrokes(0); setError(''); setErase(false); setEditing(false); setPreviewUrl('');
        onRemove(); // clears the parent's mediaFiles + recalledMedia for this key
    };

    // ---- drag & drop onto the upload dropzone ----
    const onDragEnter = (e) => { e.preventDefault(); e.stopPropagation(); if (!processing) setDragActive(true); };
    const onDragOver = (e) => { e.preventDefault(); e.stopPropagation(); };
    const onDragLeave = (e) => { e.preventDefault(); e.stopPropagation(); setDragActive(false); };
    const onDrop = (e) => {
        e.preventDefault(); e.stopPropagation(); setDragActive(false);
        if (processing) return;
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        if (file.type && !file.type.startsWith('image/')) { setError(`“${file.name}” isn’t a picture. Use a JPEG or a PNG.`); return; }
        loadBase(file);
    };

    // Shared toolbar (brush / erase / size / colour / undo / clear) — rendered in
    // the paint modal's header.
    const toolbar = (
        <div className="flex items-center gap-2 flex-wrap">
            <button
                type="button"
                onClick={() => setErase(false)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    !erase ? 'bg-primary text-on-primary border-primary' : 'bg-surface/60 text-foreground border-border hover:border-primary/40'
                }`}
                title="Brush — mark the area to replace"
            >
                <Brush size={14} /> Brush
            </button>
            <button
                type="button"
                onClick={() => setErase(true)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    erase ? 'bg-primary text-on-primary border-primary' : 'bg-surface/60 text-foreground border-border hover:border-primary/40'
                }`}
                title="Eraser — un-mark"
            >
                <Eraser size={14} /> Erase
            </button>
            <div className="flex items-center gap-1.5 ml-1">
                <span className="text-[10px] text-muted">Size</span>
                <input
                    type="range"
                    min={4}
                    max={200}
                    step={2}
                    value={brush}
                    onChange={(e) => setBrush(Number(e.target.value))}
                    className="w-24 sm:w-32 accent-primary cursor-pointer"
                    title={`Brush size: ${brush}px`}
                />
                <span className="text-[10px] text-muted tabular-nums w-7">{brush}</span>
            </div>
            <div className="flex items-center gap-1.5 ml-1">
                <span className="text-[10px] text-muted">Colour</span>
                {MASK_COLOR_PRESETS.map((c) => (
                    <button
                        key={c}
                        type="button"
                        onClick={() => applyColor(c)}
                        className={`w-5 h-5 rounded-full transition-transform hover:scale-110 ${
                            brushColor.toLowerCase() === c ? 'ring-2 ring-primary' : 'border border-border'
                        }`}
                        style={{ backgroundColor: c }}
                        title={`Mask colour ${c}`}
                        aria-label={`Mask colour ${c}`}
                    />
                ))}
                <input
                    type="color"
                    value={brushColor}
                    onChange={(e) => applyColor(e.target.value)}
                    className="w-6 h-6 rounded-md border border-border bg-transparent cursor-pointer p-0"
                    title="Custom mask colour"
                    aria-label="Custom mask colour"
                />
            </div>
            <div className="flex items-center gap-1.5 ml-1">
                <button
                    type="button"
                    onClick={invertMask}
                    disabled={strokes === 0}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-border bg-surface/60 text-foreground hover:border-primary/40 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Invert the mask — swap the painted and unpainted areas"
                >
                    <Contrast size={14} /> Invert
                </button>
                <button
                    type="button"
                    onClick={undo}
                    disabled={strokes === 0}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-border bg-surface/60 text-foreground hover:border-primary/40 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Undo last stroke"
                >
                    <Undo2 size={14} />
                </button>
                <button
                    type="button"
                    onClick={clearMask}
                    disabled={strokes === 0}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-border bg-surface/60 text-foreground hover:border-danger/50 hover:text-danger transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Clear the mask"
                >
                    <Trash2 size={14} />
                </button>
            </div>
        </div>
    );

    return (
        <div className="space-y-2">
            <label className="text-sm font-medium text-slate-300 flex items-center gap-2 flex-wrap">
                <Brush size={14} className="text-primary" />
                <span>{label}</span>
                <span className="text-[10px] text-muted font-normal">— paint the area to replace</span>
            </label>

            {reusing ? (
                // A mask reused from a prior job ("Use these settings"): show it,
                // and offer to go on painting it or to start again.
                <div className="relative border-2 border-dashed border-primary/50 bg-primary/5 rounded-xl p-3">
                    <div className="relative aspect-video rounded-lg overflow-hidden bg-background">
                        <span className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-md bg-primary/90 text-on-primary text-[9px] font-semibold inline-flex items-center gap-1" title={recalledName}>
                            <RotateCw size={9} /> Reused mask
                        </span>
                        {preview && <img src={preview} alt="Reused mask" className="w-full h-full object-contain" />}
                    </div>
                    <div className="mt-2 flex gap-2">
                        {recalledFile && (
                            <button
                                type="button"
                                onClick={editRecalled}
                                disabled={processing}
                                className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-semibold py-2 rounded-lg bg-primary text-on-primary hover:opacity-90 transition-opacity disabled:opacity-50"
                            >
                                {processing ? <Loader2 size={13} className="animate-spin" /> : <Pencil size={13} />} Edit this mask
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={reset}
                            className="flex-1 text-xs font-medium py-2 rounded-lg border border-border bg-surface/60 hover:border-primary/40 hover:bg-surface transition-colors text-foreground"
                        >
                            Draw a new mask
                        </button>
                    </div>
                </div>
            ) : !dims ? (
                // Stage 1 — pick a base image.
                <div
                    className={`relative border-2 border-dashed rounded-xl p-3 transition-colors ${
                        dragActive ? 'border-primary bg-primary/10 ring-2 ring-primary/30' : 'border-border bg-surface/30'
                    }`}
                    onDragEnter={onDragEnter}
                    onDragOver={onDragOver}
                    onDragLeave={onDragLeave}
                    onDrop={onDrop}
                >
                    <label className={`group relative flex flex-col items-center justify-center gap-2 py-6 px-2 rounded-lg border border-border bg-background/30 cursor-pointer focus-within:ring-2 focus-within:ring-primary hover:border-primary/40 hover:bg-surface/60 transition-colors ${processing ? 'opacity-50 pointer-events-none' : ''}`}>
                        <div className="p-2 rounded-full bg-surface border border-border group-hover:border-primary/30 group-hover:scale-105 transition-all">
                            {processing
                                ? <Loader2 size={20} className="text-primary animate-spin" />
                                : <Upload size={20} className="text-muted group-hover:text-primary" />}
                        </div>
                        <span className="text-xs font-medium text-slate-300">
                            {processing ? 'Processing…' : dragActive ? 'Drop image to paint on' : 'Upload an image to mask'}
                        </span>
                        <span className="text-[10px] text-muted">click to browse or drag &amp; drop</span>
                        <input
                            ref={fileInputRef}
                            type="file"
                            className="sr-only"
                            aria-label={`${label}: upload an image to mask`}
                            accept="image/*"
                            onChange={(e) => loadBase(e.target.files?.[0])}
                        />
                    </label>
                </div>
            ) : (
                // Stage 2 — inline preview + open the big paint modal.
                <div className="border-2 border-dashed border-primary/50 bg-primary/5 rounded-xl p-3 space-y-2.5">
                    <div className="relative rounded-lg overflow-hidden bg-background">
                        <button
                            type="button"
                            onClick={() => setEditing(true)}
                            className="block w-full group"
                            title="Open the mask editor"
                        >
                            {previewUrl && (
                                <img src={previewUrl} alt="Mask preview" className="w-full max-h-72 object-contain" />
                            )}
                            <div className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
                                <span className="opacity-0 group-hover:opacity-100 transition-opacity inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold shadow-lg">
                                    <Pencil size={14} /> Edit mask
                                </span>
                            </div>
                        </button>
                        <button
                            type="button"
                            onClick={reset}
                            className="absolute top-1.5 right-1.5 p-1.5 rounded-full bg-danger text-on-primary hover:scale-110 transition-transform shadow"
                            title="Use a different image"
                        >
                            <X size={14} />
                        </button>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setEditing(true)}
                            className="flex-1 inline-flex items-center justify-center gap-2 py-2 rounded-lg bg-primary text-on-primary text-sm font-semibold hover:opacity-90 transition-opacity"
                        >
                            <Pencil size={15} /> {strokes === 0 ? 'Paint mask' : 'Edit mask'}
                        </button>
                    </div>
                    {strokes === 0 && (
                        <p className="text-[11px] text-muted flex items-center gap-1.5">
                            <AlertTriangle size={12} className="text-amber-400 shrink-0" />
                            Paint over the region you want the model to replace before booking.
                        </p>
                    )}
                </div>
            )}

            {error && (
                <div className="flex items-start gap-2 text-danger text-xs font-medium bg-danger/10 p-2.5 rounded-lg border border-danger/20">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>{error}</span>
                </div>
            )}

            {/* Near-fullscreen paint modal — the canvas fills the viewport so masks
                can be painted precisely instead of in a squashed inline box.
                Portaled to <body> so it escapes the booking dialog's stacking
                context / transforms and is truly viewport-sized. */}
            {editing && dims && createPortal(
                <div className="fixed inset-0 z-[100] flex flex-col bg-background/95 backdrop-blur-sm">
                    <div className="flex items-center gap-3 flex-wrap px-3 sm:px-4 py-2.5 border-b border-border bg-surface/80 shrink-0">
                        <div className="flex items-center gap-2 text-sm font-medium text-foreground min-w-0">
                            <Brush size={15} className="text-primary shrink-0" />
                            <span className="truncate">{label}</span>
                        </div>
                        {toolbar}
                        <button
                            type="button"
                            onClick={closeEditor}
                            disabled={processing}
                            className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-60"
                            title="Done — back to the booking form"
                        >
                            {processing ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Done
                        </button>
                    </div>

                    <div className="flex-1 min-h-0 flex items-center justify-center p-2 sm:p-4 overflow-hidden">
                        <canvas
                            ref={displayRef}
                            onPointerDown={onPointerDown}
                            onPointerMove={onPointerMove}
                            onPointerUp={endStroke}
                            onPointerLeave={onPointerLeave}
                            onPointerCancel={endStroke}
                            className="block cursor-crosshair select-none rounded-md shadow-2xl"
                            style={{ maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', touchAction: 'none' }}
                        />
                    </div>

                    <div className="shrink-0 px-3 sm:px-4 py-2 border-t border-border bg-surface/80 text-[11px] text-muted flex items-center gap-1.5">
                        {strokes === 0
                            ? <><AlertTriangle size={12} className="text-amber-400 shrink-0" /> Paint over the region you want the model to replace, then press Done.</>
                            : <><Check size={12} className="text-success shrink-0" /> Looks good — press Done to return to the booking form. You can reopen this editor anytime.</>}
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};

export default MaskDrawField;
