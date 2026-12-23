// Tama's Christmas hat, built in code rather than baked into Tama.glb so the
// seasonal piece stays separate from the sculpt. Coordinates are the exported
// mesh's own rest pose; part 2 | 14<<4 joins it to the head joint with the
// "felt" material in renderer.ts, so it follows every nod and tilt.
type V3 = [number, number, number];

export const HAT_PART = 2 + 16 * 14;
const RED: V3 = [0.56, 0.022, 0.03]; // linear, like the mesh's vertex colours
const FUR: V3 = [0.93, 0.86, 0.76];

export function santaHat() {
  const position: number[] = [], normal: number[] = [], color: number[] = [], index: number[] = [];

  // A closed grid of rows × cols points; normals are accumulated from faces.
  function grid(rows: number, cols: number, tint: V3, at: (r: number, c: number) => V3, inside: (r: number) => V3) {
    const base = position.length / 3;
    const sums = new Float64Array(rows * (cols + 1) * 3);
    const pts: V3[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c <= cols; c++) pts.push(at(r, c % cols));
    for (let r = 0; r + 1 < rows; r++) for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c, b = a + 1, d = a + cols + 1, e = d + 1;
      for (const tri of [[a, b, d], [b, e, d]]) {
        const [p, q, s] = tri.map(i => pts[i]);
        const u = q.map((v, i) => v - p[i]), w = s.map((v, i) => v - p[i]);
        const n = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]];
        // Wind outward: the outline pass culls front faces.
        const mid = inside(r + .5);
        const out = n.reduce((t, v, i) => t + v * ((p[i]+q[i]+s[i]) / 3 - mid[i]), 0);
        const sign = out < 0 ? -1 : 1;
        index.push(...(sign < 0 ? [tri[0], tri[2], tri[1]] : tri).map(i => base + i));
        for (const i of tri) for (let k = 0; k < 3; k++) sums[3*i+k] += sign * n[k];
      }
    }
    for (let r = 0; r < rows; r++) for (let k = 0; k < 3; k++) {
      const first = 3 * r * (cols + 1) + k, last = first + 3 * cols;
      sums[first] = sums[last] = sums[first] + sums[last];
    }
    pts.forEach((p, i) => {
      const n = [sums[3*i], sums[3*i+1], sums[3*i+2]], len = Math.hypot(...n) || 1;
      position.push(...p);
      normal.push(...n.map(v => v / len));
      color.push(...tint, 1);
    });
  }

  // The felt: a tube along a centre line that rises, folds over and droops.
  const path = [[.04,3.93,-.03,.80],[.05,4.16,-.03,.755],[.08,4.42,-.02,.63],[.15,4.68,0,.48],
    [.29,4.88,.05,.345],[.49,4.98,.12,.245],[.71,4.94,.20,.175],[.89,4.79,.27,.125],[.99,4.60,.31,.09],[1.02,4.46,.32,.06]];
  const spline = (t: number) => {
    const x = Math.min(path.length - 1.0001, Math.max(0, t)), i = Math.floor(x), u = x - i;
    const at = (k: number) => path[Math.min(path.length - 1, Math.max(0, k))];
    return [0, 1, 2, 3].map(k => {
      const [a, b, c, d] = [at(i-1)[k], at(i)[k], at(i+1)[k], at(i+2)[k]];
      return .5*(2*b + (c-a)*u + (2*a-5*b+4*c-d)*u*u + (3*b-a-3*c+d)*u*u*u);
    });
  };
  const rows = 40, cols = 40, step = (path.length - 1) / (rows - 1);
  grid(rows, cols, RED, (r, c) => {
    const [x, y, z, radius] = spline(r * step);
    const a = spline(r * step - .05), b = spline(r * step + .05);
    const len = Math.hypot(b[0]-a[0], b[1]-a[1]) || 1;
    const tx = (b[0]-a[0]) / len, ty = (b[1]-a[1]) / len;
    const t = c / cols * 2 * Math.PI;
    // A few soft folds where the cloth gathers above the brim.
    const fold = 1 + .035 * Math.sin(3*t + r*.22) * Math.sin(Math.PI * Math.min(1, r / 24));
    const u = Math.cos(t) * radius * fold, v = Math.sin(t) * radius * fold * (1 + .1 * Math.max(0, 1 - r / 14));
    return [x + ty*u, y - tx*u, z + v];
  }, r => spline(r * step).slice(0, 3) as V3);

  // The fur band, worn slightly askew.
  const ring = (t: number): V3 => [.04 + .83*Math.cos(t), 3.98 - .05*Math.cos(t) + .05*Math.sin(t), -.03 + .92*Math.sin(t)];
  const turns = 64;
  const tuft = (a: number, b: number) => 1 + .045*Math.sin(a)*Math.cos(b);
  // Rows run round the head and columns round the tube.
  grid(turns + 1, 14, FUR, (r, c) => {
    const t = (r % turns) / turns * 2 * Math.PI, s = c / 14 * 2 * Math.PI;
    const [x, y, z] = ring(t), k = .148 * tuft(15*t, 2*s);
    return [x + Math.cos(t)*Math.cos(s)*k, y + Math.sin(s)*k*1.12, z + Math.sin(t)*Math.cos(s)*k];
  }, r => ring(r / turns * 2 * Math.PI));

  // The pompom hangs from the tip, in front of her ear.
  const pom: V3 = [1.02, 4.36, .33];
  grid(15, 22, FUR, (r, c) => {
    const lat = r / 14 * Math.PI, lon = c / 22 * 2 * Math.PI, k = .178 * tuft(7*lat, 5*lon);
    return [pom[0] + Math.sin(lat)*Math.cos(lon)*k, pom[1] + Math.cos(lat)*k, pom[2] + Math.sin(lat)*Math.sin(lon)*k];
  }, () => pom);

  return { position, normal, color, index };
}
