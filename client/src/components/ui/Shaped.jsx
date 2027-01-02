import React from 'react';

// The largest box of this shape (width / height) that fits in its parent, in its middle:
// what `object-fit: contain` does for a picture, for an element that must have the
// picture's own edges (a checkerboard behind it, a sign in its corner). cqw and cqh are
// the parent's. A hairline keeps a dark picture's edge on a dark page, and a white one's on a
// white page. Hidden until the shape is known.
const Shaped = ({ ratio, className = '', children }) => (
    <span className="w-full h-full grid place-items-center" style={{ containerType: 'size' }}>
        <span className={`relative block rounded-[3px] overflow-hidden outline outline-1 -outline-offset-1 outline-foreground/15 ${className}`}
            style={ratio ? { width: `min(100cqw, ${ratio * 100}cqh)`, aspectRatio: ratio } : { visibility: 'hidden' }}>
            {children}
        </span>
    </span>
);

export default Shaped;
