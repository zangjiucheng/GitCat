// A single shared, on-demand WebGL pass. Only the fixed, bundled mesh from
// design/tama/model.py is supported. No scene graph, textures or frame loop.
import url from "./Tama.glb?url";

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
uniform float angle;
out vec3 shade;
void main() {
  float c=cos(angle), s=sin(angle);
  mat3 yaw=mat3(c,0,-s, 0,1,0, s,0,c);
  mat3 view=mat3(1,0,0, 0,.99,.14, 0,-.14,.99) * yaw;
  vec3 p=view * (position - vec3(0,2.24,0));
  gl_Position=vec4(p.x/1.88, p.y/2.41, -p.z/3., 1.);
  vec3 n=normalize(view*normal);
  float key=max(dot(n,normalize(vec3(-.55,.82,.75))),0.);
  float rim=max(dot(n,normalize(vec3(.6,.7,-.42))),0.);
  vec3 lit=color.rgb*(vec3(.60,.53,.54)+key*.61);
  lit+=vec3(1.,.69,.42)*(.36*pow(rim,3.));
  shade=pow(lit,vec3(1./2.2));
}`;

const fragment = `#version 300 es
precision mediump float;
in vec3 shade;
out vec4 pixel;
void main() { pixel=vec4(shade,1.); }`;

async function prepare() {
  // Yield to the graph and other startup work before allocating a context.
  const response = await fetch(url);
  if (!response.ok) throw new Error("Tama mesh unavailable");
  const bytes = await response.arrayBuffer();
  const header = new DataView(bytes);
  const jsonSize = header.getUint32(12, true);
  const { bufferViews, accessors } = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonSize)));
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
  const rotation = gl.getUniformLocation(program, "angle");
  for (const view of bufferViews) {
    gl.bindBuffer(view.target, gl.createBuffer());
    gl.bufferData(view.target, new Uint8Array(bytes, start + (view.byteOffset ?? 0), view.byteLength), gl.STATIC_DRAW);
  }
  for (let i = 0; i < 3; i++) {
    const attr = accessors[i];
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, i === 2 ? 4 : 3, attr.componentType, !!attr.normalized,
      bufferViews[0].byteStride, attr.byteOffset ?? 0);
  }
  const indices = accessors[3];
  // Reuse the first view across the nook, hero and gallery. Reopening the
  // detail panel or resetting a rotation should not submit another draw.
  const front = document.createElement("canvas");
  front.width = surface.width;
  front.height = surface.height;
  let cached = false;
  return (target: HTMLCanvasElement, degrees: number) => {
    const ctx = target.getContext("2d");
    if (!ctx || gl.isContextLost()) return false;
    ctx.globalCompositeOperation = "copy";
    if (cached && degrees === -8) {
      ctx.drawImage(front, 0, 0, target.width, target.height);
      return true;
    }
    gl.uniform1f(rotation, degrees * Math.PI / 180);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, indices.count, indices.componentType, 0);
    // Snapshot synchronously, before the browser discards the drawing buffer.
    // The two portraits keep their own angles without retaining two contexts.
    if (degrees === -8) {
      front.getContext("2d")!.drawImage(surface, 0, 0);
      cached = true;
    }
    ctx.drawImage(surface, 0, 0, target.width, target.height);
    return true;
  };
}

let shared: ReturnType<typeof prepare> | undefined;
export const renderer = () => shared ??= prepare();
