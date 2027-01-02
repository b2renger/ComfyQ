// How a 3D result stands in its frame, for both viewers and for the pictures drawn of the
// examples (tools/maintenance/example_stills.cjs): the same lens, seen from the same side.
import * as THREE from 'three';

export const FOV = 30;

/**
 * How many points a viewer draws for one of the page: two at least, which the browser then
 * reduces. ComfyUI's SaveGLB asks for textures without reduced versions (minFilter 9729), so a
 * tile 200 pixels wide reads one point in twenty of a 4096 texture, and the stray ones at the
 * seams were specks all over the model. Mipmaps are worse: the pieces of these texture sheets
 * touch, and bleed into each other (three models compared, 2027-01-02).
 */
export const drawnAt = (screenRatio, compact) => (compact ? 2 * Math.min(screenRatio, 2) : 2);

/**
 * Puts the camera where the whole ball fits in the narrower side of the frame: it stays
 * whole from every side, so nothing leaves the frame while the thing turns.
 */
export function frameBall(camera, controls, radius) {
    const half = THREE.MathUtils.degToRad(FOV / 2);
    const far = radius / Math.sin(Math.atan(Math.tan(half) * Math.min(1, camera.aspect))) * 1.02;
    const from = camera.position.clone().sub(controls.target);
    if (!from.lengthSq()) from.set(1, 0.4, 1);
    camera.position.copy(controls.target).add(from.setLength(far));
    camera.near = far / 100;
    camera.far = far * 100;
    camera.updateProjectionMatrix();
    controls.update();
}
