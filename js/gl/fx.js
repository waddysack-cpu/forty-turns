// Effects of the 3D world: smoke, fire, dust, sparks, everything that flies, splashes and wakes, weather, birds and butterflies.
// A layer of render3d.js (picked up by itself). Nearly all of it lives on the graphics card: a particle is written once, when it is
// born, and its path is a formula of its age. So nothing is computed per particle and frame here, and a whole fight is a few draw calls.
//
//   fx.emit(kind, x, y, z, opts) → true when this kind exists (false with reduced motion or a full buffer: show something plain instead)
//     y = world height. opts.delay = ms until it starts, opts.size = 1 a man, 2 a tank, 3 a city; yaw 0 = south (+z), growing to the east.
//     'muzzle' { yaw, attack }       'shot' { to: [x, y, z], ms, attack: 'arrow'|'ball'|'bullets'|'shell'|'rocket'|'bomb', n }
//     'hit' { attack, yaw }          on water it splashes by itself, a 'splash' asked for at the same place is then dropped
//     'dust' { yaw } may be called every frame: too much at one place is dropped      'wake' { id } once per frame and ship: makes one line
//     'splash'  'death' { type }  'blast'  'build'  'ring' { color }  'gold'  'launch' { ms }
//     'pillar' { color }  a light from the sky: a city is founded      'confetti' { colors: ['#…'] }  a wonder stands
//     'smoke' { color }  'fire'  'sparks' { color, n }  single bursts of each
//   fx.sources([{ kind: 'smoke'|'fire'|'steam'|'burn', x, y, z, size, tile, seen }])   what smokes all the time; seen = false: nothing is drawn
//   fx.event()   only adds the pillar for 'found' and the confetti for 'wonder'; fights belong to the scene, which knows who fires from where.
//   fx.hold = seconds   stands still at this moment after the last emit (tests and pictures); null = runs
//
// PRIVACY: particles fade out where the player has no sight now (uFog.g), and nothing is made for tiles out of sight.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const { clamp, lerp, rng, pack, GLSL } = GL;
  const TAU = Math.PI * 2, { sin, cos, min, max, sqrt, hypot, floor, atan2 } = Math, fract = v => v - floor(v);

  // ---------- shaders ----------
  // Four puffs: r thickness, g b which way the surface looks, a light inside the folds. Flames use them too.
  const PUFF = `
#include <noise>
float cells(vec2 p, float s) { vec2 i = floor(p), f = fract(p); float d = 9.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 c = vec2(x, y), q = c + .5 + (hash2(i + c + s) - .5) * .8 - f; d = min(d, dot(q, q)); } return 1. - min(1., d * 1.2); }
float H(vec2 u) {
  float s = float(LAYER) * 17.3 + 3.; vec2 p = u * 2. - 1., w = vec2(vnoise(p * 1.9 + s), vnoise(p * 1.9 + s + 40.)) - .5; p += w * .42; float r = length(p);
  return (1. - smoothstep(.0, 1., r * 1.12)) * .95 + (cells(p * 1.7 + s, s) * .5 + cells(p * 3.6 + s, s + 5.) * .24 + fbm(p * 5. + s, 3) * .2 - .5) * .62 * (1. - smoothstep(.55, .95, length(u * 2. - 1.)));
}
void main() {
  float e = 1. / 96., h = H(vUv); vec2 g = vec2(h - H(vUv + vec2(e, 0.)), h - H(vUv + vec2(0., e))) / e * .34, q = vUv * 2. - 1.; g = g * .7 + q * .5;
  o = vec4(clamp(h, 0., 1.) * (1. - smoothstep(.72, .98, length(q))), clamp(g, -1., 1.) * .5 + .5, clamp(.45 + h * .6, 0., 1.));
}`;

  // mode: 0 puff  1 flame  2 streak along its path  3 glow  4 chip that tumbles  5 thin cloud  6 star  7 pillar
  const PART_VS = `
#include <world>
layout(location=5) in vec4 iA; // where it starts, birth
layout(location=6) in vec4 iB; // speed, life
layout(location=7) in vec4 iC; // size at birth, size at the end, spin, seed
layout(location=8) in vec4 iD; // mode, drag, lift (gravity below 0), 1 = again and again
layout(location=9) in vec4 iE; // brightness, 0 covers ... 1 only adds light, wind, length of a streak or height
layout(location=10) in vec4 iF; layout(location=11) in vec4 iG; // colour at birth and at the end, a = how dense
uniform float uNow;
out vec2 vQ; out vec2 vR; out vec3 vP; out vec3 vLit; out vec4 vCol; flat out vec4 vK; flat out vec4 vS;
vec3 spin(vec3 v, vec3 k, float a) { float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1. - c); }
void main() {
  vQ = vR = vec2(0.); vP = vLit = vec3(0.); vCol = vK = vS = vec4(0.); gl_Position = vec4(2., 2., 2., 1.);
  float life = iB.w, seed = iC.w, t = iD.w > .5 ? fract(uTime.x / life + iA.w) * life : uNow - iA.w, a = t / life; if (a < 0. || a >= 1.) return;
  int mode = int(iD.x + .5); float k = iD.y, e = k > .01 ? (1. - exp(-k * t)) / k : t, puff = float(mode < 2);
  vec3 p = iA.xyz + iB.xyz * e + vec3(.86, 0., .5) * iE.z * t * t / (t + .7); p.y += iD.z * .5 * t * t / (1. + k * t * .5);
  vec3 vel = iB.xyz * exp(-k * t) + vec3(.86, 0., .5) * iE.z * min(1., t) + vec3(0., iD.z * t / (1. + k * t), 0.);
  float size = mix(iC.x, iC.y, mode == 2 || mode == 3 ? a : 1. - (1. - a) * (1. - a)); p.xz += sin(vec2(seed * 41. + t * 1.9, seed * 73. + t * 1.5)) * size * .3 * puff * a;
  float sight = smoothstep(.35, .75, seenAt(p.xz).y); if (sight <= 0.) return;
  vec3 R = vec3(uView[0][0], uView[1][0], uView[2][0]), U = vec3(uView[0][1], uView[1][1], uView[2][1]), F = vec3(uView[0][2], uView[1][2], uView[2][2]);
  float w = (uVP * vec4(p, 1.)).w, px = .4617 * w * uScreen.w, fade = 1.; // px = one pixel in world units
  if (mode == 2 || mode == 3 || mode == 4 || mode == 6) { float m = px * (mode == 6 ? 3. : .8); fade = min(1., size / m); size = max(size, m); }
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vQ = c; vec3 at, n = F; float ang = seed * 6.2831853 + iC.z * t;
  if (mode == 2) { vec3 d = normalize(vel + 1e-5), s = normalize(cross(d, normalize(uEye.xyz - p))); at = p + d * (c.x * .5 - .5) * size * (1. + iE.w * length(vel)) + s * c.y * size * .5; }
  else if (mode == 4) {
    vec3 ax = normalize(vec3(sin(seed * 91.), cos(seed * 57.) * .6, cos(seed * 33.)) + .01); float g = max(groundY(p.xz), 0.) + .012, lies = step(p.y, g); p.y = max(p.y, g);
    vec3 a1 = spin(vec3(1., 0., 0.), ax, ang), a2 = spin(vec3(0., 0., 1.), ax, ang); a1 = normalize(mix(a1, vec3(cos(ang), .05, sin(ang)), lies)); a2 = normalize(mix(a2, vec3(-sin(ang), .05, cos(ang)), lies)); n = normalize(cross(a2, a1)); if (dot(n, F) < 0.) n = -n;
    at = p + (a1 * c.x + a2 * c.y * iE.w) * size * .5; }
  else if (mode == 5) at = p + (R * c.x * iE.w + normalize(U + vec3(0., .6, 0.)) * c.y) * size;
  else if (mode == 7) { at = p + R * c.x * size + vec3(0., (c.y * .5 + .5) * iE.w * (.25 + .75 * smoothstep(0., .12, a)), 0.); }
  else { float cs = cos(ang), sn = sin(ang); vR = vec2(cs, sn); at = p + (R * c.x + U * c.y) * size; if (mode > 1) vR = vec2(1., 0.); }
  gl_Position = uVP * vec4(at, 1.); if (mode < 2 || mode == 3) { vec4 q = uVP * vec4(at + F * size * .6, 1.); gl_Position.z = q.z / q.w * gl_Position.w; } // a round thing, not a card: it starts a little nearer
  vP = at; vec3 up = vec3(0., 1., 0.); float sun = mode < 2 || mode > 3 ? cloudShade(p.xz) * sunShadow(p + up * size * .4, up) : 1.;
  vLit = mode == 4 ? uSunCol.rgb * (max(dot(n, uSun.xyz), 0.) * .9 + .1) * sun + skyLight(n) : vec3(sun);
  vCol = mix(iF, iG, mode == 1 ? a : smoothstep(0., .6, a)); vCol.rgb = pow(vCol.rgb, vec3(2.2)); float soft = mode == 5 ? .25 : mode < 2 ? .07 : 0.;
  vCol.a *= sight * fade * (soft > 0. ? smoothstep(0., soft, a) : 1.) * (1. - smoothstep(mode == 5 ? .7 : mode == 4 ? .8 : .35, 1., a));
  if (mode == 5) vCol.a *= smoothstep(.02, .22, uEye.w); // near the ground nobody wants fog in the way
  vK = vec4(float(mode), floor(seed * 3.999), iE.x, iE.y); vS = vec4(a, seed, size, t);
}`;
  const PART_FS = `
#include <world>
in vec2 vQ; in vec2 vR; in vec3 vP; in vec3 vLit; in vec4 vCol; flat in vec4 vK; flat in vec4 vS; out vec4 o; uniform sampler2DArray uPuff;
void main() {
  int mode = int(vK.x + .5); float a = vS.x, r = length(vQ), d = 0.; vec2 q = vec2(vQ.x * vR.x + vQ.y * vR.y, vQ.y * vR.x - vQ.x * vR.y);
  vec4 s = texture(uPuff, vec3((mode == 5 ? vQ : q) * .5 + .5, vK.y)); vec3 c = vCol.rgb;
  if (mode < 2) {
    float y = vP.y - max(groundY(vP.xz), 0.), low = smoothstep(-.01, max(.02, vS.z * .5), y); // melts into the ground instead of being cut by it
    vec2 g = s.gb * 2. - 1.; g = vec2(g.x * vR.x - g.y * vR.y, g.y * vR.x + g.x * vR.y); vec3 R = vec3(uView[0][0], uView[1][0], uView[2][0]), U = vec3(uView[0][1], uView[1][1], uView[2][1]), F = vec3(uView[0][2], uView[1][2], uView[2][2]);
    if (mode == 0) {
      d = smoothstep(a * .42, a * .42 + .42, s.r) * low; vec3 n = normalize(R * g.x + U * g.y + F * .55); float l = dot(n, uSun.xyz) * .55 + .45, thin = 1. - s.r;
      c *= uSunCol.rgb * (l * l * .95 + .1 * thin) * vLit.x + skyLight(n) * s.a * 1.15; c += vCol.rgb * vK.z;
    } else {
      float h = clamp(s.r * 1.5 - a * 1.05 + .12, 0., 1.); d = smoothstep(.02, .3, h) * low; h *= 1.1 - a * .5;
      c = mix(vec3(.5, .035, .004), vec3(1., .24, .02), smoothstep(.05, .5, h)); c = mix(c, vec3(1., .72, .3), smoothstep(.45, 1., h)) * vCol.rgb * vK.z * (.25 + h * 1.1);
    }
  } else if (mode == 2) { float l = vQ.x * .5 + .5; d = (1. - smoothstep(.1, 1., abs(vQ.y))) * l * (1. - smoothstep(.93, 1., l)); c = mix(c, vec3(1.), .5 * d * d * vK.w) * vK.z; }
  else if (mode == 3) { d = max(0., 1. - r); d = d * d * (.4 + .6 * d) * (vK.w < .5 ? 2.4 : 1.); c *= vK.w < .5 ? uSunCol.rgb * .6 * vLit.x + uSky.rgb + vK.z : vec3(vK.z); }
  else if (mode == 4) { d = 1.; c *= vLit; }
  else if (mode == 5) { float n = texture(uNoise, vP.xz * .16 + vS.y * 3. + uTime.x * vec2(.003, .001)).r; d = smoothstep(.05, .85, s.r * (.45 + n)) ; d *= d; c *= uSunCol.rgb * .34 * (.35 + .65 * vLit.x) + uSky.rgb * .8; }
  else if (mode == 6) { float b = abs(sin(vS.x * 3.14159265)); vec2 u = abs(vQ); d = (max(0., 1. - u.x) * exp(-u.y * 22.) + max(0., 1. - u.y) * exp(-u.x * 22.)) * b + exp(-r * r * 30.) * b; c *= vK.z; }
  else { float l = clamp(vQ.y * .5 + .5, 0., 1.); d = exp(-vQ.x * vQ.x * 7.) * pow(1. - l, 1.3) * .5 + exp(-vQ.x * vQ.x * 90.) * pow(1. - l, .8) * .6; d *= .75 + .25 * sin(vQ.x * 14. + vS.w * 2.) * sin(vQ.x * 31. - vS.w * 1.3); d *= smoothstep(0., .03, l); c *= vK.z; }
  d *= vCol.a; if (d < .004) discard; if (vK.w < .5) c = veil(c, vP, 1.);
  o = vec4(c * d, d * (1. - vK.w));
}`;

  // Flat marks that follow the ground or lie on the water. 0 ring of foam  1 ring of dust or colour  2 wake  3 burnt ground  4 light on the ground  5 golden ring
  const FLAT_VS = `
#include <world>
layout(location=5) in vec4 iA; // x, z, birth, life
layout(location=6) in vec4 iB; // yaw, size at birth, at the end, length against width
layout(location=7) in vec4 iC; // kind, seed, brightness, free
layout(location=8) in vec4 iF; uniform float uNow; out vec2 vQ; out vec3 vP; out vec4 vCol; flat out vec4 vK;
void main() {
  const int N = 12; int v = gl_VertexID % 6, cell = gl_VertexID / 6; vec2 g = (vec2(cell % N, cell / N) + vec2(v == 1 || v == 3 || v == 4, v == 2 || v == 4 || v == 5)) / float(N) * 2. - 1.;
  vQ = g; vP = vec3(0.); vCol = vK = vec4(0.); gl_Position = vec4(2., 2., 2., 1.); float life = iA.w, t = uNow - iA.z, a = t / life; if (a < 0. || a >= 1.) return;
  float sight = smoothstep(.35, .75, seenAt(iA.xy).y); if (sight <= 0.) return;
  float s = mix(iB.y, iB.z, 1. - (1. - a) * (1. - a)), c = cos(iB.x), n = sin(iB.x); vec2 q = vec2(g.x * s, g.y * (iC.x == 2. ? iB.w : s)), xz = iA.xy + vec2(q.x * c + q.y * n, q.y * c - q.x * n);
  vP = vec3(xz.x, max(groundY(xz), 0.) + .016, xz.y); gl_Position = uVP * vec4(vP, 1.); gl_Position.z -= .0006 * gl_Position.w; vCol = vec4(pow(iF.rgb, vec3(2.2)), iF.a * sight); vK = vec4(iC.x, iC.y, iC.z, a); if (iC.x == 2.) vQ = vec2(q.x, t + (.5 - g.y * .5) * iC.w); // a wake: how far from its middle line, and how long ago the ship was here
}`;
  const FLAT_FS = `
#include <world>
in vec2 vQ; in vec3 vP; in vec4 vCol; flat in vec4 vK; out vec4 o;
void main() {
  int k = int(vK.x + .5); float r = length(vQ), a = vK.w, d = 0., add = 0., n = texture(uNoise, vP.xz * .9 + vK.y * 7.).r, n2 = texture(uNoise, vP.xz * 2.3 - vK.y * 3.).g, bed = groundY(vP.xz); vec3 c = vCol.rgb, light = uSunCol.rgb * .5 + uSky.rgb;
  if (k == 0) { float w = .16 * (1. - a * .5); d = ((1. - smoothstep(0., w, abs(r - .8))) * .9 + (1. - smoothstep(.2, .8, r)) * .6 * (1. - a)) * smoothstep(.3, .62, n * .6 + n2 * .5 + .12 - a * .25) * (1. - a); d *= step(bed, .0); c *= light; }
  else if (k == 1) { float w = .07 + .1 * a; d = (1. - smoothstep(0., w, abs(r - .86))) * (1. - a) * (1. - a) * (.75 + .25 * n); d += (1. - smoothstep(.3, .86, r)) * .12 * (1. - a) * step(r, .9); c *= light * .8 + vK.z; }
  else if (k == 2) { // two arms that open and break up, churned water between them; pieces laid end to end make one line
    float x = abs(vQ.x) + (n - .5) * .05 * min(vQ.y * 3., 1.), t = vQ.y, old = clamp(t / 1.5, 0., 1.), arm = (.025 + .21 * (1. - exp(-t * 2.4))) * vK.z, w = (.012 + .05 * old) * vK.z, e = (x - arm) / w, line = exp(-e * e), in1 = (1. - smoothstep(arm * .2, arm + w, x)), f = smoothstep(.3 + .25 * old, .68 + .15 * old, n * .5 + n2 * .6);
    float fade = (1. - old) * (1. - old), white = (line * mix(.75, f, .5 + .5 * old) * .8 + in1 * f * .75 * exp(-t * 4.)) * fade, milk = in1 * .26 * fade; d = white + milk * (1. - white); d *= (1. - smoothstep(-.03, .0, bed)); c = mix(vec3(.22, .55, .55), c, white / (white + milk + .001)) * light; }
  else if (k == 3) { d = (1. - smoothstep(.25, .95, r + (n - .5) * .9)) * (1. - smoothstep(.5, 1., a)) * step(0., bed); c *= light; }
  else if (k == 4) { d = max(0., 1. - r); d *= d * (1. - a); c *= vK.z; add = 1.; }
  else { float an = atan(vQ.y, vQ.x), ray = .6 + .4 * sin(an * 12. + a * 5.) * sin(an * 7. - a * 3.); d = (1. - smoothstep(0., .05, abs(r - .9))) + (1. - smoothstep(0., .02, abs(r - .78))) * .7 + (1. - smoothstep(.2, .9, r)) * .22 * ray; d *= (1. - a) * smoothstep(0., .1, a) * step(r, .99); c *= vK.z; add = .85; }
  d *= vCol.a; if (d < .004) discard; if (add < .5) c = veil(c, vP, 1.); o = vec4(c * d, d * (1. - add));
}`;

  // Small things in the air round the point looked at; they stay where they are while the camera moves. 0 pollen in the sun  1 snow  2 rain
  const AIR_VS = `
#include <noise>
#include <world>
uniform sampler2D uField0, uField1; uniform int uKind; uniform vec4 uRoom; out vec2 vQ; out vec3 vP; out float vA; // uRoom: width, height, size, strength
void main() {
  float id = float(gl_InstanceID), t = uTime.x; vec2 h = hash2(vec2(id, 7.3)), h2 = hash2(vec2(id, 51.7)); vec3 v = uKind == 0 ? vec3(.07, .012, .04) : uKind == 1 ? vec3(.13, -.26 - .1 * h2.y, .07) : vec3(.55, -4.6, .32);
  vec3 p = vec3(h.x * uRoom.x, h2.x * uRoom.y, h.y * uRoom.x) + v * t; p.y = mod(p.y, uRoom.y); if (uKind < 2) p.xz += sin(vec2(t * .7 + h2.y * 40., t * .55 + h2.x * 60.)) * .09;
  p.xz = uFocus.xz + mod(p.xz - uFocus.xz, uRoom.x) - uRoom.x * .5; vec2 off = abs(p.xz - uFocus.xz) / uRoom.x * 2.; float g = max(groundY(p.xz), 0.), edge = 1. - smoothstep(.75, 1., max(off.x, off.y)), want;
  vec2 uv = (p.xz - uArea.xy) * uArea.zw; vec4 A = textureLod(uField0, uv, 0.), B = textureLod(uField1, uv, 0.); float shower = smoothstep(.42, .6, textureLod(uNoise, p.xz * .017 + t * vec2(.0012, .0007), 0.).b);
  if (uKind == 0) want = (A.r + A.g * .6 + B.a) * step(0., groundY(p.xz)); else if (uKind == 1) want = (smoothstep(.35, .8, B.r) + A.a * .3) * (.25 + .75 * shower) + B.g * smoothstep(.75, 1.2, g); else want = clamp(smoothstep(.6, .95, B.a) + B.b * .6, 0., 1.) * shower;
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vQ = c; vA = edge * uRoom.w * step(h2.y, want) * smoothstep(.35, .75, seenAt(p.xz).y) * smoothstep(0., .12, p.y) * (1. - smoothstep(.8, 1., p.y / uRoom.y)); gl_Position = vec4(2., 2., 2., 1.); if (vA <= .003) return;
  p.y += g; vec3 R = vec3(uView[0][0], uView[1][0], uView[2][0]), U = vec3(uView[0][1], uView[1][1], uView[2][1]); float px = .4617 * (uVP * vec4(p, 1.)).w * uScreen.w, s = uRoom.z * (.6 + .8 * h2.x), m = px * .9; vA *= min(1., s / m); s = max(s, m);
  if (uKind == 0) vA *= .35 + .65 * pow(.5 + .5 * sin(t * 1.3 + h.x * 90.), 2.); if (uKind == 2) { vec3 d = normalize(v); p += d * c.y * .11 + normalize(cross(d, uEye.xyz - p)) * c.x * s; } else p += (R * c.x + U * c.y) * s;
  vP = p; gl_Position = uVP * vec4(p, 1.);
}`;
  const AIR_FS = `
#include <world>
in vec2 vQ; in vec3 vP; in float vA; out vec4 o; uniform int uKind;
void main() {
  float d = uKind == 2 ? (1. - abs(vQ.x)) * (1. - vQ.y * vQ.y) * .5 : 1. - smoothstep(.2, 1., length(vQ)); d *= vA; if (d < .004) discard;
  vec3 c = uKind == 0 ? vec3(1., .86, .5) * uSunCol.rgb * .55 : uKind == 1 ? vec3(.95, .97, 1.) * (uSunCol.rgb * .3 * cloudShade(vP.xz) + uSky.rgb) : vec3(.75, .85, 1.) * (uSky.rgb + .5); o = vec4(c * d, uKind == 0 ? 0. : d);
}`;

  // ---------- small models ----------
  const SHAPES = {
    arrow() { const m = GL.mesh({ seed: 1 }); m.color('#c9a878', 0.8).push().translate(0, 0, -0.16).rotateX(Math.PI / 2).cylinder(0.0075, 0.0075, 0.3, 5).pop(); m.color('#d9dde2', 0.35, 0.8).push().translate(0, 0, 0.13).rotateX(Math.PI / 2).cone(0.018, 0.06, 4).pop(); m.color('#e2d9c4', 0.9); for (const s of [0, 1]) m.push().translate(0, -0.002, -0.14).rotateZ(s * Math.PI / 2).box(0.03, 0.003, 0.055).pop(); return m.done({ ao: 0 }); },
    ball() { const m = GL.mesh({ seed: 2 }); m.color('#3b3a3c', 0.5, 0.5).sphere(0.05, 10); return m.done({ ao: 0 }); },
    stone() { const m = GL.mesh({ seed: 3 }); m.color('#a59d8d', 0.95).blob(0.06, 4, { flat: true, rough: 0.3 }); return m.done({ ao: 0 }); },
    shell() { const m = GL.mesh({ seed: 4 }); m.push().translate(0, 0, -0.05).rotateX(Math.PI / 2).color('#c8923c', 0.35, 0.8, 0.35).lathe([[0.022, 0], [0.024, 0.05], [0.018, 0.085], [0, 0.12]], 8).pop(); return m.done({ ao: 0 }); },
    rocket() { const m = GL.mesh({ seed: 5 }); m.push().rotateX(Math.PI / 2).translate(0, -0.12, 0).color('#e8e6df', 0.5).lathe([[0.02, 0], [0.024, 0.02], [0.024, 0.16], [0.018, 0.2], [0, 0.245]], 9).color('#b8322a', 0.6).cylinder(0.0255, 0.0255, 0.025, 9); for (let i = 0; i < 4; i++) m.push().rotateY(i * Math.PI / 2).translate(0.034, 0, 0).box(0.03, 0.05, 0.005, { taper: 0.5 }).pop(); m.color('#ffb050', 1, 0, 1).push().translate(0, -0.03, 0).cone(0.014, 0.03, 6).pop().pop(); return m.done({ ao: 0 }); },
    bomb() { const m = GL.mesh({ seed: 6 }); m.push().rotateX(Math.PI / 2).translate(0, -0.06, 0).color('#4b5340', 0.7, 0.2).lathe([[0.012, 0], [0.034, 0.045], [0.036, 0.085], [0.022, 0.13], [0, 0.15]], 9).color('#3a4032', 0.7); for (let i = 0; i < 4; i++) m.push().rotateY(i * Math.PI / 2).translate(0.022, -0.03, 0).box(0.04, 0.05, 0.005).pop(); m.pop(); return m.done({ ao: 0 }); },
    ship() { const m = GL.mesh({ seed: 7 }); m.color('#f1efe8', 0.45).lathe([[0.075, 0], [0.085, 0.05], [0.085, 0.55], [0.07, 0.68], [0.035, 0.79], [0, 0.84]], 14).color('#26292e', 0.5).cylinder(0.0865, 0.0865, 0.05, 14).push().translate(0, 0.36, 0).cylinder(0.0865, 0.0865, 0.03, 14).pop(); m.color('#b8322a', 0.5); for (let i = 0; i < 4; i++) m.push().rotateY(i * Math.PI / 2 + 0.5).translate(0.11, -0.02, 0).box(0.07, 0.17, 0.014, { taper: 0.45 }).pop(); return m.done({ ao: 0.3 }); },
    // Wings swing as the two legs of the motion groups do: against each other, round the long axis. Seen from above an M, not a plane.
    bird(white) { const m = GL.mesh({ seed: 8 }), c = white ? '#dedfdc' : '#5b4c3f', tip = white ? '#4b5057' : '#2b2521'; m.color(c, 0.9).push().translate(0, 0, -0.04).rotateX(Math.PI / 2).lathe([[0, 0], [0.008, 0.018], [0.0095, 0.045], [0.0055, 0.07], [0, 0.085]], 6).pop(); m.color(white ? '#e0a33a' : '#c99a4a', 0.8).push().translate(0, 0, 0.046).rotateX(Math.PI / 2).cone(0.004, 0.016, 4).pop(); m.color(c, 0.9).tri([0, 0, -0.026], [0.011, 0, -0.06], [-0.011, 0, -0.06], { double: true });
      for (const s of [1, -1]) { m.group(s > 0 ? 5 : 6, [s * 0.008, 0, 0], [0, 0, 1]); const in0 = [s * 0.005, 0.002, 0.014], in1 = [s * 0.005, 0.002, -0.014], a = [s * 0.034, 0.013, 0.021], b = [s * 0.036, 0.012, -0.004], e = [s * 0.07, 0.009, 0.005], f = [s * 0.064, 0.009, -0.013]; m.color(c, 0.9).quad(in0, a, b, in1, { double: true }).shade(0.9).quad(a, e, f, b, { double: true }); m.color(tip, 0.9).tri(e, [s * 0.1, 0.001, -0.03], f, { double: true }); } m.group(0); return m.done({ ao: 0 }); },
    butterfly() { const m = GL.mesh({ seed: 9 }); m.color('#2b2420', 0.9).box(0.004, 0.004, 0.026); for (const s of [1, -1]) { m.group(s > 0 ? 5 : 6, [0, 0, 0], [0, 0, 1]); m.color('#ffffff', 0.9).team(1).quad([0, 0.003, 0.004], [s * 0.022, 0.003, 0.02], [s * 0.026, 0.003, 0.006], [0, 0.003, -0.002], { double: true }).color('#d8d8d8', 0.9).quad([0, 0.003, 0], [s * 0.019, 0.003, 0.003], [s * 0.016, 0.003, -0.014], [0, 0.003, -0.006], { double: true }).team(0); } m.group(0); return m.done({ ao: 0 }); },
  };

  const WHITE = '#f4f3ee', FIRE = '#ffffff', GOLD = '#ffd27a', SMOKE = { soft: ['#dcd8d0', '#f0eeea'], dark: ['#3d3733', '#8b857e'], coal: ['#2b2724', '#67615b'], powder: ['#e9e4d8', '#f2f0ea'], dust: ['#b59a6e', '#d2bd96'], steam: ['#fbfcfc', '#ffffff'] };
  const DUST = { grass: '#a3906a', plains: '#bfa677', desert: '#dcbd8a', tundra: '#a79f8a', snow: '#f2f5f9', mountain: '#a39a8c' };
  const MACHINES = /tank|landship|mechinf|modernarmor|deathrobot|artillery|fieldgun|rocketart|antitank|machinegun|cannon|helicopter|fighter|biplane|bomber|balloon/, SHIPS = /galley|caravel|ironclad|destroyer|submarine|quadrireme|frigate|battleship|missilecruiser/;

  // ---------- the layer ----------
  function create(a, b) { // create(ctx), or create(gl, ctx)
    const ctx = b && b.world ? b : a, { g, world } = ctx, gl = g.gl, tier = ctx.q.tier, few = [0.45, 0.65, 0.9, 1][tier], R = rng(4711), rand = (x, y) => x + R() * (y - x), pickOne = l => l[floor(R() * l.length)];
    const P = { part: g.program('particles', PART_VS, PART_FS), flat: g.program('flat marks', FLAT_VS, FLAT_FS), air: g.program('air', AIR_VS, AIR_FS) };
    const puffs = g.bake({ w: 128, h: 128, layers: 4, mips: true, wrap: 'clamp', aniso: 0 }, PUFF, false);
    let painted = false, clock = 0, calm = false, v = null, flights = [], list = [], dirty = true, holdAt = 0, hold = null, coast = [];

    // A list on the graphics card: instances of n floats. `once` is used round and round, `loop` is written anew when the map changes.
    function buffer(cap, floats, parts) { // parts: [location, offset in floats, bytes?]
      const o = { n: 0, head: 0, used: 0, until: 0, cap, data: new Float32Array(cap * floats), vb: gl.createBuffer(), vao: gl.createVertexArray(), from: cap, to: 0 }; o.ints = new Uint32Array(o.data.buffer);
      gl.bindVertexArray(o.vao); gl.bindBuffer(gl.ARRAY_BUFFER, o.vb); gl.bufferData(gl.ARRAY_BUFFER, o.data.byteLength, gl.DYNAMIC_DRAW); for (const [l, at, bytes] of parts) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, bytes ? gl.UNSIGNED_BYTE : gl.FLOAT, !!bytes, floats * 4, at * 4); gl.vertexAttribDivisor(l, 1); } gl.bindVertexArray(null); g.memory += o.data.byteLength;
      o.next = end => { const i = o.head; o.head = (o.head + 1) % cap; o.used = max(o.used, i + 1); o.from = min(o.from, i); o.to = max(o.to, i + 1); if (end > o.until) o.until = end; return i * floats; };
      o.reset = () => { o.head = o.used = o.to = 0; o.from = cap; o.until = 0; };
      o.send = () => { if (o.to > o.from) { gl.bindBuffer(gl.ARRAY_BUFFER, o.vb); gl.bufferSubData(gl.ARRAY_BUFFER, o.from * floats * 4, o.data, o.from * floats, (o.to - o.from) * floats); } o.from = cap; o.to = 0; };
      o.free = () => { gl.deleteBuffer(o.vb); gl.deleteVertexArray(o.vao); g.memory -= o.data.byteLength; }; return o;
    }
    const PP = [[5, 0], [6, 4], [7, 8], [8, 12], [9, 16], [10, 20, 1], [11, 21, 1]], FP = [[5, 0], [6, 4], [7, 8], [8, 12, 1]], once = buffer(tier > 1 ? 7000 : 3500, 22, PP), loop = buffer(tier > 1 ? 6000 : 3000, 22, PP), marks = buffer(500, 13, FP);

    // One particle. o: { mode, v: [x, y, z], life, s0, s1, c0, c1, a0, a1, spin, drag, lift, glow, add, wind, len, delay (s) }
    function part(to, x, y, z, o) {
      const again = to === loop, birth = again ? o.phase : clock + (o.delay || 0), i = to.next(again ? 0 : birth + o.life), d = to.data, w = o.v || [0, 0, 0]; d[i] = x; d[i + 1] = y; d[i + 2] = z; d[i + 3] = birth; d[i + 4] = w[0]; d[i + 5] = w[1]; d[i + 6] = w[2]; d[i + 7] = o.life;
      d[i + 8] = o.s0; d[i + 9] = o.s1 === undefined ? o.s0 : o.s1; d[i + 10] = o.spin || 0; d[i + 11] = R(); d[i + 12] = o.mode || 0; d[i + 13] = o.drag || 0; d[i + 14] = o.lift || 0; d[i + 15] = again ? 1 : 0;
      d[i + 16] = o.glow || 0; d[i + 17] = o.add || 0; d[i + 18] = o.wind || 0; d[i + 19] = o.len || 0; const c = o.c0 || WHITE; to.ints[i + 20] = pack(c, o.a0 === undefined ? 1 : o.a0); to.ints[i + 21] = pack(o.c1 || c, o.a1 === undefined ? o.a0 === undefined ? 1 : o.a0 : o.a1);
    }
    function flat(to, kind, x, z, o) { const birth = clock + (o.delay || 0), i = to.next(birth + o.life), d = to.data; d[i] = x; d[i + 1] = z; d[i + 2] = birth; d[i + 3] = o.life; d[i + 4] = o.yaw || 0; d[i + 5] = o.s0; d[i + 6] = o.s1 === undefined ? o.s0 : o.s1; d[i + 7] = o.len || 1; d[i + 8] = kind; d[i + 9] = R(); d[i + 10] = o.glow || 0; d[i + 11] = o.span || 0; to.ints[i + 12] = pack(o.c || WHITE, o.a === undefined ? 1 : o.a); }
    const some = (n, fn) => { n = max(1, Math.round(n * few)); for (let i = 0; i < n; i++) fn(i, i / n); };
    const ground = (x, z) => max(0, world.height(x, z)), wet = (x, z) => world.height(x, z) < -0.01;
    const earth = (x, z) => { const i = v && FT.hex ? FT.hex.fromPoint(x, z) : -1, t = i >= 0 && v.state.tiles[i]; return t && DUST[t.t] || '#b8a27a'; };

    // ---------- recipes: d = delay in seconds, s = size ----------
    const smoke = (x, y, z, s, d, n, pal = SMOKE.soft, o = {}) => some(n, () => part(once, x + rand(-0.1, 0.1) * s, y + rand(0, 0.06) * s, z + rand(-0.1, 0.1) * s, { v: [rand(-0.25, 0.25) * s, rand(0.15, 0.5) * s, rand(-0.25, 0.25) * s], life: rand(0.9, 1.7), s0: rand(0.06, 0.1) * s, s1: rand(0.2, 0.34) * s, c0: pal[0], c1: pal[1], a0: 0.75, a1: 0.25, spin: rand(-0.7, 0.7), drag: 2.4, lift: 0.35, wind: 0.14, delay: d + rand(0, 0.06), ...o }));
    const dust = (x, y, z, s, d, n, c) => some(n, i => { const a = i * 2.4 + rand(0, 0.8), q = rand(0.25, 0.8) * s; part(once, x + cos(a) * 0.05 * s, y + 0.03 * s, z + sin(a) * 0.05 * s, { v: [cos(a) * q, rand(0.08, 0.3) * s, sin(a) * q], life: rand(0.5, 1.15), s0: rand(0.04, 0.07) * s, s1: rand(0.13, 0.22) * s, c0: c, c1: c, a0: 0.62, a1: 0.16, spin: rand(-1, 1), drag: 4, lift: 0.1, wind: 0.1, delay: d }); });
    const sparks = (x, y, z, s, d, n, c = '#ffb95a', yaw) => some(n, () => { const a = yaw === undefined ? rand(0, TAU) : yaw + rand(-0.9, 0.9), q = rand(0.5, 1.9) * s; part(once, x, y, z, { mode: 2, v: [sin(a) * q, rand(0.3, 1.7) * s, cos(a) * q], life: rand(0.22, 0.55), s0: 0.013 * sqrt(s), s1: 0.005, c0: '#ffe9b0', c1: c, glow: 9, add: 1, drag: 1.6, lift: -3.4, len: 3.2, delay: d }); });
    const chips = (x, y, z, s, d, n, colors, up = 1.4) => some(n, () => { const a = rand(0, TAU), q = rand(0.2, 1) * s; part(once, x, y, z, { mode: 4, v: [cos(a) * q, rand(0.5, 1) * up * s, sin(a) * q], life: rand(0.9, 1.6), s0: rand(0.018, 0.045) * sqrt(s), c0: pickOne(colors), spin: rand(-14, 14), drag: 0.8, lift: -4.2, len: rand(0.5, 1.1), delay: d }); });
    const glow = (x, y, z, s, d, life, c, k) => part(once, x, y, z, { mode: 3, life, s0: s, s1: s * 0.7, c0: c, glow: k, add: 1, delay: d }), lit = (x, z, s, d, life, c, k) => flat(marks, 4, x, z, { life, s0: s, c, glow: k, delay: d });
    const flames = (x, y, z, s, d, n) => some(n, () => { const a = rand(0, TAU), q = rand(0.1, 0.7) * s; part(once, x, y, z, { mode: 1, v: [cos(a) * q, rand(0.15, 0.8) * s, sin(a) * q], life: rand(0.3, 0.62), s0: rand(0.05, 0.09) * s, s1: rand(0.15, 0.25) * s, c0: FIRE, glow: 11, add: 0.35, spin: rand(-2, 2), drag: 4.5, lift: 0.5, delay: d + rand(0, 0.05) }); });
    function splash(x, z, s, d) {
      flat(marks, 0, x, z, { life: 1.1, s0: 0.05 * s, s1: 0.42 * s, delay: d }); flat(marks, 0, x, z, { life: 1.5, s0: 0.02 * s, s1: 0.28 * s, delay: d + 0.16, a: 0.7 });
      some(14 * s, () => { const a = rand(0, TAU), q = rand(0.05, 0.5) * s; part(once, x, 0.02, z, { mode: 3, v: [cos(a) * q, rand(0.9, 2.1) * sqrt(s), sin(a) * q], life: rand(0.4, 0.75), s0: 0.02 * s, s1: 0.03 * s, c0: '#eef8fa', a0: 0.85, drag: 0.6, lift: -4.6, delay: d }); });
      smoke(x, 0.03, z, s * 0.55, d, 5, SMOKE.steam, { v: [0, 0.75 * s, 0], life: 0.7, a0: 0.7, a1: 0.1 });
    }
    function blast(x, y, z, s, d) {
      const sea = wet(x, z); glow(x, y + 0.12 * s, z, 0.62 * s, d, 0.13, '#ffb765', 5); lit(x, z, 1.5 * s, d, 0.45, '#ff8a34', 1.1); flames(x, y + 0.08 * s, z, s * 1.35, d, 13); sparks(x, y + 0.08, z, s * 1.2, d, 18);
      for (let i = 0; i < 3; i++) smoke(x, y + (0.1 + i * 0.12) * s, z, s * (1.25 - i * 0.1), d + 0.07 + i * 0.05, 4, SMOKE.dark, { a0: 0.9, a1: 0.3, life: rand(1.5, 2.9), lift: 0.3 + i * 0.16 }); if (sea) return splash(x, z, s * 1.3, d); const c = earth(x, z);
      dust(x, y, z, s * 1.4, d, 9, c); chips(x, y + 0.05, z, s, d, 9, ['#4a4038', '#6b5b48', c]); flat(marks, 1, x, z, { life: 0.5, s0: 0.1 * s, s1: 0.75 * s, c, a: 0.5, delay: d }); flat(marks, 3, x, z, { life: 6, s0: 0.3 * s, c: '#1d1712', a: 0.6, delay: d });
    }
    const jet = (x, y, z, yaw, s, d, n, pal) => some(n, (i, k) => { const a = yaw + rand(-0.22, 0.22), q = rand(0.4, 1.9) * s * (1 - k * 0.4); part(once, x, y, z, { v: [sin(a) * q, rand(-0.02, 0.22) * s, cos(a) * q], life: rand(0.5, 1.15), s0: rand(0.02, 0.035) * s, s1: rand(0.11, 0.19) * s, c0: pal[0], c1: pal[1], a0: 0.8, a1: 0.15, spin: rand(-1, 1), drag: 5, lift: 0.2, wind: 0.16, delay: d }); });

    // Things that fly. Path: a straight line with an arc on top; smoke is laid out along it at once, each puff with its own time of birth.
    const along = (e, t, o = []) => { if (e.up) { const q = t * t; o[0] = e.a[0] + e.up * 0.12 * q * q; o[1] = e.a[1] + e.up * q; o[2] = e.a[2]; return o; } for (let i = 0; i < 3; i++) o[i] = lerp(e.a[i], e.b[i], t); o[1] += e.arc * 4 * t * (1 - t); return o; };
    function trail(e, n, make) { for (let i = 0; i < n; i++) { const t = (i + R()) / n; make(along(e, t), t, e.t0 - clock + t * e.ms); } }
    function fly(kind, from, to, d, ms, o = {}) { const e = { kind, a: from, b: to, t0: clock + d, ms, arc: 0, size: 1, spin: 0, ...o }; flights.push(e); return e; }
    function shot(x, y, z, o, d, s) {
      const to = o.to || [x, y, z], ms = max(0.06, (o.ms || 400) / 1000), far = hypot(to[0] - x, to[2] - z), near = (q, r) => [q[0] + rand(-r, r), q[1] + rand(-r, r) * 0.3, q[2] + rand(-r, r)], from = [x, y, z], k = o.attack;
      if (k === 'arrow') { const n = o.n || Math.round(lerp(7, 12, clamp(s - 1, 0, 1))); for (let i = 0; i < n; i++) fly('arrow', near(from, 0.16), near(to, 0.2), d + rand(0, 0.1) * ms, ms * 0.9, { arc: far * 0.17 + rand(0, 0.12) }); }
      else if (k === 'bullets') { const n = o.n || 12, one = min(0.14, ms * 0.5); for (let i = 0; i < n; i++) { const a = near(from, 0.1), q = near(to, 0.15), t = d + (ms - one) * i / max(1, n - 1); part(once, a[0], a[1], a[2], { mode: 2, v: [(q[0] - a[0]) / one, (q[1] - a[1]) / one, (q[2] - a[2]) / one], life: one, s0: 0.016, c0: '#fff0b8', c1: '#ffc65c', glow: 9, add: 1, len: 1.6, delay: t }); } }
      else if (k === 'ball') { const small = s < 1.5, n = o.n || (small ? 3 : 1); for (let i = 0; i < n; i++) { const e = fly(o.stone ? 'stone' : 'ball', small ? near(from, 0.12) : from, small ? near(to, 0.12) : to, d + (small ? rand(0, 0.08) : 0), ms, { arc: far * (o.stone ? 0.3 : small ? 0.05 : 0.13), size: small ? 0.42 : 0.75 + s * 0.2, spin: 7 }); trail(e, small ? 5 : 11, (p, t, at) => part(once, p[0], p[1], p[2], { life: rand(0.35, 0.7), s0: 0.016 * s, s1: 0.06 * s, c0: SMOKE.soft[0], a0: 0.34, a1: 0.05, wind: 0.1, delay: at })); } }
      else if (k === 'shell') { const e = fly('shell', from, to, d, ms, { arc: far * 0.05, size: 0.8 + s * 0.3 }); trail(e, 16, (p, t, at) => part(once, p[0], p[1], p[2], { life: rand(0.3, 0.6), s0: 0.014 * s, s1: 0.055 * s, c0: SMOKE.soft[0], a0: 0.45, a1: 0.05, wind: 0.1, delay: at })); part(once, x, y, z, { mode: 2, v: [(to[0] - x) / ms, (to[1] - y) / ms, (to[2] - z) / ms], life: ms, s0: 0.03, c0: '#ffdf9a', c1: '#ff9a3c', glow: 7, add: 1, len: 2.2, delay: d }); }
      else if (k === 'rocket') { const n = o.n || (s > 1.5 ? 4 : 2); for (let i = 0; i < n; i++) { const late = i / n * 0.25 * ms, e = fly('rocket', near(from, 0.07), near(to, 0.2), d + late, ms - late, { arc: far * rand(0.16, 0.3), size: 0.7 + s * 0.22 }); trail(e, 64, (p, t, at) => { part(once, p[0] + rand(-0.012, 0.012), p[1] + rand(-0.012, 0.012), p[2], { life: rand(0.6, 1.5), s0: rand(0.035, 0.06), s1: rand(0.1, 0.16), c0: SMOKE.powder[0], c1: SMOKE.powder[1], a0: 0.36, a1: 0.05, spin: rand(-1, 1), wind: 0.14, delay: at }); part(once, p[0], p[1], p[2], { mode: 3, life: 0.035, s0: 0.075, c0: '#ff9d45', glow: 6, add: 1, delay: at }); }); } }
      else { const n = o.n || 4; for (let i = 0; i < n; i++) fly('bomb', [x + rand(-0.12, 0.12), y, z + rand(-0.12, 0.12)], near(to, 0.28), d + i / n * 0.3 * ms, ms * 0.7, { arc: 0, size: 1.1, drop: true }); }
      return true;
    }
    function hit(x, y, z, o, d, s) {
      const k = o.attack, big = k === 'shell' || k === 'rocket' || k === 'bomb', sea = wet(x, z); if (sea) often('p', x, z, 0.3); // the splash that is asked for next to this one is already part of it
      if (big) { blast(x, y, z, k === 'bomb' ? 0.85 : 0.5 + s * 0.12, d); if (k !== 'shell') for (let i = 0; i < 3; i++) { const a = rand(0, TAU), r = rand(0.15, 0.32), qx = x + cos(a) * r, qz = z + sin(a) * r, e = d + rand(0.05, 0.16); flames(qx, y, qz, 0.5, e, 4); smoke(qx, y, qz, 0.5, e, 3, SMOKE.dark); glow(qx, y, qz, 0.35, e, 0.12, '#ffcf8a', 11); } }
      else if (k === 'ball') { if (sea) splash(x, z, 0.5 + s * 0.3, d); else { dust(x, y, z, 0.5 + s * 0.25, d, 8, earth(x, z)); flat(marks, 1, x, z, { life: 0.4, s0: 0.05, s1: 0.3 * s, c: earth(x, z), a: 0.35, delay: d }); } chips(x, y, z, 0.7 + s * 0.15, d, 7, ['#7a6a52', '#a08a66', '#5a5148']); sparks(x, y, z, 0.6, d, 5); if (s > 2 && !sea) { glow(x, y, z, 0.3, d, 0.12, '#ffc27a', 5); flames(x, y, z, 0.42, d, 5); smoke(x, y + 0.05, z, 0.62, d + 0.03, 5, ['#8a7a66', '#cbbfae'], { life: 1.1 }); } /* a gun on a wall */ }
      else if (k === 'bullets') some(9, i => { const qx = x + rand(-0.2, 0.2), qz = z + rand(-0.2, 0.2), e = d + i * 0.018; sparks(qx, y, qz, 0.42, e, 2); if (sea) part(once, qx, 0.01, qz, { mode: 3, v: [0, 1.1, 0], life: 0.35, s0: 0.02, s1: 0.03, c0: '#eef8fa', a0: 0.8, lift: -5, delay: e }); else dust(qx, ground(qx, qz), qz, 0.34, e, 2, earth(qx, qz)); });
      else if (k === 'arrow') { if (sea) splash(x, z, 0.35, d); else dust(x, ground(x, z), z, 0.55, d, 6, earth(x, z)); chips(x, y, z, 0.5, d, 4, ['#c9a878', '#8a6a42', '#efe9da'], 1); }
      else { sparks(x, y, z, 0.75 + s * 0.12, d, 14, '#ffc873', o.yaw); glow(x, y, z, 0.16 + 0.05 * s, d, 0.1, '#ffe2a8', 7); if (sea) splash(x, z, 0.5, d); else dust(x, ground(x, z), z, 0.5 + s * 0.15, d, 7, earth(x, z)); }
      return true;
    }
    function muzzle(x, y, z, o, d, s) {
      const k = o.attack, yaw = o.yaw || 0; if (k === 'arrow' || k === 'melee' || k === 'bomb') return true; const q = k === 'bullets' ? 0.45 : k === 'ball' && s < 1.5 ? 0.75 : k === 'rocket' ? 1 : 0.7 + s * 0.3;
      glow(x, y, z, 0.2 * q, d, 0.08, '#ffc97c', 9); lit(x, z, 0.7 * q, d, 0.14, '#ffb050', 0.9); if (k === 'bullets') { for (let i = 0; i < 4; i++) { jet(x, y, z, yaw, 0.35, d + i * 0.06, 1, SMOKE.soft); glow(x, y, z, 0.12, d + i * 0.06, 0.04, '#ffd48a', 9); } return true; }
      if (k === 'rocket') jet(x, y, z, yaw + Math.PI, 0.9, d, 9, SMOKE.powder); else { jet(x, y, z, yaw, q, d, 10, SMOKE.powder); sparks(x, y, z, 0.5 * q, d, 4, '#ff9a3c', yaw); } return true;
    }
    function confetti(x, y, z, o, d) {
      const colors = o.colors || ['#e8413a', '#ffcf45', '#4a90d9', '#f4f0e6', '#5bb85b', '#d86ac0']; for (let b = 0; b < 3; b++) some(60, () => { const a = rand(0, TAU), q = rand(0.1, 0.75); part(once, x + cos(a) * 0.08, y + 0.35, z + sin(a) * 0.08, { mode: 4, v: [cos(a) * q * 2.1, rand(1.9, 3.7), sin(a) * q * 2.1], life: rand(2, 3.4), s0: rand(0.034, 0.052), c0: pickOne(colors), spin: rand(-11, 11), drag: 1.7, lift: -1.25, wind: 0.12, len: rand(0.45, 0.8), delay: d + b * 0.42 + rand(0, 0.12) }); });
      for (let b = 0; b < 4; b++) { const a = b * 1.9 + 0.6, px = x + cos(a) * 0.45, pz = z + sin(a) * 0.45, py = y + rand(1.25, 1.7), e = d + 0.3 + b * 0.36, c = pickOne(['#ffcf6a', '#ff8a6a', '#9ad0ff', '#c8ff9a']); part(once, px, y + 0.3, pz, { mode: 2, v: [0, (py - y - 0.3) / 0.28, 0], life: 0.28, s0: 0.014, c0: GOLD, glow: 7, add: 1, len: 1, delay: e - 0.28 }); glow(px, py, pz, 0.5, e, 0.2, c, 6);
        some(34, i => { const u = 1 - (i + 0.5) / 17, r = sqrt(max(0, 1 - u * u)), t = i * 2.4; part(once, px, py, pz, { mode: 2, v: [cos(t) * r * 1.5, u * 1.5, sin(t) * r * 1.5], life: rand(0.6, 0.95), s0: 0.014, s1: 0.006, c0: '#fff1cf', c1: c, glow: 6, add: 1, drag: 3, lift: -0.9, len: 2.2, delay: e }); }); }
      gold(x, y, z, 1.4, d, 20); return true;
    }
    const gold = (x, y, z, s, d, n) => some(n, () => { const a = rand(0, TAU), q = sqrt(R()) * 0.42 * s; part(once, x + cos(a) * q, y + rand(0.02, 0.3) * s, z + sin(a) * q, { mode: 6, v: [0, rand(0.12, 0.42), 0], life: rand(0.6, 1.3), s0: rand(0.05, 0.095), c0: GOLD, glow: 4, add: 1, delay: d + rand(0, 0.5) }); });
    function pillar(x, y, z, o, d) {
      const c = o.color || '#ffd98a'; part(once, x, y, z, { mode: 7, life: 2.4, s0: 0.85, s1: 0.3, c0: '#fff0c4', c1: c, glow: 2.4, add: 1, len: 5, delay: d }); flat(marks, 5, x, z, { life: 1.9, s0: 0.15, s1: 1.15, c: '#ffd98a', glow: 2.1, delay: d }); flat(marks, 4, x, z, { life: 1.6, s0: 1.3, c: '#ffc66a', glow: 0.8, delay: d });
      some(34, () => { const a = rand(0, TAU), q = rand(0.05, 0.55); part(once, x + cos(a) * q, y + rand(0, 0.15), z + sin(a) * q, { mode: 3, v: [-sin(a) * 0.25, rand(0.35, 1.3), cos(a) * 0.25], life: rand(0.9, 1.9), s0: rand(0.018, 0.034), s1: 0.01, c0: '#ffe9b4', glow: 5, add: 1, delay: d + rand(0, 0.6) }); }); dust(x, y, z, 0.9, d, 10, earth(x, z)); return true;
    }
    function launch(x, y, z, o, d) { // engines, a slow start, a pillar of smoke that stays
      const ms = max(1.2, (o.ms || 2600) / 1000), e = fly('ship', [x, y, z], null, d + 0.25, ms, { up: 11, size: o.scale || 1 }); glow(x, y + 0.05, z, 0.9, d, 0.5, '#ffc070', 9); lit(x, z, 2, d, 0.9, '#ff9a3c', 1.5);
      some(34, i => { const a = i * 2.4, q = rand(0.7, 2); part(once, x, y + 0.05, z, { v: [cos(a) * q, rand(0.02, 0.3), sin(a) * q], life: rand(1.6, 3), s0: 0.09, s1: rand(0.3, 0.5), c0: '#f0dcc0', c1: WHITE, a0: 0.85, a1: 0.2, spin: rand(-0.6, 0.6), drag: 2.6, lift: 0.15, wind: 0.1, delay: d + rand(0, 0.8) }); });
      trail(e, 70, (p, t, at) => { part(once, p[0], p[1] - 0.06, p[2], { life: rand(1.3, 2.6), s0: 0.06, s1: rand(0.18, 0.3), v: [rand(-0.1, 0.1), -0.4, rand(-0.1, 0.1)], c0: '#f6e2c4', c1: WHITE, a0: 0.8, a1: 0.12, drag: 2, wind: 0.13, delay: at }); part(once, p[0], p[1] - 0.12, p[2], { mode: 1, v: [0, -1.6, 0], life: 0.16, s0: 0.075, s1: 0.05, c0: FIRE, glow: 15, add: 0.7, delay: at }); part(once, p[0], p[1] - 0.1, p[2], { mode: 3, life: 0.07, s0: 0.3, c0: '#ffb060', glow: 7, add: 1, delay: at }); }); return true;
    }
    const trails = new Map(); // ship → where its wake ended last
    const last = new Map(); // where wakes and dust were made last, so that a call per frame does not fill the buffer
    function often(kind, x, z, gap) { const key = kind + Math.round(x * 2) + ',' + Math.round(z * 2), l = last.get(key); if (l && clock - l.t < 0.5 && hypot(l.x - x, l.z - z) < gap) return true; if (last.size > 300) last.clear(); last.set(key, { x, z, t: clock }); return false; }

    const KINDS = {
      muzzle, shot, hit, pillar, confetti, launch,
      dust(x, y, z, o, d, s) { if (wet(x, z)) return true; if (often('d', x, z, 0.05 + s * 0.02)) return true; const a = o.yaw || 0, c = earth(x, z); some(1 + s, () => part(once, x - sin(a) * 0.06 + rand(-0.1, 0.1), ground(x, z) + 0.02, z - cos(a) * 0.06 + rand(-0.1, 0.1), { v: [-sin(a) * 0.14 + rand(-0.1, 0.1), rand(0.06, 0.2), -cos(a) * 0.14 + rand(-0.1, 0.1)], life: rand(0.45, 0.95), s0: 0.03 * sqrt(s), s1: rand(0.09, 0.14) * sqrt(s), c0: c, c1: c, a0: 0.42, a1: 0.08, spin: rand(-1, 1), drag: 2.5, wind: 0.08, delay: d })); return true; },
      wake(x, y, z, o, d, s) { // called every frame with the same id: lays a piece from the last place to this one
        const id = o.id === undefined ? 0 : o.id, l = trails.get(id), t = clock + d, far = l ? hypot(x - l.x, z - l.z) : 9; if (!l || far > 1.5 || t - l.t > 0.4 || t < l.t) { if (trails.size > 200) trails.clear(); trails.set(id, { x, z, t, mx: x, mz: z, now: t }); return true; } const k = 1 - Math.exp(-(t - l.now) / 0.05); l.now = t; x = l.mx += (x - l.mx) * k; z = l.mz += (z - l.mz) * k; /* a ship does not turn on the spot: round corners */ if (hypot(x - l.x, z - l.z) < 0.1) return true;
        flat(marks, 2, (x + l.x) / 2, (z + l.z) / 2, { yaw: atan2(x - l.x, z - l.z), life: 1.5, s0: 0.36 * (0.8 + 0.2 * s), len: hypot(x - l.x, z - l.z) / 2 + 0.004, glow: 0.8 + 0.2 * s, span: t - l.t, a: 0.8, delay: d }); l.x = x; l.z = z; l.t = t; return true;
      },
      splash(x, y, z, o, d, s) { if (!often('p', x, z, 0.3)) splash(x, z, 0.5 + 0.35 * s, d); return true; },
      death(x, y, z, o, d, s) { const t = o.type || ''; if (SHIPS.test(t)) { blast(x, 0.1, z, 0.75, d); splash(x, z, 1.5, d + 0.25); smoke(x, 0.15, z, 1, d + 0.2, 8, SMOKE.coal); } else if (MACHINES.test(t)) { blast(x, y, z, 0.85, d); smoke(x, y + 0.1, z, 0.9, d + 0.25, 8, SMOKE.coal, { life: 2.4 }); } else if (wet(x, z)) splash(x, z, 1, d); else { dust(x, ground(x, z), z, 1, d, 14, earth(x, z)); smoke(x, y, z, 0.55, d, 4, [earth(x, z), SMOKE.soft[1]], { a0: 0.4 }); } return true; },
      blast(x, y, z, o, d, s) { blast(x, y, z, 0.55 + s * 0.35, d); if (s > 2) for (let i = 0; i < 4; i++) { const a = i * 1.7, r = 0.38; blast(x + cos(a) * r, y, z + sin(a) * r, 0.6, d + 0.12 + i * 0.1); } return true; },
      build(x, y, z, o, d, s) { const c = wet(x, z) ? '#e6eef0' : earth(x, z), r = 0.16 + s * 0.11; some(8 + s * 4, i => { const a = i * 2.4; part(once, x + cos(a) * r, y + 0.02, z + sin(a) * r, { v: [cos(a) * 0.45, rand(0.06, 0.22), sin(a) * 0.45], life: rand(0.7, 1.3), s0: 0.06, s1: rand(0.14, 0.22), c0: c, c1: c, a0: 0.55, a1: 0.1, spin: rand(-1, 1), drag: 3.2, wind: 0.08, delay: d }); }); gold(x, y, z, 0.6 + s * 0.3, d + 0.15, 9); return true; },
      ring(x, y, z, o, d, s) { flat(marks, 1, x, z, { life: 0.9, s0: 0.1, s1: 0.55 + 0.3 * s, c: o.color || GOLD, glow: 1.3, a: 0.95, delay: d }); flat(marks, 1, x, z, { life: 1.1, s0: 0.05, s1: 0.4 + 0.2 * s, c: o.color || GOLD, glow: 1, a: 0.6, delay: d + 0.14 }); return true; },
      gold(x, y, z, o, d, s) { gold(x, y, z, 0.6 + s * 0.35, d, 16); lit(x, z, 0.8, d, 0.9, '#ffc66a', 0.6); return true; },
      smoke(x, y, z, o, d, s) { smoke(x, y, z, s, d, 8, o.color ? [o.color, o.color] : SMOKE.soft); return true; }, fire(x, y, z, o, d, s) { flames(x, y, z, s, d, 8); smoke(x, y + 0.15 * s, z, s, d + 0.15, 4, SMOKE.dark); lit(x, z, s, d, 0.5, '#ff9a3c', 0.8); return true; }, sparks(x, y, z, o, d, s) { sparks(x, y, z, s, d, o.n || 14, o.color); return true; },
    };
    function emit(kind, x, y, z, o = {}) { const f = KINDS[kind]; if (!f || calm || !isFinite(x + y + z)) return false; if (hold !== null) holdAt = clock; return f(x, y, z, o, max(0, o.delay || 0) / 1000, o.size || 1) !== false; }

    // ---------- what goes on all the time ----------
    const puff = (x, y, z, n, o) => { for (let i = 0; i < n; i++) part(loop, x, y, z, { ...o, life: o.life * (1 + R() * 0.25), phase: (i + R() * 0.5) / n + o.at, spin: rand(-0.4, 0.4) }); };
    function ambient() { // written anew when the map or the list of chimneys changes
      dirty = false; loop.reset(); coast = []; if (!v || !world.standing) { dirty = true; return; } const s = v.state, room = k => loop.used + k < loop.cap;
      for (const e of list) { if (e.seen === false || (e.tile != null && (!v.vis[e.tile] || s.tiles[e.tile].f === 'volcano'))) continue; const q = clamp(e.size || 1, 0.4, 6), at = R(), { x, y, z } = e;
        if (e.kind === 'smoke' && room(16)) puff(x, y, z, q > 2.5 ? 16 : 11, { v: [0.008, 0.095 * sqrt(q), 0], life: q > 2.5 ? 5.5 : 4, s0: 0.017 * sqrt(q), s1: 0.085 * sqrt(q), c0: q > 2.5 ? '#9a948d' : '#cfcac2', c1: '#f0eeea', a0: 0.42, a1: 0.07, wind: 0.06, lift: 0.01, at });
        else if (e.kind === 'steam' && room(16)) { puff(x, y, z, 9, { v: [0, 0.5 * sqrt(q), 0], life: 2, s0: 0.014 * q, s1: 0.085 * q, c0: '#ffffff', a0: 0.6, a1: 0.06, drag: 1.3, wind: 0.09, at }); }
        else if (e.kind === 'fire' && room(8)) { puff(x, y, z, 5, { mode: 1, v: [0, 0.11 * sqrt(q), 0], life: 0.6, s0: 0.018 * q, s1: 0.01 * q, c0: FIRE, glow: 8, add: 0.45, at }); puff(x, y + 0.02 * q, z, 3, { v: [0, 0.14, 0], life: 2.4, s0: 0.014 * q, s1: 0.05 * q, c0: '#9a948c', c1: '#d8d4cc', a0: 0.3, a1: 0.04, wind: 0.07, at }); }
        else if (e.kind === 'burn' && room(90)) { for (let k = 0; k < 3; k++) { const a = k * 2.1 + at * 6, r = 0.035 * k * sqrt(q); puff(x + cos(a) * r, y + 0.01, z + sin(a) * r, 8, { mode: 1, v: [0, 0.19 * sqrt(q), 0], life: 0.8, s0: 0.05 * sqrt(q), s1: 0.022 * sqrt(q), c0: FIRE, glow: 8, add: 0.35, wind: 0.05, at: R() }); } puff(x, y + 0.12, z, 15, { v: [0, 0.3, 0], life: 4.2, s0: 0.055 * sqrt(q), s1: 0.17 * sqrt(q), c0: '#37312d', c1: '#8f8982', a0: 0.62, a1: 0.05, wind: 0.13, at }); puff(x, y + 0.05, z, 1, { mode: 3, life: 1, s0: 0.3, c0: '#ff8a34', glow: 0.5, add: 1, at }); }
      }
      const N = s.tiles.length; for (let i = 0; i < N; i++) { if (!v.vis[i]) continue; const t = s.tiles[i], c = world.center[i], h = fract(sin(i * 91.7) * 4375.5); if (!room(40)) break;
        if (t.f === 'volcano') { const y = ground(c.x, c.y); puff(c.x, y + 0.12, c.y, 14, { v: [0, 0.34, 0], life: 6, s0: 0.1, s1: 0.42, c0: '#5b5450', c1: '#b9b4ae', a0: 0.62, a1: 0.06, wind: 0.11, at: h }); puff(c.x, y + 0.02, c.y, 2, { mode: 3, life: 3, s0: 0.3, s1: 0.34, c0: '#ff7a2a', glow: 1.8, add: 1, at: h }); puff(c.x, y + 0.08, c.y, 7, { mode: 2, v: [0.05, 1.1, 0.08], life: 1.1, s0: 0.014, c0: '#ffc46a', c1: '#ff5a1a', glow: 7, add: 1, lift: -1.7, len: 1.5, at: h }); }
        else if (t.t === 'mountain' && t.f !== 'volcano' && h < 0.5) puff(c.x + h - 0.55, 1 + h * 0.5, c.y + 0.02, 2, { mode: 5, v: [0.013, 0.002, 0.002], life: 46, s0: 0.3, s1: 0.42, c0: '#ffffff', a0: 0.24, len: 2.2, at: h }); // stays with its mountain: the tiles next to it must be easy to read
        if (t.r === 'whales') { puff(c.x + 0.16, 0.06, c.y + 0.12, 7, { v: [0, 0.75, 0], life: 1.3, s0: 0.015, s1: 0.07, c0: '#ffffff', a0: 0.6, a1: 0.05, drag: 2, lift: -0.5, at: 0 }); }
        else if (t.r === 'gems' || t.r === 'goldore') for (let k = 0; k < 3; k++) { const a = h * 40 + k * 2.3; puff(c.x + cos(a) * 0.42, ground(c.x + cos(a) * 0.42, c.y + sin(a) * 0.36) + 0.1, c.y + sin(a) * 0.36, 1, { mode: 6, life: 2.6 + k, s0: 0.055, c0: t.r === 'gems' ? '#e9c8ff' : '#ffe08a', glow: 2.6, add: 1, at: h + k * 0.37 }); }
      }
      for (const id in s.cities) { const c = s.cities[id]; if (v.vis[c.at] && FT.hex && FT.hex.neighbors(c.at).some(j => s.tiles[j].t === 'water')) coast.push(world.center[c.at]); }
    }

    // Birds and butterflies: real little models, moved here. Flocks cross the sky in a wide room round the camera.
    let crew = null; const ROOM = 40, FLOCKS = tier ? 5 : 3, WINGS = ['#f6b73c', '#f4f1e4', '#6fa8e8', '#e8743c'].map(c => pack(c));
    const team = () => crew = { white: g.batch(SHAPES.bird(true), 64), dark: g.batch(SHAPES.bird(false), 64), butterfly: g.batch(SHAPES.butterfly(), 32) }, air = {};
    function birds(f) {
      const t = f.time, b = crew, far = 1 - clamp((f.zoom - 0.72) / 0.2, 0, 1), put = (to, x, y, z, yaw, roll, s, flap, k) => { const o = to.add(x, y, z, s, yaw, 0), d = to.data; d[o + 6] = roll; d[o + 8] = flap; d[o + 9] = k; return o; }; b.white.clear(); b.dark.clear(); b.butterfly.clear(); if (calm) return;
      if (far > 0.02) for (let k = 0; k < FLOCKS; k++) {
        const h = fract(sin(k * 12.99 + 4) * 437.58), a = k * 2.1 + h, n = 6 + k % 4 * 2, sp = 0.85 + h * 0.4, bend = sin(t * 0.11 + k * 2) * 0.35, yaw = a + bend, dx = sin(a), dz = cos(a), s = (0.95 + h * 0.3) * far; let x = h * 90 + dx * sp * t, z = k * 31.7 + dz * sp * t, side = -cos(t * 0.11 + k * 2) * 0.35 / 0.11 * sp; x += dz * side; z -= dx * side;
        x = f.focus[0] + fract((x - f.focus[0]) / ROOM) * ROOM - ROOM / 2; z = f.focus[2] + fract((z - f.focus[2]) / ROOM) * ROOM - ROOM / 2; const to = k % 3 === 2 ? b.dark : b.white;
        for (let i = 0; i < n; i++) { const wing = i % 2 ? 1 : -1, row = floor((i + 1) / 2), q = fract(sin(i * 7.7 + k) * 91.7), ox = wing * row * 0.17 + sin(t * 0.8 + i) * 0.025, oz = -row * 0.15 + q * 0.05, glide = clamp(sin(t * 0.5 + k + q * 0.8) * 2 + 1, 0.12, 1), on = FT.hex ? FT.hex.fromPoint(x + cos(yaw) * ox + sin(yaw) * oz, z - sin(yaw) * ox + cos(yaw) * oz) : -1; if (on < 0 || !world.known(on)) continue; /* not over the paper */ put(to, x + cos(yaw) * ox + sin(yaw) * oz, 2.45 + h * 0.5 + sin(t * 0.9 + i * 2) * 0.03, z - sin(yaw) * ox + cos(yaw) * oz, yaw, 0, s, t * (9 + q * 2) + i * 1.3, 0.85 * glide); }
      }
      if (far > 0.02) for (let c = 0; c < coast.length && c < 8; c++) for (let i = 0; i < 3; i++) { const p = coast[c], q = fract(sin(i * 5.1 + c * 3.3) * 77.7), r = 0.55 + q * 0.45, w = (0.42 + q * 0.2) * (i % 2 ? 1 : -1), a = t * w + i * 2.1 + c; put(b.white, p.x + cos(a) * r, 1.15 + q * 0.35 + sin(t * 0.6 + i) * 0.06, p.y + sin(a) * r * 0.9, atan2(-sin(a) * w, cos(a) * w), w > 0 ? 0.35 : -0.35, 0.72 * far, t * 8 + i * 2, 0.25 + 0.6 * max(0, sin(t * 0.7 + i * 2))); } // gulls over harbours
      if (f.zoom < 0.42 && v && tier) { let n = 0; const s = v.state, near = 1 - clamp((f.zoom - 0.3) / 0.12, 0, 1); for (const i of world.visible) { const q = s.tiles[i]; if (n > 20 || !v.vis[i] || q.t !== 'grass' || q.d || fract(sin(i * 3.17) * 917.3) > 0.45) continue; const c = world.center[i]; for (let k = 0; k < 2; k++, n++) { const u = t * 0.45 + i * 1.7 + k * 3, x = c.x + sin(u) * 0.4 + sin(u * 2.3) * 0.13, z = c.y + cos(u * 0.83) * 0.36 + sin(u * 1.9) * 0.1, o = put(b.butterfly, x, ground(x, z) + 0.1 + 0.05 * sin(u * 3.1) + 0.03 * sin(u * 7), z, atan2(cos(u), -sin(u * 0.83)), 0, 1.25 * near, t * 17 + k * 2 + i, 1.7); b.butterfly.ints[o + 16] = WINGS[(i + k) % 4]; } } }
    }
    const P0 = [], P1 = [], batches = () => crew ? [crew.white, crew.dark, crew.butterfly] : [];
    function flying() { // things in the air right now
      for (const k in air) air[k].clear(); if (!flights.length) return false;
      flights = flights.filter(e => clock < e.t0 + e.ms); for (const e of flights) {
        let t = (clock - e.t0) / e.ms; if (t < 0) continue; const b = air[e.kind] || (air[e.kind] = g.batch(SHAPES[e.kind](), 24)), drop = e.drop; along(e, t, P0); along(e, min(1, t + 0.02), P1); if (drop) { const q = t * t; P0[1] = lerp(e.a[1], e.b[1], q); P1[1] = lerp(e.a[1], e.b[1], (t + 0.02) * (t + 0.02)); }
        const i = FT.hex && v ? FT.hex.fromPoint(P0[0], P0[2]) : -1; if (v && i >= 0 && !v.vis[i]) continue; // nothing flies where nobody looks
        const dx = P1[0] - P0[0], dy = P1[1] - P0[1], dz = P1[2] - P0[2], o = b.add(P0[0], P0[1], P0[2], e.size, e.up ? 0.4 : atan2(dx, dz), 0), d = b.data; d[o + 5] = e.up ? 0 : e.spin ? e.spin * t : -atan2(dy, hypot(dx, dz)); if (e.up) d[o + 6] = -t * t * 0.3;
      }
      return flights.length > 0;
    }

    const api = {
      emit, kinds: Object.keys(KINDS), get hold() { return hold; }, set hold(s) { hold = s; holdAt = clock; }, get stats() { return { particles: once.used, standing: loop.used, marks: marks.used, flights: flights.length }; },
      sources(l) { list = l || []; dirty = true; },
      view(n) { v = n; dirty = true; },
      event(e, at, ms) { if (calm || !at || !v) return; const i = FT.hex ? FT.hex.fromPoint(at.x, at.z) : -1, s = ctx.anim && ctx.anim.vis || v.vis; if (i >= 0 && !s[i]) return; const y = ground(at.x, at.z); if (e.k === 'found') pillar(at.x, y, at.z, {}, 0); else if (e.k === 'wonder') confetti(at.x, y, at.z, {}, 0); },
      update(f) {
        calm = f.calm; if (!painted) { puffs.paint(); gl.enable(gl.DEPTH_TEST); painted = true; team(); } if (hold === null) clock += min(f.dt, 0.05); else clock = holdAt + hold;
        if (clock > once.until && once.used) once.reset(); if (clock > marks.until && marks.used) marks.reset(); if (!once.used && !marks.used && !flights.length && clock > 600 && hold === null) { clock = 0; last.clear(); } // keeps the numbers small and exact
        if (dirty && !(v && v.playing && Math.abs(clock - ambientAt) < 1)) { ambientAt = clock; ambient(); } /* in a turn not at every step: up to 8 ms */ birds(f); return flying();
      },
      shadow() { world.model.shadow.use(); for (const k in air) air[k].draw(); },
      opaque() { gl.disable(gl.CULL_FACE); world.model.main.use(); for (const b of batches()) b.draw(); for (const k in air) air[k].draw(); gl.enable(gl.CULL_FACE); },
      clear(f) {
        if (!painted) return; gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        const go = (b, n) => { b.send(); gl.bindVertexArray(b.vao); if (n) gl.drawArraysInstanced(gl.TRIANGLES, 0, n, b.used); else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.used); g.stats.draws++; g.stats.tris += b.used * (n ? n / 3 : 2); };
        if (!warm) { warm = true; gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 1, 1); for (const [p, b, n] of [[P.flat, marks, 864], [P.part, once, 0]]) { p.use().set('uNow', clock).tex('uPuff', puffs); const u = b.used; b.used = 1; go(b, n); b.used = u; } gl.disable(gl.SCISSOR_TEST); } // the card prepares a shader at its first use: now, in one pixel, and not in the middle of the first fight
        if (marks.used) { P.flat.use().set('uNow', clock); go(marks, 864); }
        if (!calm && tier) { const near = 1 - clamp((f.zoom - 0.45) / 0.25, 0, 1), snow = 1 - clamp((f.zoom - 0.6) / 0.3, 0, 1), wide = clamp(f.dist * 0.95, 7, 26), air = (kind, n, room) => { P.air.use().set('uKind', kind).set('uRoom', room); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.round(n * few)); g.stats.draws++; }; gl.bindVertexArray(nothing); if (near > 0) air(0, 260, [min(wide, 12), 1.1, 0.011, near * 0.8]); if (snow > 0) { air(1, 1500, [wide, 1.7, 0.0125, snow * 0.85]); air(2, 1500, [wide, 2, 0.0045, snow * 0.5]); } }
        P.part.use().set('uNow', clock).tex('uPuff', puffs); for (const b of [loop, once]) if (b.used) go(b);
        gl.bindVertexArray(null); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      },
      resize() {}, free() { for (const b of [once, loop, marks]) b.free(); gl.deleteVertexArray(nothing); for (const b of [...batches(), ...Object.values(air)]) { b.mesh.free(); b.free(); } puffs.free(); for (const k in P) P[k].free(); },
    };
    let warm = false, ambientAt = -9; const nothing = gl.createVertexArray(); api.destroy = api.free; api.draw = pass => api[pass] && api[pass](); return api;
  }

  GL.fx = { create, SHAPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
