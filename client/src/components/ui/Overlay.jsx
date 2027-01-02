import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';

// Where a full-screen view opened from inside a result goes: over the whole page. In
// Discovery the page is another one, with its own window open (src/discovery/view.jsx),
// and it says here what stands over that.
export const OverlayHost = createContext(null);

const Overlay = ({ children }) => {
    const Host = useContext(OverlayHost);
    return Host ? <Host>{children}</Host> : createPortal(children, document.body);
};

export default Overlay;
