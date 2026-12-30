import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import Card from './Card';

// Modals overlap (the lightbox's "Use these settings" opens the booking dialog
// while the lightbox closes), so the scroll lock is counted rather than set and
// cleared: the page unlocks when the LAST modal closes, not the first.
let lockCount = 0;
const lockScroll = () => {
    lockCount += 1;
    document.body.style.overflow = 'hidden';
};
const unlockScroll = () => {
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) document.body.style.overflow = 'unset';
};

// The open modals, the last one on top: Escape closes only that one.
const openModals = [];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], audio[controls], [tabindex]:not([tabindex="-1"])';

const Modal = ({ isOpen, onClose, title, children, maxWidth = 'max-w-md' }) => {
    const titleId = useId();
    const panelRef = useRef(null);
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; });

    useEffect(() => {
        if (!isOpen) return;
        lockScroll();
        return unlockScroll;
    }, [isOpen]);

    // The keyboard follows the window: focus goes into it, Tab stays in it,
    // Escape closes it, and closing gives the focus back. A full-screen tool
    // opened from inside (composer, mask painter, zoom) takes Escape first: it
    // listens in the capture phase and stops the event.
    useEffect(() => {
        if (!isOpen) return undefined;
        const me = {};
        openModals.push(me);
        const before = document.activeElement;
        if (!panelRef.current?.contains(before)) panelRef.current?.focus({ preventScroll: true });
        const onKey = (e) => {
            if (openModals[openModals.length - 1] !== me) return;
            if (e.key === 'Escape' && !e.isComposing) { onCloseRef.current?.(); return; }
            const panel = panelRef.current;
            if (e.key !== 'Tab' || !panel || !panel.contains(document.activeElement)) return;
            const stops = [...panel.querySelectorAll(FOCUSABLE)].filter(el => el.getClientRects().length > 0);
            if (stops.length === 0) { e.preventDefault(); return; }
            const first = stops[0], last = stops[stops.length - 1], at = document.activeElement;
            if (e.shiftKey && (at === first || at === panel)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
        };
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('keydown', onKey);
            openModals.splice(openModals.indexOf(me), 1);
            if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
        };
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        // !m-0: a parent's space-y gives its children a bottom margin, and the page
        // showed through under the window by that much.
        <div className="fixed inset-0 z-50 !m-0 flex items-center justify-center p-2 sm:p-4">
            <div
                className="absolute inset-0 bg-black/70 backdrop-blur-md transition-opacity"
                onClick={onClose}
            />
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                className={`relative w-full ${maxWidth} z-10 outline-none animate-in fade-in zoom-in-95 duration-200 max-h-[95vh] flex flex-col`}
            >
                <Card className="shadow-2xl border-white/10 flex flex-col overflow-hidden" noPadding>
                    <div className="flex items-center justify-between p-4 sm:p-6 border-b border-border bg-surface shrink-0">
                        <h3 id={titleId} className="text-lg font-semibold text-white truncate mr-4">{title}</h3>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close"
                            className="p-2 -mr-2 text-muted hover:text-white transition-colors rounded-lg hover:bg-white/5"
                        >
                            <X size={20} />
                        </button>
                    </div>
                    <div className="p-4 sm:p-6 overflow-y-auto custom-scrollbar">
                        {children}
                    </div>
                </Card>
            </div>
        </div>
    );
};

export default Modal;
