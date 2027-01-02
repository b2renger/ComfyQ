import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Box, Loader2, AlertTriangle } from 'lucide-react';
import { FOV, drawnAt, frameBall } from '../../utils/modelFrame';

// A three.js GLB viewer: a room's light all around the model and filmic tones, on a calm
// ground (.model-ground, index.css). Light, tones and frame (utils/modelFrame.js) are those
// of tools/maintenance/example_stills.cjs: the picture of a model and its viewer must be
// the same image, or a tile jumps when one takes the place of the other.
// OrbitControls for drag/zoom/pan.
//
// Render-on-demand: there's no permanent rAF loop. We only render when:
//   - the model finishes loading,
//   - OrbitControls fires 'change' (user dragged / zoomed / panned),
//   - the container resizes,
//   - and, for as long as `turning` holds, each frame of a slow turn.
// This keeps dozens of grid-card viewers idle-cheap (no per-frame GPU draws
// when nobody is interacting). Damping is therefore disabled — it requires
// an interpolation loop, which would defeat the point.
//
// `compact` is for a tile: no help text, a small loader, and the wheel scrolls the page,
// not the model. `onReady(canvas)` comes right after the first image, while it can still
// be read; `onFail` when there will be none.
const ModelViewer = ({ url, className = '', compact = false, turning = false, onReady = null, onFail = null }) => {
    const mountRef = useRef(null);
    const viewer = useRef(null);                     // what the slow turn needs of the effect below
    const told = useRef({});
    told.current = { onReady, onFail };
    const [status, setStatus] = useState('loading'); // 'loading' | 'ready' | 'error'
    const [errorMsg, setErrorMsg] = useState('');

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount || !url) return;
        setStatus('loading');
        let disposed = false;
        const fail = (err) => {
            if (disposed) return;
            console.error('[ModelViewer] GLTF load failed:', err);
            setErrorMsg(err?.message || 'Failed to load 3D model');
            setStatus('error');
            told.current.onFail?.();
        };

        let renderer;
        try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
        catch (err) { fail(err); return () => { disposed = true; }; }   // no WebGL here, or none left
        renderer.setPixelRatio(drawnAt(window.devicePixelRatio, compact));
        renderer.setSize(mount.clientWidth, mount.clientHeight);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        mount.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
        const light = pmrem.fromScene(room);
        scene.environment = light.texture;
        pmrem.dispose(); room.dispose();

        const camera = new THREE.PerspectiveCamera(FOV, (mount.clientWidth / mount.clientHeight) || 1, 0.01, 1000);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = false; // see render-on-demand note above
        controls.enableZoom = controls.enablePan = !compact;
        if (compact) renderer.domElement.style.touchAction = 'pan-y';   // a finger on a tile scrolls the grid

        const render = () => {
            if (disposed) return;
            renderer.render(scene, camera);
        };
        controls.addEventListener('change', render);

        let radius = 0, touched = false;
        controls.addEventListener('start', () => { touched = true; });

        const stop = new AbortController();
        fetch(url, { signal: stop.signal })
            .then(r => { if (!r.ok) throw new Error(`The file could not be read (${r.status})`); return r.arrayBuffer(); })
            .then(bytes => new GLTFLoader().parseAsync(bytes, THREE.LoaderUtils.extractUrlBase(url)))
            .then((gltf) => {
                if (disposed) return;
                const model = gltf.scene;
                scene.add(model);
                const ball = new THREE.Box3().setFromObject(model).getBoundingSphere(new THREE.Sphere());
                model.position.sub(ball.center);
                radius = ball.radius || 1;
                frameBall(camera, controls, radius);
                setStatus('ready');
                render();
                told.current.onReady?.(renderer.domElement);
            })
            .catch(fail);

        // Resize handling — match the canvas to its container on layout change
        // (lightbox open, window resize). ResizeObserver is the modern path.
        const ro = new ResizeObserver(() => {
            const w = mount.clientWidth;
            const h = mount.clientHeight;
            if (w === 0 || h === 0) return;
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            if (radius && !touched) frameBall(camera, controls, radius);
            render();
        });
        ro.observe(mount);

        // A hand on the model ends the slow turn: it is the person's now.
        viewer.current = { controls, mine: () => touched, render };

        return () => {
            disposed = true;
            viewer.current = null;
            stop.abort();                       // half of a forty-megabyte file is enough
            ro.disconnect();
            controls.removeEventListener('change', render);
            controls.dispose();
            // Walk the scene graph and release GPU resources so unmount
            // doesn't leak. Geometry, materials, and texture maps all need
            // explicit dispose() — three.js doesn't garbage-collect them.
            scene.traverse((obj) => {
                if (obj.geometry) obj.geometry.dispose();
                if (obj.material) {
                    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                    for (const m of mats) {
                        for (const key of Object.keys(m)) {
                            const v = m[key];
                            if (v && v.isTexture) v.dispose();
                        }
                        m.dispose();
                    }
                }
            });
            light.dispose();
            renderer.dispose();
            // dispose() leaves the WebGL context to the garbage collector, and a browser
            // kills the oldest of about sixteen: scrolling a grid would blank live ones.
            renderer.forceContextLoss();
            if (renderer.domElement.parentNode === mount) {
                mount.removeChild(renderer.domElement);
            }
        };
    }, [url, compact]);

    useEffect(() => {
        if (!turning || status !== 'ready' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
        let id = 0, last = performance.now();
        const turn = (now) => {
            const v = viewer.current;
            if (!v || v.mine()) return;
            v.controls.autoRotate = true;
            v.controls.autoRotateSpeed = 5;      // one turn in twelve seconds
            v.controls.update((now - last) / 1000);
            last = now;
            id = requestAnimationFrame(turn);
        };
        id = requestAnimationFrame(turn);
        return () => { cancelAnimationFrame(id); if (viewer.current) viewer.current.controls.autoRotate = false; };
    }, [turning, status]);

    // Stop ONLY the click — that's what bubbles to a parent's onClick (eg a tile that
    // opens the large view). A drag ends in a click too, on the canvas where it began:
    // that one is always kept. In a tile a click without a drag goes on, and opens it.
    // Do NOT also stop pointerdown/pointerup/
    // wheel here: OrbitControls binds pointermove/pointerup on the canvas's
    // ownerDocument (not the canvas) and only clears its drag state in the
    // pointerup handler. React 17+ delegates events at the root container —
    // above this wrapper — so stopping pointerup blocks that native event from
    // ever reaching document. The drag then never ends (state stuck off-NONE),
    // and since onMouseWheel bails while state !== NONE, wheel-zoom dies too.
    // That was the "grabs the click but never releases, can't pan/zoom" bug.
    const from = useRef([0, 0]);
    const stop = (e) => { if (!compact || Math.hypot(e.clientX - from.current[0], e.clientY - from.current[1]) > 4) e.stopPropagation(); };

    return (
        <div
            className={`relative w-full h-full model-ground ${className}`}
            onPointerDown={(e) => { from.current = [e.clientX, e.clientY]; }}
            onClick={stop}
        >
            <div ref={mountRef} className="w-full h-full" />
            {status === 'loading' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-muted pointer-events-none">
                    <Loader2 size={compact ? 18 : 32} className="animate-spin mb-2" />
                    {!compact && <span className="text-xs">Loading 3D model…</span>}
                </div>
            )}
            {status === 'error' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-warning p-2 text-center">
                    <AlertTriangle size={compact ? 18 : 32} className="mb-1" />
                    {!compact && <span className="text-xs">{errorMsg}</span>}
                </div>
            )}
            {status === 'ready' && !compact && (
                <div className="absolute bottom-2 left-2 flex items-center gap-1.5 text-[10px] text-white/50 pointer-events-none">
                    <Box size={10} />
                    <span>drag to rotate · scroll to zoom · right-click to pan</span>
                </div>
            )}
        </div>
    );
};

export default ModelViewer;
