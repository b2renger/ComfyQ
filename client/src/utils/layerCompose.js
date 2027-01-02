// Geometry for the layer composer (components/LayerComposer.jsx): each layer is
// a full-canvas RGBA picture moved, scaled and rotated about the centre of what
// it actually shows (its opaque box), so a title rotates about the title, not
// about the middle of the poster.
//
// A layer's transform: { x, y, s, r } — a shift in picture pixels, a uniform
// scale and a rotation in degrees. A point p of the layer lands at
//     pivot + (x, y) + R(r) · s · (p - pivot)
// Pure functions only, so they can be tested without a canvas.

export const IDENTITY = Object.freeze({ x: 0, y: 0, s: 1, r: 0 });
const rad = d => d * Math.PI / 180;

/** What a person reads for the layer `i` of `n`, the front one first. */
export const layerName = (i, n) => `Layer ${i + 1}${i === n - 1 ? ' (background)' : ''}`;

// Picture pixel of the layer -> picture pixel of the composition.
export function toWorld(p, t, pivot) {
    const c = Math.cos(rad(t.r)), sn = Math.sin(rad(t.r));
    const dx = (p.x - pivot.x) * t.s, dy = (p.y - pivot.y) * t.s;
    return { x: pivot.x + t.x + dx * c - dy * sn, y: pivot.y + t.y + dx * sn + dy * c };
}

// Composition pixel -> the layer pixel that lands there.
export function toLocal(q, t, pivot) {
    const c = Math.cos(rad(t.r)), sn = Math.sin(rad(t.r));
    const dx = q.x - pivot.x - t.x, dy = q.y - pivot.y - t.y;
    const s = t.s || 1e-9;
    return { x: pivot.x + (dx * c + dy * sn) / s, y: pivot.y + (-dx * sn + dy * c) / s };
}

// The canvas transform to draw a layer: ctx.setTransform(...matrix(t, pivot, k))
// with k the view scale (screen px per picture px) and (ox, oy) the view offset.
export function matrix(t, pivot, k = 1, ox = 0, oy = 0) {
    const c = Math.cos(rad(t.r)) * t.s, sn = Math.sin(rad(t.r)) * t.s;
    const e = pivot.x + t.x - (c * pivot.x - sn * pivot.y);
    const f = pivot.y + t.y - (sn * pivot.x + c * pivot.y);
    return [k * c, k * sn, -k * sn, k * c, k * e + ox, k * f + oy];
}

// Opaque box of an alpha channel (Uint8 array, w*h, one byte per pixel), with
// alpha above `threshold`. Null when the layer shows nothing.
export function opaqueBox(alpha, w, h, threshold = 16) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
            if (alpha[row + x] > threshold) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
        }
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export const centre = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

// The four corners of a layer's opaque box, in composition pixels (clockwise from top-left).
export function corners(box, t) {
    const p = centre(box);
    return [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]]
        .map(([x, y]) => toWorld({ x, y }, t, p));
}

// Where the rotation handle sits: above the middle of the box's top edge, `gap`
// composition pixels out, following the rotation.
export function rotateHandle(box, t, gap) {
    const [a, b] = corners(box, t);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const ang = rad(t.r);
    return { x: mid.x + Math.sin(ang) * gap, y: mid.y - Math.cos(ang) * gap };
}

// The layer a click at composition point q means. `layers` is front first; each
// carries { t, box, alphaAt(x, y) -> 0..255, visible }. Front to back, a layer is
// picked when
//   - it shows a pixel within `radius` (composition px) of the click, or
//   - the click is inside its opaque box and that box covers less than `boxShare`
//     of the picture (`area`): an element (a title, a logo, an object) is picked
//     anywhere inside its outline, letter gaps included, while a backdrop that
//     fills the picture is picked only where it shows.
// ★ Found by clicking the middle of "LUMIÈRE" (2026-12-09): with pixels alone the
// click fell into the U and picked the background behind the title.
export function hitTest(layers, q, { threshold = 16, radius = 0, boxShare = 0.4, area = Infinity } = {}) {
    const ring = radius > 0
        ? [[0, 0], ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => { const a = i * Math.PI / 4; return [[Math.cos(a) * radius, Math.sin(a) * radius], [Math.cos(a) * radius / 2, Math.sin(a) * radius / 2]]; })]
        : [[0, 0]];
    for (let i = 0; i < layers.length; i++) {
        const L = layers[i];
        if (!L.visible || !L.box) continue;
        const piv = centre(L.box);
        if (ring.some(([dx, dy]) => { const p = toLocal({ x: q.x + dx, y: q.y + dy }, L.t, piv); return L.alphaAt(p.x, p.y) > threshold; })) return i;
        const p = toLocal(q, L.t, piv);
        const inBox = p.x >= L.box.x && p.x <= L.box.x + L.box.w && p.y >= L.box.y && p.y <= L.box.y + L.box.h;
        if (inBox && L.box.w * L.box.h < boxShare * area) return i;
    }
    return -1;
}

// New transform while dragging a corner: uniform scale from the box centre by the
// ratio of distances, kept within [minS, maxS].
export function scaleFromDrag(t, pivotWorld, startQ, q, startS, minS = 0.05, maxS = 20) {
    const d0 = Math.hypot(startQ.x - pivotWorld.x, startQ.y - pivotWorld.y) || 1;
    const d1 = Math.hypot(q.x - pivotWorld.x, q.y - pivotWorld.y);
    return { ...t, s: Math.min(maxS, Math.max(minS, startS * d1 / d0)) };
}

// New transform while dragging the rotation handle: the angle of the pointer
// around the box centre; `snap` degrees when given (Shift held).
export function rotateFromDrag(t, pivotWorld, startQ, q, startR, snap = 0) {
    const a0 = Math.atan2(startQ.y - pivotWorld.y, startQ.x - pivotWorld.x);
    const a1 = Math.atan2(q.y - pivotWorld.y, q.x - pivotWorld.x);
    let r = startR + (a1 - a0) * 180 / Math.PI;
    r = ((r + 180) % 360 + 360) % 360 - 180;
    if (snap) r = Math.round(r / snap) * snap;
    return { ...t, r: Math.round(r * 100) / 100 };
}
