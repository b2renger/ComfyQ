// ComfyQ's own result components in Discovery's Gallery. Built into one classic script,
// desktop/renderer/viewer/view.js, by `npm run build:discovery` (vite.discovery.config.js);
// it asks the network for nothing but the files of the jobs it is given.
//
//   window.ComfyQView.draw(el, { job, compact, theme, play })   draws in `el`, or brings it up to date
//   window.ComfyQView.clear(el)                                 takes it down: WebGL, films, sounds
//   window.ComfyQView.onDownload(fn)                            every download button calls fn(url)
//
//   play: true   in a tile, the film of the result plays, muted and again and again, while it
//                is on the screen and the window shows, and not for somebody who asked for
//                less motion. Without it, it plays under the pointer. For a page with few tiles.
//
//   job: { id, workflowId, resultViewer, inputs: [thing], outputs: [thing] }, every `url` and
//   `still` a whole address. thing: { kind, url, text, label, still, temp }
//
// What is drawn fills `el`, which gets its size from its own page. docs/context/interface.md
// says what that page must allow.
import { Component, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import ResultTile, { Input } from '../components/ResultTile';
import ResultView from '../components/ResultView';
import { OverlayHost } from '../components/ui/Overlay';
import { saveElsewhere } from '../utils/saveFile';
import css from '../index.css?inline';

// The page's styles in a shadow root: there, `:root` is the host element. Tailwind's own
// variables are typed by `@property` rules, which count only in the document: they all
// begin with `--tw-`, so they change nothing of the page's own.
const TYPED = /@property\s+--tw-[\w-]+\s*\{[^}]*\}/g;
const sheet = new CSSStyleSheet(), typed = new CSSStyleSheet();
sheet.replaceSync(`${css.replace(TYPED, '').replace(/:root\.(\w+)/g, ':host(.$1)').replace(/:root\b/g, ':host')}
    :host { display: block; width: 100%; height: 100%; background: none; text-align: left; font-size: 16px; }
    :host([data-large]) { min-height: 0; }`);
typed.replaceSync((css.match(TYPED) || []).join('\n'));
document.adoptedStyleSheets = [...document.adoptedStyleSheets, typed];

function shadowHost(theme) {
    const host = document.createElement('div');
    host.className = theme;
    const root = host.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheet];
    return { host, room: root.appendChild(Object.assign(document.createElement('div'), { style: 'width:100%;height:100%' })) };
}

// A full-screen view must stand over a window the page itself opened with showModal():
// whatever is not the newest modal dialog is behind it, and cannot be touched. So it is
// one. Escape is the component's (it may have to ask first): the dialog must not take it.
function overThePage(theme) {
    const OverThePage = ({ children }) => {
        const { dialog, room } = useMemo(() => {
            const { host, room } = shadowHost(theme);
            const dialog = document.createElement('dialog');
            dialog.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:none;overflow:hidden';
            dialog.append(host);
            return { dialog, room };
        }, []);
        useEffect(() => {
            const keep = (e) => { if (e.key === 'Escape') e.preventDefault(); };
            window.addEventListener('keydown', keep, true);
            document.body.append(dialog);
            dialog.showModal();
            return () => { window.removeEventListener('keydown', keep, true); dialog.close(); dialog.remove(); };
        }, [dialog]);
        return createPortal(children, room);
    };
    return OverThePage;
}
const HOSTS = { dark: overThePage('dark'), light: overThePage('light') };

// A file nobody foresaw must cost its own tile, not the gallery.
class Guard extends Component {
    state = { broken: false };
    static getDerivedStateFromError() { return { broken: true }; }
    componentDidCatch(err) { console.error('[ComfyQView]', err); }
    render() { return this.state.broken ? <p className="h-full grid place-items-center text-xs text-muted">This result cannot be shown here.</p> : this.props.children; }
}

// The contract's job in the words of the page's own (server/realtime/realtimeBus.js).
const wire = (things) => (things || []).filter(t => t && (t.url || t.text))
    .map(({ url, temp, ...t }) => ({ ...t, filename: url || undefined, type: temp ? 'temp' : 'output' }));

function Large({ job, inputs, resultViewer }) {
    return (
        <div className="h-full flex flex-col gap-3">
            <div className="flex-1 min-h-0"><ResultView job={job} resultViewer={resultViewer} fill /></div>
            {inputs.length > 0 && (
                <section className="shrink-0">
                    <h4 className="text-[10px] uppercase tracking-widest text-muted font-bold mb-1.5">What went in</h4>
                    <div className="flex gap-2 overflow-x-auto custom-scrollbar pb-1">{inputs.map((it, i) => <Input key={it.filename || i} it={it} large />)}</div>
                </section>
            )}
        </div>
    );
}

const drawn = new WeakMap();                                // el -> { host, root }

function draw(el, { job, compact = false, theme = 'dark', play = false }) {
    let d = drawn.get(el);
    if (!d) {
        const { host, room } = shadowHost(theme);
        drawn.set(el, d = { host, root: createRoot(room) });
    }
    if (d.host.parentNode !== el) el.append(d.host);
    d.host.className = theme;
    const own = { id: job.id, workflow_id: job.workflowId, prompt: job.prompt, outputs: wire(job.outputs) };
    const inputs = wire(job.inputs), View = compact ? ResultTile : Large;
    d.root.render(
        <OverlayHost.Provider value={HOSTS[theme]}>
            <Guard key={job.id}><View job={own} inputs={inputs} resultViewer={job.resultViewer} play={play} /></Guard>
        </OverlayHost.Provider>
    );
}

function clear(el) {
    const d = drawn.get(el);
    if (!d) return;
    drawn.delete(el);
    d.root.unmount();
    d.host.remove();
}

window.ComfyQView = { draw, clear, onDownload: saveElsewhere };
