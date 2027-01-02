import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Box, FileText, Globe, Music } from 'lucide-react';
import FilmPreview from './ui/FilmPreview';
import ImageZoomViewer from './ui/ImageZoomViewer';
import LiveModel from './ui/LiveModel';
import Layers from './ui/Layers';
import Whole from './ui/Whole';
import SoundList from './ui/SoundList';
import { getImageUrl, getInputUrl, extOf, fileName, isModel3d } from '../utils/api';
import { deriveViewLabel, exampleInputs, inWords, kindOf, readResult } from '../utils/jobDisplay';
import { isMask, pixels } from '../utils/pixels';

// One job at a glance, for a grid: what went in, small, an arrow, and the result, whole,
// drawn by the components of the result window in their compact form.
//
//   <ResultTile job={wireJob} inputs={[{ kind, filename, text, label, still }]} resultViewer="layers" />
//
// It fills its box. A click that no control used is the parent's. `play`: a film does not
// wait for the pointer (for a page with a few tiles only).

/** How many columns show `n` pictures of this shape the largest in a box of that shape. */
function columnsFor(n, picture, box) {
    let best = 1, size = 0;
    for (let cols = 1; cols <= n; cols++) {
        const width = Math.min(box / cols, picture / Math.ceil(n / cols));      // of one picture, the box being 1 high
        if (width > size * 1.001) { best = cols; size = width; }
    }
    return best;
}

const MOST = 9;                                   // pictures in a mosaic
const Mosaic = ({ pictures }) => {
    const box = useRef(null);
    const [shape, setShape] = useState(4 / 3);
    const [room, setRoom] = useState(4 / 3);
    useLayoutEffect(() => {
        const ro = new ResizeObserver(([e]) => setRoom(e.contentRect.width / e.contentRect.height || 1));
        ro.observe(box.current);
        return () => ro.disconnect();
    }, []);
    const [masks, setMasks] = useState([]);
    const rest = pictures.filter(o => !masks.includes(o.filename));
    const shown = (rest.length ? rest : pictures).slice(0, MOST), names = namesOf(shown);
    const unnamed = (i) => pictures.length < 5 && !names[i];
    return (
        <span ref={box} className="w-full h-full grid gap-1 [grid-auto-rows:minmax(0,1fr)]" style={{ gridTemplateColumns: `repeat(${columnsFor(shown.length, shape, room)}, minmax(0, 1fr))` }}>
            {shown.map((o, i) => (
                <span key={o.filename} className="relative min-w-0 min-h-0">
                    <Whole file={o.filename} alt={names[i]} onShape={(ratio, img) => {
                        if (!i) setShape(ratio);
                        if (unnamed(i) && isMask(pixels(img, 24, false))) setMasks(m => [...m, o.filename]);
                    }}>
                        {names[i] && <Tag className="bottom-0.5 left-0.5 !text-[9px] !px-1.5 !py-0 max-w-[calc(100%-4px)]"><span className="truncate">{names[i]}</span></Tag>}
                    </Whole>
                </span>
            ))}
        </span>
    );
};

// "tatami ao, tatami height…" -> "ao, height…": a word several of them begin with is the
// card's, and says nothing here.
function namesOf(pictures) {
    const names = pictures.map(o => o.label || deriveViewLabel(o.filename)), first = names.map(n => n.split(' ')[0]);
    return names.map((n, i) => (n.includes(' ') && first.filter(f => f === first[i]).length > 1 ? n.slice(first[i].length + 1) : n));
}

const Tag = ({ children, className = '' }) => (
    <span className={`absolute flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#000a] text-[#fff] text-[10px] font-medium pointer-events-none ${className}`}>{children}</span>
);

// A model of Gemma answers in Markdown: its signs are noise at this size.
const plain = (text) => String(text).replace(/^#+ |\*\*|^\s*[-*] /gm, '').trim();

const Words = ({ text, small = false }) => (small
    ? <span className="shrink-0 line-clamp-6 text-left text-[10px] leading-[1.35] italic text-muted whitespace-pre-line break-words">{plain(inWords(text)).slice(0, 240)}</span>
    : <span className="block w-full h-full overflow-hidden px-4 py-2 text-left text-xs leading-relaxed text-foreground whitespace-pre-line break-words [mask-image:linear-gradient(#000_75%,transparent)]">{plain(text).slice(0, 1200)}</span>
);

/** A few words under a picture, never on it. */
const Under = ({ says, children }) => (
    <span className="w-full h-full flex flex-col">
        <span className="flex-1 min-h-0">{children}</span>
        {says && <span className="shrink-0 pt-1 text-center text-[10px] leading-none text-muted">{says}</span>}
    </span>
);

const Sign = ({ icon: Icon, children }) => (
    <span className="w-full h-full flex flex-col items-center justify-center gap-1 text-muted">
        <Icon size={18} />
        {children && <span className="max-w-full px-1 text-[9px] uppercase tracking-wider truncate">{children}</span>}
    </span>
);

/** One of the things that went in: small in a tile, and `large` a little less so, to be used. */
export const Input = ({ it, large = false }) => {
    const kind = kindOf(it), url = it.filename && getImageUrl(it.filename);
    const [zoom, setZoom] = useState(false);
    const [broken, setBroken] = useState(false);     // its still is not there
    if (kind === 'text') return large
        ? <p className="w-72 h-28 shrink-0 overflow-y-auto custom-scrollbar rounded-lg border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-foreground whitespace-pre-line">{it.text}</p>
        : <Words text={it.text} small />;
    const isPicture = kind === 'image' || kind === 'svg';
    const box = large ? `h-28 shrink-0 overflow-hidden rounded-lg border border-border ${kind === 'audio' ? 'w-64' : kind === 'video' ? 'w-44' : 'w-32'}` : 'block w-full aspect-square min-h-0 shrink';
    const body = isPicture ? <Whole file={it.filename} />
        : kind === 'video' ? (large ? <video src={url} controls preload="metadata" className="w-full h-full object-contain bg-[#000]" /> : <FilmPreview url={url} small />)
        : kind === 'audio' && large ? <span className="block h-full px-3"><SoundList sounds={[{ filename: it.filename, label: it.label }]} compact /></span>
        : kind === 'model3d' && large ? <LiveModel url={url} still={it.still && getImageUrl(it.still)} />
        : kind === 'model3d' && it.still && !broken ? <span className="block w-full h-full rounded-[3px] model-ground"><img src={getImageUrl(it.still)} alt="" loading="lazy" onError={() => setBroken(true)} className="w-full h-full object-contain" /></span>
        : <Sign icon={kind === 'audio' ? Music : ['model3d', 'splat'].includes(kind) ? Box : FileText}>{kind === 'audio' ? 'sound' : extOf(it.filename)}</Sign>;
    if (!large || !isPicture) return <span className={box}>{body}</span>;
    return <>
        <button type="button" onClick={() => setZoom(true)} title="Click to inspect at full size" className={`${box} p-1 cursor-zoom-in hover:border-primary/60`}>{body}</button>
        {zoom && <ImageZoomViewer images={[{ filename: it.filename, label: it.label }]} onClose={() => setZoom(false)} />}
    </>;
};

const Result = ({ job, resultViewer, hot, play }) => {
    const r = readResult(job, resultViewer), url = r.file && getImageUrl(r.file.filename);
    const [wide, setWide] = useState(false);
    switch (r.type) {
        case 'model3d': {
            // A card that gives a splat gives its mesh too, and the mesh is the rough one.
            const o = r.splat || r.mesh;
            return <LiveModel url={getImageUrl(o.filename)} still={o.still && getImageUrl(o.still)} />;
        }
        case 'film': return <FilmPreview url={url} playing={hot} alone={play} />;
        case 'layers': return <Under says={`${r.pictures.length} layers`}><Layers files={r.pictures.map(o => o.filename).reverse()} apart={!hot} /></Under>;
        case 'pictures': return r.main.length > 1
            ? <Under says={r.main.length > MOST && `${r.main.length} pictures`}><Mosaic pictures={r.main} /></Under>
            : <Whole file={r.main[0].filename} />;
        case 'picture': return (
            <Under says={wide && /panorama|360/i.test(job.workflow_id || '') && <span className="inline-flex items-center gap-1"><Globe size={10} /> 360° view</span>}>
                <Whole file={r.file.filename} onShape={(x) => setWide(Math.abs(x - 2) < 0.01)} />
            </Under>
        );
        case 'sounds':
        case 'sound': return <SoundList sounds={r.sounds} compact />;
        case 'text': return <Words text={r.text} />;
        case 'file': return <Sign icon={FileText}>{extOf(r.file.filename)}</Sign>;
        default: return <Sign icon={FileText}>nothing to show</Sign>;
    }
};

const SHOWN = 3;
const ResultTile = ({ job, inputs = [], resultViewer = null, play = false, className = '' }) => {
    const [hot, setHot] = useState(false);           // the pointer is on it
    // Files say more than words at this size: the words come last, when there is room.
    const all = [...inputs.filter(i => kindOf(i) !== 'text'), ...inputs.filter(i => kindOf(i) === 'text' && i.text)];
    const left = all.slice(0, SHOWN);
    return (
        <div className={`w-full h-full min-h-0 flex items-stretch gap-1.5 p-2 ${className}`} onPointerEnter={() => setHot(true)} onPointerLeave={() => setHot(false)}>
            {left.length > 0 && <>
                <div className="w-[24%] max-w-[132px] shrink-0 min-h-0 flex flex-col justify-center gap-1.5 overflow-hidden">
                    {left.map((it, i) => <Input key={it.filename || i} it={it} />)}
                    {all.length > SHOWN && <span className="text-[10px] text-muted text-center">+{all.length - SHOWN}</span>}
                </div>
                <ArrowRight size={14} className="text-muted shrink-0 self-center" aria-hidden="true" />
            </>}
            <div className="relative flex-1 min-w-0 rounded-md overflow-hidden">
                <Result job={job} resultViewer={resultViewer} hot={hot} play={play} />
            </div>
        </div>
    );
};

// The picture drawn of an example's 3D file (tools/maintenance/example_stills.cjs).
const withStill = (o) => (isModel3d(o.filename) ? { ...o, still: `comfyq_stills/${fileName(o.filename)}.webp` } : o);

/** An example of this machine, as its page knows it. `card`: its line in the library. */
export const ExampleTile = ({ job, card, className }) => {
    const { shown, inputs } = useMemo(() => ({
        shown: { ...job, outputs: (job.outputs || []).map(withStill) }, inputs: exampleInputs(job, getInputUrl).map(withStill),
    }), [job]);
    return <ResultTile job={shown} inputs={inputs} resultViewer={card?.resultViewer} className={className} />;
};

export default ResultTile;
