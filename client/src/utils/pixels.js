import { isSvg } from './fileKinds.js';

/** A loaded picture, small, as RGBA. null: another machine's, without leave to read it. */
export function pixels(img, size = 64, smooth = true) {
    try {
        const ctx = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d');
        ctx.imageSmoothingEnabled = smooth;
        ctx.drawImage(img, 0, 0, size, size);
        return ctx.getImageData(0, 0, size, size).data;
    } catch { return null; }
}

/** Black and white and nothing between: a mask. Cards name theirs, older results do not. */
export function isMask(data) {
    if (!data) return false;
    let ends = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255 && data[i] === data[i + 1] && data[i] === data[i + 2] && (data[i] < 16 || data[i] > 239)) ends++;
    return ends * 4 > data.length * 0.85;
}

/** Light marks on nothing (a white logo, a chalk line): a light ground would hide them. */
export function isLightOnClear(data) {
    if (!data) return false;
    let clear = 0, seen = 0, light = 0;
    for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        if (alpha < 0.5) clear++;
        seen += alpha;
        light += alpha * (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]) / 255;
    }
    return clear * 4 > data.length * 0.2 && seen > 0 && light / seen > 0.8;
}

// What goes under a picture where it is transparent. A drawing's lines are black: white.
// The rest: a light checkerboard, or the dark one when the picture itself is light.
const light = new Set();                         // the files found light, for the full-size inspector
export const lookAt = (file, img) => { if (isLightOnClear(pixels(img))) light.add(file); };
export const groundOf = (file) => (light.has(file) ? 'checker checker-dark' : isSvg(file) ? 'bg-[#fff]' : 'checker');
