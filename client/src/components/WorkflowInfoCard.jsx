import React from 'react';
import { Sparkles, ChevronRight, Eye } from 'lucide-react';
import Badge from './ui/Badge';
import PromptGuideLinks from './PromptGuideLinks';
import { IngredientsLine } from './Ingredients';
import Marked from './Marked';
import { ExampleTile } from './ResultTile';

// A workflow card as a student reads it (owner, 2026-11-04: "students just
// don't get them"). In order of what a student needs:
//   1. what it DOES, in plain words — meta `title` ("Repaint a marked area from
//      words"), large;
//   2. the full technical name, small, for anyone who knows the models;
//   3. a one- or two-sentence summary with no jargon;
//   4. what they give and what they get, in one line (not in the booking form, where
//      the checklist says it: `compact`);
//   5. the prompt guides;
//   6. the technical description, folded away under "How it works".
// Shared by the scheduling page and the booking form so the two cannot drift.
// `wf` = { name, title?, summary?, description?, category?, promptGuides?, ingredients?, busy? }.
// `specialityExamples`: this card's examples made for a field of study, already
// ordered and labelled (utils/specialities.js orderSpecialityExamples).
const WorkflowInfoCard = ({ wf, label = 'Active workflow', className = '', compact = false, example = null, onOpenExample = null, card = null, specialityExamples = [] }) => {
    if (!wf) return null;
    const title = wf.title || wf.name;
    const showName = wf.name && wf.name !== title;
    return (
        <div className={`rounded-lg bg-primary/5 border border-primary/20 p-3 space-y-1.5 ${className}`}>
            <div className="flex items-center gap-2 flex-wrap">
                <Sparkles size={12} className="text-primary shrink-0" />
                <span className="text-[10px] uppercase tracking-wider text-muted font-semibold">{label}</span>
                {wf.category && wf.category !== 'other' && (
                    <Badge variant="primary" className="text-[9px] py-0 h-4 uppercase">{wf.category}</Badge>
                )}
                {wf.busy && <span className="text-[10px] text-success">generating now</span>}
            </div>
            <h3 className={`${compact ? 'text-sm' : 'text-base'} font-semibold text-foreground leading-snug`}>{title}</h3>
            {showName && <p className="text-[11px] text-muted leading-snug -mt-1">{wf.name}</p>}
            {/* In the form, "ComfyQ does" says it (Ingredients.jsx). */}
            {wf.summary && !(compact && wf.ingredients?.does) && <p className="text-sm text-foreground/90 leading-relaxed">{wf.summary}</p>}
            {!compact && <IngredientsLine ingredients={wf.ingredients} />}
            {/* The card's example: one result from the library's test suite,
                chosen to show what this workflow does best, with a caption. */}
            {example && onOpenExample && (
                <div onClick={() => onOpenExample(example)}
                    className="flex flex-wrap items-center gap-x-3 rounded-md border border-border bg-background/60 hover:border-primary/50 cursor-pointer transition-colors">
                    <div className="w-64 max-w-full h-36 shrink-0"><ExampleTile job={example} card={card} /></div>
                    <button type="button" className="flex-1 min-w-[11rem] text-left px-2.5 py-2 text-xs leading-relaxed whitespace-normal">
                        <span className="font-semibold text-foreground"><Eye size={14} className="inline text-primary mr-1.5 -mt-0.5" />See an example</span>
                        {example.batch_label && <span className="text-muted line-clamp-4">{example.batch_label}</span>}
                    </button>
                </div>
            )}
            {/* Examples made for the school's fields of study, beside the showcase:
                a scenographer and a UX designer each see this card used on their
                own kind of project. */}
            {specialityExamples.length > 0 && onOpenExample && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-muted">Examples by speciality:</span>
                    {specialityExamples.map(({ job, label: name, mine }) => (
                        <button key={job.id} type="button" onClick={() => onOpenExample(job)}
                            title={job.batch_label || name}
                            className={`px-2 py-0.5 rounded-full border transition-colors ${mine
                                ? 'border-primary bg-primary/15 text-foreground font-semibold'
                                : 'border-border text-foreground hover:border-primary/50'}`}>
                            {name}
                        </button>
                    ))}
                </div>
            )}
            <PromptGuideLinks guides={wf.promptGuides} />
            {wf.description && (
                <details className="group">
                    <summary className="cursor-pointer select-none list-none inline-flex items-center gap-1 text-[11px] font-semibold text-muted hover:text-foreground">
                        <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
                        How it works — technical details
                    </summary>
                    <p className="mt-1.5 text-xs text-muted leading-relaxed whitespace-pre-wrap"><Marked text={wf.description} /></p>
                </details>
            )}
        </div>
    );
};

export default WorkflowInfoCard;
