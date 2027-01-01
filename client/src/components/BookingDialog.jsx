import React, { useState, useEffect, useRef } from 'react';
import Modal from './ui/Modal';
import ConfirmDialog from './ui/ConfirmDialog';
import Button from './ui/Button';
import { Sparkles, Clock, AlertTriangle, ChevronLeft, ChevronRight, Eye } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { SERVER_URL, getInputUrl } from '../utils/api';
import { accessHeaders } from '../utils/access';
import DynamicParamFields, { isSeedParam, randomSeed, clampToBounds, focusParam } from './DynamicParamFields';
import WorkflowInfoCard from './WorkflowInfoCard';
import Ingredients from './Ingredients';
import { MEDIA_TYPES, fieldState, missingFields, stillNeeded } from '../utils/ingredients';
import { acquireIdleHold } from '../utils/idleHold';
import { cardLabel } from '../utils/cardLabel';

// Statuses that no longer hold a slot on the timeline — the server's
// collision check skips the same ones (jobQueue.findCollisions).
const FINISHED_STATUSES = new Set(['completed', 'failed', 'cancelled']);

/**
 * Booking Dialog Component
 * 
 * A modal form for users to schedule new jobs.
 * 
 * Features:
 * - Dynamic form generation based on workflow configuration
 * - Drag-and-drop media uploads (images, videos)
 * - Time slot selection with collision detection
 * - Client-side validation
 * 
 * @param {Object} props
 * @param {boolean} props.isOpen - Visibility state
 * @param {Function} props.onClose - Close handler
 * @param {number} props.initialTime - Default start time for the job
 * @param {Function} props.onConfirm - Submit handler ({ prompt, params, time })
 */
// Pick the user-visible "headline" prompt out of the submitted form values.
// Workflows expose their text inputs under different keys (`prompt`,
// `positive_prompt`, `text`, etc.) — we look for the most prompt-like
// textarea-typed param and return its current value, falling back to a
// looser match if no parameterMap is available.
function pickHeadlinePrompt(finalParams, parameterMap = {}) {
    // 1. Literal `prompt` key wins if filled — old behavior, preserved.
    if (typeof finalParams.prompt === 'string' && finalParams.prompt.trim()) {
        return finalParams.prompt;
    }
    // 2. Prefer textarea-typed params, skipping anything that smells negative.
    const score = (k) => (/positive/i.test(k) ? 0 : /prompt/i.test(k) ? 1 : 2);
    const textareaKeys = Object.entries(parameterMap || {})
        .filter(([, p]) => p?.type === 'textarea')
        .map(([k]) => k)
        .filter(k => !/negative|neg/i.test(k))
        .sort((a, b) => score(a) - score(b));
    for (const k of textareaKeys) {
        const v = finalParams[k];
        if (typeof v === 'string' && v.trim()) return v;
    }
    // 3. Fallback — no parameterMap or no textarea typed param matched.
    //    Scan finalParams for anything prompt-shaped.
    for (const [k, v] of Object.entries(finalParams)) {
        if (typeof v === 'string' && v.trim() && /prompt|^text$/i.test(k) && !/negative|neg/i.test(k)) {
            return v;
        }
    }
    return '';
}

// randomSeed / prettyInputName live in DynamicParamFields.jsx (the shared field
// renderer), which also re-exports isSeedParam from utils/seedParam.js (the
// server's rule, tested against the same fixture). Both are imported above for
// the form-init effect; the field rendering itself uses the shared component.

// A recalled (or default) dropdown value the workflow no longer offers would
// display as the first option while submitting something else, so snap it to a
// value that is actually in the list.
const normalizeChoice = (value, config) => {
    const opts = config?.options;
    if (!Array.isArray(opts) || opts.length === 0) return value;
    if (opts.includes(value)) return value;
    if (opts.includes(config.default)) return config.default;
    return opts[0];
};

// A recalled (or default) number can sit off the grid the workflow now declares
// (an example seeded at width 848 against a 256-min, 32-step field). The field is
// an <input type=number min step> inside a validating <form>, so the browser
// would refuse to submit it. Snap it the way the server does (clampParamValue);
// a value that is not a number is left alone, as before, so an empty field still
// falls back to the graph's own literal.
const snapNumber = (value, config) => {
    if (config?.type !== 'number' || value === '' || value === null || value === undefined) return value;
    const n = typeof value === 'number' ? value : parseFloat(value);
    return Number.isFinite(n) ? clampToBounds(n, config) : value;
};

const BookingDialog = ({ isOpen, onClose, initialTime, onConfirm, initialParams }) => {
    // While this form is open it may hold an upload, a painted mask or a long
    // prompt nobody has sent yet: the tab must not park itself or reload
    // because the machine switched workflow.
    useEffect(() => {
        if (!isOpen) return undefined;
        return acquireIdleHold();
    }, [isOpen]);

    const { state } = useSocket();
    // This machine may be serving several workflows in parallel, each in its
    // own lane, but a tab books exactly ONE of them — whichever its URL names
    // (?workflow=…, how the fleet monitor opens it), else the primary lane.
    // The model is chosen before the tab opens, not inside the form.
    const lanes = state.lanes || [];
    const { scopedWorkflowId } = useSocket();
    const activeWorkflowId = state.workflow_info?.id || null;
    const selectedLane = lanes.find(l => l.workflow_id === scopedWorkflowId)
        || lanes.find(l => l.workflow_id === activeWorkflowId)
        || (lanes.length === 1 ? lanes[0] : null);
    const paramMap = (selectedLane ? selectedLane.parameter_map : state.workflow?.parameter_map) || null;
    const workflowId = selectedLane ? selectedLane.workflow_id : activeWorkflowId;
    // Name / description / guides for whichever lane is selected.
    const wfInfo = selectedLane
        ? {
            id: selectedLane.workflow_id, name: selectedLane.name,
            title: selectedLane.title, summary: selectedLane.summary,
            description: selectedLane.description, category: selectedLane.category,
            promptGuides: selectedLane.promptGuides,
            ingredients: selectedLane.ingredients,
            guidePreview: !!selectedLane.guide_preview,
            textDraft: selectedLane.text_draft || null,
        }
        : state.workflow_info;
    const [scheduledTime, setScheduledTime] = useState(initialTime);
    const [isCollision, setIsCollision] = useState(false);
    const [formParams, setFormParams] = useState({});
    const [mediaFiles, setMediaFiles] = useState({}); // { paramKey: File }
    const [mediaPreviews, setMediaPreviews] = useState({}); // { paramKey: blob/server URL }
    const [recalledMedia, setRecalledMedia] = useState({}); // { paramKey: comfyFilename } reused from a prior job
    const [isUploading, setIsUploading] = useState(false);
    const [uploadError, setUploadError] = useState(''); // server-side upload rejection (too big / HEIC)
    const [recallNote, setRecallNote] = useState('');   // a reused file that is no longer on the machine
    const submitting = useRef(false);                   // one booking per click
    const [confirmDrop, setConfirmDrop] = useState(false); // closing would lose what was entered
    // A few-second look at the guide (face dots over the portrait) before booking,
    // for cards whose meta declares one (POST /preview/guide).
    const [guide, setGuide] = useState({ loading: false, url: null, error: '', seconds: null });
    // A drafted text field (Gemma's layer lines on the Ming-Image card, POST /preview/text).
    const [draft, setDraft] = useState({ loading: false, error: '' });

    // One controller per opening. Closing the form aborts it: an upload under way
    // stops, nothing is booked after Cancel, and an answer that comes late cannot
    // touch the form of a later opening.
    const opening = useRef(new AbortController());
    useEffect(() => {
        if (!isOpen) return undefined;
        const ac = new AbortController();
        opening.current = ac;
        submitting.current = false;
        setIsUploading(false);
        setConfirmDrop(false);
        return () => ac.abort();
    }, [isOpen]);

    // The guide and the draft belong to the pictures they were made from: another
    // picture, card or opening clears them, and drops an answer still on its way.
    const previewRun = useRef(0);
    const clearPreviews = () => {
        previewRun.current += 1;
        setGuide({ loading: false, url: null, error: '', seconds: null });
        setDraft({ loading: false, error: '' });
    };

    // What the form held when it was filled, to tell whether closing loses anything.
    const filledWith = useRef('');
    const mediaTouched = useRef(false);
    const mediaFilesRef = useRef(mediaFiles);
    mediaFilesRef.current = mediaFiles;

    // Preview URLs we created, revoked when replaced / on close, so a recalled
    // 200 MB video isn't held in memory for the rest of the session.
    const objectUrls = useRef(new Set());
    const revokePreviews = () => {
        for (const u of objectUrls.current) URL.revokeObjectURL(u);
        objectUrls.current.clear();
    };
    useEffect(() => revokePreviews, []);

    // Which workflow the form has been filled in for, during this opening.
    // Cleared on close so the next opening fills again.
    const filledFor = useRef(null);
    const initialTimeRef = useRef(initialTime);
    useEffect(() => { initialTimeRef.current = initialTime; }, [initialTime]);

    // Fill the form: on opening, and again if the parameter_map only arrives
    // afterwards (dialog opened before the first broadcast — the form used to
    // stay empty) or the admin switches the served workflow while it is open.
    // Re-running on an unchanged map can't happen: mergeState keeps its
    // identity across broadcasts, and `filledFor` guards the rest, so nothing
    // the user typed gets wiped.
    useEffect(() => {
        if (!isOpen) { filledFor.current = null; return; }
        if (!paramMap) return;
        if (filledFor.current === workflowId) return;
        // Refilled while open because the machine switched workflow: say so,
        // otherwise the form appears to reset itself for no reason.
        const switched = filledFor.current !== null && filledFor.current !== workflowId;
        filledFor.current = workflowId;

        const next = {};
        const recalledM = {};
        Object.entries(paramMap).forEach(([key, config]) => {
            const recalled = initialParams?.[key];
            const isMedia = MEDIA_TYPES.includes(config.type);
            if (isMedia) {
                // Recall path for media: reuse the asset the recalled job used.
                // Its uploaded filename is still in ComfyUI/input (session uploads
                // aren't TTL-swept), so the new job can reference it directly —
                // no re-upload needed. The user can still Replace it.
                if (typeof recalled === 'string' && recalled) recalledM[key] = recalled;
            } else if (recalled !== undefined) {
                next[key] = normalizeChoice(snapNumber(recalled, config), config);
            } else if (isSeedParam(key, config)) {
                next[key] = randomSeed(config);
            } else {
                next[key] = normalizeChoice(snapNumber(config.default !== undefined ? config.default : '', config), config);
            }
        });
        // Show the reused asset right away: its file is still served from
        // ComfyUI/input, so we point the preview at it (image renders, video/
        // audio play) instead of leaving the field empty.
        const recalledPreviews = {};
        Object.entries(recalledM).forEach(([k, fn]) => { recalledPreviews[k] = getInputUrl(fn); });
        revokePreviews();
        clearPreviews();
        filledWith.current = JSON.stringify(next);
        mediaTouched.current = false;
        setFormParams(next);
        setRecalledMedia(recalledM);
        setMediaFiles({});
        setMediaPreviews(recalledPreviews);
        setUploadError('');
        setRecallNote(switched
            ? `This machine switched to “${cardLabel(wfInfo, workflowId)}” — the form was rebuilt with its settings.`
            : '');
        setScheduledTime(initialTimeRef.current);

        // A reused file can be gone (a storyboard's chained frame is swept after
        // a day, or the input folder was cleared). Drop those fields and say so,
        // instead of booking a job that fails in ComfyUI.
        const reused = Object.entries(recalledM);
        if (reused.length === 0) return;
        const ac = new AbortController();
        (async () => {
            const missing = [];
            await Promise.all(reused.map(async ([key, fn]) => {
                try {
                    const r = await fetch(getInputUrl(fn), { method: 'HEAD', signal: ac.signal, headers: accessHeaders() });
                    if (!r.ok) missing.push(key);
                } catch { /* aborted or offline — leave it; submit-time check still guards */ }
            }));
            if (ac.signal.aborted || missing.length === 0) return;
            const drop = (obj) => {
                const n = { ...obj };
                for (const k of missing) delete n[k];
                return n;
            };
            setRecalledMedia(drop);
            setMediaPreviews(drop);
            setRecallNote(`${missing.map(k => paramMap[k]?.label || k).join(' · ')}: the file used before is no longer on this machine — please add it again.`);
        })();
        return () => ac.abort();
    }, [isOpen, initialParams, paramMap, workflowId]);

    useEffect(() => {
        setScheduledTime(initialTime);
    }, [initialTime]);

    // How long a job of the booked lane takes. benchmark_ms is the machine's
    // MAIN workflow only; a tab booking another lane must use that lane's own
    // duration, as the server does (realtimeBus book_job).
    const laneDurationSec = selectedLane?.estimatedDurationSec || null;

    /**
     * Collision Detection Effect
     *
     * Checks if the selected time slot overlaps with a job that can still be in
     * the way, by the same rule the server applies when it books
     * (jobQueue.findCollisions): unfinished jobs of this lane's line only, each
     * with its own card's length.
     */
    useEffect(() => {
        // ASAP mode (no slot picked) can't collide — the server queues it next.
        if (!scheduledTime) { setIsCollision(false); return; }
        // A time already past is queued ASAP by the server too, never refused.
        if (scheduledTime <= Date.now()) { setIsCollision(false); return; }

        const duration = (laneDurationSec ? laneDurationSec * 1000 : state.benchmark_ms) || 30000;
        const endTime = scheduledTime + duration;
        // Cards on one ComfyUI (the same port) wait in one line, each job with its own card's length.
        const line = new Map(lanes.filter(l => l.workflow_id === workflowId || (selectedLane && l.port === selectedLane.port))
            .map(l => [l.workflow_id, l.estimatedDurationSec * 1000 || duration]));

        // Only this lane's jobs can be in the way: another lane runs its own
        // workflow on its own ComfyUI, beside this one. A finished, failed or
        // cancelled job holds no slot, whatever time it was booked for.
        const collision = state.jobs.some(job => {
            if (FINISHED_STATUSES.has(job.status)) return false;
            if (workflowId && job.workflow_id && job.workflow_id !== workflowId && !line.has(job.workflow_id)) return false;
            const jobStart = job.time_slot;
            const jobEnd = jobStart + (line.get(job.workflow_id) || duration);
            // Check for overlap: (StartA < EndB) and (EndA > StartB)
            return (scheduledTime < jobEnd) && (endTime > jobStart);
        });

        setIsCollision(collision);
    }, [scheduledTime, state.jobs, state.lanes, state.benchmark_ms, laneDurationSec, workflowId]);

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (isCollision || isUploading || submitting.current) return;
        submitting.current = true;
        const mine = opening.current;
        try {
            await submitBooking(mine.signal);
        } finally {
            if (opening.current === mine) submitting.current = false;
        }
    };

    // Closing asks first when something was typed or added: a click beside the
    // window used to drop a painted mask and a long prompt without a word.
    const requestClose = () => {
        const touched = mediaTouched.current
            || (filledFor.current !== null && JSON.stringify(formParams) !== filledWith.current);
        if (touched) setConfirmDrop(true);
        else onClose();
    };

    // Uploaded once: the booking reuses these instead of sending them again. Only
    // the files the form still holds: one replaced or removed during the upload
    // must not come back.
    const keepUploaded = (uploaded) => {
        const kept = Object.keys(uploaded).filter(k => mediaFilesRef.current[k] === mediaFiles[k]);
        if (kept.length === 0) return;
        setRecalledMedia(prev => ({ ...prev, ...Object.fromEntries(kept.map(k => [k, uploaded[k]])) }));
        setMediaFiles(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => !kept.includes(k))));
    };

    // Upload what the form holds that the machine does not have yet.
    // -> { [paramKey]: comfyFilename } or null (the error is already shown, or
    //    the form was closed meanwhile).
    const uploadMediaFiles = async (signal) => {
        const uploadedFilenames = {};
        for (const [key, file] of Object.entries(mediaFiles)) {
            const formData = new FormData();
            formData.append('file', file); // Use 'file' as per updated server route
            const fieldLabel = paramMap?.[key]?.label || key;

            try {
                // The card and the field, so the server knows how tall a picture may be.
                const response = await fetch(`${SERVER_URL}/upload?${new URLSearchParams({ card: workflowId || '', param: key })}`, {
                    method: 'POST',
                    headers: accessHeaders(),   // no-op unless the machine is locked
                    body: formData,
                    signal,
                });
                // The server caps image size/dimensions and rejects HEIC; surface
                // its message instead of submitting a job with a missing input.
                if (!response.ok) {
                    const data = await response.json().catch(() => ({}));
                    setUploadError(`${fieldLabel}: ${data.error || 'upload was rejected by the server.'}`);
                    return null;
                }
                const data = await response.json();
                uploadedFilenames[key] = data.filename;
            } catch (error) {
                if (signal.aborted) return null;
                console.error(`Upload failed for ${key}:`, error);
                setUploadError(`${fieldLabel}: upload failed — check your connection and try again.`);
                return null;
            }
        }
        return uploadedFilenames;
    };

    // What this form still needs: the files (optional ones only while switched on) and
    // the texts without which a card would run and make nothing in particular. One list
    // for the checklist, the button's words and the check before the upload.
    const formState = {
        paramMap, values: formParams, needs: wfInfo?.ingredients?.needs,
        hasFile: (key) => !!(mediaFiles[key] || recalledMedia[key]),
    };
    const missing = missingFields(formState);
    const missingMediaLabels = () => missing.filter(m => m.media).map(m => m.label);
    const formRef = useRef(null);

    const previewGuide = async () => {
        if (guide.loading || isUploading) return;
        const files = missingMediaLabels();
        if (files.length > 0) { setGuide({ loading: false, url: null, error: `Add first: ${files.join(' · ')}`, seconds: null }); return; }
        clearPreviews();
        const run = previewRun.current;
        const late = () => previewRun.current !== run;
        setGuide({ loading: true, url: null, error: '', seconds: null });
        setUploadError('');
        const uploaded = await uploadMediaFiles(opening.current.signal);
        if (uploaded) keepUploaded(uploaded);
        if (late()) return;
        if (!uploaded) { setGuide({ loading: false, url: null, error: '', seconds: null }); return; }
        const params = { ...formParams, ...recalledMedia, ...uploaded };
        try {
            const r = await fetch(`${SERVER_URL}/preview/guide`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...accessHeaders() },
                body: JSON.stringify({ workflowId, paramValues: params }),
            });
            const data = await r.json().catch(() => ({}));
            if (late()) return;
            if (!r.ok || !data.url) { setGuide({ loading: false, url: null, error: data.error || 'The preview did not come back.', seconds: null }); return; }
            setGuide({ loading: false, url: `${SERVER_URL}${data.url}`, error: '', seconds: data.seconds ?? null });
        } catch {
            if (late()) return;
            setGuide({ loading: false, url: null, error: 'The preview failed: check your connection.', seconds: null });
        }
    };

    const draftText = async () => {
        const td = wfInfo?.textDraft;
        if (!td || draft.loading || isUploading) return;
        const files = missingMediaLabels();
        if (files.length > 0) { setDraft({ loading: false, error: `Add first: ${files.join(' · ')}` }); return; }
        clearPreviews();
        const run = previewRun.current;
        const late = () => previewRun.current !== run;
        setDraft({ loading: true, error: '' });
        setUploadError('');
        const uploaded = await uploadMediaFiles(opening.current.signal);
        if (uploaded) keepUploaded(uploaded);
        if (late()) return;
        if (!uploaded) { setDraft({ loading: false, error: '' }); return; }
        const params = { ...formParams, ...recalledMedia, ...uploaded };
        try {
            const r = await fetch(`${SERVER_URL}/preview/text`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...accessHeaders() },
                body: JSON.stringify({ workflowId, paramValues: params }),
            });
            const data = await r.json().catch(() => ({}));
            if (late()) return;
            if (!r.ok || !data.text) { setDraft({ loading: false, error: data.error || 'The draft did not come back.' }); return; }
            setFormParams(prev => ({ ...prev, [data.fillParam || td.fillParam]: data.text }));
            setDraft({ loading: false, error: '' });
        } catch {
            if (late()) return;
            setDraft({ loading: false, error: 'The draft failed: check your connection.' });
        }
    };

    const submitBooking = async (signal) => {

        // The button says what is missing: pressing it goes there.
        if (missing.length > 0) {
            setUploadError('');
            focusParam(formRef.current, missing[0].key);
            return;
        }

        setIsUploading(true);
        setUploadError('');
        const uploadedFilenames = await uploadMediaFiles(signal);
        if (signal.aborted) return;      // Cancel was pressed: nothing is booked
        if (!uploadedFilenames) { setIsUploading(false); return; }

        // Prepare final params. recalledMedia carries comfy filenames reused
        // from a prior job (no re-upload); a freshly uploaded file for the same
        // key overrides it.
        const finalParams = { ...formParams, ...recalledMedia, ...uploadedFilenames };

        // Pick the user-visible "headline" prompt. Workflows expose textarea
        // inputs under different keys — `prompt` for Flux, `positive_prompt`
        // for LTX i2v, `text` for some primitive-fallback parses. The server
        // stores ONE field for the cards / lightbox / search, so surface the
        // value the user actually typed regardless of its key.
        const headlinePrompt = pickHeadlinePrompt(finalParams, paramMap);

        // Wait for the server to confirm. On a refusal (slot taken, connection
        // lost…) the dialog stays open with everything the student entered.
        const result = await onConfirm({
            prompt: headlinePrompt,
            params: finalParams,
            time: scheduledTime,
            // Which lane runs it. The server falls back to the active
            // workflow when this is absent (single-lane machines).
            workflowId: workflowId || undefined,
        });
        // Closed between the request and the answer: the form on screen, if there
        // is one, belongs to another opening.
        if (signal.aborted) return;
        setIsUploading(false);
        if (result && result.ok === false) {
            setUploadError(result.error || 'The booking did not go through. Please try again.');
            keepUploaded(uploadedFilenames);
            return;
        }
        onClose();
        setMediaFiles({});
        revokePreviews();
        setMediaPreviews({});
    };

    // Release a preview URL we created for this field (server URLs aren't ours).
    const dropPreviewUrl = (url) => {
        if (url && objectUrls.current.has(url)) {
            URL.revokeObjectURL(url);
            objectUrls.current.delete(url);
        }
    };

    const handleMediaRemove = (paramKey) => () => {
        mediaTouched.current = true;
        clearPreviews();
        setMediaFiles(prev => {
            const newFiles = { ...prev };
            delete newFiles[paramKey];
            return newFiles;
        });
        setMediaPreviews(prev => {
            const newPreviews = { ...prev };
            dropPreviewUrl(newPreviews[paramKey]);
            delete newPreviews[paramKey];
            return newPreviews;
        });
        setRecalledMedia(prev => {
            const n = { ...prev };
            delete n[paramKey];
            return n;
        });
    };

    // Called by MediaCaptureField with a (possibly already-resized) File.
    // The component handles the input event + EXIF-aware resize; we just
    // stash the file and generate a preview thumbnail. Resizing means the
    // preview reflects what'll actually be uploaded, not the raw camera shot.
    const handleMediaChange = (paramKey) => (file) => {
        if (!file) return;
        setUploadError('');
        setRecallNote('');
        mediaTouched.current = true;
        clearPreviews();
        setMediaFiles(prev => ({ ...prev, [paramKey]: file }));
        // A fresh upload supersedes any recalled (reused) asset for this key.
        setRecalledMedia(prev => {
            const n = { ...prev };
            delete n[paramKey];
            return n;
        });
        // An object URL, not a base64 data URL: reading a phone video into a
        // data URL blocks the tab and keeps ~1.4× the file size in memory.
        const url = URL.createObjectURL(file);
        objectUrls.current.add(url);
        setMediaPreviews(prev => {
            dropPreviewUrl(prev[paramKey]);
            return { ...prev, [paramKey]: url };
        });
    };

    const adjustTime = (minutes) => {
        setScheduledTime(prev => prev + minutes * 60000);
    };

    /**
     * Renders the student-facing parameter form via the shared
     * DynamicParamFields component — the admin editor's live preview renders the
     * same component, so what the admin previews can't drift from what students see.
     */
    const renderDynamicFields = () => (
        <DynamicParamFields
            paramMap={paramMap}
            values={formParams}
            onValueChange={(key, value) => setFormParams(prev => ({ ...prev, [key]: value }))}
            mediaPreviews={mediaPreviews}
            recalledMedia={recalledMedia}
            mediaChangeHandler={handleMediaChange}
            mediaRemoveHandler={handleMediaRemove}
            textDraft={wfInfo?.textDraft ? { ...wfInfo.textDraft, loading: draft.loading, error: draft.error, onDraft: draftText } : null}
        />
    );

    const handleTimeChange = (e) => {
        if (!e.target.value) return;    // Backspace empties the field: keep the time chosen
        const [hours, minutes] = e.target.value.split(':').map(Number);
        const newDate = new Date(scheduledTime);
        newDate.setHours(hours);
        newDate.setMinutes(minutes);
        newDate.setSeconds(0);
        newDate.setMilliseconds(0);
        setScheduledTime(newDate.getTime());
    };

    const timeValue = scheduledTime
        ? new Date(scheduledTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
        : '';

    return (
        <>
        <Modal isOpen={isOpen} onClose={requestClose} title="Book Generation Slot" maxWidth="max-w-2xl">
            <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
                <div className="space-y-3">
                    {wfInfo?.id && (wfInfo.description || wfInfo.name) && (
                        <WorkflowInfoCard wf={wfInfo} compact />
                    )}
                    {/* A card that says what ComfyQ does is a chain of steps on what a person
                        brings: its checklist is open. The others say it in one line. */}
                    <Ingredients key={workflowId} ingredients={wfInfo?.ingredients} open={!!wfInfo?.ingredients?.does}
                        stateOf={(key) => fieldState(key, formState)} onPick={(key) => focusParam(formRef.current, key)} />
                </div>
                <div className="space-y-4 border-b border-border pb-6">
                    <div className="flex flex-col space-y-3">
                        <label className="text-sm font-medium text-slate-300 flex items-center gap-2">
                            <Clock size={14} className="text-primary" />
                            When to run
                        </label>
                        {/* Segmented toggle — ASAP (no slot) vs a specific time. */}
                        <div className="grid grid-cols-2 gap-1 bg-surface border border-border rounded-lg p-1">
                            <button
                                type="button"
                                onClick={() => setScheduledTime(null)}
                                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold transition-colors ${!scheduledTime ? 'bg-primary text-on-primary shadow' : 'text-muted hover:text-foreground'}`}
                            >
                                <Sparkles size={13} /> As soon as possible
                            </button>
                            <button
                                type="button"
                                onClick={() => { if (!scheduledTime) setScheduledTime(Date.now()); }}
                                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold transition-colors ${scheduledTime ? 'bg-primary text-on-primary shadow' : 'text-muted hover:text-foreground'}`}
                            >
                                <Clock size={13} /> Pick a time
                            </button>
                        </div>
                        {scheduledTime ? (
                            <>
                                <div className="flex items-center space-x-2">
                                    <button
                                        type="button"
                                        onClick={() => adjustTime(-1)}
                                        className="p-2 rounded-lg bg-surface border border-border hover:bg-white/5 transition-colors text-muted hover:text-white"
                                    >
                                        <ChevronLeft size={20} />
                                    </button>
                                    <div className="relative flex-1">
                                        <input
                                            type="time"
                                            value={timeValue}
                                            onChange={handleTimeChange}
                                            className="w-full bg-background border border-border rounded-lg p-2.5 text-white font-mono text-center focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all"
                                        />
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => adjustTime(1)}
                                        className="p-2 rounded-lg bg-surface border border-border hover:bg-white/5 transition-colors text-muted hover:text-white"
                                    >
                                        <ChevronRight size={20} />
                                    </button>
                                </div>

                                {isCollision ? (
                                    <div className="flex items-center gap-2 text-danger text-xs font-medium bg-danger/10 p-2.5 rounded-lg border border-danger/20 animate-in fade-in slide-in-from-top-1">
                                        <AlertTriangle size={14} />
                                        This time slot is already taken. Please choose another one.
                                    </div>
                                ) : scheduledTime <= Date.now() ? (
                                    <p className="text-[11px] text-muted ml-1">
                                        That time is now or already past: it will run as soon as possible.
                                    </p>
                                ) : (
                                    <p className="text-[10px] text-muted uppercase tracking-wider font-semibold ml-1">
                                        Slot is available
                                    </p>
                                )}
                            </>
                        ) : (
                            <p className="text-[11px] text-muted ml-1">
                                Runs as soon as the queue is free — the next open spot.
                            </p>
                        )}
                    </div>
                </div>

                {/* Dynamic Fields Rendering */}
                {renderDynamicFields()}

                {recallNote && (
                    <div className="flex items-start gap-2 text-amber-500 text-xs font-medium bg-amber-500/10 p-2.5 rounded-lg border border-amber-500/20">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        <span>{recallNote}</span>
                    </div>
                )}

                {uploadError && (
                    <div className="flex items-start gap-2 text-danger text-xs font-medium bg-danger/10 p-2.5 rounded-lg border border-danger/20">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        <span>{uploadError}</span>
                    </div>
                )}

                {wfInfo?.guidePreview && (
                    <div className="space-y-2 bg-background/50 border border-border rounded-lg p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button variant="ghost" type="button" icon={Eye} onClick={previewGuide} disabled={guide.loading || isUploading}>
                                {guide.loading ? 'Drawing the guide…' : guide.url ? 'Preview again' : 'Preview the face guide'}
                            </Button>
                            <span className="text-[11px] text-muted flex-1 min-w-[12rem]">
                                The face dots the video model will follow, drawn over your portrait in a few seconds, before you book the render.
                            </span>
                        </div>
                        {guide.error && <p className="text-xs text-danger">{guide.error}</p>}
                        {guide.url && (
                            <div className="space-y-1">
                                <video key={guide.url} src={guide.url} autoPlay loop muted playsInline controls className="w-full max-h-72 rounded bg-black object-contain" />
                                <p className="text-[11px] text-muted">The guide only, not the result{guide.seconds != null ? ` (${guide.seconds} s)` : ''}: the video model follows the mouth, brows and head closely, the eyelids loosely.</p>
                            </div>
                        )}
                    </div>
                )}

                <div className="pt-2 flex justify-end gap-3">
                    <Button variant="ghost" onClick={requestClose} type="button" className="shrink-0">
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        type="submit"
                        icon={missing.length > 0 ? undefined : Sparkles}
                        disabled={isCollision || isUploading}
                        className="min-w-0"
                    >
                        {isUploading ? 'Booking…' : missing.length > 0 ? stillNeeded(missing) : scheduledTime ? 'Book Slot' : 'Start ASAP'}
                    </Button>
                </div>
            </form>
        </Modal>
        <ConfirmDialog
            isOpen={isOpen && confirmDrop}
            title={isUploading ? 'Stop this booking?' : 'Drop what you entered?'}
            message="The text, the pictures and the settings of this form will be lost."
            confirmLabel={isUploading ? 'Stop and close' : 'Drop them'}
            cancelLabel="Keep the form"
            onConfirm={onClose}
            onClose={() => setConfirmDrop(false)}
        />
        </>
    );
};

export default BookingDialog;
