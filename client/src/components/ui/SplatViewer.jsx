import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { Sparkles, Loader2, AlertTriangle } from 'lucide-react';
import { FOV, frameBall } from '../../utils/modelFrame';

// Gaussian-splat viewer — the splat counterpart to ModelViewer.jsx (which
// renders polygon meshes via GLTFLoader). Splats can't go through GLTFLoader;
// they're point/gaussian data in `.spz` / `.ply` / `.splat` containers, so we
// use Spark (@sparkjsdev/spark) — a three.js-native splat renderer from the
// .spz authors. Spark adds a SparkRenderer (a THREE.Mesh) to the scene that
// does the splat sort/accumulation during the normal renderer.render() call.
//
// Continuous render loop (renderer.setAnimationLoop) rather than ModelViewer's
// render-on-demand. Splat sorting is camera-dependent and runs asynchronously
// on a worker, so an on-demand "render once per OrbitControls change" left
// wheel-zoom and right-click-pan looking dead (the sort landed a frame later
// with nothing to trigger the redraw). A steady loop is Spark's documented
// pattern and is cheap in the result window, where there is one. In a grid
// (`compact`) the loop sleeps a moment after the last thing that moved: long
// enough for the sort to land.
//
// Note: Spark recommends `antialias: false` on the WebGLRenderer — MSAA does
// nothing for splat accumulation and costs performance.
//
// `compact`, `turning`, `onReady` and `onFail` are ModelViewer's, and so is the
// note about the click that is swallowed. Lens, side and ground too, so that a
// splat and its mesh stand the same.
const AWAKE_MS = 1500;

// The ball that holds the splats a person sees. The box of all of them is no good:
// a few stray ones far away, nearly transparent, make the object a dot.
function ballOf(splats) {
    const axes = [[], [], []], at = new THREE.Vector3();
    splats.forEachSplat((_i, center, _scales, _turn, opacity) => {
        if (opacity < 0.1) return;
        at.copy(center).applyMatrix4(splats.matrixWorld);
        axes[0].push(at.x); axes[1].push(at.y); axes[2].push(at.z);
    });
    if (!axes[0].length) return { center: at.set(0, 0, 0), radius: 1 };
    const ends = axes.map(a => { const s = Float32Array.from(a).sort(), cut = Math.floor(s.length * 0.002); return [s[cut], s[s.length - 1 - cut]]; });
    const box = new THREE.Box3(new THREE.Vector3(...ends.map(e => e[0])), new THREE.Vector3(...ends.map(e => e[1])));
    return box.getBoundingSphere(new THREE.Sphere());
}

const SplatViewer = ({ url, className = '', compact = false, turning = false, onReady = null, onFail = null }) => {
    const mountRef = useRef(null);
    const now = useRef({});                          // what the loop below reads at each frame
    now.current = { turning: turning && !window.matchMedia('(prefers-reduced-motion: reduce)').matches, onReady, onFail };
    const wakeRef = useRef(() => {});
    useEffect(() => { if (turning) wakeRef.current(); }, [turning]);
    const [status, setStatus] = useState('loading'); // 'loading' | 'ready' | 'error'
    const [errorMsg, setErrorMsg] = useState('');

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount || !url) return;

        const width = mount.clientWidth;
        const height = mount.clientHeight;

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(FOV, (width / height) || 1, 0.01, 1000);

        let renderer;
        try { renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true }); }
        catch (err) { setErrorMsg(err.message); setStatus('error'); now.current.onFail?.(); return undefined; }   // no WebGL here, or none left
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(width, height);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        mount.appendChild(renderer.domElement);

        let disposed = false;

        // SparkRenderer does the splat sort/accumulation during renderer.render().
        const spark = new SparkRenderer({ renderer });
        scene.add(spark);

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.enableZoom = controls.enablePan = !compact;   // scroll to zoom, right-click to pan
        if (compact) renderer.domElement.style.touchAction = 'pan-y';
        controls.screenSpacePanning = true;
        controls.zoomToCursor = true;

        // The loop (see above), and when it may sleep.
        let asleep = 0, last = performance.now(), loadedAt = 0, shown = false, touched = false, slow = 0;
        const frame = () => {
            if (disposed) return;
            const t = performance.now();            // the browser's own stamp runs late when a frame is slow
            // Without a graphics card a splat takes seconds to draw, and a grid of them would
            // hold the whole page: after two such waits it moves only by hand. (They come in pairs,
            // one slow and one at once, so they are counted, not looked for in a row.)
            if (compact && shown && t - last > 400) slow++;
            const { turning, onReady: told } = now.current, turn = turning && slow < 2;
            controls.autoRotate = turn && !touched;
            controls.enableDamping = slow < 2;
            controls.autoRotateSpeed = 5;
            controls.update(Math.min(0.1, (t - last) / 1000));
            last = t;
            renderer.render(scene, camera);
            // The first sort has landed by now: this is a picture of it.
            if (loadedAt && !shown && t - loadedAt > 500) { shown = true; told?.(renderer.domElement); }
            if (compact && (slow > 1 || (t > asleep && !(turn && !touched)))) renderer.setAnimationLoop(null);
        };
        const wake = () => {
            const t = performance.now();
            if (t > asleep) last = t;               // it slept: that was no slow frame
            asleep = t + AWAKE_MS;
            if (!disposed) renderer.setAnimationLoop(frame);
        };
        wakeRef.current = wake;
        controls.addEventListener('start', () => { touched = true; wake(); });
        controls.addEventListener('change', wake);
        wake();

        // Spark splats use a Y-down convention vs three.js Y-up; a 180° flip
        // about X (quaternion (1,0,0,0)) brings them upright. Matches Spark's
        // own hello-world example.
        let radius = 0;
        const splats = new SplatMesh({
            url,
            onLoad: () => {
                if (disposed) return;

                splats.updateMatrixWorld(true);
                const ball = ballOf(splats);
                controls.target.copy(ball.center);
                camera.position.copy(ball.center);
                radius = ball.radius || 1;
                frameBall(camera, controls, radius);
                loadedAt = performance.now();
                wake();
                setStatus('ready');
            },
            onProgress: undefined
        });
        splats.quaternion.set(1, 0, 0, 0);
        scene.add(splats);

        // SplatMesh surfaces load failures through the `initialized` promise
        // rejecting (onLoad only fires on success).
        splats.initialized?.catch?.((err) => {
            if (disposed) return;
            console.error('[SplatViewer] splat load failed:', err);
            setErrorMsg(err?.message || 'Failed to load Gaussian splat');
            setStatus('error');
            now.current.onFail?.();
        });

        const ro = new ResizeObserver(() => {
            const w = mount.clientWidth;
            const h = mount.clientHeight;
            if (w === 0 || h === 0) return;
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            if (radius && !touched) frameBall(camera, controls, radius);
            wake();
        });
        ro.observe(mount);

        return () => {
            disposed = true;
            renderer.setAnimationLoop(null);
            ro.disconnect();
            controls.dispose();
            // Spark owns GPU buffers/workers for the splat data — dispose both
            // it and the mesh, then the renderer.
            try { splats.dispose(); } catch { /* already torn down */ }
            try { spark.dispose(); } catch { /* already torn down */ }
            renderer.dispose();
            renderer.forceContextLoss();        // see ModelViewer.jsx
            if (renderer.domElement.parentNode === mount) {
                mount.removeChild(renderer.domElement);
            }
        };
    }, [url, compact]);

    // Stop ONLY the click, and never pointerdown, pointerup or the wheel: see ModelViewer.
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
                    {!compact && <span className="text-xs">Loading splat…</span>}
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
                    <Sparkles size={10} />
                    <span>Gaussian splat · drag to rotate · scroll to zoom · right-click to pan</span>
                </div>
            )}
        </div>
    );
};

export default SplatViewer;
