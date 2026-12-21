// Run from the repository root after model.py. Only the local inspector
// receives section IDs and debug uniforms. GitCat bundles the original shader.
import ts from "typescript";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
} from "node:fs";

const dest = "output/tama-3d/preview/iv";
mkdirSync(dest, { recursive: true });
const version = process.argv[2] || "v4";
if (!["v3", "v4"].includes(version)) throw Error("Expected v3 or v4");
copyFileSync("src/tama/Tama.glb", dest + "/" + version + ".glb");
copyFileSync("output/tama-3d/parts.json", dest + "/" + version + ".json");
copyFileSync("design/tama/inspector.html", dest + "/index.html");

let code = readFileSync("src/tama/renderer.ts", "utf8");
function replace(search, value) {
  if (!code.includes(search))
    throw Error("Update inspector hook for " + search);
  code = code.replaceAll(search, value);
}
replace('import url from "./Tama.glb?url";', "");
replace(
  "async function prepare() {",
  "export async function prepare(url, ranges) {",
);
replace(
  "layout(location=0)",
  `layout(location=10) in float section;
uniform int visibleMask;
uniform int surfaceMode;
uniform vec3 framing;
layout(location=0)`,
);
replace(
  "  vec3 p=position",
  `  if((visibleMask & (1<<int(section)))==0){ gl_Position=vec4(2.,2.,2.,1.);return; }
  vec3 p=position`,
);
replace("mix(2.46,4.05,motion.z)", "framing.x");
replace("mix(2.25,.79,motion.z)", "framing.y");
replace("halfH*.78", "halfH*framing.z");
replace(
  "  shade=lit;",
  `  shade=lit;
  if(surfaceMode!=0){
    fabric=vec3(0.);
    paint=0;
    shade=surfaceMode==1?vec3(.28+.58*clamp(.42+.58*key,0.,1.)):vec3(.965,.90,.79);
  }`,
);
replace("surface.width = 390;", "surface.width = 600;");
replace(
  "  const life = gl.getUniformLocation",
  `  const sections=new Uint8Array(accessors[0].count);
  for(const [index,first,length] of ranges)sections.fill(index,first,first+length);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,sections,gl.STATIC_DRAW);
  gl.enableVertexAttribArray(10);
  gl.vertexAttribPointer(10,1,gl.UNSIGNED_BYTE,false,0,0);
  const life = gl.getUniformLocation`,
);
replace("asleep = false) => {", "asleep = false, opts) => {");
replace("const resting = degrees === -8", "const resting = false");
replace(
  "    gl.uniform1f(rotation,",
  `    const width=Math.round(500*opts.frame[2]);
    if(surface.width!==width)surface.width=width;
    gl.viewport(0,0,surface.width,surface.height);
    gl.uniform1i(gl.getUniformLocation(program,'visibleMask'),opts.mask);
    gl.uniform1i(gl.getUniformLocation(program,'surfaceMode'),opts.mode);
    gl.uniform3fv(gl.getUniformLocation(program,'framing'),opts.frame);
    gl.uniform1f(rotation,`,
);
replace(
  "    gl.uniform1i(hull, 1);",
  "    if(!opts.mode){ gl.uniform1i(hull, 1);",
);
replace("    gl.disable(gl.CULL_FACE);", "    gl.disable(gl.CULL_FACE); }");
const end = code.indexOf("let shared:");
if (end < 0) throw Error("Missing renderer boundary");
code = code.slice(0, end);
writeFileSync(
  dest + "/draw.js",
  ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText,
);

const assets = readdirSync(dest).filter((file) =>
  /^(v[34]|both-|reverse-|turntable\.)/.test(file),
);
writeFileSync(
  dest + "/assets.js",
  "export const assets = " + JSON.stringify(assets) + ";\n",
);
