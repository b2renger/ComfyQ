import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Eye, EyeOff, ChevronUp, ChevronDown, RotateCcw, Download, Layers } from 'lucide-react';
import { getImageUrl } from '../utils/api';
import { acquireIdleHold } from '../utils/idleHold';
import { saveAs } from '../utils/saveFile';
import ConfirmDialog from './ui/ConfirmDialog';
import Overlay from './ui/Overlay';
import NumberBox from './ui/NumberBox';
import {
    layerName,
    IDENTITY, matrix, opaqueBox, centre, corners, rotateHandle, hitTest, toLocal, scaleFromDrag, rotateFromDrag,
} from '../utils/layerCompose';

// LayerComposer — the layers a card returned (Ming-Image Design-Layer: RGBA
// pictures, the first in front, the last the background) stacked where they
// were made, each movable, scalable and rotatable, then saved as one picture at
// full resolution.
//
// ★ A layer turns and scales about the centre of what it SHOWS (its opaque box),
// not about the middle of the canvas: every layer is a full-size picture that is
// mostly transparent, and a title spun about the poster's centre flies away.
// ★ A click picks the front-most layer with a visible pixel under it, so the
// transparent part of the title layer lets a click through to the background.
// Geometry lives in utils/layerCompose.js (tested); this file draws and listens.
// ★ Sub-components are module-level: one declared in the render body would be
// rebuilt under the pointer mid-drag.

const ALPHA_EDGE = 512;          // alpha maps for picking and boxes are at most this wide
const HANDLE = 9;                // screen px around a handle that grabs it
const ROT_GAP_PX = 28;           // rotation handle distance above the box, screen px

function loadLayer(file, index) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            const w = img.naturalWidth, h = img.naturalHeight;
            const q = Math.min(1, ALPHA_EDGE / Math.max(w, h));
            const aw = Math.max(1, Math.round(w * q)), ah = Math.max(1, Math.round(h * q));
            const c = document.createElement('canvas'); c.width = aw; c.height = ah;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, aw, ah);
            const rgba = ctx.getImageData(0, 0, aw, ah).data;
            const alpha = new Uint8Array(aw * ah);
            for (let i = 0; i < aw * ah; i++) alpha[i] = rgba[i * 4 + 3];
            const small = opaqueBox(alpha, aw, ah);
            const box = small ? { x: small.x / q, y: small.y / q, w: small.w / q, h: small.h / q } : null;
            const alphaAt = (x, y) => {
                const ix = Math.floor(x * q), iy = Math.floor(y * q);
                return ix < 0 || iy < 0 || ix >= aw || iy >= ah ? 0 : alpha[iy * aw + ix];
            };
            // a thumbnail on a checkerboard for the list
            const tc = document.createElement('canvas'); const th = 44; const tw = Math.round(th * w / h);
            tc.width = tw; tc.height = th; const tctx = tc.getContext('2d');
            for (let y = 0; y < th; y += 6) for (let x = 0; x < tw; x += 6) { tctx.fillStyle = ((x + y) / 6) % 2 ? '#bbb' : '#888'; tctx.fillRect(x, y, 6, 6); }
            tctx.drawImage(img, 0, 0, tw, th);
            resolve({ index, filename: file, img, w, h, box, alphaAt, thumb: tc.toDataURL(), opaqueShare: small ? (small.w * small.h) / (aw * ah) : 0 });
        };
        img.onerror = () => reject(new Error(`could not load ${file}`));
        img.src = getImageUrl(file);
    });
}

function drawChecker(ctx, x, y, w, h, s = 12) {
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.fillStyle = '#9a9a9a'; ctx.fillRect(x, y, w, h); ctx.fillStyle = '#c4c4c4';
    for (let yy = 0; yy < h; yy += s) for (let xx = (Math.floor(yy / s) % 2) * s; xx < w; xx += 2 * s) ctx.fillRect(x + xx, y + yy, s, s);
    ctx.restore();
}

function LayerRow({ L, i, n, selected, onSelect, onToggle, onMove }) {
    const role = i === 0 ? 'front' : i === n - 1 ? 'back' : '';
    return (
        <div onClick={() => onSelect(i)}
            className={`flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer border ${selected ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-surface'}`}>
            <img src={L.thumb} alt="" className="h-9 rounded border border-border shrink-0" />
            <div className="flex-1 min-w-0">
                <div className="text-xs truncate">{L.label}</div>
                <div className="text-[10px] text-muted">{role ? `${role} · ` : ''}{L.box ? `${Math.round(L.box.w)}×${Math.round(L.box.h)} px shown` : 'empty'}</div>
            </div>
            <button type="button" title={L.visible ? 'Hide' : 'Show'} onClick={e => { e.stopPropagation(); onToggle(i); }} className="p-1 rounded hover:bg-background text-muted hover:text-foreground">
                {L.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
            <div className="flex flex-col">
                <button type="button" title="Bring forward" disabled={i === 0} onClick={e => { e.stopPropagation(); onMove(i, -1); }} className="p-0.5 rounded hover:bg-background text-muted disabled:opacity-30"><ChevronUp size={12} /></button>
                <button type="button" title="Send backward" disabled={i === n - 1} onClick={e => { e.stopPropagation(); onMove(i, 1); }} className="p-0.5 rounded hover:bg-background text-muted disabled:opacity-30"><ChevronDown size={12} /></button>
            </div>
        </div>
    );
}

function NumberField({ label, value, step, min, onChange, suffix }) {
    return (
        <label className="flex flex-col gap-0.5 text-[10px] text-muted">
            {label}
            <div className="flex items-center gap-1">
                <NumberBox step={step} min={min} value={value} onChange={onChange}
                    className="w-full bg-background border border-border rounded px-1.5 py-1 text-xs text-foreground" />
                {suffix && <span className="text-[10px]">{suffix}</span>}
            </div>
        </label>
    );
}

export default function LayerComposer({ files, jobId, onClose }) {
    const [layers, setLayers] = useState(null);      // front first: { ...loaded, label, t, visible }
    const [error, setError] = useState('');
    const [sel, setSel] = useState(-1);
    const [saving, setSaving] = useState(false);
    const stageRef = useRef(null);
    const canvasRef = useRef(null);
    const view = useRef({ k: 1, ox: 0, oy: 0, W: 1, H: 1 });
    const drag = useRef(null);

    // Keyed on the names, not the array: the lightbox builds a new array on every
    // render (socket updates), and reloading would throw away the arrangement.
    const filesKey = files.join('|');
    useEffect(() => {
        let gone = false;
        Promise.all(filesKey.split('|').map((f, i) => loadLayer(f, i)))
            .then(ls => {
                if (gone) return;
                const n = ls.length;
                setLayers(ls.map((L, i) => ({ ...L, label: layerName(i, n), t: { ...IDENTITY }, visible: true })));
            })
            .catch(e => !gone && setError(e.message));
        return () => { gone = true; };
    }, [filesKey]);

    const W = layers?.[0]?.w || 1, H = layers?.[0]?.h || 1;

    const draw = useCallback(() => {
        const c = canvasRef.current, stage = stageRef.current;
        if (!c || !stage || !layers) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cw = stage.clientWidth, ch = stage.clientHeight;
        if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); }
        const k = Math.min(cw / W, ch / H) * 0.9, ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
        view.current = { k, ox, oy, W, H };
        const ctx = c.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawChecker(ctx, ox, oy, W * k, H * k);
        ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, W * k, H * k); ctx.clip();
        for (let i = layers.length - 1; i >= 0; i--) {
            const L = layers[i];
            if (!L.visible || !L.box) continue;
            ctx.setTransform(...matrix(L.t, centre(L.box), k * dpr, ox * dpr, oy * dpr));
            ctx.drawImage(L.img, 0, 0);
        }
        ctx.restore();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1; ctx.strokeRect(ox + 0.5, oy + 0.5, W * k - 1, H * k - 1);
        const L = layers[sel];
        if (L && L.box && L.visible) {
            const scr = p => ({ x: ox + p.x * k, y: oy + p.y * k });
            const cs = corners(L.box, L.t).map(scr);
            const rh = scr(rotateHandle(L.box, L.t, ROT_GAP_PX / k));
            ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
            ctx.beginPath(); cs.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke();
            ctx.setLineDash([]);
            const topMid = { x: (cs[0].x + cs[1].x) / 2, y: (cs[0].y + cs[1].y) / 2 };
            ctx.beginPath(); ctx.moveTo(topMid.x, topMid.y); ctx.lineTo(rh.x, rh.y); ctx.stroke();
            ctx.fillStyle = '#f59e0b';
            for (const p of cs) ctx.fillRect(p.x - 5, p.y - 5, 10, 10);
            ctx.beginPath(); ctx.arc(rh.x, rh.y, 6, 0, Math.PI * 2); ctx.fill();
        }
    }, [layers, sel, W, H]);

    useEffect(() => { draw(); }, [draw]);
    useEffect(() => {
        const ro = new ResizeObserver(() => draw());
        if (stageRef.current) ro.observe(stageRef.current);
        return () => ro.disconnect();
    }, [draw]);

    const setT = (i, t) => setLayers(ls => ls.map((L, j) => (j === i ? { ...L, t } : L)));
    // Picking: a visible pixel within 12 screen px, or inside an element's box (see hitTest).
    const pickOpts = () => ({ radius: 12 / view.current.k, area: W * H, boxShare: 0.4 });
    const toPicture = (e) => {
        const r = canvasRef.current.getBoundingClientRect(), v = view.current;
        return { x: (e.clientX - r.left - v.ox) / v.k, y: (e.clientY - r.top - v.oy) / v.k, sx: e.clientX - r.left, sy: e.clientY - r.top };
    };

    const onDown = (e) => {
        if (!layers) return;
        const q = toPicture(e), v = view.current;
        const L = layers[sel];
        if (L && L.box && L.visible) {
            const scr = p => ({ x: v.ox + p.x * v.k, y: v.oy + p.y * v.k });
            const rh = scr(rotateHandle(L.box, L.t, ROT_GAP_PX / v.k));
            const pivotWorld = { x: centre(L.box).x + L.t.x, y: centre(L.box).y + L.t.y };
            if (Math.hypot(q.sx - rh.x, q.sy - rh.y) < HANDLE + 2) {
                drag.current = { mode: 'rotate', i: sel, q0: q, t0: L.t, pivotWorld };
            } else if (corners(L.box, L.t).map(scr).some(p => Math.hypot(q.sx - p.x, q.sy - p.y) < HANDLE)) {
                drag.current = { mode: 'scale', i: sel, q0: q, t0: L.t, pivotWorld };
            }
        }
        if (!drag.current) {
            const hit = hitTest(layers, q, pickOpts());
            setSel(hit);
            if (hit >= 0) drag.current = { mode: 'move', i: hit, q0: q, t0: layers[hit].t };
        }
        if (drag.current) canvasRef.current.setPointerCapture(e.pointerId);
    };
    const onMove = (e) => {
        const d = drag.current; if (!d) {
            // a cursor that says what a press would do
            if (!layers || !canvasRef.current) return;
            const q = toPicture(e), v = view.current, L = layers[sel];
            let cur = 'default';
            if (L && L.box && L.visible) {
                const scr = p => ({ x: v.ox + p.x * v.k, y: v.oy + p.y * v.k });
                const rh = scr(rotateHandle(L.box, L.t, ROT_GAP_PX / v.k));
                if (Math.hypot(q.sx - rh.x, q.sy - rh.y) < HANDLE + 2) cur = 'grab';
                else if (corners(L.box, L.t).map(scr).some(p => Math.hypot(q.sx - p.x, q.sy - p.y) < HANDLE)) cur = 'nwse-resize';
            }
            if (cur === 'default' && hitTest(layers, q, pickOpts()) >= 0) cur = 'move';
            canvasRef.current.style.cursor = cur;
            return;
        }
        const q = toPicture(e);
        if (d.mode === 'move') setT(d.i, { ...d.t0, x: Math.round((d.t0.x + q.x - d.q0.x) * 100) / 100, y: Math.round((d.t0.y + q.y - d.q0.y) * 100) / 100 });
        else if (d.mode === 'scale') { const t = scaleFromDrag(d.t0, d.pivotWorld, d.q0, q, d.t0.s); setT(d.i, { ...t, s: Math.round(t.s * 1000) / 1000 }); }
        else if (d.mode === 'rotate') setT(d.i, rotateFromDrag(d.t0, d.pivotWorld, d.q0, q, d.t0.r, e.shiftKey ? 15 : 0));
    };
    const onUp = (e) => { if (drag.current) { drag.current = null; try { canvasRef.current.releasePointerCapture(e.pointerId); } catch { /* released */ } } };

    // An arrangement nobody has saved lives only here: the tab must not park or
    // reload, and closing asks first.
    useEffect(() => acquireIdleHold(), []);
    const changed = useMemo(() => (layers || []).some((x, i) => !x.visible || x.index !== i || x.t.x || x.t.y || x.t.s !== 1 || x.t.r), [layers]);
    const savedLayers = useRef(null);
    const [askClose, setAskClose] = useState(false);
    const requestClose = useCallback(() => {
        if (changed && savedLayers.current !== layers) setAskClose(true);
        else onClose();
    }, [changed, layers, onClose]);

    // Arrow keys nudge the selected layer (Shift: 10 px); Escape closes. Escape is
    // taken in the capture phase and stopped, or the window underneath closes too.
    useEffect(() => {
        const onKey = (e) => {
            if (askClose) return;
            if (e.key === 'Escape') { e.stopPropagation(); requestClose(); return; }
            // The first of the path: in a shadow root (Discovery) `target` is its host.
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.composedPath()[0]?.tagName)) return;
            if (sel < 0 || !layers) return;
            const step = e.shiftKey ? 10 : 1;
            const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            if (!d) return;
            e.preventDefault();
            setT(sel, { ...layers[sel].t, x: layers[sel].t.x + d[0], y: layers[sel].t.y + d[1] });
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [sel, layers, requestClose, askClose]);

    // Swap with the neighbour. The selection follows outside the updater: React
    // runs updaters twice in development, and a swap inside would undo itself.
    const moveLayer = (i, dir) => {
        const j = i + dir;
        if (!layers || j < 0 || j >= layers.length) return;
        setLayers(ls => { const next = [...ls]; [next[i], next[j]] = [next[j], next[i]]; return next; });
        setSel(s => (s === i ? j : s === j ? i : s));
    };

    const save = async () => {
        if (!layers) return;
        setSaving(true);
        try {
            const c = document.createElement('canvas'); c.width = W; c.height = H;
            const ctx = c.getContext('2d');
            for (let i = layers.length - 1; i >= 0; i--) {
                const L = layers[i];
                if (!L.visible || !L.box) continue;
                ctx.setTransform(...matrix(L.t, centre(L.box), 1, 0, 0));
                ctx.drawImage(L.img, 0, 0);
            }
            const blob = await new Promise(r => c.toBlob(r, 'image/png'));
            // Saved by this page itself in Discovery too: no machine has this picture. There
            // a window asks where to save it first, so the address lives for a while.
            const href = URL.createObjectURL(blob);
            saveAs(href, `arranged_${String(jobId || 'layers').slice(0, 8)}.png`);
            savedLayers.current = layers;
            setTimeout(() => URL.revokeObjectURL(href), 600_000);
        } finally { setSaving(false); }
    };

    const L = layers?.[sel];

    return (
        <Overlay><div className="fixed inset-0 z-[200] bg-background/95 backdrop-blur-sm flex flex-col" data-layer-composer>
            <div className="flex items-center gap-3 px-4 py-2.5 border-b border-border">
                <Layers size={16} className="text-primary" />
                <span className="text-sm font-semibold">Arrange layers</span>
                <span className="text-xs text-muted hidden md:inline">Click a layer to pick it, drag to move, corners to scale, the round handle to rotate (Shift: 15° steps), arrows to nudge.</span>
                <div className="flex-1" />
                <button type="button" disabled={!changed} onClick={() => { setLayers(ls => [...ls].sort((a, b) => a.index - b.index).map(x => ({ ...x, t: { ...IDENTITY }, visible: true }))); setSel(-1); }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-border text-xs hover:bg-surface disabled:opacity-40"><RotateCcw size={13} /> Reset all</button>
                <button type="button" disabled={!layers || saving} onClick={save}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-primary text-on-primary text-xs font-semibold hover:bg-primary-hover disabled:opacity-40"><Download size={13} /> {saving ? 'Saving…' : 'Save picture'}</button>
                <button type="button" onClick={requestClose} title="Close (Esc)" className="p-1.5 rounded hover:bg-surface"><X size={16} /></button>
            </div>
            <div className="flex-1 flex min-h-0">
                <div ref={stageRef} className="flex-1 relative min-w-0">
                    <canvas ref={canvasRef} className="absolute inset-0 w-full h-full touch-none"
                        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
                    {!layers && !error && <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">Loading the layers…</div>}
                    {error && <div className="absolute inset-0 flex items-center justify-center text-sm text-danger">{error}</div>}
                </div>
                <div className="w-72 shrink-0 border-l border-border flex flex-col min-h-0">
                    <div className="p-2 space-y-1 overflow-y-auto custom-scrollbar flex-1">
                        {(layers || []).map((x, i) => (
                            <LayerRow key={x.index} L={x} i={i} n={layers.length} selected={i === sel} onSelect={setSel}
                                onToggle={j => setLayers(ls => ls.map((y, k) => (k === j ? { ...y, visible: !y.visible } : y)))}
                                onMove={moveLayer} />
                        ))}
                    </div>
                    <div className="border-t border-border p-3 space-y-2">
                        {L ? (
                            <>
                                <div className="text-xs font-semibold truncate">{L.label}</div>
                                <div key={L.index} className="grid grid-cols-2 gap-2">
                                    <NumberField label="Move right" value={L.t.x} step={1} suffix="px" onChange={v => setT(sel, { ...L.t, x: v })} />
                                    <NumberField label="Move down" value={L.t.y} step={1} suffix="px" onChange={v => setT(sel, { ...L.t, y: v })} />
                                    <NumberField label="Scale" value={L.t.s * 100} step={1} min={5} suffix="%" onChange={v => setT(sel, { ...L.t, s: v / 100 })} />
                                    <NumberField label="Rotate" value={L.t.r} step={1} suffix="°" onChange={v => setT(sel, { ...L.t, r: v })} />
                                </div>
                                <button type="button" onClick={() => setT(sel, { ...IDENTITY })}
                                    className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-border text-xs hover:bg-surface"><RotateCcw size={12} /> Put this layer back</button>
                            </>
                        ) : (
                            <p className="text-[11px] text-muted">Pick a layer on the picture or in the list. The list runs from front to back; the arrows change the order, the eye hides a layer.</p>
                        )}
                        <p className="text-[10px] text-muted">Saved at {W}×{H} px. Where a layer moves away, the picture is transparent (a layer under it shows, or nothing).</p>
                    </div>
                </div>
            </div>
            <ConfirmDialog
                isOpen={askClose}
                title="Close without saving?"
                message="The arrangement of the layers is not kept. “Save picture” downloads it."
                confirmLabel="Close without saving"
                cancelLabel="Go back"
                onConfirm={onClose}
                onClose={() => setAskClose(false)}
            />
        </div></Overlay>
    );
}
