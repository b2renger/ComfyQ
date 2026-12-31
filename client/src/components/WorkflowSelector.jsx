import React, { useState, useEffect, useRef } from 'react';
import {
    Image, Video, Wand2, Music, Box, LayoutGrid, List,
    RefreshCw, ChevronRight, Sparkles, Clock,
    Pencil, Trash2, Gauge, Cpu, FileText, Wrench, Search, X,
    ExternalLink, Power, Radio, Square, Brush, Film, FlaskConical, ShieldCheck, MemoryStick
, PackageX, Star, CalendarPlus, ArrowUpDown, Type } from 'lucide-react';
import { SORT_ORDERS, ADDED_WITHIN, sortCards, addedWithin, addedLabel } from '../utils/librarySort';
import Card from './ui/Card';
import Badge from './ui/Badge';
import { SERVER_URL } from '../utils/api';
import { accessHeaders } from '../utils/access';
import PromptGuideLinks from './PromptGuideLinks';
import ModelReadiness from './admin/ModelReadiness';

// "Type of workflow" buckets shown as filter chips in the admin library. Each
// fine-grained meta category maps to exactly one group; this is the user-facing
// taxonomy. Generation and editing are separate groups: creating a new image /
// video is distinct from modifying an existing one (i2v is generation — a video
// grown from an image — not an edit).
const GROUPS = [
    { key: '3d', label: '3D', icon: Box },
    { key: 'audio', label: 'Audio', icon: Music },
    { key: 'description', label: 'Description', icon: FileText },
    { key: 'image', label: 'Image generation', icon: Wand2 },
    { key: 'image-edit', label: 'Image editing', icon: Brush },
    { key: 'video', label: 'Video generation', icon: Video },
    { key: 'video-edit', label: 'Video editing', icon: Film },
    { key: 'motion', label: 'Motion graphics (Code2Video)', icon: Type },
    { key: 'utility', label: 'Utilities', icon: Wrench },
    { key: 'other', label: 'Other', icon: LayoutGrid },
];
const CATEGORY_GROUP = {
    '3d': '3d',
    'audio': 'audio',
    'description': 'description',
    // Generation vs editing kept apart. t2i/i2v make new media; image-edit /
    // video-edit modify media the user supplies.
    't2i': 'image', 'image-edit': 'image-edit',
    'i2v': 'video', 'video-edit': 'video-edit',
    // Films drawn by a program from words, tables and pictures: no model makes them.
    'motion-graphics': 'motion',
    // Image-to-image (upscalers) and preprocessors (segmentation, frame
    // interpolation, depth) are all "utilities" in the user-facing taxonomy.
    'i2i': 'utility', 'preprocessor': 'utility',
    'other': 'other',
};
const groupOf = (cat) => CATEGORY_GROUP[cat] || 'other';
// Mirrors server/workers/perfFlags.js — the global ComfyUI speed-ups a bundle can opt out of.
const PERF_FLAG_LABELS = { use_sage_attention: 'Sage attention', fp16_accumulation: 'fp16 accumulation' };

/**
 * What this workflow's models weigh, measured against this machine's card.
 *
 * The number is the sum of the model files on the graph's active path (see
 * server/workflows/vramEstimate.js) — an upper bound on resident weights, and
 * the figure to use when deciding whether a second workflow can be served
 * beside this one. A bundle whose models are resolved inside its nodes reports
 * nothing rather than pretending to be free.
 */
const VramChip = ({ vram, gpu, fit, servedHere, measured, graphChanged }) => {
    if (!vram && !measured) return null;
    // A measured peak from calibration beats the static estimate — and it is
    // the only figure for a pipeline whose models aren't named as files in the
    // graph (the 3D bundles load a HuggingFace repo and stage through it).
    if (measured) {
        const tone = servedHere ? 'text-success' : fit ? (fit.ok ? 'text-success' : 'text-danger') : '';
        return (
            <span className={`flex items-center gap-1 ${tone}`}
                title={`The most graphics memory it used when we measured it, on any graphics card: ${measured} GB.`
                    + (graphChanged ? '\nThe workflow was changed after that. Calibrate it again: it may need more now.' : '')
                    + (vram?.known && vram.weightsGb > measured ? ` The models on disk add up to ${vram.weightsGb} GB — the run never holds all of it at once.` : '')}>
                <MemoryStick size={12} />{measured} GB measured{graphChanged ? ', before a change' : ''}
            </span>
        );
    }
    if (!vram.known) {
        return (
            <span className="flex items-center gap-1" title="This workflow's nodes resolve their models internally, so the size can't be read from the graph. Calibrate it and the real figure is measured on the card.">
                <MemoryStick size={12} />VRAM unknown — calibrate to measure
            </span>
        );
    }
    const card = gpu?.vramGb || null;
    const overCard = card ? vram.weightsGb > card : false;
    const parts = vram.components.slice(0, 6).map(c => `${c.gb} GB ${c.kind}`).join(' + ');
    const missing = vram.unresolved.length ? `\n${vram.unresolved.length} model(s) not found on this machine: ${vram.unresolved.join(', ')}` : '';
    const pruned = vram.prunedGb ? `\n${vram.prunedGb} GB on unused switch branches is not counted.` : '';

    // Once the machine is serving something, this says at a glance whether this
    // workflow could run beside it: green it fits, red it does not.
    let tone = overCard ? 'text-warning' : '';
    let verdict = '';
    if (servedHere) { tone = 'text-success'; verdict = '\nBeing served right now.'; }
    else if (fit) {
        tone = fit.ok ? 'text-success' : 'text-danger';
        verdict = fit.ok
            ? `\nFits alongside what is already running — ${fit.freeGb} GB free.`
            : fit.reason === 'not-enough-vram'
                ? `\nWon't fit alongside what is running: needs ${fit.needGb} GB, ${fit.freeGb} GB free.`
                : fit.reason === 'size-unknown'
                    ? '\nIts VRAM has not been measured yet (calibrate it first), so it cannot be placed automatically.'
                    : fit.reason === 'lane-size-unknown'
                        ? '\nA lane already running has no measured size, so what is free cannot be known.'
                        : '\nCannot be added right now.';
    }
    return (
        <span
            className={`flex items-center gap-1 ${tone}`}
            title={`Models on the active path: ${parts}.${pruned}${missing}\n${overCard
                ? `More than this card holds (${card} GB) — ComfyUI streams the weights from RAM, and nothing else will fit beside it.`
                : card ? `This card has ${card} GB.` : ''}${verdict}`}
        >
            <MemoryStick size={12} />{vram.weightsGb} GB{overCard ? ' — over this card' : ''}
        </span>
    );
};

/**
 * What this card measured on each graphics card, this machine's first. The time the
 * timeline goes by is the first row's; one measured on other test files, or before the
 * card changed, is not the same job, so it says so where the numbers are compared.
 */
const MeasuredOn = ({ rows }) => (
    <ul aria-label="Measured on" className="mt-2 space-y-0.5 text-xs text-muted">
        {rows.map((r, i) => {
            const but = [r.graphChanged && 'before the card changed', r.otherInputs && 'on other test files'].filter(Boolean);
            return (
                <li key={r.gpu || i} className="flex items-baseline gap-x-2 flex-wrap"
                    title={`${r.calibratedAt ? `Measured ${new Date(r.calibratedAt).toLocaleString()}. ` : ''}${r.coldDurationSec ? `First run, with the models to load: ${r.coldDurationSec} s.` : ''}`}>
                    <span className={`inline-flex items-center gap-1 ${r.here ? 'text-success/80 font-medium' : ''}`}>
                        <Cpu size={12} className="self-center" />{r.gpu || 'Unknown graphics card'}{r.here ? ' (this machine)' : ''}
                    </span>
                    <span className="tabular-nums">{[r.durationSec && `${r.durationSec} s`, r.vramPeakGb && `${r.vramPeakGb} GB`, !r.durationSec && 'memory only'].filter(Boolean).join(' · ')}</span>
                    {but.length > 0 && <span className="text-warning">{but.join(', ')}</span>}
                </li>
            );
        })}
    </ul>
);

/**
 * WorkflowSelector
 * Lists workflows from /workflows and lets the admin pick one.
 * Calls onSelect(workflowDetails) when a workflow is chosen.
 */
// A node pack this machine does not have. Louder than a missing model on
// purpose: ComfyUI rejects the whole prompt for an unknown class_type, so the
// student gets a failure that names nothing, and no amount of retrying helps.
const MissingPackChip = ({ classes, packs, source }) => {
    if (!classes?.length) return null;
    const named = (packs || []).filter(p => p.classes.some(c => classes.includes(c)));
    const provided = new Set(named.flatMap(p => p.classes));
    const orphan = classes.filter(c => !provided.has(c));
    // ★ Say which problem this is. A node no pack provides cannot be fixed by
    // installing anything — it comes with a newer ComfyUI — so calling it a
    // "missing node pack" sent the owner looking for an Install button that
    // could not exist.
    const label = named.length ? 'node pack missing' : 'node not in this ComfyUI';
    const offline = source === 'cache'
        ? '\n\nComfyUI was not answering, so this was checked against the last node list it gave. Start ComfyUI and reload to be sure.'
        : '';
    const fix = named.length
        ? `Install ${named.map(p => p.title).join(', ')} under Manage ComfyUI → Node packs, then restart ComfyUI.`
        : 'No node pack provides it: it ships with a newer ComfyUI. Update ComfyUI under Maintenance → Updates, then restart it.';
    return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px]
            font-medium border bg-danger/10 text-danger border-danger/20"
            title={`This machine has no node for ${classes.join(', ')}.`
                + `${orphan.length && named.length ? `\n${orphan.join(', ')}: no pack provides it — needs a newer ComfyUI.` : ''}`
                + `\n\nComfyUI refuses the whole graph for an unknown node, so this bundle cannot run here.\n${fix}${offline}`}>
            <PackageX size={12} />{label}{source === 'cache' ? ' (offline check)' : ''}
        </span>
    );
};

const WorkflowSelector = ({ refreshKey = 0, headers = {}, nodePackGaps = null, selectedWorkflowId, activeWorkflowId, onSelect, onEdit, onDelete, onCalibrate, calibratingIds = new Set(), onOpenInComfy, openingComfyId = null, onActivate, activatingId = null, canActivate = true, onDeactivate, deactivating = false, serving = false, onValidate, validatingId = null,
    lanes = [], laneFit = {}, onServeAlongside = null, serveAlongsideId = null, onServeTicked = null, servingTicked = false, onCloseLane = null, closingLaneId = null, onSweepRunning = null,
    favorites = [], onToggleFavorite = null }) => {
    const [workflows, setWorkflows] = useState([]);
    // This machine's card, so "17.3 GB" can be judged against what it has —
    // the same workflow is comfortable on a 96 GB card and impossible on 24.
    const [gpu, setGpu] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [viewMode, setViewMode] = useState('grid');
    const [selectedGroup, setSelectedGroup] = useState('all');
    // Status filter, independent of the type group: narrow the library to the
    // experimental (built but not yet hand-tested) bundles.
    const [onlyExperimental, setOnlyExperimental] = useState(false);
    // Only the cards the admin starred; remembered per browser, since it is a
    // view of the list, not a setting (the stars themselves are per machine).
    const [onlyFavorites, setOnlyFavorites] = useState(() => {
        try { return localStorage.getItem('comfyq.library.onlyFavorites') === '1'; } catch { return false; }
    });
    useEffect(() => {
        try { localStorage.setItem('comfyq.library.onlyFavorites', onlyFavorites ? '1' : '0'); } catch { /* private mode */ }
    }, [onlyFavorites]);
    const favoriteSet = new Set(favorites);
    // Order and "added" filter, remembered in this browser like the favourites toggle.
    const [sortOrder, setSortOrder] = useState(() => {
        try { return localStorage.getItem('comfyq.library.sort') || 'name'; } catch { return 'name'; }
    });
    const [addedDays, setAddedDays] = useState(() => {
        try { return Number(localStorage.getItem('comfyq.library.addedDays')) || 0; } catch { return 0; }
    });
    useEffect(() => {
        try {
            localStorage.setItem('comfyq.library.sort', sortOrder);
            localStorage.setItem('comfyq.library.addedDays', String(addedDays));
        } catch { /* private mode */ }
    }, [sortOrder, addedDays]);
    // The light cards to serve together, on one ComfyUI (card.sharesComfyUI). Kept in
    // this browser: the same ones are one click away the next morning.
    const [ticked, setTicked] = useState(() => {
        try { return new Set(JSON.parse(localStorage.getItem('comfyq.library.ticked') || '[]')); } catch { return new Set(); }
    });
    const tick = (ids, on) => setTicked(prev => {
        const next = new Set(prev);
        ids.forEach(id => (on ? next.add(id) : next.delete(id)));
        try { localStorage.setItem('comfyq.library.ticked', JSON.stringify([...next])); } catch { /* private mode */ }
        return next;
    });
    const [query, setQuery] = useState('');
    const [selectedWorkflow, setSelectedWorkflow] = useState(null);

    const categoryIcons = {
        't2i': Wand2, 'image-edit': Image, 'i2v': Video, 'i2i': Image, 'motion-graphics': Type,
        'audio': Music, '3d': Box, 'preprocessor': Box,
        'description': FileText, 'other': LayoutGrid
    };

    const fetchWorkflows = async () => {
        setLoading(true); setError(null);
        try {
            const res = await fetch(`${SERVER_URL}/workflows`, { headers: accessHeaders() });
            if (!res.ok) throw new Error('Failed to fetch workflows');
            const data = await res.json();
            setWorkflows(data.workflows || []);
            setGpu(data.gpu || null);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // Again when something changed a card. In place: a remount lost the search, the filters
    // and the card picked, and the button below then served another one (review of 2026-12-30).
    useEffect(() => { fetchWorkflows(); }, [refreshKey]);

    // A library sweep runs inside this server process, and "Activate & serve"
    // from admin mode restarts it, so the server refuses (409) while a sweep is
    // running or stopping. Grey the button out rather than offer a click that
    // will be refused. Only admin mode matters: while serving, activating is a
    // live switch with no restart, and a sweep cannot run then anyway.
    const [sweepRunning, setSweepRunning] = useState(false);
    const watchSweep = !!onActivate && !serving;
    useEffect(() => {
        if (!watchSweep) { setSweepRunning(false); return undefined; }
        let cancelled = false;
        let timer = null;
        const poll = async () => {
            let running = false;
            try {
                const res = await fetch(`${SERVER_URL}/admin/library-sweep`);
                if (res.ok) {
                    const state = (await res.json())?.run?.state;
                    running = state === 'running' || state === 'stopping';
                }
            } catch { /* unknown: leave the button usable, the server still refuses */ }
            if (cancelled) return;
            setSweepRunning(running);
            timer = setTimeout(poll, running ? 10000 : 30000);
        };
        poll();
        return () => { cancelled = true; clearTimeout(timer); };
    }, [watchSweep]);
    // Tell the page too, so its own "Activate & serve" (the bottom bar) greys
    // out the same way. An effect on the state rather than a call in poll(), so
    // the reset above (no watch while serving) also reports false.
    useEffect(() => { onSweepRunning?.(sweepRunning); }, [sweepRunning, onSweepRunning]);

    useEffect(() => {
        if (selectedWorkflowId && (!selectedWorkflow || selectedWorkflow.id !== selectedWorkflowId)) {
            fetchDetails(selectedWorkflowId);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedWorkflowId]);

    const askedFor = useRef(null);   // two quick clicks: the last card wins, not the last answer
    const fetchDetails = async (id) => {
        askedFor.current = id;
        try {
            const res = await fetch(`${SERVER_URL}/workflows/${id}`, { headers: accessHeaders() });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.error || 'Failed to fetch workflow details');
            }
            const data = await res.json();
            if (askedFor.current !== id) return;
            setSelectedWorkflow(data);
            if (onSelect) onSelect(data);
        } catch (err) {
            console.error('[WorkflowSelector]', err);
        }
    };

    const handleClick = (w) => fetchDetails(w.id);

    // By default alphabetical by the model's name (case-insensitive, natural-number
    // order), the name the admin reads first, so one model's cards sit together; or
    // by the date each card was added (utils/librarySort.js). Group filter + search
    // derive from this order.
    const usableAll = sortCards(workflows.filter(w => !w.unavailable), sortOrder);
    // The "added" filter applies before everything else, so every count below
    // describes the cards of that period.
    const usable = usableAll.filter(w => addedWithin(w, addedDays));
    // Keyword search: every whitespace-separated term must appear somewhere in
    // the name / description / tags / category / id (AND match). Runs before the
    // group filter so the chip counts reflect the current search.
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matchesQuery = (w) => {
        if (terms.length === 0) return true;
        const hay = [w.title, w.name, w.summary, w.description, w.category, w.id, ...(w.tags || [])]
            .filter(Boolean).join(' ').toLowerCase();
        return terms.every(t => hay.includes(t));
    };
    const searchedAll = usable.filter(matchesQuery);
    const favoriteCount = searchedAll.filter(w => favoriteSet.has(w.id)).length;
    const experimentalCount = searchedAll.filter(w => w.experimental && (!onlyFavorites || favoriteSet.has(w.id))).length;
    // The favourite and experimental toggles apply before the group chips so
    // their counts describe what's actually listed; the two combine (AND).
    const searchedFav = onlyFavorites ? searchedAll.filter(w => favoriteSet.has(w.id)) : searchedAll;
    const searched = onlyExperimental ? searchedFav.filter(w => w.experimental) : searchedFav;
    const filtered = selectedGroup === 'all' ? searched : searched.filter(w => groupOf(w.category) === selectedGroup);
    // Only show chips for groups that have a match under the current search, with counts.
    const lightShown = onServeTicked ? filtered.filter(w => w.sharesComfyUI) : [];
    const tickedCards = onServeTicked ? usableAll.filter(w => w.sharesComfyUI && ticked.has(w.id)) : [];
    const toServe = tickedCards.filter(w => !lanes.some(l => l.workflowId === w.id));
    const availableGroups = GROUPS
        .map(g => ({ ...g, count: searched.filter(w => groupOf(w.category) === g.key).length }))
        .filter(g => g.count > 0);

    if (loading && workflows.length === 0) {
        return (
            <div className="flex items-center justify-center py-12">
                <RefreshCw className="w-6 h-6 text-primary animate-spin" />
                <span className="ml-3 text-muted">Loading workflows...</span>
            </div>
        );
    }

    if (error) {
        return (
            <div className="text-center py-8">
                <p className="text-danger mb-4">Error: {error}</p>
                <button onClick={fetchWorkflows} className="px-4 py-2 bg-primary/10 text-primary rounded-lg hover:bg-primary/20 transition-colors">
                    Retry
                </button>
            </div>
        );
    }

    if (workflows.length === 0) {
        return (
            <div className="text-center py-12 text-muted">
                <LayoutGrid className="w-12 h-12 mx-auto mb-4 opacity-50" />
                <p className="mb-2">No workflows found</p>
                <p className="text-sm">Add a folder under <code className="bg-surface px-2 py-1 rounded">workflows/</code> with <code>{'<id>.api.json'}</code> + <code>{'<id>.meta.json'}</code></p>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-primary" />
                    <h3 className="font-semibold">Select Workflow</h3>
                    <Badge variant="default" className="ml-2">{addedDays ? `${usable.length} of ${usableAll.length}` : usable.length}</Badge>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                    <label className="flex items-center gap-1 text-muted" title="Order of the cards: by model name, or by the date each card was added to the library">
                        <ArrowUpDown size={14} />
                        <select value={sortOrder} onChange={(e) => setSortOrder(e.target.value)}
                            className="bg-surface border border-border rounded-lg px-2 py-1 text-sm text-foreground focus:ring-2 focus:ring-primary/40 outline-none">
                            {SORT_ORDERS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
                        </select>
                    </label>
                    <label className="flex items-center gap-1 text-muted" title="Only the cards added to the library in this period (the date of the commit that added each card; for a card not committed yet, the date of its files)">
                        <CalendarPlus size={14} />
                        <select value={addedDays} onChange={(e) => setAddedDays(Number(e.target.value))}
                            className={`bg-surface border rounded-lg px-2 py-1 text-sm focus:ring-2 focus:ring-primary/40 outline-none ${addedDays ? 'border-primary text-primary' : 'border-border text-foreground'}`}>
                            {ADDED_WITHIN.map(o => <option key={o.days} value={o.days}>{o.label}</option>)}
                        </select>
                    </label>
                    <div className="flex bg-surface border border-border rounded-lg p-0.5">
                        <button aria-label="Show as a grid" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')} className={`p-1.5 rounded ${viewMode === 'grid' ? 'bg-primary/20 text-primary' : 'text-muted hover:text-white'}`}>
                            <LayoutGrid size={16} />
                        </button>
                        <button aria-label="Show as a list" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')} className={`p-1.5 rounded ${viewMode === 'list' ? 'bg-primary/20 text-primary' : 'text-muted hover:text-white'}`}>
                            <List size={16} />
                        </button>
                    </div>
                    <button onClick={fetchWorkflows} className="p-1.5 text-muted hover:text-white" title="Refresh">
                        <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            {/* Keyword search */}
            <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
                <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search workflows by name, tag, or description…"
                    className="w-full bg-surface border border-border rounded-lg pl-9 pr-9 py-2 text-sm text-foreground placeholder:text-muted focus:ring-2 focus:ring-primary/40 focus:border-primary outline-none transition-all"
                />
                {query && (
                    <button
                        type="button"
                        onClick={() => setQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-muted hover:text-foreground transition-colors"
                        title="Clear search"
                    >
                        <X size={14} />
                    </button>
                )}
            </div>

            {/* Filter by type of workflow */}
            <div className="flex flex-wrap items-center gap-2">
                {[{ key: 'all', label: 'All', icon: Sparkles, count: searched.length }, ...availableGroups].map(g => {
                    const Icon = g.icon;
                    const active = selectedGroup === g.key;
                    return (
                        <button
                            key={g.key}
                            type="button"
                            onClick={() => setSelectedGroup(g.key)}
                            className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors
                                ${active ? 'border-primary bg-primary/15 text-primary' : 'border-border bg-surface text-muted hover:text-white hover:border-primary/40'}`}
                            title={`Show ${g.label} workflows`}
                        >
                            <Icon size={14} />
                            <span>{g.label}</span>
                            <span className={active ? 'text-primary/70' : 'text-muted/60'}>{g.count}</span>
                        </button>
                    );
                })}
                {onToggleFavorite && (
                    <button
                        type="button"
                        onClick={() => setOnlyFavorites(v => !v)}
                        className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors sm:ml-auto
                            ${onlyFavorites ? 'border-primary bg-primary/15 text-primary' : 'border-border bg-surface text-muted hover:text-white hover:border-primary/40'}`}
                        title={onlyFavorites ? 'Show every workflow again' : (favoriteCount ? 'Show only the cards you starred' : 'Star a card (☆ on the card) to list it here')}
                    >
                        <Star size={14} className={onlyFavorites ? 'fill-current' : ''} />
                        <span>Favourites</span>
                        <span className={onlyFavorites ? 'text-primary/70' : 'text-muted/60'}>{favoriteCount}</span>
                    </button>
                )}
                {(experimentalCount > 0 || onlyExperimental) && (
                    <button
                        type="button"
                        onClick={() => setOnlyExperimental(v => !v)}
                        className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors ${onToggleFavorite ? '' : 'sm:ml-auto'}
                            ${onlyExperimental ? 'border-warning bg-warning/15 text-warning' : 'border-warning/30 bg-surface text-warning/80 hover:border-warning/60'}`}
                        title={onlyExperimental ? 'Show every workflow again' : 'Show only experimental workflows (built but not yet validated by hand)'}
                    >
                        <FlaskConical size={14} />
                        <span>Experimental</span>
                        <span className={onlyExperimental ? 'text-warning/70' : 'text-warning/50'}>{experimentalCount}</span>
                    </button>
                )}
            </div>

            {/* Cards light enough to share one ComfyUI: tick them, serve them with one button. */}
            {lightShown.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2 text-sm">
                    <span className="text-muted flex-1 min-w-[16rem]">
                        {lightShown.length === 1 ? 'One card here is' : `${lightShown.length} cards here are`} light: tick the ones you want. They run on one ComfyUI, one job at a time.
                    </span>
                    <button type="button" className="text-primary hover:underline"
                        onClick={() => tick(lightShown.map(w => w.id), !lightShown.every(w => ticked.has(w.id)))}>
                        {lightShown.every(w => ticked.has(w.id)) ? 'Untick all' : `Tick all ${lightShown.length}`}
                    </button>
                    <button type="button"
                        disabled={!toServe.length || !canActivate || servingTicked || activatingId !== null || serveAlongsideId !== null || sweepRunning}
                        onClick={() => onServeTicked(toServe.map(w => w.id))}
                        title={!canActivate ? 'Configure ComfyUI paths first (Admin → ComfyUI settings)'
                            : sweepRunning ? 'A library sweep is running: stop it, or wait for it to finish.'
                                : toServe.map(w => w.title || w.name).join('\n')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium bg-primary/15 border border-primary/40 text-primary hover:bg-primary/25 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                        {servingTicked ? <RefreshCw size={14} className="animate-spin" /> : <Power size={14} />}
                        {servingTicked ? 'Starting…'
                            : toServe.length ? `Serve the ${toServe.length === 1 ? 'ticked card' : `${toServe.length} ticked cards`}`
                                : tickedCards.length ? 'The ticked cards are served' : 'Serve the ticked cards'}
                    </button>
                </div>
            )}

            {filtered.length === 0 ? (
                <div className="text-center py-10 text-muted">
                    <Search className="w-8 h-8 mx-auto mb-3 opacity-50" />
                    <p className="text-sm">
                        No workflows match{query ? <> “<span className="text-foreground">{query.trim()}</span>”</> : ''}
                        {selectedGroup !== 'all' ? ' in this category' : ''}{onlyFavorites ? ' among your favourites' : ''}{onlyExperimental ? ' among experimental workflows' : ''}{addedDays ? ` added in the last ${addedDays} days` : ''}.
                    </p>
                    {onlyFavorites && favoriteCount === 0 && !query && (
                        <p className="text-xs mt-1">No card is starred yet: show every workflow, then click the ☆ beside a card's name.</p>
                    )}
                    {(query || selectedGroup !== 'all' || onlyExperimental || onlyFavorites || addedDays > 0) && (
                        <button
                            onClick={() => { setQuery(''); setSelectedGroup('all'); setOnlyExperimental(false); setOnlyFavorites(false); setAddedDays(0); }}
                            className="mt-3 text-primary text-sm hover:underline"
                        >
                            Clear filters
                        </button>
                    )}
                </div>
            ) : (
            <div className={viewMode === 'grid'
                ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4'
                : 'space-y-2'}>
                {filtered.map((w) => {
                    const IconComponent = categoryIcons[w.category] || LayoutGrid;
                    const isSelected = selectedWorkflow?.id === w.id;
                    const isActive = activeWorkflowId === w.id;
                    // "Serving" is only true when the server is actually in student
                    // mode serving this workflow; in admin mode nothing is served.
                    const isServing = isActive && serving;
                    // Lanes: this machine can serve several workflows at once,
                    // each with its own ComfyUI. A card is either one of them,
                    // or a candidate that fits (or doesn't) beside them.
                    const lane = lanes.find(l => l.workflowId === w.id) || null;
                    const anyLaneRunning = lanes.length > 0;
                    const fit = lane ? null : (laneFit[w.id] || null);
                    const isCalibrating = calibratingIds.has(w.id);
                    return (
                        <div
                            key={w.id}
                            onClick={() => handleClick(w)}
                            className={`group relative cursor-pointer rounded-xl border transition-all duration-200
                                ${isSelected ? 'border-primary bg-primary/10 ring-2 ring-primary/30' : 'border-border bg-surface hover:border-primary/50 hover:bg-surface/80'}
                                ${viewMode === 'grid' ? 'p-4' : 'p-3 flex items-center gap-4'}`}
                        >
                            {/* Per-card action buttons (visible on hover; always visible if selected) */}
                            {(onEdit || onDelete || onCalibrate) && (
                                <div className={`absolute top-2 right-2 flex items-center gap-1 transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}>
                                    {onCalibrate && (
                                        <button
                                            type="button"
                                            disabled={isCalibrating}
                                            onClick={(e) => { e.stopPropagation(); onCalibrate(w.id); }}
                                            className="p-1.5 rounded-md bg-background/90 border border-border hover:border-primary/50 text-muted hover:text-primary transition-colors disabled:opacity-50 disabled:cursor-wait"
                                            title={isCalibrating ? 'Calibrating…' : 'Calibrate (measure generation time)'}
                                        >
                                            {isCalibrating ? <RefreshCw size={12} className="animate-spin" /> : <Gauge size={12} />}
                                        </button>
                                    )}
                                    {onEdit && (
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); onEdit(w.id); }}
                                            className="p-1.5 rounded-md bg-background/90 border border-border hover:border-primary/50 text-muted hover:text-primary transition-colors"
                                            title="Edit metadata & parameters"
                                        >
                                            <Pencil size={12} />
                                        </button>
                                    )}
                                    {onDelete && (
                                        <button
                                            type="button"
                                            disabled={isActive}
                                            onClick={(e) => { e.stopPropagation(); onDelete(w.id); }}
                                            className="p-1.5 rounded-md bg-background/90 border border-border hover:border-danger/50 text-muted hover:text-danger transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                                            title={isActive ? 'Cannot delete the active workflow' : 'Delete workflow'}
                                        >
                                            <Trash2 size={12} />
                                        </button>
                                    )}
                                </div>
                            )}

                            <div className={`flex items-center gap-3 ${viewMode === 'grid' ? 'mb-3' : 'flex-shrink-0'}`}>
                                <div className={`rounded-lg bg-background flex items-center justify-center ${viewMode === 'grid' ? 'w-12 h-12' : 'w-10 h-10'}`}>
                                    <IconComponent size={viewMode === 'grid' ? 24 : 20}
                                        className={isSelected ? 'text-primary' : 'text-muted'} />
                                </div>
                                {onServeTicked && w.sharesComfyUI && (
                                    <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer" onClick={(e) => e.stopPropagation()}
                                        title="Serve it with the other ticked cards, on one ComfyUI">
                                        <input type="checkbox" className="w-4 h-4 accent-primary cursor-pointer"
                                            aria-label={`Tick to serve ${w.title || w.name}`}
                                            checked={ticked.has(w.id)} onChange={(e) => tick([w.id], e.target.checked)} />
                                        {lane ? 'Served' : 'Serve'}
                                    </label>
                                )}
                            </div>
                            <div className={viewMode === 'list' ? 'flex-1 min-w-0' : ''}>
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        {/* The admin reads the model's own name first; the plain
                                            title is what students see first, so it sits under it. */}
                                        <h4 className={`font-medium truncate ${isSelected ? 'text-primary' : 'text-foreground'}`} title={w.name || w.title}>
                                            {/* What the keyboard picks the card with: its click goes to the card. */}
                                            <button type="button" aria-pressed={isSelected} className="block w-full text-left truncate">{w.name || w.title}</button>
                                        </h4>
                                        {w.title && w.title !== w.name && <p className="text-[11px] text-muted truncate" title={`Students see: ${w.title}`}>{w.title}</p>}
                                    </div>
                                    <div className="flex items-center gap-1 flex-shrink-0">
                                        {onToggleFavorite && (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); onToggleFavorite(w.id); }}
                                                className={`p-0.5 rounded transition-colors ${favoriteSet.has(w.id) ? 'text-warning' : 'text-muted/50 hover:text-warning'}`}
                                                title={favoriteSet.has(w.id) ? 'Remove from favourites' : 'Add to favourites'}
                                                aria-pressed={favoriteSet.has(w.id)}
                                            >
                                                <Star size={15} className={favoriteSet.has(w.id) ? 'fill-current' : ''} />
                                            </button>
                                        )}
                                        {isSelected && <ChevronRight size={16} className="text-primary" />}
                                    </div>
                                </div>
                                {w.experimental && (
                                    <span
                                        className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-warning/10 text-warning border border-warning/30"
                                        title="Built and calibrated, but not yet tested by hand. Validate it once you've checked the results."
                                    >
                                        <FlaskConical size={11} /> Experimental
                                    </span>
                                )}
                                <p className="text-sm text-muted mt-1 line-clamp-2" title={w.description}>{w.summary || w.description}</p>
                                <PromptGuideLinks guides={w.promptGuides} compact />
                                <div className="flex items-center gap-3 mt-2 text-xs text-muted flex-wrap">
                                    <span className="flex items-center gap-1" title={w.hasCalibration && w.calibration?.calibratedAt
                                        ? `Calibrated ${new Date(w.calibration.calibratedAt).toLocaleString()}${w.calibration.coldDurationSec ? ` · cold run ${w.calibration.coldDurationSec}s (model load ${w.calibration.modelLoadSec}s)` : ''}`
                                        : 'Not yet calibrated — estimate from meta.json'}>
                                        <Clock size={12} />~{w.estimatedDurationSec}s {!w.hasCalibration ? '(uncalibrated)' : w.calibration?.here ? '' : '(not measured on this machine)'}
                                    </span>
                                    {(() => {
                                        const added = addedLabel(w);
                                        return added && (
                                            <span className="flex items-center gap-1" title={added.title}>
                                                <CalendarPlus size={12} />{added.text}{w.added.from === 'file' ? '*' : ''}
                                            </span>
                                        );
                                    })()}
                                    <VramChip vram={w.vram} gpu={gpu} fit={anyLaneRunning ? fit : null} servedHere={!!lane} measured={w.calibration?.vramPeakGb || null} graphChanged={w.calibration?.graphChanged} />
                                    <MissingPackChip
                                        classes={nodePackGaps?.missingByBundle?.[w.id]}
                                        packs={nodePackGaps?.packs} source={nodePackGaps?.source} />
                                    <ModelReadiness vram={w.vram} models={w.models} headers={headers} />
                                    {w.calibration?.pickedInputs?.length > 0 && (
                                        <span className="flex items-center gap-1"
                                            title="This card does not say which file it is measured on, so ComfyQ took one from the assets folder. Its time and its memory are those of that file. To choose it, see “Calibration” in docs/troubleshooting.md.">
                                            <Gauge size={12} />measured on {w.calibration.pickedInputs.map(i => i.file).join(', ')}
                                        </span>
                                    )}
                                    {w.disabledPerfFlags?.length > 0 && (
                                        <span className="flex items-center gap-1"
                                            title="This workflow produces black images with these ComfyUI speed-ups, so ComfyUI is restarted without them while it is served or calibrated. Other workflows keep them.">
                                            <Gauge size={12} />without {w.disabledPerfFlags.map(f => PERF_FLAG_LABELS[f] || f).join(' + ')}
                                        </span>
                                    )}
                                </div>
                                {w.calibrations?.length > 0 && <MeasuredOn rows={w.calibrations} />}
                            </div>
                            {/* Primary per-card actions: open the editable graph in
                                ComfyUI, and activate/serve the API version (what
                                ComfyQ Discovery shows being served). */}
                            {(onOpenInComfy || onActivate || (onValidate && w.experimental)) && (
                                <div className={`flex items-center gap-2 flex-wrap ${viewMode === 'grid' ? 'mt-3 pt-3 border-t border-border/60' : 'flex-shrink-0'}`}>
                                    {onOpenInComfy && (
                                        <button
                                            type="button"
                                            disabled={openingComfyId === w.id}
                                            onClick={(e) => { e.stopPropagation(); onOpenInComfy(w.id); }}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-background border border-border hover:border-primary/50 text-muted hover:text-primary transition-colors disabled:opacity-60 disabled:cursor-wait"
                                            title="Open this workflow's editable graph in ComfyUI"
                                        >
                                            {openingComfyId === w.id ? <RefreshCw size={13} className="animate-spin" /> : <ExternalLink size={13} />}
                                            <span>Open in ComfyUI</span>
                                        </button>
                                    )}
                                    {onValidate && w.experimental && (
                                        <button
                                            type="button"
                                            disabled={validatingId === w.id}
                                            onClick={(e) => { e.stopPropagation(); onValidate(w.id); }}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-background border border-warning/40 hover:border-success/60 text-warning hover:text-success transition-colors disabled:opacity-60 disabled:cursor-wait"
                                            title="I've tested this workflow — remove the Experimental tag"
                                        >
                                            {validatingId === w.id ? <RefreshCw size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                                            <span>Validate</span>
                                        </button>
                                    )}
                                    {/* A lane this machine is running while at least one other
                                        is: any of them — the main one too — closes without
                                        stopping the machine (main moves to the next lane). */}
                                    {lane && lanes.length > 1 && (
                                        <div className="inline-flex items-center gap-1.5 ml-auto">
                                            <span
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-success/15 border border-success/40 text-success"
                                                title={`${lane.primary ? 'The main workflow, ' : ''}running in parallel on port ${lane.port}${lane.busy ? ' — currently generating' : ''}`}
                                            >
                                                <Radio size={13} /> {lane.primary ? 'Main' : 'Lane'} :{lane.port}
                                            </span>
                                            {onCloseLane && (
                                                <button
                                                    type="button"
                                                    disabled={closingLaneId === w.id}
                                                    onClick={(e) => { e.stopPropagation(); onCloseLane(w.id); }}
                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-background border border-border hover:border-danger/50 text-muted hover:text-danger transition-colors disabled:opacity-60 disabled:cursor-wait"
                                                    title="Stop this lane and give its VRAM back. The machine keeps serving the others."
                                                >
                                                    {closingLaneId === w.id ? <RefreshCw size={13} className="animate-spin" /> : <Square size={13} />}
                                                    <span>{closingLaneId === w.id ? 'Closing…' : 'Close lane'}</span>
                                                </button>
                                            )}
                                        </div>
                                    )}
                                    {/* The machine is already serving something else: offer this
                                        one as a second lane, greyed out when it will not fit. */}
                                    {!lane && anyLaneRunning && onServeAlongside && (
                                        <button
                                            type="button"
                                            disabled={!fit?.ok || serveAlongsideId !== null}
                                            onClick={(e) => { e.stopPropagation(); onServeAlongside(w.id); }}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-primary/15 border border-primary/40 text-primary hover:bg-primary/25 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ml-auto"
                                            title={fit?.ok
                                                ? `Serve this as well, ${w.sharesComfyUI ? 'on the ComfyUI the light cards share' : 'in parallel on its own ComfyUI'} — ${fit.needGb} GB of ${fit.freeGb} GB free.`
                                                : fit?.reason === 'not-enough-vram'
                                                    ? `Not enough VRAM: needs ${fit.needGb} GB, only ${fit.freeGb} GB free of the ${fit.cardGb} GB card (${fit.usedGb} GB already in use).`
                                                    : fit?.reason === 'size-unknown'
                                                        ? 'How much VRAM this needs has not been measured yet: calibrate it first.'
                                                        : fit?.reason === 'lane-size-unknown'
                                                            ? 'A lane already running has no measured size, so what is free cannot be known.'
                                                        : fit?.reason === 'card-unknown'
                                                            ? 'This machine’s VRAM could not be detected.'
                                                            : 'Cannot be served alongside right now.'}
                                        >
                                            {serveAlongsideId === w.id ? <RefreshCw size={13} className="animate-spin" /> : <Power size={13} />}
                                            <span>{serveAlongsideId === w.id ? 'Starting…' : 'Serve alongside'}</span>
                                        </button>
                                    )}
                                    {onActivate && ((!lane && !anyLaneRunning) || (lane && lanes.length === 1)) && (
                                        isServing ? (
                                            <div className="inline-flex items-center gap-1.5 ml-auto">
                                                <span
                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-success/15 border border-success/40 text-success"
                                                    title="Active workflow — served to students in student mode"
                                                >
                                                    <Radio size={13} /> Serving
                                                </span>
                                                {onDeactivate && (
                                                    <button
                                                        type="button"
                                                        disabled={deactivating}
                                                        onClick={(e) => { e.stopPropagation(); onDeactivate(w.id); }}
                                                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-background border border-border hover:border-danger/50 text-muted hover:text-danger transition-colors disabled:opacity-60 disabled:cursor-wait"
                                                        title="Stop serving — switch the server back to admin mode"
                                                    >
                                                        {deactivating ? <RefreshCw size={13} className="animate-spin" /> : <Square size={13} />}
                                                        <span>{deactivating ? 'Stopping…' : 'Stop serving'}</span>
                                                    </button>
                                                )}
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                disabled={!canActivate || activatingId !== null || sweepRunning}
                                                onClick={(e) => { e.stopPropagation(); onActivate(w.id); }}
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-primary/15 border border-primary/40 text-primary hover:bg-primary/25 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ml-auto"
                                                title={!canActivate
                                                    ? 'Configure ComfyUI paths first (Admin → ComfyUI settings)'
                                                    : sweepRunning
                                                        ? 'A library sweep is running, and activating restarts the server, which would stop it mid-bundle. Stop the sweep from its card under Maintenance, or wait for it to finish.'
                                                    : w.experimental
                                                        ? 'Activate & serve this workflow (switches to student mode) — it is still experimental, so test it before a class relies on it'
                                                        : 'Activate & serve this workflow (switches to student mode)'}
                                            >
                                                {activatingId === w.id ? <RefreshCw size={13} className="animate-spin" /> : <Power size={13} />}
                                                <span>{activatingId === w.id ? 'Activating…' : 'Activate & serve'}</span>
                                            </button>
                                        )
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            )}

        </div>
    );
};

export default WorkflowSelector;
