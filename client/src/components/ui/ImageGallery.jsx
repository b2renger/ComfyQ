import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Maximize2 } from 'lucide-react';
import { saveFile } from '../../utils/saveFile';
import ImageZoomViewer from './ImageZoomViewer';
import Layers from './Layers';
import Whole from './Whole';

// Multi-image gallery for jobs that emit N images (Qwen multi-angle, batch
// outputs, …). A large main image fills the square, with prev/next arrows, a
// "k / N" counter, an optional per-image label, a download button for the
// current view, and a horizontal thumbnail strip to jump around.
//
// `images`: [{ filename, label }], or { layers, label } for several files shown as one
// picture (Layers.jsx): that one is no file, so it has no download. `after`: what stands
// at the end of the row. Lives in the lightbox media area (one
// instance), so a plain <img> per view is fine — no virtualization needed for
// the handful of outputs these workflows produce.
const One = ({ im, alt }) => (im.layers ? <Layers files={im.layers} /> : <Whole file={im.filename} alt={im.label || alt} />);

const ImageGallery = ({ images, after = null }) => {
    const [idx, setIdx] = useState(0);
    const [zoom, setZoom] = useState(false);   // full-size pan/zoom inspector
    const n = images.length;
    const i = Math.min(idx, n - 1);
    const cur = images[i];
    const together = images[0].layers ? 1 : 0;
    const go = (d) => setIdx((i + d + n) % n);

    const downloadCurrent = (e) => {
        e.stopPropagation();
        saveFile(cur.filename);
    };

    return (
        <div className="w-full h-full flex flex-col bg-black">
            <div className="relative flex-1 min-h-0 flex items-center justify-center">
                <div onClick={(e) => { e.stopPropagation(); setZoom(true); }} title="Click to inspect at full size" className="w-full h-full cursor-zoom-in">
                    <One key={i} im={cur} alt={`View ${i + 1}`} />
                </div>

                {cur.label && (
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/60 backdrop-blur-md text-[11px] font-medium text-white first-letter:uppercase">
                        {cur.label}
                    </span>
                )}
                <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/60 backdrop-blur-md text-[11px] font-mono text-white/80">
                    {cur.layers ? `${cur.layers.length} layers` : `${i + 1 - together} / ${n - together}`}
                </span>
                <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
                    <button
                        onClick={(e) => { e.stopPropagation(); setZoom(true); }}
                        title="Inspect at full size (zoom & pan)"
                        className="p-2 rounded-full bg-black/60 hover:bg-primary text-white backdrop-blur-md transition-colors"
                    >
                        <Maximize2 size={16} />
                    </button>
                    {!cur.layers && (
                        <button
                            onClick={downloadCurrent}
                            title="Download this view"
                            className="p-2 rounded-full bg-black/60 hover:bg-primary text-white backdrop-blur-md transition-colors"
                        >
                            <Download size={16} />
                        </button>
                    )}
                </div>

                {n > 1 && (
                    <>
                        <button onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/50 hover:bg-black/80 text-white transition-colors">
                            <ChevronLeft size={20} />
                        </button>
                        <button onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/50 hover:bg-black/80 text-white transition-colors">
                            <ChevronRight size={20} />
                        </button>
                    </>
                )}
            </div>

            <div className="shrink-0 flex items-center gap-2 p-2 bg-black/40">
                <div className="flex-1 min-w-0 flex gap-1.5 overflow-x-auto custom-scrollbar">
                    {images.map((im, k) => (
                        <button
                            key={im.filename || 'layers'}
                            onClick={() => setIdx(k)}
                            title={im.label || undefined}
                            className={`shrink-0 w-14 h-14 rounded overflow-hidden border-2 transition-colors ${k === i ? 'border-primary' : 'border-transparent hover:border-white/30'}`}
                        >
                            <One im={im} alt={`View ${k + 1}`} />
                        </button>
                    ))}
                </div>
                {after}
            </div>

            {/* Full-size inspector — keeps the gallery's position, and its own
                arrows keep browsing the same set while zoomed in. */}
            {zoom && (
                <ImageZoomViewer
                    images={images}
                    index={i}
                    onIndexChange={setIdx}
                    onClose={() => setZoom(false)}
                />
            )}
        </div>
    );
};

export default ImageGallery;
