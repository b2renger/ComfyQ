import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ConfirmDialog from '../ui/ConfirmDialog';
import {
    X, Check, Plus, Type, Box, Trash2, ChevronUp, ChevronDown, LayoutTemplate,
    AlertTriangle, CheckCircle2, Camera, Palette, Maximize, Minimize, User,
    Eraser, Copy, Download, FolderOpen,
} from 'lucide-react';
import {
    readPrompt, checkCaption, captionToModel, modelToCaption, formatCaption, emptyModel,
    newElement, aspectFromOption, normalizeHex, flattenToText, looksLikeCaption,
    MAX_STYLE_COLORS, MAX_ELEMENT_COLORS, MEDIUM_SUGGESTIONS,
} from '../../utils/ideogramCaption';
import {
    readLayout, layoutToElements, elementsToLayout, formatLayout, checkLayout, describeLayout,
} from '../../utils/mossLayout';
import { copyToClipboard } from '../../utils/clipboard';

// Visual composer for Ideogram 4's structured JSON prompt.
//
// The student lays out the picture instead of hand-writing JSON: drag on the
// canvas to place an object or a piece of text, describe it, pick colors, fill
// in the style and background. Apply writes a caption in Ideogram's exact
// schema and key order back into the prompt box. Rendered by DynamicParamFields
// for any textarea param whose meta says `"format": "ideogram4-caption"`, and
// as `variant="ideogram46"` for `"format": "ideogram46-caption"`: the same
// caption for Ideogram 4.6, which also reads plain text (its Magic Prompt
// rewrites it) and does not block box-less elements, so the warnings that
// exist only because Ideogram 4 blocked those are left out.
//
// `variant="moss"` reuses the canvas for MOSS-Image's layout field
// (`"format": "moss-layout"`): the same boxes, but only the boxes — the overall
// caption is the card's ordinary prompt — every box keeps a position (the node
// rejects one without), and an object box can be marked as a character. See
// utils/mossLayout.js.

const MIN_BOX = 20;                     // smallest box edge, in 0–1000 units
const clamp = (n) => Math.max(0, Math.min(1000, Math.round(n)));
// One distinct color per element, so overlapping boxes stay tellable apart.
const ELEMENT_COLORS = ['#38BDF8', '#F472B6', '#A3E635', '#FB923C', '#A78BFA', '#2DD4BF', '#FACC15', '#F87171'];
const colorAt = (i) => ELEMENT_COLORS[i % ELEMENT_COLORS.length];

// ---------------------------------------------------------------------------
// Status of the prompt box, shown under it in the booking form.

export const describePrompt = (text, variant = 'ideogram') => {
    const r = readPrompt(text);
    if (r.kind === 'empty') return { level: 'none' };
    if (r.recovered) {
        // A caption with something around it: the composer reads it, but the
        // card's graph reads the box as written (4.6: not starting with "{"
        // sends it through Magic Prompt; 4.0: not JSON, likely blocked).
        return {
            level: 'warn', short: `Caption pasted with ${r.recovered}`,
            detail: variant === 'ideogram46'
                ? 'As it is, the card would treat it as plain text and rewrite it with Magic Prompt. Clean up keeps the caption alone (the composer reads it either way).'
                : 'As it is, Ideogram 4 would not read it as a caption. Clean up keeps the caption alone (the composer reads it either way).',
            cleanup: formatCaption(r.value),
        };
    }
    if (variant === 'ideogram46') {
        // The card's graph sends any text that starts with "{" as written and
        // runs everything else through Magic Prompt.
        if (r.kind === 'plain') {
            return { level: 'ok', short: 'Plain text ✓', detail: 'Magic Prompt turns it into Ideogram’s caption. To place each element yourself, open the composer.' };
        }
        if (r.kind === 'broken') {
            return { level: 'error', short: 'Not valid JSON', detail: `${r.error}. Text that starts with “{” is sent as written, without Magic Prompt: fix the JSON, or write plain text instead.` };
        }
        if (r.kind !== 'object' || !looksLikeCaption(r.value)) {
            return { level: 'warn', short: 'Not Ideogram’s JSON format', detail: 'JSON is sent as written, without Magic Prompt. Open the composer to turn it into a caption, or write plain text instead.' };
        }
        const w46 = checkCaption(r.value, { lenient: true });
        if (w46.length === 0) return { level: 'ok', short: 'Ideogram caption ✓ (sent as written, without Magic Prompt)' };
        return { level: 'warn', short: `${w46.length} format issue${w46.length === 1 ? '' : 's'}`, detail: w46.join('\n') };
    }
    if (r.kind === 'broken') {
        return { level: 'error', short: 'Not valid JSON', detail: `${r.error}. Ideogram 4 will most likely return “Image blocked by safety filter”.` };
    }
    if (r.kind !== 'object' || !looksLikeCaption(r.value)) {
        return {
            level: 'warn',
            short: r.kind === 'object' ? 'Not Ideogram’s JSON format' : 'Plain text',
            detail: 'Ideogram 4 only understands its own JSON caption and often blocks anything else. Open the composer to turn it into one.',
        };
    }
    const warnings = checkCaption(r.value);
    if (warnings.length === 0) return { level: 'ok', short: 'Ideogram caption ✓' };
    return { level: 'warn', short: `${warnings.length} format issue${warnings.length === 1 ? '' : 's'}`, detail: warnings.join('\n') };
};

// ---------------------------------------------------------------------------
// Small form pieces

const inputCls = 'w-full bg-background border border-border rounded-lg px-2.5 py-2 text-sm text-foreground placeholder:text-muted/60 focus:ring-2 focus:ring-primary focus:border-transparent outline-none';

// `group`: several controls under one name. A <label> hands every click on its
// text to the first of them, and in a palette that one removes a colour.
const Field = ({ label, hint, group = false, children }) => {
    const Tag = group ? 'div' : 'label';
    return (
        <Tag className="block space-y-1" {...(group ? { role: 'group', 'aria-label': label } : {})}>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</span>
            {children}
            {hint && <span className="block text-[10px] text-muted/80">{hint}</span>}
        </Tag>
    );
};

const TextArea = ({ value, onChange, rows = 2, placeholder }) => (
    <textarea
        className={`${inputCls} resize-y leading-relaxed`}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
    />
);

const PaletteEditor = ({ colors, max, onChange }) => {
    const [pick, setPick] = useState('#3366FF');
    const full = colors.length >= max;
    const add = () => {
        const hex = normalizeHex(pick);
        if (!hex || full || colors.includes(hex)) return;
        onChange([...colors, hex]);
    };
    return (
        <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
                {colors.map((c) => (
                    <button
                        key={c}
                        type="button"
                        onClick={() => onChange(colors.filter(x => x !== c))}
                        className="group relative w-7 h-7 rounded-md border border-border shadow-sm"
                        style={{ backgroundColor: c }}
                        title={`${c} — click to remove`}
                    >
                        <X size={12} className="absolute inset-0 m-auto text-white opacity-0 group-hover:opacity-100 drop-shadow" />
                    </button>
                ))}
                {colors.length === 0 && <span className="text-[11px] text-muted italic">No colors — optional</span>}
            </div>
            <div className="flex items-center gap-1.5">
                <input
                    type="color"
                    value={pick}
                    onChange={(e) => setPick(e.target.value)}
                    className="w-9 h-8 rounded border border-border bg-background cursor-pointer"
                    disabled={full}
                />
                <button
                    type="button"
                    onClick={add}
                    disabled={full}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-border bg-surface text-xs text-foreground hover:bg-surface/70 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                    <Plus size={12} /> Add color
                </button>
                <span className="text-[10px] text-muted ml-auto">{colors.length}/{max}</span>
            </div>
        </div>
    );
};

const Section = ({ icon: Icon, title, children, right }) => (
    <section className="space-y-3 border-b border-border pb-4">
        <div className="flex items-center gap-2">
            <Icon size={14} className="text-primary" />
            <h4 className="text-xs font-bold uppercase tracking-widest text-foreground">{title}</h4>
            {right && <div className="ml-auto">{right}</div>}
        </div>
        {children}
    </section>
);

// ---------------------------------------------------------------------------
// The composer modal

// The prompt box's text → the composer's starting model, plus a note when the
// text wasn't an Ideogram caption.
const loadPrompt = (value) => {
    const r = readPrompt(value);
    const model = emptyModel();
    if (r.kind === 'object' && looksLikeCaption(r.value)) {
        return { model: captionToModel(r.value), notice: r.recovered ? `Read the caption from what was pasted, without ${r.recovered}. Apply writes it back clean.` : '' };
    }
    if (r.kind === 'object' || r.kind === 'other-json') {
        model.highLevel = typeof r.value === 'string' ? r.value : flattenToText(r.value);
        return { model, notice: 'This prompt wasn’t in Ideogram’s format, so its text became the high-level description. Rewrite it as one or two sentences, then add the style, background and elements.' };
    }
    if (r.kind === 'plain') {
        model.highLevel = String(value).trim();
        return { model, notice: 'Your text became the high-level description. Now add the style, the background and the elements.' };
    }
    if (r.kind === 'broken') {
        return { model, notice: `The prompt box doesn’t contain valid JSON (${r.error}), so the composer starts empty. The prompt box stays unchanged until you press Apply.` };
    }
    return { model, notice: '' };
};

// The layout field's text (+ the character numbers) → the starting model.
const loadLayout = (value, characters) => {
    const r = readLayout(value);
    const model = emptyModel();
    if (r.kind === 'list') {
        model.elements = layoutToElements(r.elements, characters);
        return { model, notice: r.recovered ? `Read the boxes from what was pasted, without ${r.recovered}. Apply writes them back clean.` : '' };
    }
    if (r.kind === 'broken' || r.kind === 'other') {
        return { model, notice: `The layout field doesn’t hold a list of boxes (${r.error}), so the composer starts empty. The field stays unchanged until you press Apply.` };
    }
    return { model, notice: '' };
};

// Mounted only while open, so every opening starts from the prompt box's
// current text (no frame of the previous session).
const IdeogramComposer = ({ value, aspectOption, label, onApply, onClose, variant = 'ideogram', characters = '', backgroundUrl = null }) => {
    // 'moss' and 'flux3' are the boxes-only form. FLUX.3's layout node cites box
    // N as <obj_N> and reads neither a character flag nor colour palettes, so
    // the flux3 form drops both and labels boxes the way the prompt cites them.
    const flux3 = variant === 'flux3';
    const moss = variant === 'moss' || flux3;
    const v46 = variant === 'ideogram46';
    const [initial] = useState(() => (moss ? loadLayout(value, characters) : loadPrompt(value)));
    const [model, setModel] = useState(initial.model);
    const [selectedId, setSelectedId] = useState(initial.model.elements[0]?.id ?? null);
    const [notice, setNotice] = useState(initial.notice);
    const [draft, setDraft] = useState(null);        // box being drawn: [y1,x1,y2,x2]
    const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
    const [wideCanvas, setWideCanvas] = useState(false);
    const areaRef = useRef(null);
    const stageRef = useRef(null);
    const drag = useRef(null);
    // On an edit card the boxes sit on the uploaded picture, so the canvas takes
    // ITS shape; the node normalises boxes to the frame, whatever its size.
    const [bgAspect, setBgAspect] = useState(null);
    useEffect(() => {
        if (!backgroundUrl) { setBgAspect(null); return undefined; }
        let live = true;
        const img = new Image();
        img.onload = () => { if (live && img.naturalWidth && img.naturalHeight) setBgAspect(img.naturalWidth / img.naturalHeight); };
        img.src = backgroundUrl;
        return () => { live = false; };
    }, [backgroundUrl]);
    const aspect = bgAspect || aspectFromOption(aspectOption);

    const update = useCallback((patch) => setModel(m => ({ ...m, ...patch })), []);
    const updateElement = useCallback((id, patch) => setModel(m => ({
        ...m, elements: m.elements.map(el => (el.id === id ? { ...el, ...patch } : el)),
    })), []);
    const removeElement = useCallback((id) => {
        setModel(m => ({ ...m, elements: m.elements.filter(el => el.id !== id) }));
        setSelectedId(s => (s === id ? null : s));
    }, []);
    const addElement = (type) => {
        const el = newElement(type, type === 'text' ? [100, 200, 220, 800] : [300, 300, 700, 700]);
        setModel(m => ({ ...m, elements: [...m.elements, el] }));
        setSelectedId(el.id);
    };
    const moveElement = (id, dir) => setModel(m => {
        const i = m.elements.findIndex(el => el.id === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= m.elements.length) return m;
        const els = [...m.elements];
        [els[i], els[j]] = [els[j], els[i]];
        return { ...m, elements: els };
    });

    // Largest stage with the job's aspect ratio that fits the canvas area.
    useEffect(() => {
        if (!areaRef.current) return;
        const el = areaRef.current;
        const fit = () => {
            const aw = el.clientWidth, ah = el.clientHeight;
            if (!aw || !ah) return;
            const w = Math.min(aw, ah * aspect);
            setStageSize({ w: Math.floor(w), h: Math.floor(w / aspect) });
        };
        fit();
        const ro = new ResizeObserver(fit);
        ro.observe(el);
        return () => ro.disconnect();
    }, [aspect, wideCanvas]);

    // Leaving without Apply drops the layout: ask when there is one to drop.
    const [askClose, setAskClose] = useState(false);
    const requestClose = useCallback(() => {
        if (model !== initial.model) setAskClose(true);
        else onClose();
    }, [model, initial.model, onClose]);

    // Keys: Escape closes without applying; Delete removes the selected element
    // unless the student is typing in a field. Taken in the capture phase, so that
    // Escape does not reach the booking form underneath.
    useEffect(() => {
        const onKey = (e) => {
            if (askClose) return;
            if (e.key === 'Escape') { e.stopPropagation(); requestClose(); return; }
            const tag = (e.target?.tagName || '').toLowerCase();
            if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && !['input', 'textarea', 'select'].includes(tag)) {
                e.preventDefault();
                removeElement(selectedId);
            }
        };
        window.addEventListener('keydown', onKey, true);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', onKey, true); document.body.style.overflow = prevOverflow; };
    }, [requestClose, askClose, selectedId, removeElement]);

    // ---- canvas pointer handling ------------------------------------------
    const pointAt = (e) => {
        const r = stageRef.current.getBoundingClientRect();
        return { x: clamp(((e.clientX - r.left) / r.width) * 1000), y: clamp(((e.clientY - r.top) / r.height) * 1000) };
    };

    const onPointerDown = (e) => {
        if (e.button !== 0 || !stageRef.current) return;
        const p = pointAt(e);
        const handle = e.target.closest('[data-handle]');
        const boxEl = e.target.closest('[data-box]');
        stageRef.current.setPointerCapture(e.pointerId);
        if (handle || boxEl) {
            const id = (handle || boxEl).getAttribute(handle ? 'data-handle' : 'data-box');
            const el = model.elements.find(x => x.id === id);
            if (!el?.bbox) return;
            setSelectedId(id);
            drag.current = { mode: handle ? 'resize' : 'move', id, start: p, orig: el.bbox };
        } else {
            drag.current = { mode: 'new', start: p };
            setDraft([p.y, p.x, p.y, p.x]);
        }
        e.preventDefault();
    };

    const onPointerMove = (e) => {
        const d = drag.current;
        if (!d) return;
        const p = pointAt(e);
        if (d.mode === 'new') {
            // Kept on the ref too: pointerup can arrive before React re-renders
            // with the last move, and the box must end where the pointer did.
            d.box = [Math.min(d.start.y, p.y), Math.min(d.start.x, p.x), Math.max(d.start.y, p.y), Math.max(d.start.x, p.x)];
            setDraft(d.box);
        } else if (d.mode === 'move') {
            const [y1, x1, y2, x2] = d.orig;
            const dy = Math.max(-y1, Math.min(1000 - y2, p.y - d.start.y));
            const dx = Math.max(-x1, Math.min(1000 - x2, p.x - d.start.x));
            updateElement(d.id, { bbox: [y1 + dy, x1 + dx, y2 + dy, x2 + dx] });
        } else if (d.mode === 'resize') {
            const [y1, x1] = d.orig;
            updateElement(d.id, { bbox: [y1, x1, Math.max(y1 + MIN_BOX, p.y), Math.max(x1 + MIN_BOX, p.x)] });
        }
    };

    const onPointerUp = () => {
        const d = drag.current;
        drag.current = null;
        if (d?.mode !== 'new') return;
        const box = d.box;
        setDraft(null);
        if (!box || box[2] - box[0] < MIN_BOX || box[3] - box[1] < MIN_BOX) {
            setSelectedId(null);                    // a click on empty canvas
            return;
        }
        const el = newElement('obj', box);
        setModel(m => ({ ...m, elements: [...m.elements, el] }));
        setSelectedId(el.id);
    };

    // ---- output -----------------------------------------------------------
    const caption = useMemo(() => (moss ? null : modelToCaption(model)), [model, moss]);
    const layout = useMemo(() => (moss ? elementsToLayout(model.elements) : null), [model, moss]);
    const warnings = useMemo(() => (moss ? checkLayout(layout.list) : checkCaption(caption, { lenient: v46 })), [moss, layout, caption, v46]);
    const outputText = moss ? (formatLayout(layout.list) || '(empty — no layout)') : formatCaption(caption);
    const selected = model.elements.find(el => el.id === selectedId) || null;

    const apply = () => {
        if (moss) onApply(formatLayout(layout.list), layout.characters);
        else onApply(formatCaption(caption));
        onClose();
    };

    // ---- export / import (2026-12-10) -------------------------------------
    // The layout as a file or on the clipboard, and back: the owner wanted to
    // keep a composed layout and rebuild it later. The text is what Apply
    // writes, so it also pastes straight into a prompt box. A MOSS layout with
    // character boxes travels as { elements, character_boxes }, since those
    // numbers live in a separate field and would otherwise be lost.
    const fileRef = useRef(null);
    const exportText = moss
        ? (variant === 'moss' && layout.characters
            ? JSON.stringify({ elements: layout.list, character_boxes: layout.characters }, null, 2)
            : formatLayout(layout.list))
        : formatCaption(caption);
    const exportName = flux3 ? 'flux3-layout.json' : moss ? 'moss-layout.json' : v46 ? 'ideogram46-caption.json' : 'ideogram-caption.json';
    const copyOut = async () => {
        const ok = await copyToClipboard(exportText);
        setNotice(ok ? 'Copied. Paste it into this card’s prompt box (or a text file) to rebuild this layout later.' : 'The browser refused to copy; use Save instead.');
    };
    const saveOut = () => {
        const url = URL.createObjectURL(new Blob([exportText], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url; a.download = exportName;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const openFile = async (file) => {
        if (!file) return;
        let text = '';
        try { text = await file.text(); } catch { setNotice(`Could not read ${file.name}.`); return; }
        if (moss) {
            const r = readLayout(text);
            if (r.kind !== 'list') { setNotice(`${file.name} doesn’t hold a list of boxes, so nothing was loaded.`); return; }
            const chars = typeof r.value?.character_boxes === 'string' ? r.value.character_boxes : '';
            const elements = layoutToElements(r.elements, chars);
            setModel(m => ({ ...m, elements }));
            setSelectedId(elements[0]?.id ?? null);
        } else {
            const r = readPrompt(text);
            if (r.kind !== 'object' || !looksLikeCaption(r.value)) { setNotice(`${file.name} doesn’t hold an Ideogram caption, so nothing was loaded.`); return; }
            const next = captionToModel(r.value);
            setModel(next);
            setSelectedId(next.elements[0]?.id ?? null);
        }
        setNotice(`Loaded ${file.name}. Apply writes it into the ${moss ? 'layout field' : 'prompt box'}.`);
    };

    const boxStyle = ([y1, x1, y2, x2]) => ({
        top: `${y1 / 10}%`, left: `${x1 / 10}%`, height: `${(y2 - y1) / 10}%`, width: `${(x2 - x1) / 10}%`,
    });

    return createPortal(
        <div className="fixed inset-0 z-[100] flex flex-col bg-background/95 backdrop-blur-sm text-foreground">
            {/* Header */}
            <div className="flex items-center gap-3 flex-wrap px-3 sm:px-4 py-2.5 border-b border-border bg-surface/80 shrink-0">
                <div className="flex items-center gap-2 text-sm font-medium min-w-0">
                    <LayoutTemplate size={15} className="text-primary shrink-0" />
                    <span className="truncate">Compose — {label}</span>
                </div>
                <span className="text-[11px] text-muted hidden md:inline">
                    Canvas {backgroundUrl ? 'shaped like your picture' : (aspectOption || '1:1')} · drag on the canvas to add an element · Delete removes the selected one
                </span>
                <div className="ml-auto flex items-center gap-2">
                    <div className="flex items-center gap-1 mr-1">
                        <button type="button" onClick={copyOut} title="Copy this layout as JSON, to paste into a prompt box later"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-muted hover:text-foreground hover:bg-surface">
                            <Copy size={13} /> Copy
                        </button>
                        <button type="button" onClick={saveOut} title={`Download this layout as ${exportName}`}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-muted hover:text-foreground hover:bg-surface">
                            <Download size={13} /> Save
                        </button>
                        <button type="button" onClick={() => fileRef.current?.click()} title="Load a layout saved earlier (a .json file); replaces what is on the canvas"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-muted hover:text-foreground hover:bg-surface">
                            <FolderOpen size={13} /> Open
                        </button>
                        <input ref={fileRef} type="file" accept=".json,.txt,application/json,text/plain" className="hidden"
                            onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ''; }} />
                    </div>
                    <button
                        type="button"
                        onClick={requestClose}
                        className="px-3 py-1.5 rounded-lg border border-border text-sm text-muted hover:text-foreground hover:bg-surface"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={apply}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary text-sm font-semibold hover:opacity-90"
                        title="Write this caption into the prompt box"
                    >
                        <Check size={15} /> Apply
                    </button>
                </div>
            </div>

            {notice && (
                <div className="shrink-0 px-3 sm:px-4 py-2 text-xs bg-primary/10 border-b border-primary/20 flex items-start gap-2">
                    <AlertTriangle size={13} className="text-primary shrink-0 mt-0.5" />
                    <span className="flex-1">{notice}</span>
                    <button type="button" onClick={() => setNotice('')} className="text-muted hover:text-foreground"><X size={13} /></button>
                </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
                {/* Canvas */}
                <div className={`${wideCanvas ? 'lg:flex-[3]' : 'lg:flex-[2]'} min-h-[45vh] lg:min-h-0 flex flex-col p-3 sm:p-4 gap-2`}>
                    <div className="flex items-center gap-2 shrink-0">
                        <button type="button" onClick={() => addElement('obj')} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border bg-surface text-xs hover:bg-surface/70">
                            <Box size={13} /> Add object
                        </button>
                        <button type="button" onClick={() => addElement('text')} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border bg-surface text-xs hover:bg-surface/70">
                            <Type size={13} /> Add text
                        </button>
                        <button
                            type="button"
                            onClick={() => setWideCanvas(v => !v)}
                            className="ml-auto hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border bg-surface text-xs hover:bg-surface/70"
                            title={wideCanvas ? 'Give the side panel more room' : 'Give the canvas more room'}
                        >
                            {wideCanvas ? <Minimize size={13} /> : <Maximize size={13} />} {wideCanvas ? 'Smaller canvas' : 'Bigger canvas'}
                        </button>
                    </div>
                    <div ref={areaRef} className="flex-1 min-h-0 flex items-center justify-center">
                        <div
                            ref={stageRef}
                            onPointerDown={onPointerDown}
                            onPointerMove={onPointerMove}
                            onPointerUp={onPointerUp}
                            onPointerCancel={onPointerUp}
                            className="relative rounded-md border border-border shadow-2xl select-none cursor-crosshair overflow-hidden bg-surface"
                            style={{
                                width: stageSize.w, height: stageSize.h, touchAction: 'none',
                                backgroundImage: 'linear-gradient(rgba(127,127,127,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(127,127,127,0.12) 1px, transparent 1px)',
                                backgroundSize: '10% 10%',
                            }}
                        >
                            {backgroundUrl && (
                                <img src={backgroundUrl} alt="" draggable={false} className="absolute inset-0 w-full h-full object-fill pointer-events-none opacity-80" />
                            )}
                            {model.palette.length > 0 && (
                                <div className="absolute bottom-0 left-0 right-0 h-1.5 flex pointer-events-none opacity-80">
                                    {model.palette.map(c => <div key={c} className="flex-1" style={{ backgroundColor: c }} />)}
                                </div>
                            )}
                            {model.elements.map((el, i) => el.bbox && (
                                <div
                                    key={el.id}
                                    data-box={el.id}
                                    className={`absolute rounded-sm cursor-move ${el.type === 'text' ? 'border-2 border-dashed' : 'border-2'} ${el.id === selectedId ? 'z-10' : ''}`}
                                    style={{
                                        ...boxStyle(el.bbox),
                                        borderColor: colorAt(i),
                                        backgroundColor: `${colorAt(i)}${el.id === selectedId ? '33' : '14'}`,
                                        boxShadow: el.id === selectedId ? `0 0 0 2px ${colorAt(i)}` : undefined,
                                    }}
                                >
                                    <span className="absolute top-0 left-0 max-w-full truncate px-1 py-0.5 text-[10px] font-semibold leading-none rounded-br text-black" style={{ backgroundColor: colorAt(i) }}>
                                        {flux3 ? `<obj_${i + 1}>` : i + 1} · {el.type === 'text' ? (el.text ? `T “${el.text}”` : 'T text') : (el.desc ? el.desc.slice(0, 40) : 'object')}
                                    </span>
                                    <span
                                        data-handle={el.id}
                                        className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-sm border-2 border-background cursor-nwse-resize"
                                        style={{ backgroundColor: colorAt(i) }}
                                    />
                                </div>
                            ))}
                            {draft && <div className="absolute border-2 border-dashed border-foreground/70 bg-foreground/5 pointer-events-none" style={boxStyle(draft)} />}
                            {model.elements.length === 0 && !draft && (
                                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                    <p className="text-xs text-muted text-center px-6">Drag here to place the first element — a subject, an object, or a piece of text.</p>
                                </div>
                            )}
                        </div>
                    </div>
                    {/* Both learned by rendering test layouts on the rig. */}
                    {flux3 ? (
                        <p className="shrink-0 text-[11px] text-muted leading-relaxed">
                            Box N is <span className="font-mono">&lt;obj_N&gt;</span>: name it in the prompt to tie words to the box
                            (“change the coat <span className="font-mono">&lt;obj_1&gt;</span> to red”). Colours are not read from the
                            boxes — say them in the description.
                        </p>
                    ) : moss ? (
                        <p className="shrink-0 text-[11px] text-muted leading-relaxed">
                            Add the background first and the foreground last — the list order is the order the model reads them.
                            Boxes may overlap. Draw text boxes the shape the words should take.
                        </p>
                    ) : (
                        <p className="shrink-0 text-[11px] text-muted leading-relaxed">
                            Draw each box the shape the thing should be — Ideogram follows box shape closely.
                            Boxes that sit apart in empty corners can make it split the frame into separate panels;
                            keeping them adjacent, or adding boxes for the floor and walls, keeps one scene.
                        </p>
                    )}
                </div>

                {/* Side panel */}
                <div className={`${wideCanvas ? 'lg:flex-[2]' : 'lg:flex-[3]'} lg:max-w-2xl min-h-0 overflow-y-auto custom-scrollbar border-t lg:border-t-0 lg:border-l border-border p-3 sm:p-4 space-y-4`}>
                    {!moss && (<>
                    <Section icon={LayoutTemplate} title="Picture">
                        <Field label="High-level description" hint="One or two sentences summing up the whole image.">
                            <TextArea value={model.highLevel} onChange={v => update({ highLevel: v })} rows={3} placeholder="A medium-shot photograph of a barista pouring latte art in a cozy café." />
                        </Field>
                        <Field label="Background" hint="Required — the setting behind the elements.">
                            <TextArea value={model.background} onChange={v => update({ background: v })} rows={2} placeholder="A warm café interior with wooden shelves, softly out of focus." />
                        </Field>
                    </Section>

                    <Section icon={Camera} title="Style">
                        <div className="grid grid-cols-3 gap-1 bg-surface border border-border rounded-lg p-1">
                            {[['photo', 'Photo'], ['art', 'Art style'], ['none', 'No style']].map(([k, l]) => (
                                <button
                                    key={k}
                                    type="button"
                                    onClick={() => update({ styleMode: k })}
                                    className={`px-2 py-1.5 rounded-md text-xs font-semibold ${model.styleMode === k ? 'bg-primary text-on-primary' : 'text-muted hover:text-foreground'}`}
                                >
                                    {l}
                                </button>
                            ))}
                        </div>
                        {model.styleMode !== 'none' && (
                            <>
                                <div className="grid sm:grid-cols-2 gap-3">
                                    <Field label="Aesthetics" hint="Mood keywords, e.g. moody, cinematic, desaturated">
                                        <input className={inputCls} value={model.aesthetics} onChange={e => update({ aesthetics: e.target.value })} />
                                    </Field>
                                    <Field label="Lighting" hint="e.g. golden hour, rim light, soft shadows">
                                        <input className={inputCls} value={model.lighting} onChange={e => update({ lighting: e.target.value })} />
                                    </Field>
                                </div>
                                {model.styleMode === 'photo' ? (
                                    <div className="grid sm:grid-cols-2 gap-3">
                                        <Field label="Photo" hint="Camera and lens, e.g. 35mm, f/1.4, shallow depth of field">
                                            <input className={inputCls} value={model.photo} onChange={e => update({ photo: e.target.value })} />
                                        </Field>
                                        <Field label="Medium" hint="Usually “photograph”">
                                            <input className={inputCls} placeholder="photograph" value={model.medium} onChange={e => update({ medium: e.target.value })} />
                                        </Field>
                                    </div>
                                ) : (
                                    <div className="grid sm:grid-cols-2 gap-3">
                                        <Field label="Medium" hint="illustration, 3d_render, painting, graphic_design…">
                                            <input className={inputCls} list="ideogram-mediums" value={model.medium} onChange={e => update({ medium: e.target.value })} />
                                            <datalist id="ideogram-mediums">
                                                {MEDIUM_SUGGESTIONS.map(m => <option key={m} value={m} />)}
                                            </datalist>
                                        </Field>
                                        <Field label="Art style" hint="e.g. flat vector illustration, bold outlines">
                                            <input className={inputCls} value={model.artStyle} onChange={e => update({ artStyle: e.target.value })} />
                                        </Field>
                                    </div>
                                )}
                                <Field group label="Color palette" hint="Dominant colors of the whole image — include the background's.">
                                    <PaletteEditor colors={model.palette} max={MAX_STYLE_COLORS} onChange={v => update({ palette: v })} />
                                </Field>
                            </>
                        )}
                    </Section>
                    </>)}

                    <Section icon={Box} title={`${moss ? 'Boxes' : 'Elements'} (${model.elements.length})`}>
                        {model.elements.length === 0 ? (
                            moss ? (
                                <p className="text-xs text-muted">
                                    Draw a box on the canvas, or use Add object / Add text. The card’s prompt still describes the whole picture;
                                    each box says what goes where. Apply with no boxes to remove the layout.
                                </p>
                            ) : (
                                <p className="text-xs text-muted">
                                    Draw a box on the canvas, or use Add object / Add text. Put every word to render in its own text element.
                                    {v46
                                        ? <span className="block mt-1">Give an element a box to decide where it goes; without one, Ideogram places it.</span>
                                        : <span className="block mt-1 text-amber-500">Give every element a box: prompts whose elements have no box are the ones Ideogram blocks with its gray “safety filter” picture.</span>}
                                </p>
                            )
                        ) : (
                            <div className="space-y-1">
                                {model.elements.map((el, i) => (
                                    <button
                                        key={el.id}
                                        type="button"
                                        onClick={() => setSelectedId(el.id)}
                                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-xs border ${el.id === selectedId ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-surface'}`}
                                    >
                                        {el.type === 'text' ? <Type size={12} className="shrink-0" style={{ color: colorAt(i) }} /> : <Box size={12} className="shrink-0" style={{ color: colorAt(i) }} />}
                                        <span className="font-mono text-muted">{i + 1}</span>
                                        <span className="truncate flex-1">{el.type === 'text' ? (el.text ? `“${el.text}”` : <em className="text-muted">no text yet</em>) : (el.desc || <em className="text-muted">no description yet</em>)}</span>
                                        {moss && el.character && <User size={11} className="shrink-0 text-primary" />}
                                        {!el.bbox && <span className="text-[9px] uppercase tracking-wider text-muted">no box</span>}
                                    </button>
                                ))}
                            </div>
                        )}

                        {selected && (
                            <div className="rounded-lg border border-border bg-surface/40 p-3 space-y-3">
                                <div className="flex items-center gap-1.5">
                                    <div className="grid grid-cols-2 gap-1 bg-background border border-border rounded-md p-0.5">
                                        {[['obj', 'Object'], ['text', 'Text']].map(([k, l]) => (
                                            <button
                                                key={k}
                                                type="button"
                                                onClick={() => updateElement(selected.id, { type: k })}
                                                className={`px-2 py-1 rounded text-[11px] font-semibold ${selected.type === k ? 'bg-primary text-on-primary' : 'text-muted hover:text-foreground'}`}
                                            >
                                                {l}
                                            </button>
                                        ))}
                                    </div>
                                    <button type="button" onClick={() => moveElement(selected.id, -1)} className="ml-auto p-1.5 rounded border border-border hover:bg-surface" title="Move up the list"><ChevronUp size={13} /></button>
                                    <button type="button" onClick={() => moveElement(selected.id, 1)} className="p-1.5 rounded border border-border hover:bg-surface" title="Move down the list"><ChevronDown size={13} /></button>
                                    <button type="button" onClick={() => removeElement(selected.id)} className="p-1.5 rounded border border-danger/30 text-danger hover:bg-danger/10" title="Delete this element"><Trash2 size={13} /></button>
                                </div>
                                {selected.type === 'text' && (
                                    <Field label="Text to render" hint="Exactly the words that should appear in the image.">
                                        <input className={inputCls} value={selected.text} onChange={e => updateElement(selected.id, { text: e.target.value })} />
                                    </Field>
                                )}
                                {moss && !flux3 && selected.type === 'obj' && (
                                    <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={!!selected.character}
                                            onChange={e => updateElement(selected.id, { character: e.target.checked })}
                                        />
                                        <User size={12} className="text-primary" /> Character — a person or creature, not a thing
                                    </label>
                                )}
                                <Field label="Description" hint={selected.type === 'text' ? 'How the text looks: font, size, color, where it sits.' : 'What it is, what it looks like, its pose or material.'}>
                                    <TextArea value={selected.desc} onChange={v => updateElement(selected.id, { desc: v })} rows={3} />
                                </Field>
                                {!flux3 && (
                                    <Field group label="Colors" hint="Optional, up to 5.">
                                        <PaletteEditor colors={selected.palette} max={MAX_ELEMENT_COLORS} onChange={v => updateElement(selected.id, { palette: v })} />
                                    </Field>
                                )}
                                {/* Measured on the rig: a text element in a tall,
                                    narrow box comes out rotated 90° (sometimes
                                    upside down), because the box shape sets the
                                    orientation of the words. */}
                                {!moss && selected.type === 'text' && selected.bbox
                                    && (selected.bbox[2] - selected.bbox[0]) > 1.6 * (selected.bbox[3] - selected.bbox[1]) && (
                                        <p className="text-[11px] text-amber-500 flex items-start gap-1.5">
                                            <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                                            This box is much taller than it is wide, so Ideogram will set the words vertically. Draw a wide box for horizontal text.
                                        </p>
                                    )}
                                {moss ? (
                                    <div className="text-[11px] text-muted font-mono">box [{selected.bbox.join(', ')}]</div>
                                ) : (
                                <div className="flex items-center gap-2 text-[11px] text-muted">
                                    {selected.bbox ? (
                                        <>
                                            <span className="font-mono">box [{selected.bbox.join(', ')}]</span>
                                            <button type="button" onClick={() => updateElement(selected.id, { bbox: null })} className="ml-auto underline hover:text-foreground" title={v46 ? 'Let the model decide where it goes' : 'Let the model decide where it goes — more likely to be blocked by the safety filter'}>No position</button>
                                        </>
                                    ) : (
                                        <>
                                            {v46 ? <span>No box: the model decides where it goes.</span> : <span className="text-amber-500">No box — likely to be blocked.</span>}
                                            <button type="button" onClick={() => updateElement(selected.id, { bbox: [300, 300, 700, 700] })} className="ml-auto underline hover:text-foreground">Place on canvas</button>
                                        </>
                                    )}
                                </div>
                                )}
                            </div>
                        )}
                    </Section>

                    <Section
                        icon={warnings.length ? AlertTriangle : CheckCircle2}
                        title="Check"
                        right={warnings.length === 0 ? <span className="text-[11px] text-success font-semibold">{flux3 ? 'Ready for FLUX.3' : moss ? 'Ready for MOSS-Image' : v46 ? 'Matches Ideogram 4.6’s format' : 'Matches Ideogram 4’s format'}</span> : null}
                    >
                        {warnings.length > 0 && (
                            <ul className="space-y-1">
                                {warnings.map((w, i) => (
                                    <li key={i} className="flex items-start gap-1.5 text-xs text-amber-500">
                                        <AlertTriangle size={12} className="shrink-0 mt-0.5" /> <span>{w}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <details className="text-xs">
                            <summary className="cursor-pointer text-muted hover:text-foreground inline-flex items-center gap-1"><Palette size={12} /> Show the JSON</summary>
                            <pre className="mt-2 max-h-72 overflow-auto custom-scrollbar rounded-md bg-background border border-border p-2 text-[11px] leading-snug whitespace-pre-wrap break-words">{outputText}</pre>
                        </details>
                    </Section>
                </div>
            </div>
            <ConfirmDialog
                isOpen={askClose}
                title="Close without applying?"
                message="What you changed on the canvas will be lost. “Apply” writes it into the form; “Save” keeps it as a file."
                confirmLabel="Close without applying"
                cancelLabel="Go back"
                onConfirm={onClose}
                onClose={() => setAskClose(false)}
            />
        </div>,
        document.body
    );
};

// The composer's entry point in the booking form: a "Compose" button and the
// prompt's format status, placed under the prompt box.
export const IdeogramPromptTools = ({ value, onChange, disabled, aspectOption, label, variant = 'ideogram' }) => {
    const [open, setOpen] = useState(false);
    const status = useMemo(() => describePrompt(value, variant), [value, variant]);
    const close = useCallback(() => setOpen(false), []);
    const tone = {
        ok: 'text-success',
        warn: 'text-amber-500',
        error: 'text-danger',
    }[status.level];
    return (
        <div className="flex items-start gap-2 flex-wrap">
            <button
                type="button"
                disabled={disabled}
                onClick={() => setOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
                <LayoutTemplate size={13} /> Compose visually
            </button>
            {status.level !== 'none' && (
                <div className={`flex-1 min-w-[12rem] text-[11px] ${tone}`}>
                    <span className="font-semibold inline-flex items-center gap-1">
                        {status.level === 'ok' ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                        {status.short}
                    </span>
                    {status.detail && <span className="block text-muted whitespace-pre-line">{status.detail}</span>}
                    {status.cleanup && (
                        <button type="button" disabled={disabled} onClick={() => onChange(status.cleanup)}
                            className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border text-[11px] text-foreground hover:bg-surface disabled:opacity-40"
                            title="Replace the prompt box's text with the JSON alone">
                            <Eraser size={11} /> Clean up
                        </button>
                    )}
                </div>
            )}
            {open && <IdeogramComposer
                variant={variant}
                value={value}
                aspectOption={aspectOption}
                label={label}
                onApply={onChange}
                onClose={close}
            />}
        </div>
    );
};

// The same entry point for a MOSS-Image layout field. Apply writes the boxes
// into the field and the character box numbers into the card's
// `character_boxes` param (`onCharacters`), the two halves the layout node reads.
export const MossLayoutTools = ({ value, onChange, characters, onCharacters, disabled, aspectOption, label, variant = 'moss', backgroundUrl = null }) => {
    const [open, setOpen] = useState(false);
    const status = useMemo(() => describeLayout(value), [value]);
    const close = useCallback(() => setOpen(false), []);
    const apply = useCallback((text, chars) => {
        onChange(text);
        if (onCharacters) onCharacters(chars);
    }, [onChange, onCharacters]);
    const tone = { ok: 'text-success', warn: 'text-amber-500', error: 'text-danger', none: 'text-muted' }[status.level];
    return (
        <div className="flex items-start gap-2 flex-wrap">
            <button
                type="button"
                disabled={disabled}
                onClick={() => setOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
                <LayoutTemplate size={13} /> Compose layout
            </button>
            <div className={`flex-1 min-w-[12rem] text-[11px] ${tone}`}>
                <span className="font-semibold inline-flex items-center gap-1">
                    {status.level === 'ok' && <CheckCircle2 size={12} />}
                    {(status.level === 'warn' || status.level === 'error') && <AlertTriangle size={12} />}
                    {status.short}
                </span>
                {status.detail && <span className="block text-muted whitespace-pre-line">{status.detail}</span>}
                {status.cleanup && (
                    <button type="button" disabled={disabled} onClick={() => onChange(status.cleanup)}
                        className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border text-[11px] text-foreground hover:bg-surface disabled:opacity-40"
                        title="Replace the field's text with the layout alone">
                        <Eraser size={11} /> Clean up
                    </button>
                )}
            </div>
            {open && <IdeogramComposer
                variant={variant}
                value={value}
                characters={characters}
                backgroundUrl={backgroundUrl}
                aspectOption={aspectOption}
                label={label}
                onApply={apply}
                onClose={close}
            />}
        </div>
    );
};

export default IdeogramComposer;
