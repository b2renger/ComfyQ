import React, { useState, useEffect } from 'react';
import { AlertTriangle, Download, User, Clock, RotateCw, Wand2, Copy, Check, Package } from 'lucide-react';
import Modal from './ui/Modal';
import Button from './ui/Button';
import Badge from './ui/Badge';
import { copyToClipboard } from '../utils/clipboard';
import ResultView from './ResultView';
import { useSocket } from '../context/SocketContext';
import { SERVER_URL, getIngredientsUrl } from '../utils/api';
import { saveFile } from '../utils/saveFile';
import { accessHeaders } from '../utils/access';
import { liveParamMap, labelMapFromExposed } from '../utils/paramLabels';
import { isSeedParam } from '../utils/seedParam';
import { cardLabel } from '../utils/cardLabel';
import { specialityLabel } from '../utils/specialities';
import { getDisplayPrompt, getPrimaryDownloadFilename, getGenerationMs, formatDuration, failureText, readResult, statusBadgeVariant } from '../utils/jobDisplay';

const ImageLightbox = ({ isOpen, onClose, job, onReuse, activeWorkflowId }) => {
    const { workflowsById, state } = useSocket();
    const [copied, setCopied] = useState(false); // transient "Copied!" feedback for text jobs
    const [promptCopied, setPromptCopied] = useState(false);
    // Field labels for the Relaunch info panel. A served workflow's come from
    // its lane's parameter_map; any other's are fetched once per workflow id
    // (the library list carries no parameters). See utils/paramLabels.js.
    const [fetchedLabels, setFetchedLabels] = useState({});
    const jobWorkflowId = job?.workflow_id || null;
    const liveMap = liveParamMap(state, jobWorkflowId);
    const needLabels = !!isOpen && !!jobWorkflowId && !liveMap && !(jobWorkflowId in fetchedLabels);
    useEffect(() => {
        if (!needLabels) return undefined;
        let cancelled = false;
        fetch(`${SERVER_URL}/workflows/${encodeURIComponent(jobWorkflowId)}/parameters`, { headers: accessHeaders() })
            // 404: the workflow is gone or broken — remember that, the keys stay as they are.
            .then(r => (r.ok ? r.json() : r.status === 404 ? { parameters: [] } : null))
            .then(data => {
                if (cancelled || !data) return;
                setFetchedLabels(prev => ({ ...prev, [jobWorkflowId]: labelMapFromExposed(data.parameters) }));
            })
            .catch(() => { /* offline — the raw keys still identify each field */ });
        return () => { cancelled = true; };
    }, [needLabels, jobWorkflowId]);
    if (!job) return null;
    const wf = workflowsById?.[job.workflow_id];
    const displayPrompt = getDisplayPrompt(job);

    // Everything needed to relaunch the job: imported media, all params, seed.
    const params = job.params || {};
    const importedMedia = job.input_files || [];
    const mediaByParam = Object.fromEntries(importedMedia.map(m => [m.param, m.name]));
    const pmap = liveMap || fetchedLabels[job.workflow_id] || {};
    // The key alone decides on every bundle (seed_7, ksampler_seed_3…); the
    // field, when the label map has it, only confirms.
    const isSeedKey = (k) => isSeedParam(k, pmap[k]);
    const seedEntries = Object.entries(params).filter(([k]) => isSeedKey(k));
    const paramEntries = Object.entries(params).filter(([k]) => !isSeedKey(k));
    const labelFor = (k) => pmap[k]?.label || k;
    const prettyVal = (k, v) => {
        if (mediaByParam[k]) return mediaByParam[k];                       // original upload name, not comfyq_*
        if (typeof v === 'string' && v.startsWith('comfyq')) { const p = v.split('__'); return p[p.length - 1]; }
        if (typeof v === 'boolean') return v ? 'on' : 'off';
        const labels = pmap[k]?.optionLabels, opts = pmap[k]?.options;
        if (labels && opts) { const i = opts.indexOf(String(v)); if (i >= 0 && labels[i]) return labels[i]; }
        return v == null ? '' : String(v);
    };
    // "Use these settings" only recalls correctly when THIS job's workflow is the
    // one this tab books (the booking form is built from that lane's
    // parameter_map, so the keys must match). `activeWorkflowId` is that lane —
    // the ?workflow= one, else the primary — not the machine's main workflow.
    // Otherwise the .zip below is the portable, cross-workflow path.
    const canReuse = !!onReuse && !!activeWorkflowId && job.workflow_id === activeWorkflowId;
    // Nothing to show or download, but everything to book it again.
    const noResult = job.status === 'failed' || job.status === 'cancelled';

    // The wire job carries every output the executor collected: what stands for the job,
    // and what is offered beside it (utils/jobDisplay.js).
    const resultViewer = wf?.resultViewer || null;
    const result = readResult(job, resultViewer);
    const is3D = result.type === 'model3d', isTextJob = result.type === 'text';
    // Several pictures or several sounds: all of them at once.
    const several = { pictures: result.pictures, layers: result.pictures, sounds: result.sounds }[result.type] || null;
    // Export targets — one button per format that the job actually produced, a kept file
    // before a temporary one.
    const outputs = job.outputs || [];
    const fileByExt = (rx) => (outputs.find(o => rx.test(o.filename || '') && o.type !== 'temp')
        || outputs.find(o => rx.test(o.filename || '')))?.filename || null;
    const spzFile = fileByExt(/\.spz$/i);
    const plyFile = fileByExt(/\.ply$/i);
    const glbFile = fileByExt(/\.(glb|gltf)$/i);

    const downloadAll = (e) => {
        e.stopPropagation();
        // Best-effort sequential downloads (browsers may throttle past the
        // first few; the gallery's per-image button is the reliable fallback).
        several.forEach((f, k) => setTimeout(() => saveFile(f.filename), k * 250));
    };

    const downloadMedia = (e) => {
        e.stopPropagation();
        saveFile(getPrimaryDownloadFilename(job));
    };

    const downloadIngredients = (e) => {
        e?.stopPropagation?.();
        const link = document.createElement('a');
        link.href = getIngredientsUrl(job.id);   // server names the file via Content-Disposition
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} title="Generation Details" maxWidth="max-w-4xl">
            <div className="flex flex-col lg:flex-row gap-6">
                <div className="flex-1 min-w-0">
                    <ResultView key={job.id} job={job} resultViewer={resultViewer} instead={noResult && (
                        <div className="flex flex-col items-center gap-3 p-6 text-center">
                            <AlertTriangle size={36} className="text-danger/70" />
                            <p className="text-sm font-semibold text-white">{job.status === 'failed' ? 'This job failed' : 'This job was cancelled'}</p>
                            {job.error_reason && failureText(job.error_reason) !== 'Cancelled.' && (
                                <p className="text-xs text-white/70 max-w-sm break-words">{failureText(job.error_reason)}</p>
                            )}
                        </div>
                    )} />
                </div>

                {/* Sidebar Info Section */}
                <div className="lg:w-80 flex flex-col space-y-6">
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-widest text-muted font-bold">Status</span>
                            <Badge variant={statusBadgeVariant(job.status)}>{job.status}</Badge>
                        </div>

                        {/* An example from the library's test suite says what it is
                            meant to show — the point of looking at it. */}
                        {job.user_id === 'examples' && job.batch_label && (
                            <div className="p-3 rounded-xl border border-primary/30 bg-primary/10 space-y-1">
                                <label className="text-[10px] text-primary uppercase font-bold tracking-wider">
                                    {job.speciality ? `An example for ${specialityLabel(job.speciality)}` : 'What this example shows'}
                                </label>
                                <p className="text-sm text-foreground leading-relaxed">{job.batch_label}</p>
                            </div>
                        )}

                        <div className="p-4 bg-white/5 rounded-xl border border-white/10 space-y-4">
                            <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Prompt</label>
                                    {/* The exact text, so a composed JSON caption pastes back
                                        into a prompt box and the composer rebuilds its layout
                                        (2026-12-10: copying the shown text took the quotes along). */}
                                    {displayPrompt && (
                                        <button
                                            onClick={async () => {
                                                const ok = await copyToClipboard(displayPrompt);
                                                if (ok) { setPromptCopied(true); setTimeout(() => setPromptCopied(false), 1500); }
                                            }}
                                            title="Copy the prompt exactly as it was booked"
                                            className="inline-flex items-center gap-1 text-[10px] text-muted hover:text-white"
                                        >
                                            {promptCopied ? <Check size={12} /> : <Copy size={12} />}{promptCopied ? 'Copied' : 'Copy'}
                                        </button>
                                    )}
                                </div>
                                {displayPrompt && /^\s*[{[]/.test(displayPrompt) ? (
                                    // JSON (a composed caption, a layout): shown as written, no quotes added.
                                    <pre className="text-xs text-slate-200 font-mono whitespace-pre-wrap break-words max-h-60 overflow-y-auto custom-scrollbar">{displayPrompt}</pre>
                                ) : (
                                    <p className="text-sm text-slate-200 leading-relaxed italic">
                                        {displayPrompt ? `"${displayPrompt}"` : <span className="text-muted not-italic">No prompt entered</span>}
                                    </p>
                                )}
                            </div>

                            <div className="grid grid-cols-2 gap-4 pt-2">
                                {job.params?.steps != null && (
                                    <div className="space-y-1">
                                        <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Steps</label>
                                        <p className="text-sm font-mono text-white">{job.params.steps}</p>
                                    </div>
                                )}
                                {(job.params?.width != null && job.params?.height != null) && (
                                    <div className="space-y-1">
                                        <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Resolution</label>
                                        <p className="text-sm font-mono text-white">{job.params.width}x{job.params.height}</p>
                                    </div>
                                )}
                                {(() => {
                                    const genMs = getGenerationMs(job);
                                    return genMs != null ? (
                                        <div className="space-y-1">
                                            <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Generation time</label>
                                            <p className="text-sm font-mono text-white">{formatDuration(genMs)}</p>
                                        </div>
                                    ) : null;
                                })()}
                            </div>

                            {job.workflow_id && (
                                <div className="space-y-1 pt-3 border-t border-white/10">
                                    <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Workflow</label>
                                    <p className="text-sm font-medium text-foreground flex items-center gap-2">
                                        <Wand2 size={14} className="text-primary shrink-0" />
                                        <span className="truncate" title={`${cardLabel(wf, job.workflow_id)} (${job.workflow_id})`}>{cardLabel(wf, job.workflow_id)}</span>
                                    </p>
                                    {wf && wf.category && wf.category !== 'other' && (
                                        <p className="text-[10px] text-muted uppercase tracking-wider">{wf.category}</p>
                                    )}
                                    {!wf && (
                                        <p className="text-[10px] text-warning">No longer in library</p>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Everything needed to relaunch this job: seed, imported media, every parameter */}
                        {(seedEntries.length > 0 || importedMedia.length > 0 || paramEntries.length > 0) && (
                            <div className="p-4 bg-white/5 rounded-xl border border-white/10 space-y-4">
                                <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Relaunch info</label>

                                {seedEntries.length > 0 && (
                                    <div className="space-y-1">
                                        <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Seed</label>
                                        {seedEntries.map(([k, v]) => (
                                            <div key={k} className="flex items-center justify-between gap-2 text-sm">
                                                <span className="font-mono text-muted truncate" title={k}>{labelFor(k)}</span>
                                                <span className="flex items-center gap-1.5 font-mono text-white min-w-0">
                                                    <span className="truncate" title={String(v)}>{String(v)}</span>
                                                    <button onClick={() => copyToClipboard(String(v))} title="Copy seed" className="text-muted hover:text-white shrink-0"><Copy size={12} /></button>
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {importedMedia.length > 0 && (
                                    <div className="space-y-1">
                                        <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Imported media</label>
                                        <ul className="text-xs space-y-1">
                                            {importedMedia.map((m, i) => (
                                                <li key={i} className="flex justify-between gap-2">
                                                    <span className="text-muted truncate" title={m.param}>{labelFor(m.param)}</span>
                                                    <span className="font-mono text-white truncate" title={m.name}>{m.name}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}

                                {paramEntries.length > 0 && (
                                    <div className="space-y-1">
                                        <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Parameters</label>
                                        <div className="text-xs space-y-1 max-h-52 overflow-y-auto custom-scrollbar pr-1">
                                            {paramEntries.map(([k, v]) => (
                                                <div key={k} className="flex justify-between gap-2">
                                                    <span className="font-mono text-muted truncate" title={k}>{labelFor(k)}</span>
                                                    <span className="font-mono text-white truncate text-right" title={String(v)}>{prettyVal(k, v)}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex flex-col space-y-3 pt-2">
                            <div className="flex items-center space-x-3 text-muted">
                                <div className="w-8 h-8 rounded-full bg-surface border border-border flex items-center justify-center">
                                    <User size={14} />
                                </div>
                                <div className="flex flex-col">
                                    <span className="text-xs font-semibold text-white">{job.user_id}</span>
                                    <span className="text-[10px]">Creator</span>
                                </div>
                            </div>
                            <div className="flex items-center space-x-3 text-muted">
                                <div className="w-8 h-8 rounded-full bg-surface border border-border flex items-center justify-center">
                                    <Clock size={14} />
                                </div>
                                <div className="flex flex-col">
                                    <span className="text-xs font-semibold text-white">
                                        {new Date(job.time_slot).toLocaleTimeString()}
                                    </span>
                                    <span className="text-[10px]">{new Date(job.time_slot).toLocaleDateString()}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="pt-4 mt-auto space-y-2">
                        {canReuse && (
                            <Button
                                variant="secondary"
                                className="w-full"
                                icon={RotateCw}
                                onClick={() => { onReuse(job); onClose(); }}
                                disabled={!!state.bookings_closed}
                                title={state.bookings_closed || "Open the booking dialog pre-filled with this job's prompt and parameters (this tab books this workflow)"}
                            >
                                Use these settings
                            </Button>
                        )}
                        <Button
                            variant="secondary"
                            className="w-full"
                            icon={Package}
                            onClick={downloadIngredients}
                            title="Download the imported media + all settings (seed, parameters, prompt) as a .zip — relaunch this job later, even on another workflow"
                        >
                            Download ingredients (.zip)
                        </Button>
                        {noResult ? null : is3D ? (
                            <div className="space-y-2">
                                <label className="text-[10px] text-muted uppercase font-bold tracking-wider">Export</label>
                                {spzFile && (
                                    <Button variant="primary" className="w-full" icon={Download}
                                        onClick={() => saveFile(spzFile)} title="Gaussian splat (Spark / .spz)">
                                        Splat (.spz)
                                    </Button>
                                )}
                                {plyFile && (
                                    <Button variant="secondary" className="w-full" icon={Download}
                                        onClick={() => saveFile(plyFile)} title="Gaussian splat point cloud (.ply)">
                                        Splat (.ply)
                                    </Button>
                                )}
                                {glbFile && (
                                    <Button variant="secondary" className="w-full" icon={Download}
                                        onClick={() => saveFile(glbFile)} title="Polygon mesh (.glb)">
                                        Mesh (.glb)
                                    </Button>
                                )}
                            </div>
                        ) : several ? (
                            <Button
                                variant="primary"
                                className="w-full"
                                icon={Download}
                                onClick={downloadAll}
                            >
                                Download all ({several.length})
                            </Button>
                        ) : isTextJob ? (
                            <Button
                                variant="primary"
                                className="w-full"
                                icon={copied ? Check : Copy}
                                onClick={async () => {
                                    const ok = await copyToClipboard(result.text);
                                    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); }
                                }}
                            >
                                {copied ? 'Copied!' : 'Copy text'}
                            </Button>
                        ) : (
                            <Button
                                variant="primary"
                                className="w-full"
                                icon={Download}
                                onClick={downloadMedia}
                            >
                                Download Creation
                            </Button>
                        )}
                        {result.others.map(o => (
                            <Button
                                key={o.filename}
                                variant="secondary"
                                className="w-full"
                                icon={Download}
                                onClick={() => saveFile(o.filename)}
                                title={o.filename}
                            >
                                Also saved: .{o.filename.split('.').pop().toLowerCase()} file
                            </Button>
                        ))}
                    </div>
                </div>
            </div>
        </Modal>
    );
};

export default ImageLightbox;
