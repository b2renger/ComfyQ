// What a file is, from its name. No import and no address of this page: the unit tests
// and Discovery's bundle (src/discovery/) read it too. api.js passes it on to the pages.

// Everywhere a file is a name on this machine, except in Discovery: its page is no
// machine's, so there a file is a whole address. A staged upload has one too (/input-media/…).
export const isAddress = (file) => /^(https?:|blob:|data:|\/)/i.test(file || '');

/** The name alone: no folder, no query, no %20. */
export const fileName = (file) => {
    if (!isAddress(file)) return String(file || '').split('/').pop();
    const last = file.split(/[?#]/)[0].split('/').pop();
    try { return decodeURIComponent(last); } catch { return last; }
};

const VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'];
// `svg` is a picture for display (an <img> draws it, and runs none of its scripts) and
// download; the server gives it its own kind so it is never chained into LoadImage.
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'];
const MODEL3D_EXTENSIONS = ['glb', 'gltf'];
// Gaussian-splat container formats handled by SplatViewer (Spark), not GLTFLoader.
const SPLAT_EXTENSIONS = ['spz', 'splat', 'ksplat'];
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'];

export const extOf = (file) => (file ? fileName(file).split('.').pop().toLowerCase() : '');

export const isVideo = (file) => VIDEO_EXTENSIONS.includes(extOf(file));
export const isImage = (file) => IMAGE_EXTENSIONS.includes(extOf(file));

// 3D model — only formats with a real browser loader (GLTFLoader). OBJ/FBX/PLY
// are recognised server-side but the inline viewer would need extra loaders.
export const isModel3d = (file) => MODEL3D_EXTENSIONS.includes(extOf(file));

// Gaussian splat — rendered by SplatViewer (Spark). `.spz` is what TripoSplat
// ships as its headline splat; `.splat`/`.ksplat` are also recognised.
export const isSplat = (file) => SPLAT_EXTENSIONS.includes(extOf(file));

// A vector drawing: shown like a picture, on a light backdrop (its transparent parts
// would otherwise read as black).
export const isSvg = (file) => extOf(file) === 'svg';

// Audio — rendered by AudioPlayer (<audio> element).
export const isAudio = (file) => AUDIO_EXTENSIONS.includes(extOf(file));
