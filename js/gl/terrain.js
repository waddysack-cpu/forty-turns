// The ground of the 3D world: height field, materials, water, the old map that covers the unknown, shadow map, plants.
// Everything is computed on the graphics card from one small texture with a few bytes per tile, so a change costs next to nothing.
//
//   const world = FT.gl.terrain.create(g, { quality })
//   world.ready()                  true once the shaders are there (call it every frame while loading)
//   world.update({ state, seen, vis, me, colors })      call when the game changed; only differences are rebuilt
//   world.mark({ reach, targets, selected, hover, spots, worked, districts })   lists of tiles; they fade in and out by themselves
//   world.tick(dt, still)          eases fog and marks; true while something still moves. world.grow(ms) builds waiting plants for that long
//   world.standing                 the ground is there and its heights are known;  world.built: all plants stand too
//   world.height(x, z)             ground height anywhere (the sea bed under water); world.stand(tile) → y where things stand on a tile
//   world.things                   a scatter (see core): things.set(tile, 'layer', list) puts models on a tile; hidden tiles never draw
//   world.frame(f)                 uploads camera and light, binds the shared textures;  then world.shadow(f, extra), world.ground(f), world.props(f), world.water(f), world.clouds(f) (the map over the unknown)
//
// PRIVACY: an unexplored tile never reaches the graphics card (its code is 255 and every neighbour is computed as if it did not exist),
// and plants and things are only handed over for explored tiles.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const { clamp, lerp, rng, GLSL, M4, V } = GL;
  const Q3 = Math.sqrt(3), MARGIN = 5;
  const TERRAIN = { grass: 0, plains: 1, desert: 2, tundra: 3, snow: 4, water: 5, ocean: 6, mountain: 7 };
  const FEATURE = { hills: 1, forest: 2, jungle: 3, marsh: 4, oasis: 5, reef: 6, volcano: 7, geyser: 8, monolith: 9 };
  const isSea = t => t.t === 'water' || t.t === 'ocean';

  // ---------- shaders: making the land ----------
  GLSL.hex = `
const float Q3 = 1.7320508;
vec2 tileCenter(ivec2 t) { return vec2(Q3 * (float(t.x) + .5 * float(t.y & 1)), 1.5 * float(t.y)); }
ivec2 tileOf(vec2 p) {
  int r = int(floor(p.y / 1.5)); ivec2 best = ivec2(0); float bd = 1e9;
  for (int k = 0; k < 2; k++) { int y = r + k; int x = int(round(p.x / Q3 - .5 * float(y & 1))); vec2 d = p - tileCenter(ivec2(x, y)); float q = dot(d, d); if (q < bd) { bd = q; best = ivec2(x, y); } }
  return best;
}
ivec2 beside(ivec2 t, int k) { // east, north-east, north-west, west, south-west, south-east
  int o = t.y & 1;
  return t + (k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(o, -1) : k == 2 ? ivec2(o - 1, -1) : k == 3 ? ivec2(-1, 0) : k == 4 ? ivec2(o - 1, 1) : ivec2(o, 1));
}
vec2 sideDir(int k) { float a = -float(k) * 1.04719755; return vec2(cos(a), sin(a)); }`;

  const READ = `
uniform sampler2D uTiles; uniform ivec2 uSize;
ivec4 tileAt(ivec2 t) { if (t.x < 0 || t.y < 0 || t.x >= uSize.x || t.y >= uSize.y) return ivec4(255); return ivec4(texelFetch(uTiles, t, 0) * 255. + .5); }`;

  // Pass 1: soft shapes: height without detail, and the materials in two textures.
  const FIELD = `
#include <noise>
#include <hex>
${READ}
in vec2 vUv; uniform vec4 uBox; uniform ivec3 uLoop; // x0, z0, width, depth; loop lengths as uniforms, or the D3D compiler unrolls everything and needs seconds
layout(location=0) out vec4 oShape; layout(location=1) out vec4 oA; layout(location=2) out vec4 oB;
void main() {
  vec2 p = uBox.xy + vUv * uBox.zw;
  vec2 w = vec2(vnoise(p * 1.05 + 3.1), vnoise(p * 1.05 + 41.7)) - .5, w2 = vec2(vnoise(p * 3.3 + 7.7), vnoise(p * 3.3 + 91.)) - .5;
  vec2 q = p + w * .5 + w2 * .17, w3 = vec2(vnoise(p * 8.1 + 3.), vnoise(p * 8.1 + 77.)) - .5, qm = p + w * .7 + w2 * .42 + w3 * .22;
  ivec2 c = tileOf(p); float all = 0., land = 0., open = 0., openAll = 0., hills = 0., mount = 0., matAll = 0., wood = 0., peak = 0., wallAll = 0., volcano = 0., mAll = 0.;
  vec4 matA = vec4(0.); float matB = 0., low = 0., pond = 0., crater = 0.;
  for (int j = -uLoop.x; j <= uLoop.x; j++) for (int i = -uLoop.x; i <= uLoop.x; i++) {
    ivec2 t = c + ivec2(i, j); ivec4 v = tileAt(t); if (v.r == 255) continue;
    vec2 at = tileCenter(t), d = q - at; float d2 = dot(d, d), k = exp(-d2 * 2.7) + 1e-7; bool sea = v.r == 5 || v.r == 6;
    all += k; if (!sea) land += k; float ko = exp(-d2 * .8); openAll += ko; open += ko * (sea ? float(v.a) / 255. : 0.);
    vec2 e = p + w * .34 + w2 * .1 - at; float ke = exp(-dot(e, e) * 2.9) + 1e-7; mAll += ke;
    if (v.g == 1) hills += ke;
    if (v.r == 7 && v.g != 7) {
      mount += ke; vec2 s = (hash2(vec2(t) + 3.7) - .5) * .5; float r = length(p + w * .3 - at - s), hv = .82 + .42 * hash1(vec2(t) * 1.7 + 9.);
      vec2 a0 = p + w * .3 - at - s; float th = atan(a0.y, a0.x), ph = hash1(vec2(t) + 5.) * 6.28; r *= 1. + .2 * cos(th * 3. + ph) + .11 * cos(th * 5. - ph * 2. + w.x * 5.);
      peak = max(peak, hv * pow(max(0., 1. - r / 1.14), 1.32));
      for (int z = 0; z < uLoop.y; z++) { vec2 o = (hash2(vec2(t) * 1.3 + float(z) * 7.7) - .5) * 1.15; float q2 = length(p + w * .34 - at - o) * (1. + .16 * cos(th * 4. + ph)); peak = max(peak, (.46 + .24 * hash1(vec2(t) + float(z))) * pow(max(0., 1. - q2 / .72), 1.2)); }
      for (int n = 0; n < uLoop.z; n++) { ivec2 o = beside(t, n); if (tileAt(o).r != 7) continue; vec2 a = at + s, b = tileCenter(o) + (hash2(vec2(o) + 3.7) - .5) * .5, ab = b - a; float h = clamp(dot(p + w * .36 - a, ab) / dot(ab, ab), 0., 1.); peak = max(peak, (.68 - .2 * sin(h * 3.14159) + (vnoise(p * 2.6) - .5) * .3) * pow(max(0., 1. - distance(p + w * .5 + w2 * .2, a + ab * h) / .95), 1.25)); }
    }
    if (v.g == 7) { float r = length(p + w * .1 - at); volcano = max(volcano, 1. - smoothstep(.2, 1.02, r)); crater = max(crater, 1. - smoothstep(.1, .23, r)); mount += ke; }
    if (v.g == 4) low += ke;
    if (v.g == 5) { vec2 o = p + w2 * .12 - at - vec2(.34, .22); pond = max(pond, 1. - smoothstep(.16, .36, length(o * vec2(.8, 1.15)))); }
    vec2 dm = qm - at; float km = exp(-dot(dm, dm) * 3.9) + 1e-8;
    if (!sea && v.r != 7) { matAll += km; matA += km * vec4(equal(ivec4(v.r), ivec4(0, 1, 2, 3))); if (v.r == 4) matB += km; }
    if (v.g == 2) wood += ke * .5; if (v.g == 3) wood += ke;
  }
  if (all <= 0.) { oShape = vec4(-.5, 0., 0., 1.); oA = vec4(1., 0., 0., 0.); oB = vec4(0.); return; }
  land /= all; open /= openAll; hills /= mAll; mount /= mAll; low /= mAll; wood /= mAll;
  if (matAll > 0.) { matA /= matAll; matB /= matAll; } else matA.x = 1.; // (no arrays here: writing to one inside a loop makes the D3D compiler very slow)
  float s = (land - .5) * 2., n1 = fbm(p * 1.3 + 5., 4), n2 = fbm(p * 2.9, 3);
  float up = smoothstep(.02, .42, s), h;
  if (s > 0.) h = .115 * up + (n1 - .45) * .09 * up; else h = -.34 * smoothstep(0., 1., -s) - .6 * smoothstep(.05, .8, open) + (n1 - .5) * .1 * smoothstep(.0, .5, -s);
  float m = smoothstep(.12, .7, mount) * smoothstep(-.25, .2, s);
  // Hills: a few round humps, steep towards the sea. Desert gets dunes.
  float hw = smoothstep(.2, .85, hills) * smoothstep(.02, .3, s); float hump = vnoise(p * 1.9 + 31.) * .7 + vnoise(p * 3.7 + 7.) * .3; h += hw * (.05 + .4 * smoothstep(.2, .82, hump));
  float dune = matA.z * (1. - hw) * (1. - m) * up, dx = p.x * .55 + p.y * 1.25 + (vnoise(p * .8 + 60.) - .5) * 3.4; h += dune * .075 * pow(1. - abs(fract(dx) * 2. - 1.), 1.6) * smoothstep(.25, .6, vnoise(p * .9 + 11.));
  // Mountains: peaks joined by ridges. Detail follows in pass 2.
  h += m * (.05 + 1.62 * peak * (.74 + .52 * n1)) + m * .2 * n2 * (1. - volcano);
  h += volcano * (1.02 + .1 * n2) * (.35 + .65 * volcano) - crater * .34;
  h = mix(h, .028 + (n2 - .46) * .16 + (n1 - .5) * .05, smoothstep(.3, .75, low) * up);
  h = mix(h, -.17, pond);
  oShape = vec4(h, 0., 0., 1.);
  oA = matA; oB = vec4(matB, m, max(smoothstep(.2, .8, low), pond * .8), wood);
}`;

  // Pass 2: erosion. Small gullies run down the slopes, each octave follows the slope made by the ones before.
  const ERODE = `
#include <noise>
#include <hex>
${READ}
in vec2 vUv; uniform vec4 uBox; uniform sampler2D uShape, uB; uniform vec2 uTexel; out vec4 o;
vec3 gully(vec2 p, vec2 dir) {
  vec2 ip = floor(p), fp = fract(p); vec3 s = vec3(0.); float all = 0.;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) { vec2 c = vec2(i, j), q = fp - c + (hash2(ip + c) - .5) * .7; float w = exp(-dot(q, q) * 2.2), a = dot(q, dir); all += w; s += vec3(cos(a), -sin(a) * dir) * w; }
  return s / all;
}
void main() {
  vec2 p = uBox.xy + vUv * uBox.zw, e = uTexel * 2.; vec4 S = texture(uShape, vUv); float h = S.r, m = texture(uB, vUv).g;
  vec2 g = vec2(texture(uShape, vUv + vec2(e.x, 0)).r - texture(uShape, vUv - vec2(e.x, 0)).r, texture(uShape, vUv + vec2(0, e.y)).r - texture(uShape, vUv - vec2(0, e.y)).r) / (2. * e * uBox.zw);
  float steep = length(g), k = clamp(max(m, smoothstep(.22, .8, steep) * .42) * smoothstep(-.02, .1, h), 0., 1.);
  if (k > .01) {
    vec2 slope = g; float a = .1, f = 1.9, sum = 0.; vec2 dh = vec2(0.);
    for (int i = 0; i < OCTAVES; i++) {
      vec2 d = slope + dh * 1.1; d = vec2(-d.y, d.x); float l = length(d); d *= 5.6 / max(l, .55);
      vec3 v = gully(p * f + float(i) * 3.3, vec2(-d.y, d.x).yx * vec2(1., -1.)); sum += a * (v.x - .35) * min(1., l * 1.8); dh += a * f * v.yz * .55; f *= 1.95; a *= .5;
    }
    h += sum * k; h += (fbm(p * 6., 4) - .45) * .075 * k * k;
  }
  // Level ground where cities stand.
  ivec2 c = tileOf(p); for (int i = -1; i < 6; i++) { ivec2 t = i < 0 ? c : beside(c, i); ivec4 v = tileAt(t); if (v.r == 255 || v.b == 0) continue; float r = length(p - tileCenter(t)); h = mix(h, float(v.b) / 255., 1. - smoothstep(.5, .9, r)); }
  o = vec4(h, 0., 0., 1.);
}`;

  // Pass 3: normal, soft shade from the surroundings, and small hollows and edges.
  const NORMAL = `
in vec2 vUv; uniform vec4 uBox; uniform sampler2D uH; uniform vec2 uTexel; out vec4 o;
float H(vec2 d) { return textureLod(uH, vUv + d / uBox.zw, 0.).r; }
void main() {
  vec2 e = uTexel; float h = textureLod(uH, vUv, 0.).r, l = textureLod(uH, vUv - vec2(e.x, 0), 0.).r, r = textureLod(uH, vUv + vec2(e.x, 0), 0.).r, u = textureLod(uH, vUv - vec2(0, e.y), 0.).r, d = textureLod(uH, vUv + vec2(0, e.y), 0.).r;
  vec3 n = normalize(vec3((l - r) / (2. * e.x * uBox.z), 1., (u - d) / (2. * e.y * uBox.w)));
  float occ = 0., near = 0.;
  for (int i = 0; i < 12; i++) { float a = float(i) * .5236 + .2; vec2 k = vec2(cos(a), sin(a)); float top = 0.; for (int s = 1; s <= 5; s++) { float q = .05 * float(s * s) + .03; top = max(top, (H(k * q) - h - .012) / q); } occ += top / sqrt(1. + top * top); near += H(k * .055) - h; }
  o = vec4(n.xz * .5 + .5, clamp(1. - occ / 12. * 1.15, 0., 1.), clamp(.5 - near / 12. * 16., 0., 1.));
}`;

  // Fog of war: soft areas from the tile values (r explored, g in sight).
  const FOG = `
#include <noise>
#include <hex>
in vec2 vUv; uniform vec4 uBox; uniform sampler2D uSeen; uniform ivec2 uSize; out vec4 o;
void main() {
  vec2 p = uBox.xy + vUv * uBox.zw, q = p + (vec2(vnoise(p * 1.7), vnoise(p * 1.7 + 50.)) - .5) * .42; ivec2 c = tileOf(p); vec2 s = vec2(0.); float all = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { ivec2 t = c + ivec2(i, j); vec2 d = q - tileCenter(t); float k = exp(-dot(d, d) * 3.4); all += k; ivec2 u = clamp(t, ivec2(0), uSize - 1); vec2 v = texelFetch(uSeen, u, 0).rg; if (u != t) v.r = 0.; s += k * v; }
  o = vec4(s / all, 0., 1.);
}`;

  // Tiling detail: r tone, g b slope, a height. Layers: 0 grass, 1 dry grass, 2 sand, 3 rock, 4 snow, 5 earth and leaves, 6 water.
  const DETAIL = `
#include <noise>
float worley(vec2 p, float per) { vec2 i = floor(p), f = fract(p); float d = 9.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 c = vec2(x, y), q = c + hash2(mod(i + c, per)) - f; d = min(d, dot(q, q)); } return sqrt(d); }
float blades(vec2 p, float per) { float s = 0.; for (int k = 0; k < 3; k++) { vec2 i = floor(p), f = fract(p); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 c = vec2(x, y), r = hash2(mod(i + c, per) + float(k) * 13.); float a = (r.x - .5) * 2.4 + 1.57; vec2 q = f - c - r, d = vec2(cos(a), sin(a)); float u = dot(q, d), v = abs(dot(q, vec2(-d.y, d.x))); s = max(s, (1. - smoothstep(.0, .11, v)) * smoothstep(-.5, .45, u) * (1. - smoothstep(.4, .5, u)) * (.6 + .4 * r.y)); } p += 11.3; } return s; }
float H(vec2 u) {
#if LAYER == 0
   return blades(u * 46., 46.) * .34 + (1. - worley(u * 21., 21.)) * .2 + tfbm(u * 7., 7., 5) * .6;
#elif LAYER == 1
   return blades(u * 38., 38.) * .4 + tfbm(u * 6. + 3., 6., 6) * .65;
#elif LAYER == 2
   { float w = tfbm(u * 3., 3., 3); return (.5 + .5 * sin((u.y * 15. + w * 1.9 + tnoise(u * 5., 5.) * .5) * 6.2831853)) * .42 * smoothstep(.3, .6, w) + tfbm(u * 16., 16., 3) * .3 + w * .3; }
#elif LAYER == 3
   { vec2 q = u + (tfbm(u * 4., 4., 3) - .5) * .18; float s = 0., a = .5, f = 4.; for (int i = 0; i < 5; i++) { s += a * (1. - abs(tnoise(q * f + float(i) * 5., f) * 2. - 1.)); f *= 2.; a *= .55; } float c = worley(q * 7., 7.); return s * .75 + smoothstep(.05, .5, c) * .3 - .1; }
#elif LAYER == 4
   return tfbm(u * 3., 3., 3) * .7 + tfbm(u * 24., 24., 2) * .1;
#elif LAYER == 5
   return (1. - worley(u * 15., 15.)) * .45 + tfbm(u * 8., 8., 5) * .6;
#else
   { // crossing wave trains with sharp crests
    vec2 q = u + vec2(tnoise(u * 5., 5.), tnoise(u * 5. + 9., 5.)) * .05; float s = 0., a = 0.; for (int i = 0; i < 18; i++) { float f = 4. + float(i) * 1.7, t = (hash1(vec2(float(i), 3.)) - .5) * 2.5 + .6; vec2 k = round(vec2(cos(t), sin(t)) * f); float w = 1. - abs(sin((dot(q, k) + hash1(vec2(float(i), 8.))) * 3.14159265)); s += pow(w, 1.5) / f * (.5 + tnoise(u * 6. + float(i), 6.)); a += 1. / f; } return s / a; }
#endif
}
void main() {
  const int l = LAYER; float e = 1. / 512., h = H(vUv), x = H(vUv + vec2(e, 0.)), y = H(vUv + vec2(0., e));
  float k = l == 6 ? .055 : l == 4 ? .05 : l < 2 ? .012 : l == 3 ? .085 : .022; vec2 n = clamp(vec2(h - x, h - y) / e * k, -1., 1.);
  float tone = l == 3 ? h * .55 + tfbm(vUv * 3. + 8., 3., 5) * .5 : h * .6 + tfbm(vUv * 9. + 4., 9., 4) * .42;
  o = vec4(clamp(tone, 0., 1.), n * .5 + .5, clamp(h, 0., 1.));
}`;
  const NOISE = `
#include <noise>
void main() { o = vec4(tfbm(vUv * 6., 6., 6), tfbm(vUv * 9. + 20., 9., 6), tfbm(vUv * 14. + 40., 14., 5), tfbm(vUv * 24. + 60., 24., 4)); o = clamp((o - .5) * 1.5 + .5, 0., 1.); }`;

  // ---------- shaders: what is drawn on the ground and on the water ----------
  // Borders, grid, selection and so on. Returns paint (rgb) and how much of it covers the ground (a).
  GLSL.paper = 'const vec3 PAPER = vec3(1.02, .74, .42);'; // parchment in the light of the scene
  GLSL.marks = `
#include <hex>
uniform sampler2D uMarkA, uMarkB; uniform vec4 uMain[3], uAccent[3]; uniform vec4 uGrid; // strength, pulse 0..1, border strength
float band(float d, float a, float b, float w) { return smoothstep(a - w, a + w, d) * (1. - smoothstep(b - w, b + w, d)); }
void over(inout vec4 c, vec3 k, float a) { c.rgb = mix(c.rgb, k, a); c.a = c.a + a * (1. - c.a); }
vec4 markAt(sampler2D s, ivec2 t) { if (t.x < 0 || t.y < 0 || t.x >= textureSize(s, 0).x || t.y >= textureSize(s, 0).y) return vec4(0.); return texelFetch(s, t, 0); }
vec4 marks(vec2 p, float known, float lean) { // lean = how level the ground is: on a slope the ribbons keep their width
  ivec2 t = tileOf(p); vec2 d = p - tileCenter(t); float w = max(length(vec2(dFdx(p.x), dFdy(p.x))), length(vec2(dFdx(p.y), dFdy(p.y)))) * .75;
  w = clamp(w, .004, .05); vec4 c = vec4(0.), A = markAt(uMarkA, t), B = markAt(uMarkB, t); float edge = 9., own = 9., rim = 9.; int me = int(A.r * 255. + .5);
  for (int k = 0; k < 6; k++) {
    vec2 n = sideDir(k); float a = .8660254 - dot(d, n), b = abs(dot(d, vec2(-n.y, n.x))); edge = min(edge, a); if (me == 0 && A.g < .01) continue;
    vec4 N = markAt(uMarkA, beside(t, k)); float q = length(vec2(a, max(b - .5, 0.)));
    if (me > 0 && int(N.r * 255. + .5) != me) own = min(own, q); if (A.g > .01 && N.g < .01) rim = min(rim, q);
  }
  float r = length(d);
  over(c, vec3(.02, .018, .012), (1. - smoothstep(.0, .012 + w, edge)) * uGrid.x * known);
  if (me > 0) {
    vec3 k = uMain[me - 1].rgb, l = uAccent[me - 1].rgb; float flatter = smoothstep(.5, .9, lean), s = uGrid.z * mix(.85, 1., flatter); own /= (1. + uEye.w * .7) * lean * mix(.68, 1., flatter); // on a mountain only a thin line: the rock must stay visible
    over(c, k * .7, (.06 + .42 * (1. - smoothstep(.0, .5, own)) * (1. - smoothstep(.0, .5, own))) * s * mix(.25, 1., flatter));
    over(c, k * .62, band(own, .0, .088, w) * .95 * s); over(c, l * .7, band(own, .088, .118, w) * .95 * s);
  }
  if (A.g > .01) { over(c, vec3(1., .93, .68), A.g * (.2 + .2 * (1. - smoothstep(.0, .55, rim)))); over(c, vec3(1., .95, .75), A.g * (1. - smoothstep(.0, .02 + w, edge)) * .55); over(c, vec3(1.5, 1.4, 1.05), A.g * (1. - smoothstep(.02, .06 + w, rim))); }
  if (B.b > .01) { over(c, vec3(.95, .85, .5), B.b * .12); over(c, vec3(1., .85, .4), B.b * band(edge, .05, .085, w) * .8); }
  if (B.a > .01) { over(c, vec3(.25, .55, .9), B.a * .25); over(c, vec3(.75, .92, 1.1), B.a * band(edge, .04, .1, w) * .95); }
  if (B.g > .01) { over(c, vec3(.16, .42, .1), B.g * .18); over(c, vec3(.2, .5, .1), B.g * band(edge, .05, .11, w) * .95); }
  if (A.b > .01) { float s = .88 + .12 * uGrid.y; over(c, vec3(.42, .012, .006), A.b * (.32 + .1 * uGrid.y)); over(c, vec3(.5, .016, .008) * s, A.b * band(edge, .03, .12, w)); over(c, vec3(1., .8, .6), A.b * band(edge, .12, .145, w) * .9); }
  if (B.r > .01) over(c, vec3(1.2, 1.15, .95), B.r * band(edge, .03, .07, w) * .85);
  if (A.a > .01) { float a = atan(d.y, d.x) * 12. / 6.2831853 + uTime.x * .55; over(c, vec3(.04, .03, .02), A.a * band(r, .58, .745, w) * .75); over(c, vec3(1.9, 1.75, 1.2), A.a * band(r, .615, .71, w) * (.55 + .45 * smoothstep(.3, .36, abs(fract(a) - .5)))); }
  c.rgb *= 2.3; return c; // these colours are light, not paint: the scene is that bright
}`;

  const GROUND_VS = `
#include <world>
layout(location=0) in vec3 aGrid; layout(location=5) in vec4 iChunk; out vec3 vP; // aGrid.z = 1 on the skirt; high land sinks into the map at the edge of the known world
void main() { vec2 xz = iChunk.xy + aGrid.xy * iChunk.z; float h = groundY(xz); h = mix(min(h, .1), h, smoothstep(.3, .8, seenAt(xz).x)); vP = vec3(xz.x, h - aGrid.z * .35, xz.y); gl_Position = uVP * vec4(vP, 1.); }`;
  const GROUND_SHADOW_VS = `
#include <frame>
uniform sampler2D uHeight; layout(location=0) in vec3 aGrid; layout(location=5) in vec4 iChunk;
void main() { vec2 xz = iChunk.xy + aGrid.xy * iChunk.z; gl_Position = uShadowVP * vec4(xz.x, textureLod(uHeight, (xz - uArea.xy) * uArea.zw, 0.).r - aGrid.z * .35, xz.y, 1.); }`;

  const GROUND_FS = `
#include <world>
#include <paper>
#include <marks>
in vec3 vP; out vec4 o; uniform sampler2D uField0, uField1, uNormals; uniform sampler2DArray uDetail;
vec3 srgb(float r, float g, float b) { return pow(vec3(r, g, b) / 255., vec3(2.2)); }
void main() {
  vec2 xz = vP.xz, uv = (xz - uArea.xy) * uArea.zw, fog = seenAt(xz);
  if (fog.x < .2) discard; // the map lies there
  vec4 A = texture(uField0, uv), B = texture(uField1, uv), N = texture(uNormals, uv), big = texture(uNoise, xz * .043), mid = texture(uNoise, xz * .19 + .3);
  vec3 n; n.xz = N.xy * 2. - 1.; n.y = sqrt(max(.02, 1. - dot(n.xz, n.xz)));
  float y = vP.y, steep = 1. - n.y, hollow = N.a - .5;
  vec3 dpx = dFdx(vP), dpy = dFdy(vP); vec2 k = xz * .74, gx = dpx.xz * .74, gy = dpy.xz * .74; float close = 1. - smoothstep(.003, .02, max(length(gx), length(gy)));
  vec2 k2 = mat2(.8, .6, -.6, .8) * xz * .4 + .37, g2x = mat2(.8, .6, -.6, .8) * dpx.xz * .4, g2y = mat2(.8, .6, -.6, .8) * dpy.xz * .4;
  vec4 T6 = textureGrad(uDetail, vec3(xz * 1.1, 3.), gx * 1.5, gy * 1.5);
  // how much of what
  float stone = smoothstep(.4, .54, steep + B.g * .3 * smoothstep(.1, .5, y) + (mid.r - .5) * .26 + hollow * .3);
  float line = 1.02 - A.a * .26 - B.r * .62 + A.b * .25, cap = B.g * smoothstep(line - .05, line + .07, y + (mid.g - .5) * .3 + hollow * .42 + (T6.a - .5) * .3) * smoothstep(.3, .52, n.y + (mid.b - .5) * .2 + max(0., y - line) * .5);
  float sand = (1. - smoothstep(.03, .088, y + (mid.r - .5) * .05)) * (1. - B.b) * (1. - B.r * .6); // beach and sea bed
  float dry = (1. - sand) * (1. - stone), bare = 1. - cap, W[7] = float[7](A.r * dry * bare, A.g * dry * bare, (A.b * dry + sand * (1. - stone)) * bare, A.a * .9 * dry * bare, max(B.r * dry, cap * 1.6), (B.a * .75 + B.b * .5) * dry * bare, stone * bare);
  // colours: two per material, mixed by wide noise, so that no field looks like the next
  float v = clamp(big.r * 1.1 + (mid.g - .5) * .55, 0., 1.), v2 = clamp(big.g + (mid.r - .5) * .5, 0., 1.);
  vec3 C0 = mix(srgb(66., 92., 46.), srgb(122., 130., 68.), v); C0 = mix(C0, srgb(76., 110., 56.), v2 * .7);
  vec3 C1 = mix(srgb(140., 126., 68.), srgb(182., 164., 98.), v); C1 = mix(C1, srgb(116., 124., 62.), smoothstep(.35, .75, v2) * .8); // dry grass, never to be taken for desert
  vec3 C2 = mix(srgb(206., 170., 118.), srgb(224., 194., 146.), v); C2 = mix(C2, srgb(192., 136., 88.), smoothstep(.45, .85, v2) * .6 * A.b);
  vec3 C3 = mix(srgb(126., 118., 84.), srgb(156., 150., 112.), v); C3 = mix(C3, srgb(206., 210., 206.), smoothstep(.6, .72, v2 + (T6.r - .5) * .5) * .8);
  vec3 C4 = mix(srgb(206., 224., 246.), srgb(232., 243., 255.), v); // cooler than it looks: the sun is yellow
  vec3 C5 = mix(srgb(70., 72., 34.), srgb(104., 90., 48.), v2); C5 = mix(C5, srgb(40., 82., 34.), smoothstep(.55, 1., B.a) * .8); C5 = mix(C5, srgb(78., 92., 44.), B.b * .8);
  vec3 C6 = mix(srgb(104., 96., 88.), srgb(142., 132., 118.), v); C6 = mix(C6, mix(srgb(168., 98., 62.), srgb(202., 140., 92.), v), A.b * .85); C6 = mix(C6, srgb(120., 122., 128.), (A.a + B.r) * .6);
  // Every material looks up its own texture at two sizes; where two meet, the higher grains win (weights times height, squared).
  vec3 alb = vec3(0.), bump = vec3(0.), crag = vec3(0.); float top = 1e-5, snowy = 0.;
#define LAYER(i, tile, col, lo, hi, rise) if (W[i] > .02) { vec4 a = textureGrad(uDetail, vec3(k, tile), gx, gy), b = textureGrad(uDetail, vec3(k2, tile), g2x, g2y); vec4 t = mix(b, a, .35 + .35 * close); float q = W[i] * (.25 + t.a); q *= q; top += q; \
    alb += col * mix(lo, hi, t.r) * q; vec2 g = (b.gb - .5) * .6 * (1. - .6 * close) + (a.gb - .5) * close * .8; bump += vec3(g.x, 0., g.y) * rise * q; }
  LAYER(0, 0., C0, .5, 1.42, .55) LAYER(1, 1., C1, .5, 1.42, .6) LAYER(2, 2., C2, .72, 1.2, .9) LAYER(3, 1., C3, .5, 1.42, .9) LAYER(5, 5., C5, .5, 1.42, .9)
  if (W[4] > .02) { vec4 a = textureGrad(uDetail, vec3(k2, 4.), g2x, g2y); float q = W[4] * (.25 + a.a); q *= q; top += q; snowy = q; alb += C4 * mix(.9, 1.06, a.r) * q; bump += vec3(a.g - .5, 0., a.b - .5) * .7 * q; }
  if (stone > .02) { // rock is seen from the side: the texture is wrapped round it
    vec2 kx = vP.zy * .62, kz = vP.xy * .62; vec3 dx = dpx * .62, dy = dpy * .62, q3 = n * n; q3.y *= .6; q3 /= q3.x + q3.y + q3.z;
    vec4 X = mix(textureGrad(uDetail, vec3(kx * .3 + .4, 3.), dx.zy * .3, dy.zy * .3), textureGrad(uDetail, vec3(kx, 3.), dx.zy, dy.zy), .5), Z = mix(textureGrad(uDetail, vec3(kz * .3 + .4, 3.), dx.xy * .3, dy.xy * .3), textureGrad(uDetail, vec3(kz, 3.), dx.xy, dy.xy), .5);
    vec4 t = T6 * q3.y + X * q3.x + Z * q3.z; crag = (q3.x * vec3(0., X.b - .5, X.g - .5) + q3.z * vec3(Z.g - .5, Z.b - .5, 0.) + q3.y * vec3(T6.g - .5, 0., T6.b - .5)) * stone;
    float q = W[6] * (.25 + t.a); q *= q; top += q; alb += C6 * mix(.3, 1.66, t.r) * q; bump += crag * 2.6 * q;
  }
  alb /= top; bump /= top; float cw = snowy / top;
  alb *= mix(1., clamp(1. + hollow * 1.7, .5, 1.6), .3 + .6 * stone); float bed = fract(y * 5. + (mid.r - .5) * 2.4 + xz.x * .35 + big.g * 2.); alb *= 1. - stone * (1. - cap) * .13 * smoothstep(.3, .5, bed) * (1. - smoothstep(.8, 1., bed)); // light edges, dark cracks
  float wet = (1. - smoothstep(.0, .022, y + (mid.g - .5) * .012)) * step(-.02, y) + B.b * (1. - smoothstep(.0, .05, y)); alb *= 1. - .42 * clamp(wet, 0., 1.);
  vec3 nn = normalize(n + bump * 1.25 + crag * cap * .9);
  float sun = y < -.03 ? cloudShade(xz) : min(sunShadow(vP, n), 1.) * cloudShade(xz), ao = N.b * mix(1., .78, B.a) * (1. + hollow * .5);
  vec3 c = shade(alb, nn, vP, mix(.93, .62, max(cw, wet * .8)), 0., ao, sun);
  c += alb * vec3(.25, .42, .7) * cw * .12; // snow glows a little blue in the shade
  vec2 soft = textureLod(uNormals, uv, 3.).xy * 2. - 1.; vec4 m = marks(xz, fog.x * step(-.02, y), sqrt(max(.09, 1. - dot(soft, soft))) * mix(1., .8, B.g * smoothstep(.12, .35, y))); /* the slope without its small gullies, or the ribbons fray */ if (y > -.01) c = mix(c, m.rgb * (.55 + .45 * sun), m.a);
  c = veil(c, vP, fog.y); c = mix(c, dot(c, vec3(.3, .55, .15)) * vec3(1.25, .98, .66), .7 * (1. - smoothstep(.45, .8, fog.x))); // the edge is still half a drawing
  o = vec4(mix(PAPER * .3, c, smoothstep(.2, .62, fog.x)), 1.);
}`;

  const WATER_VS = `
#include <frame>
uniform vec4 uBox; out vec3 vP; void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); vP = vec3(uBox.x + p.x * uBox.z, 0., uBox.y + p.y * uBox.w); gl_Position = uVP * vec4(vP, 1.); }`;
  const WATER_FS = `
#include <world>
#include <paper>
#include <marks>
in vec3 vP; out vec4 o; uniform sampler2DArray uDetail; uniform sampler2D uField1;
void main() {
  vec2 xz = vP.xz, fog = seenAt(xz); float bed = groundY(xz), d = -bed; if (fog.x < .2 || d < -.004) discard;
  float t = uTime.x * (1. - uTime.w * .9), look = length(uEye.xyz - vP), blur = .8 + .8 * smoothstep(7., 26., look); // a little softer than sharp: crests thinner than a pixel look like scratches
  vec2 a = texture(uDetail, vec3(xz * .33 + t * vec2(.011, .006), 6.), blur).gb - .5, b = texture(uDetail, vec3(mat2(.6, .8, -.8, .6) * xz * .81 - t * vec2(.014, .009), 6.), blur).gb - .5, e = texture(uDetail, vec3(mat2(.3, -.95, .95, .3) * xz * .12 + t * vec2(.004, -.006), 6.)).gb - .5;
  float calm = smoothstep(.0, .25, d); vec2 s = (a * .42 + b * .5 + e * .3) * (.25 + .75 * calm); s *= mix(1., .4, smoothstep(9., 30., look)); /* far waves are smaller than a pixel: without this the sea looks like felt */
  vec3 n = normalize(vec3(s.x, 1.9, s.y)), v = (uEye.xyz - vP) / look;
  vec2 big = texture(uNoise, xz * .05 + t * .0008).rg; float fine = texture(uNoise, xz * .43 - t * vec2(.006, .004)).b, foamTex = texture(uNoise, xz * 1.1 + t * vec2(.01, .013) + s * .2).r;
  float deep = 1. - exp(-max(d - .05, 0.) * 3.4); vec3 body = mix(vec3(.03, .47, .43), vec3(.004, .2, .3), smoothstep(.0, .55, deep)); body = mix(body, vec3(.002, .058, .145), smoothstep(.5, .98, deep)); body *= .82 + .4 * big.r;
  float reef = texture(uField1, (xz - uArea.xy) * uArea.zw).g;
  float sun = sunShadow(vP, vec3(0., 1., 0.)) * cloudShade(xz), net = pow(1. - abs(fine * 2. - 1.), 5.) * exp(-d * 6.);
  vec3 c = body * (skyLight(n) * .75 + uSunCol.rgb * (.3 * sun + .06) * clamp(1. + s.x * 1.1 + s.y * .5, .6, 1.5)) + net * vec3(.35, .5, .42) * sun * .35;
  float cover = 1. - exp(-d * 9.); cover *= mix(.95, 1., smoothstep(.12, .35, d)); // deep water hides the bright bed completely, or the sea turns grey
  float fres = .02 + .98 * pow(1. - clamp(dot(n, v), 0., 1.), 5.); vec3 r = reflect(-v, normalize(vec3(s.x * .7, 1.9, s.y * .7))); r.y = abs(r.y); vec3 sky = skyMirror(r);
  c = mix(c, sky, fres * .85); vec3 h = normalize(v + uSun.xyz), ng = normalize(vec3(s.x * 1.5, 1.9, s.y * 1.5)); float nh = max(dot(ng, h), 0.), rare = 1. - .95 * smoothstep(.01, .4, pow(max(h.y, 0.), 34.)); // where the whole sea mirrors the sun only a few waves may flash, or it turns into white noise
  c += uSunCol.rgb * sun * (pow(nh, 420.) * .4 * rare * mix(1., .35, smoothstep(.1, .6, uEye.w)) + pow(nh, 60.) * .07 + pow(nh, 14.) * .035 * (1. - rare)) * (.25 + .75 * fog.y);
  vec3 g = normalize(v + normalize(vec3(-.5, .62, -.6))); float gl = max(dot(normalize(vec3(s.x * 1.9, 1.9, s.y * 1.9)), g), 0.); c += uSunCol.rgb * sun * (pow(gl, 420.) * .3 * (1. - .9 * smoothstep(.02, .5, pow(max(g.y, 0.), 34.))) * (1. - smoothstep(.15, .6, uEye.w)) + pow(gl, 26.) * .08) * calm * (.3 + .7 * fog.y); // glitter: as if the sun stood in front of the camera
  // foam: a wash that runs up the beach and lines that follow it
  float pulse = sin(t * .7 + big.r * 14.) * .5 + .5, wash = 1. - smoothstep(.004 + .02 * pulse, .024 + .03 * pulse, d + (foamTex - .5) * .03);
  float lines = smoothstep(.55, .95, sin(d * 105. + t * 1.05 + big.g * 9.)) * (1. - smoothstep(.03, .13, d)) * smoothstep(.36, .62, foamTex); float foam = clamp(wash * (.45 + .75 * foamTex) + lines * .55, 0., 1.);
  float crest = smoothstep(.8, 1., a.x * 1.2 + b.x + .5 + (big.g - .5) * .5) * smoothstep(.5, .75, fine); foam += crest * .45 * smoothstep(.3, .8, d) * (1. - smoothstep(.0, .3, uEye.w)) * fog.y * (1. - smoothstep(14., 26., look)); // small white caps, only from near
  c = mix(c, vec3(.92, .96, .95) * (skyLight(vec3(0., 1., 0.)) * .7 + uSunCol.rgb * .28 * sun), foam * .9); cover = max(cover, foam * .85);
  cover = max(cover, fres * .6) * smoothstep(-.004, .012, d);
  vec4 m = marks(xz, fog.x * .8, 1.); c = mix(c, m.rgb * (.6 + .4 * sun), m.a); cover = max(cover, m.a);
  c = veil(c, vP, fog.y) + (1. - fog.y) * vec3(.022, .036, .05) * deep; // unwatched deep sea is dim, not black
  c = mix(c, dot(c, vec3(.3, .55, .15)) * vec3(1.25, .98, .66), .6 * (1. - smoothstep(.45, .8, fog.x)));
  o = vec4(mix(PAPER * .4, c, smoothstep(.1, .45, fog.x)), cover);
}`;

  // The unknown: an old map. The living world lies in a sheet of parchment on a wooden table, like the fog of war of Civilization 6.
  // Nothing on it says anything about the land below: only the hex grid, the frame of the map and compass roses at fixed places.
  const PAPER_VS = `
#include <frame>
uniform vec4 uMap; out vec3 vP; const float R = 90.;
void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); vP = vec3(mix(uMap.x - R, uMap.x + uMap.z + R, p.x), .13, mix(uMap.y - R, uMap.y + uMap.w + R, p.y)); gl_Position = uVP * vec4(vP, 1.); }`;
  const PAPER_FS = `
#include <world>
#include <hex>
#include <paper>
in vec3 vP; out vec4 o; uniform vec4 uMap; uniform float uDrift, uGridOn;
float ink(float d, float w, float px) { return (1. - smoothstep(w - px, w + px, d)) * min(1., w / px); }
float rose(vec2 d, float R, float px) { // a compass: eight points, one half of each filled, two rings with marks
  float r = length(d), s = 0.; if (r > R * 9.) return 0.; float a = atan(d.y, d.x), q = abs(fract(a / 6.2831853 * 32.) - .5) / 32. * 6.2831853;
  float ray = abs(mod(a + .19634954, .39269908) - .19634954); s = ink(r * sin(ray), .009, px) * .5 * (1. - smoothstep(R * 2., R * 9., r)) * step(R * 1.2, r);
  if (r > R * 1.25) return s;
  for (int k = 0; k < 2; k++) { float L = k == 0 ? R * .66 : R, h = float(1 - k) * .78539816, b = mod(a + h + .78539816, 1.5707963) - .78539816; vec2 e = vec2(cos(b), sin(b)) * r; float y0 = .2 * L, w = e.x < y0 ? e.x : y0 * max(0., L - e.x) / (L - y0), v = w - abs(e.y); if (v > -px) { s *= (1. - smoothstep(-px, 0., v)); s = max(s, max(ink(abs(v), .012, px), e.y > 0. ? smoothstep(0., px, v) * .85 : 0.)); } }
  s = max(s, ink(abs(r - R * .8), .01, px) * step(s, .01)); s = max(s, ink(abs(r - R * 1.1), .012, px)); s = max(s, ink(abs(r - R * 1.2), .02, px)); s = max(s, step(R * 1.1, r) * step(r, R * 1.2) * ink(abs(q - .098) * r, .012, px)); return s;
}
void main() {
  vec2 p = vP.xz; float e = seenAt(p).x, px = max(length(vec2(dFdx(p.x), dFdy(p.x))), length(vec2(dFdx(p.y), dFdy(p.y)))) * .7;
  vec4 n1 = texture(uNoise, p * .031 + .1), n2 = texture(uNoise, p * .17), n3 = texture(uNoise, p * 1.1 + uDrift * .0009), n4 = texture(uNoise, p * vec2(.9, 3.1));
  float cut = e + (n3.r - .5) * .26 + (n2.g - .5) * .2; if (cut > .62) discard;
  vec2 mid = uMap.xy + uMap.zw * .5, q = abs(p - mid) - uMap.zw * .5; float out1 = length(max(q, 0.)) + min(max(q.x, q.y), 0.); // distance to the edge of the map, positive outside
  float torn = out1 + (n2.r - .5) * .22 + (n3.g - .5) * .1, sheet = 1. - smoothstep(2.3, 2.3 + px + .015, torn);
  vec3 c = vec3(0.);
  if (sheet > 0.) {
    c = PAPER * (.72 + .42 * n1.r + .22 * (n2.b - .5) + .16 * (n4.a - .5) + .1 * (n3.b - .5)); float old = smoothstep(.5, .86, n1.g + (n2.r - .5) * .35); c *= mix(vec3(1.), vec3(.86, .76, .6), old * .6); // stains
    c *= mix(vec3(1.), vec3(.62, .46, .3), smoothstep(1.1, 2.35, torn) * .75); // darker towards the torn edge
    vec2 f = abs(fract((p - mid) / vec2(uMap.z * .25, uMap.w * .5) + .5) - .5) * vec2(uMap.z * .25, uMap.w * .5); float fold = exp(-min(f.x, f.y) * 9.); c *= 1. - .13 * fold; c += PAPER * .1 * exp(-abs(min(f.x, f.y) - .16) * 14.); // it was folded once
    float s = 0., l; if (out1 < -.02) { ivec2 t = tileOf(p); vec2 d = p - tileCenter(t); float g = 9.; for (int k = 0; k < 3; k++) g = min(g, .8660254 - abs(dot(d, sideDir(k)))); s = ink(g, .008, px) * (.2 + uGridOn * .6) * (1. - smoothstep(.0, .02, px - .012)); } // the grid, so that tiles can be counted
    s = max(s, ink(abs(out1 - .16), .016, px)); s = max(s, ink(abs(out1 - .5), .034, px)); vec2 m = p - mid; l = q.x > q.y ? m.y : m.x; s = max(s, step(.16, out1) * step(out1, .5) * step(.5, fract(l * .5)) * .62);
    float R = clamp(uMap.w * .1, 2.1, 3.4); for (int k = 0; k < 3; k++) { vec2 at = uMap.xy + uMap.zw * (k == 0 ? vec2(.14, .8) : k == 1 ? vec2(.86, .24) : vec2(.47, .5)); if (out1 < .16) s = max(s, rose(p - at, k == 2 ? R * .7 : R, px) * (k == 2 ? .6 : .8)); }
    c = mix(c, vec3(.17, .085, .035), clamp(s, 0., 1.) * (.55 + .3 * n2.a));
    c *= 1. - .62 * smoothstep(.2, .56, cut); // burnt where the real world begins
  }
  if (sheet < 1.) { // the table
    float board = p.y / 2.6 + 50., id = floor(board), x = p.x + id * 7.3; vec2 ex = dFdx(p), ey = dFdy(p); vec4 w1 = textureGrad(uNoise, vec2(x * .035, p.y * .5), ex * vec2(.035, .5), ey * vec2(.035, .5)), w2 = textureGrad(uNoise, vec2(x * .11, p.y * 2.3), ex * vec2(.11, 2.3), ey * vec2(.11, 2.3)); float seam = ink(abs(fract(board) - .5 - sign(fract(board) - .5) * .5) * 2.6, .025, px);
    vec3 w = mix(vec3(.13, .062, .03), vec3(.34, .175, .085), clamp(w1.r * .8 + (w2.g - .5) * .75 + .12 * sin(id * 2.4), 0., 1.)); w *= 1. - .75 * seam; w *= 1. - .7 * exp(-max(0., torn - 2.3) * 2.2); c = mix(w, c, sheet); // the sheet throws a shadow
    c *= mix(1., .35, smoothstep(6., 34., out1));
  }
  c *= .9 + .1 * cloudShade(p); o = vec4(c, 1. - smoothstep(.5, .6, cut));
}`;

  // Everything made of triangles: trees, rocks, houses, units. Programs can be made with their own motion, see GL.modelProgram.
  const MODEL_VS = motion => `
#include <world>
#include <model>
${motion || ''}
out vec3 vP; out vec3 vN; out vec3 vC; out vec4 vM; out vec2 vS;
void main() {
  vec3 p, n; placeVertex(p, n); vP = p; vN = n; vec3 c = aCol.rgb; float team = aCol.a;
  c *= mix(vec3(1.), team > .75 ? iMain.rgb : iAccent.rgb, step(.25, team)); vC = pow(c * iTint.rgb, vec3(2.2)) * (team > .25 ? .72 : 1.); vM = vec4(aFx.rgb, iTurn.w); vS = vec2(iAct.w, iTint.a);
  gl_Position = uVP * vec4(p, 1.);
}`;
  const MODEL_FS = `
#include <world>
in vec3 vP; in vec3 vN; in vec3 vC; in vec4 vM; in vec2 vS; out vec4 o;
void main() {
  if (vM.a < .99) { float k = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); if (k > vM.a) discard; }
  vec2 fog = seenAt(vP.xz); vec3 n = normalize(vN), v = normalize(uEye.xyz - vP); if (!gl_FrontFacing) n = -n;
  float sun = sunShadow(vP, n) * cloudShade(vP.xz); vec3 alb = mix(vC, vec3(.02, .017, .015), vS.y * .8);
  if (vM.r > .8) { vec3 w = abs(n); vec2 q = w.y > .6 ? vP.xz : w.x > w.z ? vP.zy : vP.xy; alb *= .8 + .4 * texture(uNoise, q * 1.9).b * (.5 + texture(uNoise, q * 7.3).g); } // grain: stone, plaster, straw and earth are never one flat colour
  float leaf = vM.b < .01 && vM.r > .9 ? .09 : 0.; // leaves let light through
  alb *= mix(vec3(1.), vec3(.74, .84, .9), smoothstep(1., 1.5, vC.g / (max(vC.r, vC.b * 1.6) + .002))); // a deeper green than paint
  vec3 c = shade(alb, n, vP, vM.r, vM.g, 1., sun) + alb * uSunCol.rgb * leaf * sun * max(0., dot(-v, uSun.xyz) * .5 + .5);
  c += alb * vM.b * 7.; c = mix(c, vec3(2.2, 2., 1.7), vS.x); o = vec4(veil(c, vP, fog.y), 1.);
}`;
  const MODEL_SHADOW_VS = motion => `
#include <frame>
uniform sampler2D uHeight; float groundY(vec2 xz) { return textureLod(uHeight, (xz - uArea.xy) * uArea.zw, 0.).r; }
#include <model>
${motion || ''}
out float vFade; void main() { vec3 p, n; placeVertex(p, n); vFade = iTurn.w; gl_Position = uShadowVP * vec4(p, 1.); }`;
  const SHADOW_FS = 'in float vFade; void main() { if (vFade < .5) discard; }';
  const EMPTY_FS = 'void main() {}';
  // motion: GLSL that defines  void motion(inout vec3 p, inout vec3 n)  in model space; without it the groups of SPEC-3D move.
  GL.modelProgram = (g, name = 'model', motion) => ({ main: g.program(name, MODEL_VS(motion), MODEL_FS, motion ? { OWN_MOTION: 1 } : {}), shadow: g.program(name + ' shadow', MODEL_SHADOW_VS(motion), SHADOW_FS, motion ? { OWN_MOTION: 1 } : {}) });

  // ---------- plants ----------
  const pickFrom = (list, r) => { let s = 0; for (const e of list) s += e[2]; let x = r * s; for (const e of list) { x -= e[2]; if (x <= 0) return e; } return list[0]; };
  // Every plant and stone of one tile. Deterministic, looks only at this tile. Keeps the middle open for a unit.
  function plantsOf(t, i, c, density, taken) {
    const r = rng(i * 2654435761 + 17), out = [], spots = [], inHex = (x, z, m = 0.8) => Math.abs(x) < m * 0.866 && Math.abs(z) < m && Math.abs(z) * 0.5 + Math.abs(x) * 0.866 < m * 0.866;
    const put = (name, opts, x, z, size, o) => { const e = { m: name + (opts ? ':' + Object.entries(opts).map(k => k.join('')).join() : ''), name, opts, x: c.x + x, z: c.y + z, scale: size, yaw: r() * 6.28, ...o }; out.push(e); return e; };
    const scatter = (n, min, gap, hole, fn, m = 0.84) => { for (let k = 0, tries = 0; k < n && tries < n * 14; tries++) { const x = (r() * 2 - 1) * 0.86, z = r() * 2 - 1; if (!inHex(x, z, m) || Math.hypot(x, z) < hole || spots.some(s => Math.hypot(s[0] - x, s[1] - z) < Math.max(gap, s[2] || 0))) continue; spots.push([x, z, min]); fn(x, z, k); k++; } };
    const F = GL.models.FOREST, sea = isSea(t);
    if (taken) return out;
    if (t.f === 'forest' || t.f === 'jungle') {
      const list = F[t.f === 'jungle' ? 'jungle' : t.t] || F.grass;
      scatter(Math.round((t.f === 'jungle' ? 30 : 27) * density), 0, 0.17, 0.3, (x, z) => { const e = pickFrom(list, r()); put(e[0], e[1], x, z, 0.82 + r() * 0.5); }, 0.96);
      if (t.f === 'jungle') scatter(9 * density, 0, 0.12, 0.28, (x, z) => put(r() < 0.5 ? 'fern' : 'bush', r() < 0.5 ? null : null, x, z, 1.1 + r() * 0.6));
    } else if (t.f === 'marsh') scatter(20 * density, 0, 0.13, 0.25, (x, z) => r() < 0.75 ? put('reeds', { v: r() < 0.5 ? 0 : 1 }, x, z, 0.9 + r() * 0.6) : put('bush', { v: 0, kind: 'green' }, x, z, 0.8 + r() * 0.4));
    else if (t.f === 'oasis') { for (let k = 0; k < 9; k++) { const a = k / 9 * 6.28 + r(), q = 0.34 + r() * 0.13; const x = 0.34 + Math.cos(a) * q * 1.15, z = 0.22 + Math.sin(a) * q * 0.85; if (Math.hypot(x, z) > 0.24 && inHex(x, z, 0.98)) put('palm', { v: k % 3 }, x, z, 0.8 + r() * 0.35); } scatter(10, 0, 0.1, 0.25, (x, z) => put(r() < 0.5 ? 'reeds' : 'bush', { v: 0 }, x * 0.5 + 0.26, z * 0.5 + 0.16, 0.8)); }
    else if (t.t === 'mountain') { /* bare */ }
    else if (!sea) {
      const hill = t.f === 'hills', list = F[t.t] || F.grass, n = { grass: hill ? 5 : 4, plains: 3, desert: 1, tundra: hill ? 6 : 4, snow: 3 }[t.t] || 0;
      if (r() < 0.8) { const a = r() * 6.28, q = 0.5 + r() * 0.22, gx = Math.cos(a) * q, gz = Math.sin(a) * q; for (let k = 0; k < Math.round(n * density * (0.5 + r())); k++) { const x = gx + (r() - 0.5) * 0.42, z = gz + (r() - 0.5) * 0.42; if (inHex(x, z, 0.92) && Math.hypot(x, z) > 0.36) { const e = pickFrom(list, r()); put(e[0], e[1], x, z, 0.62 + r() * 0.4); spots.push([x, z, 0.1]); } } }
      const bush = { grass: 'green', plains: 'dry', desert: 'dry', tundra: 'tundra', snow: 'tundra' }[t.t];
      if (t.t === 'desert') scatter(Math.round(2 + r() * 3), 0, 0.2, 0.38, (x, z) => put('cactus', { v: Math.floor(r() * 3) }, x, z, 0.75 + r() * 0.5));
      scatter(Math.round((t.t === 'snow' ? 1 : 4) * (0.5 + r()) * density), 0, 0.12, 0.34, (x, z) => put('bush', { v: Math.floor(r() * 3), kind: bush }, x, z, 0.6 + r() * 0.6));
      scatter(Math.round((hill ? 4 : 1.2) * (0.4 + r())), 0, 0.14, 0.38, (x, z) => put('rock', { v: Math.floor(r() * 4), kind: { desert: 'red', plains: 'sand', snow: 'snow' }[t.t] || 'grey' }, x, z, 0.6 + r() * 0.8));
    }
    // Small things that only show near the camera.
    if (!sea && t.t !== 'mountain' && t.t !== 'snow') {
      const kind = { grass: 'green', plains: 'dry', desert: 'dry', tundra: 'tundra' }[t.t] || 'green', n = { grass: 64, plains: 56, tundra: 30, desert: 7 }[t.t] * (t.f === 'forest' || t.f === 'jungle' ? 0.5 : 1) * density;
      for (let k = 0; k < n; k++) { const x = (r() * 2 - 1) * 0.86, z = r() * 2 - 1; if (inHex(x, z, 0.98)) put('grass', { v: Math.floor(r() * 3), kind }, x, z, 0.8 + r() * 0.7, { near: true }); }
      if (t.t === 'grass' && r() < 0.75) { const v = Math.floor(r() * 4), a = r() * 6.28, q = 0.3 + r() * 0.4; for (let k = 0; k < 10 * density; k++) { const x = Math.cos(a) * q + (r() - 0.5) * 0.5, z = Math.sin(a) * q + (r() - 0.5) * 0.5; if (inHex(x, z, 0.95)) put('flowers', { v }, x, z, 0.8 + r() * 0.5, { near: true }); } }
    }
    return out;
  }

  // ---------- the world ----------
  function create(g, opts = {}) {
    const gl = g.gl, q = { shadow: 2048, density: 1, pixels: 48, octaves: 5, mesh: 1, ...opts };
    let W = 0, H = 0, N = 0, area = null, tex = null, state = null, codes = null, want = null, marksOn = null, ready = false, built = false, seed = 0;
    let cpu = null, readback = null, seenNow = [], texW = 0, texH = 0, fogMoves = false, markMoves = false, plantQueue = [], center = [];
    g.defines.SHADOW_TAPS = q.taps || 12;
    const P = {
      field: g.program('field', GLSL.full, FIELD), erode: g.program('erode', GLSL.full, ERODE, { OCTAVES: q.octaves }), normal: g.program('normal', GLSL.full, NORMAL), fog: g.program('fog', GLSL.full, FOG), copy: g.program('copy', GLSL.full, 'in vec2 vUv; uniform sampler2D uT; out vec4 o; void main() { o = textureLod(uT, vUv, 0.); }'),
      ground: g.program('ground', GROUND_VS, GROUND_FS), groundShadow: g.program('ground shadow', GROUND_SHADOW_VS, EMPTY_FS), water: g.program('water', WATER_VS, WATER_FS), paper: g.program('paper', PAPER_VS, PAPER_FS),
    };
    const model = GL.modelProgram(g), plants = g.scatter(), things = g.scatter();
    const noise = g.bake({ w: 512, h: 512, wrap: 'repeat', mips: true }, NOISE, false), detail = g.bake({ w: 512, h: 512, layers: 7, wrap: 'repeat', mips: true, aniso: q.aniso || 8 }, DETAIL, false);
    let shadowMap = g.target({ w: q.shadow, h: q.shadow, depth: 'depth24', compare: true });

    // --- chunks of ground in four degrees of detail ---
    const CHUNK = 4, LODS = [88, 44, 22, 11].map(n => {
      const v = [], ix = [], m = n + 3; for (let j = -1; j <= n + 1; j++) for (let i = -1; i <= n + 1; i++) v.push(clamp(i, 0, n) / n, clamp(j, 0, n) / n, i < 0 || j < 0 || i > n || j > n ? 1 : 0);
      for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) { const a = j * m + i, b = a + 1, c = a + m, d = c + 1; (i + j) & 1 ? ix.push(a, c, b, b, c, d) : ix.push(a, c, d, a, d, b); }
      const l = { n: 0, count: ix.length, data: new Float32Array(4 * 400), vao: gl.createVertexArray(), vb: gl.createBuffer(), ib: gl.createBuffer(), inst: gl.createBuffer() };
      gl.bindVertexArray(l.vao); gl.bindBuffer(gl.ARRAY_BUFFER, l.vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, l.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, l.inst); gl.bufferData(gl.ARRAY_BUFFER, l.data.byteLength, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(5, 1); gl.bindVertexArray(null);
      return l;
    });
    const freeTextures = () => { if (tex) for (const k in tex) tex[k].free(); tex = null; };
    function resize(w, h) {
      freeTextures(); W = w; H = h; N = W * H; built = false; center = []; for (let i = 0; i < N; i++) center.push({ x: Q3 * (i % W + 0.5 * (Math.floor(i / W) & 1)), y: 1.5 * Math.floor(i / W) });
      const x0 = -Q3 / 2 - MARGIN, z0 = -1 - MARGIN, x1 = Q3 * (W - 0.5) + Q3 / 2 + MARGIN, z1 = 1.5 * (H - 1) + 1 + MARGIN; area = { x: x0, z: z0, w: x1 - x0, d: z1 - z0 };
      const k = Math.min(q.pixels, Math.min(4096, g.caps.maxTex) / Math.max(area.w, area.d), Math.sqrt(7.5e6 / (area.w * area.d))); texW = Math.round(area.w * k); texH = Math.round(area.d * k);
      const small = { w: W, h: H, filter: 'near' }, fine = g.caps.floatLinear ? 'r32f' : 'r16f';
      tex = { tiles: g.texture({ ...small }), seen: g.texture({ ...small }), markA: g.texture({ ...small }), markB: g.texture({ ...small }) };
      tex.fieldA = g.texture({ w: texW, h: texH }); tex.fieldB = g.texture({ w: texW, h: texH }); tex.normals = g.texture({ w: texW, h: texH, mips: true, aniso: 4 });
      tex.shape = g.texture({ w: texW, h: texH, format: fine }); tex.height = g.texture({ w: texW, h: texH, format: fine }); tex.fog = g.texture({ w: Math.round(area.w * 10), h: Math.round(area.d * 10), format: 'rg8' });
      const cw = Math.round(area.w * 9), ch = Math.round(area.d * 9); tex.small = g.texture({ w: cw, h: ch, format: 'rgba32f', filter: 'near' });
      tex.toField = g.target({ w: texW, h: texH, color: [tex.shape, tex.fieldA, tex.fieldB] }); tex.toHeight = g.target({ w: texW, h: texH, color: [tex.height] }); tex.toNormals = g.target({ w: texW, h: texH, color: [tex.normals] }); tex.toFog = g.target({ w: tex.fog.w, h: tex.fog.h, color: [tex.fog] }); tex.toSmall = g.target({ w: cw, h: ch, color: [tex.small] });
      cpu = { w: cw, h: ch, data: new Float32Array(cw * ch) };
      codes = new Uint8Array(N * 4).fill(255); seenNow = new Uint8Array(N); want = { seen: new Uint8Array(N * 4), a: new Uint8Array(N * 4), b: new Uint8Array(N * 4) }; marksOn = { seen: new Float32Array(N * 4), a: new Float32Array(N * 4), b: new Float32Array(N * 4) };
      plants.clear('plants'); for (const i of [...Array(N).keys()]) { plants.set(i, 'plants', null); }
    }

    // --- rebuilding the land from the tile codes; rect = [x0, z0, x1, z1] in world units ---
    function bakeLand(rect) {
      const box = [area.x, area.z, area.w, area.d]; gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(true);
      const cut = m => { if (!rect) { gl.disable(gl.SCISSOR_TEST); return; } const a = Math.floor((rect[0] - m - area.x) / area.w * texW), b = Math.floor((rect[1] - m - area.z) / area.d * texH), c = Math.ceil((rect[2] + m - area.x) / area.w * texW), d = Math.ceil((rect[3] + m - area.z) / area.d * texH); gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.max(0, a), Math.max(0, b), Math.max(1, c - a), Math.max(1, d - b)); };
      const px = [1 / texW, 1 / texH];
      tex.toField.bind(); cut(4); P.field.use().set('uBox', box).set('uLoop', 2, 2, 3).set('uSize', W, H).tex('uTiles', tex.tiles); g.full();
      tex.toHeight.bind(); cut(4.1); P.erode.use().set('uBox', box).set('uSize', W, H).set('uTexel', px).tex('uTiles', tex.tiles).tex('uShape', tex.shape).tex('uB', tex.fieldB); g.full();
      tex.toNormals.bind(); cut(5.4); P.normal.use().set('uBox', box).set('uTexel', px).tex('uH', tex.height); g.full();
      gl.disable(gl.SCISSOR_TEST); tex.normals.mip(); tex.toSmall.bind(); P.copy.use().tex('uT', tex.height); g.full(); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function readHeights(rect) { // the processor needs the heights too: for the mouse and for placing things. Never waited for: that would freeze the page. Only what changed: a whole map takes 13 ms
      let r = [0, 0, cpu.w, cpu.h]; if (rect && built) { const m = 5.5, at = (v, a, b, n) => clamp(Math.round((v - a) / b * n), 0, n); r = [at(rect[0] - m, area.x, area.w, cpu.w), at(rect[1] - m, area.z, area.d, cpu.h), at(rect[2] + m, area.x, area.w, cpu.w), at(rect[3] + m, area.z, area.d, cpu.h)]; if (readback) { const o = readback.r; r = [Math.min(r[0], o[0]), Math.min(r[1], o[1]), Math.max(r[2], o[2]), Math.max(r[3], o[3])]; } }
      if (readback) { gl.deleteSync(readback.sync); gl.deleteBuffer(readback.buf); readback = null; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, tex.toSmall.fb);
      { const buf = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); const w = r[2] - r[0], h = r[3] - r[1]; gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 16, gl.STREAM_READ); gl.readPixels(r[0], r[1], w, h, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); readback = { buf, r, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) }; gl.flush(); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    const take = (r, raw) => { const w = r[2] - r[0]; for (let y = r[1], k = 0; y < r[3]; y++) for (let x = 0, o = y * cpu.w + r[0]; x < w; x++, k += 4) cpu.data[o + x] = raw[k]; world.version++; built = true; };
    function pollHeights() {
      if (!readback) return; const s = gl.clientWaitSync(readback.sync, 0, 0); if (s === gl.TIMEOUT_EXPIRED) return;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, readback.buf); const r = readback.r, raw = new Float32Array((r[2] - r[0]) * (r[3] - r[1]) * 4); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, raw); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.deleteSync(readback.sync); gl.deleteBuffer(readback.buf); readback = null; take(r, raw);
    }
    const height = (x, z) => {
      if (!cpu) return 0; const u = clamp((x - area.x) / area.w * cpu.w - 0.5, 0, cpu.w - 1.001), v = clamp((z - area.z) / area.d * cpu.h - 0.5, 0, cpu.h - 1.001), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, d = cpu.data, o = j * cpu.w + i;
      return (d[o] * (1 - a) + d[o + 1] * a) * (1 - b) + (d[o + cpu.w] * (1 - a) + d[o + cpu.w + 1] * a) * b;
    };

    // --- the game state comes in ---
    function seaOpen(tiles, known, i) { // 0 at the coast … 1 far out; only known land counts
      const c = i % W, r = Math.floor(i / W); let best = 3.2;
      for (let y = Math.max(0, r - 3); y <= Math.min(H - 1, r + 3); y++) for (let x = Math.max(0, c - 4); x <= Math.min(W - 1, c + 4); x++) { const j = y * W + x; if (known[j] && !isSea(tiles[j])) { const d = Math.hypot(center[i].x - center[j].x, center[i].y - center[j].y) / Q3; if (d < best) best = d; } }
      return clamp((best - 1) / 2.2, 0, 1);
    }
    function update(v) {
      const s = v.state; if (!s) return; let fresh = false;
      if (s.W !== W || s.H !== H || s.seed !== seed) { resize(s.W, s.H); seed = s.seed; fresh = true; }
      state = s; const known = v.seen, cities = new Map(); for (const id in s.cities) cities.set(s.cities[id].at, s.cities[id]);
      let box = null; const redo = [];
      for (let i = 0; i < N; i++) {
        const t = s.tiles[i], o = i * 4; let a = 255, f = 0, b = 0, w = 0;
        if (known[i]) {
          a = TERRAIN[t.t]; f = FEATURE[t.f] || 0; w = isSea(t) ? Math.round(Math.max(t.t === 'ocean' ? 0.75 : 0, seaOpen(s.tiles, known, i)) * 255) : 0;
          const flat = cities.has(i) || t.d; if (flat && !isSea(t)) b = Math.round((t.f === 'hills' ? 0.24 : 0.125) * 255);
        }
        const changed = codes[o] !== a || codes[o + 1] !== f || codes[o + 2] !== b; if (changed || codes[o + 3] !== w) {
          codes[o] = a; codes[o + 1] = f; codes[o + 2] = b; codes[o + 3] = w; const c = center[i]; if (!box) box = [c.x, c.y, c.x, c.y]; box[0] = Math.min(box[0], c.x); box[1] = Math.min(box[1], c.y); box[2] = Math.max(box[2], c.x); box[3] = Math.max(box[3], c.y);
        }
        const plantKey = known[i] ? t.t + t.f + (cities.has(i) || t.d || '') + (t.imp || '') : ''; if (plantKeys[i] !== plantKey || fresh) { plantKeys[i] = plantKey; redo.push(i); }
        want.seen[o] = known[i] ? 255 : 0; want.seen[o + 1] = v.vis[i] ? 255 : 0; seenNow[i] = known[i] ? 1 : 0;
        // An explored tile out of sight shows its owner only when the city it belongs to is known (as on the 2D map).
        const city = t.owner != null && known[i] ? s.cities[t.owner] : null; want.a[o] = city && (v.vis[i] || known[city.at]) ? city.owner + 1 : 0;
      }
      if (box || fresh) { tex.tiles.write(codes); pendingLand = fresh || !built ? 'all' : mergeBox(pendingLand, box); }
      for (const i of redo) { planned.delete(i); if (seenNow[i]) { if (!plantQueue.includes(i)) plantQueue.push(i); } else plants.set(i, 'plants', null); }
      if (fresh) { for (let i = 0; i < N * 4; i++) marksOn.seen[i] = want.seen[i]; fogDirty = true; }
      colors = v.colors || colors; fogMoves = markMoves = true;
    }
    let plantKeys = [], pendingLand = null, planned = new Map(), fogDirty = true, colors = null;
    const mergeBox = (a, b) => a === 'all' || !a ? a || b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

    function mark(m) {
      if (!want) return; const A = want.a, B = want.b; for (let i = 0; i < N; i++) { A[i * 4 + 1] = A[i * 4 + 2] = A[i * 4 + 3] = 0; B[i * 4] = B[i * 4 + 1] = B[i * 4 + 2] = B[i * 4 + 3] = 0; }
      const on = (list, arr, k) => { if (list) for (const i of list) if (i >= 0 && i < N) arr[i * 4 + k] = 255; };
      on(m.reach, A, 1); on(m.targets, A, 2); if (m.selected >= 0) on([m.selected], A, 3); if (m.hover >= 0) on([m.hover], B, 0); on(m.spots, B, 1); on(m.worked, B, 2); on(m.districts, B, 3); markMoves = true;
    }
    function easeTo(name, t, dt, speed) { // → still moving
      const now = marksOn[name], to = want[name]; let moves = false; const out = easeTo.out && easeTo.out.length === now.length ? easeTo.out : easeTo.out = new Uint8Array(now.length);
      for (let i = 0; i < now.length; i++) { const d = to[i] - now[i]; if (d && name === 'a' && i % 4 === 0) now[i] = to[i]; else if (d) { const s = speed(i % 4) * dt * 255; if (Math.abs(d) <= s) now[i] = to[i]; else { now[i] += Math.sign(d) * s; moves = true; } } out[i] = now[i]; }
      t.write(out); return moves;
    }
    function tick(dt, still) { // dt in seconds
      if (!tex) return false; const k = still ? 1e6 : 1;
      if (fogMoves) { fogMoves = easeTo('seen', tex.seen, dt, c => (c ? 2.6 : 1.1) * k); fogDirty = true; }
      if (markMoves) { const a = easeTo('a', tex.markA, dt, () => 9 * k), b = easeTo('b', tex.markB, dt, () => 11 * k); markMoves = a || b; }
      return fogMoves || markMoves || plantQueue.length > 0 || !!pendingLand || !!readback;
    }

    // --- plants: models are made when first needed, a few per frame ---
    function plantModel(e) {
      const geos = GL.shop.take([0, 1].map(lod => ['model', e.name, { ...(e.opts || {}), lod }]), 2); if (!geos) return false;
      plants.model(e.m, geos, { near: !!e.near, shadow: !e.near }); return true;
    }
    function grow(ms) { // true when all plants stand
      if (!GL.models || !GL.models.FOREST) { plantQueue.length = 0; return true; }
      const t0 = performance.now(), over = () => performance.now() - t0 > ms; for (let k = plantQueue.length - 1; k >= 0 && !over(); k--) {
        const i = plantQueue[k]; let list = planned.get(i), ok = true; if (!list) { const t = state.tiles[i], taken = Object.values(state.cities).some(c => c.at === i) || t.d; planned.set(i, list = seenNow[i] ? plantsOf(t, i, center[i], q.density, taken) : []); }
        for (const e of list) if (!plants.has(e.m) && !plantModel(e)) ok = false; else if (GL.shop.alone && over()) { ok = false; break; } if (!ok) continue; plantQueue.splice(k, 1); planned.delete(i); plants.set(i, 'plants', list); // the others wait for their models
      }
      return !plantQueue.length;
    }

    // --- one frame ---
    const light = V.norm([-0.72, 0.64, 0.3]), box4 = new Float32Array(4), mainCol = new Float32Array(12), accentCol = new Float32Array(12), shadowView = M4.create(), shadowProj = M4.create(), shadowVP = M4.create();
    const planes = []; for (let i = 0; i < 6; i++) planes.push(new Float32Array(4));
    const seenTiles = [], nearTiles = new Uint8Array(4096), isNear = i => nearTiles[i] === 1;
    function frustum(m) { for (let i = 0; i < 6; i++) { const r = i >> 1, s = i & 1 ? -1 : 1, p = planes[i]; for (let k = 0; k < 4; k++) p[k] = m[k * 4 + 3] + s * m[k * 4 + r]; const l = Math.hypot(p[0], p[1], p[2]); for (let k = 0; k < 4; k++) p[k] /= l; } }
    const inView = (x, y, z, r) => { for (const p of planes) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -r) return false; return true; };

    // f: { vp, view, invVP, eye, focus: [x, y, z], dist, zoom, time, width, height, calm, grid, corners: four ground points of the picture }
    function begin(f) {
      pollHeights();
      if (pendingLand && tex) { const all = pendingLand === 'all'; bakeLand(all ? null : pendingLand); readHeights(all ? null : pendingLand); pendingLand = null; }
      if (fogDirty && tex) { gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); tex.toFog.bind(); P.fog.use().set('uBox', [area.x, area.z, area.w, area.d]).set('uSize', W, H).tex('uSeen', tex.seen); g.full(); fogDirty = false; }
      frustum(f.vp); seenTiles.length = 0; const nearPx = f.nearTiles || 62;
      for (let i = 0; i < N; i++) { const c = center[i]; if (!seenNow[i] || !inView(c.x, 0.3, c.y, 1.9)) continue; seenTiles.push(i); const d = Math.hypot(c.x - f.eye[0], f.eye[1], c.y - f.eye[2]); nearTiles[i] = f.focal / d > nearPx ? 1 : 0; }
      plants.cull(seenTiles, isNear); things.cull(seenTiles, isNear);
      for (const l of LODS) l.n = 0;
      for (let z = area.z; z < area.z + area.d; z += CHUNK) for (let x = area.x; x < area.x + area.w; x += CHUNK) {
        if (!inView(x + 2, 0.5, z + 2, 3.4)) continue; const d = Math.hypot(x + 2 - f.eye[0], f.eye[1] - 0.5, z + 2 - f.eye[2]), px = f.focal / d * f.ratio; // pixels per unit
        const k = Math.min(3, Math.max(0, px > 130 ? 0 : px > 55 ? 1 : px > 24 ? 2 : 3) + (q.mesh ? 0 : 1)), l = LODS[k], o = l.n++ * 4; l.data[o] = x; l.data[o + 1] = z; l.data[o + 2] = CHUNK;
      }
      for (const l of LODS) if (l.n) { gl.bindBuffer(gl.ARRAY_BUFFER, l.inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, l.data, 0, l.n * 4); }
      fitShadow(f);
      const F = g.frame; F.set(f.vp, 0); F.set(f.view, 16); F.set(f.invVP, 32); F.set(shadowVP, 48); let o = 64; const put = (a, b, c, d) => { F[o++] = a; F[o++] = b; F[o++] = c; F[o++] = d; };
      put(f.eye[0], f.eye[1], f.eye[2], f.zoom); put(light[0], light[1], light[2], 1); put(4.1, 3.3, 2.35, 0); put(0.42, 0.57, 0.9, 0); put(0.66, 0.7, 0.78, 0); put(0.3, 0.27, 0.19, 0);
      put(f.time, f.calm ? 0 : 1, 0.34, f.calm ? 1 : 0); put(area.x, area.z, 1 / area.w, 1 / area.d); put(f.width, f.height, 1 / f.width, 1 / f.height); put(1 / shadowMap.w, f.soft || 1.5, 0.018 + shadowSize / shadowMap.w * 1.6, q.tier || 0); put(f.focus[0], f.focus[1], f.focus[2], f.dist);
      g.uploadFrame(); if (!tex) return;
      g.share('uShadowMap', shadowMap.depth); g.share('uHeight', tex.height); g.share('uFog', tex.fog); g.share('uNoise', noise); g.share('uDetail', detail); g.share('uField0', tex.fieldA); g.share('uField1', tex.fieldB); g.share('uNormals', tex.normals);
      box4[0] = area.x; box4[1] = area.z; box4[2] = area.w; box4[3] = area.d;
      if (colors) colors.forEach((c, i) => { for (let k = 0; k < 3; k++) { mainCol[i * 4 + k] = c.main[k]; accentCol[i * 4 + k] = c.accent[k]; } });
    }
    // The shadow map covers exactly the ground in the picture. Its corner moves in whole texels, so shadows do not crawl.
    let shadowSize = 10;
    function fitShadow(f) {
      const up = Math.abs(light[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0], z = light, x = V.norm(V.cross(up, z)), y = V.cross(z, x); let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
      for (const p of f.corners) for (const h of [0, 1.3]) { const u = p[0] * x[0] + h * x[1] + p[1] * x[2], v = p[0] * y[0] + h * y[1] + p[1] * y[2]; a = Math.min(a, u); b = Math.max(b, u); c = Math.min(c, v); d = Math.max(d, v); }
      let size = Math.max(b - a, d - c) * 1.03 + 0.3; size = Math.pow(1.09, Math.ceil(Math.log(size) / Math.log(1.09))); shadowSize = size; const t = size / shadowMap.w, cu = Math.round((a + b) / 2 / t) * t, cv = Math.round((c + d) / 2 / t) * t;
      const m = f.focus[0] * z[0] + f.focus[2] * z[2], mid = [x[0] * cu + y[0] * cv + z[0] * m, x[1] * cu + y[1] * cv + z[1] * m, x[2] * cu + y[2] * cv + z[2] * m];
      M4.lookAt(shadowView, V.add(mid, V.mul(z, 60)), mid, up); M4.ortho(shadowProj, -size / 2, size / 2, -size / 2, size / 2, 1, 120); M4.mul(shadowVP, shadowProj, shadowView);
    }
    const chunks = () => { for (const l of LODS) if (l.n) { gl.bindVertexArray(l.vao); gl.drawElementsInstanced(gl.TRIANGLES, l.count, gl.UNSIGNED_SHORT, 0, l.n); g.stats.tris += l.count / 3 * l.n; g.stats.draws++; } };
    const markUniforms = (p, f) => p.set('uGrid', f.grid, Math.sin(f.time * 3.2) * 0.5 + 0.5, 1, 0).set('uMain', mainCol).set('uAccent', accentCol).tex('uMarkA', tex.markA).tex('uMarkB', tex.markB);

    const world = {
      things, model, version: 0, get area() { return area; }, get center() { return center; }, light, noise, detail, get visible() { return seenTiles; }, isNear, known: i => seenNow[i] === 1,
      get shadowMap() { return shadowMap; }, get textures() { return tex; },
      ready() { if (!ready && g.compiled()) { noise.paint(); detail.paint(); ready = true; } return ready; },
      update, mark, tick, grow, height,
      stand: i => Math.max(0, height(center[i].x, center[i].y)),
      get standing() { return built; }, // the ground is there and its heights are known
      get built() { return built && !plantQueue.length; },
      frame: begin,
      shadow(f, extra) { // extra(): draws more casters, with world.model.shadow or a program of their own
        shadowMap.bind(); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2);
        gl.disable(gl.CULL_FACE); P.groundShadow.use(); chunks(); model.shadow.use(); plants.draw(true); things.draw(true); if (extra) extra();
        gl.disable(gl.POLYGON_OFFSET_FILL);
      },
      ground(f) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE); markUniforms(P.ground.use(), f); chunks(); },
      props() { gl.disable(gl.CULL_FACE); model.main.use(); plants.draw(); things.draw(); gl.enable(gl.CULL_FACE); },
      water(f) { gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); markUniforms(P.water.use().set('uBox', box4), f); g.strip(); gl.depthMask(true); },
      clouds(f) { gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(true); P.paper.use().set('uMap', -Q3 / 2, -1, Q3 * W + Q3 / 2, 1.5 * H + 0.5).set('uDrift', f.calm ? 3 : f.time).set('uGridOn', f.grid > 0.3 ? 1 : 0); g.strip(); gl.disable(gl.BLEND); },
      setShadowSize(n) { if (n === shadowMap.w) return; shadowMap.free(); shadowMap = g.target({ w: n, h: n, depth: 'depth24', compare: true }); },
      free() { freeTextures(); for (const l of LODS) { gl.deleteVertexArray(l.vao); gl.deleteBuffer(l.vb); gl.deleteBuffer(l.ib); gl.deleteBuffer(l.inst); } },
    };
    return world;
  }

  GL.terrain = { create, plantsOf, TERRAIN, FEATURE };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
