/**
 * A model with a fresh UV map is saved WITH a texture, a neutral one if the card paints nothing.
 *
 * Why: ComfyUI's SaveGLB gives a model without a texture a dark grey (baseColorFactor 0.22, metallicFactor 0).
 * A GLB's factor multiplies its texture, and ApplyTextureToMesh keeps the factors of the file it was given: a model
 * from the UV card, painted by UltraTex, came out at 22 % of its colours and with no metal (2027-01-01). With a
 * texture in the file ComfyUI writes factors of 1, and the next card's paint shows as painted.
 *
 * The node pack ComfyUI-MeshMaterialFix (docs/forks.md) corrects ComfyUI itself, where it is installed. This check stays: a
 * machine can be without the pack, and a file saved here is opened elsewhere.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const WORKFLOWS = process.env.COMFYQ_TEST_WORKFLOWS || path.resolve(__dirname, '../../workflows');

const KEEPS_THE_MATERIAL = new Set(['MeshSmoothNormals', 'RotateMesh', 'GetMeshInfo']);

/** The ids of the SaveGLB nodes that save an unwrapped mesh no node has textured. */
function bareSaves(graph) {
    return Object.entries(graph).filter(([, node]) => {
        if (node.class_type !== 'SaveGLB') return false;
        let from = graph[node.inputs?.mesh?.[0]];
        while (from && KEEPS_THE_MATERIAL.has(from.class_type)) from = graph[from.inputs?.mesh?.[0]];
        return from?.class_type === 'UnwrapMesh';
    }).map(([id]) => id);
}

const ids = fs.readdirSync(WORKFLOWS, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('_'))
    .map(d => d.name)
    .filter(id => fs.existsSync(path.join(WORKFLOWS, id, `${id}.api.json`)));

const graphs = ids.map(id => [id, JSON.parse(fs.readFileSync(path.join(WORKFLOWS, id, `${id}.api.json`), 'utf8'))]);

const unwrapping = graphs.filter(([, g]) => Object.values(g).some(n => n.class_type === 'UnwrapMesh'));
assert.ok(unwrapping.length > 0, `no card that unwraps a mesh under ${WORKFLOWS}`);

const bare = graphs.flatMap(([id, g]) => bareSaves(g).map(node => `${id} (node ${node})`));
assert.deepStrictEqual(bare, [], 'these cards save an unwrapped model without a texture: put ApplyTextureToMesh with a '
    + 'neutral colour, metal and roughness before SaveGLB');

console.log(`  ok   an unwrapped model is saved with a texture (${unwrapping.length} cards)`);
