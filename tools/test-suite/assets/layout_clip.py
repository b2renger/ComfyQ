"""Make the grey 3D layout clip of the standard files: a street of blocks, one car that drives
away, a camera that follows it slowly. The kind of rough playblast the layout and depth cards take.
usage: blender -b --factory-startup -P layout_clip.py -- <empty folder for the frames> [WIDTH HEIGHT FRAMES]
then:  python -I layout_clip.py --encode <that folder> <out.mp4>      (ComfyUI's python: it needs PyAV)"""
import sys, os, glob
if '--encode' in sys.argv:
    import av
    src, out = sys.argv[-2:]
    c = av.open(out, 'w'); st = c.add_stream('libx264', rate=24)
    for i, f in enumerate(sorted(glob.glob(os.path.join(src, '*.png')))):
        frame = next(av.open(f).decode(video=0))
        if not i: st.width, st.height, st.pix_fmt, st.options = frame.width, frame.height, 'yuv420p', {'crf': '20', 'preset': 'slow'}
        frame = av.VideoFrame.from_ndarray(frame.to_ndarray(format='rgb24'), format='rgb24')
        for p in st.encode(frame): c.mux(p)
    for p in st.encode(): c.mux(p)
    c.close(); sys.exit()

import bpy, random, math
a = sys.argv[sys.argv.index('--') + 1:]
W, H, N = (int(x) for x in a[1:4]) if len(a) > 3 else (640, 352, 240)
bpy.ops.wm.read_factory_settings(use_empty=True)
s = bpy.context.scene; random.seed(7)
def box(x, y, z, sx, sy, sz, name='b'):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z + sz / 2)); o = bpy.context.object
    o.scale = (sx, sy, sz); o.name = name; return o
box(0, 40, -0.1, 60, 140, 0.1)                                   # the ground
for side in (-1, 1):
    box(side * 5.2, 40, 0, 2.4, 140, 0.15)                       # a pavement
    y = -10
    while y < 95:                                                # the houses, with windows and a roof
        d, h = random.uniform(6, 10), random.uniform(7, 13)
        box(side * 10.4, y + d / 2, 0, 8, d - 0.2, h)
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=0.72 * d, depth=2.4, location=(side * 10.4, y + d / 2, h + 1.2), rotation=(0, 0, math.pi / 4))
        bpy.context.object.scale = (0.95, 0.95, 1)
        for fl in range(int(h // 3)):
            for k in range(int(d // 2.2)): box(side * 6.36, y + 1.3 + k * 2.2, 1 + fl * 3, 0.12, 1.1, 1.5)
        y += d
    for k in range(9): box(side * 4.3, k * 12, 0.15, 0.12, 0.12, 4.5)   # the lamp posts
car = bpy.data.objects.new('car', None); s.collection.objects.link(car)
parts = [box(0, 0, 0.35, 1.8, 4.1, 0.75), box(0, -0.2, 1.1, 1.55, 2.1, 0.65)]
for x in (-0.85, 0.85):
    for y in (-1.3, 1.3):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.36, depth=0.25, location=(x, y, 0.36), rotation=(0, math.pi / 2, 0)); parts.append(bpy.context.object)
for p in parts: p.parent = car
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); s.collection.objects.link(cam); s.camera = cam; cam.data.lens = 28
for f, cy, yy, x, z, rz in ((1, 8, -7, 0.6, 2.2, 0), (N, 50, 26, -1.4, 3.4, -4)):
    car.location = (1.6, cy, 0); car.keyframe_insert('location', frame=f)
    cam.location = (x, yy, z); cam.rotation_euler = (math.radians(87), 0, math.radians(rz))
    cam.keyframe_insert('location', frame=f); cam.keyframe_insert('rotation_euler', frame=f)
s.render.engine = 'BLENDER_WORKBENCH'
sh = s.display.shading; sh.light = 'STUDIO'; sh.color_type = 'SINGLE'; sh.single_color = (0.8, 0.8, 0.8); sh.show_shadows = True; sh.show_cavity = True
s.world = bpy.data.worlds.new('w'); s.world.color = (0.8, 0.8, 0.8); sh.background_type = 'WORLD'
s.view_settings.view_transform = 'Standard'
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = W, H, 100
s.frame_start, s.frame_end = 1, N
s.render.filepath = os.path.join(a[0], 'f'); s.render.image_settings.file_format = 'PNG'
bpy.ops.render.render(animation=True)
