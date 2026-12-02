// SERVER_URL — origin the client targets for REST + Socket.IO.
//
// In dev, Vite proxies all backend routes (see vite.config.js), so the page,
// the API, and the websocket all share a single HTTP origin (plain HTTP on
// purpose — HTTPS was tried and reverted, see vite.config.js). Same-origin
// means we don't need to know the hostname or protocol — relative paths
// just work, and the browser routes them through the proxy.
//
// VITE_SERVER_URL can still be set to override (e.g. for production deploys
// where the API is on a separate host). Leave it unset in dev.
import { withAccessToken } from './access';

const getServerUrl = () => {
    const envUrl = import.meta.env.VITE_SERVER_URL;
    if (envUrl && envUrl.trim() !== '') return envUrl;
    return ''; // same origin — Vite proxy handles the rest
};

export const SERVER_URL = getServerUrl();

// Helper functions for constructing URLs
export const getImageUrl = (filename) => `${SERVER_URL}/images/${filename}`;
export const getDownloadUrl = (filename) => `${SERVER_URL}/download/${filename}`;
// Serve a user-uploaded INPUT file (ComfyUI/input/comfyq_*) — used to preview
// an asset reused from a prior job in "Use these settings".
// The token rides in the query, not a header: this URL is used directly as an
// <img>/<video> src, and the browser issues that request for us.
// `part` asks for one side of a painted mask: 'picture' or 'mask'.
export const getInputUrl = (filename, part = null) => withAccessToken(
    `${SERVER_URL}/input-media/${encodeURIComponent(filename)}${part ? `?part=${part}` : ''}`);
// Download a job's "ingredients" — imported media + a settings.json snapshot
// (workflow id, every parameter, the seed, the prompt) — as one .zip, to
// relaunch the job later even after the machine switched to another workflow.
export const getIngredientsUrl = (jobId) => withAccessToken(`${SERVER_URL}/jobs/${encodeURIComponent(jobId)}/ingredients.zip`);

// Media type helpers
const VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'];
// `svg` is a picture for display (an <img> draws it, and runs none of its scripts) and
// download; the server gives it its own kind so it is never chained into LoadImage.
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'];
const MODEL3D_EXTENSIONS = ['glb', 'gltf'];
// Gaussian-splat container formats handled by SplatViewer (Spark), not GLTFLoader.
const SPLAT_EXTENSIONS = ['spz', 'splat', 'ksplat'];
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'];

const extOf = (filename) => (filename ? filename.split('.').pop().toLowerCase() : '');

export const isVideo = (filename) => {
    if (!filename) return false;
    const ext = filename.split('.').pop().toLowerCase();
    return VIDEO_EXTENSIONS.includes(ext);
};

export const isImage = (filename) => {
    if (!filename) return false;
    const ext = filename.split('.').pop().toLowerCase();
    return IMAGE_EXTENSIONS.includes(ext);
};

// 3D model — only formats with a real browser loader (GLTFLoader). OBJ/FBX/PLY
// are recognised server-side but the inline viewer would need extra loaders.
export const isModel3d = (filename) => MODEL3D_EXTENSIONS.includes(extOf(filename));

// Gaussian splat — rendered by SplatViewer (Spark). `.spz` is what TripoSplat
// ships as its headline splat; `.splat`/`.ksplat` are also recognised.
export const isSplat = (filename) => SPLAT_EXTENSIONS.includes(extOf(filename));

// A vector drawing: shown like a picture, on a light backdrop (its transparent parts
// would otherwise read as black).
export const isSvg = (filename) => extOf(filename) === 'svg';

// Audio — rendered by AudioPlayer (<audio> element).
export const isAudio = (filename) => AUDIO_EXTENSIONS.includes(extOf(filename));
