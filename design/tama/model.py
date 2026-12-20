"""Build the Tama figurine from the GitCat greeting portrait.

Run with Blender 4.5 or bpy 4.5.3. Z is up, -Y is forward in the source.
Each part remains editable in the blend file. The app receives a single
indexed mesh with vertex colours and baked ambient occlusion.
"""
from math import sin, cos, pi, sqrt, radians
from pathlib import Path
import json, struct
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

root = Path(__file__).resolve().parents[2]
out = root / "output/tama-3d"
out.mkdir(exist_ok=True, parents=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
parts = []


def paint(name, hexcode, metal=0):
    m = bpy.data.materials.new(name)
    color = tuple((int(hexcode[i:i+2], 16)/255)**2.2 for i in (0, 2, 4)) + (1,)
    m.diffuse_color = color
    m.use_nodes = True
    bs = m.node_tree.nodes.get('Principled BSDF')
    bs.inputs['Base Color'].default_value = color
    bs.inputs['Roughness'].default_value = .52
    bs.inputs['Metallic'].default_value = metal
    return m


skin = paint("Peach", "ffd7b5")
rouge = paint("Blush", "ff9a88")
ink = paint("Espresso", "40202a")
hair = paint("Chestnut", "bb622f")
light = paint("Caramel", "d7803d")
shadow = paint("Cinnamon", "984326")
cream = paint("Vanilla", "ffe4b0")
shine = paint("Honey", "ffbd67")
pink = paint("Rose", "ec8581")
ivory = paint("Oatmeal", "fff0d2")
knit = paint("Cable", "ffe4b8")
gold = paint("Medallion", "ffad37", .32)
boot = paint("Chocolate", "6c3630")
sock = paint("Cocoa", "482534")


def shape(name, material, rings):
    n = len(rings[0])
    verts = [v for ring in rings for v in ring]
    faces = []
    for i in range(len(rings)-1):
        for j in range(n):
            a, b = i*n+j, i*n+(j+1)%n
            faces.append((a, b, b+n, a+n))
    end = len(verts)
    faces += [tuple(reversed(range(n))), tuple(range(end-n, end))]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    mesh.shade_smooth()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    mesh.materials.append(material)
    parts.append(obj)
    return obj


def angles(n):
    return [2*pi*i/n for i in range(n)]


def loft(name, mat, levels, n=20):
    # z, x, y, horizontal and depth radii
    return shape(name, mat, [[(x+w*cos(t), y+d*sin(t), z) for t in angles(n)]
                             for z,x,y,w,d in levels])


def ball(name, mat, center, size, n=14, k=9, tilt=0):
    x,y,z = center
    a,b,c = size
    rings = []
    for i in range(k+1):
        u = (i/k-.5)*(pi-.08)
        rings.append([(x+a*cos(t)*cos(u)*cos(tilt)+c*sin(u)*sin(tilt),
                       y+b*sin(t)*cos(u),
                       z+c*sin(u)*cos(tilt)-a*cos(t)*cos(u)*sin(tilt)) for t in angles(n)])
    return shape(name, mat, rings)


def smooth(path, steps):
    pts = [path[0], *path, path[-1]]
    for i in range(1,len(pts)-2):
        for j in range(steps):
            t = j/steps
            yield tuple(.5*(2*b+(c-a)*t+(2*a-5*b+4*c-d)*t*t+(3*b-a-3*c+d)*t**3)
                        for a,b,c,d in zip(*pts[i-1:i+3]))
    yield path[-1]


def strand(name, mat, path, flat=1, n=10, steps=3, axis=(0,1,0)):
    # Variable-width sweep perpendicular to the spline. Flattened sweeps
    # let the fringe follow the forehead without intersecting the face.
    pts = list(smooth(path, steps))
    centers = [Vector(p[:3]) for p in pts]
    rings = []
    for i,(p,r) in enumerate(zip(centers,pts)):
        tangent = (centers[min(i+1,len(pts)-1)]-centers[max(0,i-1)]).normalized()
        u = tangent.cross(Vector(axis)).normalized()
        v = tangent.cross(u)
        rings.append([p+max(.002,r[3])*(u*cos(t)+flat*v*sin(t)) for t in angles(n)])
    return shape(name,mat,rings)


# Big soft cheeks and a rounded bob with a hem of individual locks.
ball("Face",skin,(0,-.16,2.98),(1.055,.895,.97),40,25)
ball("Bob",hair,(0,.08,3.10),(1.19,1.01,1.105),36,22)
ball("Nape",shadow,(0,.35,2.56),(1.12,.71,.91),24,16)
for j in range(-4,5):
    t=j*.32
    x,y=sin(t),cos(t)
    strand("Back layers",hair if j%2 else light,
           [(.82*x,.08+.72*y,3.62,.17),(1.02*x,.13+.84*y,3.03,.25),
            (1.01*x,.17+.78*y,2.38,.26),(1.06*x,.15+.70*y,1.98,.19),
            (1.12*x,.08+.61*y,1.74+.08*cos(j*4),.008)],.67,12,3,(x,y,0))
for s in (-1,1):
    def lock(name, mat, coords, flat=.65, **opts):
        strand(name,mat,[(s*x,y,z,r) for x,y,z,r in coords],flat,**opts)

    for name,mat,scale,dy in [('Ear',light,1,0), ('Ear lining',cream,.82,-.102), ('Ear velvet',pink,.64,-.181)]:
        levels=[(3.59,.728,.394,.25),(3.77,.78,.367,.252),(4.04,.88,.275,.216),
                (4.28,1,.154,.138),(4.41,1.055,.078,.086),(4.46,1.076,.018,.025)]
        loft(name,mat,[(3.78+scale*(z-3.78),s*(.87+scale*(x-.87)),dy+.025,
                       w*scale,d*scale) for z,x,w,d in levels],16)
    lock("Ear fluff",cream,[(.85,-.244,3.82,.08),(.975,-.264,3.92,.093),(1.09,-.247,3.99,.004)])
    lock("Ear fluff",cream,[(.84,-.237,3.78,.10),(1.062,-.264,3.818,.004)])
    lock("Flyaway",light,[(.86,-.32,3.67,.18),(1.08,-.40,3.33,.15),
                          (1.21,-.38,3.1,.085),(1.375,-.33,3.064,.004)])
    lock("Side layers",hair,[(.85,-.11,3.64,.18),(1.04,-.253,3.07,.21),
                             (1.09,-.22,2.54,.19),(1.22,-.25,2.19,.093),(1.17,-.26,2.04,.005)])
    lock("Long curls",light,[(.56,-.52,3.91,.19),(.925,-.58,3.43,.237),
                             (.977,-.58,2.92,.208),(.874,-.57,2.45,.196),
                             (.75,-.595,2.13,.135),(.795,-.58,1.91,.009)])
    lock("Face frame",hair,[(.46,-.59,3.956,.125),(.75,-.788,3.597,.161),
                            (.817,-.793,3.12,.128),(.742,-.816,2.77,.076),(.61,-.79,2.647,.006)])
    lock("Side light",shine,[(.97,-.734,3.49,.005),(1.008,-.725,3.368,.032),(1.036,-.70,3.27,.004)],.35)
    lock("Curl glint",shine,[(.925,-.718,2.59,.004),(.868,-.711,2.435,.02),(.82,-.70,2.35,.004)],.46)
    # Eyes follow the curved surface of the cheeks.
    def face(x,z):
        return -.16-.895*sqrt(max(0,1-(x/1.055)**2-((z-2.98)/.97)**2))
    def line(name,mat,pts):
        lock(name,mat,[(x,face(x,z)-.009,z,r) for x,z,r in pts],.72,n=8)
    line("Smile eyes",ink,[(.212,2.84,.008),(.289,2.915,.027),(.409,2.949,.042),
                           (.515,2.923,.04),(.61,2.866,.017),(.676,2.876,.003)])
    line("Lash",ink,[(.505,2.915,.016),(.60,2.94,.005)])
    line("Brow",shadow,[(.26,3.15,.006),(.405,3.193,.021),(.589,3.145,.004)])
    line("Kitten smile",ink,[(0,2.588,.015),(.062,2.55,.016),(.138,2.555,.015),(.184,2.598,.004)])
    for x in (.461,.512,.563):
        line("Blush",rouge,[(x-.024,2.722,.006),(x+.019,2.797,.014)])
ball("Nose",skin,(0,-1.04,2.77),(.043,.036,.031),10,6)
# Layered fringe
for x,z,w,lean in [(-.59,3.183,.182,-.087),(.591,3.18,.191,.087),(-.315,3.141,.21,-.065),
                   (.335,3.116,.19,.063),(.015,3.083,.234,.056)]:
    y=.49*x*x
    strand("Fringe",light,[(.55*x,-.30,4.093,.1),(.75*x,-.653+y*.53,3.891,w*1.11),
           (x,-.94+y,3.566,w*1.16),(x+lean*.27,-1.045+y,3.267,w),
           (x+lean,-1.049+y,z,.017)],.49,14)
    strand("Hair glint",shine,[(x-.065,-1.014+y,3.634,.005),(x-.042,-1.049+y,3.56,.036),
           (x-.01,-1.067+y,3.512,.004)],.42,8)
strand("Cowlick",light,[(0,-.18,4.083,.083),(-.016,-.184,4.313,.072),
       (-.155,-.18,4.459,.05),(-.354,-.139,4.475,.007)],.80,12,4)

# A loose cable-knit sweater, long cuffs, raised waving hand and boots.
loft("Sweater",ivory,[(.784,0,0,.57,.373),(.85,0,0,.655,.451),(.96,0,0,.68,.48),
     (1.25,0,0,.633,.469),(1.68,0,0,.599,.435),(1.92,0,0,.497,.365),(2.107,0,0,.20,.215)],26)
loft("Hem",knit,[(.726,0,0,.53,.36),(.757,0,0,.62,.428),(.874,0,0,.624,.434)],24)
for t in angles(36):
    ball("Rib",knit,(.617*cos(t),.426*sin(t),.8),(.023,.021,.058),6,4)
for x in (-.36,0,.36):
    for s in (-1,1):
        strand("Cable knit",knit,[(x+s*.042*sin(i*pi/2),-.479+.62*x*x+.052*(i/14),
                .89+.058*i,.017) for i in range(15)],.82,6,2)
for s in (-1,1):
    x=s*.307
    ball("Stocking",sock,(x,0,.613),(.224,.229,.395))
    loft("Boot cuff",boot,[(.333,x,0,.233,.238),(.562,x,0,.243,.247),(.59,x,0,.217,.233)],16)
    ball("Boot",boot,(x,-.078,.325),(.26,.345,.212),18)
    loft("Sole",sock,[(.142,x,-.08,.228,.316),(.178,x,-.08,.27,.358),(.25,x,-.08,.268,.358)],18)
    ball("Buckle",gold,(x,-.254,.466),(.073,.025,.047),10,6)
    ball("Sock trim",cream,(x,0,.56),(.261,.27,.065))
strand("Sleeve left",ivory,[(-.34,0,1.79,.235),(-.623,-.008,1.58,.265),
       (-.762,-.108,1.211,.278),(-.795,-.225,1.019,.20)],1,16)
ball("Left hand",skin,(-.811,-.266,.887),(.151,.144,.195))
ball("Left thumb",skin,(-.731,-.38,.942),(.068,.075,.109))
ball("Left cuff",knit,(-.79,-.219,1.057),(.256,.24,.149))
strand("Sleeve right",ivory,[(.377,0,1.771,.215),(.65,-.089,1.598,.26),
       (.898,-.32,1.445,.268),(1.117,-.514,1.577,.29),(1.232,-.663,1.944,.231)],1,16)
ball("Right cuff",knit,(1.227,-.657,1.924),(.281,.267,.166),16,9,.2)
ball("Palm",skin,(1.27,-.695,2.116),(.161,.092,.179),16,9,.15)
for i in range(4):
    ball("Finger",skin,(1.183+i*.074,-.70,2.252+.054*sin(i*1.25)),(.047,.059,.127),10,7,(i-1)*.22+.105)
ball("Thumb",skin,(1.105,-.72,2.16),(.058,.07,.12),10,7,-.576)
ball("Collar",gold,(0,-.065,1.976),(.47,.41,.157),24)
strand("Ribbon",boot,[(-.355,-.308,1.964,.039),(0,-.476,1.873,.039),(.355,-.308,1.964,.039)])
ball("Paw charm",gold,(0,-.509,1.77),(.19,.056,.19),24)
ball("Inset",cream,(0,-.537,1.77),(.155,.035,.155),20)
ball("Paw",boot,(0,-.573,1.726),(.081,.016,.056),12,6)
for i in (-1,0,1):
    ball("Toe",boot,(i*.076,-.57,1.835-.025*abs(i)),(.029,.014,.036),9,6,i*.36)
strand("Tail",light,[(0,.288,.983,.124),(-.59,.518,.882,.149),(-1.106,.516,1.178,.166),
       (-1.245,.414,1.65,.187),(-1.45,.284,1.947,.20)],1,14,4)
strand("Tail tip",cream,[(-1.417,.309,1.909,.201),(-1.55,.236,2.074,.198),
       (-1.60,.216,2.191,.162),(-1.57,.232,2.318,.084),(-1.504,.238,2.365,.012)],1,14)
loft("Stand",boot,[(0,0,0,.957,.72),(.04,0,0,1,.776),(.106,0,0,1,.776),(.14,0,0,.95,.73)],40)
loft("Stand rim",gold,[(.065,0,0,1.006,.783),(.087,0,0,1.006,.783)],40)


def aim(obj, pos, target):
    obj.location=pos
    obj.rotation_euler=(Vector(target)-Vector(pos)).to_track_quat('-Z','Y').to_euler()


def lamp(name, pos, power, color, size):
    data = bpy.data.lights.new(name,'AREA')
    data.energy, data.color, data.shape, data.size = power, color, 'DISK', size
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    aim(obj,pos,(0,0,2.4))


lamp("Softbox",(-3,-5,7.8),635,(1,.865,.72),5)
lamp("Fill",(3,-4,3.6),325,(.815,.9,1),4)
lamp("Edge",(2,3,6),830,(1,.725,.42),3)
scene.world=bpy.data.worlds.new("Amber studio")
scene.world.color=(.55,.42,.41)
cam=bpy.data.objects.new("Portrait",bpy.data.cameras.new("Portrait"))
scene.collection.objects.link(cam)
scene.camera=cam
cam.data.type='ORTHO'
cam.data.ortho_scale=4.93
aim(cam,(1.48,-11,3.84),(0,0,2.24))
scene.render.engine='CYCLES'
scene.cycles.samples=12
scene.cycles.use_denoising=True
scene.render.film_transparent=True
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
scene.render.resolution_x, scene.render.resolution_y=780,1000
scene.render.resolution_percentage=100
scene.render.filepath=str(out/'Tama.png')
scene.render.threads_mode='FIXED'
scene.render.threads=6
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Tama.blend'),compress=True)
bpy.ops.render.render(write_still=True)
scene.render.resolution_percentage=50
scene.render.image_settings.file_format='WEBP'
scene.render.image_settings.quality=90
scene.render.filepath=str(root/'src/tama/portrait.webp')
bpy.ops.render.render(write_still=True)


def export():
    verts, normals, colors, faces = [], [], [], []
    for part in parts:
        mesh = part.data
        base = len(verts)
        mesh.calc_loop_triangles()
        faces.extend(tuple(i+base for i in tri.vertices) for tri in mesh.loop_triangles)
        for v in mesh.vertices:
            verts.append(v.co.copy())
            normals.append(v.normal.copy())
            colors.append(mesh.materials[0].diffuse_color[:3])

    # One-time offline ambient occlusion. Use short rays so deep shadows
    # don't swallow details at the small sidebar size.
    tree = BVHTree.FromPolygons(verts, faces, all_triangles=True)
    rays = []
    for j in range(64):
        z = (j+.5)/32-1
        t = j*2.399963
        r = sqrt(1-z*z)
        rays.append(Vector((r*cos(t),r*sin(t),z)))
    buf = bytearray()
    for p,n,color in zip(verts,normals,colors):
        occlusion = 0
        for ray in rays:
            weight = n.dot(ray)
            if weight > 0:
                distance = tree.ray_cast(p+n*.003, ray, .4)[3]
                if distance is not None:
                    occlusion += weight*(1-distance/.4)
        # Don't let tiny raised facial lines cast a cheek-sized shadow.
        strength = .19 if color == skin.diffuse_color[:3] else .72
        ao = max(.38, 1-strength*occlusion/16)
        # Convert to glTF's right-handed Y-up frame.
        buf.extend(struct.pack("<3f4b4B",p.x,p.z,-p.y,
                   round(n.x*127),round(n.z*127),round(-n.y*127),0,
                   *(round(c*ao*255) for c in color),255))
    start = len(buf)
    for face in faces:
        buf.extend(struct.pack("<3H",*face))
    count=len(verts)
    coords=[(p.x,p.z,-p.y) for p in verts]
    doc = dict(asset=dict(version='2.0',generator='GitCat / design/tama/model.py'),
               scene=0, scenes=[dict(nodes=[0])], nodes=[dict(name="Tama",mesh=0)],
               extensionsUsed=['KHR_mesh_quantization'], extensionsRequired=['KHR_mesh_quantization'],
               materials=[dict(pbrMetallicRoughness=dict(metallicFactor=0,roughnessFactor=.72))],
               meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,NORMAL=1,COLOR_0=2),indices=3,material=0)])],
               buffers=[dict(byteLength=len(buf))],
               bufferViews=[dict(buffer=0,byteLength=start,byteStride=20,target=34962),
                            dict(buffer=0,byteOffset=start,byteLength=len(buf)-start,target=34963)],
               accessors=[dict(bufferView=0,componentType=5126,type='VEC3',count=count,
                               min=list(map(min,zip(*coords))),max=list(map(max,zip(*coords)))),
                          dict(bufferView=0,byteOffset=12,componentType=5120,type='VEC3',normalized=True,count=count),
                          dict(bufferView=0,byteOffset=16,componentType=5121,type='VEC4',normalized=True,count=count),
                          dict(bufferView=1,componentType=5123,type='SCALAR',count=3*len(faces))])
    meta = json.dumps(doc,separators=(',',':')).encode()
    meta += b' '*(-len(meta)%4)
    buf += b'\0'*(-len(buf)%4)
    header = struct.pack('<4sIII4s',b'glTF',2,28+len(meta)+len(buf),len(meta),b'JSON')
    glb = header+meta+struct.pack('<I4s',len(buf),b'BIN\0')+buf
    (root/'src/tama/Tama.glb').write_bytes(glb)
    print(len(verts),'vertices,',len(faces),'triangles,',len(glb),'bytes')


export()
