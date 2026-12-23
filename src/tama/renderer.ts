// Shared on-demand WebGL rendering. Only the fixed, bundled mesh from
// design/tama/model.py is supported. No scene graph, textures or frame loop.
import url from "./Tama.glb?url";
import { HAT_PART, santaHat } from "./santahat";

// The spare byte after the normal packs a joint in the low nibble and
// a material mask in the high nibble. Both passes reuse the same mesh.
export type Pose = {
  lookX?: number; lookY?: number; tilt?: number; smile?: number;
  wink?: number; ears?: number; lens?: number; step?: number;
  blink?: number; nod?: number; breath?: number; wrist?: number;
  turn?: number; fold?: number; cheek?: number;
  think?: number; wave?: number; full?: boolean; worry?: number;
};

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
layout(location=3) in float part;
layout(location=4) in vec3 raised;
layout(location=5) in vec3 raisedNormal;
layout(location=6) in vec3 bent;
layout(location=7) in vec3 bentNormal;
layout(location=8) in vec3 curled;
layout(location=9) in vec3 curledNormal;
uniform vec3 rimBase;
uniform mat3 sockets; // palm anchors at rest, raised and mid-lift
uniform vec2 idleHands; // gather sleeves, rest cheek
uniform vec4 life; // blink, head pitch, breath, wrist
uniform float angle;
uniform bool outline;
uniform bool festive; // hat, red sweater and room above the head
uniform float inkScale;
uniform vec4 gaze; // x, y, tilt, raised ears
uniform vec4 mood; // smile, wink, concern, wave
uniform vec4 motion; // lift glass, walk cycle, full figure, thinking
out vec3 shade;
out vec3 fabric;
out vec3 detail;
out float aperture;
flat out int paint;

// Blender exports linear vertex colours. The canvas expects sRGB, as
// do the hand-painted ramps below. Encode once, with no filmic curve.
vec3 srgb(vec3 c) {
  return mix(12.92*c,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,step(.0031308,c));
}

mat2 rot(float a) {
  float c=cos(a), s=sin(a);
  return mat2(c,s,-s,c);
}

void main() {
  vec3 p=position, n=normal, base=color.rgb;
  int id=int(part)&15, style=int(part)>>4;
  // Dye the wool red and leave the cream hem and cuffs. The mesh's own
  // red channel keeps the baked occlusion.
  if (festive && style==3) base=vec3(.53,.026,.034)*(color.r/.83);
  // Work in the original head space so the weight shift never changes
  // which side owns a lash or the centre of the cat mouth.
  if (id>=1 && id<=6) {
    p.x-=.059;
    p.y+=.036*p.x/.88;
  }
  vec3 local=p;
  fabric=vec3(0.);
  paint=0;
  aperture=1.;
  detail=vec3(0.);
  float think=motion.w;
  float side=sign(p.x), lift=motion.x, gait=motion.y;
  float happy=mood.x;
  float shut=max(life.x,max(happy,side>0.?mood.y:0.));
  if (id>=1 && id<=6) {
    // Facial landmarks below are in the sculpt's local space, before
    // the head-to-shoulder proportion adjustment in model.py.
    const vec3 centre=vec3(0.,3.5,0.);
    p=centre+(p-centre)/.88;
    local=p;
    if (id==3 || id==4) {
      float u=(abs(p.x)-.428)/.242;
      if (id==4) {
        // The small curved iris patches travel as one painted surface.
        vec2 d=gaze.xy*vec2(.032,.014);
        p.xy+=d;
        u=(abs(p.x)-.428)/.242;
        p.z-=d.x*p.x*1.14+(p.y-3.08)*d.y;
      }
      if (style==8 || style==9) {
        paint=style;
        detail=vec3((local.x-side*.422)/.143,(local.y-2.87)/.152,0.);
      }
      if (shut>0.) {
        // Keep lash thickness at full closure. The eyeball patches tuck
        // behind the lid, avoiding the old squashed, triangular pupil.
        float close=smoothstep(0.,.91,shut);
        float lid=2.825+.068*happy-(.012+.088*happy)*u*u;
        bool lash=id==3 && (style==0 || style==11);
        if (!lash && close>.992) {
          gl_Position=vec4(2.,2.,2.,1.);
          return;
        }
        float line=3.025-.105*u*u+.032*u;
        if (lash || style==10) {
          float from=lash ? line : p.y;
          float dy=(lid-from)*close;
          p.z+=.2*dy+close*(lash ? .035 : -.008);
          p.y+=dy;
        } else {
          // Clip the stationary iris between the moving eyelids. This
          // keeps both catchlights round even halfway through a blink.
          float upper=mix(line,lid,close);
          float lower=mix(2.686+.111*u*u,lid,close);
          aperture=min(upper-p.y,p.y-lower);
        }
      }
    }
    if (id==5) {
      vec2 pivot=vec2(side*.862,3.621);
      mat2 ear=rot(side*(gaze.w-.32*mood.z));
      p.xy=ear*(p.xy-pivot)+pivot;
      n.xy=ear*n.xy;
    }
    if (id==6) {
      float arch=(abs(p.x)-.428)*4.;
      p.y+=.037*happy-.101*mood.z*arch+think*(.083*arch-.043*side-.073);
      p.z+=.016*think;
    }
    if (style==6) {
      float u=abs(p.x)/.15;
      p.y+=u*(.024*u*happy-.062*mood.z);
      p.y+=think*(.025+.032*u-.077*u*u+.041*side*u);
      p.x*=1.+.38*happy-.56*think;
      p.x+=.018*think;
      p.z+=.034*think;
    }
    mat2 yaw=rot(-.17*gaze.x);
    mat2 pitch=rot(-.109*gaze.y+.046*happy+life.y);
    mat2 tilt=rot(gaze.z);
    p.y-=2.50;
    p.xz=yaw*p.xz; n.xz=yaw*n.xz;
    p.yz=pitch*p.yz; n.yz=pitch*n.yz;
    p.xy=tilt*p.xy; n.xy=tilt*n.xy;
    p.y+=2.50;
    p=centre+(p-centre)*.88;
    p.y-=.036*p.x/.88;
    p.x+=.059;
  } else if (id==7 || id==8 || id==11) {
    // Interpolate through a forward-facing cuff at mid-lift. Directly
    // blending the opposed wrist rings would flatten the sleeve.
    float fold=idleHands.x, cheek=idleHands.y;
    float amount=id==8 ? mood.w+.68*fold : min(1.,lift+think+.68*fold+cheek);
    float mid=4.*amount*(1.-amount);
    float up=amount-.5*mid;
    vec3 grip=sockets[0]*(1.-mid-up)+sockets[1]*up+sockets[2]*mid;
    grip.z-=gait*.27;
    grip.x+=.104*think;
    if (id==11) {
      if (lift<.4) { gl_Position=vec4(2.,2.,2.,1.); return; }
      vec3 offset=position-sockets[1];
      // Keep the shaft in the fist as the lens opens above the knuckles.
      if (style==1) offset=mix(rimBase,offset,smoothstep(.4,.75,lift));
      p=grip+offset;
    } else {
      float hand=smoothstep(.13,1.68,raised.y);
      p+=raised*up+bent*mid;
      n+=raisedNormal*up+bentNormal*mid;
      p.z+=hand*gait*.27*side;
      if(id==7 && think>0.) {
        // Reuse the grip pose for the cheek gesture. Uncurl just the
        // index finger and keep the magnifier on its own channel.
        if (style==15) {
          float tip=clamp((position.y+raised.y-2.11)*5.,0.,1.);
          p.y+=.216*tip*think;
          p.x-=.088*tip*think;
          p.z-=.084*tip*think;
        }
        p.x+=.104*think*hand;
      }
      if (id==7 && lift>0. && dot(curled,curled)>0.) {
        // Wrap the four fingers across the front, with the thumb behind.
        // Hold their offsets relative to the same socket as the handle.
        float curl=smoothstep(.22,.44,lift);
        p=mix(p,grip+(position+curled-sockets[1]),curl);
        n=mix(n,normal+curledNormal,curl);
      }
      // Turn both forearms in from the elbow. Keep the shoulder fixed
      // and use a single rotation for each cuff, palm and fingers.
      if (fold>0.) {
        vec2 elbow=vec2(side*1.12,.43);
        mat2 gather=rot(side*.79*fold*(1.-smoothstep(.37,.94,position.y)));
        p.xz=elbow+gather*(p.xz-elbow);
        n.xz=gather*n.xz;
      }
      // The resting cuff comes forward slightly with the breath.
      float relaxed=(1.-amount)*(1.-smoothstep(.28,1.12,position.y));
      p.z+=relaxed*(.095+life.z*.85);
      if (id==7) p.x+=.052*cheek*hand;
      if(id==8) {
        vec2 pivot=vec2(1.39,1.596);
        mat2 sway=rot(life.w*hand);
        p.xy=sway*(p.xy-pivot)+pivot;
        n.xy=sway*n.xy;
      }
    }
  } else if (id==9) {
    mat2 leg=rot(gait*side*.522);
    p.y+=1.21;
    p.yz=leg*p.yz;
    p.y-=1.21;
    n.yz=leg*n.yz;
  } else if (id==10) {
    p.x+=smoothstep(-.4,1.9,p.y)*(.19*gait+.14*gaze.x+1.48*life.z);
  }
  p.y+=life.z*smoothstep(-.15,1.30,position.y);
  mat2 turn=rot(-angle);
  p.xz=turn*p.xz; n.xz=turn*n.xz;
  // Pull back just enough for the hat, keeping the bottom edge in place.
  float halfH=festive ? mix(2.76,4.3,motion.z) : mix(2.46,4.05,motion.z);
  p.y-=festive ? mix(2.55,1.04,motion.z) : mix(2.25,.79,motion.z);
  if (outline) {
    // Inverted hull. Displace in projected pixels, with a finer stroke
    // along the internal fringe and a lighter line on the wool.
    bool wool=style==3 || style==4;
    float width=style==2 ? 1.29 : wool ? 1.68 : style==5 ? 1.29 : style==7 ? .96 : 1.74;
    if (style==12) width*=.54+.42*smoothstep(1.08,2.52,local.y);
    if (id==1 && local.z<-.1) width*=1.-.82*smoothstep(3.23,3.95,local.y);
    if (id==1 && local.z>.22) width*=1.-.82*smoothstep(3.79,4.28,local.y);
    width*=1.-.22*clamp(n.y,0.,1.);
    p.xy+=n.xy*width*inkScale*(2.*halfH/500.);
    p.z-=.022;
    shade=wool || style==7 ? vec3(.477,.249,.164) :
          style==2 ? vec3(.443,.166,.093) : vec3(.319,.124,.092);
    gl_Position=vec4(p.x/(halfH*.78),p.y/halfH,-p.z/3.,1.);
    return;
  }
  gl_Position=vec4(p.x/(halfH*.78),p.y/halfH,-p.z/3.,1.);
  n=normalize(n);
  float key=dot(n,normalize(vec3(-.37,.64,.91)));
  float soft=smoothstep(-.44,.61,key);
  vec3 albedo=srgb(base);
  vec3 lit=albedo*mix(vec3(.78,.59,.53),vec3(1.05,1.02,.98),soft);
  if (id==2 || id==3 || id==4 || id==6) lit=albedo;
  if (id==2 && style==14) {
    // Felt and fur: the same two-step warm ramp as the wool.
    vec3 felt=mix(vec3(.66,.52,.50),vec3(.90,.84,.80),smoothstep(-.32,-.05,key));
    lit=albedo*mix(felt,vec3(1.05,1.02,.98),smoothstep(.27,.50,key));
  }
  if (id==2 && style==1 && local.z>.25) {
    // Flatten the cheek normals and paint a distance field under the
    // fringe. No view-dependent eye socket or nose shadow.
    float x=abs(local.x);
    float fringe=3.053+.215*smoothstep(.18,.4,x)-.155*smoothstep(.44,.75,x);
    float edge=min(fringe-local.y,.72-x+.63*max(0.,2.66-local.y));
    float mask=(1.-smoothstep(-.018,.093,edge))*smoothstep(2.27,2.68,local.y);
    vec3 cheek=normalize(mix(n,vec3(0.,0.,1.),.71));
    float turn=1.-smoothstep(.55,.88,dot(cheek,normalize(vec3(-.37,.64,.91))));
    lit=albedo*mix(vec3(1.,.998,.994),vec3(.955,.784,.724),max(mask,.165*turn));
  }
  if (style==3) {
    // Bind the knit coordinates to the relaxed sleeve through both keys.
    float x=local.x-.059*smoothstep(-.43,2.07,local.y);
    float y=local.y+.036*x;
    float seam=.958+.215*(1.06-y)+.027*side;
    fabric=id==0 ? vec3(x,y,1.) : vec3(abs(x)-seam,2.72*color.a-.732,2.);
  }
  if (style==3 || style==4) {
    float x=local.x-.059, y=local.y;
    float fold=y-.482-.115*sin(x*3.8+.38)-.14*x;
    float hem=(1.-smoothstep(-.048,.069,fold))*.69;
    float tuck=smoothstep(.62,.825,abs(x+.065*sin(y*5.)))*(1.-smoothstep(1.18,1.59,y));
    float seam=id==0 ? max(hem,tuck) : .42*(1.-smoothstep(-.2,.4,key));
    float collar=(1.-smoothstep(.33,.54,abs(x)))*smoothstep(1.55,1.82,y);
    vec3 wool=mix(vec3(.775,.573,.457),vec3(.933,.833,.734),smoothstep(-.29,-.09,key));
    wool=mix(wool,vec3(1.016,.986,.968),smoothstep(.34,.48,key));
    // The inside of the dropped sleeve has a narrow contact shadow
    // where the arm meets the sweater, widening toward the underarm.
    float inner=1.-smoothstep(-.86,-.56,normal.x*side);
    if (id!=0) wool*=mix(vec3(1.),vec3(.845,.692,.593),inner);
    lit=albedo*wool*mix(vec3(1.),vec3(.918,.798,.736),max(seam,collar));
  }
  if (id==1 || id==5 || id==10) {
    // Independent display-space inks for shadow, midtone and sunlit locks.
    // Retain the occlusion and value differences of the underlying paint.
    vec3 root=vec3(.647,.302,.161);
    vec3 ramp=mix(root,vec3(.788,.447,.211),smoothstep(-.19,-.046,key));
    ramp=mix(ramp,vec3(.91,.581,.277),smoothstep(.37,.52,key));
    float rim=(1.-smoothstep(.12,.48,abs(n.z)))*smoothstep(.0,.73,n.y);
    float value=clamp(albedo.r/.85,.51,1.05);
    lit=mix(vec3(.471,.208,.122),ramp,smoothstep(.42,.98,value));
    lit*=.5+.5*value;
    if (id==1) {
      float crown=smoothstep(3.54,4.40,local.y);
      float layer=1.-smoothstep(.38,.77,local.z);
      lit*=mix(vec3(.952,.954,.977),vec3(.755,.617,.661),max(crown,.76*layer));
    }
    lit+=rim*vec3(.091,.048,.027);
    if (style==13 || style==7 || (id==10 && albedo.b>.42)) {
      lit=albedo*mix(vec3(.82,.61,.55),vec3(1.,1.,1.),soft);
    }
    if (id==1 && (style==2 || style==12) && local.z>.4) {
      paint=style;
      detail=vec3(local.xy,smoothstep(.09,.67,normal.z));
    }
  }
  shade=lit;
}`;

const fragment = `#version 300 es
precision mediump float;
in vec3 shade;
in vec3 fabric;
in vec3 detail;
in float aperture;
flat in int paint;
out vec4 pixel;

// Tapered strokes in the lock's rest space, with independently placed
// ends. They rotate with the head and never track a specular light.
float stroke(vec2 p, vec2 start, vec2 end, float radius) {
  vec2 d=end-start;
  float t=clamp(dot(p-start,d)/dot(d,d),0.,1.);
  float a=2.*t-1.;
  float r=radius*(1.-.93*a*a);
  return 1.-smoothstep(r-.007,r+.012,length(p-start-t*d));
}

float fringeLight(vec2 p) {
  p.y+=.025*cos(21.*p.x+.54)+.009*sin(42.*p.x);
  float v=stroke(p,vec2(-.242,3.772),vec2(-.158,3.545),.039);
  v=max(v,stroke(p,vec2(-.197,3.676),vec2(-.017,3.642),.069));
  v=max(v,stroke(p,vec2(-.028,3.737),vec2(.011,3.536),.028));
  v=max(v,stroke(p,vec2(.076,3.713),vec2(.118,3.578),.022));
  v=max(v,stroke(p,vec2(.114,3.687),vec2(.274,3.627),.061));
  v=max(v,stroke(p,vec2(.308,3.826),vec2(.274,3.615),.036));
  v=max(v,stroke(p,vec2(.401,3.813),vec2(.474,3.701),.032));
  v=max(v,stroke(p,vec2(-.481,3.876),vec2(-.533,3.681),.047));
  return max(v,stroke(p,vec2(-.591,3.853),vec2(-.625,3.728),.019));
}

vec3 amber(vec2 uv) {
  float r=length(uv);
  vec3 gold=mix(vec3(.99,.788,.347),vec3(.737,.395,.141),smoothstep(-.87,.16,uv.y));
  gold=mix(gold,vec3(.284,.105,.101),smoothstep(.02,.57,uv.y));
  gold+=vec3(.13,.12,.05)*smoothstep(.42,.72,r)*(1.-smoothstep(-.6,-.18,uv.y));
  gold=mix(gold,vec3(.345,.123,.083),smoothstep(.83,1.,r));
  return gold;
}

// The two sides of a cable alternate where they pass underneath. Use
// screen derivatives to soften a stitch before it becomes sub-pixel.
float yarn(float x, float y, float aa) {
  float t=fract(y/.292);
  float curve=.11*sin(2.42*t)-.021;
  return (1.-smoothstep(.001,.006+aa,abs(x-curve)))*smoothstep(.0,.062,min(t,1.-t));
}

void main() {
  if (aperture<0.) discard;
  vec3 col=shade;
  if (paint==2 || paint==12) {
    vec2 uv=detail.xy;
    float glint=paint==2 ? fringeLight(uv) :
      max(stroke(vec2(abs(uv.x),uv.y),vec2(.92,3.851),vec2(.989,3.649),.039),
          stroke(vec2(abs(uv.x),uv.y),vec2(.917,2.268),vec2(.733,1.981),.044));
    if (paint==12) {
      vec2 q=vec2(abs(uv.x),uv.y);
      glint=max(glint,stroke(q,vec2(.883,2.147),vec2(.789,2.086),.038));
      glint=max(glint,stroke(q,vec2(.756,2.036),vec2(.707,2.021),.017));
    }
    col=mix(col,vec3(1.,.816,.502),.79*glint*detail.z);
  }
  if (paint==8 || paint==9) {
    col=paint==9 ? amber(detail.xy) :
      mix(vec3(1.,.975,.926),vec3(.81,.643,.617),smoothstep(.13,.76,detail.y));
  }
  if (fabric.z>.5) {
    float y=fabric.y+.027*sin(fabric.x*7.+fabric.y*3.);
    float x=fabric.x+.014*sin(3.2*y+fabric.x);
    float aa=clamp(fwidth(x)+fwidth(y),.003,.023)*.56;
    if (fabric.z<1.5) {
      float row=floor(x/.404+.5);
      y+=row*.094+.038*sin(row*2.3+y*5.);
      x-=row*.404;
    }
    x*=1.+.18*sin(4.*y+3.*fabric.x);
    float stitch=max(yarn(x,y,aa),yarn(-x,y+.049,aa));
    float rib=1.-smoothstep(.003,.008+aa,abs(abs(x)-.162));
    float amount=(.84*stitch+.32*rib)*(1.-smoothstep(1.42,1.736,y));
    col-=amount*vec3(.112,.145,.141);
    if (fabric.z<1.5) {
      float dart=abs(fabric.x+.041*sin(3.*y+.43))-.56-.18*(.03-y);
      float crease=(1.-smoothstep(.001,.029,abs(dart)))*(1.-smoothstep(-.14,.54,y));
      col-=crease*vec3(.128,.164,.139);
    }
  }
  pixel=vec4(col,1.);
}`;

async function prepare() {
  // Yield to the graph and other startup work before allocating a context.
  const response = await fetch(url);
  if (!response.ok) throw new Error("Tama mesh unavailable");
  const bytes = await response.arrayBuffer();
  const header = new DataView(bytes);
  const jsonSize = header.getUint32(12, true);
  const { bufferViews, accessors, meshes } = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonSize)));
  const start = 28 + jsonSize;
  const surface = document.createElement("canvas");
  surface.width = 390;
  surface.height = 500;
  const gl = surface.getContext("webgl2", { antialias: true, powerPreference: "low-power" });
  if (!gl) throw new Error("WebGL2 unavailable");
  surface.addEventListener("webglcontextlost", () => { shared = undefined; });

  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Shader error");
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  const hull = gl.getUniformLocation(program, "outline");
  const dressed = gl.getUniformLocation(program, "festive");
  const inkScale = gl.getUniformLocation(program, "inkScale");
  const rotation = gl.getUniformLocation(program, "angle");
  for (const view of bufferViews.slice(0,2)) {
    gl.bindBuffer(view.target, gl.createBuffer());
    gl.bufferData(view.target, new Uint8Array(bytes, start + (view.byteOffset ?? 0), view.byteLength), gl.STATIC_DRAW);
  }
  for (let i = 0; i < 3; i++) {
    const attr = accessors[i];
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, i === 2 ? 4 : 3, attr.componentType, !!attr.normalized,
      bufferViews[0].byteStride, attr.byteOffset ?? 0);
  }
  const partOffset = meshes[0].extras.partByteOffset;
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.UNSIGNED_BYTE, false, bufferViews[0].byteStride, partOffset);
  gl.uniformMatrix3fv(gl.getUniformLocation(program, "sockets"), false, meshes[0].extras.gripSockets.flat());
  // Expand the sparse arm and finger poses once for both draw passes.
  for (const location of [4, 5, 6, 7, 8, 9]) {
    const sparse = accessors[location].sparse;
    const ids = new Uint16Array(bytes, start + bufferViews[sparse.indices.bufferView].byteOffset, sparse.count);
    const values = new Float32Array(bytes, start + bufferViews[sparse.values.bufferView].byteOffset, sparse.count * 3);
    const target = new Float32Array(accessors[0].count * 3);
    for (let i = 0; i < ids.length; i++) {
      for (let j = 0; j < 3; j++) target[3*ids[i]+j] = values[3*i+j];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, target, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0);
  }
  const hands = gl.getUniformLocation(program, "idleHands");
  const life = gl.getUniformLocation(program, "life");
  const gaze = gl.getUniformLocation(program, "gaze");
  const mood = gl.getUniformLocation(program, "mood");
  const motion = gl.getUniformLocation(program, "motion");
  const indices = accessors[3];
  // Reuse the first view across the nook, hero and gallery. Reopening the
  // detail panel or resetting a rotation should not submit another draw.
  // Five shared samples per resting pose cover the whole breath. Limit
  // the cache to the default angle so dragging never retains extra frames.
  // Built on the first festive draw, so the rest of the year pays nothing.
  // Its own vertex array leaves the sparse pose attributes at zero.
  let hat: { array: WebGLVertexArrayObject; count: number } | undefined;
  function drawHat() {
    if (!hat) {
      const mesh = santaHat(), array = gl!.createVertexArray()!;
      gl!.bindVertexArray(array);
      const attributes = [[mesh.position, 3], [mesh.normal, 3], [mesh.color, 4],
        [mesh.position.filter((_, i) => i % 3 === 0).fill(HAT_PART), 1]] as const;
      attributes.forEach(([data, size], i) => {
        gl!.bindBuffer(gl!.ARRAY_BUFFER, gl!.createBuffer());
        gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(data), gl!.STATIC_DRAW);
        gl!.enableVertexAttribArray(i);
        gl!.vertexAttribPointer(i, size, gl!.FLOAT, false, 0, 0);
      });
      gl!.bindBuffer(gl!.ELEMENT_ARRAY_BUFFER, gl!.createBuffer());
      gl!.bufferData(gl!.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.index), gl!.STATIC_DRAW);
      hat = { array, count: mesh.index.length };
    }
    gl!.bindVertexArray(hat.array);
    gl!.drawElements(gl!.TRIANGLES, hat.count, gl!.UNSIGNED_SHORT, 0);
    gl!.bindVertexArray(null);
  }
  const idleFrames = new Map<number, HTMLCanvasElement>();
  return (target: HTMLCanvasElement, degrees: number, pose?: Pose, asleep = false) => {
    const resting = degrees === -8 && (asleep || !pose || Object.keys(pose).every(key => key === "breath"));
    const amplitude = asleep ? .028 : .018;
    const sample = Math.min(4, Math.round((pose?.breath ?? 0)*4/amplitude));
    const festive = document.documentElement.dataset.theme === "winter";
    const key = sample + (asleep ? 5 : 0) + (festive ? 10 : 0);
    const cached = resting && idleFrames.get(key);
    const ctx = target.getContext("2d");
    if (!ctx || gl.isContextLost()) return false;
    ctx.globalCompositeOperation = "copy";
    if (cached) {
      ctx.drawImage(cached, 0, 0, target.width, target.height);
      return true;
    }
    gl.uniform1f(rotation, degrees * Math.PI / 180);
    gl.uniform2f(hands, pose?.fold ?? 0, pose?.cheek ?? 0);
    gl.uniform4f(life, pose?.blink ?? 0, pose?.nod ?? 0, resting ? sample*amplitude/4 : pose?.breath ?? 0, pose?.wrist ?? 0);
    gl.uniform4f(gaze, pose?.lookX ?? 0, pose?.lookY ?? 0, pose?.tilt ?? 0, pose?.ears ?? 0);
    gl.uniform4f(mood, pose?.smile ?? 0, pose?.wink ?? 0, pose?.worry ?? 0, pose?.wave ?? 0);
    gl.uniform4f(motion, pose?.lens ?? 0, pose?.step ?? 0, pose?.full ? 1 : 0, pose?.think ?? 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1i(dressed, festive ? 1 : 0);
    gl.uniform1i(hull, 0);
    gl.drawElements(gl.TRIANGLES, indices.count, indices.componentType, 0);
    if (festive) drawHat();
    gl.uniform1i(hull, 1);
    gl.uniform1f(inkScale, pose?.full ? 1.36 : 1);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    gl.drawElements(gl.TRIANGLES, meshes[0].extras.outlineCount, indices.componentType, 0);
    if (festive) drawHat();
    gl.disable(gl.CULL_FACE);
    // Snapshot synchronously, before the browser discards the drawing buffer.
    // The two portraits keep their own angles without retaining two contexts.
    if (resting) {
      const front = document.createElement("canvas");
      front.width = surface.width;
      front.height = surface.height;
      front.getContext("2d")!.drawImage(surface, 0, 0);
      idleFrames.set(key, front);
    }
    ctx.drawImage(surface, 0, 0, target.width, target.height);
    return true;
  };
}

let shared: ReturnType<typeof prepare> | undefined;
export const renderer = () => shared ??= prepare();
