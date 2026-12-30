import React, { useState } from 'react';

// A number box that never rewrites what is being typed. A box whose text is the
// stored number turns "-" into 0 and "0." into 0, so -30 and 0.5 could not be
// typed at all. Here the text is the person's own until they leave the box: each
// number inside the bounds is passed on as it is typed, and leaving (or Enter)
// clamps what is there. An empty or unfinished box goes back to the last number.
const NumberBox = ({ value, onChange, min = -Infinity, max = Infinity, ...props }) => {
    const [text, setText] = useState(null);     // null: not being edited
    const settle = () => {
        if (text === null) return;
        setText(null);
        const v = parseFloat(text);
        // Inside the bounds it was passed on already.
        if (Number.isFinite(v) && (v < min || v > max)) onChange(Math.min(max, Math.max(min, v)));
    };
    return (
        <input
            {...props}
            type="number"
            min={Number.isFinite(min) ? min : undefined}
            max={Number.isFinite(max) ? max : undefined}
            value={text ?? String(Math.round(value * 100) / 100)}
            onChange={(e) => {
                setText(e.target.value);
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
            }}
            onBlur={settle}
            // Enter would send the booking form this box can sit in.
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); settle(); } }}
        />
    );
};

export default NumberBox;
