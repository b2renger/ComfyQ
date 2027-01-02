import React, { useCallback, useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import Shaped from './Shaped';
import { useInView } from '../../hooks/useInView';
import { filmStill } from '../../utils/filmStill';
import { formatDuration } from '../../utils/jobDisplay';

/** Does the window show? Minimised, or behind another tab, it does not. */
function useWindowShows() {
    const [shows, setShows] = useState(!document.hidden);
    useEffect(() => {
        const say = () => setShows(!document.hidden);
        document.addEventListener('visibilitychange', say);
        return () => document.removeEventListener('visibilitychange', say);
    }, []);
    return shows;
}

// A film in a tile: a picture of it that shows something, and the film itself, from its
// start, while `playing` holds (the pointer is on the tile), or, `alone`, for as long as it
// is on the screen. `small`: one of the things that went in.
const FilmPreview = ({ url, playing = false, alone = false, small = false }) => {
    const [near, inView] = useInView({ once: true });
    const [here, onScreen] = useInView({ rootMargin: '0px' });
    const ref = useCallback((el) => { near(el); here(el); }, [near, here]);
    const shows = useWindowShows();
    const [still, setStill] = useState(undefined);          // undefined: not looked at yet; null: it cannot be read
    const [shape, setShape] = useState(16 / 9);           // of a film that stands for itself
    useEffect(() => {
        if (!inView) return undefined;
        let gone = false;
        filmStill(url).then(s => { if (!gone) setStill(s); });
        return () => { gone = true; };
    }, [url, inView]);
    const moves = (playing || (alone && onScreen && shows)) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const layer = 'absolute inset-0 w-full h-full';
    // The sign stands under the film, never on it: a poster that moves has its date down there.
    const sign = !small && !alone;
    return (
        <span ref={ref} className="w-full h-full flex flex-col">
            <span className="flex-1 min-h-0">
                {still === undefined && !moves ? <span className="w-full h-full flex items-center justify-center text-muted/50"><Play size={small ? 10 : 20} /></span> : (
                    <Shaped ratio={still?.ratio || shape} className="bg-[#000]">
                        {still && <img src={still.src} alt="" className={layer} />}
                        {(moves || still === null) && (
                            <video key={moves ? 'plays' : 'stands'} src={moves ? url : `${url}#t=1`} className={layer}
                                muted loop playsInline autoPlay={moves} preload="metadata"
                                onLoadedMetadata={(e) => setShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight || 1)} />
                        )}
                        {small && <span className="absolute bottom-0.5 right-0.5 p-0.5 rounded-full bg-[#000a] text-[#fff] pointer-events-none"><Play size={7} className="fill-current" /></span>}
                    </Shaped>
                )}
            </span>
            {sign && (
                <span className="shrink-0 pt-1 flex items-center justify-center gap-1 text-[10px] leading-none text-muted">
                    <Play size={8} className="fill-current" />
                    {still?.seconds >= 1 ? formatDuration(still.seconds * 1000) : 'film'}
                </span>
            )}
        </span>
    );
};

export default FilmPreview;
