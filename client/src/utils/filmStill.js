// The picture that stands for a film. Its first frame is often empty (type that comes in,
// a drawing that is not begun), so a few moments are looked at, and the one with the most
// drawn in it is kept, as a picture: a grid then holds no film open at all.

// How much is drawn in a small RGBA picture: the mean step between neighbours. An empty
// frame is 0, whatever its colour; a blurred one less than a sharp one.
export function detail(rgba, w, h) {
    let sum = 0;
    const light = (i) => rgba[i] * 0.3 + rgba[i + 1] * 0.59 + rgba[i + 2] * 0.11;
    for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) {
        const i = (y * w + x) * 4, at = light(i);
        sum += Math.abs(at - light(i - 4)) + Math.abs(at - light(i - w * 4));
    }
    return sum / (w * h);
}

// The middle of the film says most of it; another moment must be clearly fuller to win.
const MOMENTS = [0.5, 0.3, 0.75, 0.93, 0.08], CLEARLY = 1.15;
export const fullest = (scores) => scores.reduce((best, s, i) => (s > scores[best] * CLEARLY ? i : best), 0);

const EDGE = 640, PROBE = [96, 54];
const event = (el, name, ms = 20_000) => new Promise((ok, no) => {
    const end = (fn, v) => () => { clearTimeout(timer); el.removeEventListener(name, good); el.removeEventListener('error', bad); fn(v); };
    const good = end(ok), bad = end(no, new Error('the film could not be read')), timer = setTimeout(bad, ms);
    el.addEventListener(name, good);
    el.addEventListener('error', bad);
});
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

async function look(url) {
    const film = document.createElement('video');
    film.muted = true;
    film.preload = 'auto';
    film.crossOrigin = 'anonymous';                    // its pixels are read below
    try {
        film.src = url;
        await event(film, 'loadeddata');
        const { videoWidth: w, videoHeight: h, duration } = film;
        const k = Math.min(1, EDGE / Math.max(w, h)), probe = canvas(...PROBE).getContext('2d', { willReadFrequently: true });
        const seen = [];
        for (const m of Number.isFinite(duration) ? MOMENTS : [0]) {
            if (m) { film.currentTime = m * duration; await event(film, 'seeked'); }
            probe.drawImage(film, 0, 0, ...PROBE);
            const page = canvas(Math.round(w * k), Math.round(h * k));
            page.getContext('2d').drawImage(film, 0, 0, page.width, page.height);
            seen.push({ page, score: detail(probe.getImageData(0, 0, ...PROBE).data, ...PROBE) });
        }
        const { page } = seen[fullest(seen.map(s => s.score))];
        const blob = await new Promise(ok => page.toBlob(ok, 'image/webp', 0.85));
        return { src: URL.createObjectURL(blob), ratio: w / h, seconds: Number.isFinite(duration) ? duration : 0 };
    } finally {
        film.removeAttribute('src');
        film.load();                                   // its decoder goes now, not with the garbage
    }
}

// Two films at a time, each looked at once. A film that cannot be read is null: the tile
// then shows the film itself (ui/FilmPreview.jsx).
const known = new Map();
let busy = 0;
const queue = [];
function next() {
    if (busy >= 2 || !queue.length) return;
    busy++;
    const { url, done } = queue.shift();
    look(url).catch(() => null).then((still) => { busy--; done(still); next(); });
}
export function filmStill(url) {
    if (!known.has(url)) known.set(url, new Promise((done) => { queue.push({ url, done }); next(); }));
    return known.get(url);
}
