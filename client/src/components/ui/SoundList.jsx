import React, { useRef, useState } from 'react';
import { Download, Pause, Play } from 'lucide-react';
import { getImageUrl, getDownloadUrl, fileName } from '../../utils/api';
import { handedOver } from '../../utils/saveFile';

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// One sound on one line: the browser's own controls do not fit in the width of a tile.
const SoundLine = ({ url, name, onPlay }) => {
    const audio = useRef(null);
    const [plays, setPlays] = useState(false);
    const [at, setAt] = useState(0);
    const [length, setLength] = useState(0);
    return (
        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <button type="button" aria-label={`${plays ? 'Pause' : 'Play'} ${name}`} onClick={() => (plays ? audio.current.pause() : audio.current.play())}
                className="w-7 h-7 shrink-0 rounded-full bg-primary text-on-primary flex items-center justify-center hover:bg-primary-hover transition-colors">
                {plays ? <Pause size={12} className="fill-current" /> : <Play size={12} className="fill-current translate-x-px" />}
            </button>
            <div className="flex-1 min-w-0">
                <div className="flex justify-between gap-2 text-[11px] leading-tight text-foreground">
                    <span className="capitalize truncate">{name}</span>
                    <span className="text-muted tabular-nums">{clock(at || length)}</span>
                </div>
                <input type="range" aria-label={`Place in ${name}`} min={0} max={length || 1} step={0.1} value={at}
                    onChange={(e) => { audio.current.currentTime = Number(e.target.value); }} className="thin-range block w-full"
                    style={{ '--done': `${length ? (at / length) * 100 : 0}%` }} />
            </div>
            <audio ref={audio} src={url} preload="metadata" onLoadedMetadata={(e) => setLength(e.currentTarget.duration)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
                onPlay={(e) => { setPlays(true); onPlay(e); }} onPause={() => setPlays(false)} />
        </div>
    );
};

// A job that made several sounds (a song split into its voice, drums, bass and the
// rest): one player and one download each. Starting one pauses the others.
//
// `sounds`: [{ filename, label }], from getSounds (utils/jobDisplay.js).
// `compact`: in a tile, a line for each, without the downloads; using one does not open
// the tile.
const SoundList = ({ sounds, compact = false }) => {
    const box = useRef(null);
    const alone = (e) => box.current.querySelectorAll('audio').forEach(a => { if (a !== e.currentTarget) a.pause(); });
    if (compact) return (
        <div ref={box} className="w-full h-full overflow-y-auto custom-scrollbar flex flex-col">
            <div className="my-auto w-full space-y-2">
                {sounds.map(({ filename, label }, i) => <SoundLine key={filename} url={getImageUrl(filename)} name={label || (sounds.length > 1 ? `Sound ${i + 1}` : 'Sound')} onPlay={alone} />)}
            </div>
        </div>
    );
    return (
        <div ref={box} className="w-full h-full overflow-y-auto custom-scrollbar flex flex-col bg-gradient-to-br from-zinc-800 to-black p-4">
            <div className="my-auto space-y-4">
                {sounds.map(({ filename, label }, i) => {
                    const name = label || `Sound ${i + 1}`;
                    return (
                        <div key={filename} className="space-y-1.5">
                            <span className="block text-sm font-medium text-white capitalize">{name}</span>
                            <div className="flex items-center gap-2">
                                <audio src={getImageUrl(filename)} controls preload="metadata" onPlay={alone} aria-label={name} className="flex-1 min-w-0" />
                                <a
                                    href={getDownloadUrl(filename)}
                                    download={fileName(filename)}
                                    onClick={(e) => { if (handedOver(filename)) e.preventDefault(); }}
                                    title={`Download ${name}`}
                                    aria-label={`Download ${name}`}
                                    className="p-2 rounded-full bg-white/10 hover:bg-primary hover:text-on-primary text-white transition-colors"
                                >
                                    <Download size={16} />
                                </a>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default SoundList;
