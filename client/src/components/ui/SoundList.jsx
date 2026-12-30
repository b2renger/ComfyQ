import React, { useRef } from 'react';
import { Download } from 'lucide-react';
import { getImageUrl, getDownloadUrl } from '../../utils/api';

// A job that made several sounds (a song split into its voice, drums, bass and the
// rest): one player and one download each. Starting one pauses the others.
//
// `sounds`: [{ filename, label }], from getSounds (utils/jobDisplay.js).
const SoundList = ({ sounds }) => {
    const box = useRef(null);
    const alone = (e) => box.current.querySelectorAll('audio').forEach(a => { if (a !== e.currentTarget) a.pause(); });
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
                                    download={filename.split('/').pop()}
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
