import React, { useState } from 'react';
import { Box, FileText, Globe, Image as ImageIcon, Layers, Maximize2, Sparkles } from 'lucide-react';
import ModelViewer from './ui/ModelViewer';
import SplatViewer from './ui/SplatViewer';
import AudioPlayer from './ui/AudioPlayer';
import SoundList from './ui/SoundList';
import ImageGallery from './ui/ImageGallery';
import ImageZoomViewer from './ui/ImageZoomViewer';
import PanoramaViewer from './ui/PanoramaViewer';
import Whole from './ui/Whole';
import LayerComposer from './LayerComposer';
import { getImageUrl, extOf } from '../utils/api';
import { deriveViewLabel, readResult } from '../utils/jobDisplay';
import { layerName } from '../utils/layerCompose';

const named = (o) => ({ filename: o.filename, label: o.label || deriveViewLabel(o.filename) });

// The result of a job, large, each kind in its own viewer. The result window of the page
// (ImageLightbox.jsx) and the large view of Discovery (src/discovery/view.jsx) are this.
//
// `resultViewer`: the card's own viewer ('layers'). `instead`: shown in the place of the
// result when there is none. `fill`: take the height of the parent, not a square.
// Give it `key={job.id}`: what is open belongs to one job.
const ResultView = ({ job, resultViewer = null, instead = null, fill = false }) => {
    // Gallery tab for 3D jobs that ship both a splat and a mesh (TripoSplat).
    const [view, setView] = useState('splat'); // 'splat' | 'mesh'
    const [zoom, setZoom] = useState(null);     // the picture in the full-size pan/zoom inspector
    // A single 2:1 picture can be an equirectangular panorama: offer a 360° view.
    const [isWide, setWide] = useState(false);
    const [showPano, setPano] = useState(false);
    // "Arrange layers" for a card whose outputs are RGBA layers (meta resultViewer: 'layers').
    const [arrange, setArrange] = useState(false);

    const r = instead ? { type: null } : readResult(job, resultViewer);
    const is3D = r.type === 'model3d', isLayerJob = r.type === 'layers', isSingleImage = r.type === 'picture';
    const url = r.file && getImageUrl(r.file.filename);
    // Falls back to whichever exists when only one is present, so the toggle never lands
    // on an empty pane.
    const activeView = !r.splat ? 'mesh' : !r.mesh ? 'splat' : view;
    // Discovery opens on the main ones (the colour of a material, not its shadows).
    // Layers: first the picture they make together, since the front one alone is often almost
    // empty. Then each, with the name it has in "Arrange layers"; the job has the front one first.
    const gallery = isLayerJob
        ? [{ layers: r.pictures.map(o => o.filename).reverse(), label: 'All the layers' }, ...r.pictures.map((o, i, { length }) => ({ ...named(o), label: layerName(i, length) }))]
        : (fill ? [...r.main || [], ...(r.pictures || []).filter(o => !r.main?.includes(o))] : r.pictures || []).map(named);
    const besideFilm = r.type === 'film' ? r.pictures : [];
    const corner = 'on-black flex items-center gap-1.5 px-3 py-2 rounded-lg bg-black/60 hover:bg-primary hover:text-on-primary text-white backdrop-blur-md border border-white/10 text-xs transition-colors';

    return (
        <div className={`relative group ${fill ? 'h-full flex flex-col' : ''}`}>
            {/* Gallery toggle — only when the job has both a splat and a mesh. */}
            {is3D && r.splat && r.mesh && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex rounded-lg overflow-hidden border border-white/10 bg-black/60 backdrop-blur-md text-xs">
                    {[['splat', Sparkles, 'Splat'], ['mesh', Box, 'Mesh']].map(([key, Icon, name]) => (
                        <button key={key} onClick={() => setView(key)}
                            className={`flex items-center gap-1.5 px-3 py-1.5 transition-colors ${activeView === key ? 'bg-primary text-on-primary' : 'text-white/70 hover:text-white'}`}
                        >
                            <Icon size={12} /> {name}
                        </button>
                    ))}
                </div>
            )}
            <div className={`${fill ? 'flex-1 min-h-0' : 'aspect-square shadow-2xl'} ${is3D || r.type === 'text' ? 'bg-background' : 'on-black bg-black'} rounded-xl overflow-hidden border border-white/10 flex items-center justify-center`}>
                {instead || (is3D ? (
                    activeView === 'splat'
                        ? <SplatViewer url={getImageUrl(r.splat.filename)} />
                        : <ModelViewer url={getImageUrl(r.mesh.filename)} />
                ) : r.type === 'sounds' ? (
                    <SoundList sounds={r.sounds} />
                ) : r.type === 'sound' ? (
                    <AudioPlayer url={url} filename={r.file.filename} />
                ) : r.type === 'pictures' || isLayerJob ? (
                    <ImageGallery images={gallery} after={isLayerJob && (
                        <button onClick={() => setArrange(true)} title="See every layer in place, and move, scale or rotate each one" className={`shrink-0 ${corner}`}>
                            <Layers size={14} /> Arrange layers
                        </button>
                    )} />
                ) : r.type === 'film' ? (
                    <video
                        src={url}
                        className="w-full h-full object-contain"
                        controls
                        autoPlay
                        loop
                    />
                ) : r.type === 'text' ? (
                    <div className="w-full h-full overflow-y-auto custom-scrollbar p-5 text-left bg-background">
                        <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{r.text}</p>
                    </div>
                ) : showPano ? (
                    <PanoramaViewer url={url} />
                ) : isSingleImage ? (
                    <div onClick={() => setZoom(r.file)} title="Click to inspect at full size" className="w-full h-full cursor-zoom-in">
                        <Whole file={r.file.filename} alt="Full Preview" onShape={(shape) => setWide(Math.abs(shape - 2) < 0.01)} />
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-2 text-sm text-muted">
                        <FileText size={32} />
                        {r.file ? `A .${extOf(r.file.filename)} file: download it to open it` : 'Nothing to show'}
                    </div>
                ))}
            </div>

            {besideFilm.length > 0 && (
                <figure className="mt-3 flex flex-wrap items-end gap-3">
                    {besideFilm.map(o => (
                        <button key={o.filename} type="button" onClick={() => setZoom(o)} title="Click to inspect at full size"
                            className="rounded-lg overflow-hidden border border-border hover:border-primary/60 cursor-zoom-in">
                            <img src={getImageUrl(o.filename)} alt="Saved with the film" className={`${fill ? 'h-20' : 'h-36'} w-auto`} />
                        </button>
                    ))}
                    <figcaption className="text-xs text-muted">Saved with the film</figcaption>
                </figure>
            )}

            {isLayerJob && arrange && (
                <LayerComposer files={r.pictures.map(o => o.filename)} jobId={job.id} onClose={() => setArrange(false)} />
            )}
            {isSingleImage && isWide && (
                <button
                    onClick={() => setPano(!showPano)}
                    title={showPano ? 'Back to the flat picture' : 'Look around inside this 2:1 panorama'}
                    className={`absolute bottom-3 left-3 ${corner}`}
                >
                    {showPano ? <><ImageIcon size={14} /> Flat picture</> : <><Globe size={14} /> View in 360°</>}
                </button>
            )}
            {/* Inspect at full size — designers check detail here before
                downloading. Only for the plain single-image case; the
                multi-image gallery ships its own zoom button. */}
            {isSingleImage && !showPano && (
                <button
                    onClick={() => setZoom(r.file)}
                    title="Inspect at full size (zoom & pan)"
                    className={`absolute bottom-3 right-3 ${corner}`}
                >
                    <Maximize2 size={14} /> Full size
                </button>
            )}
            {zoom && <ImageZoomViewer images={[named(zoom)]} onClose={() => setZoom(null)} />}
        </div>
    );
};

export default ResultView;
