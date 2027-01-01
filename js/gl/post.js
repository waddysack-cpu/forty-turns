// From the HDR scene to the screen: soft contact shadows, glow, a little blur far away, film colours, clean edges.
//
//   ctx.post = FT.gl.post.create(ctx) → { run(f, scene), resize(w, h), free(), on }
//     scene = { color: [HDR, linear light], depth, w, h } already resolved;  f as in render3d.js
//     post.on = { ao, bloom, blur, edges }   each step can be switched off (settings, tests); what a tier can afford is in STEPS
//
//   1 depth   distance per pixel at half size                     4 glow     bright parts, smaller and smaller, then added up again
//   2 ao      how much sky each point sees (GTAO), half size      5 blur     only near the ground: the far edge of the picture, half size
//   3 smooth  4 x 4 pixels, never across an edge                  6 grade    all together, film curve, warm colours, vignette;  7 edges  FXAA and sharpening
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const { clamp, GLSL } = GL;

  const STEPS = [ // per tier; glow = number of sizes
    { slices: 0, steps: 0, glow: 3, blur: 0 },
    { slices: 1, steps: 4, glow: 4, blur: 0 },
    { slices: 2, steps: 4, glow: 5, blur: 10 },
    { slices: 2, steps: 6, glow: 6, blur: 14 },
  ];

  // Linear distance from the depth buffer; world position (seen from the camera) = ray * distance.
  const DIST = `uniform vec2 uZ; uniform vec3 uRay0, uRayX, uRayY;
float dist(float d) { return 1. / (uZ.x * (d * 2. - 1.) + uZ.y); }
vec3 ray(vec2 uv) { return uRay0 + uRayX * uv.x + uRayY * uv.y; }`;
  const DEPTH = `uniform sampler2D uDepth; ${DIST} out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy) * 2; o = vec4(dist(texelFetch(uDepth, min(p, textureSize(uDepth, 0) - 1), 0).r), 0., 0., 1.); }`;

  const AO = `
#include <world>
in vec2 vUv; out vec4 o; uniform sampler2D uD; ${DIST} uniform vec3 uRight, uUp; uniform vec3 uReach; // radius in the world, pixels per unit at distance 1, longest step in pixels
float D(ivec2 p) { return texelFetch(uD, clamp(p, ivec2(0), textureSize(uD, 0) - 1), 0).r; }
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy); vec2 size = vec2(textureSize(uD, 0)), px = 1. / size; float z = D(ip); vec3 r0 = ray(vUv), P = r0 * z, V = -normalize(r0);
  float zl = D(ip - ivec2(1, 0)), zr = D(ip + ivec2(1, 0)), zd = D(ip - ivec2(0, 1)), zu = D(ip + ivec2(0, 1));
  vec3 dx = abs(zl - z) < abs(zr - z) ? P - ray(vUv - vec2(px.x, 0.)) * zl : ray(vUv + vec2(px.x, 0.)) * zr - P, dy = abs(zd - z) < abs(zu - z) ? P - ray(vUv - vec2(0., px.y)) * zd : ray(vUv + vec2(0., px.y)) * zu - P;
  vec3 N = normalize(cross(dx, dy)); if (dot(N, V) < 0.) N = -N; P += N * z * .0006;
  float R = uReach.x, rad = min(R * uReach.y / z, uReach.z), vis = 0.; int b = (ip.x & 3) + (ip.y & 3) * 4, c = ((ip.x + ip.y) & 3) * 4 + (ip.y & 3); float n1 = fract(float(b) * .0625 + float(c) * .25) , n2 = fract(float(c * 7 & 15) * .0625 + .03);
  for (int i = 0; i < SLICES; i++) {
    float a = (float(i) + n1) * 3.14159265 / float(SLICES); vec2 w = vec2(cos(a), sin(a)); vec3 dir = uRight * w.x + uUp * w.y, od = dir - V * dot(dir, V), ax = normalize(cross(od, V)), pn = N - ax * dot(N, ax);
    float ln = length(pn) + 1e-5, cn = clamp(dot(pn, V) / ln, 0., 1.), n = sign(dot(od, pn)) * acos(cn); vec2 low = vec2(cos(n + 1.5707963), cos(n - 1.5707963)), h = low;
    for (int j = 0; j < STEPS; j++) {
      float s = (float(j) + n2) / float(STEPS); s = s * s * rad + 1.; ivec2 k = ivec2(round(w * s));
      for (int q = 0; q < 2; q++) { ivec2 at = q == 0 ? ip + k : ip - k; vec3 d = ray((vec2(at) + .5) * px) * D(at) - P; float l = length(d), f = clamp(1.25 - l * l / (R * R) * 1.25, 0., 1.); if (q == 0) h.x = max(h.x, mix(low.x, dot(d, V) / l, f)); else h.y = max(h.y, mix(low.y, dot(d, V) / l, f)); }
    }
    vec2 g = vec2(acos(clamp(h.x, -1., 1.)), -acos(clamp(h.y, -1., 1.))); vis += ln * .25 * (2. * cn + 2. * (g.x + g.y) * sin(n) - cos(2. * g.x - n) - cos(2. * g.y - n));
  }
  vis = clamp(vis / float(SLICES), 0., 1.); vec3 W = uEye.xyz + P; // the sea bed must not show through the water, and clouds are soft enough
  vis = mix(1., vis, smoothstep(-.05, .0, W.y) * smoothstep(.1, .6, seenAt(W.xz).x)); o = vec4(vis, z, 0., 1.);
}`;
  const SMOOTH = `in vec2 vUv; out vec4 o; uniform sampler2D uT; void main() { ivec2 p = ivec2(gl_FragCoord.xy), e = textureSize(uT, 0) - 1; vec2 c = texelFetch(uT, p, 0).rg; float s = 0., w = 0.;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) { vec2 t = texelFetch(uT, clamp(p + ivec2(x, y), ivec2(0), e), 0).rg; float k = max(0., 1. - abs(t.y - c.y) / c.y * 90.) + 1e-4; s += t.x * k; w += k; } o = vec4(s / w, c.y, 0., 1.); }`;

  const LUM = 'float lum(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }';
  // Thirteen looks per pixel, so that small bright things do not flicker while they move.
  const DOWN = `${LUM} in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; uniform float uFirst;
vec3 S(float x, float y) { return texture(uT, vUv + vec2(x, y) * uPx).rgb; } vec3 cut(vec3 c) { float l = lum(c) + 1e-4, k = max(0., l - 3.4); return min(c * (k * k / (k + 1.6)) / l, vec3(24.)); }
void main() {
  vec3 m = S(0., 0.), a = S(-1., -1.) , b = S(1., -1.), c = S(-1., 1.), d = S(1., 1.), A = S(-2., -2.), B = S(0., -2.), C = S(2., -2.), D = S(-2., 0.), E = S(2., 0.), F = S(-2., 2.), G = S(0., 2.), H = S(2., 2.);
  vec3 q[5] = vec3[5]((a + b + c + d) * .25, (A + B + D + m) * .25, (B + C + m + E) * .25, (D + m + F + G) * .25, (m + E + G + H) * .25); vec3 s = vec3(0.); float w = 0.;
  for (int i = 0; i < 5; i++) { float k = i == 0 ? .5 : .125; if (uFirst > .5) { q[i] = cut(q[i]); k /= 1. + lum(q[i]) * .35; } s += q[i] * k; w += k; } o = vec4(s / w, 1.);
}`;
  const UP = `in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; uniform float uK; void main() { vec3 s = texture(uT, vUv).rgb * 4.; for (int i = 0; i < 4; i++) { vec2 d = vec2(i & 1, i >> 1) * 2. - 1.; s += texture(uT, vUv + d * uPx).rgb + texture(uT, vUv + (i < 2 ? vec2(d.x, 0.) : vec2(0., d.x)) * uPx).rgb * 2.; } o = vec4(s / 16. * uK, 1.); }`;

  // How much out of focus: nothing round the point looked at, a little at the far edge, and only when the camera is low.
  const FOCUS = 'uniform vec3 uBlur; float coc(float z) { return smoothstep(uBlur.x, uBlur.y, z) * uBlur.z; }'; // starts at, full at, strength 0..1
  // Bright spots count less, or every white cap on the sea would turn into a disc.
  const BLUR = `in vec2 vUv; out vec4 o; uniform sampler2D uT, uD; uniform vec2 uPx; uniform float uR; ${FOCUS}
void main() { float c = coc(texture(uD, vUv).r); vec3 s = texture(uT, vUv).rgb; float w = 1.; if (c > .01) { float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.28; for (int i = 0; i < TAPS; i++) { float t = a + float(i) * 2.39996, r = sqrt((float(i) + .5) / float(TAPS)) * uR * c; vec2 q = vUv + vec2(cos(t), sin(t)) * r * uPx; float k = coc(texture(uD, q).r); vec3 x = min(texture(uT, q).rgb, vec3(9.)); k = (.02 + k) / (1. + dot(x, vec3(.4))); s += x * k; w += k; } } o = vec4(s / w, 1.); }`;

  const GRADE = `${LUM} ${DIST} ${FOCUS}
in vec2 vUv; out vec4 o; uniform sampler2D uScene, uDepth, uAo, uGlow, uFar; uniform vec4 uOn; uniform vec2 uGrain; // ao, glow, blur, vignette
vec3 film(vec3 c) { // AgX: bright colours fade to white instead of turning neon; then a little more contrast and colour
  c = mat3(.842479, .0423282, .0423757, .0784336, .8784686, .0784336, .0792237, .0791661, .879143) * c; c = clamp((log2(max(c, 1e-7)) + 12.47393) / 16.5, 0., 1.); vec3 a = c * c, b = a * a;
  c = 15.5 * b * a - 40.14 * b * c + 31.96 * b - 6.868 * a * c + .4298 * a + .1191 * c - .00232; c = pow(max(c, 0.), vec3(1.34)); c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.28);
  return clamp(mat3(1.196879, -.0528969, -.0529716, -.0980209, 1.1519031, -.0980435, -.0990297, -.0989612, 1.1510737) * c, 0., 1.);
}
void main() {
  vec3 c = texture(uScene, vUv).rgb; float z = dist(texelFetch(uDepth, ivec2(vUv * vec2(textureSize(uDepth, 0))), 0).r);
  if (uOn.z > 0.) { float k = smoothstep(.02, .5, coc(z)); if (k > 0.) c = mix(c, texture(uFar, vUv).rgb, k); }
  if (uOn.x > 0.) { // the four nearest small pixels, those at the same distance count
    vec2 s = vec2(textureSize(uAo, 0)), q = vUv * s - .5, f = fract(q); ivec2 p = ivec2(floor(q)), e = ivec2(s) - 1; float a = 0., w = 0.;
    for (int i = 0; i < 4; i++) { ivec2 d = ivec2(i & 1, i >> 1); vec2 t = texelFetch(uAo, clamp(p + d, ivec2(0), e), 0).rg; float k = (d.x == 1 ? f.x : 1. - f.x) * (d.y == 1 ? f.y : 1. - f.y) * max(0., 1. - abs(t.y - z) / z * 60.) + 1e-5; a += t.x * k; w += k; }
    a = clamp(a / w, 0., 1.); a = mix(a, 1., .35 * (1. - a)); a = mix(1., a, uOn.x * mix(1., .62, smoothstep(.5, 2.6, lum(c)))); vec3 t = clamp(c / (max(c.r, max(c.g, c.b)) + .001), 0., 1.) * .72; t = mix(vec3(lum(t)), t, .55); // light that bounces between walls keeps their colour: corners get deep, not dirty
    c *= max(vec3(a), ((a * (2.0404 * t - .3324) + (.6417 - 4.7951 * t)) * a + (2.7552 * t + .6903)) * a);
  }
  if (uOn.y > 0.) c += texture(uGlow, vUv).rgb * uOn.y;
  c = film(c * .95); float l = lum(c); // warm light, slightly cool depths, white snow
  c *= mix(vec3(.965, .995, 1.045), mix(vec3(1.02, 1.003, .968), vec3(.985, .995, 1.012), smoothstep(.68, .9, l)), smoothstep(.08, .55, l)); c = mix(c, c * c * (3. - 2. * c), .1); float hi = max(c.r, max(c.g, c.b)), sat = hi - min(c.r, min(c.g, c.b)); c = mix(vec3(lum(c)), c, 1.07 - .1 * sat);
  vec2 v = (vUv - .5) * vec2(1., .9); float d = dot(v, v); c *= mix(vec3(1.), vec3(.72, .69, .7), smoothstep(.1, .62, d) * uOn.w);
  float g = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uGrain, vec2(.06711056, .00583715)))) - .5; c = clamp(c + g / 255., 0., 1.); o = vec4(c, sqrt(lum(c * c)));
}`;

  // FXAA along edges, sharpening everywhere else.
  const EDGES = `in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; uniform float uSharp;
#define L(x, y) textureLod(uT, vUv + vec2(x, y) * uPx, 0.)
void main() {
  vec4 M = L(0., 0.), N = L(0., 1.), S = L(0., -1.), E = L(1., 0.), W = L(-1., 0.); float m = M.a, n = N.a, s = S.a, e = E.a, w = W.a, hi = max(m, max(max(n, s), max(e, w))), lo = min(m, min(min(n, s), min(e, w))), r = hi - lo;
  vec3 a4 = (N.rgb + S.rgb + E.rgb + W.rgb) * .25, lowC = min(M.rgb, min(min(N.rgb, S.rgb), min(E.rgb, W.rgb))), hiC = max(M.rgb, max(max(N.rgb, S.rgb), max(E.rgb, W.rgb)));
  vec3 sharp = clamp(M.rgb + (M.rgb - a4) * uSharp * (1. - smoothstep(.1, .45, r)), lowC - .03, hiC + .03); if (r < max(.045, hi * .11)) { o = vec4(sharp, 1.); return; }
  float nw = L(-1., 1.).a, ne = L(1., 1.).a, sw = L(-1., -1.).a, se = L(1., -1.).a; bool flatEdge = abs(nw + sw - 2. * w) + 2. * abs(n + s - 2. * m) + abs(ne + se - 2. * e) >= abs(nw + ne - 2. * n) + 2. * abs(w + e - 2. * m) + abs(sw + se - 2. * s);
  float l1 = flatEdge ? s : w, l2 = flatEdge ? n : e, g1 = abs(l1 - m), g2 = abs(l2 - m), g = max(g1, g2) * .25; vec2 step1 = flatEdge ? vec2(0., uPx.y) : vec2(uPx.x, 0.), along = flatEdge ? vec2(uPx.x, 0.) : vec2(0., uPx.y); if (g1 >= g2) step1 = -step1; float mid = .5 * ((g1 >= g2 ? l1 : l2) + m);
  vec2 q = vUv + step1 * .5, A = q - along, B = q + along; float ea = textureLod(uT, A, 0.).a - mid, eb = textureLod(uT, B, 0.).a - mid; bool da = abs(ea) >= g, db = abs(eb) >= g;
  for (int i = 0; i < 7 && !(da && db); i++) { float k = i < 3 ? 1. : i < 5 ? 2. : 4.; if (!da) { A -= along * k; ea = textureLod(uT, A, 0.).a - mid; da = abs(ea) >= g; } if (!db) { B += along * k; eb = textureLod(uT, B, 0.).a - mid; db = abs(eb) >= g; } }
  float d1 = flatEdge ? vUv.x - A.x : vUv.y - A.y, d2 = flatEdge ? B.x - vUv.x : B.y - vUv.y, off = .5 - min(d1, d2) / (d1 + d2); bool good = ((d1 < d2 ? ea : eb) < 0.) != (m < mid); off = good ? off : 0.;
  float sub = clamp(abs((2. * (n + s + e + w) + nw + ne + sw + se) / 12. - m) / r, 0., 1.); sub = sub * sub * (3. - 2. * sub); off = max(off, sub * sub * .55); o = vec4(textureLod(uT, vUv + step1 * off, 0.).rgb, 1.);
}`;

  function create(a, b) { // create(ctx), or create(gl, ctx)
    const ctx = b && b.world ? b : a, { g } = ctx, gl = g.gl, tier = ctx.q.tier, q = STEPS[tier], full = GLSL.full, on = { ao: true, bloom: true, blur: true, edges: true };
    const P = { down: g.program('glow down', full, DOWN), up: g.program('glow up', full, UP), grade: g.program('grade', full, GRADE), edges: g.program('edges', full, EDGES) };
    if (q.slices || q.blur) P.depth = g.program('distance', full, DEPTH); if (q.slices) { P.ao = g.program('ao', full, AO, { SLICES: q.slices, STEPS: q.steps }); P.smooth = g.program('ao smooth', full, SMOOTH); } if (q.blur) P.blur = g.program('far blur', full, BLUR, { TAPS: q.blur });
    let W = 0, H = 0, T = null; const r0 = [0, 0, 0], rx = [0, 0, 0], ry = [0, 0, 0], p = [[], [], []], black = g.texture({ w: 1, h: 1, data: new Uint8Array([0, 0, 0, 255]) });
    function release() { if (!T) return; for (const k of ['dist', 'ao', 'ao2', 'far', 'flat']) if (T[k]) T[k].free(); T.glow.forEach(t => t.free()); T = null; }
    function resize(w, h) {
      if (w === W && h === H && T) return; release(); W = w; H = h; const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2), one = (format, x = hw, y = hh, filter) => g.target({ w: x, h: y, color: [format], filter }); T = { glow: [], flat: one('rgba8', w, h) };
      if (P.depth) T.dist = one('r32f', hw, hh, 'near'); if (P.ao) { T.ao = one('rg16f', hw, hh, 'near'); T.ao2 = one('rg16f', hw, hh, 'near'); } if (P.blur) T.far = one('hdr');
      for (let i = 0, x = hw, y = hh; i < q.glow && x > 7 && y > 7; i++) { T.glow.push(one('hdr', x, y)); x = Math.ceil(x / 2); y = Math.ceil(y / 2); }
    }
    function rays(f) { // from the camera through the corners of the picture, one unit deep
      const m = f.invVP, e = f.eye; [[-1, -1], [1, -1], [-1, 1]].forEach(([x, y], i) => { const w = m[3] * x + m[7] * y + m[11] + m[15]; for (let k = 0; k < 3; k++) p[i][k] = (m[k] * x + m[4 + k] * y + m[8 + k] + m[12 + k]) - e[k] * w; }); // (W - eye) / depth, and depth = 1 / w
      for (let k = 0; k < 3; k++) { r0[k] = p[0][k]; rx[k] = p[1][k] - p[0][k]; ry[k] = p[2][k] - p[0][k]; }
    }
    const deep = (pr, f) => pr.set('uZ', f.invVP[11], f.invVP[15]).set('uRay0', r0).set('uRayX', rx).set('uRayY', ry);
    function run(f, scene) {
      resize(scene.w, scene.h); rays(f); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.depthMask(true); const src = scene.color[0], far = on.blur && P.blur ? clamp(1.15 - f.zoom / 0.2, 0, 1) : 0, ao = on.ao && P.ao, V = f.view, size = H / 900;
      if (ao || far) { T.dist.bind(); deep(P.depth.use(), f).tex('uDepth', scene.depth); g.full(); }
      if (ao) {
        T.ao.bind(); deep(P.ao.use(), f).set('uRight', V[0], V[4], V[8]).set('uUp', V[1], V[5], V[9]).set('uReach', 0.2 + 0.32 * f.zoom, f.focal * (f.ratio || 1) / 2, 46 * size).tex('uD', T.dist.color[0]); g.full();
        T.ao2.bind(); P.smooth.use().tex('uT', T.ao.color[0]); g.full();
      }
      const G = T.glow; if (on.bloom) {
        P.down.use(); let from = src, w = W, h = H; G.forEach((t, i) => { t.bind(); P.down.set('uPx', 1 / w, 1 / h).set('uFirst', i ? 0 : 1).tex('uT', from); g.full(); from = t.color[0]; w = t.w; h = t.h; });
        P.up.use(); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let i = G.length - 1; i > 0; i--) { G[i - 1].bind(); P.up.set('uPx', 1 / G[i].w, 1 / G[i].h).set('uK', 0.82).tex('uT', G[i].color[0]); g.full(); } gl.disable(gl.BLEND);
      }
      const blur = [f.dist * 1.16, f.dist * 1.6, far]; if (far) { T.far.bind(); P.blur.use().set('uBlur', blur).set('uPx', 1 / W, 1 / H).set('uR', 6.5 * size).tex('uT', src).tex('uD', T.dist.color[0]); g.full(); }
      if (on.edges) T.flat.bind(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height); }
      deep(P.grade.use(), f).set('uBlur', blur).set('uOn', ao ? 0.92 : 0, on.bloom && G.length ? 0.13 : 0, far, 1).set('uGrain', f.calm ? 0 : Math.floor(f.time * 24) % 64 * 5.588, 0).tex('uScene', src).tex('uDepth', scene.depth).tex('uAo', ao ? T.ao2.color[0] : black).tex('uGlow', G.length ? G[0].color[0] : black).tex('uFar', far ? T.far.color[0] : black); g.full();
      if (on.edges) { const less = clamp((Math.min(2, root.devicePixelRatio || 1) / (f.ratio || 1)) - 1, 0, 1); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height); P.edges.use().set('uPx', 1 / W, 1 / H).set('uSharp', 0.28 + 0.45 * less).tex('uT', T.flat.color[0]); g.full(); }
    }
    const free = () => { release(); black.free(); for (const k in P) P[k].free(); };
    return { run, draw: run, update() {}, resize, free, destroy: free, on, steps: q };
  }

  GL.post = { create, STEPS };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
