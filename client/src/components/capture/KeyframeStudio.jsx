import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, Pause, Plus, Trash2, X, Undo2, FileText, Clapperboard } from 'lucide-react';
import {
    parse, serialize, stateAt, valueAt, rangeOf, r2, EASES, STUDIO_CONTROLS, STUDIO_LABEL,
} from '../../utils/faceKeyframes';
import { PRESETS, presetText } from '../../utils/faceKeyframes/presets';

// KeyframeStudio — a timeline editor for face and head keyframes, the widget of
// a `keyframes` parameter. Its value is the keyframe TEXT the ComfyUI-Face-
// Keyframes node reads ("smile: 0s 0, 1s 1 linear, 3s 0"), so whatever the
// studio does, the graph receives a string, and recall / batch tables / the
// plain-text view all speak the same thing.
//
// ★ The sketch is not the guide the video model sees. It is a cartoon face moved
// by the same curves the node computes (utils/faceKeyframes mirrors the node and
// is tested against curves the node produced), drawn over the portrait so the
// timing reads at a glance. The booking form's "Preview the face guide" asks the
// machine for the real guide. The two are labelled so nobody takes one for the other.
//
// ★ Every sub-component lives at module level: one declared inside a render body
// is a new component on every render, and React would rebuild the lane under a
// key being dragged.

const LANE_H = 46;
const LABEL_W = 132;
const PAD = 8;            // keys at 0 s and at the end show whole: lanes and ruler share this margin
const snap = (x, step) => Math.round(x / step) * step;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const isHead = c => ['head_turn', 'turn', 'yaw_deg', 'head_yaw', 'nod', 'head_nod', 'pitch_deg', 'head_pitch', 'head_tilt', 'tilt', 'roll_deg', 'head_roll'].includes(c);
const valueStep = c => isHead(c) ? 1 : 0.05;
const fmt = (x, d = 2) => (Math.round(x * 10 ** d) / 10 ** d).toString();

// ---------------------------------------------------------------- face sketch
function drawFace(ctx, s, w, h, img) {
    ctx.clearRect(0, 0, w, h);
    if (img) {
        const k = Math.max(w / img.width, h / img.height);
        ctx.globalAlpha = 0.35;
        ctx.drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
        ctx.globalAlpha = 1;
    }
    const yaw = s.yaw_deg * Math.PI / 180, pitch = s.pitch_deg * Math.PI / 180, roll = s.roll_deg * Math.PI / 180;
    ctx.save();
    ctx.translate(w / 2 + s.bob_x * w * 0.08 + Math.sin(yaw) * w * 0.06, h / 2 + s.bob_y * h * 0.08 + Math.sin(pitch) * h * 0.06);
    ctx.rotate(roll);
    ctx.scale(Math.max(0.45, Math.cos(yaw)), Math.max(0.55, Math.cos(pitch)));
    const R = Math.min(w, h);
    ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#5eead4'; ctx.fillStyle = 'rgba(94,234,212,0.08)';
    // head and ears
    ctx.beginPath(); ctx.ellipse(0, 0, R * 0.30, R * 0.38, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const ew = s.ear_wiggle * R * 0.02;
    for (const sx of [-1, 1]) { ctx.beginPath(); ctx.ellipse(sx * R * 0.31, -R * 0.02 - ew, R * 0.035, R * 0.07, 0, 0, Math.PI * 2); ctx.stroke(); }
    // eyes: subject's left = viewer's right
    const gx = clamp(s.gaze_x, -1.25, 1.25) * R * 0.025, gy = clamp(s.gaze_y, -1.25, 1.25) * R * 0.018;
    for (const [sx, open, lift] of [[1, s.eye_l_open, s.brow_l_lift], [-1, s.eye_r_open, s.brow_r_lift]]) {
        const cx = sx * R * 0.11, cy = -R * 0.06;
        const eh = R * 0.035 * clamp(1 + open, 0, 2.4) * (1 - clamp(s.eye_squint, 0, 1.5) * 0.4);
        ctx.beginPath(); ctx.ellipse(cx, cy, R * 0.055, Math.max(0.6, eh), 0, 0, Math.PI * 2); ctx.stroke();
        if (eh > R * 0.012) { ctx.beginPath(); ctx.arc(cx + gx, cy + gy, R * 0.016, 0, Math.PI * 2); ctx.fillStyle = '#5eead4'; ctx.fill(); ctx.fillStyle = 'rgba(94,234,212,0.08)'; }
        // brow: lift raises it, furrow pulls the inner end down, the wave ripples it
        const by = cy - R * 0.08 - lift * R * 0.035 + Math.sin(sx) * s.brow_wave * R * 0.02;
        const inner = s.brow_furrow * R * 0.025;
        ctx.beginPath(); ctx.moveTo(cx + sx * R * 0.06, by); ctx.quadraticCurveTo(cx, by - R * 0.018, cx - sx * R * 0.06, by + inner); ctx.stroke();
    }
    // nose and scrunch
    ctx.beginPath(); ctx.moveTo(0, -R * 0.02); ctx.lineTo(-R * 0.025, R * 0.07); ctx.lineTo(R * 0.01, R * 0.08); ctx.stroke();
    if (s.nose_scrunch > 0.15) for (const sx of [-1, 1]) { ctx.beginPath(); ctx.moveTo(sx * R * 0.02, R * 0.0); ctx.lineTo(sx * R * 0.045, R * 0.015); ctx.stroke(); }
    // mouth: smile curls the corners, sneer lifts one, pucker narrows, jaw opens
    const mx = s.mouth_shift_x * R * 0.04, my = R * 0.17;
    const half = R * 0.085 * (1 - clamp(s.mouth_pucker, 0, 1.5) * 0.45 + s.mouth_smile * 0.12);
    const curl = -s.mouth_smile * R * 0.035;
    const sneer = -s.lip_sneer * R * 0.02;
    const open = clamp(s.mouth_open, 0, 1.5) * R * 0.07;
    ctx.beginPath();
    ctx.moveTo(mx - half, my + curl + sneer);
    ctx.quadraticCurveTo(mx, my - R * 0.012, mx + half, my + curl);
    ctx.quadraticCurveTo(mx, my + R * 0.025 + open * 2 + Math.max(0, s.mouth_smile) * R * 0.03, mx - half, my + curl + sneer);
    ctx.stroke();
    ctx.restore();
}

function FacePreview({ state, pictureUrl, label }) {
    const ref = useRef(null);
    const [img, setImg] = useState(null);
    useEffect(() => {
        if (!pictureUrl) { setImg(null); return; }
        const im = new Image(); im.onload = () => setImg(im); im.src = pictureUrl;
    }, [pictureUrl]);
    useEffect(() => {
        const c = ref.current; if (!c) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = c.clientWidth, h = c.clientHeight;
        if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
        const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawFace(ctx, state, w, h, img);
    }, [state, img]);
    return (
        <div className="relative w-40 h-40 shrink-0 rounded-lg bg-background border border-border overflow-hidden">
            <canvas ref={ref} className="w-full h-full block" />
            <span className="absolute bottom-1 left-1.5 text-[9px] uppercase tracking-wider text-muted">{label}</span>
        </div>
    );
}

// ---------------------------------------------------------------- one lane
function Lane({ track, ti, seconds, fps, ease, t, selected, onSelect, onDragStart, onMoveKey, onAddKey, onSeek, disabled }) {
    const svgRef = useRef(null);
    const drag = useRef(null);
    const { min, max } = rangeOf(track.control);
    const toX = (time, W) => PAD + (time / seconds) * (W - 2 * PAD);
    const toY = v => LANE_H - 4 - ((v - min) / (max - min)) * (LANE_H - 8);
    const fromEvent = (e) => {
        const r = svgRef.current.getBoundingClientRect();
        const time = clamp((e.clientX - r.left - PAD) / (r.width - 2 * PAD) * seconds, 0, seconds);
        const v = clamp(min + (1 - (e.clientY - r.top - 4) / (LANE_H - 8)) * (max - min), min, max);
        return { time: r2(snap(time, 0.01)), v: r2(snap(v, valueStep(track.control))), W: r.width };
    };
    const [W, setW] = useState(400);
    useEffect(() => {
        const el = svgRef.current; if (!el) return;
        const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width || 400));
        ro.observe(el); return () => ro.disconnect();
    }, []);
    const pts = useMemo(() => {
        const n = 80, out = [];
        for (let i = 0; i <= n; i++) { const time = seconds * i / n; out.push(`${toX(time, W).toFixed(1)},${toY(valueAt(track.keys, time * fps, fps, ease)).toFixed(1)}`); }
        return out.join(' ');
    }, [track, seconds, fps, ease, W, min, max]);   // eslint-disable-line react-hooks/exhaustive-deps

    const onKeyDown = (e, ki) => {
        if (disabled) return;
        e.stopPropagation(); e.preventDefault();
        onSelect({ ti, ki });
        onDragStart();
        drag.current = { ki };
        svgRef.current.setPointerCapture(e.pointerId);
    };
    const onMove = (e) => {
        if (!drag.current) return;
        const p = fromEvent(e);
        onMoveKey(ti, drag.current.ki, p.time, p.v);
    };
    const onUp = (e) => {
        if (drag.current) { drag.current = null; try { svgRef.current.releasePointerCapture(e.pointerId); } catch { /* already released */ } return; }
    };
    const onLaneDown = (e) => { if (!disabled && e.target === svgRef.current) onSeek(fromEvent(e).time); };
    const onLaneDouble = (e) => { if (!disabled) { const p = fromEvent(e); onAddKey(ti, p.time, p.v); } };
    const zeroY = toY(clamp(0, min, max));
    return (
        <svg ref={svgRef} className="flex-1 h-[46px] block touch-none select-none cursor-crosshair"
            onPointerDown={onLaneDown} onPointerMove={onMove} onPointerUp={onUp} onDoubleClick={onLaneDouble}>
            <line x1="0" x2={W} y1={zeroY} y2={zeroY} className="text-border" stroke="currentColor" strokeDasharray="3 3" />
            <polyline points={pts} fill="none" className="text-primary pointer-events-none" stroke="currentColor" strokeWidth="1.8" />
            <line x1={toX(t, W)} x2={toX(t, W)} y1="0" y2={LANE_H} className="text-warning pointer-events-none" stroke="currentColor" strokeWidth="1" />
            {track.keys.map((k, ki) => {
                const x = toX(k.t, W), y = toY(k.v), sel = selected && selected.ti === ti && selected.ki === ki;
                return (
                    <g key={ki} onPointerDown={e => onKeyDown(e, ki)} className="cursor-grab">
                        <rect x={x - 9} y={y - 9} width="18" height="18" fill="transparent" />
                        <rect x={x - 5} y={y - 5} width="10" height="10" transform={`rotate(45 ${x} ${y})`}
                            className={sel ? 'text-warning' : 'text-primary'} fill="currentColor" stroke="var(--color-background)" strokeWidth="1.5" />
                    </g>
                );
            })}
        </svg>
    );
}

function Ruler({ seconds, t, onSeek }) {
    const ref = useRef(null);
    const seek = (e) => { const r = ref.current.getBoundingClientRect(); onSeek(clamp((e.clientX - r.left - PAD) / (r.width - 2 * PAD) * seconds, 0, seconds)); };
    const ticks = [];
    const step = seconds > 6 ? 1 : 0.5;
    for (let x = 0; x <= seconds + 1e-9; x += step) ticks.push(x);
    return (
        <div className="flex">
            <div style={{ width: LABEL_W }} className="shrink-0 text-[10px] text-muted pl-1 self-end">time</div>
            <div ref={ref} className="relative flex-1 h-5 cursor-pointer select-none touch-none border-b border-border"
                onPointerDown={e => { ref.current.setPointerCapture(e.pointerId); seek(e); }}
                onPointerMove={e => { if (e.buttons) seek(e); }}>
                {ticks.map(x => (
                    <span key={x} className="absolute top-0 text-[9px] text-muted -translate-x-1/2" style={{ left: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${x / seconds})` }}>{fmt(x, 1)}s</span>
                ))}
                <span className="absolute bottom-0 w-px h-2 bg-warning" style={{ left: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${t / seconds})` }} />
            </div>
        </div>
    );
}

function KeyInspector({ track, k, onChange, onDelete, disabled }) {
    const { min, max } = rangeOf(track.control);
    return (
        <div className="flex flex-wrap items-end gap-2 text-xs bg-background border border-border rounded-lg px-2.5 py-2">
            <span className="text-muted self-center">{STUDIO_LABEL[track.control] || track.control} key:</span>
            <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-muted">time (s)</span>
                <input type="number" step="0.01" min="0" value={fmt(k.t, 2)} disabled={disabled}
                    onChange={e => onChange({ t: r2(Math.max(0, Number(e.target.value) || 0)) })}
                    className="w-20 bg-surface border border-border rounded px-1.5 py-1" />
            </label>
            <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-muted">value ({fmt(min, 1)} to {fmt(max, 1)})</span>
                <input type="number" step="0.01" min={min} max={max} value={fmt(k.v, 2)} disabled={disabled}
                    onChange={e => onChange({ v: r2(clamp(Number(e.target.value) || 0, min, max)) })}
                    className="w-24 bg-surface border border-border rounded px-1.5 py-1" />
            </label>
            <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-muted">to the next key</span>
                <select value={k.ease || ''} disabled={disabled} onChange={e => onChange({ ease: e.target.value || null })}
                    className="bg-surface border border-border rounded px-1.5 py-1">
                    <option value="">as “Between keys”</option>
                    {EASES.map(x => <option key={x} value={x}>{EASE_LABEL[x]}</option>)}
                </select>
            </label>
            <button type="button" onClick={onDelete} disabled={disabled}
                className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-danger hover:bg-danger/10">
                <Trash2 size={12} /> Delete key
            </button>
        </div>
    );
}
const EASE_LABEL = { smooth: 'ease in and out', linear: 'straight', hold: 'jump (hold)', ease_in: 'slow start', ease_out: 'slow end' };

// ---------------------------------------------------------------- the studio
export default function KeyframeStudio({ label, value, onChange, seconds = 4, fps = 24, ease = 'smooth', pictureUrl, disabled }) {
    const len = Math.max(0.5, Number(seconds) || 4);
    const [model, setModel] = useState(() => parse(value, fps).model);
    const [error, setError] = useState(() => parse(value, fps).error);
    const [textMode, setTextMode] = useState(() => !!parse(value, fps).error);
    const [draft, setDraft] = useState(value || '');
    const [sel, setSel] = useState(null);
    const [t, setT] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [undo, setUndo] = useState(null);
    const lastEmitted = useRef(value);

    // A value set from outside (a default, "Use these settings") replaces the model.
    useEffect(() => {
        if (value === lastEmitted.current) return;
        lastEmitted.current = value;
        const p = parse(value, fps);
        setDraft(value || ''); setError(p.error);
        if (!p.error) { setModel(p.model); setSel(null); }
    }, [value, fps]);

    const emitModel = useCallback((m, keepUndo = false) => {
        if (!keepUndo) setUndo(lastEmitted.current);
        setModel(m);
        const text = serialize(m);
        lastEmitted.current = text; setDraft(text); setError(null);
        onChange(text);
    }, [onChange]);

    // playback
    useEffect(() => {
        if (!playing) return;
        let raf, last = performance.now();
        const tick = (now) => { setT(prev => { const n = prev + (now - last) / 1000; return n > len ? 0 : n; }); last = now; raf = requestAnimationFrame(tick); };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [playing, len]);

    const face = useMemo(() => stateAt(model, t, fps, ease), [model, t, fps, ease]);

    const tracks = model.tracks;
    const setTracks = (fn) => emitModel({ tracks: fn(tracks.map(tr => ({ ...tr, keys: tr.keys.map(k => ({ ...k })) }))) });
    const moveKey = (ti, ki, time, v) => {
        // A drag is one undo step: keep the undo point taken when it started.
        const next = tracks.map(tr => ({ ...tr, keys: tr.keys.map(k => ({ ...k })) }));
        next[ti].keys[ki] = { ...next[ti].keys[ki], t: time, v };
        emitModel({ tracks: next }, true);
    };
    const addKey = (ti, time, v) => setTracks(ts => {
        ts[ti].keys.push({ t: time, v: r2(v ?? valueAt(ts[ti].keys, time * fps, fps, ease)), ease: null });
        ts[ti].keys.sort((a, b) => a.t - b.t);
        setSel({ ti, ki: ts[ti].keys.findIndex(k => k.t === time) });
        return ts;
    });
    const addTrack = (control) => {
        if (!control) return;
        setTracks(ts => [...ts, { control, keys: [{ t: 0, v: 0, ease: null }, { t: Math.min(len, Math.max(0.5, Math.round(t * 10) / 10 || len / 2)), v: rangeOf(control).max > 2 ? 10 : 0.8, ease: null }] }]);
        setSel({ ti: tracks.length, ki: 1 });
    };
    const applyPreset = (id) => {
        const p = PRESETS.find(x => x.id === id); if (!p) return;
        emitModel(parse(presetText(p, len), fps).model);
        setSel(null); setT(0);
    };
    const selTrack = sel && tracks[sel.ti];
    const selKey = selTrack && selTrack.keys[sel.ki];

    const stepBtn = 'inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-xs hover:bg-surface disabled:opacity-40';
    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-muted uppercase tracking-wider">{label}</label>
                <div className="flex items-center gap-1.5">
                    <button type="button" className={stepBtn} disabled={disabled || undo == null}
                        onClick={() => { const u = undo; setUndo(null); lastEmitted.current = null; onChange(u); }}>
                        <Undo2 size={12} /> Undo
                    </button>
                    <button type="button" className={stepBtn} onClick={() => setTextMode(m => !m)}>
                        {textMode ? <><Clapperboard size={12} /> Timeline</> : <><FileText size={12} /> Text</>}
                    </button>
                </div>
            </div>

            <div className="flex gap-3">
                <FacePreview state={face} pictureUrl={pictureUrl} label="sketch, not the guide" />
                <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button type="button" className={stepBtn} onClick={() => setPlaying(p => !p)}>
                            {playing ? <Pause size={12} /> : <Play size={12} />} {playing ? 'Pause' : 'Play'}
                        </button>
                        <span className="text-xs tabular-nums text-muted">{fmt(t, 2)} s / {fmt(len, 1)} s</span>
                    </div>
                    <select value="" disabled={disabled} onChange={e => applyPreset(e.target.value)}
                        className="w-full bg-background border border-border rounded px-2 py-1.5 text-xs">
                        <option value="">Start from a preset (replaces the keys)…</option>
                        {PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                    <select value="" disabled={disabled} onChange={e => addTrack(e.target.value)}
                        className="w-full bg-background border border-border rounded px-2 py-1.5 text-xs">
                        <option value="">Add a control…</option>
                        {STUDIO_CONTROLS.map(g => (
                            <optgroup key={g.group} label={g.group}>
                                {g.items.map(([name, what]) => <option key={name} value={name}>{what}</option>)}
                            </optgroup>
                        ))}
                    </select>
                </div>
            </div>

            {textMode ? (
                <div className="space-y-1">
                    <textarea value={draft} disabled={disabled} spellCheck={false}
                        onChange={e => {
                            const text = e.target.value; setDraft(text);
                            const p = parse(text, fps); setError(p.error);
                            lastEmitted.current = text; onChange(text);
                            if (!p.error) setModel(p.model);
                        }}
                        className="w-full min-h-[140px] font-mono text-xs bg-background border border-border rounded px-2 py-1.5 resize-y" />
                    <p className="text-[11px] text-muted">One control per line: <code>smile: 0s 0, 1s 1 linear, 3s 0</code>. Seconds, or frames with <code>f</code>; a key can end with an ease (smooth, linear, hold, ease_in, ease_out).</p>
                </div>
            ) : (
                <div className="border border-border rounded-lg bg-background/50 py-1">
                    <Ruler seconds={len} t={t} onSeek={x => { setPlaying(false); setT(x); }} />
                    {tracks.length === 0 && (
                        <p className="text-xs text-muted px-2 py-3">No keys yet: start from a preset or add a control.</p>
                    )}
                    {tracks.map((tr, ti) => (
                        <div key={ti} className={`flex items-center border-b border-border/50 last:border-b-0 ${sel?.ti === ti ? 'bg-primary/5' : ''}`}>
                            <div style={{ width: LABEL_W }} className="shrink-0 flex items-center gap-1 pl-1.5 pr-1">
                                <button type="button" title="Add a key at the playhead" disabled={disabled}
                                    onClick={() => addKey(ti, r2(t))} className="p-0.5 rounded hover:bg-surface text-muted hover:text-foreground"><Plus size={12} /></button>
                                <span className="text-[11px] leading-tight truncate flex-1" title={STUDIO_LABEL[tr.control] || tr.control}>{tr.control}</span>
                                <button type="button" title="Remove this control" disabled={disabled}
                                    onClick={() => { setSel(null); setTracks(ts => ts.filter((_, i) => i !== ti)); }}
                                    className="p-0.5 rounded hover:bg-surface text-muted hover:text-danger"><X size={12} /></button>
                            </div>
                            <Lane track={tr} ti={ti} seconds={len} fps={fps} ease={ease} t={t} selected={sel} disabled={disabled}
                                onSelect={setSel} onDragStart={() => setUndo(lastEmitted.current)} onMoveKey={moveKey} onAddKey={addKey} onSeek={x => { setPlaying(false); setT(x); }} />
                        </div>
                    ))}
                </div>
            )}

            {error && (
                <p className="text-xs text-danger">Line {error.line}: {error.message}. The timeline shows the last version that read correctly; the job would stop on this line.</p>
            )}
            {!textMode && selKey && (
                <KeyInspector track={selTrack} k={selKey} disabled={disabled}
                    onChange={patch => setTracks(ts => { Object.assign(ts[sel.ti].keys[sel.ki], patch); return ts; })}
                    onDelete={() => { const s = sel; setSel(null); setTracks(ts => { ts[s.ti].keys.splice(s.ki, 1); return ts.filter(x => x.keys.length); }); }} />
            )}
            {!textMode && (
                <p className="text-[11px] text-muted">Drag a key (◆) in time and value; double-click a lane to add one; click a lane or the ruler to move the playhead. The mouth, smile, brows and head follow keys well; the eyelids do not.</p>
            )}
        </div>
    );
}
