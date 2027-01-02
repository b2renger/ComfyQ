import React, { useState } from 'react';
import { ImageOff } from 'lucide-react';
import Shaped from './Shaped';
import { getImageUrl } from '../../utils/api';
import { groundOf, lookAt } from '../../utils/pixels';

// A picture whole in its box, never cropped, on a ground that shows where it is
// transparent (groundOf). `onShape(ratio, img)` when it is there. `children`: signs on it.
// Its pixels are read, which another machine must allow: one that does not still shows
// its picture.
const Whole = ({ file, alt = '', onShape = null, children = null }) => {
    const [ratio, setRatio] = useState(0);
    const [failed, setFailed] = useState(0);
    if (failed > 1) return <span className="w-full h-full flex items-center justify-center text-muted/60" title="This picture is no longer there"><ImageOff size={18} /></span>;
    return (
        <Shaped ratio={ratio} className={groundOf(file)}>
            <img key={failed} src={getImageUrl(file)} alt={alt} loading="lazy" draggable={false} className="absolute inset-0 w-full h-full"
                crossOrigin={failed ? undefined : 'anonymous'}
                onError={() => setFailed(n => n + 1)}
                onLoad={(e) => {
                    const r = e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || 1;
                    lookAt(file, e.currentTarget);
                    setRatio(r);
                    onShape?.(r, e.currentTarget);
                }} />
            {children}
        </Shaped>
    );
};

export default Whole;
