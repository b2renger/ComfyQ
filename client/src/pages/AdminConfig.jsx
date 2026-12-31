import React, { useState, useEffect, useCallback, useId, useRef } from 'react';
import { Power, Save, ArrowLeft, Upload, RefreshCw, Settings, KeyRound, CheckCircle2, AlertTriangle, Pencil, Trash2, OctagonAlert, ShieldCheck, XCircle, RotateCcw, Eraser, History, Server, Globe, Square, HardDrive, ScanSearch, Lock, LockOpen, Gauge, Clapperboard, Table2, ListChecks, Sparkles, Wrench, GraduationCap } from 'lucide-react';
import WorkflowSelector from '../components/WorkflowSelector';
import WorkflowMetaEditor from '../components/admin/WorkflowMetaEditor';
import StoryboardUpload from '../components/admin/StoryboardUpload';
import BatchEditor from '../components/admin/BatchEditor';
import RunningWorkflows from '../components/admin/RunningWorkflows';
import ModelPrune from '../components/admin/ModelPrune';
import ModelDownloads from '../components/admin/ModelDownloads';
import MaintenanceScripts from '../components/admin/MaintenanceScripts';
import LibrarySweep from '../components/admin/LibrarySweep';
import ModelQuarantine from '../components/admin/ModelQuarantine';
import NodePacks from '../components/admin/NodePacks';
import InstallUpdates from '../components/admin/InstallUpdates';
import LoraTraining from '../components/admin/LoraTraining';
import Modal from '../components/ui/Modal';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Badge from '../components/ui/Badge';
import ThemeToggle from '../components/ui/ThemeToggle';
import { SERVER_URL } from '../utils/api';
import { diagFetch } from '../utils/diag';
import { useComfyOpener } from '../hooks/useComfyOpener';
import { reserveStudentTab, waitForStudentMode, STUDENT_TAB, studentUrl } from '../utils/studentTab';
import LinkOut from '../components/ui/ExternalLink';

// The admin panel's tabs, in the order an admin needs them: what this
// machine runs, then the server itself, then the ComfyUI behind it, then upkeep.
const ADMIN_TABS = [
    { key: 'workflows', label: 'Workflows', icon: Sparkles },
    { key: 'batches', label: 'Batches', icon: Clapperboard },
    { key: 'training', label: 'Training', icon: GraduationCap },
    { key: 'server', label: 'Manage server', icon: ShieldCheck },
    { key: 'comfyui', label: 'Manage ComfyUI', icon: Server },
    { key: 'maintenance', label: 'Maintenance', icon: Wrench },
];

const PRESET_PYTHON_HINTS = [
    { label: 'Portable (Windows)', value: '../python_embeded/python.exe' },
    { label: 'System Python (POSIX)', value: 'python3' },
    { label: 'System Python (Windows)', value: 'python' }
];

const AdminConfig = () => {
    // Which tab is open. Remembered because activating a workflow restarts the
    // server, and an admin thrown back to the first tab every time would curse us.
    const [tab, setTab] = useState(() => {
        try { return localStorage.getItem('comfyq.adminTab') || 'workflows'; }
        catch { return 'workflows'; }
    });
    const selectTab = (key) => {
        setTab(key);
        try { localStorage.setItem('comfyq.adminTab', key); } catch { /* private window */ }
    };
    const [config, setConfig] = useState(null);
    const [hasAdminPassword, setHasAdminPassword] = useState(false);
    const [loading, setLoading] = useState(true);
    const [pathDraft, setPathDraft] = useState({});
    const [pickedWorkflow, setPickedWorkflow] = useState(null);
    const [activatingId, setActivatingId] = useState(null);
    // Reported by the library's own sweep poll (WorkflowSelector), so the
    // bottom "Activate" button greys out like the card buttons do: activating
    // from admin mode restarts the server, and the server refuses it mid-sweep.
    const [sweepRunning, setSweepRunning] = useState(false);
    const [deactivating, setDeactivating] = useState(false);
    // Workflows being served in parallel, and whether each other workflow would
    // fit alongside them on this machine's card.
    const [lanes, setLanes] = useState([]);
    const [laneFit, setLaneFit] = useState({});
    const [batchJobs, setBatchJobs] = useState(0);      // jobs a batch still has to run
    const [laneCard, setLaneCard] = useState(null);
    const [comfyRestarts, setComfyRestarts] = useState(null);
    const [serveAlongsideId, setServeAlongsideId] = useState(null);
    const [servingTicked, setServingTicked] = useState(false);
    const [closingLaneId, setClosingLaneId] = useState(null);
    const [adminPassword, setAdminPassword] = useState('');
    // The password the server said yes to. While another one is being typed, nothing counts
    // as verified: the Batches cards fetch as soon as they are given a password, and one
    // given letter by letter locked this computer out for a minute (review of 2026-12-30).
    const [verifiedPassword, setVerifiedPassword] = useState(null);
    const passwordValid = hasAdminPassword && !!adminPassword && verifiedPassword === adminPassword;
    const [passwordNote, setPasswordNote] = useState('');
    const [newAdminPassword, setNewAdminPassword] = useState('');
    const [pwSaving, setPwSaving] = useState(false);
    // Student access password — gates who may USE this machine (see below).
    const [hasAccessPassword, setHasAccessPassword] = useState(false);
    const [hasHfToken, setHasHfToken] = useState(false);
    const [lastServeError, setLastServeError] = useState('');
    const [newAccessPassword, setNewAccessPassword] = useState('');
    const [accessSaving, setAccessSaving] = useState(false);
    const [toast, setToast] = useState(null);
    const [uploading, setUploading] = useState(false);
    const [editingWorkflowId, setEditingWorkflowId] = useState(null);
    const [refreshKey, setRefreshKey] = useState(0);
    const [deletingWorkflowId, setDeletingWorkflowId] = useState(null);
    // Bumped by a Rescan, a prune, a restore or a workflow delete: every Maintenance
    // card reloads, so the tab never shows a library that no longer exists.
    const [maintenanceKey, setMaintenanceKey] = useState(0);
    const bumpMaintenance = useCallback(() => setMaintenanceKey(k => k + 1), []);
    // Experimental → validated sign-off: the id awaiting confirmation, and the
    // id whose request is in flight.
    const [confirmValidateId, setConfirmValidateId] = useState(null);
    const [validatingId, setValidatingId] = useState(null);
    const [calibratingIds, setCalibratingIds] = useState(new Set());
    const [showEmergencyConfirm, setShowEmergencyConfirm] = useState(false);
    const [emergencyStopping, setEmergencyStopping] = useState(false);
    const [pathChecks, setPathChecks] = useState(null);
    // Bundle dropdown options vs. the nodes actually installed on this rig.
    const [optionChecks, setOptionChecks] = useState(null);
    const [checkingOptions, setCheckingOptions] = useState(false);
    const [checkingPaths, setCheckingPaths] = useState(false);
    const [drives, setDrives] = useState([]); // mounted Windows drive letters
    const [detecting, setDetecting] = useState(false);
    const [comfyStatus, setComfyStatus] = useState(null);
    // Which bundles want a node pack this machine does not have. Fetched once:
    // a missing pack is a property of the install, not of the page.
    const [nodePackGaps, setNodePackGaps] = useState(null);
    // This machine's label on the LAN (fleet monitor). Draft + saving flag.
    const [machineName, setMachineName] = useState('');
    const [scanDirs, setScanDirs] = useState([]);
    // Folders switched off in the prune scan: a default's key or a custom entry.
    const [scanDirsOff, setScanDirsOff] = useState([]);
    const [savingScanDirs, setSavingScanDirs] = useState(false);
    // The HF token is write-only: the server reports whether one is set, never
    // what it is, so the draft starts empty even when a token is stored.
    const [hfTokenDraft, setHfTokenDraft] = useState('');
    const [savingHfToken, setSavingHfToken] = useState(false);
    const [savingName, setSavingName] = useState(false);
    const [comfyBusy, setComfyBusy] = useState(false);
    const [showTakeoverConfirm, setShowTakeoverConfirm] = useState(false);
    const [showCleanupConfirm, setShowCleanupConfirm] = useState(false);
    const [cleaningOutputs, setCleaningOutputs] = useState(false);
    const [showClearHistoryConfirm, setShowClearHistoryConfirm] = useState(false);
    const [clearingHistory, setClearingHistory] = useState(false);


    // Node-pack gaps, so a card can say a bundle cannot run here.
    useEffect(() => {
        let gone = false;
        (async () => {
            try {
                const { data: d } = await diagFetch('nodepacks', 'check', `${SERVER_URL}/admin/nodepacks`, {}, (x) => ({
                    source: x.source, known: x.known, bundlesChecked: x.bundlesChecked,
                    missingByBundle: x.missingByBundle, packsToInstall: (x.packs || []).map(p => p.title),
                    nodesNoPackProvides: (x.unknownClasses || []).map(u => u.name),
                }));
                if (!gone) setNodePackGaps(d);
            } catch { /* the Node packs card says so in detail */ }
        })();
        return () => { gone = true; };
    }, [refreshKey]);
    useEffect(() => { reloadConfig(); reloadComfyStatus(); reloadDrives(); }, []);

    // The server did not answer when the panel opened. Usually that is a boot
    // that resumes serving: it waits for ComfyUI (30–90 s) before it listens.
    // Keep asking every 2 s; once it answers, fetch what the first try missed.
    useEffect(() => {
        if (loading || config) return;
        let busy = false;
        const t = setInterval(async () => {
            if (busy) return;
            busy = true;
            try {
                if (await reloadConfig()) {
                    reloadComfyStatus();
                    reloadDrives();
                    setRefreshKey(k => k + 1);
                }
            } finally { busy = false; }
        }, 2000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, config]);

    // Debounced password verification — hits the no-op /admin/verify-password
    // endpoint whenever the operator pauses typing, so the "Admin password is
    // set" chip can switch green once the correct password is entered. No
    // side effects on the server; never requested when no password is
    // configured (chip isn't rendered in that case). The server blocks a computer for a
    // minute after ten wrong ones: that is said, and asked again when the minute is over.
    useEffect(() => {
        setPasswordNote('');
        if (!hasAdminPassword || !adminPassword || passwordValid) return undefined;
        let cancelled = false;
        let t = null;
        const check = async () => {
            try {
                const res = await fetch(`${SERVER_URL}/admin/verify-password`, {
                    method: 'POST',
                    headers: { 'X-Admin-Password': adminPassword }
                });
                const data = await res.json();
                if (cancelled) return;
                if (data.valid) { setVerifiedPassword(adminPassword); return; }
                setPasswordNote(data.error || 'This is not the password.');
                if (res.status === 429) t = setTimeout(check, (Number(res.headers.get('Retry-After')) || 60) * 1000 + 500);
            } catch { /* the server is restarting: the buttons still say why they refuse */ }
        };
        t = setTimeout(check, 700);
        return () => { cancelled = true; clearTimeout(t); };
    }, [adminPassword, hasAdminPassword, passwordValid]);

    // Only the first load shows the full-page spinner (`loading` starts true and
    // is never set again): a later reload — a live switch, a closed lane, a saved
    // password — refreshes `config` in place, so an open metadata editor, the
    // library search and a picked storyboard stay mounted with their unsaved work.
    // `drafts: false` also leaves the form drafts (paths, machine name, scan
    // folders) alone, for reloads that saved none of them.
    // Returns whether the server answered with a config.
    const reloadConfig = async ({ drafts = true } = {}) => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/config`);
            const data = await res.json();
            if (!data?.config) throw new Error('no config in the answer');
            setConfig(data.config);
            setHasAdminPassword(data.hasAdminPassword);
            setHasAccessPassword(!!data.hasAccessPassword);
            setHasHfToken(!!data.hasHfToken);
            setLastServeError(data.lastServeError || '');
            if (!drafts) return true;
            setPathDraft({
                root_path: data.config.comfy_ui.root_path,
                python_executable: data.config.comfy_ui.python_executable,
                output_dir: data.config.comfy_ui.output_dir,
                api_host: data.config.comfy_ui.api_host,
                api_port: data.config.comfy_ui.api_port,
                installation_type: data.config.comfy_ui.installation_type,
                vramBudgetGb: data.config.comfy_ui.vramBudgetGb,
                assets_dir: data.config.assets?.dir || ''
            });
            setMachineName(data.config.instance?.name || '');
            // Extra workflow folders for the prune scan. Held here, not in
            // ModelPrune, so the Drive letter swap can reach them: an absolute
            // entry is exactly the kind of path a cloned drive invalidates.
            setScanDirs(data.config.maintenance?.workflowScanDirs || []);
            setScanDirsOff(data.config.maintenance?.scanDirsOff || []);
            return true;
        } catch (e) {
            console.error(e);
            return false;
        } finally {
            setLoading(false);
        }
    };

    // It stays long enough to be read: a refusal of three sentences was gone in 4 seconds.
    const toastTimer = useRef(null);
    const showToast = (msg, kind = 'ok') => {
        clearTimeout(toastTimer.current);
        setToast({ msg, kind });
        toastTimer.current = setTimeout(() => setToast(null), Math.max(4000, String(msg).length * 60));
    };

    // Per-card "Open in ComfyUI" — stages the editable template into ComfyUI's
    // Workflows sidebar (see useComfyOpener); progress/result via the toast.
    const { openingId: openingComfyId, openInComfy } = useComfyOpener({ adminPassword, notify: showToast });

    const adminHeaders = () => {
        const h = { 'Content-Type': 'application/json' };
        if (adminPassword) h['X-Admin-Password'] = adminPassword;
        return h;
    };

    // Its own route, because a token is a credential rather than a setting —
    // adminGate'd, write-only, and an empty string clears it.
    const saveHfToken = async (token, { quiet = false } = {}) => {
        setSavingHfToken(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/hf-token`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ token }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            setHasHfToken(!!data.hasHfToken);
            setHfTokenDraft('');
            if (!quiet) showToast(token ? 'HuggingFace token saved' : 'HuggingFace token cleared');
            return true;
        } catch (e) {
            // Never quiet on failure: a credential that silently did not save is
            // the thing this whole change exists to stop.
            showToast(`Could not save the token: ${e.message}`, 'err');
            return false;
        } finally {
            setSavingHfToken(false);
        }
    };

    const saveScanDirs = async (dirs, off = scanDirsOff) => {
        setSavingScanDirs(true);
        try {
            const { res, data } = await diagFetch('folders', 'save', `${SERVER_URL}/admin/maintenance/scan-dirs`, {
                method: 'PUT', headers: adminHeaders(),
                body: JSON.stringify({ workflowScanDirs: dirs, scanDirsOff: off })
            });
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setScanDirs(data.workflowScanDirs);
            setScanDirsOff(data.scanDirsOff || []);
            // Keep `config` in step so "unsaved changes" clears and Save settings
            // does not think the folders are stale.
            setConfig(c => (c ? { ...c, maintenance: { ...(c.maintenance || {}),
                workflowScanDirs: data.workflowScanDirs, scanDirsOff: data.scanDirsOff || [] } } : c));
            showToast('Saved the workflow folders');
            return true;
        } catch (e) {
            showToast(`Could not save: ${e.message}`, 'err');
            return false;
        } finally {
            setSavingScanDirs(false);
        }
    };

    const savePaths = async () => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify(pathDraft)
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to save paths');
            // ★ The scan folders too, or the Drive-letter swap is a lie. That control
            // rewrites them in the form (its own comment says so, because a folder it
            // missed makes that folder's models read as unused) — but they live on
            // another route, so Save settings persisted the four ComfyUI paths and
            // then reloadConfig() pulled the OLD scan dirs straight back over the
            // swapped ones. On a cloned rig that is exactly how you end up pruning
            // against a folder that no longer resolves.
            const stale = JSON.stringify(scanDirs) !== JSON.stringify(config.maintenance?.workflowScanDirs || [])
                || JSON.stringify(scanDirsOff) !== JSON.stringify(config.maintenance?.scanDirsOff || []);
            if (stale) await saveScanDirs(scanDirs, scanDirsOff);

            // ★★ The HuggingFace token too, for exactly the reason above it. It sits
            // in this card among the fields this button saves, but it lives on its
            // own adminGate'd route because a credential should not travel through
            // the settings route. The owner typed one in, pressed Save settings,
            // and nothing was stored -- the field LOOKED governed by this button
            // and was not, and the only thing saying otherwise was a comment in
            // the source. The credential still goes through its own route; only
            // the click is shared.
            const pendingToken = hfTokenDraft.trim();
            const tokenSaved = pendingToken ? await saveHfToken(pendingToken, { quiet: true }) : false;

            const parts = ['ComfyUI paths'];
            if (stale) parts.push('scan folders');
            if (tokenSaved) parts.push('HuggingFace token');
            showToast(`${parts.join(', ')} saved`);
            await reloadConfig();
        } catch (e) { showToast(e.message, 'err'); }
    };

    // Rename this machine as it appears in ComfyQ – Discovery. Blank resets to
    // "follow the computer name", which is also what a fresh/re-imaged rig does
    // — that default is what stops a cloned config advertising the old machine's
    // name. Applies live (the next status beacon carries it).
    const saveMachineName = async (nextName) => {
        setSavingName(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/instance`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ name: nextName })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to rename this machine');
            setMachineName(data.name || '');
            setConfig(c => ({ ...c, instance: { ...(c?.instance || {}), name: data.name, hostname: data.hostname, nameCustom: data.nameCustom } }));
            showToast(data.nameCustom
                ? `This machine now appears as "${data.name}"`
                : `Following the computer name ("${data.hostname}")`);
        } catch (e) { showToast(e.message, 'err'); }
        finally { setSavingName(false); }
    };

    // Toggle this machine's presence on the LAN status beacon (fleet monitor).
    // Saves immediately and takes effect live (no restart).
    const toggleFederation = async (enabled) => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/federation`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ enabled })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to update network presence');
            setConfig(c => ({ ...c, federation: { ...(c?.federation || {}), enabled } }));
            showToast(enabled ? 'This machine is now visible on the network' : 'This machine is now hidden from the network');
        } catch (e) { showToast(e.message, 'err'); }
    };

    // Toggle whether ComfyUI binds to the LAN (0.0.0.0) so its native web UI is
    // reachable from other machines. Persists immediately; the bind only changes
    // when ComfyUI is (re)started, so pair it with "Restart ComfyUI" below.
    const toggleLanAccess = async (enabled) => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ lan_access: enabled })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to update LAN exposure');
            setConfig(c => ({ ...c, comfy_ui: { ...(c?.comfy_ui || {}), lan_access: enabled } }));
            // Same wording as the perf flags: while serving there is no Restart
            // button here, and the bind is applied when a lane next opens on it.
            showToast((enabled
                ? 'ComfyUI will be exposed to the LAN — '
                : 'ComfyUI LAN exposure turned off — ') + (config?.mode === 'student'
                ? 'applies at the next switch to another workflow or the next ComfyQ restart (re-activating the served workflow does not apply it)'
                : 'restart it to apply'));
        } catch (e) { showToast(e.message, 'err'); }
    };

    // Generic toggle for the two ComfyUI performance flags. They apply on the
    // next ComfyUI start/restart (they're part of the spawn signature), so the
    // toast points at Restart rather than pretending it's live.
    // The port ComfyQ starts ComfyUI on. While serving it stays locked: a change
    // would leave the running ComfyUI behind on the old port, holding the card.
    const saveComfyPort = async (raw) => {
        const port = parseInt(raw, 10);
        if (port === config?.comfy_ui?.api_port) return;
        if (!Number.isInteger(port) || port < 1024 || port > 65535) { showToast('The ComfyUI port must be between 1024 and 65535', 'err'); return; }
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ api_port: port })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to change the port');
            setConfig(c => ({ ...c, comfy_ui: { ...(c?.comfy_ui || {}), api_port: port } }));
            setPathDraft(d => ({ ...d, api_port: port }));
            showToast(`ComfyUI port set to ${port} — restart ComfyUI to apply`);
        } catch (e) { showToast(e.message, 'err'); }
    };

    const togglePerfFlag = async (key, enabled, label) => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ [key]: enabled })
            });
            if (!res.ok) throw new Error((await res.json()).error || `Failed to update ${label}`);
            setConfig(c => ({ ...c, comfy_ui: { ...(c?.comfy_ui || {}), [key]: enabled } }));
            // While serving, ComfyUI outlives ComfyQ restarts: a changed flag is
            // applied when a lane next opens on it — a switch to another
            // workflow, or a ComfyQ restart. Re-activating the workflow already
            // served only makes it the main lane, so it applies nothing.
            showToast(`${label} ${enabled ? 'enabled' : 'disabled'} — ` + (config?.mode === 'student'
                ? 'applies at the next switch to another workflow or the next ComfyQ restart (re-activating the served workflow does not apply it)'
                : 'restart ComfyUI to apply'));
        } catch (e) { showToast(e.message, 'err'); }
    };

    // VRAM reserve amount: saved when the field is left (the checkbox goes through togglePerfFlag).
    const saveReserveGb = async (value) => {
        const gb = Number(String(value).replace(',', '.'));
        if (!Number.isFinite(gb) || gb < 0.5 || gb > 8) { showToast('Enter a number of GB between 0.5 and 8', 'err'); return; }
        if (gb === (config?.comfy_ui?.reserve_vram_gb ?? 1.5)) return;
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ reserve_vram_gb: gb })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to save the VRAM reserve');
            setConfig(c => ({ ...c, comfy_ui: { ...(c?.comfy_ui || {}), reserve_vram_gb: gb } }));
            showToast(`VRAM reserve set to ${gb} GB — ` + (config?.mode === 'student'
                ? 'applies at the next switch to another workflow or the next ComfyQ restart'
                : 'restart ComfyUI to apply'));
        } catch (e) { showToast(e.message, 'err'); }
    };

    const toggleParkIdleTabs = async (enabled) => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/students`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ park_idle_tabs: enabled })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to save');
            setConfig(c => ({ ...c, server: { ...(c?.server || {}), park_idle_tabs: enabled } }));
            showToast(enabled ? 'Idle student tabs will pause after 5 minutes' : 'Student tabs no longer pause when idle');
        } catch (e) { showToast(e.message, 'err'); }
    };

    const resetPathsToDefaults = async () => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/default-paths`);
            if (!res.ok) throw new Error('Failed to load defaults');
            const defaults = await res.json();
            setPathDraft(prev => ({ ...prev, ...defaults }));
            setPathChecks(null);
            showToast('Form reset to workshop defaults — click Save settings to apply');
        } catch (e) { showToast(e.message, 'err'); }
    };

    const reloadDrives = async () => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/drives`);
            if (res.ok) setDrives((await res.json()).drives || []);
        } catch { /* non-Windows or unreachable — drive picker just hides */ }
    };

    // Rewrite the drive letter on every absolute Windows path in the form at
    // once (root / python / output / assets). Relative paths are left alone.
    const applyDriveLetter = (letter) => {
        if (!letter) return;
        const swap = (p) => (typeof p === 'string' ? p.replace(/^[A-Za-z]:/, `${letter}:`) : p);
        setPathDraft(prev => ({
            ...prev,
            root_path: swap(prev.root_path),
            python_executable: swap(prev.python_executable),
            output_dir: swap(prev.output_dir),
            assets_dir: swap(prev.assets_dir),
        }));
        // ★ The scan folders live outside this form but are absolute Windows
        // paths too, and a folder missed by the swap makes its models look
        // unused — which is what the prune list offers for deletion.
        setScanDirs(prev => prev.map(swap));
        // A switched-off entry is keyed by its path, so it follows the swap too.
        setScanDirsOff(prev => prev.map(k => (/^[A-Za-z]:[\\/]/.test(k) ? swap(k) : k)));
        setPathChecks(null);
        showToast(`Switched all absolute paths to ${letter}:\\ — click Save settings to apply`);
    };

    // Ask the server to scan local drives for a ComfyUI install and drop the
    // detected paths into the form.
    const autodetectPaths = async () => {
        setDetecting(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/autodetect-paths`, { method: 'POST', headers: adminHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Auto-detect failed');
            if (!data.found) { showToast('No ComfyUI install found on local drives — set the path manually', 'err'); return; }
            setPathDraft(prev => ({
                ...prev,
                root_path: data.root_path,
                python_executable: data.python_executable,
                output_dir: data.output_dir,
                installation_type: data.installation_type || prev.installation_type,
                ...(data.assets_dir ? { assets_dir: data.assets_dir } : {}),
            }));
            setPathChecks(null);
            showToast(`Found ComfyUI at ${data.root_path} — review and Save settings`);
        } catch (e) { showToast(e.message, 'err'); }
        finally { setDetecting(false); }
    };

    // Compare every workflow's dropdown option lists against the live ComfyUI.
    // A bundle's meta.json can drift from its node, and nothing notices until a
    // job picks a non-default value — at which point ComfyUI rejects the whole
    // prompt. Run this after installing or updating custom nodes.
    const checkWorkflowOptions = async () => {
        setCheckingOptions(true);
        setOptionChecks(null);
        try {
            const res = await fetch(`${SERVER_URL}/admin/workflow-options-check`, { headers: adminHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Could not check the workflow options');
            setOptionChecks(data);
            showToast(data.stale.length === 0
                ? `${data.checked} dropdown(s) checked — all match this ComfyUI`
                : `${data.stale.length} workflow dropdown(s) don't match this ComfyUI`,
                data.stale.length === 0 ? 'ok' : 'err');
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setCheckingOptions(false);
        }
    };

    const checkPaths = async () => {
        setCheckingPaths(true);
        setPathChecks(null);
        try {
            const res = await fetch(`${SERVER_URL}/admin/check-paths`, {
                method: 'POST', headers: adminHeaders(), body: JSON.stringify(pathDraft)
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Check failed');
            setPathChecks(data);
            showToast(data.ok ? 'All paths look good' : 'Some paths failed validation', data.ok ? 'ok' : 'err');
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setCheckingPaths(false);
        }
    };

    const reloadComfyStatus = async () => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/comfyui/status`);
            if (res.ok) setComfyStatus(await res.json());
        } catch { /* leave previous status */ }
    };

    const launchComfy = async () => {
        setComfyBusy(true);
        try {
            // Persist the current path form first so the backend launches with the
            // paths shown in Settings — not a previously-saved or boot-time value.
            // This launches ComfyUI network-bound, so persist lan_access:true too,
            // keeping the "Expose ComfyUI to the LAN" toggle in sync (so a later
            // Restart, which honors the toggle, stays on the network).
            const saveRes = await fetch(`${SERVER_URL}/admin/comfy`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ ...pathDraft, lan_access: true })
            });
            if (!saveRes.ok) throw new Error((await saveRes.json()).error || 'Failed to save paths');
            const res = await fetch(`${SERVER_URL}/admin/comfyui/launch`, { method: 'POST', headers: adminHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Launch failed');
            setComfyStatus(data);
            await reloadConfig();
            showToast(data.external ? 'Attached to a running ComfyUI' : 'ComfyUI launched on the network');
        } catch (e) { showToast(e.message, 'err'); }
        finally { setComfyBusy(false); }
    };

    // The buttons win over a sweep or a calibration, but not silently: the server refuses
    // with what is running, and the admin decides. null = the admin kept it.
    const cutComfy = async (what) => {
        const send = async (query = '') => {
            const res = await fetch(`${SERVER_URL}/admin/comfyui/${what}${query}`, { method: 'POST', headers: adminHeaders() });
            return { res, data: await res.json() };
        };
        let { res, data } = await send();
        if (data.code === 'running') {
            if (!window.confirm(`${data.error}\n\n${what === 'stop' ? 'Stop' : 'Restart'} ComfyUI anyway? What it is doing now will fail.`)) return null;
            ({ res, data } = await send('?force=1'));
        }
        if (!res.ok) throw new Error(data.error || `Could not ${what} ComfyUI`);
        return data;
    };

    // Who loses a job when these lanes close: the one being made, and every booked one
    // that waits for the same card. Empty when nobody does.
    const stoppedJobsLine = (list) => list.map(l => {
        const cut = l.busy ? `“${l.name}”${l.currentJob ? ` is generating for ${l.currentJob.userId}` : ' is generating'}: that job stops, and will read as failed. ` : '';
        const waiting = l.waiting ? `${l.waiting} booked job${l.waiting === 1 ? ' waits' : 's wait'} for “${l.name}” and will be cancelled. ` : '';
        return cut + waiting;
    }).join('');
    // A batch goes on after a switch or a stop, minus the job it was running; until it
    // ends nobody can book, so say so before (review of 2026-12-30).
    const batchLine = batchJobs ? `A batch has ${batchJobs} job${batchJobs === 1 ? '' : 's'} left: the others go on as soon as the machine serves a card again, and nobody can book until they end. To drop them, use Stop & remove in the Batches tab first. ` : '';

    const restartComfy = async () => {
        setComfyBusy(true);
        try {
            const data = await cutComfy('restart');
            if (!data) return;
            setComfyStatus(data);
            await reloadConfig({ drafts: false });
            showToast(data.restarted === false
                ? (data.note || 'Left external ComfyUI running')
                : (data.tookOver ? 'Took over & restarted ComfyUI — ComfyQ now manages it' : 'ComfyUI restarted'));
        } catch (e) { showToast(e.message, 'err'); }
        finally { setComfyBusy(false); setShowTakeoverConfirm(false); }
    };

    const stopComfy = async () => {
        setComfyBusy(true);
        try {
            const data = await cutComfy('stop');
            if (!data) return;
            setComfyStatus(data);
            showToast(data.stopped === false ? (data.note || 'Left external ComfyUI running') : 'ComfyUI stopped');
        } catch (e) { showToast(e.message, 'err'); }
        finally { setComfyBusy(false); }
    };

    const setPassword = async () => {
        setPwSaving(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/admin-password`, {
                method: 'PUT', headers: adminHeaders(),
                body: JSON.stringify({ password: newAdminPassword })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to set password');
            showToast(newAdminPassword ? 'Admin password set' : 'Admin password cleared');
            // The panel goes on with the new one: it kept the old, "verified", and every
            // action after that was refused.
            setAdminPassword(newAdminPassword);
            setVerifiedPassword(newAdminPassword || null);
            setNewAdminPassword('');
            await reloadConfig({ drafts: false });
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setPwSaving(false);
        }
    };

    // Set or clear the student access password. Clearing (empty field) reopens
    // the machine to everyone on the LAN.
    const saveAccessPassword = async (explicit) => {
        const value = explicit !== undefined ? explicit : newAccessPassword;
        setAccessSaving(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/access-password`, {
                method: 'PUT', headers: adminHeaders(),
                body: JSON.stringify({ password: value })
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed to set access password');
            showToast(value
                ? 'Access password set — students now need it to connect'
                : 'Access password cleared — this machine is open again');
            setNewAccessPassword('');
            await reloadConfig({ drafts: false });
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setAccessSaving(false);
        }
    };

    // Starred cards (config.workflows.favorites, per machine). Shown at once,
    // then replaced by the list the server answers; put back on a refusal.
    const [favorites, setFavorites] = useState(null);
    const favoriteList = favorites ?? config?.workflows?.favorites ?? [];
    const toggleFavorite = async (workflowId) => {
        const before = favoriteList;
        const favorite = !before.includes(workflowId);
        setFavorites(favorite ? [...before, workflowId] : before.filter(id => id !== workflowId));
        try {
            const res = await fetch(`${SERVER_URL}/admin/favorites`, {
                method: 'PUT', headers: adminHeaders(),
                body: JSON.stringify({ workflowId, favorite })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not save the favourite');
            setFavorites(data.favorites || []);
        } catch (e) {
            setFavorites(before);
            showToast(e.message, 'err');
        }
    };

    // `also`: the other ticked cards, served with this one on its ComfyUI.
    const activate = async (workflowId, also = []) => {
        const id = workflowId || pickedWorkflow?.id;
        if (!id) return;
        // A switch while serving closes the main lane, and the job on it.
        const main = lanes.find(l => l.primary);
        const cut = main && !lanes.some(l => l.workflowId === id) ? stoppedJobsLine([main]) : '';
        if ((cut || (batchJobs && main)) && !window.confirm(`${cut}${batchLine}Switch?`)) return;
        setActivatingId(id);
        // The student page opens in its own tab; this one stays the admin
        // panel. Reserved now, inside the click, or a popup blocker eats it.
        const studentTab = reserveStudentTab(id);
        try {
            const res = await fetch(`${SERVER_URL}/admin/activate-workflow`, {
                method: 'POST', headers: adminHeaders(),
                // What this page believes: if the machine serves and the page has not heard, the server says so.
                body: JSON.stringify({ workflowId: id, also, from: lanes.length ? 'serving' : 'idle' })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to activate');
            if (data.live) {
                // Already serving: the server switched the main lane in place —
                // no restart, the other lanes untouched, the panel stays here.
                showToast(`Switching to “${id}” — no restart; the lanes card updates when it is ready.`);
                studentTab.send();
                setActivatingId(null);
                refreshLanes();
                setTimeout(refreshLanes, 4000);
                setTimeout(() => { refreshLanes(); reloadConfig({ drafts: false }); }, 12000);
                return;
            }
            showToast(studentTab.blocked
                ? `Activating “${id}” — the browser blocked the student tab; use “Student page” once it is serving.`
                : `Activating “${id}” — the student page opens in its own tab when the server is ready…`);
            // The server exits and nodemon restarts it in student mode. Wait
            // for that, then send the student tab there and reload this panel
            // in place (its state is the admin-mode server's).
            const outcome = await waitForStudentMode();
            if (outcome === 'student') studentTab.send();
            else studentTab.fail(outcome === 'admin'
                ? 'the server came back in admin mode'
                : 'the server did not answer within six minutes');
            window.location.reload();
        } catch (e) {
            studentTab.release();
            showToast(e.message, 'err');
            setActivatingId(null);
            refreshLanes();
        }
    };

    const emergencyStop = async () => {
        setEmergencyStopping(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/emergency-stop`, {
                method: 'POST', headers: adminHeaders()
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Emergency stop failed');
            const parts = [];
            if (data.cancelledScheduled) parts.push(`${data.cancelledScheduled} scheduled cancelled`);
            if (data.failedInFlight) parts.push(`${data.failedInFlight} in-flight failed`);
            if (data.killedComfy) parts.push('ComfyUI killed');
            showToast(`Emergency stop: ${parts.join(', ') || 'no active jobs'} — restarting in admin mode…`);
            setTimeout(() => window.location.reload(), 2500);
        } catch (e) {
            showToast(e.message, 'err');
            setEmergencyStopping(false);
            setShowEmergencyConfirm(false);
        }
    };

    const cleanupOutputs = async () => {
        setCleaningOutputs(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/cleanup-outputs`, {
                method: 'POST', headers: adminHeaders()
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Cleanup failed');
            const errs = data.errors?.length ? `, ${data.errors.length} error(s)` : '';
            const skipped = (data.skippedInFlight ? `, ${data.skippedInFlight} in-flight skipped` : '')
                + (data.keptForWaiting ? `, ${data.keptForWaiting} kept because a waiting job uses them` : '');
            showToast(`Cleaned ${data.filesDeleted} file(s) across ${data.jobsCleared} job(s)${skipped}${errs}`);
            setShowCleanupConfirm(false);
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setCleaningOutputs(false);
        }
    };

    const clearHistory = async () => {
        setClearingHistory(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/clear-history`, {
                method: 'POST', headers: adminHeaders()
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Clear history failed');
            const files = data.filesDeleted ? `, ${data.filesDeleted} file(s) removed` : '';
            const errs = data.errors?.length ? `, ${data.errors.length} error(s)` : '';
            showToast(`Deleted ${data.jobsDeleted} job record(s)${files}${errs}`);
            setShowClearHistoryConfirm(false);
        } catch (e) {
            showToast(e.message, 'err');
        } finally {
            setClearingHistory(false);
        }
    };

    // Stop serving the active workflow: flip the server back to admin mode (so
    // students can no longer book) and restart. Surfaced both as the header
    // button and as a per-card "Stop serving" button on the serving workflow.
    // ---- Lanes --------------------------------------------------------------
    // The machine can serve several workflows at once, each on its own ComfyUI.
    // Unlike "Activate & serve", adding one does NOT restart the server, so
    // students already booking are not interrupted.
    const refreshLanes = React.useCallback(async () => {
        try {
            const res = await fetch(`${SERVER_URL}/admin/lanes`, { headers: adminHeaders() });
            if (!res.ok) return;
            const data = await res.json();
            setLanes(data.lanes || []);
            setLaneFit(data.fit || {});
            setBatchJobs(data.batchJobs || 0);
            setLaneCard(data.card || null);
            setComfyRestarts(data.restarts || null);
        } catch { /* the panel still works without lane info */ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        refreshLanes();
        // A lane's ComfyUI takes a while to come up, and one may be generating —
        // keep the cards and the VRAM verdicts current while the panel is open.
        const t = setInterval(refreshLanes, 5000);
        return () => clearInterval(t);
    }, [refreshLanes]);

    // The mode is read when the panel opens and after this tab's own actions;
    // the lanes every 5 s. Serving that starts or stops elsewhere (another tab,
    // the Discovery app, a boot that resumes serving) showed up as a lane while
    // this tab still said admin mode, so the header buttons and the Running
    // card's "Stop serving" never appeared (owner, 2026-11-10). When the two
    // disagree, read the config again. It cannot loop: a reload that brings
    // back the same mode changes neither value.
    const servingByLanes = lanes.length > 0;
    const servingByMode = config?.mode === 'student';
    useEffect(() => {
        if (config && servingByLanes !== servingByMode) { reloadConfig({ drafts: false }); reloadComfyStatus(); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [servingByLanes, servingByMode]);

    // The machine's network addresses, for the students' links on the Running
    // card: the ComfyUI status lists http://<LAN IP>:<port> for every network
    // interface (routes/admin.js lanUrls), the same addresses Discovery reports.
    const lanIps = React.useMemo(() => [...new Set((comfyStatus?.urls || []).map(u => {
        try { return new URL(u).hostname; } catch { return null; }
    }).filter(Boolean))], [comfyStatus]);

    const serveAlongside = async (workflowId) => {
        setServeAlongsideId(workflowId);
        const studentTab = reserveStudentTab(workflowId);
        showToast('Starting a second ComfyUI for this workflow — this takes a minute…');
        try {
            const res = await fetch(`${SERVER_URL}/admin/lanes`, {
                method: 'POST', headers: adminHeaders(),
                body: JSON.stringify({ workflowId })
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || 'Could not start the lane');
            showToast(`Now serving “${body.lane?.name || workflowId}” in parallel on port ${body.lane?.port}.`);
            studentTab.send();
        } catch (e) {
            studentTab.release();
            showToast(e.message, 'err');
        } finally {
            setServeAlongsideId(null);
            refreshLanes();
        }
    };

    // The ticked light cards, with one button. Nothing served yet: the first one starts
    // serving and the server opens the rest. Else each joins the machine in turn; the
    // first may start a ComfyUI, the others go on it at once.
    const serveTicked = async (ids) => {
        if (!lanes.length) return activate(ids[0], ids.slice(1));
        setServingTicked(true);
        const studentTab = reserveStudentTab(ids[0]);
        showToast(`Serving ${ids.length} card${ids.length === 1 ? '' : 's'}: the first one can take a minute…`);
        let served = 0;
        try {
            // One refused card does not stop the others, and is tried once more when they are
            // open: a card nobody measured can join them, and cannot be the first.
            let left = ids, why = '';
            for (let round = 0; left.length && round < 2 && (round === 0 || served); round++) {
                const refused = [];
                for (const workflowId of left) {
                    const res = await fetch(`${SERVER_URL}/admin/lanes`, {
                        method: 'POST', headers: adminHeaders(), body: JSON.stringify({ workflowId })
                    });
                    const body = await res.json().catch(() => ({}));
                    if (res.ok) served++;
                    else { refused.push(workflowId); why = body.error || `Could not serve “${workflowId}”`; }
                }
                left = refused;
            }
            if (left.length) throw new Error(why);
            showToast(`${served} more card${served === 1 ? ' is' : 's are'} served.`);
        } catch (e) {
            showToast(`${served} of ${ids.length} served. ${e.message}`, 'err');
        } finally {
            if (served) studentTab.send(); else studentTab.release();
            setServingTicked(false);
            refreshLanes();
        }
    };

    // Every card of a shared ComfyUI at once.
    const closeLanes = async (ids) => {
        const running = stoppedJobsLine(lanes.filter(l => ids.includes(l.workflowId)));
        if (!window.confirm(`${running}Stop serving these ${ids.length} cards?`)) return;
        try {
            for (const id of ids) {
                setClosingLaneId(id);
                const res = await fetch(`${SERVER_URL}/admin/lanes/${encodeURIComponent(id)}`, { method: 'DELETE', headers: adminHeaders() });
                if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not stop the lane');
            }
            showToast(`${ids.length} cards are no longer served.`);
            reloadConfig({ drafts: false });
        } catch (e) { showToast(e.message, 'err'); }
        finally { setClosingLaneId(null); refreshLanes(); }
    };

    const closeLane = async (workflowId) => {
        const running = stoppedJobsLine(lanes.filter(l => l.workflowId === workflowId));
        if (running && !window.confirm(`${running}Close this lane?`)) return;
        setClosingLaneId(workflowId);
        try {
            const res = await fetch(`${SERVER_URL}/admin/lanes/${encodeURIComponent(workflowId)}`, {
                method: 'DELETE', headers: adminHeaders()
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not stop the lane');
            showToast(data.main && data.main !== workflowId
                ? `Lane stopped — its VRAM is free again. “${data.main}” is now the main workflow.`
                : 'Lane stopped — its VRAM is free again.');
            reloadConfig({ drafts: false });
        } catch (e) { showToast(e.message, 'err'); }
        finally { setClosingLaneId(null); refreshLanes(); }
    };

    const resetToAdmin = async () => {
        const running = stoppedJobsLine(lanes);
        if ((running || batchJobs) && !window.confirm(`${running}${batchLine}Stop serving?`)) return;
        setDeactivating(true);
        try {
            const res = await fetch(`${SERVER_URL}/admin/reset-to-admin`, {
                method: 'POST', headers: adminHeaders()
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Failed');
            showToast('Stopped serving — switching to admin mode…');
            setTimeout(() => window.location.reload(), 2000);
        } catch (e) { showToast(e.message, 'err'); setDeactivating(false); }
    };

    const calibrateWorkflow = async (id) => {
        setCalibratingIds(prev => new Set(prev).add(id));
        try {
            const res = await fetch(`${SERVER_URL}/workflows/${id}/calibrate`, {
                method: 'POST', headers: adminHeaders()
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Calibration failed');
            const r = data.runtime || {};
            const cold = r.coldDurationSec ?? null;
            showToast(`Calibrated "${id}": ~${r.estimatedDurationSec}s generation${cold ? ` · first run ~${cold}s (incl. ~${r.modelLoadSec}s model load)` : ''}${r.pickedInputs?.length ? ` · measured on ${r.pickedInputs.map(i => i.file).join(', ')}, which ComfyQ picked` : ''}`);
            setRefreshKey(k => k + 1);
        } catch (err) {
            showToast(err.message, 'err');
        } finally {
            setCalibratingIds(prev => { const next = new Set(prev); next.delete(id); return next; });
        }
    };

    // Clear a workflow's experimental flag once the admin has tested it by hand.
    // The server rewrites the key in meta.json, so the sign-off is committed with
    // the bundle rather than kept as a per-machine override.
    const validateWorkflow = async (id) => {
        setValidatingId(id);
        try {
            const res = await fetch(`${SERVER_URL}/admin/workflows/${id}/experimental`, {
                method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ experimental: false })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Validation failed');
            showToast(`"${id}" validated — no longer experimental`);
            setRefreshKey(k => k + 1);
        } catch (err) {
            showToast(err.message, 'err');
        } finally {
            setValidatingId(null);
            setConfirmValidateId(null);
        }
    };

    const deleteWorkflow = async (id) => {
        try {
            const { res, data: body } = await diagFetch('library', `delete ${id}`, `${SERVER_URL}/admin/workflows/${id}`, {
                method: 'DELETE', headers: adminHeaders()
            });
            const data = body || {};
            if (!res.ok) throw new Error(data.error || 'Delete failed');
            const extra = [
                data.modelsRecorded ? `${data.modelsRecorded} model name(s) noted for pruning` : null,
                data.examples ? `${data.examples} example job(s) removed` : null,
                data.sweepRows ? 'its sweep row dropped' : null,
                data.stagedRemoved?.length ? `${data.stagedRemoved.length} copy(ies) left by "Open in ComfyUI" removed` : null,
                // An edited copy is somebody's work, so it stays — and its models stay
                // protected, which is worth saying before they go looking for them.
                data.stagedKept?.length ? `kept ${data.stagedKept.length} copy you edited in ComfyUI (${data.stagedKept.map(f => f.split(/[\\/]/).pop()).join(', ')}) — its models stay in use until you delete it` : null,
            ].filter(Boolean).join(' · ');
            showToast(`Workflow "${id}" deleted${extra ? ` — ${extra}` : ''}. Its models are offered under Maintenance → Prune.`);
            bumpMaintenance();
            setRefreshKey(k => k + 1);
            setPickedWorkflow(prev => (prev?.id === id ? null : prev));
        } catch (err) {
            showToast(err.message, 'err');
        } finally {
            setDeletingWorkflowId(null);
        }
    };

    const uploadWorkflow = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploading(true);
        try {
            const fd = new FormData();
            fd.append('workflow', file);
            const headers = {};
            if (adminPassword) headers['X-Admin-Password'] = adminPassword;
            const res = await fetch(`${SERVER_URL}/admin/upload-workflow`, {
                method: 'POST', headers, body: fd
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Upload failed');
            showToast(`Workflow "${data.id}" registered (${data.parameterCount} parameters detected)`);
            setRefreshKey(k => k + 1);   // the card is there, whatever becomes of its editor
            setEditingWorkflowId(data.id);
        } catch (err) { showToast(err.message, 'err'); }
        finally { setUploading(false); e.target.value = ''; }
    };

    if (loading) {
        return (
            <div className="h-screen w-full bg-background flex items-center justify-center">
                <RefreshCw className="w-6 h-6 text-primary animate-spin" />
            </div>
        );
    }

    // Every section below reads `config`, so without it there is nothing to
    // show yet; the effect above keeps asking.
    if (!config) {
        return (
            <div className="h-screen w-full bg-background flex flex-col items-center justify-center gap-3 p-6 text-center">
                <RefreshCw className="w-6 h-6 text-primary animate-spin" />
                <p className="text-foreground font-medium">Waiting for the ComfyQ server…</p>
                <p className="text-sm text-muted max-w-md">
                    It is not answering yet. A machine that resumes serving starts ComfyUI first, which can take a minute or two.
                    This page will open by itself as soon as the server is up.
                </p>
            </div>
        );
    }

    const pathsConfigured = !!(config?.comfy_ui?.root_path && config?.comfy_ui?.python_executable);
    const currentDrive = (pathDraft.root_path || '').match(/^([A-Za-z]):/)?.[1]?.toUpperCase() || '';
    // Always include the currently-configured drive even if it isn't mounted now.
    const driveOptions = Array.from(new Set([currentDrive, ...drives].filter(Boolean)));

    return (
        <div className="min-h-screen bg-background text-foreground p-4 sm:p-8 space-y-6">
            {lastServeError && config.mode !== 'student' && (
                <div className="flex items-start gap-3 rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm">
                    <AlertTriangle size={18} className="text-danger shrink-0 mt-0.5" />
                    <div>
                        <p className="font-semibold">ComfyQ could not start serving</p>
                        <p className="text-muted mt-1">{lastServeError}</p>
                    </div>
                </div>
            )}
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-surface border border-border rounded-xl flex items-center justify-center">
                        <Settings className="w-5 h-5 text-muted" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold tracking-tight">ComfyQ Admin</h1>
                        <p className="text-xs text-muted">Server is in <Badge variant={config.mode === 'student' ? 'success' : 'warning'}>{config.mode}</Badge> mode</p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <ThemeToggle />
                    {config.mode === 'student' && (
                        <Button variant="ghost" icon={GraduationCap}
                            title="Open the student page in its own tab (the same one serving opens), and keep this panel"
                            onClick={() => window.open(studentUrl(config.workflows.activeWorkflowId), STUDENT_TAB)}>Student page</Button>
                    )}
                    {config.mode === 'student' && (
                        <Button variant="secondary" onClick={resetToAdmin} icon={Power}>Reset to admin</Button>
                    )}
                    {config.mode === 'student' && (
                        <Button variant="danger" onClick={() => setShowEmergencyConfirm(true)} icon={OctagonAlert}>
                            Stop &amp; kill all
                        </Button>
                    )}
                </div>
            </header>

            {/* One tab at a time. The page had grown to ten stacked cards, which
                buried the workflow library under server administration. */}
            <nav className="flex items-center gap-1 flex-wrap border-b border-border">
                {ADMIN_TABS.map(t => {
                    const Icon = t.icon;
                    const on = tab === t.key;
                    return (
                        <button key={t.key} type="button" onClick={() => selectTab(t.key)}
                            className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-medium border-b-2 transition-colors
                                ${on ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-foreground'}`}>
                            <Icon size={15} />{t.label}
                        </button>
                    );
                })}
            </nav>


            {toast && (
                <div role={toast.kind === 'err' ? 'alert' : 'status'} className="fixed top-4 right-4 z-50 max-w-[min(36rem,calc(100%-2rem))] rounded-lg bg-surface shadow-lg">
                    <div className={`px-4 py-2 rounded-lg flex items-center gap-2 ${toast.kind === 'err' ? 'bg-danger/20 text-danger border border-danger/30' : 'bg-primary/20 text-primary border border-primary/30'}`}>
                        {toast.kind === 'err' ? <AlertTriangle size={16} className="flex-shrink-0" /> : <CheckCircle2 size={16} className="flex-shrink-0" />}
                        {toast.msg}
                    </div>
                </div>
            )}

            {hasAdminPassword && (
                <Card className={passwordValid ? 'border-success/40' : 'border-warning/30'}>
                    <div className={`flex items-center gap-2 mb-2 ${passwordValid ? 'text-success' : 'text-warning'}`}>
                        {passwordValid ? <CheckCircle2 size={16} /> : <KeyRound size={16} />}
                        <span className="font-medium">
                            {passwordValid ? 'Admin password verified' : 'Admin password is set'}
                        </span>
                    </div>
                    <p className="text-xs text-muted mb-3">
                        {passwordValid
                            ? 'You can perform destructive actions below.'
                            : passwordNote || 'Provide the password to make changes below.'}
                    </p>
                    <input
                        type="password"
                        aria-label="Admin password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="Admin password"
                        className={`w-full bg-background border rounded-lg p-2.5 text-white transition-colors ${passwordValid ? 'border-success/50 focus:border-success' : 'border-border'}`}
                    />
                </Card>
            )}






            {tab === 'workflows' && (
                <>
                    <RunningWorkflows
                        lanes={lanes}
                        card={laneCard}
                        serving={config.mode === 'student'}
                        onCloseLane={closeLane}
                        onCloseLanes={closeLanes}
                        closingLaneId={closingLaneId}
                        onDeactivate={resetToAdmin}
                        deactivating={deactivating}
                        lanAccess={!!config.comfy_ui?.lan_access}
                        restarts={comfyRestarts}
                        lanIps={lanIps}
                    />
                <Card>
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-lg font-semibold">Workflow library</h2>
                        {config.workflows.activeWorkflowId && (
                            <Badge variant="primary">Active: {config.workflows.activeWorkflowId}</Badge>
                        )}
                    </div>
                    <WorkflowSelector
                        refreshKey={refreshKey}
                        headers={adminHeaders()}
                        nodePackGaps={nodePackGaps}
                        selectedWorkflowId={pickedWorkflow?.id || config.workflows.activeWorkflowId}
                        activeWorkflowId={config.workflows.activeWorkflowId}
                        onSelect={(w) => setPickedWorkflow(w)}
                        onEdit={(id) => setEditingWorkflowId(id)}
                        onDelete={(id) => setDeletingWorkflowId(id)}
                        onCalibrate={(id) => calibrateWorkflow(id)}
                        calibratingIds={calibratingIds}
                        onOpenInComfy={openInComfy}
                        openingComfyId={openingComfyId}
                        onActivate={(id) => activate(id)}
                        activatingId={activatingId}
                        canActivate={pathsConfigured}
                        onDeactivate={resetToAdmin}
                        deactivating={deactivating}
                        serving={config.mode === 'student'}
                        onValidate={(id) => setConfirmValidateId(id)}
                        validatingId={validatingId}
                        lanes={lanes}
                        laneFit={laneFit}
                        onServeAlongside={serveAlongside}
                        serveAlongsideId={serveAlongsideId}
                        onServeTicked={serveTicked}
                        servingTicked={servingTicked}
                        onCloseLane={closeLane}
                        closingLaneId={closingLaneId}
                        onSweepRunning={setSweepRunning}
                        favorites={favoriteList}
                        onToggleFavorite={toggleFavorite}
                    />
                    <div className="mt-6 flex items-center justify-end gap-2 flex-wrap">
                        {pickedWorkflow && <span className="text-xs text-muted mr-auto">Selected: <code>{pickedWorkflow.id}</code></span>}
                        <Button variant="secondary" icon={Pencil}
                            disabled={!pickedWorkflow}
                            onClick={() => pickedWorkflow && setEditingWorkflowId(pickedWorkflow.id)}>
                            Edit metadata
                        </Button>
                        <Button variant="primary" icon={Power}
                            disabled={!pickedWorkflow || activatingId !== null || !pathsConfigured || sweepRunning}
                            title={sweepRunning
                                ? 'A library sweep is running, and activating restarts the server, which would stop it mid-bundle. Stop the sweep from its card under Maintenance, or wait for it to finish.'
                                : undefined}
                            onClick={() => activate(pickedWorkflow?.id)}>
                            {activatingId !== null ? 'Activating…' : 'Activate & start student mode'}
                        </Button>
                    </div>
                </Card>
                <Card>
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-lg font-semibold flex items-center gap-2"><Upload size={18} /> Add Workflow</h2>
                    </div>
                    <p className="text-sm text-muted mb-3">
                        Upload a ComfyUI workflow saved in <strong className="text-white">API Format</strong>
                        (File → Export (API); older ComfyUI menus: Settings → Dev mode, then "Save (API Format)"). v2 does not auto-convert standard saves.
                    </p>
                    <label className="block">
                        <input type="file" accept=".json,application/json" onChange={uploadWorkflow}
                            disabled={uploading}
                            className="block w-full text-sm text-muted file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-primary/10 file:text-primary hover:file:bg-primary/20" />
                    </label>
                </Card>
                </>
            )}

            {/* Batches have their own tab (the owner, 2026-11-09): a batch is a
                piece of work of its own, not a step in picking a workflow. */}
            {tab === 'batches' && (
                <>
                <Card>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            <Table2 size={18} /> Batch editor
                        </h2>
                    </div>
                    <p className="text-xs text-muted mb-3">
                        Make a batch here, or open a .csv to change it: one row per job, each with its card, prompt,
                        inputs and settings. An input can be a file from the assets folder, every file of a folder,
                        or the result of another row that has not run yet; that row then runs first. Every change is
                        checked as you go, and Export gives back the .csv. The test suite is a table too: Open the test
                        suite edits it, saves it back and runs it, with nothing to load.
                    </p>
                    <BatchEditor adminPassword={passwordValid ? adminPassword : ''} notify={showToast} />
                </Card>
                <Card>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            <Clapperboard size={18} /> Upload a batch, and its progress
                        </h2>
                        <Badge variant={config?.mode === 'student' ? 'success' : 'default'}>
                            {config?.mode === 'student' ? 'Serving' : 'Idle'}
                        </Badge>
                    </div>
                    <p className="text-xs text-muted mb-3">
                        Upload a table (.csv, one job per row) and queue every job it describes. Jobs run
                        one at a time, each after the rows whose results it uses, in the order that loads
                        models the fewest times (or as written, under Order); the batch waits behind jobs
                        students have already booked. A markdown storyboard
                        still works too, and is experimental. Queueing starts the machine if it is idle.
                    </p>
                    <StoryboardUpload
                        adminPassword={passwordValid ? adminPassword : ''}
                        serving={config?.mode === 'student'}
                        notify={showToast}
                    />
                </Card>
                </>
            )}
            {tab === 'server' && (
                <>
                <Card>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            {hasAccessPassword ? <Lock size={18} /> : <LockOpen size={18} />} Student access
                        </h2>
                        <Badge variant={hasAccessPassword ? 'success' : 'default'}>
                            {hasAccessPassword ? 'Password required' : 'Open to everyone'}
                        </Badge>
                    </div>
                    <p className="text-xs text-muted mb-3">
                        {hasAccessPassword
                            ? 'Students must enter this password before they can connect to this machine and book jobs. Type a new one to change it, or clear it to reopen the machine.'
                            : 'Anyone on the network can use this machine. Set a password to reserve it for one group — they will be asked for it when they open the student page.'}
                    </p>
                    <div className="flex items-center gap-2">
                        <input type="password" value={newAccessPassword} aria-label="Access password for students"
                            onChange={(e) => setNewAccessPassword(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && newAccessPassword) saveAccessPassword(); }}
                            placeholder={hasAccessPassword ? 'New access password' : 'Access password for students'}
                            className="flex-1 bg-background border border-border rounded-lg p-2.5 text-white" />
                        <Button variant="primary" onClick={() => saveAccessPassword()}
                            disabled={accessSaving || !newAccessPassword}>
                            {accessSaving ? 'Saving…' : hasAccessPassword ? 'Change' : 'Lock machine'}
                        </Button>
                        {hasAccessPassword && (
                            <Button variant="secondary" icon={LockOpen} onClick={() => saveAccessPassword('')}
                                disabled={accessSaving}>
                                Remove
                            </Button>
                        )}
                    </div>
                    {hasAccessPassword && (
                        <p className="text-[11px] text-muted mt-2">
                            Changing or removing the password disconnects anyone already connected with the old one.
                        </p>
                    )}
                    <label className="flex items-start gap-2.5 cursor-pointer mt-4 pt-3 border-t border-border">
                        <input
                            type="checkbox"
                            checked={config?.server?.park_idle_tabs === true}
                            onChange={(e) => toggleParkIdleTabs(e.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                        />
                        <span className="text-sm text-white">
                            Pause idle student tabs
                            <span className="block text-xs text-muted">
                                A student tab with nothing of its own queued pauses after 5 idle minutes ("Tab paused",
                                with a Resume button), to save the server's work when many tabs stay open. Off by default;
                                applies to open tabs straight away.
                            </span>
                        </span>
                    </label>
                </Card>
                <Card>
                    <h2 className="text-lg font-semibold flex items-center gap-2 mb-3"><KeyRound size={18} /> Admin password</h2>
                    <p className="text-xs text-muted mb-3">
                        {hasAdminPassword
                            ? 'A password is set. Enter the current password above, then enter a new one (or leave blank to disable).'
                            : 'No password set yet. Anyone with access to /admin can change settings. Set one to gate destructive actions.'}
                    </p>
                    <div className="flex items-center gap-2">
                        <input type="password" value={newAdminPassword} aria-label="New admin password"
                            onChange={(e) => setNewAdminPassword(e.target.value)}
                            placeholder="New admin password (blank to clear)"
                            className="flex-1 bg-background border border-border rounded-lg p-2.5 text-white" />
                        <Button variant="primary" onClick={setPassword} disabled={pwSaving}>
                            {pwSaving ? 'Saving…' : 'Save'}
                        </Button>
                    </div>
                </Card>
                <Card>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2"><Globe size={18} /> Network presence</h2>
                        {(config?.federation?.enabled !== false)
                            ? <Badge variant="success">Visible</Badge>
                            : <Badge variant="warning">Hidden</Badge>}
                    </div>
                    <p className="text-sm text-muted mb-3">
                        When on, this machine broadcasts a small status update on the LAN every ~{config?.federation?.intervalSec || 5}&nbsp;s so the
                        <strong className="text-white"> ComfyQ Discovery</strong> app can list it (name, GPU/RAM, IP, status,
                        active workflow, planned jobs) alongside the other rigs. Turn off to hide this machine from the network.
                    </p>

                    {/* Machine name — what identifies this rig in Discovery, so an
                        admin can tell at a glance which machine runs which workflow. */}
                    <div className="mb-4 p-3 rounded-xl bg-surface border border-border space-y-2">
                        <label className="text-[10px] uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5">
                            <HardDrive size={12} /> This machine is called
                        </label>
                        <div className="flex flex-wrap gap-2">
                            <input
                                type="text"
                                aria-label="This machine is called"
                                value={machineName}
                                onChange={(e) => setMachineName(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') saveMachineName(machineName); }}
                                placeholder={config?.instance?.hostname || 'Computer name'}
                                maxLength={64}
                                className="flex-1 min-w-[12rem] px-3 py-2 rounded-lg bg-background border border-border text-sm text-foreground focus:outline-none focus:border-primary"
                            />
                            <Button variant="primary" icon={Save} onClick={() => saveMachineName(machineName)} disabled={savingName}>
                                {savingName ? 'Saving…' : 'Save name'}
                            </Button>
                            {config?.instance?.nameCustom && (
                                <Button variant="secondary" icon={RotateCcw} onClick={() => saveMachineName('')} disabled={savingName}
                                    title="Go back to following this computer's name">
                                    Use computer name
                                </Button>
                            )}
                        </div>
                        <p className="text-xs text-muted">
                            {config?.instance?.nameCustom
                                ? <>Custom name — it stays put. This computer is <code className="text-foreground">{config?.instance?.hostname}</code>.</>
                                : <>Following this computer's name (<code className="text-foreground">{config?.instance?.hostname}</code>). Give it a room label like <em>Poste&nbsp;3</em> to make it obvious in Discovery.</>}
                        </p>
                    </div>
                    <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={config?.federation?.enabled !== false}
                            onChange={(e) => toggleFederation(e.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                        />
                        <span className="text-sm text-white">
                            Show this machine on the network
                            <span className="block text-xs text-muted">
                                Takes effect immediately — no restart. Read-only broadcast (status only); it never lets
                                another machine control this one.
                            </span>
                        </span>
                    </label>
                </Card>
                <Card>
                    <h2 className="text-lg font-semibold flex items-center gap-2 mb-3"><Eraser size={18} /> Cleanup</h2>
                    <p className="text-xs text-muted mb-3">
                        Delete every output file referenced by completed jobs and clear the outputs from each job record.
                        Job history (prompts, timestamps, users) is preserved — only the rendered images / videos are removed from disk.
                    </p>
                    <div className="flex justify-end">
                        <Button variant="danger" icon={Eraser} onClick={() => setShowCleanupConfirm(true)}>
                            Clean all outputs
                        </Button>
                    </div>
                </Card>
                <Card>
                    <h2 className="text-lg font-semibold flex items-center gap-2 mb-3"><History size={18} /> Clear job history</h2>
                    <p className="text-xs text-muted mb-3">
                        Permanently delete all finished job records (completed, failed, cancelled) and their event logs, plus any output files they reference.
                        Scheduled and in-flight jobs are kept so a running queue isn't interrupted.
                    </p>
                    <div className="flex justify-end">
                        <Button variant="danger" icon={Trash2} onClick={() => setShowClearHistoryConfirm(true)}>
                            Clear all history
                        </Button>
                    </div>
                </Card>
                </>
            )}

            {tab === 'comfyui' && (
                <>
                <Card>
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-lg font-semibold flex items-center gap-2"><Settings size={18} /> ComfyUI Settings</h2>
                        {pathsConfigured && <Badge variant="success">Configured</Badge>}
                    </div>
                    {driveOptions.length > 0 && (
                        <div className="mb-4 flex items-center gap-2 flex-wrap rounded-lg border border-border bg-surface/40 p-3">
                            <HardDrive size={16} className="text-primary shrink-0" />
                            <span className="text-sm font-medium">Drive letter</span>
                            <select
                                aria-label="Drive letter"
                                value={currentDrive}
                                onChange={(e) => applyDriveLetter(e.target.value)}
                                className="bg-background border border-border rounded-md px-2 py-1.5 text-sm text-white"
                            >
                                {driveOptions.map(d => <option key={d} value={d}>{d}:\</option>)}
                            </select>
                            <span className="text-xs text-muted">Swaps the drive on every absolute path below at once — handy when this machine cloned the drive to a different letter.</span>
                        </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <Field label="ComfyUI root path" value={pathDraft.root_path || ''}
                            onChange={v => setPathDraft({ ...pathDraft, root_path: v })}
                            placeholder="C:\\Apps\\AI\\ComfyUI_portable\\ComfyUI" />
                        <Field label="Python executable" value={pathDraft.python_executable || ''}
                            onChange={v => setPathDraft({ ...pathDraft, python_executable: v })}
                            placeholder="../python_embeded/python.exe">
                            <div className="flex gap-1 mt-1">
                                {PRESET_PYTHON_HINTS.map(p => (
                                    <button key={p.value} type="button"
                                        onClick={() => setPathDraft({ ...pathDraft, python_executable: p.value })}
                                        className="text-[10px] px-2 py-0.5 bg-surface border border-border rounded hover:border-primary/50 text-muted">
                                        {p.label}
                                    </button>
                                ))}
                            </div>
                        </Field>
                        <Field label="Output directory" value={pathDraft.output_dir || ''}
                            onChange={v => setPathDraft({ ...pathDraft, output_dir: v })}
                            placeholder="output" />
                        <Field label="VRAM budget (GB)" type="number" value={pathDraft.vramBudgetGb || 24}
                            onChange={v => setPathDraft({ ...pathDraft, vramBudgetGb: parseFloat(v) })} />
                        <Field label="ComfyUI API host" value={pathDraft.api_host || '127.0.0.1'}
                            onChange={v => setPathDraft({ ...pathDraft, api_host: v })} />
                        <div className="space-y-1.5 sm:col-span-2">
                            <label className="text-xs uppercase tracking-wider text-muted font-semibold">Assets directory (your own pictures, films and sounds)</label>
                            <input
                                type="text"
                                aria-label="Assets directory"
                                value={pathDraft.assets_dir || ''}
                                onChange={(e) => setPathDraft({ ...pathDraft, assets_dir: e.target.value })}
                                placeholder="G:\\_assets"
                                className="w-full bg-background border border-border rounded-lg p-2.5 text-white font-mono text-sm"
                            />
                            <p className="text-[11px] text-muted">
                                The folder batches and the showcase take their files from. Update this if the drive letter changes (e.g. <code>D:\_assets</code> → <code>G:\_assets</code>). You can leave it blank: the library's cards are measured on files that come with ComfyQ, and only a card you added without naming a file takes one from here. Use <strong>Check paths</strong> to confirm the folder exists and has media.
                            </p>
                        </div>

                        {/* ★ A credential, so it goes through its own adminGate'd route
                            and is never read back — the server reports only whether one is
                            set. Eight of this library's model links answer 401 without one
                            (FLUX.2, LTX-2.5). ★★ It has its own Save button AND is saved by
                            "Save settings": it used to be only the former, and a field
                            sitting among this card's fields while not being saved by this
                            card's button is a control whose behaviour contradicts its
                            appearance. The token was typed, Save settings was pressed, and
                            nothing was stored. */}
                        <div className="space-y-1.5 sm:col-span-2">
                            <label className="text-xs uppercase tracking-wider text-muted font-semibold flex items-center gap-2">
                                <KeyRound size={13} /> HuggingFace access token
                                {hasHfToken
                                    ? <Badge variant="success">set</Badge>
                                    : <Badge variant="default">not set</Badge>}
                            </label>
                            <div className="flex gap-2">
                                <input
                                    type="password"
                                    aria-label="HuggingFace access token"
                                    value={hfTokenDraft}
                                    onChange={(e) => setHfTokenDraft(e.target.value)}
                                    placeholder={hasHfToken ? '•••••••• (a token is stored — type a new one to replace it)' : 'hf_…'}
                                    autoComplete="off"
                                    className="flex-1 bg-background border border-border rounded-lg p-2.5 text-white font-mono text-sm"
                                />
                                <Button variant="secondary" disabled={savingHfToken || !hfTokenDraft.trim()}
                                    onClick={() => saveHfToken(hfTokenDraft.trim())}>
                                    {savingHfToken ? 'Saving…' : 'Save token'}
                                </Button>
                                {hasHfToken && (
                                    <Button variant="ghost" disabled={savingHfToken}
                                        onClick={() => saveHfToken('')}>Clear</Button>
                                )}
                            </div>
                            <p className="text-[11px] text-muted">
                                Saved by <strong>Save token</strong> or by <strong>Save settings</strong> —
                                either works. It travels on its own route because it is a credential, not a
                                setting.{' '}
                                Needed only for <strong>gated</strong> repositories, and only for downloading
                                a model — nothing else uses it. Accept the licence on the model's
                                HuggingFace page first, then create a <strong>read</strong> token at{' '}
                                <LinkOut className="text-primary hover:underline"
                                    href="https://huggingface.co/settings/tokens">huggingface.co/settings/tokens</LinkOut>.
                                It is stored in this machine's <code>config.json</code>, is never sent back to
                                the browser, and is only ever sent to huggingface.co itself.
                            </p>
                        </div>
                    </div>
                    {pathChecks && (
                        <div className="mt-4 rounded-lg border border-border bg-surface/50 p-3 text-sm">
                            <div className={`mb-2 font-medium ${pathChecks.ok ? 'text-success' : 'text-danger'}`}>
                                {pathChecks.ok ? 'All checks passed' : 'Some checks failed'}
                            </div>
                            <ul className="space-y-1">
                                {pathChecks.checks.map((c, i) => (
                                    <li key={i} className="flex items-start gap-2">
                                        {c.ok
                                            ? <CheckCircle2 size={16} className="text-success mt-0.5 shrink-0" />
                                            : <XCircle size={16} className="text-danger mt-0.5 shrink-0" />}
                                        <div className="min-w-0">
                                            <div className="text-white">{c.label}</div>
                                            <div className="text-xs text-muted break-all">{c.detail}</div>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {optionChecks && (
                        <div className="mt-4 rounded-lg border border-border bg-surface/50 p-3 text-sm">
                            <div className={`mb-2 font-medium ${optionChecks.stale.length === 0 ? 'text-success' : 'text-danger'}`}>
                                {optionChecks.stale.length === 0
                                    ? `${optionChecks.checked} dropdown(s) match this ComfyUI`
                                    : `${optionChecks.stale.length} dropdown(s) don't match this ComfyUI`}
                            </div>
                            {optionChecks.stale.map((s, i) => (
                                <div key={i} className="mb-2 flex items-start gap-2">
                                    <XCircle size={16} className="text-danger mt-0.5 shrink-0" />
                                    <div className="min-w-0">
                                        <div className="text-white break-all">{s.workflowId} · {s.field}</div>
                                        {s.bogusOptions.length > 0 && (
                                            <div className="text-xs text-danger/90 break-words">
                                                not offered by {s.classType}: {s.bogusOptions.join(', ')}
                                            </div>
                                        )}
                                        {!s.defaultValid && (
                                            <div className="text-xs text-danger/90 break-words">
                                                its default {JSON.stringify(s.declaredDefault)} is not selectable
                                            </div>
                                        )}
                                        <div className="text-xs text-muted break-words">
                                            this node offers: {s.liveOptions.join(', ')}
                                        </div>
                                    </div>
                                </div>
                            ))}
                            {optionChecks.skipped.length > 0 && (
                                <p className="text-xs text-muted mt-1">
                                    {optionChecks.skipped.length} dropdown(s) could not be checked — their node
                                    doesn't publish a fixed list (a workflow-defined combo), so this is not a
                                    clean bill of health for them.
                                </p>
                            )}
                        </div>
                    )}
                    <div className="mt-4 flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" icon={ScanSearch} disabled={detecting} onClick={autodetectPaths}>
                            {detecting ? 'Detecting…' : 'Auto-detect'}
                        </Button>
                        <Button variant="ghost" icon={ListChecks} disabled={checkingOptions}
                            onClick={checkWorkflowOptions}>
                            {checkingOptions ? 'Checking…' : 'Check workflow options'}
                        </Button>
                        <Button variant="ghost" icon={RotateCcw} onClick={resetPathsToDefaults}>
                            Reset to defaults
                        </Button>
                        <Button variant="secondary" icon={ShieldCheck}
                            disabled={checkingPaths}
                            onClick={checkPaths}>
                            {checkingPaths ? 'Checking…' : 'Check paths'}
                        </Button>
                        <Button variant="primary" icon={Save} onClick={savePaths}>Save settings</Button>
                    </div>
                </Card>
                <Card>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2"><Server size={18} /> ComfyUI backend</h2>
                        {comfyStatus?.running
                            ? <Badge variant="success">
                                {comfyStatus.studentMode ? 'Running · active workflow'
                                    : comfyStatus.external ? 'Running · external'
                                    : comfyStatus.networkBound ? 'Running · network'
                                    : 'Running · localhost'}
                              </Badge>
                            : <Badge variant="warning">Stopped</Badge>}
                    </div>
                    <p className="text-sm text-muted mb-3">
                        Launch ComfyUI bound to the network (<code>0.0.0.0:{comfyStatus?.port || config?.comfy_ui?.api_port || 8188}</code>) so anyone on the LAN can open its native web UI and run classic workflows on this GPU — no ComfyQ needed. It stays up across calibrations and a later workflow activation attaches to it.
                    </p>

                    <label className="flex items-start gap-2.5 cursor-pointer mb-4">
                        <input
                            type="checkbox"
                            checked={config?.comfy_ui?.lan_access ?? false}
                            onChange={(e) => toggleLanAccess(e.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                        />
                        <span className="text-sm text-white">
                            Expose ComfyUI to the LAN
                            <span className="block text-xs text-muted">
                                Binds ComfyUI to <code>0.0.0.0</code> so people on the network can open its native web UI
                                (<code>http://&lt;this-machine&gt;:{config?.comfy_ui?.api_port || 8188}</code>) and run classic
                                workflows on this GPU. ComfyQ still connects over localhost. Saved immediately; the bind changes
                                when ComfyUI is started or restarted.
                            </span>
                        </span>
                    </label>

                    <div className="mb-4 rounded-lg border border-border bg-surface/40 p-3">
                        <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2 flex items-center gap-1.5">
                            <Gauge size={12} /> Startup options (apply on restart)
                        </div>
                        <label className="block mb-2.5">
                            <span className="text-sm text-white">ComfyUI port</span>
                            <input
                                key={config?.comfy_ui?.api_port}
                                type="number"
                                min={1024}
                                max={65535}
                                defaultValue={config?.comfy_ui?.api_port ?? 8188}
                                disabled={config?.mode === 'student'}
                                onBlur={(e) => saveComfyPort(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                className="mt-1 block w-28 rounded-lg border border-border bg-surface px-2 py-1 text-sm disabled:opacity-50"
                            />
                            <span className="block text-xs text-muted mt-1">
                                {config?.mode === 'student'
                                    ? 'Stop serving to change it.'
                                    : 'Change it when another program or another ComfyUI already uses this port. Extra lanes use the next 31 ports.'}
                            </span>
                        </label>
                        <label className="flex items-start gap-2.5 cursor-pointer mb-2.5">
                            <input
                                type="checkbox"
                                checked={config?.comfy_ui?.use_sage_attention ?? false}
                                onChange={(e) => togglePerfFlag('use_sage_attention', e.target.checked, 'SageAttention')}
                                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                            />
                            <span className="text-sm text-white">
                                SageAttention
                                <span className="block text-xs text-muted">
                                    Adds <code>--use-sage-attention</code>. Replaces the attention kernel for every
                                    workflow — the biggest wins are on video models. Needs the <code>sageattention</code>{' '}
                                    package installed in ComfyUI's Python; if it isn't, ComfyUI just falls back to its
                                    default kernel.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2.5 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={config?.comfy_ui?.fp16_accumulation ?? false}
                                onChange={(e) => togglePerfFlag('fp16_accumulation', e.target.checked, 'fp16 accumulation')}
                                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                            />
                            <span className="text-sm text-white">
                                fp16 accumulation
                                <span className="block text-xs text-muted">
                                    Adds <code>--fast fp16_accumulation</code>. Notable on RTX 40/50-series cards. Only this
                                    one optimisation is passed — never bare <code>--fast</code>, which turns on everything in
                                    ComfyUI's "untested, potentially quality-deteriorating" set.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2.5 cursor-pointer mt-2.5">
                            <input
                                type="checkbox"
                                checked={config?.comfy_ui?.reserve_vram ?? true}
                                onChange={(e) => togglePerfFlag('reserve_vram', e.target.checked, 'VRAM reserve')}
                                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                            />
                            <span className="text-sm text-white">
                                Keep VRAM free for Windows and the screens
                                <span className="block text-xs text-muted">
                                    Adds <code>--reserve-vram</code>. On by default. When this card also drives the
                                    screens, a job that fills it completely can stall the GPU; ComfyUI alone keeps only
                                    0.7 GB free on Windows. The heaviest video jobs run a little slower with it.
                                </span>
                            </span>
                        </label>
                        <div className="flex items-center gap-2 mt-1.5 ml-[26px]">
                            <input
                                type="number" min="0.5" max="8" step="0.5"
                                aria-label="GB of VRAM kept free"
                                key={config?.comfy_ui?.reserve_vram_gb ?? 1.5}
                                defaultValue={config?.comfy_ui?.reserve_vram_gb ?? 1.5}
                                disabled={config?.comfy_ui?.reserve_vram === false}
                                onBlur={(e) => saveReserveGb(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                className="w-20 rounded-lg border border-border bg-surface px-2 py-1 text-sm disabled:opacity-50"
                            />
                            <span className="text-xs text-muted">GB kept free</span>
                        </div>
                        <p className="text-[11px] text-muted mt-2.5">
                            The two speed-ups are global and off by default. If output quality or stability changes, turn
                            them off and restart to rule them out.
                        </p>
                    </div>

                    {comfyStatus?.studentMode ? (
                        <p className="text-xs text-muted">
                            ComfyUI is currently managed by the active workflow (student mode). <strong className="text-white">Reset to admin</strong> to launch / stop it here.
                        </p>
                    ) : (
                        <>
                            {comfyStatus?.running && (comfyStatus.networkBound || comfyStatus.external) && comfyStatus.urls?.length > 0 && (
                                <div className="mb-3 rounded-lg border border-border bg-surface/50 p-3">
                                    <label className="text-[10px] uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5"><Globe size={12} /> Open ComfyUI at</label>
                                    <ul className="mt-1.5 space-y-1">
                                        {comfyStatus.urls.map(u => (
                                            <li key={u}>
                                                <LinkOut href={u} className="text-sm font-mono text-primary hover:underline break-all">{u}</LinkOut>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {comfyStatus?.running && !comfyStatus.networkBound && !comfyStatus.external && (
                                <p className="text-[11px] text-warning mb-3">Bound to localhost only (started for calibration). Click <strong>Bind to network</strong> to expose it on the LAN.</p>
                            )}
                            {comfyStatus?.external ? (
                                <>
                                    <p className="text-[11px] text-muted mb-3">
                                        Attached to a ComfyUI started outside ComfyQ. <strong className="text-white">Restart</strong> takes it over — it force-stops that instance and relaunches ComfyUI under ComfyQ, so Restart, Stop and the LAN toggle work here afterward.
                                    </p>
                                    <div className="flex justify-end">
                                        <Button variant="secondary" icon={RefreshCw} onClick={() => setShowTakeoverConfirm(true)} disabled={comfyBusy || !pathsConfigured}>
                                            {comfyBusy ? 'Restarting… (30–90s)' : 'Restart & take over'}
                                        </Button>
                                    </div>
                                </>
                            ) : (
                                <div className="flex justify-end gap-2">
                                    {comfyStatus?.running && (
                                        <Button variant="secondary" icon={RefreshCw} onClick={restartComfy} disabled={comfyBusy}>
                                            {comfyBusy ? 'Working…' : 'Restart ComfyUI'}
                                        </Button>
                                    )}
                                    {comfyStatus?.running && (
                                        <Button variant="secondary" icon={Square} onClick={stopComfy} disabled={comfyBusy}>
                                            {comfyBusy ? 'Working…' : 'Stop ComfyUI'}
                                        </Button>
                                    )}
                                    {!(comfyStatus?.running && comfyStatus?.networkBound) && (
                                        <Button variant="primary" icon={Globe} onClick={launchComfy} disabled={comfyBusy || !pathsConfigured}>
                                            {comfyBusy ? 'Launching… (30–90s)' : comfyStatus?.running ? 'Bind to network' : 'Launch ComfyUI on network'}
                                        </Button>
                                    )}
                                </div>
                            )}
                            {!pathsConfigured && (
                                <p className="text-[11px] text-warning mt-2 text-right">Set the ComfyUI paths above first.</p>
                            )}
                        </>
                    )}
                </Card>

                <NodePacks headers={adminHeaders()} onToast={showToast} mode={config.mode} />
                </>
            )}

            {/* LoRA training on the separate training ComfyUI (owner, 2026-11-27: "lets try to
                build that in the admin panel and see how it goes"). Experimental. */}
            {tab === 'training' && (
                <LoraTraining headers={adminHeaders()} onToast={showToast} />
            )}

            {tab === 'maintenance' && (
                <>
                    {/* First card in the tab. Updating the install was named as
                        belonging to Maintenance before this tab had anything in
                        it, and it is where the owner went looking for it — it
                        spent one afternoon under Manage ComfyUI and could not be
                        found. */}
                    <InstallUpdates headers={adminHeaders()} onToast={showToast} mode={config.mode} />

                    <ModelDownloads headers={adminHeaders()} onToast={showToast} hasHfToken={hasHfToken} />

                    {/* One Rescan for the whole tab: after deleting workflows, the
                        prune list, the quarantine and the sweep report all change. */}
                    <ModelPrune headers={adminHeaders()} onToast={showToast}
                        scanDirs={scanDirs} onScanDirsChange={setScanDirs}
                        onSaveScanDirs={saveScanDirs} savingScanDirs={savingScanDirs}
                        scanDirsOff={scanDirsOff} onScanDirsOffChange={setScanDirsOff}
                        savedScanDirs={config?.maintenance?.workflowScanDirs || []}
                        savedScanDirsOff={config?.maintenance?.scanDirsOff || []}
                        refreshKey={maintenanceKey} onChanged={bumpMaintenance} />

                    {/* Directly under the prune card: it is the way back from it, and the
                        only place the reclaimed space actually happens. */}
                    <ModelQuarantine headers={adminHeaders()} onToast={showToast}
                        refreshKey={maintenanceKey} onChanged={bumpMaintenance} />

                    <LibrarySweep headers={adminHeaders()} onToast={showToast} mode={config.mode}
                        refreshKey={maintenanceKey} />

                    <MaintenanceScripts headers={adminHeaders()} onToast={showToast} />
                </>
            )}

            <WorkflowMetaEditor
                workflowId={editingWorkflowId}
                adminPassword={adminPassword}
                onClose={() => setEditingWorkflowId(null)}
                onSaved={() => {
                    setRefreshKey(k => k + 1);
                    showToast('Workflow metadata saved');
                }}
            />

            <Modal isOpen={showEmergencyConfirm} onClose={() => !emergencyStopping && setShowEmergencyConfirm(false)}
                title="Stop everything and kill ComfyUI?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <p className="text-sm text-slate-300">
                        This will:
                    </p>
                    <ul className="text-sm text-slate-300 space-y-1.5 list-disc pl-5">
                        <li>Cancel every scheduled job</li>
                        <li>Mark every in-flight job as failed (<code className="text-xs">emergency-stop</code>)</li>
                        <li>Kill the ComfyUI process if ComfyQ spawned it (external attached ComfyUI is left alone)</li>
                        <li>Switch the server to admin mode and restart it</li>
                        <li>ComfyUI then starts again, empty, in admin mode (unless <code className="text-xs">comfy_ui.autoStart</code> is off), so the GPU is not freed. To keep it stopped, use Manage ComfyUI → Stop ComfyUI afterwards</li>
                    </ul>
                    <p className="text-xs text-warning">
                        Use this when something is stuck or generating something it shouldn't.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setShowEmergencyConfirm(false)}
                            disabled={emergencyStopping}>Cancel</Button>
                        <Button variant="danger" icon={OctagonAlert} onClick={emergencyStop}
                            isLoading={emergencyStopping}>
                            {emergencyStopping ? 'Stopping…' : 'Yes, stop everything'}
                        </Button>
                    </div>
                </div>
            </Modal>

            <Modal isOpen={showTakeoverConfirm} onClose={() => !comfyBusy && setShowTakeoverConfirm(false)}
                title="Restart & take over ComfyUI?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <p className="text-sm text-slate-300">
                        ComfyUI is running <strong className="text-white">outside ComfyQ</strong> right now. Restarting it will:
                    </p>
                    <ul className="text-sm text-slate-300 space-y-1.5 list-disc pl-5">
                        <li>Force-stop the ComfyUI listening on port <code className="text-xs">{config?.comfy_ui?.api_port || 8188}</code> (the one you started manually)</li>
                        <li>Relaunch it under ComfyQ from the configured paths{(config?.comfy_ui?.lan_access ?? false) ? ', bound to the LAN' : ', on localhost'}</li>
                        <li>Leave ComfyQ managing it — so Restart, Stop, and “Open in ComfyUI” work from here afterward</li>
                    </ul>
                    <p className="text-xs text-warning">
                        Any generation in progress on that ComfyUI will be interrupted. Takes ~30–90&nbsp;s to come back up.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setShowTakeoverConfirm(false)} disabled={comfyBusy}>Cancel</Button>
                        <Button variant="secondary" icon={RefreshCw} onClick={restartComfy} isLoading={comfyBusy}>
                            {comfyBusy ? 'Restarting…' : 'Yes, restart & take over'}
                        </Button>
                    </div>
                </div>
            </Modal>

            <Modal isOpen={!!confirmValidateId} onClose={() => !validatingId && setConfirmValidateId(null)}
                title="Validate this workflow?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <p className="text-sm text-slate-300">
                        Remove the <strong className="text-warning">Experimental</strong> tag from
                        <code className="mx-1 px-1.5 py-0.5 bg-surface rounded text-primary">{confirmValidateId}</code>?
                    </p>
                    <p className="text-xs text-muted">
                        Do this once you've run it yourself and are happy with the results. The flag is cleared in the
                        bundle's <code>meta.json</code>, so the change is saved with the workflow. You can mark it
                        experimental again from <strong>Edit metadata</strong>.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setConfirmValidateId(null)} disabled={!!validatingId}>Cancel</Button>
                        <Button variant="primary" icon={ShieldCheck} onClick={() => validateWorkflow(confirmValidateId)}
                            isLoading={validatingId === confirmValidateId}>
                            {validatingId ? 'Validating…' : 'Validate workflow'}
                        </Button>
                    </div>
                </div>
            </Modal>

            <Modal isOpen={!!deletingWorkflowId} onClose={() => setDeletingWorkflowId(null)}
                title="Delete workflow?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <p className="text-sm text-slate-300">
                        This will permanently delete the workflow folder
                        <code className="mx-1 px-1.5 py-0.5 bg-surface rounded text-primary">{deletingWorkflowId}</code>
                        including its <code>api.json</code>, <code>meta.json</code>, and any calibration data.
                    </p>
                    <p className="text-xs text-muted">
                        Its seeded example job and its row in the library sweep report go with it.
                        Other job records that reference it stay in the history but won't be runnable.
                    </p>
                    <p className="text-xs text-muted">
                        Its <strong>model files are not touched</strong>. The ones nothing else uses are then
                        offered under <span className="text-foreground">Maintenance → Prune unused models</span>,
                        in the group "Freed by removed workflows", to move to quarantine.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setDeletingWorkflowId(null)}>Cancel</Button>
                        <Button variant="danger" icon={Trash2} onClick={() => deleteWorkflow(deletingWorkflowId)}>
                            Delete workflow
                        </Button>
                    </div>
                </div>
            </Modal>


            <Modal isOpen={showCleanupConfirm} onClose={() => !cleaningOutputs && setShowCleanupConfirm(false)}
                title="Delete all output files?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <div className="flex items-start gap-3">
                        <AlertTriangle size={20} className="text-danger shrink-0 mt-0.5" />
                        <p className="text-sm text-slate-300">
                            This permanently deletes every output file (images, videos, audio) referenced by completed jobs in this deployment, across all users. Job records are kept for history but their <code>outputs</code> field is cleared.
                        </p>
                    </div>
                    <p className="text-xs text-warning">
                        This action cannot be undone. Make sure students have downloaded anything they want to keep.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setShowCleanupConfirm(false)}
                            disabled={cleaningOutputs}>Cancel</Button>
                        <Button variant="danger" icon={Eraser} onClick={cleanupOutputs}
                            isLoading={cleaningOutputs}>
                            {cleaningOutputs ? 'Cleaning…' : 'Yes, delete all outputs'}
                        </Button>
                    </div>
                </div>
            </Modal>


            <Modal isOpen={showClearHistoryConfirm} onClose={() => !clearingHistory && setShowClearHistoryConfirm(false)}
                title="Delete all job history?" maxWidth="max-w-md">
                <div className="space-y-4">
                    <div className="flex items-start gap-3">
                        <AlertTriangle size={20} className="text-danger shrink-0 mt-0.5" />
                        <p className="text-sm text-slate-300">
                            This permanently removes every finished job record (prompts, timestamps, users, events) across all users, and deletes the output files those jobs produced. Scheduled and in-flight jobs are preserved.
                        </p>
                    </div>
                    <p className="text-xs text-warning">
                        This action cannot be undone. Make sure students have downloaded anything they want to keep.
                    </p>
                    <div className="flex justify-end gap-2 pt-2 border-t border-border">
                        <Button variant="ghost" onClick={() => setShowClearHistoryConfirm(false)}
                            disabled={clearingHistory}>Cancel</Button>
                        <Button variant="danger" icon={Trash2} onClick={clearHistory}
                            isLoading={clearingHistory}>
                            {clearingHistory ? 'Clearing…' : 'Yes, delete all history'}
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Storyboard batches — one markdown document becomes a whole queue of
                generations (images, then the videos that consume them, then audio).
                See docs/storyboard-format.md. */}


        </div>
    );
};

const Field = ({ label, value, onChange, type = 'text', placeholder, children }) => {
    const id = useId();
    return (
    <div className="space-y-1.5">
        <label htmlFor={id} className="text-xs uppercase tracking-wider text-muted font-semibold">{label}</label>
        <input
            id={id}
            type={type}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="w-full bg-background border border-border rounded-lg p-2.5 text-white font-mono text-sm"
        />
        {children}
    </div>
    );
};

export default AdminConfig;
