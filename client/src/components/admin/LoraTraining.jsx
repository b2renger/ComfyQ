import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { GraduationCap, Play, Square, AlertTriangle, CheckCircle2, FolderOpen, Upload, Trash2, Wand2, Send, RefreshCw, ImagePlus } from 'lucide-react';
import Card from '../ui/Card';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import { SERVER_URL, getImageUrl } from '../../utils/api';

/**
 * LoRA training, on a SEPARATE ComfyUI install (server/training).
 *
 * ★★ OmniLoRA patches torch and ComfyUI's LoRA loading when it is imported, so it lives in
 * `ComfyUI_windows_training\` and never in the serving install; this tab starts that ComfyUI on
 * 127.0.0.1:8190, only in admin mode, and serving is refused while it runs (a run holds up to
 * 21 GB of the card). The steps follow the pilots of 2026-11-18/19: a dataset with the trigger
 * word in the subject captions only, as many regularisation pictures made by the base model,
 * a copy every 250 steps (the loss can go out of range mid-run and stop it), an evaluation
 * sheet through the card's own graph, then one copy published under the card's LoRA prefix.
 */

const api = (p) => `${SERVER_URL}/admin/training${p}`;
const fmtMin = (sec) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : `${Math.max(1, Math.round(sec / 60))} min`);
const STATUS_TEXT = {
    queued: 'queued', running: 'training', done: 'finished', 'stopped-nan': 'stopped: loss out of range',
    stopped: 'stopped', failed: 'failed', lost: 'training ComfyUI stopped',
};

async function call(method, path, headers, body) {
    const res = await fetch(api(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

const LossCurve = ({ curve }) => {
    if (!curve || curve.length < 2) return null;
    const xs = curve.map(p => p[0]);
    const ys = curve.map(p => p[1]).filter(Number.isFinite);
    if (!ys.length) return null;
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    const pts = curve.filter(p => Number.isFinite(p[1])).map(([x, y]) =>
        `${((x - x0) / Math.max(1, x1 - x0)) * 200},${40 - ((y - y0) / Math.max(1e-9, y1 - y0)) * 36 - 2}`).join(' ');
    return (
        <svg viewBox="0 0 200 40" className="w-48 h-10 text-primary" aria-label="loss (smoothed)">
            <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
    );
};

// ---- the training ComfyUI -----------------------------------------------------------------

const InstallCard = ({ status, headers, onToast, reload }) => {
    const [busy, setBusy] = useState(null);
    const inst = status.install;
    const comfy = status.comfy;
    const act = async (what) => {
        setBusy(what);
        try { await call('POST', what === 'task' ? '/task/stop' : `/comfy/${what}`, headers, {}); await reload(); }
        catch (e) { onToast?.(e.message, 'err'); }
        finally { setBusy(null); }
    };
    const gpu = status.gpu;
    return (
        <Card>
            <div className="flex items-center justify-between gap-3 mb-2 flex-wrap">
                <h2 className="text-lg font-semibold flex items-center gap-2"><GraduationCap size={18} /> LoRA training <Badge variant="warning">experimental</Badge></h2>
                <div className="flex gap-2">
                    {comfy.running || comfy.starting ? (
                        <Button variant="secondary" icon={Square} isLoading={busy === 'stop'} onClick={() => act('stop')}
                            disabled={!!status.task || status.runs.some(r => r.status === 'running')}>Stop the training ComfyUI</Button>
                    ) : (
                        <Button icon={Play} isLoading={busy === 'start'} onClick={() => act('start')}
                            disabled={status.mode !== 'admin' || inst.problems.length > 0 || comfy.foreign}>Start the training ComfyUI</Button>
                    )}
                </div>
            </div>
            <p className="text-sm text-muted mb-3">
                Training runs on its own ComfyUI copy ({inst.root || 'not found'}), with OmniLoRA as its only custom pack,
                on port {comfy.port}, reachable from this computer only. It never runs while the machine serves students,
                and serving is refused while it runs: a run holds up to 21 GB of the card.
            </p>
            <div className="flex flex-wrap gap-2 text-xs mb-2">
                <Badge variant={comfy.running ? 'success' : 'default'}>{comfy.running ? 'running' : comfy.starting ? 'starting…' : 'stopped'}</Badge>
                {inst.versions?.training && <Badge variant="default">ComfyUI {inst.versions.training} (serving {inst.versions.serving || '?'})</Badge>}
                {inst.omnilora && <Badge variant="default">OmniLoRA {inst.omnilora}</Badge>}
                {gpu && <Badge variant="default">GPU {(gpu.usedMb / 1024).toFixed(1)} / {(gpu.totalMb / 1024).toFixed(0)} GB in use</Badge>}
                {status.mode !== 'admin' && <Badge variant="warning">serving students: training is off</Badge>}
            </div>
            {comfy.error && <p className="text-sm text-danger">{comfy.error}</p>}
            {comfy.foreign && <p className="text-sm text-danger">Something that is not a training ComfyUI listens on port {comfy.port}; it is left alone.</p>}
            {inst.problems.map(p => <p key={p} className="text-sm text-danger flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{p}</p>)}
            {inst.warnings.map(w => <p key={w} className="text-sm text-warning flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</p>)}
            {status.task && (
                <p className="text-sm text-primary mt-2 flex items-center gap-2">
                    {status.task.stopping ? 'Stopping' : 'Busy'}: {status.task.label}{status.task.kind !== 'start' && ` — ${status.task.done} of ${status.task.total}`}
                    {status.task.kind !== 'start' && !status.task.stopping && (
                        <Button size="sm" variant="danger" icon={Square} isLoading={busy === 'task'} onClick={() => act('task')}>Stop</Button>
                    )}
                </p>
            )}
            {status.lastTask && <p className="text-sm text-danger mt-2">Not finished: {status.lastTask.label}. {status.lastTask.error}</p>}
        </Card>
    );
};

// ---- datasets -----------------------------------------------------------------------------

const OutputPicker = ({ dataset, headers, onToast, onAdded }) => {
    const [folders, setFolders] = useState(null);
    const [folder, setFolder] = useState(null);
    const [files, setFiles] = useState([]);
    const [picked, setPicked] = useState(() => new Set());
    const [role, setRole] = useState('subject');
    const [caption, setCaption] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        call('GET', '/output-folders', headers).then(d => setFolders(d.folders)).catch(e => onToast?.(e.message, 'err'));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (folder == null) return;
        setPicked(new Set());
        call('GET', `/output-pictures?folder=${encodeURIComponent(folder)}`, headers).then(d => setFiles(d.files)).catch(e => onToast?.(e.message, 'err'));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [folder]);
    const toggle = (f) => setPicked(prev => { const n = new Set(prev); if (n.has(f)) n.delete(f); else n.add(f); return n; });
    const add = async () => {
        setBusy(true);
        try {
            const d = await call('POST', `/datasets/${dataset.name}/from-output`, headers, { files: [...picked], role, caption });
            onToast?.(`${d.added.length} picture(s) added`, 'ok');
            setPicked(new Set());
            onAdded();
        } catch (e) { onToast?.(e.message, 'err'); }
        finally { setBusy(false); }
    };
    return (
        <div className="rounded-lg border border-border p-3 space-y-2">
            <div className="text-sm font-medium flex items-center gap-2"><FolderOpen size={14} /> Pictures made with ComfyQ (the serving output folder; a batch writes into its own folder)</div>
            <select className="w-full bg-background border border-border rounded-lg p-2 text-sm" value={folder ?? ''} onChange={e => setFolder(e.target.value)}>
                <option value="" disabled>{folders ? 'Pick a folder…' : 'Loading…'}</option>
                {(folders || []).map(f => <option key={f.folder || '(top)'} value={f.folder}>{f.folder || '(top level)'} — {f.count} pictures</option>)}
            </select>
            {folder != null && (
                <>
                    <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-1 max-h-72 overflow-y-auto">
                        {files.map(f => (
                            <button type="button" key={f} onClick={() => toggle(f)} title={f}
                                className={`relative aspect-square rounded overflow-hidden border-2 ${picked.has(f) ? 'border-primary' : 'border-transparent'}`}>
                                <img src={getImageUrl(f)} alt="" loading="lazy" className="w-full h-full object-cover" />
                                {picked.has(f) && <CheckCircle2 size={16} className="absolute top-1 right-1 text-primary bg-background rounded-full" />}
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                        <select className="bg-background border border-border rounded-lg p-2 text-sm" value={role} onChange={e => setRole(e.target.value)}>
                            <option value="subject">as subject pictures</option>
                            <option value="regularisation">as regularisation pictures</option>
                        </select>
                        <input className="flex-1 min-w-[12rem] bg-background border border-border rounded-lg p-2 text-sm" placeholder={role === 'subject' ? `caption to start from, e.g. "${dataset.trigger || 'zkthing'}, ${dataset.subjectClass || 'a thing'}, …"` : 'caption (without the trigger word)'}
                            value={caption} onChange={e => setCaption(e.target.value)} />
                        <Button icon={ImagePlus} disabled={!picked.size} isLoading={busy} onClick={add}>Add {picked.size || ''}</Button>
                    </div>
                </>
            )}
        </div>
    );
};

const CaptionBox = ({ item, dataset, headers, onToast, onSaved }) => {
    const [text, setText] = useState(item.caption);
    useEffect(() => { setText(item.caption); }, [item.caption]);
    const save = async () => {
        if (text === item.caption) return;
        try { await call('PUT', `/datasets/${dataset.name}/caption`, headers, { file: item.file, caption: text }); onSaved(); }
        catch (e) { onToast?.(e.message, 'err'); }
    };
    return (
        <textarea className="w-full bg-background border border-border rounded p-1.5 text-xs h-16 resize-y transition-colors" value={text}
            onChange={e => setText(e.target.value)} onBlur={save} />
    );
};

const DatasetEditor = ({ name, presets, headers, onToast, busy, taskKind, onChanged }) => {
    const [ds, setDs] = useState(null);
    const [info, setInfo] = useState({ trigger: '', subjectClass: '' });
    const [regPreset, setRegPreset] = useState('moss');
    const [regPrompts, setRegPrompts] = useState('');
    const [adding, setAdding] = useState(false);
    // `keepInfo`: what is being typed in the two fields at the top stays.
    const load = useCallback(async (keepInfo = false) => {
        try {
            const d = await call('GET', `/datasets/${name}`, headers);
            setDs(d);
            if (!keepInfo) setInfo({ trigger: d.trigger, subjectClass: d.subjectClass });
        } catch (e) { onToast?.(e.message, 'err'); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [name]);
    useEffect(() => { load(); }, [load]);
    // A task that ends may have made this dataset's regularisation pictures.
    useEffect(() => { if (!taskKind) load(true); }, [taskKind, load]);
    const changed = () => { load(true); onChanged(); };
    if (!ds) return <p className="text-sm text-muted">Loading…</p>;
    const saveInfo = async () => {
        try { setDs(await call('PUT', `/datasets/${name}/info`, headers, info)); onChanged(); }
        catch (e) { onToast?.(e.message, 'err'); }
    };
    const remove = async (file) => {
        if (!window.confirm('Delete this picture and its caption from the dataset?')) return;
        try { await call('DELETE', `/datasets/${name}/items/${encodeURIComponent(file)}`, headers); changed(); }
        catch (e) { onToast?.(e.message, 'err'); }
    };
    const upload = async (fileList) => {
        const fd = new FormData();
        for (const f of fileList) fd.append('pictures', f);
        fd.append('role', 'subject');
        const h = { ...headers }; delete h['Content-Type'];
        try {
            const res = await fetch(api(`/datasets/${name}/upload`), { method: 'POST', headers: h, body: fd });
            const d = await res.json();
            if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
            onToast?.(`${d.added.length} picture(s) uploaded: write their captions`, 'ok');
            changed();
        } catch (e) { onToast?.(e.message, 'err'); }
    };
    const makeReg = async () => {
        try {
            await call('POST', `/datasets/${name}/regularisation`, headers, { preset: regPreset, prompts: regPrompts.split('\n') });
            onToast?.('Making the regularisation pictures: they appear here when done', 'ok');
        } catch (e) { onToast?.(e.message, 'err'); }
    };
    const subject = ds.items.filter(i => i.role === 'subject');
    const reg = ds.items.filter(i => i.role === 'regularisation');
    const section = (title, list, hint) => (
        <div>
            <div className="text-sm font-medium mt-3 mb-1">{title} ({list.length})</div>
            <p className="text-xs text-muted mb-2">{hint}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                {list.map(i => (
                    <div key={i.file} className="rounded border border-border p-1.5 space-y-1">
                        <div className="relative">
                            <img src={api(`/datasets/${name}/file/${encodeURIComponent(i.file)}`)} alt="" loading="lazy" className="w-full aspect-square object-cover rounded" />
                            <button type="button" title="Remove from the dataset" onClick={() => remove(i.file)}
                                className="absolute top-1 right-1 bg-background/80 rounded p-1 text-danger"><Trash2 size={12} /></button>
                        </div>
                        <CaptionBox item={i} dataset={ds} headers={headers} onToast={onToast} onSaved={() => load(true)} />
                    </div>
                ))}
            </div>
        </div>
    );
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap gap-2 items-end">
                <label className="text-xs text-muted">Trigger word (made up, e.g. zkwatch)
                    <input className="block bg-background border border-border rounded-lg p-2 text-sm" value={info.trigger}
                        onChange={e => setInfo({ ...info, trigger: e.target.value })} onBlur={saveInfo} />
                </label>
                <label className="text-xs text-muted flex-1 min-w-[12rem]">What it is, in plain words (e.g. a wristwatch, a woman)
                    <input className="block w-full bg-background border border-border rounded-lg p-2 text-sm" value={info.subjectClass}
                        onChange={e => setInfo({ ...info, subjectClass: e.target.value })} onBlur={saveInfo} />
                </label>
                <Button variant="ghost" icon={RefreshCw} onClick={() => load()}>Reload</Button>
            </div>
            {ds.checks.length > 0 && (
                <div className="space-y-1">
                    {ds.checks.map(c => (
                        <p key={c.text} className={`text-sm flex gap-2 ${c.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                            <AlertTriangle size={14} className="shrink-0 mt-0.5" />{c.text}
                        </p>
                    ))}
                </div>
            )}
            <div className="flex flex-wrap gap-2">
                <Button variant="secondary" icon={FolderOpen} onClick={() => setAdding(a => !a)}>{adding ? 'Close the picker' : 'Add pictures made with ComfyQ'}</Button>
                <label className="inline-flex items-center gap-2 px-4 py-2 text-sm rounded-lg border border-border bg-surface cursor-pointer hover:bg-border">
                    <Upload size={16} /> Upload pictures
                    <input type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={e => { upload(e.target.files); e.target.value = ''; }} />
                </label>
            </div>
            {adding && <OutputPicker dataset={ds} headers={headers} onToast={onToast} onAdded={changed} />}
            {section('Subject pictures', subject, `Each caption is the trigger word, then the scene only: never the features the LoRA must learn, and not "${ds.subjectClass || 'what it is'}" either ("zkwatch, on a desk by a window"). With "a wristwatch" in every caption, "a wristwatch" alone turned into the watch; without it, it stayed a different watch (2026-11-27).`)}
            <div className="rounded-lg border border-border p-3 space-y-2">
                <div className="text-sm font-medium flex items-center gap-2"><Wand2 size={14} /> Make regularisation pictures</div>
                <p className="text-xs text-muted">
                    Pictures of the same kind of thing that are NOT your subject, made by the base model itself with no LoRA,
                    captioned with their prompt and never the trigger. Without them the LoRA learns "{ds.subjectClass || 'a woman'}" as your subject.
                    As many as the subject pictures; one prompt per line.
                </p>
                <textarea className="w-full bg-background border border-border rounded-lg p-2 text-sm h-28 transition-colors" value={regPrompts}
                    placeholder={`${ds.subjectClass || 'a wristwatch'} with a black dial on a wrist, close-up\na vintage ${ds.subjectClass ? ds.subjectClass.replace(/^an? /, '') : 'wristwatch'} on a wooden table\n…`}
                    onChange={e => setRegPrompts(e.target.value)} />
                <div className="flex gap-2 items-center">
                    <select className="bg-background border border-border rounded-lg p-2 text-sm" value={regPreset} onChange={e => setRegPreset(e.target.value)}>
                        {presets.map(p => <option key={p.key} value={p.key}>with {p.label} (the base you will train)</option>)}
                    </select>
                    <Button icon={Wand2} disabled={busy || !regPrompts.trim()} onClick={makeReg}>Make {regPrompts.split('\n').filter(s => s.trim()).length || ''}</Button>
                </div>
            </div>
            {section('Regularisation pictures', reg, 'File names start with reg_. Captions describe the picture without the trigger word.')}
        </div>
    );
};

const DatasetsCard = ({ status, list, reload, headers, onToast }) => {
    const [open, setOpen] = useState(null);
    const [newName, setNewName] = useState('');
    const create = async () => {
        try { await call('POST', '/datasets', headers, { name: newName.trim() }); setOpen(newName.trim()); setNewName(''); reload(); }
        catch (e) { onToast?.(e.message, 'err'); }
    };
    return (
        <Card>
            <h3 className="font-semibold mb-2">1. Datasets</h3>
            <div className="flex flex-wrap gap-2 mb-3">
                {list.map(d => (
                    <button type="button" key={d.name} onClick={() => setOpen(open === d.name ? null : d.name)}
                        className={`text-sm rounded-lg border px-3 py-1.5 ${open === d.name ? 'border-primary bg-primary/10' : 'border-border'}`}>
                        {d.name} <span className="text-muted">· {d.subject} + {d.regularisation} reg{d.trigger ? ` · ${d.trigger}` : ''}</span>
                    </button>
                ))}
                <span className="flex gap-1">
                    <input className="bg-background border border-border rounded-lg p-1.5 text-sm w-36" placeholder="new dataset name" value={newName} onChange={e => setNewName(e.target.value.toLowerCase())} />
                    <Button size="sm" variant="secondary" disabled={!newName.trim() || status.mode !== 'admin'} onClick={create}>Create</Button>
                </span>
            </div>
            {open && <DatasetEditor key={open} name={open} presets={status.presets} headers={headers} onToast={onToast} busy={!!status.task || !status.comfy.running}
                taskKind={status.task?.kind} onChanged={reload} />}
        </Card>
    );
};

// ---- runs ---------------------------------------------------------------------------------

const NewRunCard = ({ status, datasets, headers, onToast, reload }) => {
    const [form, setForm] = useState({ name: '', dataset: '', preset: 'moss', steps: '', learningRate: '', rank: 32, every: 250, randomFlip: false });
    const preset = status.presets.find(p => p.key === form.preset) || status.presets[0];
    const steps = Number(form.steps || preset?.defaults.steps);
    const [busy, setBusy] = useState(false);
    const start = async () => {
        setBusy(true);
        try {
            await call('POST', '/runs', headers, {
                ...form, steps, learningRate: form.learningRate.trim() || undefined, rank: Number(form.rank), every: Number(form.every),
            });
            onToast?.('Training started', 'ok');
            reload();
        } catch (e) { onToast?.(e.message, 'err'); }
        finally { setBusy(false); }
    };
    const field = 'bg-background border border-border rounded-lg p-2 text-sm';
    return (
        <Card>
            <h3 className="font-semibold mb-2">2. Train</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <label className="text-xs text-muted">Dataset
                    <select className={`block w-full ${field}`} value={form.dataset} onChange={e => setForm({ ...form, dataset: e.target.value })}>
                        <option value="">pick…</option>
                        {datasets.map(d => <option key={d.name} value={d.name}>{d.name} ({d.subject} + {d.regularisation})</option>)}
                    </select>
                </label>
                <label className="text-xs text-muted">Base model
                    <select className={`block w-full ${field}`} value={form.preset} onChange={e => setForm({ ...form, preset: e.target.value, steps: '', learningRate: '' })}>
                        {status.presets.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                    </select>
                </label>
                <label className="text-xs text-muted">Name (becomes the file name)
                    <input className={`block w-full ${field}`} value={form.name} placeholder="zkwatch_moss" onChange={e => setForm({ ...form, name: e.target.value.toLowerCase() })} />
                </label>
                <label className="text-xs text-muted">Steps
                    <input className={`block w-full ${field}`} type="number" min="100" max="6000" step="50" placeholder={String(preset?.defaults.steps)} value={form.steps} onChange={e => setForm({ ...form, steps: e.target.value })} />
                </label>
                <label className="text-xs text-muted">Learning rate
                    <input className={`block w-full ${field}`} placeholder={String(preset?.defaults.learningRate)} value={form.learningRate} onChange={e => setForm({ ...form, learningRate: e.target.value })} />
                </label>
                <label className="text-xs text-muted">Rank
                    <select className={`block w-full ${field}`} value={form.rank} onChange={e => setForm({ ...form, rank: e.target.value })}>
                        {[8, 16, 32, 64].map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                </label>
                <label className="text-xs text-muted">Save a copy every
                    <input className={`block w-full ${field}`} type="number" min="50" max="1000" step="50" value={form.every} onChange={e => setForm({ ...form, every: e.target.value })} />
                </label>
                <label className="text-xs text-muted flex items-center gap-2 mt-4">
                    <input type="checkbox" checked={form.randomFlip} onChange={e => setForm({ ...form, randomFlip: e.target.checked })} /> mirror pictures (never for an asymmetric subject)
                </label>
            </div>
            {preset && (
                <p className="text-xs text-muted mt-2">
                    {preset.label}: about {fmtMin(steps * preset.secPerStep)} and {preset.vramGb} GB on this card.
                    The pilots learned the subject by step 500-750 (MOSS-Image Base: 2e-4 and 750 steps, about 23 min, kept the quality with the least spill;
                    Krea 2 Turbo: 4e-4, 1000-1250 steps). ★ The loss can go out of range mid-run; the trainer then stops instead of
                    saving a broken file, and the copies saved every {form.every} steps are what is left — keep them frequent.
                </p>
            )}
            <div className="mt-2">
                <Button icon={Play} isLoading={busy} disabled={!form.dataset || !form.name || !status.comfy.running || !!status.task || status.runs.some(r => r.status === 'running')} onClick={start}>Start training</Button>
                {!status.comfy.running && <span className="text-xs text-muted ml-2">Start the training ComfyUI first.</span>}
            </div>
        </Card>
    );
};

const EvalSheet = ({ sheet, live }) => (
    <div className="overflow-x-auto">
        <table className="text-xs border-separate border-spacing-1">
            <thead>
                <tr><th className="text-left text-muted font-normal">prompt</th>{sheet.columns.map(c => <th key={c.step} className="text-muted font-normal">{c.label}</th>)}</tr>
            </thead>
            <tbody>
                {sheet.prompts.map((p, i) => (
                    <tr key={p}>
                        <td className="max-w-[14rem] align-top text-muted">{p}</td>
                        {sheet.columns.map((c, ci) => {
                            const cell = sheet.cells[ci]?.[i];
                            return (
                                <td key={c.step} className="align-top">
                                    {typeof cell === 'string'
                                        ? <a href={api(`/eval-file?path=${encodeURIComponent(cell)}`)} target="_blank" rel="noreferrer"><img src={api(`/eval-file?path=${encodeURIComponent(cell)}`)} alt="" loading="lazy" className="w-32 h-32 object-cover rounded" /></a>
                                        : cell?.error ? <div className="w-32 text-danger">{cell.error}</div>
                                            : <div title={live ? 'being made' : 'not made'} className={`w-32 h-32 rounded bg-surface ${live ? 'animate-pulse' : ''}`} />}
                                </td>
                            );
                        })}
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const RunRow = ({ run, status, headers, onToast, reload }) => {
    const [prompts, setPrompts] = useState(null);
    const [busy, setBusy] = useState(null);
    const preset = status.presets.find(p => p.key === run.preset);
    const pr = run.progress;
    const trusted = run.checkpoints.filter(c => c.trusted);
    const act = async (what, fn) => {
        setBusy(what);
        try { await fn(); reload(); } catch (e) { onToast?.(e.message, 'err'); } finally { setBusy(null); }
    };
    const openEval = async () => {
        try { setPrompts((await call('GET', `/runs/${run.id}/default-prompts`, headers)).prompts.join('\n')); }
        catch (e) { onToast?.(e.message, 'err'); }
    };
    const evaluate = () => act('eval', () => call('POST', `/runs/${run.id}/evaluate`, headers, { prompts: prompts.split('\n') }));
    const publish = (step) => act(`pub${step}`, async () => {
        const d = await call('POST', `/runs/${run.id}/publish`, headers, { step });
        onToast?.(`${d.file} is now in the serving LoRA folder: it appears in the LoRA menu of ${d.cards.join(', ')}`, 'ok');
    });
    const variant = run.status === 'done' ? 'success' : run.status === 'running' ? 'primary' : ['failed', 'lost', 'stopped-nan'].includes(run.status) ? 'warning' : 'default';
    const published = new Set((run.published || []).map(p => p.step));
    return (
        <div className="rounded-lg border border-border p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{run.name}</span>
                    <Badge variant={variant}>{STATUS_TEXT[run.status] || run.status}</Badge>
                    <span className="text-xs text-muted">{preset?.label} · {run.dataset} ({run.subjectPictures} + {run.regularisationPictures}) · {run.steps} steps · lr {run.learningRate} · rank {run.rank}</span>
                </div>
                {run.status === 'running' && <Button size="sm" variant="danger" icon={Square} isLoading={busy === 'stop'} onClick={() => act('stop', () => call('POST', `/runs/${run.id}/stop`, headers, {}))}>Stop</Button>}
            </div>
            {pr && (
                <div className="flex items-center gap-3 flex-wrap text-xs text-muted">
                    <div className="w-48 h-2 rounded bg-surface overflow-hidden"><div className="h-full bg-primary" style={{ width: `${Math.min(100, (100 * (pr.step || 0)) / run.steps)}%` }} /></div>
                    <span>step {pr.step || 0} of {run.steps}</span>
                    {pr.emaLoss != null && <span>loss {Number(pr.emaLoss).toFixed(3)}</span>}
                    {run.status === 'running' && pr.etaSec != null && <span>about {fmtMin(pr.etaSec)} left</span>}
                    <LossCurve curve={pr.curve} />
                </div>
            )}
            {run.error && <p className={`text-sm ${run.status === 'stopped-nan' || run.status === 'stopped' ? 'text-warning' : 'text-danger'}`}>{run.error}</p>}
            {run.checkpoints.length > 0 && (
                <div className="flex flex-wrap gap-2 items-center text-xs">
                    <span className="text-muted">Copies:</span>
                    {run.checkpoints.map(c => (
                        <span key={c.file} className={`inline-flex items-center gap-1 rounded border px-2 py-1 ${c.trusted ? 'border-border' : 'border-danger/40 text-danger'}`} title={c.file}>
                            step {c.step}{!c.trusted && ' (not trusted)'}
                            {c.trusted && (published.has(c.step)
                                ? <Badge variant="success">published</Badge>
                                : <Button size="sm" variant="ghost" icon={Send} isLoading={busy === `pub${c.step}`} disabled={status.mode !== 'admin'} onClick={() => publish(c.step)}>publish</Button>)}
                        </span>
                    ))}
                </div>
            )}
            {trusted.length > 0 && run.status !== 'running' && (
                prompts == null
                    ? <Button size="sm" variant="secondary" onClick={openEval}>Evaluate the copies…</Button>
                    : (
                        <div className="space-y-2">
                            <p className="text-xs text-muted">
                                One prompt per line, all at the same seed, through {preset?.cards?.[0]}: the first ones with the trigger word, then controls
                                WITHOUT it that name the same kind of thing — those must not turn into your subject. Columns: no LoRA, then each copy
                                (about {fmtMin((trusted.length + 1) * prompts.split('\n').filter(s => s.trim()).length * (preset?.evalSecPerPicture || 10))}).
                            </p>
                            <textarea className="w-full bg-background border border-border rounded-lg p-2 text-xs h-32 transition-colors" value={prompts} onChange={e => setPrompts(e.target.value)} />
                            <Button size="sm" icon={Play} isLoading={busy === 'eval'} disabled={!status.comfy.running || !!status.task} onClick={evaluate}>Make the sheet</Button>
                        </div>
                    )
            )}
            {run.eval && <EvalSheet sheet={run.eval} live={status.task?.kind === 'evaluate' && !run.eval.endedAt} />}
            {(run.published || []).length > 0 && (
                <p className="text-xs text-muted">Published: {run.published.map(p => p.file).join(', ')} — pick it in the card's LoRA menu and write the trigger word "{run.trigger}" in the prompt.</p>
            )}
        </div>
    );
};

const LoraTraining = ({ headers, onToast }) => {
    const [status, setStatus] = useState(null);
    const [error, setError] = useState(null);
    const load = useCallback(async () => {
        try { setStatus(await call('GET', '/status', headers)); setError(null); }
        catch (e) { setError(e.message); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const active = !!status && (!!status.task || status.comfy.starting || status.runs.some(r => r.status === 'running'));
    useEffect(() => {
        load();
        const t = setInterval(load, active ? 4000 : 15000);
        return () => clearInterval(t);
    }, [load, active]);
    // One list for both cards: a dataset made in the first is there in the second.
    const [datasets, setDatasets] = useState([]);
    const loadDatasets = useCallback(async () => {
        try { setDatasets((await call('GET', '/datasets', headers)).datasets); } catch (e) { onToast?.(e.message, 'err'); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const taskKind = status?.task?.kind;
    useEffect(() => { loadDatasets(); }, [loadDatasets, taskKind]);
    const runs = useMemo(() => (status?.runs || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)), [status]);
    if (error && !status) return <Card><p className="text-sm text-danger">Training panel unavailable: {error}</p></Card>;
    if (!status) return <Card><p className="text-sm text-muted">Loading the training panel…</p></Card>;
    return (
        <>
            <InstallCard status={status} headers={headers} onToast={onToast} reload={load} />
            <DatasetsCard status={status} list={datasets} reload={loadDatasets} headers={headers} onToast={onToast} />
            <NewRunCard status={status} datasets={datasets} headers={headers} onToast={onToast} reload={load} />
            <Card>
                <h3 className="font-semibold mb-2">3. Runs, sheets and publishing</h3>
                {runs.length === 0 ? <p className="text-sm text-muted">No run yet.</p> : (
                    <div className="space-y-2">{runs.map(r => <RunRow key={r.id} run={r} status={status} headers={headers} onToast={onToast} reload={load} />)}</div>
                )}
            </Card>
        </>
    );
};

export default LoraTraining;
