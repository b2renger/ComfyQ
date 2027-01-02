import React from 'react';
import { Clock, Sparkles, X, Download, AlertTriangle } from 'lucide-react';
import Card from './ui/Card';
import Badge from './ui/Badge';
import WorkflowChip from './ui/WorkflowChip';
import ProgressViz from './ui/ProgressViz';
import ResultTile, { ExampleTile } from './ResultTile';
import { saveFile } from '../utils/saveFile';
import { cardLabel } from '../utils/cardLabel';
import { specialityLabel } from '../utils/specialities';
import { getUserColor } from '../utils/userColor';
import { firstClause, getDisplayPrompt, inWords, getPrimaryDownloadFilename, getGenerationMs, formatDuration, statusBadgeVariant, failureText, jobAction } from '../utils/jobDisplay';
import { computeEtaSeconds } from '../utils/jobEta';

// One result card in the Scheduler grid.
//
// Memoized on purpose: the server broadcasts state on every job change, and a
// running job's progress changes several times a second. Because mergeState
// keeps the identity of jobs that did not change, this component re-renders
// only for the card whose job actually changed — not for all of them (a
// workshop day's grid holds hundreds). Keep the props primitive or stable:
// anything rebuilt on each parent render (an inline object or arrow) would
// defeat the memo.
const JobCard = React.memo(function JobCard({
    job, isMine, isSelected, workflowsById, workflowInfo, onOpen, onRequestAction,
}) {
    const isProcessing = job.status === 'processing';
    const isFailed = job.status === 'failed';
    const isCancelled = job.status === 'cancelled';
    const hasAction = ['scheduled', 'processing', 'completed', 'failed', 'cancelled'].includes(job.status);
    const prompt = inWords(getDisplayPrompt(job));
    const color = getUserColor(job.user_id);
    const genMs = getGenerationMs(job);
    const card = workflowsById?.[job.workflow_id];

    const requestAction = (e) => {
        e.stopPropagation();
        onRequestAction(jobAction(job, isMine));
    };

    const download = (e) => {
        e.stopPropagation();
        saveFile(getPrimaryDownloadFilename(job));
    };

    // An example is there to be looked at: what went in, what came out, and what it shows.
    // Its time and its "completed" say nothing of it.
    const isExample = job.user_id === 'examples' && job.status === 'completed';

    return (
        <Card
            className={`group relative overflow-hidden transition-all duration-300 hover:scale-[1.02] cursor-pointer ${isSelected ? 'ring-2 ring-primary border-primary/50' : 'hover:border-primary/30'}`}
            onClick={() => onOpen(job)}
        >
            {(hasAction || isMine) && (
                <div className="absolute top-0 right-0 flex items-center z-10">
                    {hasAction && (
                        <button
                            onClick={requestAction}
                            className="p-1.5 bg-danger/10 text-danger hover:bg-danger hover:text-on-primary transition-colors rounded-bl-lg border-l border-b border-danger/20"
                            title={isMine ? jobAction(job, isMine).title : 'Admin password required'}
                        >
                            <X size={12} />
                        </button>
                    )}
                    {isMine && (
                        <div className="p-1 px-2 bg-primary/20 text-primary text-[8px] font-bold uppercase tracking-tighter rounded-bl-lg border-l border-b border-primary/20">
                            Yours
                        </div>
                    )}
                </div>
            )}

            {isExample ? (
                <div className="-m-3 flex flex-col gap-2">
                    <div className="aspect-[3/2] bg-background rounded-lg border border-border/50 overflow-hidden">
                        <ExampleTile job={job} card={card} />
                    </div>
                    <button type="button" className="text-left px-1 rounded outline-none focus-visible:ring-2 focus-visible:ring-primary">
                        <span className="block text-sm font-semibold text-foreground leading-snug line-clamp-2">{firstClause(job.batch_label) || card?.title || job.workflow_id}</span>
                        <span className="block text-[11px] text-muted truncate">{[job.batch_label ? cardLabel(card, job.workflow_id) : card?.name, specialityLabel(job.speciality)].filter(Boolean).join(' · ')}</span>
                    </button>
                </div>
            ) : <div className="flex flex-col h-full space-y-4">
                <div className="flex justify-between items-start">
                    <div className="space-y-1">
                        <div className="flex items-center space-x-2">
                            <Clock size={12} className="text-muted" />
                            <span className="text-[10px] font-mono text-muted">{new Date(job.time_slot).toLocaleTimeString()}</span>
                        </div>
                        <Badge variant={statusBadgeVariant(job.status)}>
                            {job.status}
                        </Badge>
                    </div>
                    <span className="text-[10px] text-muted font-mono">#{job.id.substring(0, 6)}</span>
                </div>

                <div className="flex-1 aspect-[4/3] bg-background rounded-lg border border-border/50 flex items-center justify-center overflow-hidden relative shadow-inner">
                    {job.status === 'completed' ? (
                        <div className="relative w-full h-full group/img">
                            <ResultTile job={job} resultViewer={card?.resultViewer} play />
                            <button
                                onClick={download}
                                className="absolute bottom-2 right-2 p-2 rounded-full bg-black/60 hover:bg-primary text-white backdrop-blur-md opacity-0 group-hover/img:opacity-100 focus-visible:opacity-100 transition-all duration-300 scale-75 group-hover/img:scale-100 shadow-lg border border-white/10"
                                title="Download Image"
                            >
                                <Download size={14} />
                            </button>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center text-muted/20 w-full px-4">
                            {isFailed
                                ? <AlertTriangle size={32} className="text-danger/60" />
                                : <Sparkles size={32} className={isProcessing ? 'animate-pulse text-primary/50' : ''} />}
                            <span className={`text-[10px] mt-2 font-medium ${isFailed ? 'text-danger' : isCancelled ? 'text-muted' : ''}`}>
                                {isProcessing
                                    ? (job.current_node ? `Executing: ${job.current_node}` : 'Generating...')
                                    : isFailed ? 'Failed' : isCancelled ? 'Cancelled' : 'Pending'}
                            </span>
                            {/* Why it failed, in plain words: ComfyUI's errors
                                are rewritten on the server where ComfyQ knows
                                the case (errorMessages.humanizeFailure), and
                                ComfyQ's own reason codes (server-restart, …) by
                                failureText. The raw reason stays in the tooltip. */}
                            {(isFailed || job.status === 'cancelled') && job.error_reason && (
                                <span
                                    className="text-[10px] mt-1 text-danger/80 text-center line-clamp-3 break-words"
                                    title={job.error_reason}
                                >
                                    {failureText(job.error_reason)}
                                </span>
                            )}
                            {isProcessing && job.progress && (
                                <div className="w-full mt-4">
                                    <ProgressViz
                                        progress={job.progress}
                                        etaSeconds={computeEtaSeconds(job, workflowsById, workflowInfo)}
                                        size="sm"
                                    />
                                </div>
                            )}
                        </div>
                    )}
                    {isProcessing && !job.progress && (
                        <div className="absolute bottom-0 left-0 right-0 p-2">
                            <ProgressViz progress={null} currentNode={job.current_node} size="sm" />
                        </div>
                    )}
                </div>

                {/* A button, so that the keyboard can open the job: its click
                    reaches the card, which opens it. */}
                <button type="button" className="block w-full text-left rounded outline-none focus-visible:ring-2 focus-visible:ring-primary">
                    <span className="text-xs text-slate-300 line-clamp-2 italic leading-relaxed">
                        {prompt ? `"${prompt}"` : <span className="text-muted not-italic">no prompt</span>}
                    </span>
                </button>

                <div className="flex items-center justify-between pt-2 border-t border-border/30 gap-2">
                    {/* The name keeps its place; the workflow's label is what shrinks. */}
                    <div className="flex items-center space-x-1.5 overflow-hidden shrink-0 max-w-[45%]" title={`User: ${job.user_id || 'anonymous'}`}>
                        <div className="w-3 h-3 rounded-full shrink-0 ring-1 ring-black/30" style={{ backgroundColor: color.dot }} />
                        <span className="text-[10px] truncate font-medium" style={{ color: color.ring }}>
                            {isMine ? 'You' : job.user_id}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                        {job.status === 'completed' && genMs != null && (
                            <span className="flex items-center gap-1 text-[10px] text-muted whitespace-nowrap shrink-0" title="Time to generate">
                                <Clock size={10} />{formatDuration(genMs)}
                            </span>
                        )}
                        <WorkflowChip workflowId={job.workflow_id} workflowsById={workflowsById} />
                    </div>
                </div>
            </div>}
        </Card>
    );
});

export default JobCard;
