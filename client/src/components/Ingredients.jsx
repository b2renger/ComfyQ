import React from 'react';
import { Box, Brush, Check, ChevronRight, Film, Image as ImageIcon, Music, Table2, Type } from 'lucide-react';
import { ingredientsLine } from '../utils/ingredients';

// What a card needs, does and gives (owner, 2026-12-31: "a clear way to tell what
// ingredients are needed for the full process to happen"). `ingredients` comes from the
// server (server/workflows/cardIngredients.js), so the form, the scheduling page and
// Discovery say the same thing.

const ICONS = { image: ImageIcon, mask: Brush, video: Film, audio: Music, model3d: Box, text: Type, table: Table2 };
const KindIcon = ({ kind, className = '' }) => {
    const Icon = ICONS[kind] || Type;
    return <Icon size={14} className={`shrink-0 ${className}`} aria-hidden="true" />;
};

// The state of a line, in words: never by its colour alone. A box that still holds the
// card's example keeps "needed" or "optional", and says so under its hint.
const SAYS = { given: 'given', missing: 'needed', optional: 'optional', off: 'not used now' };

// "You give: a picture, a prompt. You get: a video."
export const IngredientsLine = ({ ingredients, className = '' }) => {
    if (!ingredients) return null;
    const { give, get } = ingredientsLine(ingredients);
    return (
        <span className={`block text-xs text-foreground/90 leading-relaxed ${className}`}>
            <span className="font-semibold text-foreground">You give:</span> {give}.{' '}
            <span className="font-semibold text-foreground">You get:</span> {get}.
        </span>
    );
};

const Heading = ({ children }) => (
    <h4 className="text-[10px] uppercase tracking-wider text-muted font-semibold">{children}</h4>
);

/**
 * The checklist at the top of the booking form.
 * `stateOf(key)`: utils/ingredients.js fieldState. `onPick(key)`: go to that field.
 */
const Ingredients = ({ ingredients, stateOf, onPick, open = false }) => {
    if (!ingredients) return null;
    const { needs, does, gets } = ingredients;
    const list = (
        <div className="space-y-3">
            {needs.length > 0 && (
                <div className="space-y-1">
                    <Heading>You give</Heading>
                    <ul className="space-y-1">
                        {needs.map(n => {
                            const state = stateOf(n.key);
                            const given = state === 'given';
                            return (
                                <li key={n.key}>
                                    <button type="button" onClick={() => onPick(n.key)} data-need={n.key} data-state={state}
                                        title="Go to this field"
                                        className="w-full text-left flex items-start gap-2.5 rounded-md border border-border bg-background/60 hover:border-primary/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary px-2.5 py-2 transition-colors">
                                        <span className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border flex items-center justify-center ${given ? 'bg-primary border-primary text-on-primary' : 'border-muted'}`} aria-hidden="true">
                                            {given && <Check size={11} strokeWidth={3} />}
                                        </span>
                                        <span className="flex-1 min-w-0">
                                            <span className="flex items-start gap-1.5 text-sm font-medium text-foreground leading-snug">
                                                <KindIcon kind={n.kind} className="text-primary mt-0.5" />
                                                <span className="flex-1 min-w-0">{n.label}</span>
                                                <span className={`shrink-0 text-[11px] leading-5 ${state === 'missing' ? 'font-semibold' : 'font-normal text-muted'}`}>
                                                    {SAYS[state] || (n.required ? 'needed' : 'optional')}
                                                </span>
                                            </span>
                                            {n.hint && <span className="block text-xs text-muted leading-relaxed break-words">{n.hint}</span>}
                                            {state === 'example' && <span className="block text-xs text-foreground/90 leading-relaxed">The box holds an example, used as it is until you change it.</span>}
                                        </span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
            <div className={`grid gap-3 ${does ? 'sm:grid-cols-2' : ''}`}>
                {does && (
                    <div className="space-y-1">
                        <Heading>ComfyQ does</Heading>
                        <p className="text-xs text-foreground/90 leading-relaxed break-words">{does}</p>
                    </div>
                )}
                <div className="space-y-1">
                    <Heading>You get</Heading>
                    <ul className="space-y-1">
                        {gets.map((g, i) => (
                            <li key={i} className="flex items-start gap-1.5 text-xs text-foreground/90 leading-relaxed">
                                <KindIcon kind={g.kind} className="text-primary mt-0.5" />
                                <span className="min-w-0 break-words">{g.label}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </div>
    );
    if (open) return <section aria-label="What this card needs" data-ingredients="open" className="rounded-lg border border-border bg-surface/40 p-3">{list}</section>;
    return (
        <details data-ingredients="folded" className="group rounded-lg border border-border bg-surface/40 p-3">
            <summary className="cursor-pointer select-none list-none flex items-start gap-1.5">
                <ChevronRight size={14} className="shrink-0 mt-0.5 text-muted transition-transform group-open:rotate-90" />
                <IngredientsLine ingredients={ingredients} className="min-w-0" />
            </summary>
            <div className="mt-3">{list}</div>
        </details>
    );
};

export default Ingredients;
