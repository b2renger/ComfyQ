import React, { useState } from 'react';
import Shaped from './Shaped';
import { getImageUrl } from '../../utils/api';

// The layers of a picture, put back together as one. `files`: the back one first.
// `apart` (a tile, until the pointer is on it): they stand apart, from the background to
// the front, which says what the card did. Together they look like the picture that went in.
const Layers = ({ files, apart = false }) => {
    const [ratio, setRatio] = useState(0);
    const step = Math.min(13, 52 / files.length);
    return (
        <Shaped ratio={ratio} className={apart ? '!overflow-visible !outline-none' : ''}>
            {files.map((file, i) => (
                <img key={file} src={getImageUrl(file)} alt="" loading="lazy" draggable={false}
                    onLoad={i ? undefined : (e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || 1)}
                    className={`absolute inset-0 w-full h-full transition-transform duration-500 motion-reduce:transition-none ${i ? '' : 'checker'} ${apart ? 'outline outline-1 outline-foreground/25' : ''}`}
                    style={apart ? { transform: `translateX(${(i - (files.length - 1) / 2) * step}cqw) scale(0.78) perspective(700px) rotateY(-38deg)` } : undefined} />
            ))}
        </Shaped>
    );
};

export default Layers;
