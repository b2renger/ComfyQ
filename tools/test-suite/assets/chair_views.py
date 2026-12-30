"""From chair.glb (made by a 3D card), the files the other 3D cards read: the four square-on
views, a grey clay render from the angle of chair.jpg, and a rough model with few triangles.
usage: blender -b --factory-startup -P chair_views.py -- <chair.glb> <output folder> [turn in degrees, so that its front faces us]"""
import bpy, sys, math, os
from mathutils import Vector
a = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT, TURN = a[0], a[1], float(a[2]) if len(a) > 2 else 0.0
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
s = bpy.context.scene
obj = max((o for o in s.objects if o.type == 'MESH'), key=lambda o: len(o.data.polygons))
print('triangles', len(obj.data.polygons), 'uv', bool(obj.data.uv_layers))
pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
lo, hi = Vector(map(min, zip(*pts))), Vector(map(max, zip(*pts)))
mid, size = (lo + hi) / 2, (hi - lo).length
w = bpy.data.worlds.new('w'); s.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
for ang, power in ((35, 2.2), (-60, 0.8)):
    l = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); l.data.energy = power; l.data.angle = 0.6
    l.rotation_euler = (math.radians(50), 0, math.radians(ang + TURN)); s.collection.objects.link(l)
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); s.collection.objects.link(cam); s.camera = cam
s.render.engine = 'CYCLES'; s.cycles.device = 'CPU'; s.cycles.samples = 48; s.cycles.use_denoising = False
s.view_settings.view_transform = 'Standard'
s.render.resolution_x = s.render.resolution_y = 1024; s.render.film_transparent = False
s.render.image_settings.file_format = 'JPEG'; s.render.image_settings.quality = 92
def shoot(name, around, up, lens=None):
    d = Vector((math.sin(math.radians(around + TURN)) * math.cos(math.radians(up)), -math.cos(math.radians(around + TURN)) * math.cos(math.radians(up)), math.sin(math.radians(up))))
    cam.data.type = 'PERSP' if lens else 'ORTHO'
    if lens: cam.data.lens = lens
    else: cam.data.ortho_scale = max(hi - lo) * 1.15
    cam.location = mid + d * size * (1.75 if lens else 3); cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    s.render.filepath = os.path.join(OUT, name); bpy.ops.render.render(write_still=True)
# "Left" is the object's own left side, the one on our right when it faces us.
for name, around in (('front', 0), ('left', 90), ('back', 180), ('right', 270)): shoot(f'chair-{name}.jpg', around, 0)
clay = bpy.data.materials.new('clay'); clay.use_nodes = True
b = clay.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (0.45, 0.45, 0.45, 1); b.inputs['Roughness'].default_value = 0.9
obj.data.materials.clear(); obj.data.materials.append(clay)
for p in obj.data.polygons: p.material_index = 0
shoot('chair-clay.jpg', 40, 20, 60)
# The rough model: closed, blocky, few triangles, no texture.
bpy.context.view_layer.objects.active = obj; obj.select_set(True)
m = obj.modifiers.new('r', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = max(hi - lo) / 55
m = obj.modifiers.new('s', 'SMOOTH'); m.iterations = 4
m = obj.modifiers.new('t', 'TRIANGULATE')
for n in ('r', 's', 't'): bpy.ops.object.modifier_apply(modifier=n)
m = obj.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, 4000 / len(obj.data.polygons)); bpy.ops.object.modifier_apply(modifier='d')
obj.data.materials.clear(); print('rough', len(obj.data.polygons))
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, 'chair-rough.glb'), export_format='GLB', use_selection=True, export_normals=True, export_materials='NONE')
