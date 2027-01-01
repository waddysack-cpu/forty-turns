// Base of the 3D renderer: maths, seeded random, the mesh builder (no GL needed, runs in Node too)
// and thin WebGL2 helpers (programs, textures, targets, instanced models).
//
// MESH BUILDER   const m = FT.gl.mesh({ seed: 7 });
//   state      m.color('#8a3', rough = .85, metal = 0, glow = 0)   sRGB colour for everything that follows
//              m.shade(k)            brightness on top of the colour; m.vary(.08) = random brightness per shape
//              m.team(0|1|2)         0 own colour, 1 owner's main colour, 2 accent colour (both times the brightness of color())
//              m.group(n, [px, py, pz], [ax, ay, az])   motion group; pivot and axis in the CURRENT local space (default: origin, x axis).
//                                    Every wheel or leg may have its own pivot: call group() again. m.group(0) ends it.
//                                    Group 2 (cloth): pivot = a point on the pole. Group 1 (sway): strength follows the height.
//   transform  m.push() .translate(x,y,z) .rotateX(a) .rotateY(a) .rotateZ(a) .scale(s | x,y,z) .pop()
//              m.at(x, y, z, turnY, scale, m => { … })   push, place, draw, pop
//   shapes     (base on y = 0 and centred on x/z unless it says otherwise)
//              m.box(w, h, d, { bevel, taper, flat, bottom: true })       taper = size of the top against the bottom
//              m.cylinder(r0, r1, h, seg, { cap: true, flat })             r0 bottom, r1 top
//              m.cone(r, h, seg, { flat })
//              m.sphere(r, seg, { squash, half, flat })                    centre at the origin; half = dome standing on y = 0
//              m.lathe([[r, y], …], seg, { flat, smooth })                 profile from bottom to top; corners stay crisp unless smooth
//              m.extrude([[x, z], …], h, { bevel, smooth })                any simple polygon
//              m.prism(w, h, d, { hip, over, gable, thick })               gable roof, ridge along x; hip = how far the ridge ends move in
//              m.tube([[x, y, z], …], r | [r…], seg, { closed, cap: true })
//              m.quad(a, b, c, d, { double })  m.tri(a, b, c, { double })  counter-clockwise from the front
//              m.cloth(w, h, sx, sy, { taper })                            hangs at x 0…w, y 0…h, z = 0, double sided (flags, sails)
//              m.blob(r, seed, { detail: 1, rough: .2, squash, flat })     lumpy ball round the origin: tree crowns (smooth), rocks (flat)
//              m.add(geo)                                                  another finished geometry, with the current transform
//   random     m.rnd() 0…1, m.range(a, b), m.pick(array)
//   DIRECTIONS  y up, x east, z south (towards the viewer). Units and vehicles look towards +z; legs and arms swing round the x axis.
//   finish     m.done({ ao: .7 })    → geo { pos, nrm, col, fx, piv, pivots, idx, tris }; bakes soft ambient occlusion into the colours
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---------- random and noise ----------
  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const hash2 = (x, y, s = 0) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  function noise3(x, y, z, s = 0) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let fx = x - xi, fy = y - yi, fz = z - zi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const c = (i, j, k) => hash2(xi + i + (zi + k) * 57, yi + j, s);
    return lerp(lerp(lerp(c(0, 0, 0), c(1, 0, 0), fx), lerp(c(0, 1, 0), c(1, 1, 0), fx), fy), lerp(lerp(c(0, 0, 1), c(1, 0, 1), fx), lerp(c(0, 1, 1), c(1, 1, 1), fx), fy), fz);
  }

  // ---------- colours ----------
  const hexCache = new Map();
  function rgb(c) { // '#rgb', '#rrggbb' or [r, g, b] in bytes
    if (Array.isArray(c)) return c;
    let v = hexCache.get(c);
    if (!v) {
      const s = c.length === 4 ? c[1] + c[1] + c[2] + c[2] + c[3] + c[3] : c.slice(1);
      v = [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16)); hexCache.set(c, v);
    }
    return v;
  }
  const toLinear = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const linear = c => rgb(c).map(toLinear);

  // ---------- vectors and matrices (column major, like GL) ----------
  const V = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len: a => Math.hypot(a[0], a[1], a[2]),
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  };
  const M4 = {
    create: () => { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
    perspective(o, fovY, aspect, near, far) { const f = 1 / Math.tan(fovY / 2); o.fill(0); o[0] = f / aspect; o[5] = f; o[10] = (far + near) / (near - far); o[11] = -1; o[14] = 2 * far * near / (near - far); return o; },
    ortho(o, l, r, b, t, n, f) { o.fill(0); o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n); o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1; return o; },
    lookAt(o, eye, at, up) {
      const z = V.norm(V.sub(eye, at)), x = V.norm(V.cross(up, z)), y = V.cross(z, x);
      o[0] = x[0]; o[1] = y[0]; o[2] = z[0]; o[3] = 0; o[4] = x[1]; o[5] = y[1]; o[6] = z[1]; o[7] = 0; o[8] = x[2]; o[9] = y[2]; o[10] = z[2]; o[11] = 0;
      o[12] = -V.dot(x, eye); o[13] = -V.dot(y, eye); o[14] = -V.dot(z, eye); o[15] = 1; return o;
    },
    mul(o, a, b) { for (let c = 0; c < 4; c++) { const x = b[c * 4], y = b[c * 4 + 1], z = b[c * 4 + 2], w = b[c * 4 + 3]; for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * x + a[r + 4] * y + a[r + 8] * z + a[r + 12] * w; } return o; },
    invert(o, m) {
      const a = m, b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
      const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
      const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06), a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
      o[0] = (a5 * b11 - a6 * b10 + a7 * b09) * d; o[1] = (a2 * b10 - a1 * b11 - a3 * b09) * d; o[2] = (a13 * b05 - a14 * b04 + a15 * b03) * d; o[3] = (a10 * b04 - a9 * b05 - a11 * b03) * d;
      o[4] = (a6 * b08 - a4 * b11 - a7 * b07) * d; o[5] = (a0 * b11 - a2 * b08 + a3 * b07) * d; o[6] = (a14 * b02 - a12 * b05 - a15 * b01) * d; o[7] = (a8 * b05 - a10 * b02 + a11 * b01) * d;
      o[8] = (a4 * b10 - a5 * b08 + a7 * b06) * d; o[9] = (a1 * b08 - a0 * b10 - a3 * b06) * d; o[10] = (a12 * b04 - a13 * b02 + a15 * b00) * d; o[11] = (a9 * b02 - a8 * b04 - a11 * b00) * d;
      o[12] = (a5 * b07 - a4 * b09 - a6 * b06) * d; o[13] = (a0 * b09 - a1 * b07 + a2 * b06) * d; o[14] = (a13 * b01 - a12 * b03 - a14 * b00) * d; o[15] = (a8 * b03 - a9 * b01 + a10 * b00) * d;
      return o;
    },
    apply(m, x, y, z, out = []) { const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1e-9; out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w; out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w; out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w; out[3] = w; return out; },
  };

  // ---------- mesh builder ----------
  const I12 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]; // 3 columns + translation
  const mul12 = (a, b) => { // a after b
    const o = new Array(12);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2] + (c === 3 ? a[9 + r] : 0);
    return o;
  };
  // An axis as one number: 64 steps round, 33 steps of height. Exact for x, y and z.
  const packAxis = a => { const n = V.norm(a), az = Math.round(Math.atan2(n[2], n[0]) / TAU * 64 + 64) % 64, el = Math.round(Math.asin(clamp(n[1], -1, 1)) / (Math.PI / 2) * 16) + 16; return az * 64 + el; };

  function mesh(opts = {}) {
    const pos = [], nrm = [], col = [], fx = [], piv = [], idx = [], pivots = {}, random = rng((opts.seed || 1) * 7919 + 13);
    let mat = I12.slice(), nm = null, flip = false, stack = [];
    let c0 = [200, 200, 200], rough = 217, metal = 0, glow = 0, team = 0, group = 0, pv = [0, 0, 0, 16], bright = 1, varied = 0, tone = 1;

    const P = (x, y, z) => [mat[0] * x + mat[3] * y + mat[6] * z + mat[9], mat[1] * x + mat[4] * y + mat[7] * z + mat[10], mat[2] * x + mat[5] * y + mat[8] * z + mat[11]];
    function normals() { // cofactor matrix = inverse transpose up to scale
      const [a, b, c, d, e, f, g, h, i] = mat;
      nm = [e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d];
      flip = a * nm[0] + b * nm[1] + c * nm[2] < 0;
    }
    function vert(p, n) {
      if (!nm) normals();
      const w = P(p[0], p[1], p[2]), s = flip ? -1 : 1;
      const q = V.norm([s * (nm[0] * n[0] + nm[3] * n[1] + nm[6] * n[2]), s * (nm[1] * n[0] + nm[4] * n[1] + nm[7] * n[2]), s * (nm[2] * n[0] + nm[5] * n[1] + nm[8] * n[2])]);
      pos.push(w[0], w[1], w[2]); nrm.push(q[0], q[1], q[2]);
      const k = bright * tone; col.push(clamp(c0[0] * k, 0, 255), clamp(c0[1] * k, 0, 255), clamp(c0[2] * k, 0, 255), team === 1 ? 255 : team === 2 ? 128 : 0);
      fx.push(rough, metal, glow, group); piv.push(pv[0], pv[1], pv[2], pv[3]);
      return pos.length / 3 - 1;
    }
    const face = (a, b, c) => { if (!nm) normals(); flip ? idx.push(a, c, b) : idx.push(a, b, c); };
    const shape = () => { tone = 1 + (random() * 2 - 1) * varied; };
    const faceN = (a, b, c) => V.norm(V.cross(V.sub(b, a), V.sub(c, a)));
    function flatPoly(...pts) { const n = faceN(pts[0], pts[1], pts[2]), v = pts.map(p => vert(p, n)); for (let i = 2; i < v.length; i++) face(v[0], v[i - 1], v[i]); }

    // Rings of points round the y axis, one ring per profile entry; ns = normals in the (r, y) plane below and above each entry.
    function revolve(rings, seg, flat) {
      for (let k = 0; k + 1 < rings.length; k++) {
        const A = rings[k], B = rings[k + 1], at = (q, s) => { const a = s / seg * TAU; return [Math.cos(a) * q.r, q.y, -Math.sin(a) * q.r]; };
        if (flat) { for (let s = 0; s < seg; s++) { const a = at(A, s), b = at(A, s + 1), c = at(B, s + 1), d = at(B, s); if (A.r < 1e-6) flatPoly(a, c, d); else if (B.r < 1e-6) flatPoly(a, b, c); else flatPoly(a, b, c, d); } continue; }
        const ra = [], rb = [];
        for (let s = 0; s <= seg; s++) {
          const a = s / seg * TAU, ca = Math.cos(a), sa = -Math.sin(a);
          ra.push(vert(at(A, s), [ca * A.up[0], A.up[1], sa * A.up[0]])); rb.push(vert(at(B, s), [ca * B.down[0], B.down[1], sa * B.down[0]]));
        }
        for (let s = 0; s < seg; s++) { if (A.r > 1e-6) face(ra[s], ra[s + 1], rb[s + 1]); if (B.r > 1e-6) face(ra[s], rb[s + 1], rb[s]); }
      }
    }
    function profileRings(prof, soft) {
      const seg = prof.slice(1).map((p, i) => { const dr = p[0] - prof[i][0], dy = p[1] - prof[i][1], l = Math.hypot(dr, dy) || 1; return [dy / l, -dr / l]; });
      return prof.map((p, i) => {
        const d = seg[i - 1] || seg[i], u = seg[i] || seg[i - 1], join = soft || d[0] * u[0] + d[1] * u[1] > 0.72;
        const avg = V.norm([d[0] + u[0], d[1] + u[1], 0]);
        return { r: p[0], y: p[1], down: join ? avg : d, up: join ? avg : u };
      });
    }
    const disc = (r, y, seg, up) => { const n = [0, up ? 1 : -1, 0], c = vert([0, y, 0], n), v = []; for (let s = 0; s <= seg; s++) { const a = s / seg * TAU; v.push(vert([Math.cos(a) * r, y, -Math.sin(a) * r], n)); } for (let s = 0; s < seg; s++) up ? face(c, v[s], v[s + 1]) : face(c, v[s + 1], v[s]); };

    function earClip(pts) { // pts counter-clockwise seen from above (x right, z down the page)
      const left = pts.map((_, i) => i), out = [], area = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      let guard = 0;
      while (left.length > 3 && guard++ < 2000) {
        let cut = false;
        for (let i = 0; i < left.length; i++) {
          const ia = left[(i + left.length - 1) % left.length], ib = left[i], ic = left[(i + 1) % left.length], a = pts[ia], b = pts[ib], c = pts[ic];
          if (area(a, b, c) >= 0) continue;
          if (left.some(k => k !== ia && k !== ib && k !== ic && area(a, b, pts[k]) < 0 && area(b, c, pts[k]) < 0 && area(c, a, pts[k]) < 0)) continue;
          out.push([ia, ib, ic]); left.splice(i, 1); cut = true; break;
        }
        if (!cut) break;
      }
      if (left.length === 3) out.push(left.slice());
      return out;
    }

    const m = {
      color(c, r = 0.85, me = 0, g = 0) { c0 = rgb(c); rough = Math.round(r * 255); metal = Math.round(me * 255); glow = Math.round(g * 255); bright = 1; return m; },
      shade(k) { bright = k; return m; }, vary(k) { varied = k; return m; }, team(t) { team = t; return m; },
      group(n, p = [0, 0, 0], a = [1, 0, 0]) {
        group = n || 0; if (!n) { pv = [0, 0, 0, 16]; return m; }
        const w = P(p[0], p[1], p[2]), o = P(0, 0, 0), e = P(a[0], a[1], a[2]), ax = V.norm(V.sub(e, o));
        pv = [w[0], w[1], w[2], packAxis(ax)]; if (!pivots[n]) { pivots[n] = w; if (n === 3) pivots.axis = ax; } return m;
      },
      push() { stack.push(mat); return m; }, pop() { mat = stack.pop() || I12.slice(); nm = null; return m; },
      matrix(b) { mat = mul12(mat, b); nm = null; return m; },
      translate(x, y, z) { return m.matrix([1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z]); },
      scale(x, y = x, z = x) { return m.matrix([x, 0, 0, 0, y, 0, 0, 0, z, 0, 0, 0]); },
      rotateX(a) { const c = Math.cos(a), s = Math.sin(a); return m.matrix([1, 0, 0, 0, c, s, 0, -s, c, 0, 0, 0]); },
      rotateY(a) { const c = Math.cos(a), s = Math.sin(a); return m.matrix([c, 0, -s, 0, 1, 0, s, 0, c, 0, 0, 0]); },
      rotateZ(a) { const c = Math.cos(a), s = Math.sin(a); return m.matrix([c, s, 0, -s, c, 0, 0, 0, 1, 0, 0, 0]); },
      at(x, y, z, turn, size, draw) { m.push().translate(x, y, z); if (turn) m.rotateY(turn); if (size !== undefined && size !== 1) m.scale(size); draw(m); return m.pop(); },
      rnd: random, range: (a, b) => a + random() * (b - a), pick: a => a[Math.floor(random() * a.length)],
      get count() { return idx.length / 3; },

      box(w, h, d, o = {}) {
        shape();
        const t = o.taper === undefined ? 1 : o.taper, b = Math.min(o.bevel || 0, w / 2, h / 2, d / 2), x = w / 2, z = d / 2, bottom = o.bottom !== false;
        // For every corner the three points where the bevel meets the three faces.
        const v = {}, put = (sx, sy, sz, ax) => {
          const k = sy > 0 ? t : 1, px = (ax === 0 ? x : x - b) * k * sx, pz = (ax === 2 ? z : z - b) * k * sz, py = sy > 0 ? (ax === 1 ? h : h - b) : (ax === 1 ? 0 : b);
          const lean = (1 - t); // tapered sides look up a little
          return vert([px, py, pz], ax === 0 ? [sx, x * lean / h, 0] : ax === 1 ? [0, sy, 0] : [0, z * lean / h, sz]);
        };
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) for (let a = 0; a < 3; a++) v[sx + ',' + sy + ',' + sz + ',' + a] = put(sx, sy, sz, a);
        const g = (sx, sy, sz, a) => v[sx + ',' + sy + ',' + sz + ',' + a], quad = (a, e, c, f) => { face(a, e, c); face(a, c, f); };
        quad(g(1, -1, 1, 0), g(1, -1, -1, 0), g(1, 1, -1, 0), g(1, 1, 1, 0)); quad(g(-1, -1, -1, 0), g(-1, -1, 1, 0), g(-1, 1, 1, 0), g(-1, 1, -1, 0));
        quad(g(-1, 1, 1, 1), g(1, 1, 1, 1), g(1, 1, -1, 1), g(-1, 1, -1, 1)); if (bottom) quad(g(-1, -1, -1, 1), g(1, -1, -1, 1), g(1, -1, 1, 1), g(-1, -1, 1, 1));
        quad(g(-1, -1, 1, 2), g(1, -1, 1, 2), g(1, 1, 1, 2), g(-1, 1, 1, 2)); quad(g(1, -1, -1, 2), g(-1, -1, -1, 2), g(-1, 1, -1, 2), g(1, 1, -1, 2));
        if (b > 0) {
          const edge = (A, B, a1, a2, turn) => { const p = g(...A, a1), q = g(...B, a1), r = g(...B, a2), s = g(...A, a2); turn ? quad(p, s, r, q) : quad(p, q, r, s); };
          for (const sx of [-1, 1]) for (const sz of [-1, 1]) edge([sx, -1, sz], [sx, 1, sz], 0, 2, sx * sz < 0);
          for (const sy of bottom ? [-1, 1] : [1]) {
            for (const sz of [-1, 1]) edge([-1, sy, sz], [1, sy, sz], 2, 1, sy * sz < 0);
            for (const sx of [-1, 1]) edge([sx, sy, -1], [sx, sy, 1], 1, 0, sx * sy < 0);
            for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const q = [g(sx, sy, sz, 0), g(sx, sy, sz, 1), g(sx, sy, sz, 2)]; sx * sy * sz > 0 ? face(q[0], q[1], q[2]) : face(q[0], q[2], q[1]); }
          }
        }
        return m;
      },
      cylinder(r0, r1, h, seg = 10, o = {}) {
        shape(); revolve(profileRings([[r0, 0], [r1, h]], false), seg, o.flat);
        if (o.cap !== false) { if (r1 > 1e-6) disc(r1, h, seg, true); if (r0 > 1e-6 && o.bottom !== false) disc(r0, 0, seg, false); } return m;
      },
      cone(r, h, seg = 10, o = {}) { return m.cylinder(r, 0, h, seg, o); },
      sphere(r, seg = 12, o = {}) {
        shape(); const sq = o.squash || 1, n = Math.max(2, Math.round(seg / 2)), rings = [], from = o.half ? 0 : -Math.PI / 2;
        const k = o.half ? Math.max(2, Math.ceil(n / 2)) : n;
        for (let i = 0; i <= k; i++) { const a = from + (Math.PI / 2 - from) * i / k, nn = V.norm([Math.cos(a), Math.sin(a) / sq, 0]); rings.push({ r: Math.max(0, Math.cos(a)) * r, y: Math.sin(a) * r * sq, up: nn, down: nn }); }
        rings[k].r = 0; if (!o.half) rings[0].r = 0;
        revolve(rings, seg, o.flat); return m;
      },
      lathe(prof, seg = 12, o = {}) { shape(); revolve(profileRings(prof, o.smooth), seg, o.flat); return m; },
      extrude(poly, h, o = {}) {
        shape(); let a = 0; const n = poly.length;
        for (let i = 0; i < n; i++) { const p = poly[i], q = poly[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
        const pts = a > 0 ? poly.slice().reverse() : poly.slice(), b = o.bevel || 0; // now counter-clockwise from above
        const out = pts.map((p, i) => { const q = pts[(i + 1) % n], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [-(q[1] - p[1]) / l, (q[0] - p[0]) / l]; }); // outward normal of edge i
        const turn = i => { const e = out[(i + n - 1) % n], f = out[i], s = [e[0] + f[0], e[1] + f[1]], l = s[0] * f[0] + s[1] * f[1] || 1; return [s[0] / l, s[1] / l]; };
        const inset = pts.map((p, i) => { const t = turn(i); return [p[0] - t[0] * b, p[1] - t[1] * b]; });
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n, p = pts[i], q = pts[j], N = k => { if (!o.smooth) return [out[i][0], 0, out[i][1]]; const t = turn(k); return [t[0], 0, t[1]]; };
          const v0 = vert([p[0], 0, p[1]], N(i)), v1 = vert([q[0], 0, q[1]], N(j)), v2 = vert([q[0], h - b, q[1]], N(j)), v3 = vert([p[0], h - b, p[1]], N(i)); face(v0, v1, v2); face(v0, v2, v3);
          if (b > 0) { const s = vert([inset[j][0], h, inset[j][1]], [0, 1, 0]), t = vert([inset[i][0], h, inset[i][1]], [0, 1, 0]); face(v3, v2, s); face(v3, s, t); }
        }
        const top = inset.map(p => vert([p[0], h, p[1]], [0, 1, 0])), tris = earClip(pts); for (const t of tris) face(top[t[0]], top[t[1]], top[t[2]]);
        if (o.bottom) { const low = pts.map(p => vert([p[0], 0, p[1]], [0, -1, 0])); for (const t of tris) face(low[t[0]], low[t[2]], low[t[1]]); }
        return m;
      },
      prism(w, h, d, o = {}) {
        shape(); const ov = o.over || 0, hip = Math.min(o.hip || 0, w / 2), x = w / 2 + (hip ? ov : ov * 0.6), z = d / 2 + ov, drop = ov * h / (d / 2), r = Math.max(0, w / 2 + (hip ? 0 : ov * 0.6) - hip), th = o.thick || 0;
        const A = [-x, -drop, z], B = [x, -drop, z], C = [x, -drop, -z], D = [-x, -drop, -z], E = [-r, h, 0], F = [r, h, 0], up = p => [p[0], p[1] + th, p[2]];
        const [a, b, c, dd, e, f] = [A, B, C, D, E, F].map(up);
        if (r > 1e-6) { flatPoly(a, b, f, e); flatPoly(c, dd, e, f); } else { flatPoly(a, b, f); flatPoly(c, dd, e); }
        if (hip) { flatPoly(b, c, f); flatPoly(dd, a, e); }
        else {
          if (th) { flatPoly(A, B, b, a); flatPoly(C, D, dd, c); flatPoly(B, F, f, b); flatPoly(F, C, c, f); flatPoly(D, E, e, dd); flatPoly(E, A, a, e); }
          const keep = c0, kb = bright; if (o.gable) { c0 = rgb(o.gable); bright = 1; } // the wall under the roof
          const g = w / 2, G = d / 2; flatPoly([g, 0, G], [g, 0, -G], [g, h, 0]); flatPoly([-g, 0, -G], [-g, 0, G], [-g, h, 0]); c0 = keep; bright = kb;
        }
        if (th && hip) { flatPoly(A, B, b, a); flatPoly(B, C, c, b); flatPoly(C, D, dd, c); flatPoly(D, A, a, dd); }
        return m;
      },
      tube(path, r, seg = 6, o = {}) {
        shape(); const n = path.length, R = i => Array.isArray(r) ? r[i] : r, dir = i => { const a = o.closed ? path[(i + n - 1) % n] : path[Math.max(0, i - 1)], b = o.closed ? path[(i + 1) % n] : path[Math.min(n - 1, i + 1)]; return V.norm(V.sub(b, a)); };
        let t = dir(0), u = V.norm(V.cross(t, Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])); const rows = [];
        for (let i = 0; i < n; i++) {
          const to = dir(i), ax = V.cross(t, to), c = V.dot(t, to); if (c > -0.999) u = V.add(V.add(V.mul(u, c), V.cross(ax, u)), V.mul(ax, V.dot(ax, u) / (1 + c))); t = to; u = V.norm(V.sub(u, V.mul(t, V.dot(u, t)))); const w = V.cross(t, u), row = []; // the frame turns with the path
          for (let s = 0; s <= seg; s++) { const a = s / seg * TAU, nn = V.add(V.mul(u, Math.cos(a)), V.mul(w, Math.sin(a))); row.push(vert(V.add(path[i], V.mul(nn, R(i))), nn)); }
          rows.push(row);
          if (!o.closed && o.cap !== false && (i === 0 || i === n - 1) && R(i) > 1e-6) {
            const cn = i ? t : V.mul(t, -1), c = vert(path[i], cn), e = []; for (let s = 0; s <= seg; s++) { const a = s / seg * TAU; e.push(vert(V.add(path[i], V.mul(V.add(V.mul(u, Math.cos(a)), V.mul(w, Math.sin(a))), R(i))), cn)); }
            for (let s = 0; s < seg; s++) i ? face(c, e[s], e[s + 1]) : face(c, e[s + 1], e[s]);
          }
        }
        for (let i = 0; i + 1 < n + (o.closed ? 1 : 0); i++) { const A = rows[i], B = rows[(i + 1) % n]; for (let s = 0; s < seg; s++) { face(A[s], A[s + 1], B[s + 1]); face(A[s], B[s + 1], B[s]); } }
        return m;
      },
      quad(a, b, c, d, o = {}) { shape(); flatPoly(a, b, c, d); if (o.double) flatPoly(d, c, b, a); return m; },
      tri(a, b, c, o = {}) { shape(); flatPoly(a, b, c); if (o.double) flatPoly(c, b, a); return m; },
      cloth(w, h, sx = 4, sy = 2, o = {}) {
        shape(); const t = o.taper === undefined ? 1 : o.taper;
        for (const side of [1, -1]) {
          const v = []; for (let j = 0; j <= sy; j++) for (let i = 0; i <= sx; i++) { const k = lerp(1, t, i / sx); v.push(vert([w * i / sx, h / 2 + (j / sy - 0.5) * h * k, 0], [0, 0, side])); }
          for (let j = 0; j < sy; j++) for (let i = 0; i < sx; i++) { const a = j * (sx + 1) + i, b = a + 1, c = b + sx + 1, d = a + sx + 1; if (side > 0) { face(v[a], v[b], v[c]); face(v[a], v[c], v[d]); } else { face(v[a], v[c], v[b]); face(v[a], v[d], v[c]); } }
        }
        return m;
      },
      blob(r, seed = 1, o = {}) {
        shape(); const g = icosphere(o.detail === undefined ? 1 : o.detail), amt = o.rough === undefined ? 0.2 : o.rough, sq = o.squash || 1, f = o.freq || 1.7;
        const p = g.v.map(q => { const k = r * (1 + (noise3(q[0] * f + 9, q[1] * f + 5, q[2] * f + 7, seed) - 0.5) * 2 * amt); return [q[0] * k, q[1] * k * sq, q[2] * k]; });
        if (o.flat) { for (const t of g.f) flatPoly(p[t[0]], p[t[1]], p[t[2]]); return m; }
        const n = p.map(() => [0, 0, 0]); for (const t of g.f) { const c = V.cross(V.sub(p[t[1]], p[t[0]]), V.sub(p[t[2]], p[t[0]])); for (const k of t) n[k] = V.add(n[k], c); }
        const v = p.map((q, i) => vert(q, V.norm(n[i]))); for (const t of g.f) face(v[t[0]], v[t[1]], v[t[2]]); return m;
      },
      add(g) {
        const base = pos.length / 3, n = g.pos.length / 3, keep = [c0, rough, metal, glow, team, group, pv, bright, tone]; bright = tone = 1;
        for (let i = 0; i < n; i++) {
          c0 = [g.col[i * 4], g.col[i * 4 + 1], g.col[i * 4 + 2]]; const t = g.col[i * 4 + 3]; team = t > 190 ? 1 : t > 60 ? 2 : 0;
          rough = g.fx[i * 4]; metal = g.fx[i * 4 + 1]; glow = g.fx[i * 4 + 2]; group = g.fx[i * 4 + 3];
          pv = [0, 0, 0, 16]; if (group) { const q = pivotOf(g, i), a = axisOf(q[3]), o = P(0, 0, 0); pv = [...P(q[0], q[1], q[2]), packAxis(V.sub(P(a[0], a[1], a[2]), o))]; if (!pivots[group]) pivots[group] = pv.slice(0, 3); }
          vert([g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], [g.nrm[i * 3], g.nrm[i * 3 + 1], g.nrm[i * 3 + 2]]);
        }
        for (let i = 0; i < g.idx.length; i += 3) face(base + g.idx[i], base + g.idx[i + 1], base + g.idx[i + 2]);
        [c0, rough, metal, glow, team, group, pv, bright, tone] = keep; return m;
      },
      done(o = {}) {
        const geo = { pos: new Float32Array(pos), nrm: new Float32Array(nrm), col: new Uint8Array(col.map(Math.round)), fx: new Uint8Array(fx), piv: new Float32Array(piv), idx: new Uint32Array(idx), pivots, tris: idx.length / 3 };
        const ao = o.ao === undefined ? 0.7 : o.ao; if (ao > 0 && idx.length) bakeAO(geo, ao, o.ground !== false);
        return geo;
      },
    };
    return m;
  }

  const axisOf = w => { const az = Math.floor(w / 64) / 64 * TAU, el = (w % 64 - 16) / 16 * Math.PI / 2; return [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)]; };
  // Pivot and packed axis of vertex i; geometries written by hand may only have `pivots`.
  function pivotOf(g, i) {
    if (g.piv) return [g.piv[i * 4], g.piv[i * 4 + 1], g.piv[i * 4 + 2], g.piv[i * 4 + 3]];
    const n = g.fx[i * 4 + 3], p = g.pivots && g.pivots[n] || [0, 0, 0]; return [p[0], p[1], p[2], n === 3 && g.pivots && g.pivots.axis ? packAxis(g.pivots.axis) : 16];
  }

  const icoCache = [];
  function icosphere(detail) {
    if (icoCache[detail]) return icoCache[detail];
    const t = (1 + Math.sqrt(5)) / 2; let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(V.norm);
    let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let d = 0; d < detail; d++) {
      const mid = new Map(), half = (a, b) => { const k = a < b ? a * 65536 + b : b * 65536 + a; if (!mid.has(k)) { v.push(V.norm(V.add(v[a], v[b]))); mid.set(k, v.length - 1); } return mid.get(k); };
      f = f.flatMap(([a, b, c]) => { const x = half(a, b), y = half(b, c), z = half(c, a); return [[a, x, z], [b, y, x], [c, z, y], [x, y, z]]; });
    }
    return icoCache[detail] = { v, f };
  }

  // Soft ambient occlusion per vertex: the shape is filled into a small voxel grid, then every vertex looks round with a few rays.
  const AO_RAYS = (() => { const out = []; for (let i = 0; i < 14; i++) { const y = 1 - (i + 0.5) / 14 * 1.25, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996; out.push([Math.cos(a) * r, y, Math.sin(a) * r]); } return out; })();
  function bakeAO(g, amount, ground) {
    const p = g.pos, n = p.length / 3, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = p[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-4), cell = size / 26, dim = [0, 1, 2].map(k => Math.ceil((hi[k] - lo[k]) / cell) + 3);
    const grid = new Uint8Array(dim[0] * dim[1] * dim[2]), id = (x, y, z) => { const a = Math.floor((x - lo[0]) / cell) + 1, b = Math.floor((y - lo[1]) / cell) + 1, c = Math.floor((z - lo[2]) / cell) + 1; return a < 0 || b < 0 || c < 0 || a >= dim[0] || b >= dim[1] || c >= dim[2] ? -1 : (c * dim[1] + b) * dim[0] + a; };
    for (let t = 0; t < g.idx.length; t += 3) {
      const a = g.idx[t] * 3, b = g.idx[t + 1] * 3, c = g.idx[t + 2] * 3;
      const e = Math.max(Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]), Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2])), q = Math.min(40, Math.max(1, Math.ceil(e / cell * 1.3)));
      for (let i = 0; i <= q; i++) for (let j = 0; j <= q - i; j++) { const u = i / q, v = j / q, w = 1 - u - v, k = id(p[a] * w + p[b] * u + p[c] * v, p[a + 1] * w + p[b + 1] * u + p[c + 1] * v, p[a + 2] * w + p[b + 2] * u + p[c + 2] * v); if (k >= 0) grid[k] = 1; }
    }
    for (let i = 0; i < n; i++) {
      const nx = g.nrm[i * 3], ny = g.nrm[i * 3 + 1], nz = g.nrm[i * 3 + 2], x = p[i * 3] + nx * cell * 1.5, y = p[i * 3 + 1] + ny * cell * 1.5, z = p[i * 3 + 2] + nz * cell * 1.5;
      let open = 0, all = 0;
      for (const r of AO_RAYS) {
        const w = r[0] * nx + r[1] * ny + r[2] * nz + 0.25; if (w <= 0) continue; all += w; let free = 1;
        for (let s = 1; s <= 9; s++) { const d = cell * (0.4 + s * 0.95 + s * s * 0.04), yy = y + r[1] * d; if (ground && yy < lo[1] - cell * 0.5) { free = s / 14; break; } const k = id(x + r[0] * d, yy, z + r[2] * d); if (k >= 0 && grid[k]) { free = (s - 1) / 11; break; } }
        open += w * free;
      }
      const o = all ? open / all : 0.5, k = Math.pow(1 - amount * (1 - clamp(o * 1.15, 0, 1)), 1 / 1.6); // gentle in sRGB
      for (let c = 0; c < 3; c++) g.col[i * 4 + c] = Math.round(g.col[i * 4 + c] * k);
    }
  }

  // The form in which the graphics card takes a model: 40 bytes a vertex. Everything else a geo carries (smoke, spin, …) stays.
  function packGeo(geo) {
    const n = geo.pos.length / 3, buf = new ArrayBuffer(n * 40), f = new Float32Array(buf), b = new Uint8Array(buf), s = new Int8Array(buf); let r = 0, top = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 10, x = geo.pos[i * 3], y = geo.pos[i * 3 + 1], z = geo.pos[i * 3 + 2]; f[o] = x; f[o + 1] = y; f[o + 2] = z; r = Math.max(r, Math.hypot(x, y, z)); top = Math.max(top, y);
      for (let k = 0; k < 3; k++) s[o * 4 + 12 + k] = Math.round(clamp(geo.nrm[i * 3 + k], -1, 1) * 127);
      for (let k = 0; k < 4; k++) { b[o * 4 + 16 + k] = geo.col[i * 4 + k]; b[o * 4 + 20 + k] = geo.fx ? geo.fx[i * 4 + k] : k ? 0 : 217; }
      const p = pivotOf(geo, i); for (let k = 0; k < 4; k++) f[o + 6 + k] = p[k];
    }
    const { pos, nrm, col, fx, piv, pivots, idx, ...rest } = geo, small = n < 65536; return { ...rest, buf, idx: small ? new Uint16Array(idx) : new Uint32Array(idx), radius: r, top, small };
  }

  // ---------- the workshop: models are made in a few workers (worker.js), so that nobody waits for them ----------
  //   GL.shop.take([[kind, name, opts], …], rank) → the packed models, or null while they are being made: ask again next frame. kind: 'model' (GL.models), 'unit' (GL.units.model), 'info' (GL.units.info)
  //   GL.shop.ask(list, rank) only orders them. rank: the lowest is made first. What was taken is forgotten here: keep it. GL.shop.alone = no workers (opened from disk, blocked): take() then makes everything at once.
  const shop = (() => {
    const jobs = new Map(), line = [], hands = [], home = root.document && root.document.currentScript && root.document.currentScript.src; let opened = false, answer = 0;
    const s = { alone: !home || typeof root.Worker === 'undefined', open, take, make: (kind, name, opts) => kind === 'model' ? GL.models[name](opts) : kind === 'unit' ? GL.units.model(name, opts) : GL.units.info(name) };
    function fail() { if (s.alone) return; s.alone = true; clearTimeout(answer); for (const h of hands) h.w.terminate(); hands.length = line.length = 0; for (const [k, j] of jobs) if (!j.done) jobs.delete(k); }
    function open() {
      if (opened || s.alone) return; opened = true; const n = clamp(((root.navigator || {}).hardwareConcurrency || 4) - 2, 1, 4);
      try { for (let i = 0; i < n; i++) { const h = { w: new root.Worker(new URL('worker.js', home)), n: 0 }; h.w.onerror = e => { if (e.preventDefault) e.preventDefault(); fail(); }; h.w.onmessage = e => got(h, e.data); hands.push(h); } } catch (e) { fail(); }
    }
    function got(h, { id, geo, error }) { h.n--; clearTimeout(answer); answer = 0; const j = jobs.get(id); if (j) { j.done = true; j.geo = error ? undefined : geo; j.error = error; } feed(); }
    function feed() {
      for (let most = 0; most < 2; most++) for (const h of hands) if (h.n === most && line.length) { let k = 0; for (let i = 1; i < line.length; i++) if (line[i].rank < line[k].rank) k = i; const j = line.splice(k, 1)[0]; h.n++; h.w.postMessage({ id: j.id, kind: j.kind, name: j.name, opts: j.opts }); }
      if (!answer && hands.some(h => h.n)) answer = setTimeout(fail, 9000);
    }
    const idOf = ([kind, name, opts]) => kind + ' ' + name + JSON.stringify(opts || {});
    function take(list, rank = 5) {
      s.ask(list, rank); if (s.alone) return list.map(l => { const geo = s.make(...l); return geo && geo.pos ? packGeo(geo) : geo; }); if (!list.every(l => jobs.get(idOf(l)).done)) return null;
      return list.map(l => { const id = idOf(l), j = jobs.get(id); jobs.delete(id); return j.error ? s.make(...l) : j.geo; });
    }
    s.ask = (list, rank) => { if (s.alone) return; open(); let fresh = false; for (const l of list) { const id = idOf(l), j = jobs.get(id); if (!j) { const n = { id, kind: l[0], name: l[1], opts: l[2], rank, done: false }; jobs.set(id, n); line.push(n); fresh = true; } else if (rank < j.rank) j.rank = rank; } if (fresh) feed(); };
    return s;
  })();

  // ==================================================================================================
  // WebGL2 part. const g = GL.context(canvas) gives small helpers that remember what they made: g.destroy() frees everything.
  //   g.program(name, vs, fs, defines)  → p.use(), p.set('uName', …values), p.tex('uSampler', texture); compiled in the background
  //   g.texture({ w, h, layers, format, data, filter, wrap, mips })   g.target({ w, h, color: [formats], depth, samples })
  //   g.bake(opts, fragmentSource)      a texture painted once by a shader (noise, detail maps)
  //   g.full()                          one triangle over the whole target (shader gets vec2 vUv)
  //   g.batch(geo)                      many moving copies of one model, see "instances"
  //   g.scatter()                       many standing copies sorted by map tile, with culling and two levels of detail
  // Every shader starts with GLSL.head; "#include <world>" gives camera, light, shadows, ground height and fog of war.
  // ==================================================================================================

  // Fixed places, so that any mesh works with any program.
  const ATTR = { aPos: 0, aNrm: 1, aCol: 2, aFx: 3, aPiv: 4, iPlace: 5, iTurn: 6, iAct: 7, iMore: 8, iMain: 9, iAccent: 10, iTint: 11 };
  // Textures every world shader may use; bound once per frame by the terrain. Others get units 0-7.
  const SHARED = { uShadowMap: 8, uHeight: 9, uFog: 10, uNoise: 11, uDetail: 12, uField0: 13, uField1: 14, uNormals: 15 };

  const GLSL = {
    head: '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DShadow;\n',
    full: 'out vec2 vUv; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }',
    frame: `
layout(std140) uniform Frame {
  mat4 uVP; mat4 uView; mat4 uInvVP; mat4 uShadowVP;
  vec4 uEye;      // camera; w = zoom, 0 near ... 1 far
  vec4 uSun;      // direction to the sun; w = shadow strength
  vec4 uSunCol;   // linear light
  vec4 uSky;      // light from above
  vec4 uHorizon;  // light from the side, also the colour of the haze far away
  vec4 uBounce;   // light from the ground
  vec4 uTime;     // seconds, wind 0..1, cloud shadow strength, 1 = reduced motion
  vec4 uArea;     // x0, z0, 1/width, 1/depth of the height map
  vec4 uScreen;   // width, height, 1/width, 1/height in real pixels
  vec4 uShade;    // 1/shadow map size, softness, normal offset, tier
  vec4 uFocus;    // the ground point looked at; w = distance to it
};`,
    noise: `
float hash1(vec2 p) { p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
vec2 hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.); return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p, int n) { float s = 0., a = .5; for (int i = 0; i < n; i++) { s += a * vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= .5; } return s; }
// The same, repeating after "per" cells: for textures that tile.
float tnoise(vec2 p, float per) { vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.); vec2 a = mod(i, per), b = mod(i + 1., per); return mix(mix(hash1(a), hash1(vec2(b.x, a.y)), f.x), mix(hash1(vec2(a.x, b.y)), hash1(b), f.x), f.y); }
float tfbm(vec2 p, float per, int n) { float s = 0., a = .5; for (int i = 0; i < n; i++) { s += a * tnoise(p + float(i) * 7., per); p *= 2.; per *= 2.; a *= .5; } return s; }`,
    world: `
#include <frame>
uniform sampler2DShadow uShadowMap;
uniform sampler2D uHeight, uFog, uNoise;
const float PI = 3.14159265;
float groundY(vec2 xz) { return textureLod(uHeight, (xz - uArea.xy) * uArea.zw, 0.).r; }
// x = explored, y = in sight now, both soft.
vec2 seenAt(vec2 xz) { return textureLod(uFog, (xz - uArea.xy) * uArea.zw, 0.).rg; }
float cloudShade(vec2 xz) {
  vec2 q = xz * .021 + uTime.x * vec2(.0021, .0009);
  float n = textureLod(uNoise, q, 0.).r * .62 + textureLod(uNoise, q * 2.7 - uTime.x * .0011, 0.).g * .38;
  return 1. - uTime.z * smoothstep(.46, .78, n);
}
float sunShadow(vec3 p, vec3 n) {
  float slope = 1. - clamp(dot(n, uSun.xyz), 0., 1.);
  vec3 q = (uShadowVP * vec4(p + n * uShade.z * (.5 + 1.8 * slope), 1.)).xyz * .5 + .5;
  if (any(lessThan(q.xy, vec2(.002))) || any(greaterThan(q.xy, vec2(.998))) || q.z > 1.) return 1.;
  float r = uShade.x * uShade.y, s = 0.;
#if SHADOW_TAPS > 4 && defined(FRAGMENT)
  float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2831853;
  mat2 m = mat2(cos(a), sin(a), -sin(a), cos(a));
  for (int i = 0; i < SHADOW_TAPS; i++) { float k = sqrt((float(i) + .5) / float(SHADOW_TAPS)), t = float(i) * 2.39996; s += texture(uShadowMap, vec3(q.xy + m * vec2(cos(t), sin(t)) * k * r * 1.5, q.z)); }
  s /= float(SHADOW_TAPS);
#else
  for (int i = 0; i < 4; i++) s += texture(uShadowMap, vec3(q.xy + (vec2(i & 1, i >> 1) - .5) * r, q.z));
  s *= .25;
#endif
  vec2 e = min(q.xy, 1. - q.xy); return mix(1., mix(1., s, smoothstep(0., .04, min(e.x, e.y))), uSun.w);
}
vec3 skyLight(vec3 n) { vec3 up = mix(uHorizon.rgb, uSky.rgb, smoothstep(-.1, .9, n.y)); return mix(uBounce.rgb, up, smoothstep(-.75, .35, n.y)); }
// What a mirror would see.
vec3 skyMirror(vec3 d) {
  float h = max(d.y, 0.); vec3 c = mix(uHorizon.rgb * 1.25, uSky.rgb * .9, pow(h, .55));
  float s = max(dot(d, uSun.xyz), 0.); return c + uSunCol.rgb * (.06 * pow(s, 8.) + .05 * pow(s, 64.));
}
// (every pow() here gets a number from 0 up: below zero some cards answer with NaN, and the glow spreads it)
// One surface: sun with shadow, sky, soft reflections. ao only darkens the sky part (and a little of the sun).
vec3 shade(vec3 albedo, vec3 n, vec3 p, float rough, float metal, float ao, float sun) {
  vec3 v = normalize(uEye.xyz - p), l = uSun.xyz, h = normalize(v + l);
  float nl = max(dot(n, l), 0.), nv = clamp(dot(n, v), .05, 1.), nh = max(dot(n, h), 0.), a = max(rough * rough, .02), a2 = a * a;
  vec3 f0 = mix(vec3(.035), albedo, metal), F = f0 + (1. - f0) * pow(1. - clamp(dot(v, h), 0., 1.), 5.);
  float d = nh * nh * (a2 - 1.) + 1., D = a2 / (PI * d * d), k = a * .5 + .05, G = 1. / ((nl * (1. - k) + k) * (nv * (1. - k) + k) * 4.);
  vec3 diff = albedo * (1. - metal), c = (diff + min(D * G, 12.) * F * PI * .5) * uSunCol.rgb * nl * sun;
  vec3 Fa = f0 + (max(vec3(1. - rough), f0) - f0) * pow(1. - nv, 5.);
  return c + diff * skyLight(n) * ao + skyMirror(reflect(-v, n)) * Fa * (1. - rough * .7) * ao;
}
// Out of sight: grey and dark. Far away: haze.
vec3 veil(vec3 c, vec3 p, float inSight) {
  float g = dot(c, vec3(.3, .55, .15)); c = mix(mix(vec3(g), c, .36) * vec3(.50, .50, .53), c, inSight);
  float d = length(p - uEye.xyz), far = smoothstep(uFocus.w * 1.15, uFocus.w * 3.2, d) * .55;
  return mix(c, uHorizon.rgb * vec3(.95, .97, 1.), far * exp(-max(p.y, 0.) * .5));
}`,
    // Places one vertex of an instance: motion groups, turning, standing on the ground.
    model: `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec4 aCol; layout(location=3) in vec4 aFx; layout(location=4) in vec4 aPiv;
layout(location=5) in vec4 iPlace; layout(location=6) in vec4 iTurn; layout(location=7) in vec4 iAct; layout(location=8) in vec4 iMore;
layout(location=9) in vec4 iMain; layout(location=10) in vec4 iAccent; layout(location=11) in vec4 iTint;
#ifdef OWN_MOTION
void motion(inout vec3 p, inout vec3 n); // written by whoever made this program
#endif
vec3 spinAxis(float w) { w = mod(w, 4096.); float az = floor(w / 64.) / 64. * 6.2831853, el = (mod(w, 64.) - 16.) / 16. * 1.5707963; return vec3(cos(az) * cos(el), sin(el), sin(az) * cos(el)); }
vec3 turn(vec3 v, vec3 k, float a) { float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1. - c); }
void placeVertex(out vec3 p, out vec3 n) {
  p = aPos; n = aNrm; float t = uTime.x, seed = iMore.w, live = 1. - uTime.w; int grp = int(aFx.a * 255. + .5);
#ifdef OWN_MOTION
  motion(p, n); grp = grp == 1 ? 1 : 0;
#else
  if (grp >= 3 && grp != 4) {
    vec3 ax = spinAxis(aPiv.w); float a = 0., w = iAct.x, amt = iAct.y;
    if (grp == 3) a = iMore.x + iMore.y * t * live;
    else if (grp == 5) a = sin(w) * .62 * amt;
    else if (grp == 6) a = -sin(w) * .62 * amt;
    else if (grp == 7) a = -sin(w) * .5 * amt - .9 * max(iAct.z, 0.) * .5;
    else if (grp == 8) a = sin(w) * .3 * amt - 1.5 * iAct.z;
    else a = (sin(t * .7 + seed * 6.) * .06 + sin(w * 2.) * .06 * amt) * live;
    p = aPiv.xyz + turn(p - aPiv.xyz, ax, a); n = turn(n, ax, a);
  } else if (grp == 2) {
    float d = distance(p.xz, aPiv.xz), f = d * 9. - t * 5.5 - seed * 9.; vec3 side = abs(n); float k = min(d * .28, .09) * (.5 + .5 * uTime.y) * live;
    p += side * sin(f) * k; p.y -= d * d * .12; n = normalize(n + vec3(1., 0., 1.) * (1. - side) * cos(f) * k * 7.);
  } else if (grp == 4) { p.y += sin(t * 1.5 + seed * 6.28) * .022 * live; p.x += p.y * sin(t * 1.1 + seed * 4.) * .05 * live; }
  p.y += abs(sin(iAct.x)) * .035 * iAct.y;
#endif
  float cz = cos(iTurn.z), sz = sin(iTurn.z); p.xy = mat2(cz, sz, -sz, cz) * p.xy; n.xy = mat2(cz, sz, -sz, cz) * n.xy;
  float cx = cos(iTurn.y), sx = sin(iTurn.y); p.yz = mat2(cx, sx, -sx, cx) * p.yz; n.yz = mat2(cx, sx, -sx, cx) * n.yz;
  float cy = cos(iTurn.x), sy = sin(iTurn.x); p.xz = mat2(cy, -sy, sy, cy) * p.xz; n.xz = mat2(cy, -sy, sy, cy) * n.xz;
  p *= iPlace.w;
  if (grp == 1) { vec2 w = iPlace.xz * .35 + t * vec2(.9, .55); float g = sin(w.x) * cos(w.y * 1.3) * .5 + .5, h = max(p.y, 0.); p.xz += vec2(.75, .42) * (g * .6 + .25 * sin(t * 2.3 + seed * 20. + p.x * 6.)) * h * h * .16 * uTime.y; }
  vec2 at = iMore.z > 1.5 ? iPlace.xz + p.xz : iPlace.xz;
  p += iPlace.xyz; if (iMore.z > .5) p.y += groundY(at);
}`,
  };
  const include = (src, seen = {}) => src.replace(/#include <(\w+)>/g, (_, k) => { if (seen[k]) return ''; seen[k] = 1; if (!GLSL[k]) throw new Error('No shader part ' + k); return include(GLSL[k], seen); });

  const FORMATS = gl => ({
    r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE], rg8: [gl.RG8, gl.RG, gl.UNSIGNED_BYTE], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], srgba8: [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE],
    r16f: [gl.R16F, gl.RED, gl.HALF_FLOAT], r32f: [gl.R32F, gl.RED, gl.FLOAT], rg16f: [gl.RG16F, gl.RG, gl.HALF_FLOAT], rg32f: [gl.RG32F, gl.RG, gl.FLOAT], rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT],
    hdr: [gl.R11F_G11F_B10F, gl.RGB, gl.UNSIGNED_INT_10F_11F_11F_REV], depth24: [gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT], depth32f: [gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT],
  });
  const BYTES = { r8: 1, rg8: 2, rgba8: 4, srgba8: 4, r16f: 2, r32f: 4, rg16f: 4, rg32f: 8, rgba16f: 8, rgba32f: 16, hdr: 4, depth24: 4, depth32f: 4 };

  const STRIDE = 20; // floats per instance

  function context(canvas, opts = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!opts.keep, desynchronized: false });
    if (!gl) return null;
    const ext = n => gl.getExtension(n), info = ext('WEBGL_debug_renderer_info');
    const caps = {
      renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), hdr: !!ext('EXT_color_buffer_float'), floatLinear: !!ext('OES_texture_float_linear'),
      aniso: ext('EXT_texture_filter_anisotropic'), timer: ext('EXT_disjoint_timer_query_webgl2'), parallel: ext('KHR_parallel_shader_compile'),
      maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE), samples: gl.getParameter(gl.MAX_SAMPLES),
    };
    caps.software = /swiftshader|llvmpipe|software|basic render/i.test(caps.renderer);
    if (!caps.hdr) return null;
    const first = ext('WEBGL_provoking_vertex'); if (first) first.provokingVertexWEBGL(first.FIRST_VERTEX_CONVENTION_WEBGL); // our flat values are the same at every corner; without this a Mac sorts all triangles again
    const F = FORMATS(gl), owned = new Set(), g = { gl, caps, F, memory: 0, lost: false };
    const own = (o, free) => { owned.add(o); o.free = () => { if (owned.delete(o)) free(); }; return o; };

    // --- programs ---
    const numbered = s => s.split('\n').map((l, i) => String(i + 1).padStart(4) + '  ' + l).join('\n');
    const frameBuffer = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuffer); gl.bufferData(gl.UNIFORM_BUFFER, 4 * (16 * 4 + 4 * 11), gl.DYNAMIC_DRAW); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuffer);
    g.frame = new Float32Array(16 * 4 + 4 * 11);
    g.uploadFrame = () => { gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuffer); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, g.frame); };
    const pending = new Set(); let current = null;
    g.defines = { SHADOW_TAPS: 12 }; // for programs made from now on
    g.program = (name, vs, fs, defines = {}) => {
      const p = own({ name, locs: {}, units: {}, ok: false }, () => { gl.deleteProgram(p.id); pending.delete(p); });
      const all = { ...g.defines, ...defines }, defs = Object.keys(all).map(k => `#define ${k} ${all[k]}\n`).join('');
      const make = (type, src) => { const s = gl.createShader(type), text = GLSL.head + (type === gl.FRAGMENT_SHADER ? '#define FRAGMENT 1\n' : '') + defs + include(src); gl.shaderSource(s, text); gl.compileShader(s); return [s, text]; };
      const [v, vt] = make(gl.VERTEX_SHADER, vs), [f, ft] = make(gl.FRAGMENT_SHADER, fs); p.id = gl.createProgram();
      gl.attachShader(p.id, v); gl.attachShader(p.id, f); for (const k in ATTR) gl.bindAttribLocation(p.id, ATTR[k], k); gl.linkProgram(p.id); pending.add(p);
      p.finish = () => {
        if (p.ok) return p; pending.delete(p);
        if (!gl.getProgramParameter(p.id, gl.LINK_STATUS) && !gl.isContextLost()) {
          const bad = !gl.getShaderParameter(v, gl.COMPILE_STATUS) ? [v, vt] : !gl.getShaderParameter(f, gl.COMPILE_STATUS) ? [f, ft] : null, log = bad ? gl.getShaderInfoLog(bad[0]) : gl.getProgramInfoLog(p.id), at = /:(\d+):/.exec(log || '');
          if (!log && (g.sick = (g.sick || 0) + 1) < 300) { pending.add(p); return p; } // failed without a word: the card was taken away and the event for it is still to come (Vulkan)
          throw new Error(`Shader ${name}: ${log}\n` + (bad ? numbered(bad[1]).split('\n').slice(Math.max(0, (at ? at[1] : 1) - 4), (at ? +at[1] : 1) + 3).join('\n') : ''));
        }
        gl.deleteShader(v); gl.deleteShader(f); gl.useProgram(p.id); current = p;
        const block = gl.getUniformBlockIndex(p.id, 'Frame'); if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p.id, block, 0);
        let unit = 0; const count = gl.getProgramParameter(p.id, gl.ACTIVE_UNIFORMS) || 0;
        for (let i = 0; i < count; i++) {
          const u = gl.getActiveUniform(p.id, i), key = u.name.replace('[0]', ''), loc = gl.getUniformLocation(p.id, u.name); if (!loc) continue;
          p.locs[key] = { loc, type: u.type, size: u.size };
          if ([gl.SAMPLER_2D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D].includes(u.type)) { const n = key in SHARED ? SHARED[key] : unit++; p.units[key] = n; gl.uniform1i(loc, n); }
        }
        p.ok = true; return p;
      };
      p.use = () => { if (!p.ok) p.finish(); if (current !== p) { gl.useProgram(p.id); current = p; } return p; };
      p.set = (key, a, b, c, d) => { // missing uniforms are fine: the compiler removes unused ones
        const u = p.locs[key]; if (!u) return p; const l = u.loc;
        switch (u.type) {
          case gl.FLOAT: typeof a === 'number' ? gl.uniform1f(l, a) : gl.uniform1fv(l, a); break;
          case gl.FLOAT_VEC2: typeof a === 'number' ? gl.uniform2f(l, a, b) : gl.uniform2fv(l, a); break;
          case gl.FLOAT_VEC3: typeof a === 'number' ? gl.uniform3f(l, a, b, c) : gl.uniform3fv(l, a); break;
          case gl.FLOAT_VEC4: typeof a === 'number' ? gl.uniform4f(l, a, b, c, d) : gl.uniform4fv(l, a); break;
          case gl.FLOAT_MAT4: gl.uniformMatrix4fv(l, false, a); break;
          case gl.INT: case gl.BOOL: typeof a === 'object' ? gl.uniform1iv(l, a) : gl.uniform1i(l, a); break;
          case gl.INT_VEC2: gl.uniform2i(l, a, b); break; case gl.INT_VEC3: gl.uniform3i(l, a, b, c); break;
          default: gl.uniform1i(l, a);
        }
        return p;
      };
      p.tex = (key, t) => { const n = p.units[key]; if (n !== undefined) { gl.activeTexture(gl.TEXTURE0 + n); gl.bindTexture(t.target, t.id); } return p; };
      return p;
    };
    // True once the browser has compiled everything asked for so far; finishes one program per call so that no frame is blocked for long.
    g.compiled = () => {
      for (const p of pending) { if (caps.parallel && !gl.getProgramParameter(p.id, caps.parallel.COMPLETION_STATUS_KHR)) return false; p.finish(); if (!p.ok) return false; if (!caps.parallel) return !pending.size; }
      return true;
    };
    g.share = (key, t) => { gl.activeTexture(gl.TEXTURE0 + SHARED[key]); gl.bindTexture(t.target, t.id); };

    // --- textures and targets ---
    g.texture = o => {
      const [inner, format, type] = F[o.format || 'rgba8'], target = o.layers ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, size = o.w * o.h * (o.layers || 1) * BYTES[o.format || 'rgba8'] * (o.mips ? 1.33 : 1);
      const t = own({ id: gl.createTexture(), target, w: o.w, h: o.h, format: o.format || 'rgba8' }, () => { gl.deleteTexture(t.id); g.memory -= size; }); g.memory += size;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(target, t.id);
      const levels = o.mips ? Math.floor(Math.log2(Math.max(o.w, o.h))) + 1 : 1;
      o.layers ? gl.texStorage3D(target, levels, inner, o.w, o.h, o.layers) : gl.texStorage2D(target, levels, inner, o.w, o.h);
      const near = o.filter === 'near' || (/32f/.test(o.format) && !caps.floatLinear), mag = near ? gl.NEAREST : gl.LINEAR;
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag); gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, o.mips ? gl.LINEAR_MIPMAP_LINEAR : mag);
      const wrap = o.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
      if (o.compare) { gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR); }
      if (o.mips && caps.aniso && o.aniso !== 0) gl.texParameterf(target, caps.aniso.TEXTURE_MAX_ANISOTROPY_EXT, o.aniso || 8);
      t.write = (data, x = 0, y = 0, w = o.w, h = o.h) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(target, t.id); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(target, 0, x, y, w, h, format, type, data); };
      t.mip = () => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(target, t.id); gl.generateMipmap(target); };
      if (o.data) { t.write(o.data); if (o.mips) t.mip(); }
      return t;
    };
    // color: list of formats or ready textures. samples > 0: multisampled, call resolve() before reading color[i] and depth.
    g.target = o => {
      const { w, h } = o, list = o.color || [], made = [], bufs = [], most = f => { const all = gl.getInternalformatParameter(gl.RENDERBUFFER, F[typeof f === 'string' ? f : f.format][0], gl.SAMPLES); return all && all.length ? all[0] : 0; }; // not every card smooths every format
      const n = o.samples ? Math.min(o.samples, caps.samples, ...[...list, ...(o.depth ? [o.depth] : [])].map(most)) : 0;
      const t = own({ w, h, samples: n, color: [], depth: null }, () => { gl.deleteFramebuffer(t.fb); if (t.ms) gl.deleteFramebuffer(t.ms); bufs.forEach(b => gl.deleteRenderbuffer(b)); made.forEach(x => x.free()); g.memory -= t.extra || 0; });
      t.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      list.forEach((c, i) => { const x = typeof c === 'string' ? g.texture({ w, h, format: c, filter: o.filter }) : c; if (typeof c === 'string') made.push(x); t.color.push(x); gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, x.id, 0); });
      if (o.depth) { const x = t.depth = typeof o.depth === 'string' ? g.texture({ w, h, format: o.depth, filter: 'near', compare: o.compare }) : o.depth; if (typeof o.depth === 'string') made.push(x); gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, x.id, 0); }
      const use = list.map((_, i) => gl.COLOR_ATTACHMENT0 + i); gl.drawBuffers(use.length ? use : [gl.NONE]);
      if (n > 0) {
        t.ms = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, t.ms); t.extra = 0;
        const rb = (format, at) => { const b = gl.createRenderbuffer(); bufs.push(b); gl.bindRenderbuffer(gl.RENDERBUFFER, b); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, F[format][0], w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, b); t.extra += w * h * BYTES[format] * n; };
        t.color.forEach((c, i) => rb(c.format, gl.COLOR_ATTACHMENT0 + i)); if (t.depth) rb(t.depth.format, gl.DEPTH_ATTACHMENT); gl.drawBuffers(use); g.memory += t.extra;
      }
      t.bind = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, n ? t.ms : t.fb); gl.viewport(0, 0, w, h); return t; };
      t.resolve = () => { if (!n) return t; gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fb); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST); if (t.depth) gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST); gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]); return t; };
      const state = gl.checkFramebufferStatus(gl.FRAMEBUFFER); if (state !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('Render target not possible: ' + state + ' ' + w + 'x' + h);
      return t;
    };
    const noVao = own({ id: gl.createVertexArray() }, () => gl.deleteVertexArray(noVao.id));
    g.full = () => { gl.bindVertexArray(noVao.id); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    g.strip = () => { gl.bindVertexArray(noVao.id); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); g.stats.draws++; }; // gl_VertexID 0-3
    // Asks for the program now; the returned texture is painted by paint() (or at once with now = true), best after g.compiled().
    g.bake = (o, fs, now = true) => {
      const t = g.texture(o), many = []; for (let i = 0; i < (o.layers || 1); i++) many.push(g.program('bake ' + i, GLSL.full, 'in vec2 vUv; out vec4 o; ' + fs, { LAYER: i })); // one small program per layer compiles much faster
      t.paint = () => { if (!many.length) return; const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, o.w, o.h); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
      for (let i = 0; i < (o.layers || 1); i++) { o.layers ? gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t.id, 0, i) : gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.id, 0); many[i].use(); g.full(); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); many.splice(0).forEach(p => p.free()); if (o.mips) t.mip(); };
      if (now) t.paint(); return t;
    };

    // --- geometry ---
    // Uploaded once per geometry object: 40 bytes a vertex.
    const meshes = new WeakMap();
    g.mesh = geo => {
      let m = meshes.get(geo); if (m && !m.freed) return m; const { buf, idx, radius, top, small } = geo.buf ? geo : packGeo(geo);
      m = own({ count: idx.length, radius, top, small }, () => { gl.deleteBuffer(m.vb); gl.deleteBuffer(m.ib); m.freed = true; g.memory -= m.bytes; });
      m.vb = gl.createBuffer(); m.ib = gl.createBuffer(); m.bytes = buf.byteLength + idx.byteLength; g.memory += m.bytes;
      gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, m.vb); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      meshes.set(geo, m); return m;
    };
    function bindMesh(m) {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.vb); const at = (l, n, type, norm, off) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, type, norm, 40, off); };
      at(0, 3, gl.FLOAT, false, 0); at(1, 3, gl.BYTE, true, 12); at(2, 4, gl.UNSIGNED_BYTE, true, 16); at(3, 4, gl.UNSIGNED_BYTE, true, 20); at(4, 4, gl.FLOAT, false, 24); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ib);
    }
    function bindInstances(buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); const S = STRIDE * 4;
      for (let k = 0; k < 4; k++) { gl.enableVertexAttribArray(5 + k); gl.vertexAttribPointer(5 + k, 4, gl.FLOAT, false, S, k * 16); gl.vertexAttribDivisor(5 + k, 1); }
      for (let k = 0; k < 3; k++) { gl.enableVertexAttribArray(9 + k); gl.vertexAttribPointer(9 + k, 4, gl.UNSIGNED_BYTE, true, S, 64 + k * 4); gl.vertexAttribDivisor(9 + k, 1); }
    }

    // --- instances: 20 floats each ---
    //  0 x  1 y  2 z  3 scale | 4 yaw  5 pitch  6 roll  7 fade (0 gone … 1 there) | 8 walk phase  9 walk amount  10 strike  11 white flash
    //  12 spin angle  13 spin speed  14 ground: 0 y is absolute, 1 y counts from the ground, 2 every vertex follows the ground  15 seed 0…1
    //  16 main colour  17 accent colour  18 tint (rgb multiplies, a = burnt) as bytes, use pack()   19 free
    // Yaw 0 looks towards +z (south), yaw grows towards +x (east).
    g.batch = (geo, cap = 32) => {
      const m = g.mesh(geo), b = own({ mesh: m, n: 0, data: null, bytes: null, dirty: true }, () => { gl.deleteBuffer(b.vb); gl.deleteVertexArray(b.vao); });
      b.vb = gl.createBuffer(); b.vao = gl.createVertexArray(); let room = 0;
      const grow = c => { const old = b.data; b.data = new Float32Array(c * STRIDE); b.ints = new Uint32Array(b.data.buffer); if (old) b.data.set(old); cap = c; }; grow(cap);
      gl.bindVertexArray(b.vao); bindMesh(m); bindInstances(b.vb); gl.bindVertexArray(null);
      b.clear = () => { b.n = 0; b.dirty = true; return b; };
      b.add = (x, y, z, scale = 1, yaw = 0, ground = 1) => { // returns where this instance starts in b.data
        if (b.n === cap) grow(cap * 2); const o = b.n++ * STRIDE, d = b.data; d.fill(0, o, o + STRIDE); d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = scale; d[o + 4] = yaw; d[o + 7] = 1; d[o + 14] = ground; d[o + 15] = fract(x * 7.13 + z * 3.71);
        b.ints[o + 16] = b.ints[o + 17] = 0xffffffff; b.ints[o + 18] = 0x00ffffff; b.dirty = true; return o;
      };
      b.copy = (arr, count) => { while (b.n + count > cap) grow(cap * 2); b.data.set(arr, b.n * STRIDE); b.n += count; b.dirty = true; }; // ready made instances
      b.draw = () => {
        if (!b.n) return; if (b.dirty) { gl.bindBuffer(gl.ARRAY_BUFFER, b.vb); if (room < cap) { gl.bufferData(gl.ARRAY_BUFFER, b.data, gl.DYNAMIC_DRAW); room = cap; } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, b.n * STRIDE); b.dirty = false; }
        gl.bindVertexArray(b.vao); gl.drawElementsInstanced(gl.TRIANGLES, m.count, m.small ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, 0, b.n); g.stats.tris += m.count / 3 * b.n; g.stats.draws++;
      };
      return b;
    };
    // Things that stand still, kept per tile. s.model(name, [near geo, far geo], { maxDist }); s.set(tile, layer, [{ m, x, z, … }]); s.cull(tiles, far); s.draw(far only).
    // Layers let several owners (vegetation, resources, cities) use the same tile without knowing of each other.
    g.scatter = () => {
      const kinds = new Map(), cells = new Map(); let version = 0, last = '';
      const s = own({ kinds }, () => { for (const k of kinds.values()) { k.lods.forEach(b => b.free()); if (k.shade) k.shade.free(); } });
      s.model = (name, geos, o = {}) => { const k = { name, lods: geos.map(x => g.batch(x, 64)), near: !!o.near, shadow: o.shadow !== false }; k.shade = k.shadow && geos.length > 1 ? g.batch(geos[geos.length - 1], 64) : null; // shadows use the simple model everywhere
        const old = kinds.get(name); if (old) { old.lods.forEach(b => b.free()); if (old.shade) old.shade.free(); } kinds.set(name, k); version++; return k; };
      s.has = name => kinds.has(name);
      s.set = (tile, layer, list) => {
        let c = cells.get(tile); if (!c) cells.set(tile, c = {}); version++;
        if (!list || !list.length) { delete c[layer]; return; }
        const by = new Map(); for (const e of list) { if (!by.has(e.m)) by.set(e.m, []); by.get(e.m).push(e); }
        c[layer] = [...by].map(([m, l]) => {
          const d = new Float32Array(l.length * STRIDE), u = new Uint32Array(d.buffer);
          l.forEach((e, i) => { const o = i * STRIDE; d[o] = e.x; d[o + 1] = e.y || 0; d[o + 2] = e.z; d[o + 3] = e.scale === undefined ? 1 : e.scale; d[o + 4] = e.yaw || 0; d[o + 5] = e.pitch || 0; d[o + 6] = e.roll || 0; d[o + 7] = 1; d[o + 12] = e.spin || 0; d[o + 13] = e.spinSpeed || 0; d[o + 14] = e.ground === undefined ? 1 : e.ground; d[o + 15] = e.seed === undefined ? fract(e.x * 7.13 + e.z * 3.71) : e.seed; u[o + 16] = e.main === undefined ? 0xffffffff : e.main; u[o + 17] = e.accent === undefined ? 0xffffffff : e.accent; u[o + 18] = e.tint === undefined ? 0x00ffffff : e.tint; });
          return { m, n: l.length, d };
        });
      };
      s.clear = layer => { for (const c of cells.values()) delete c[layer]; version++; };
      // tiles: visible tile numbers, near(tile) → detail wanted. Copies only when something changed.
      s.cull = (tiles, near) => {
        let key = version + ':'; for (const i of tiles) key += i + (near(i) ? 'n' : 'f'); if (key === last) return; last = key;
        for (const k of kinds.values()) { k.lods.forEach(b => b.clear()); if (k.shade) k.shade.clear(); }
        for (const i of tiles) { const c = cells.get(i); if (!c) continue; const close = near(i); for (const l in c) for (const e of c[l]) { const k = kinds.get(e.m); if (!k || (k.near && !close)) continue; k.lods[close ? 0 : k.lods.length - 1].copy(e.d, e.n); if (k.shade) k.shade.copy(e.d, e.n); } }
      };
      s.draw = shadow => { for (const k of kinds.values()) if (!shadow) for (const b of k.lods) b.draw(); else if (k.shade) k.shade.draw(); else if (k.shadow) for (const b of k.lods) b.draw(); };
      return s;
    };

    // --- measuring ---
    g.stats = { tris: 0, draws: 0 };
    g.timer = () => {
      const q = [], t = { ms: 0, supported: !!caps.timer }; let open = null;
      t.begin = () => { if (!caps.timer || open || q.length > 4) return; open = gl.createQuery(); gl.beginQuery(caps.timer.TIME_ELAPSED_EXT, open); };
      t.end = () => { if (!open) return; gl.endQuery(caps.timer.TIME_ELAPSED_EXT); q.push(open); open = null; };
      t.poll = () => { while (q.length && gl.getQueryParameter(q[0], gl.QUERY_RESULT_AVAILABLE)) { const ns = gl.getQueryParameter(q[0], gl.QUERY_RESULT); gl.deleteQuery(q.shift()); if (!gl.getParameter(caps.timer.GPU_DISJOINT_EXT)) { const ms = ns / 1e6; t.last = ms; t.ms = t.ms ? t.ms * 0.85 + ms * 0.15 : ms; } } return t.ms; };
      return t;
    };
    g.destroy = () => { for (const o of [...owned]) o.free(); gl.deleteBuffer(frameBuffer); const l = ext('WEBGL_lose_context'); if (l) l.loseContext(); };
    return g;
  }
  const fract = v => v - Math.floor(v);
  // '#rrggbb' → one number for instance colours; a 0…1.
  const pack = (c, a = 1) => { const v = rgb(c); return (v[0] | v[1] << 8 | v[2] << 16 | Math.round(a * 255) << 24) >>> 0; };

  Object.assign(GL, { TAU, clamp, lerp, smooth, rng, hash2, noise3, rgb, linear, toLinear, V, M4, mesh, icosphere, packAxis, axisOf, pivotOf, bakeAO, packGeo, shop, GLSL, context, pack, STRIDE, SHARED });
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
