"""Build the interactive portrait from GitCat’s greeting and detective poses.

Run with Blender 4.5 or bpy 4.5.3. Z is up, -Y is forward in the source.
Each part remains editable in the blend file. The app receives a single
indexed mesh with vertex colours and baked ambient occlusion.
"""
from math import exp, sin, cos, pi, sqrt, radians
from pathlib import Path
import json, struct, sys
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
    def linear(v):
        return v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4
    color = tuple(linear(int(hexcode[i:i+2], 16)/255) for i in (0, 2, 4)) + (1,)
    m.diffuse_color = color
    m.use_nodes = True
    bs = m.node_tree.nodes.get('Principled BSDF')
    bs.inputs['Base Color'].default_value = color
    bs.inputs['Roughness'].default_value = .88
    bs.inputs['Metallic'].default_value = metal
    return m


skin = paint("Peach", "fcd4ad")
rouge = paint("Blush", "ed9c89")
ink = paint("Espresso", "542631")
hair = paint("Chestnut", "c87536")
light = paint("Caramel", "dd883e")
shadow = paint("Cinnamon", "994123")
cream = paint("Vanilla", "ffe1ae")
shine = paint("Honey", "ffd080")
pink = paint("Rose", "ed9685")
ivory = paint("Oatmeal", "f6dfbc")
knit = paint("Cable", "ebcda7")
gold = paint("Medallion", "dc974a", .32)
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
    obj["group"] = group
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


# Part IDs are also used by src/tama/renderer.ts. The head, sleeves and
# legs have separate pivots. Eyes are curved patches, not a face texture.
white = paint("Starlight", "fff6ec")
iris = paint("Amber", "ac662e")
trim = paint("Toffee piping", "723524")
edge = paint("Hair ink", "805033")
group = 2


# The jaw advances in front of the neck as the rings narrow. Closing
# the old ellipsoid at the neck centre hid the last four chin rings.
def face_width(z):
    u = (z-3.063)/1.117
    t = min(1, max(0, (2.66-z)/.714))
    # Close the jaw progressively. The last rings follow a smaller
    # rounded arc below the cheek rather than a single spherical cap.
    cheek = .035 * max(0, 1-((z-2.63)/.36)**2)**2
    return .983 * sqrt(max(.00001,1-u*u)) * (1+cheek-.535*t**3)


def section_depth(z):
    r = sqrt(max(.00001,1-((z-3.063)/1.117)**2))
    lower = max(0,(2.68-z)/.734)
    axis = -.125-.488*lower**3
    # Keep depth in the mandible until the last chin rings. Let the
    # occiput meet the neck on the back half of the cross section.
    front = -.125-.935*r-.493*(1-r)*lower**1.5-.082*exp(-((z-2.111)/.175)**2)
    back = .89*r - .607*lower**5
    return axis,axis-front,back-axis


def profile(x,z):
    # Positive offsets project toward the camera. Taper the nose out
    # before the inner canthus so it does not affect the eye patches.
    ridge = .068*exp(-((z-2.762)/.185)**2)
    tip = .099*exp(-((z-2.617)/.085)**2)
    lips = .05*exp(-((z-2.358)/.055)**2)+.026*exp(-((z-2.271)/.047)**2)
    hollow = .024*exp(-((z-2.174)/.073)**2)
    brow = .033*exp(-((z-3.035)/.115)**2)
    inner = .041*exp(-((abs(x)-.26)/.203)**2-((z-2.875)/.224)**2)
    return (-inner+(ridge+tip)*exp(-(x/.105)**2)
            +(lips-hollow)*exp(-(x/.202)**2)-brow*exp(-(x/.68)**4))


def face(x,z):
    axis,depth,_ = section_depth(z)
    return axis-(depth+profile(x,z))*sqrt(max(0,1-(x/face_width(z))**2))


# Extra meridians along the bridge and denser horizontal loops at the lips.
meridians=sorted(angles(72)+[1.5*pi+i*pi/72 for i in (-5,-3,-1,1,3,5)])
def head_ring(z):
    axis,depth,back=section_depth(z)
    w=face_width(z)
    return [(w*cos(t), axis+sin(t)*(depth+profile(w*cos(t),z) if sin(t)<0 else back), z)
            for t in meridians]


levels=[3.063+1.117*sin((i/46-.5)*3.13) for i in range(47)]
levels += [(z+w)*.5 for z,w in zip(levels,levels[1:]) if z<3.24]
levels.sort()
levels += [(z+w)*.5 for z,w in zip(levels,levels[1:]) if 2.23<z<2.45 or 2.51<z<2.71]
shape("Cheeks",skin,[head_ring(z) for z in sorted(levels)])
group = 1
# A close-fitting crown and an undercut nape support the free locks.
ball("Hair cap",hair,(0,.086,3.24),(1.104,1.012,1.095),44,23)
loft("Back hair",shadow,list(smooth([
    (1.804,0,.534,.082,.059),(1.999,0,.493,.807,.283),
    (2.55,0,.433,1.029,.559),(3.16,0,.321,1.072,.735),
    (3.93,0,.246,.715,.535),(4.22,0,.176,.332,.22)],3)),32)


def cascade(name, mat, angle, stations, flat=.62, steps=3):
    # Each station controls its own azimuth, radial distance and taper.
    path=[(radius*sin(angle+drift),.106+radius*cos(angle+drift),z,width)
          for z,drift,radius,width in stations]
    strand(name,mat,path,flat,9,steps,(sin(angle),cos(angle),0))


# Underlapping locks close the space between the temple and nape.
for side in (-1,1):
    cascade("Nape",shadow,side*1.457,[
        (3.82,0,.636,.108),(3.33,0,.916,.196),(2.76,.061*side,.959,.24),
        (2.331,-.046*side,.902,.269),(1.84,-.075*side,.829,.219),
        (1.506,.162*side,.847,.084),(1.378,.244*side,.891,.006)],.81)
for j in range(-2,3):
    a=.395*j
    cascade("Nape",shadow,a,[(2.66,0,.682,.239),(2.194,.085,.694,.235),
        (1.816,-.038,.661,.188),(1.604+.077*cos(3*j),-.058,.658,.114),
        (1.471+.086*sin(2*j),.088,.695,.005)],.64,2)

# Independent crown partings, outward sweeps and tucked ends.
for j,(sweep,turn,end,flare) in enumerate([
    (.16,-.11,1.59,1.16),(-.14,.22,1.33,.97),(.14,.28,1.62,1.21),
    (.19,-.09,1.42,1.09),(-.22,.12,1.27,.89),(.075,-.2,1.54,1.17),
    (-.18,.23,1.36,1.04),(.15,-.12,1.61,1.17),(-.13,.18,1.43,1.01)]):
    a=(j-4)*.348
    cascade("Layer",hair if j%3 else light,a,[
        (4.294,.29,.146,.054),(4.119,.16,.552,.145),
        (3.788,sweep*.59,.846,.229),(3.21,sweep,1.012,.254),
        (2.66,.61*sweep,1.054,.251),(2.194,-.33*sweep,1.014,.216),
        (end+.258,turn*.34,.928,.142),(end+.077,turn*.73,(.928+flare)/2,.064),
        (end,turn,flare,.004)],.67)
    if j==8: continue
    a+=.174
    cascade("Cascade",light if j%3==1 else hair,a,[
        (4.205,.04,.337,.023),(3.868,.11,.78,.124),
        (3.41,.022,1.081,.173),(2.947,-sweep*.5,1.142,.155),
        (2.482,-sweep,1.145,.161),(2.041,turn*.45,1.094,.106),
        (end+.279,turn,1.167,.057),(end+.221,turn*1.39,1.252,.002)],.58)
    if j%2==0:
        cascade("Ribbon",light,a+.086,[
            (3.02,.03,1.148,.043),(2.65,turn*.3,1.186,.062),
            (2.258,turn*.9,1.273,.045),(1.928,turn,1.262,.024),
            (1.737,turn*.61,1.166,.002)],.65,2)


for s in (-1,1):
    def lock(name, mat, coords, flat=.65, **opts):
        return strand(name,mat,[(s*x,y,z,r) for x,y,z,r in coords],flat,**opts)

    group = 5
    # A flared root and a rolled rim surround a recessed inner pinna.
    levels=[(3.375,.752,.266,.138),(3.571,.82,.415,.232),(3.86,.934,.421,.231),
            (4.086,1.038,.36,.198),(4.279,1.163,.247,.145),
            (4.39,1.275,.144,.089),(4.454,1.353,.071,.036),(4.485,1.394,.009,.009)]
    for name,mat,scale,dy in [('Ear',light,1,0),('Ear lining',cream,.877,-.062),('Ear velvet',pink,.735,-.112)]:
        rings=[]
        for z,x,w,d in smooth(levels,2):
            ring=[]
            for t in angles(24):
                u=cos(t)
                cup=.155*max(0,-sin(t))**4
                y=.034+.082*u*w+dy*min(1,d*8)+d*(sin(t)+cup*3.96)
                ring.append((s*(.984+scale*(x+w*u-.984)),y,3.78+scale*(z-3.78)))
            rings.append(ring)
        shape(name,mat,rings if s>0 else [list(reversed(ring)) for ring in rings])
    for x,z,h in [(1.199,4.127,.073),(1.231,3.978,.094),(1.169,3.835,.067)]:
        lock("Ear fluff",cream,[(.857,-.169,z-.21,.042),(.989,-.222,z-.13,h),
             (x-.091,-.195,z-.038,h*.55),(x,-.176,z,.003)],.49,n=9)
    lock("Ear tuft",hair,[(1.06,-.106,3.624,.093),(1.264,-.126,3.619,.06),
                          (1.371,-.149,3.695,.003)])
    group = 1
    lock("Wisp",hair,[(.722,-.185,3.985,.045),(.95,-.196,3.688,.123),
         (1.132,-.197,3.601,.083),(1.274,-.183,3.641,.003)],.54)
    # Underlayer closes the space behind the temple in profile.
    lock("Temple underlayer",shadow,[(.74,-.232,3.86,.066),(.915,-.372,3.366,.259),
         (.94,-.24,2.855,.27),(.871,-.188,2.387,.285),(.805,-.181,1.96,.213),
         (.784,-.351,1.574,.006)],1.15)
    lock("Flyaway",light,[(.86,-.32,3.72,.176),(1.067,-.37,3.39,.14),
                          (1.21,-.36,3.158,.073),(1.438,-.33,3.077,.004)])
    lock("Wave",hair,[(.82,-.1,3.75,.166),(1.039,-.239,3.13,.186),
                      (1.10,-.22,2.59,.16),(1.321,-.25,2.346,.073),(1.449,-.259,2.065,.04),(1.418,-.26,1.824,.005)])
    lock("Long side strands",light,[(.614,-.332,3.956,.052),(.972,-.542,3.47,.201),
           (1.017,-.52,2.97,.164),(1.065+.031*s,-.551,2.42,.186),(1.079,-.485,1.943-.066*s,.148),
           (1.151,-.423,1.721-.08*s,.082),(1.294,-.338,1.658-.089*s,.003)])
    lock("Ringlet",hair,[(.528,-.421,3.973,.068),(.92,-.612,3.54,.219),
           (.988,-.497,2.98,.185),(.909+.038*s,-.429,2.37,.177),
           (.734+.036*s,-.512,1.891,.169),(.496+.034*s,-.775,1.408+.061*s,.123),
           (.519+.048*s,-.828,1.18+.082*s,.066),(.607+.077*s,-.794,1.064+.071*s,.003)])
    lock("Curl",light,[(.937,-.648,3.356,.106),(1.011,-.597,2.693,.142),
           (.951,-.57,2.285,.125),(.689,-.607,1.946,.095),(.533,-.674,1.685,.006)])
    lock("Cheek tuft",light,[(.451,-.451,3.989,.062),(.823,-.786,3.62,.134),
           (.891,-.714,3.163,.126),(.866,-.647,2.771,.105),(.775,-.694,2.536,.079),
           (.663,-.752,2.41,.041),(.537,-.806,2.377,.002)])
    lock("Wisp",hair,[(1.012,-.542,3.335,.034),(1.129,-.631,2.666,.049),
         (1.204,-.595,2.387+.049*s,.029),(1.292,-.548,2.278+.07*s,.002)],.49,n=7)
    lock("Wisp",light,[(.951,-.581,2.367,.046),(.912,-.655,2.068,.067),
         (.693,-.674,1.691-.068*s,.05),(.65,-.638,1.401-.066*s,.031),
         (.736,-.543,1.206-.081*s,.002)],.51,n=7)
    lock("Wisp",hair,[(1.062,-.541,2.666,.025),(1.236,-.523,2.023,.067),
         (1.318,-.424,1.751-.086*s,.037),(1.462,-.365,1.726-.073*s,.002)],.42,n=7)
    # Face-framing wisps taper into two different S-curves.
    lock("Inside curl",shadow,[(.891,-.636,2.772,.011),(.812,-.576,2.245,.016),
         (.548,-.685,1.722,.022),(.429,-.682,1.41+.08*s,.005)],.48,n=6)
    lock("Plume",hair,[(1.02,-.255,3.405,.093),(1.123,-.283,2.984,.112),
         (1.175,-.31,2.695,.063),(1.31,-.322,2.466,.004)],.45)
    lock("Whisker lock",hair,[(.819,-.541,2.355,.089),(.736,-.6,2.04,.065),
         (.611,-.784,1.824+.067*s,.032),(.46,-.686,1.731+.08*s,.003)],.36,n=7)

    def line(name,mat,pts,offset=.009):
        lock(name,mat,[(x,face(x,z)-offset,z,r) for x,z,r in pts],.64,n=7,steps=3)

    def oval(name,mat,x,z,w,h,depth,tilt=0):
        # Bend each concentric ring around the cheek. Depth offsets separate
        # the white, limbal ring, iris, pupil and highlights even in profile.
        def point(t,r):
            a,b = w*cos(t)*r, h*sin(t)*r
            xx,zz = x+a, z+b+a*tilt
            return s*xx,face(xx,zz)-depth-.0015*(1-r*r),zz
        shape(name,mat,[[point(s*t,r) for t in angles(28 if w>.12 else 10)]
                        for r in ((1,.82,.64,.45,.23,.012) if w>.12 else (1,.67,.32,.018))])

    group = 3
    oval("Sclera",white,.428,2.862,.242,.167,.006,.024)
    line("Eyeliner",ink,[(.18,2.874,.002),(.226,2.966,.014),(.328,3.012,.022),
         (.445,3.022,.029),(.571,2.998,.033),(.645,2.954,.027),(.738,2.971,.002)],.024)
    line("Wing",ink,[(.567,3.001,.012),(.629,3.034,.012),(.654,3.078,.002)],.019)
    line("Lash",ink,[(.603,2.986,.012),(.687,3.026,.002)],.019)
    line("Lower lash",trim,[(.261,2.741,.001),(.422,2.695,.005),(.566,2.722,.004),(.639,2.766,.001)],.009)
    group = 4
    oval("Limbal ring",ink,.422,2.875,.154,.165,.015)
    oval("Amber",iris,.422,2.87,.143,.152,.019)
    oval("Pupil",ink,.422,2.901,.063,.082,.023)
    oval("Star",white,.422-.067*s,2.952,.033,.031,.027)
    oval("Star",white,.422+.066*s,2.811,.018,.017,.026)
    oval("Star",cream,.422-.069*s,2.812,.01,.011,.026)
    group = 6
    line("Brow",trim,[(.205,3.199,.005),(.337,3.255,.019),(.501,3.247,.016),(.686,3.176,.002)],.012)
    group = 2
    line("Mouth",ink,[(0,2.34,.009),(.062,2.319,.01),(.119,2.328,.009),(.15,2.358,.002)])
    for x in (.424,.478,.532):
        line("Blush",pink,[(x-.02,2.555,.003),(x+.016,2.609,.006)],.012)
ball("Nose glint",cream,(0,face(0,2.622)-.002,2.622),(.032,.006,.024),9,5)
ball("Nose",trim,(0,face(0,2.558)-.004,2.558),(.009,.008,.013),8,4)
group = 1
# Curved ribbons follow the forehead. The last few rings roll and
# narrow, with the ends staggered so they never form a horizontal cap.
def fringe(mat, stations):
    rings = []
    for x,z,w,depth,slant in smooth(stations,4):
        ring = []
        for t in angles(16):
            xx = x + max(.002,w)*cos(t)
            zz = z + slant*cos(t)
            plane = .115 + 1.04*sqrt(max(.04,1-((zz-3.18)/1.135)**2))
            tuck = .126*max(0,min(1,(3.72-zz)/.6))**2
            yy = -plane + .567*xx*xx + depth + tuck + min(.054,w*.61)*sin(t)
            ring.append((xx,yy,zz))
        rings.append(ring)
    shape("Fringe",mat,list(reversed(rings)))


for s in (-1,1):
    fringe(hair,[(.234*s,4.19,.139,.086,0),(.517*s,3.91,.225,.042,-.066*s),
           (.662*s,3.605,.201,.017,-.059*s),(.713*s,3.269,.121,.034,-.095*s),
           (.798*s,3.008+.051*s,.005,.041,0)])
    fringe(light,[(.132*s,4.234,.089,.077,0),(.332*s,4.02,.197,.011,0),
           (.491*s,3.705,.164,.003,-.046*s),(.591*s,3.417,.116,-.012,-.105*s),
           (.678*s,3.262-.043*s,.067,-.016,-.074*s),((.771+.015*s)*s,3.122-.042*s,.003,.02,0)])
fringe(hair,[(-.04,4.239,.102,.033,0),(-.208,4.026,.184,.002,0),
       (-.285,3.762,.13,-.018,.03),(-.274,3.43,.09,-.017,-.034),
       (-.258,3.221,.049,-.035,-.044),(-.171,3.064,.003,-.012,0)])
fringe(light,[(.046,4.222,.113,.061,0),(.167,4.039,.177,.006,0),
       (.266,3.671,.135,-.012,.023),(.291,3.371,.07,-.028,.029),(.231,3.071,.004,-.004,0)])
fringe(light,[(.063,4.235,.077,.069,0),(-.032,4.059,.156,-.016,0),
       (-.067,3.717,.224,-.041,.021),(-.057,3.408,.207,-.046,.014),
       (-.008,3.226,.17,-.052,-.055),(.063,3.139,.103,-.041,-.039),
       (.148,3.111,.003,-.012,0)])
fringe(light,[(.04,4.146,.046,.086,0),(.109,3.877,.093,-.024,0),
       (.174,3.552,.104,-.056,.032),(.204,3.296,.057,-.06,.039),(.183,3.063,.002,-.034,0)])
fringe(hair,[(-.206,4.132,.038,.061,0),(-.413,3.852,.071,-.024,0),
       (-.471,3.573,.043,-.05,.032),(-.485,3.332,.02,-.06,.038),(-.45,3.16,.003,-.047,0)])
fringe(light,[(.114,4.177,.021,.035,0),(.319,3.957,.055,-.048,.019),
       (.396,3.696,.035,-.049,.033),(.446,3.47,.023,-.049,.022),(.527,3.297,.002,-.043,0)])
strand("Cowlick",light,[(0,-.18,4.163,.067),(-.016,-.215,4.391,.068),
       (-.184,-.18,4.526,.046),(-.411,-.139,4.518,.003)],.81,12,4)
group = 0
loft("Neck",skin,list(smooth([(1.54,0,-.03,.345,.283),(1.78,0,-.045,.264,.258),
                  (1.93,0,-.067,.247,.272),(2.026,0,-.10,.271,.301),
                  (2.118,0,-.139,.318,.371),(2.235,0,-.144,.368,.451),
                  (2.37,0,-.129,.406,.458)],3)),32)
# Follow the same surface for the ribs and the interlaced wool.
# Cross sections of the ribcage, waist and hips under a loose garment.
# The front and back depths vary independently along the spine. Ease
# bridges the waist so the knit hangs away from the abdomen.
# z, width radius, front depth, back depth, ease
trunk = [(-.64,.898,.464,.502,.069),(-.538,.894,.479,.545,.133),
         (-.349,.853,.465,.591,.141),(-.142,.797,.454,.562,.142),
         (.094,.712,.443,.456,.141),(.294,.697,.437,.409,.132),
         (.548,.744,.519,.408,.114),(.758,.802,.573,.431,.095),
         (.974,.831,.602,.463,.083),(1.114,.839,.596,.475,.075),
         (1.289,.831,.539,.452,.068),(1.431,.779,.449,.399,.062),
         (1.55,.636,.366,.346,.051),(1.64,.465,.287,.268,.041),
         (1.77,.242,.222,.189,.021)]
body=[(h,w+ease,front+.68*ease,back+.57*ease) for h,w,front,back,ease in trunk]


def fold(x,z):
    # A broad tension arc under the yoke breaks into hanging folds.
    arc=exp(-((z-.736-.262*x*x+.038*x)/.125)**2)
    lower=exp(-((z-.204)/.653)**2)
    crease=.052*exp(-((x-.558-.122*z)/.114)**2) + .044*exp(-((x+.61-.132*z)/.108)**2)
    roll=exp(-((z+.432+.069*sin(3*x))/.086)**2)
    return .016*arc + lower*(crease-.024*cos(12*x+.86*z))-.033*roll


def drape(x,z,side,front,back):
    if side>=0:
        return side*(back+.027*sin(10*x+2.1*z)*exp(-((z-.57)/.92)**2))
    return side*(front-fold(x,z))


shape("Sweater",ivory,[[(w*cos(t),drape(w*cos(t),z,sin(t),f,b),z)
                        for t in angles(48)] for z,w,f,b in smooth(body,3)])
loft("Hem",knit,[(-.829,0,.021,.91,.51),(-.74,0,.021,.971,.548),(-.58,0,.023,.992,.56)],32)
def wool(x,z):
    for (h,w,f,b),(h1,w1,f1,b1) in zip(body,body[1:]):
        if h<=z<=h1:
            t=(z-h)/(h1-h)
            front=f+(f1-f)*t
            return drape(x,z,-sqrt(max(.01,1-(x/(w+(w1-w)*t))**2)),front,0)
    raise ValueError(z)

for x in (-.706,-.354,0,.354,.706):
    for i in range(15):
        s=1 if i%2 else -1
        z=-.548+i*.146+.041*sin(6*x+i*.295)
        if z+.242>1.56-.16*abs(x): break
        plait=[]
        for dx,dz,r in [(-.024,0,.01),(.034,.076,.031),(.079,.164,.033),(.061,.261,.009)]:
            xx=x+s*dx+.017*sin(z*4+x*5)
            plait.append((xx,wool(xx,z+dz)-.003,z+dz,r))
        strand("Cable knit",knit,plait,.284,6,2)
    if x>0:
        for s in (-1,1):
            xx=s*(x-.177)
            strand("Rib",ivory,[(xx,wool(xx,z)-.002,z,.009) for z,w,f,b in body[1:-2]],1,6,1)
loft("Skirt",boot,[(-1.24,0,0,.924,.588),(-1.16,0,0,.941,.599),(-.65,0,0,.737,.442)],24)
for s in (-1,1):
    group = 9
    x=s*.389
    loft("Stocking",sock,[(-2.719,x,0,.185,.186),(-2.131,x,0,.219,.226),(-1.961,x,0,.196,.218),
                          (-1.5,x,0,.284,.281),(-.92,x,0,.326,.321)],14)
    loft("Boot cuff",boot,[(-2.87,x,0,.246,.249),(-2.522,x,0,.243,.247),(-2.482,x,0,.217,.233)],16)
    ball("Boot",boot,(x,-.112,-2.852),(.26,.388,.213),16)
    loft("Sole",sock,[(-3.045,x,-.105,.231,.351),(-3.006,x,-.105,.27,.399),(-2.946,x,-.105,.268,.399)],18)
    ball("Buckle",gold,(x,-.254,-2.687),(.07,.025,.047),10,6)
    ball("Sock trim",cream,(x,0,-2.536),(.261,.27,.065))
    group = 7 if s<0 else 8
    # Corresponding rings in the resting and raised sleeves give each
    # arm its own editable Blender shape key, including the ribbed cuff.
    def sleeve(raised, bent=False):
        start = len(parts)
        def tube(name,mat,stations):
            rings=[]
            for x,y,z,r,angle in smooth(stations,2):
                rings.append([(s*(x+r*cos(t)),y+r*sin(t)*cos(angle),z+r*sin(t)*sin(angle))
                             for t in angles(18)])
            shape(name,mat,rings if s<0 else list(reversed(rings)))
        shoulder=[(.479,0,1.553,.075,0),(.67,-.016,1.445,.231,0),
                  (.874,-.056,1.271,.323,-.09),(1.028,-.077,.979,.349,-.156)]
        if bent:
            x,y,z=(1.028,-1.341,.57) if s<0 else (1.37,-1.34,.59)
            elbow=[(1.051,-.13,.776,.363,-.35),(1.098,-.231,.589,.378,-.69),
                   (1.137,-.364,.484,.385,-1.04),(1.168,-.517,.434,.391,-1.35)]
            end_angle=-pi/2
            arm=[(x+(1.16-x)*t,y+.69*t,z*(1-t)+.431*t,r,end_angle+.134*t)
                 for t,r in [(.94,.407),(.71,.424),(.57,.404),(.4,.411),(.23,.36),(.088,.295)]]
            k=1
        elif raised:
            x,y,z=(.654,-.976,1.75) if s<0 else (1.338,-.951,1.462)
            elbow=[(1.073,-.126,.657,.374,-.456),(1.119,-.221,.411,.397,-.88),
                   (1.118,-.377,.302,.401,-1.58),(1.07,-.566,.416,.39,-2.41)]
            end_angle=-pi
            arm=[(x+(1.059-x)*t,y+.207*t,z*(1-t)+.49*t,r,-pi+.41*t)
                 for t,r in [(.88,.418),(.59,.426),(.32,.38),(.235,.409),(.144,.34),(.08,.282)]]
            k=1
        else:
            x,y,z=1.415+.036*s,-.291+.117*s,-.594+.086*s
            elbow=[(1.111,-.112,.779,.359,-.073),(1.151,-.121,.647,.348,-.084),
                   (1.188,-.149,.501,.354,-.11),(1.225,-.183,.376,.373,-.18)]
            end_angle=0
            arm=[(x+(1.213-x)*t,y*(1-t)-.19*t,z*(1-t)+.336*t,r,-.15*t)
                 for t,r in [(.88,.411),(.666,.432),(.511,.41),(.409,.435),(.276,.398),(.102,.31)]]
            k=-1
        tube("Sleeve",ivory,shoulder+elbow+arm)
        # Carry a continuous cable around the outside of the elbow fold.
        curve=list(smooth(shoulder[1:]+elbow+arm,5))
        for i in range(12):
            side=(-1)**i
            plait=[]
            for j,dx,w in [(0,.061,.008),(3,.078,.027),(6,.032,.027),(9,-.024,.008)]:
                cx,cy,cz,r,angle=curve[4*i+j]
                dx=.012+side*dx
                depth=sqrt(max(.001,r*r-dx*dx))+.002
                if raised and angle < -1.5: depth=-depth
                plait.append((s*(cx+dx),cy-depth*cos(angle),cz-depth*sin(angle),w))
            strand("Sleeve cable",knit,plait,.288,5,2)
        tube("Turned cuff",knit,[(x,y-dz if bent else y,z if bent else z+k*dz,w,end_angle)
             for dz,w in [(-.238,.321),(-.195,.36),(-.128,.372),(.063,.351),(.093,.326),(.077,.26)]])
        for j in range(-3,4):
            angle=.408*j
            strand("Cuff rib",ivory,[(s*(x+r*sin(angle)),y-dz if bent else y-r*cos(angle),
                                         z+r*cos(angle) if bent else z+k*dz,.013)
                   for dz,r in [(-.203,.343),(-.112,.368),(.05,.348)]],1,6,2)
        # The fingers spread when waving, curl around the handle on the left.
        if bent:
            y-=.22
        palm_z=z+(.036 if bent else k*.182)
        spread = 1.21 if raised and s>0 else 1
        ball("Palm",skin,(s*x,y,palm_z),(.213*spread,.113,.204*spread),14,8,-s*.132)
        for i in range(4):
            u=i-1.5
            if (raised or bent) and s<0:
                ball("Grasp",skin,(s*(x+.081*u),y-.086,palm_z+.093+.029*cos(u)),
                     (.058,.071,.103),10,6,-.12*u)
            else:
                length=(.196,.236,.214,.149)[i]
                if bent:
                    ball("Finger",skin,(s*(x+.105*u),y-.155,palm_z+.097),
                         (.054,length,.067),10,6)
                else:
                    finger=ball("Finger",skin,(s*(x+.117*u*spread),y-.015,palm_z+k*(.123+length*.74)*spread),
                                (.052*spread,.052,length*spread),10,6,k*s*u*(.254 if raised else .083))
                    finger["index_finger"] = i==0
        ball("Thumb",skin,(s*(x-.166*spread),y-.068,palm_z+k*.052),(.066*spread,.064,.135*spread),10,6,-k*s*.56)
        return parts[start:]

    relaxed=sleeve(False)
    for pose, targets in [("Inspect" if s<0 else "Wave",sleeve(True)),("Elbow",sleeve(False,True))]:
        for base,target in zip(relaxed,targets,strict=True):
            if not base.data.shape_keys:
                base.shape_key_add(name="Basis")
            key=base.shape_key_add(name=pose)
            for v,dst in zip(target.data.vertices,key.data,strict=True):
                dst.co=v.co
            parts.remove(target)
            bpy.data.objects.remove(target,do_unlink=True)

group = 0
loft("Collar",gold,[(1.641,0,-.01,.39,.36),(1.68,0,-.01,.427,.386),(1.847,0,0,.40,.357)],28)
for z in (1.659,1.826):
    loft("Collar trim",trim,[(z,0,-.006,.421,.388),(z+.017,0,-.006,.422,.388)],28)
strand("Charm loop",gold,[(0,-.391,1.77,.021),(-.003,-.427,1.667,.023),
       (-.008,-.544,1.581,.02),(-.012,-.598,1.522,.02)],.84,8)
ball("Paw charm",gold,(-.012,-.578,1.388),(.158,.049,.158),24)
ball("Inset",cream,(-.012,-.611,1.388),(.128,.024,.128),20)
ball("Paw",boot,(-.012,-.636,1.354),(.064,.011,.044),12,6)
for i in (-1,0,1):
    ball("Toe",boot,(i*.06-.012,-.634,1.432-.019*abs(i)),(.024,.011,.029),9,6,i*.36)
group = 10
# Root seated inside the posterior hip. The bend first clears the
# sweater in depth, then sweeps to the side behind the swinging arm.
strand("Tail",hair,[(-.067,.491,-.607,.134),(-.28,.829,-.551,.15),
       (-.784,1.134,-.438,.173),(-1.226,1.432,-.216,.179),
       (-1.475,1.596,.159,.194),(-1.509,1.544,.656,.224),
       (-1.456,1.418,1.089,.246),(-1.517,1.368,1.371,.273),
       (-1.652,1.397,1.577,.199),(-1.782,1.466,1.704,.073),
       (-1.814,1.49,1.727,.005)],.94,20,4,(0,1,0))
for path in [
    [(1.31,1.369,1.136,.128),(1.381,1.412,1.403,.171),(1.444,1.434,1.61,.104),(1.556,1.46,1.763,.004)],
    [(1.487,1.418,1.322,.136),(1.66,1.365,1.386,.148),(1.782,1.364,1.435,.069),(1.879,1.423,1.557,.004)],
    [(1.528,1.437,.997,.146),(1.581,1.344,1.153,.139),(1.718,1.293,1.287,.063),(1.82,1.291,1.315,.004)],
    [(1.345,1.395,1.235,.139),(1.274,1.424,1.136,.099),(1.167,1.449,.921,.005)]]:
    strand("Tail tuft",light,[(-x,y,z,w) for x,y,z,w in path],.81,10,3)
# Match the waist-up drawing without changing either camera. Keep both
# arm shapes in the same space as the shoulders and the cuff.
for part in parts:
    mesh = part.data
    group = part["group"]
    for points in [mesh.vertices] + ([key.data for key in mesh.shape_keys.key_blocks] if mesh.shape_keys else []):
        for v in points:
            x,y,z = v.co
            if 1 <= group <= 6:
                if group in (2,3,4,6):
                    t = min(1, max(0, (2.70-z)/.60))
                    x *= 1-.041*t
                    if z < 2.69:
                        z += .055*(2.69-z)**2/.744
                if group in (1,5) and z>3.18:
                    z += .139*(z-3.18)/1.12
                if group == 5:
                    x += (1 if x>0 else -1)*.263*(z-3.644)
                    z -= .156*(abs(x)-.84)
                v.co = (.88*x,.88*y,3.5+.88*(z-3.5)-(.195*max(0,1.99-z) if group==1 else 0))
            elif group in (0,7,8,10):
                v.co.z += .182*min(1,max(0,(z+.65)/2.05))
            if group in (7,8):
                v.co.x *= 1-.023*min(1,max(0,(z-.39)/.8))*(1-min(1,max(0,-y-.4)))
            if group==10:
                # Lift the plume away from the ends of the back locks.
                t=min(1,max(0,(z+.33)/1.87))
                v.co.y+=.672*t*t*(3-2*t)
                v.co.z-=.105*t
            if part.name.startswith(("Paw","Toe","Inset")):
                # Tilt the pendant with the sweater surface.
                v.co.y-=.061+.392*(1.388-z)
            if part.name.startswith("Collar"):
                v.co.z += .092*(1-min(1,max(0,-y/.38)))
            if group in (7,8) and part.name.startswith("Sleeve"):
                v.co.y += .028*sin(8*x+3*z)*sin(3.5*z+1.2)*max(0,min(1,-y*3))
            if group not in (9,10):
                # Small shift of weight over the planted leg. Apply identically
                # to the basis and both arm targets to preserve the rig.
                t=min(1,max(0,(v.co.z+.43)/2.5))
                v.co.x += .059*t
                v.co.z -= .036*x*t
    mesh.update()


# Measure the palm after shoulder fitting and weight shift. Rest, Inspect
# and Elbow use the same grip socket as the hand in the WebGL renderer.
left_palm = next(p for p in parts if p["group"]==7 and p.name.startswith("Palm"))
sockets = []
for key in left_palm.data.shape_keys.key_blocks:
    centre = sum((v.co for v in key.data), Vector()) / len(key.data)
    sockets.append(centre + Vector((.073,-.154,.034)))
mount = sockets[1]


def at_grip(x, y, z, r):
    return mount.x+x+.145*z, mount.y+y, mount.z+z, r


# The grip is a separate finger pose so the index finger can still point
# at the cheek. Each curled finger matches the open finger's 7 × 10 rings.
group = 7
digits = [p for p in parts if p["group"]==7 and p.name.startswith(("Finger","Thumb"))]
assert len(digits)==5
for i, digit in enumerate(digits):
    if i==4:
        path=[(.002,.171,-.105,.035),(.064,.138,-.068,.074),(.108,.094,.021,.073),
              (.123,.041,.117,.069),(.091,.013,.182,.06),(.046,.005,.201,.046),
              (.013,.003,.205,.009)]
    elif i==0:
        # Let the index knuckle rise toward the ferrule.
        path=[(-.173,.124,.049,.032),(-.2,.048,.095,.067),
              (-.162,-.047,.143,.063),(-.072,-.087,.178,.054),
              (.008,-.107,.187,.052),(.089,-.077,.158,.046),
              (.102,-.041,.121,.009)]
    else:
        z=.151-.091*i
        reach=(.105,.087,.053)[i-1]
        path=[(-.178,.131,z-.082,.037),(-.205,.062,z-.04,.065),
              (-.175,-.033,z-.014,.065),(-.094,-.09,z,.056),
              (.008,-.109,z+.008,.054),(reach,-.079,z,.045),
              (reach+.007,-.041,z-.014,.012)]
    curled=strand("Grip guide",skin,[at_grip(*point) for point in path],1,10,1,(0,0,1))
    key=digit.shape_key_add(name="Grip")
    for v,dst in zip(curled.data.vertices,key.data,strict=True):
        dst.co=v.co
    parts.remove(curled)
    bpy.data.objects.remove(curled,do_unlink=True)

group = 11
# The handle passes through the origin of the grip, behind the knuckles.
strand("Handle",boot,[at_grip(0,0,h,r) for h,r in
       [(-.158,.042),(.022,.055),(.275,.052),(.408,.048)]],1,12)
strand("Ferrule",gold,[at_grip(0,0,h,r) for h,r in
       [(.279,.057),(.302,.069),(.338,.059),(.39,.068)]],1,12)
# Collapse the rim toward its connection to the shaft during pickup.
hinge = Vector(at_grip(0,0,.38,0)[:3])-mount
cx,cy,cz,_=at_grip(0,0,.823,0)
for r,mat,w in [(.428,trim,.057),(.434,gold,.042),(.382,shine,.014)]:
    strand("Lens rim",mat,[(cx+r*cos(t),cy-(mat!=trim)*.032,cz+r*sin(t),w)
          for t in [*angles(36),2*pi]],1,8,1)
for start,length in [(1.945,.654),(.152,.317)]:
    strand("Reflection",white,[(cx+.332*cos(start+t*length),cy-.047,
           cz+.332*sin(start+t*length),.003+.017*sin(pi*t)) for t in (0,.33,.67,1)],.6,6)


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
cam.data.ortho_scale=4.94
aim(cam,(0.44,-11,2.52),(0,0,2.252))
scene.render.engine='CYCLES'
scene.cycles.samples=12
scene.cycles.use_denoising=True
scene.render.film_transparent=True
scene.view_settings.view_transform='AgX'
scene.view_settings.exposure=-.54
scene.view_settings.look='AgX - Medium High Contrast'
scene.render.resolution_x, scene.render.resolution_y=780,1000
scene.render.resolution_percentage=100
scene.render.filepath=str(out/'Tama.png')
scene.render.threads_mode='FIXED'
scene.render.threads=6
# The magnifier lives on its own moving group in the interactive view.
for part in parts:
    if part["group"] == 11:
        part.hide_render = True
if '--mesh-only' not in sys.argv:
    bpy.ops.wm.save_as_mainfile(filepath=str(out/'Tama.blend'),compress=True)
    bpy.ops.render.render(write_still=True)
    scene.render.resolution_percentage=50
    scene.render.image_settings.file_format='WEBP'
    scene.render.image_settings.quality=90
    scene.render.filepath=str(root/'src/tama/portrait.webp')
    bpy.ops.render.render(write_still=True)


def export():
    verts, normals, colors, faces = [], [], [], []
    groups,styles,sleeve_rows = [],[],[]
    intervals = []
    # Both arm poses share an index set. Only the left digits have Grip.
    morph_indices, grip_indices = [], []
    channels = [[] for _ in range(6)]
    # Ink only the silhouette-bearing surfaces. Keep tiny stitches,
    # facial lines and lens reflections out of the hull index range.
    def outlined(part):
        return part.name.split(".")[0] in {
            "Cheeks","Hair cap","Back hair","Layer","Ear","Ear fluff","Ear tuft","Flyaway",
            "Cascade","Ribbon","Nape","Wave","Long side strands","Ringlet","Curl","Cheek tuft","Plume","Whisker lock",
            "Fringe","Wisp","Cowlick","Sweater","Hem","Sleeve","Turned cuff","Collar","Paw charm",
            "Tail","Tail tuft","Skirt","Boot","Stocking","Palm","Finger","Thumb","Grasp"}
    outline_count=0
    for part in sorted(parts,key=lambda part: not outlined(part)):
        # Blender keeps shallow raised stitches for the offline portrait.
        # In the app a line pattern on the fabric follows the arm morphs.
        if part.name.split(".")[0] in {"Cable knit","Sleeve cable","Rib"}:
            continue
        mesh = part.data
        base = len(verts)
        intervals.append([part.name.split(".")[0],part["group"],base,len(mesh.vertices)])
        mesh.calc_loop_triangles()
        faces.extend(tuple(i+base for i in tri.vertices) for tri in mesh.loop_triangles)
        if outlined(part):
            outline_count = len(faces)*3
        if mesh.shape_keys:
            keys = list(mesh.shape_keys.key_blocks)[1:]
            key_normals = [key.normals_vertex_get() for key in keys]
        group = part["group"]
        ink = part.name.split(".")[0]
        style = {"Cheeks":1, "Fringe":2, "Sweater":3, "Sleeve":3, "Turned cuff":4,
                 "Hem":4, "Collar":5, "Paw charm":5, "Mouth":6, "Ear fluff":7,
                 "Sclera":8, "Amber":9, "Lower lash":10, "Wing":11, "Lash":11,
                 "Ringlet":12, "Curl":12, "Cheek tuft":12,
                 "Ear lining":13, "Ear velvet":13, "Tail tuft":14}.get(ink,0)
        if ink in ("Lens rim","Reflection"):
            style=1
        # The first left finger has a separate extension in the thinking pose.
        if group==7 and part.get("index_finger"):
            style=15
        for v in mesh.vertices:
            styles.append(style)
            # The opaque material leaves vertex alpha available for the
            # rest coordinate along the sleeve, stable through both keys.
            row = (v.index//18)/(len(mesh.vertices)//18-1) if ink=="Sleeve" else 0
            sleeve_rows.append(1-row if group==7 else row)
            if mesh.shape_keys:
                deltas = [key.data[v.index].co-v.co for key in keys]
                if any(d.length > .0001 for d in deltas):
                    morph_indices.append(len(verts))
                    if len(keys)==3:
                        grip_indices.append(len(verts))
                    j = 3*v.index
                    for i,delta in enumerate(deltas):
                        dn = Vector(key_normals[i][j:j+3]) - v.normal
                        channels[2*i].append((delta.x,delta.z,-delta.y))
                        channels[2*i+1].append((dn.x,dn.z,-dn.y))
            verts.append(v.co.copy())
            normals.append(v.normal.copy())
            groups.append(group)
            color = mesh.materials[0].diffuse_color[:3]
            x,y,z = v.co
            if 1 <= group <= 6:
                x = (x-.059)/.88
                z = 3.5+(z-3.5+.036*x)/.88
            if part.name.startswith("Neck"):
                shade = max(0,min(1,(z-1.98)/.155))
                color = tuple(c*(f-.19*shade) for c,f in zip(color,(.889,.722,.651)))
            if part.name.startswith("Cheeks"):
                blush = max(0,1-((abs(x)-.456)/.32)**2-((z-2.58)/.176)**2)**1.6
                color = (color[0],color[1]*(1-.31*blush),color[2]*(1-.19*blush))
            if ink=="Layer":
                shade=1-.25*min(1,max(0,(3.37-z)*1.4))
                color=tuple(c*shade for c in color)
            if part.name.startswith("Fringe"):
                # Paint the seam on the lock itself so it stays attached
                # when the gallery rotates past three-quarter view.
                edge_factor = abs(v.normal.x + x*v.normal.y) if v.normal.y < 0 else 1
                shade = 1-.39*min(1, edge_factor**4)
                color = tuple(c*shade for c in color)
            if part.name.startswith("Amber"):
                u = max(0,min(1,(z-2.738)/.258))
                color = (.99-.88*u,.466*(1-u)**2+.042,.053)
            if group==10:
                # Interlocking cream and caramel fur, following the curl.
                strand_u = 24*(x+.52*y)
                seam=1.59+.36*(x+1.5)+.066*sin(strand_u)+.047*sin(2.7*strand_u)
                if z>seam:
                    color = cream.diffuse_color[:3]
            colors.append(color)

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
    for p,n,color,group,style,row in zip(verts,normals,colors,groups,styles,sleeve_rows):
        occlusion = 0
        for ray in rays:
            weight = n.dot(ray)
            if weight > 0:
                distance = tree.ray_cast(p+n*.003, ray, .4)[3]
                if distance is not None:
                    occlusion += weight*(1-distance/.4)
        # Don't let tiny raised facial lines cast a cheek-sized shadow.
        strength = .06 if group in (2,3,4,6) else .36
        if style in (3,4):
            strength = .32
        if group==1:
            strength = .66
        ao = max(.53, 1-strength*occlusion/16)
        # Convert to glTF's right-handed Y-up frame.
        buf.extend(struct.pack("<3f3b5B",p.x,p.z,-p.y,
                   round(n.x*127),round(n.z*127),round(-n.y*127),group+16*style,
                   *(round(c*ao*255) for c in color),round(row*255) if style==3 and group else 255))
    start = len(buf)
    for face in faces:
        buf.extend(struct.pack("<3H",*face))
    index_end = len(buf)
    buf += b'\0'*(-len(buf)%4)
    sparse_start = len(buf)
    for i in morph_indices:
        buf.extend(struct.pack("<H",i))
    buf += b'\0'*(-len(buf)%4)
    grip_start=len(buf)
    for i in grip_indices:
        buf.extend(struct.pack("<H",i))
    buf += bytes(-len(buf)%4)
    views, shapes = [], []
    for i,channel in enumerate(channels):
        views.append(dict(buffer=0,byteOffset=len(buf),byteLength=len(channel)*12))
        for xyz in channel:
            buf.extend(struct.pack("<3f",*xyz))
        attr = dict(componentType=5126,type='VEC3',count=len(verts),
                    sparse=dict(count=len(channel),indices=dict(bufferView=2 if i<4 else 3,componentType=5123),
                                values=dict(bufferView=4+i)))
        if i%2 == 0:
            attr.update(min=[min(0,min(v)) for v in zip(*channel)],
                        max=[max(0,max(v)) for v in zip(*channel)])
        shapes.append(attr)
    count=len(verts)
    coords=[(p.x,p.z,-p.y) for p in verts]
    doc = dict(asset=dict(version='2.0',generator='GitCat / design/tama/model.py'),
               scene=0, scenes=[dict(nodes=[0])], nodes=[dict(name="Tama",mesh=0)],
               extensionsUsed=['KHR_mesh_quantization'], extensionsRequired=['KHR_mesh_quantization'],
               materials=[dict(pbrMetallicRoughness=dict(metallicFactor=0,roughnessFactor=.72))],
               meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,NORMAL=1,COLOR_0=2),
                                         indices=3,material=0,targets=[dict(POSITION=4,NORMAL=5),
                                                                     dict(POSITION=6,NORMAL=7),
                                                                     dict(POSITION=8,NORMAL=9)])],
                            weights=[0,0,0],extras=dict(partByteOffset=15,outlineCount=outline_count,
                                gripSockets=[[p.x,p.z,-p.y] for p in sockets],
                                rimBase=[hinge.x,hinge.z,-hinge.y],
                                targetNames=["Lift","Elbow","Grip"]))],
               buffers=[dict(byteLength=len(buf))],
               bufferViews=[dict(buffer=0,byteLength=start,byteStride=20,target=34962),
                            dict(buffer=0,byteOffset=start,byteLength=index_end-start,target=34963),
                            dict(buffer=0,byteOffset=sparse_start,byteLength=len(morph_indices)*2),
                            dict(buffer=0,byteOffset=grip_start,byteLength=len(grip_indices)*2),
                            *views],
               accessors=[dict(bufferView=0,componentType=5126,type='VEC3',count=count,
                               min=list(map(min,zip(*coords))),max=list(map(max,zip(*coords)))),
                          dict(bufferView=0,byteOffset=12,componentType=5120,type='VEC3',normalized=True,count=count),
                          dict(bufferView=0,byteOffset=16,componentType=5121,type='VEC4',normalized=True,count=count),
                          dict(bufferView=1,componentType=5123,type='SCALAR',count=3*len(faces)),
                          *shapes])
    meta = json.dumps(doc,separators=(',',':')).encode()
    meta += b' '*(-len(meta)%4)
    buf += b'\0'*(-len(buf)%4)
    header = struct.pack('<4sIII4s',b'glTF',2,28+len(meta)+len(buf),len(meta),b'JSON')
    glb = header+meta+struct.pack('<I4s',len(buf),b'BIN\0')+buf
    # Keep Blender part names available to the offline geometry inspector.
    (out/'parts.json').write_text(json.dumps(intervals))
    (root/'src/tama/Tama.glb').write_bytes(glb)
    print(len(verts),'vertices,',len(faces),'triangles,',len(glb),'bytes')


export()
