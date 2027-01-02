import React, { useEffect, useState } from 'react';
import { Box } from 'lucide-react';
import ModelViewer from './ModelViewer';
import SplatViewer from './SplatViewer';
import { useInView } from '../../hooks/useInView';
import { isSplat } from '../../utils/api';
import { useViewerSlot } from '../../utils/viewerSlots';

// A 3D model or a splat in a grid: its picture, and the viewer over it as soon as the grid has a
// place for it (utils/viewerSlots.js). The picture is the one drawn with the examples
// (`still`), or the one its own viewer leaves here: a model keeps its face when its
// viewer goes, and has it at once the next time.
const faces = new Map();                                     // url -> picture

const LiveModel = ({ url, still = null, className = '' }) => {
    const Viewer = isSplat(url) ? SplatViewer : ModelViewer;
    const [ref, inView] = useInView({ rootMargin: '0px' });
    const [hot, setHot] = useState(false);               // the pointer is on it
    const [drawn, setDrawn] = useState(false);
    const [broken, setBroken] = useState(false);         // the still is not there: only its address was known
    const picture = (!broken && still) || faces.get(url) || null;
    const [live, settled] = useViewerSlot({ wanted: inView, hot, bare: !picture });
    useEffect(() => { if (!live) setDrawn(false); }, [live]);
    return (
        <div ref={ref} className={`relative w-full h-full model-ground overflow-hidden ${className}`}
            onPointerEnter={() => setHot(true)} onPointerLeave={() => setHot(false)}>
            {live && (
                <Viewer url={url} compact turning={hot} className="!absolute inset-0"
                    onReady={(canvas) => {
                        if (!faces.has(url)) faces.set(url, canvas.toDataURL('image/webp', 0.85));
                        setDrawn(true); settled();
                    }}
                    onFail={settled} />
            )}
            {!drawn && (picture
                ? <img src={picture} alt="" onError={() => setBroken(true)} className="absolute inset-0 w-full h-full object-contain pointer-events-none model-ground" />
                : !live && <div className="absolute inset-0 flex items-center justify-center text-foreground/60"><Box size={24} /></div>)}
        </div>
    );
};

export default LiveModel;
