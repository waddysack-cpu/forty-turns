// Every unit of both modes as small 3D figures. Pure geometry from the mesh builder in core.js (no GL calls, runs in Node too).
//
//   FT.gl.units.model(part, { lod: 0|1, seed }) → geo of ONE figure, vehicle, ship, gun or plane (cached: never change it)
//   FT.gl.units.squad(type) → [{ part, x, z, rot, scale, phase, seed }]   `part` and `seed` go into model(); turn by rot, scale and move with the instance matrix
//   FT.gl.units.info(type)  → { speed, stride, attack, hit, ms, muzzle: [x, y, z], height, hovers, altitude, domain }
//   FT.gl.units.types, .afloat(type) (the boat that carries a land unit at sea, also a type for squad and info), .MOTION_GLSL
//
// The FRONT of every model is +z (south). y = 0 is the ground, or the water line of a ship. Aircraft are built at their height
// over the ground (info.altitude): subtract it to park one.
//
// MOTION. Every vertex carries its own pivot, so one draw call moves riders, four horse legs and eight wheels.
//   geo.fx[a]   = the motion group of SPEC-3D (0-9), for shaders that only know the groups
//   geo.piv.xyz = pivot in the figure's space, geo.piv.w = axis + 4096 * (joint + 64 * body); GL.axisOf still reads the axis from it.
//   joint = what this part does (leg, sword arm, wheel, rotor, flag …), body = how the whole thing moves (on foot, horse, ship …).
// MOTION_GLSL has the function for the vertex shader; GL.modelProgram(g, 'unit', FT.gl.units.MOTION) makes the program with it.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const PI = Math.PI, TAU = PI * 2, { sin, cos, min, max, abs } = Math;

  // ---------- joints and bodies: the numbers are shared with the shader ----------
  const J = {
    NONE: 0, HEAD: 1, ARM_L: 2, ARM_R: 3, LEG_L: 4, LEG_R: 5, SLASH: 6, THRUST: 7, DRAW: 8, GUN_UP: 9, GUN_LOW: 10, RECOIL: 11, CATA: 12,
    WHEEL: 13, PROP: 14, HLEG_FL: 15, HLEG_FR: 16, HLEG_BL: 17, HLEG_BR: 18, HHEAD: 19, CLOTH: 20, TAIL: 21, OAR: 22, SLING: 23, RADAR: 24,
    FLASH: 25, LOADED: 26, STRING: 27, WORK: 28, SWAY: 29, MLEG_L: 30, MLEG_R: 31,
    UP_FLASH: 32, LOW_FLASH: 33, LOW_LOADED: 34, SLING_LOADED: 35, // the flash or missile of something that is itself held in a moving hand
  };
  const NESTED = { '9/25': 32, '10/25': 33, '10/26': 34, '23/26': 35, '7/20': 7, '1/20': 1 }; // parent / child; pennons and feathers simply stay on the lance and the head
  const B = { NONE: 0, FOOT: 1, SHOOT: 2, HORSE: 3, SHIP: 4, PLANE: 5, HELI: 6, TANK: 7, MECH: 8, BALLOON: 9, DOG: 10, OX: 11, GUN: 12, CART: 13 };
  const GROUP = [0, 9, 7, 8, 5, 6, 8, 8, 8, 8, 8, 8, 8, 3, 3, 5, 6, 6, 5, 9, 2, 2, 3, 8, 3, 0, 0, 0, 8, 1, 5, 6, 8, 8, 8, 8]; // joint → group of the spec

  const MOTION_GLSL = `
// unitMotion(p, n, piv, time, walk, attack, phase [, steps]): moves one vertex of a unit model. Call it before the instance matrix.
//   p, n    position and normal from the geometry          piv     the vec4 attribute geo.piv (highp)
//   time    seconds (wrap it at a few hundred)             walk    0 stands … 1 moves (fade it over about 0.2 s)
//   attack  0 rest … 1 blow or shot is over; the blow lands at info.hit. 0 and 1 are the same pose.
//   phase   0..1, different for every figure of a squad, so that they do not move in step
//   steps   optional: how far the legs and wheels have turned, 2 pi for each info.stride travelled, so that feet do not slide. 0 = by time.
vec3 uTurn(vec3 v, vec3 a, float t) { float c = cos(t), s = sin(t); return v * c + cross(a, v) * s + a * dot(a, v) * (1. - c); }
void unitMotion(inout vec3 p, inout vec3 n, vec4 piv, float time, float walk, float attack, float phase, float steps) {
  float rig = floor(piv.w / 4096. + .0001), ax = piv.w - rig * 4096., body = floor(rig / 64.), joint = rig - body * 64.;
  if (rig < .5) return;
  const vec3 X = vec3(1., 0., 0.), Y = vec3(0., 1., 0.), Z = vec3(0., 0., 1.);
  float az = floor(ax / 64.) * .09817477, el = (mod(ax, 64.) - 16.) * .09817477;
  vec3 axis = vec3(cos(az) * cos(el), sin(el), sin(az) * cos(el)), q = p - piv.xyz, off = vec3(0.);
  float ph = phase * 6.2831853, a = clamp(attack * 1.2 - phase * .2, 0., 1.), idle = 1. - walk;      // the squad strikes one after another
  float windup = smoothstep(0., .3, a) * (1. - smoothstep(.34, .44, a)), strike = smoothstep(.34, .44, a) * (1. - smoothstep(.55, 1., a));
  float aim = smoothstep(0., .26, a) * (1. - smoothstep(.68, 1., a)), kick = smoothstep(.34, .37, a) * (1. - smoothstep(.37, .62, a));
  float gait = body == 3. ? 12.5 : body == 10. ? 15. : body == 11. ? 5.5 : body == 8. ? 4.2 : 9., g = (steps > 0. ? steps : time * gait) + ph;
  float s = 0., knee = 0., len = length(q);                                                         // s = turn round the axis at the pivot

  bool gone = a > .36 && a < .8, lit = a > .345 && a < .43; float shown = joint < 31.5 ? 1. : joint < 33.5 ? float(lit) : float(!gone); // parts of a part: there or not
  joint = joint < 31.5 ? joint : joint < 32.5 ? 9. : joint < 34.5 ? 10. : 23.;

  if (joint < .5) {}
  else if (joint < 1.5) { float look = sin(time * .55 + ph * 3.); look = look * look * look * .55 * idle; q = uTurn(q, Y, look); n = uTurn(n, Y, look); }
  else if (joint < 2.5) s = sin(g) * .5 * walk + sin(time * 1.4 + ph) * .03;                        // arms and legs
  else if (joint < 3.5) s = -sin(g) * .5 * walk + sin(time * 1.4 + ph) * .03;
  else if (joint < 4.5) { s = -sin(g) * .62 * walk; knee = max(0., cos(g)) * walk; }
  else if (joint < 5.5) { s = sin(g) * .62 * walk; knee = max(0., -cos(g)) * walk; }
  else if (joint < 6.5) s = -1.55 * windup + .95 * strike + sin(g) * .14 * walk + sin(time * 1.5 + ph) * .04; // sword, axe
  else if (joint < 7.5) {                                                                           // spear, pike, lance
    s = 1.2 * aim - .05 * walk + sin(time * 1.3 + ph) * .025; float far = smoothstep(.02, .13, len); off = far * (Z * (.17 * strike - .06 * windup) + Y * .07 * aim);
  }
  else if (joint < 8.5) off.z = -smoothstep(0., .12, len) * (.02 * windup + .035 * strike);         // the hand on the bow string
  else if (joint < 10.5) {                                                                          // long guns: carried upright / held low
    bool up = joint < 9.5; float far = smoothstep(.02, .12, len);
    s = (up ? .92 : -.34) * aim - .16 * kick + sin(g) * .05 * walk + sin(time * 1.3 + ph) * .02;
    off = far * (Y * (up ? .085 : .045) * aim + Z * ((up ? .065 : .02) * aim - .035 * kick));
  }
  else if (joint < 11.5) off = -axis * .075 * kick;                                                  // barrel slides back
  else if (joint < 12.5) s = (body > 12.5 ? 2.3 : 1.5) * smoothstep(.3, .4, a) * (1. - smoothstep(.5, 1., a));            // throwing arm
  else if (joint < 13.5) s = steps > 0. ? steps * .55 : time * 5. * step(.02, walk);                                           // wheel
  else if (joint < 14.5) s = mod(time * 31. + ph, 6.2831853);                                       // propeller, rotor
  else if (joint < 18.5) {                                                                          // four legs
    float o = joint < 15.5 ? 0. : joint < 16.5 ? .7 : joint < 17.5 ? 3.3 : 4.; if (body != 3.) o = joint < 15.5 || joint > 17.5 ? 0. : 3.14;
    s = -sin(g + o) * (body == 11. ? .4 : .75) * walk; knee = max(0., cos(g + o)) * (joint < 16.5 ? 1.2 : .7) * (body == 11. ? .5 : 1.) * walk;
  }
  else if (joint < 19.5) s = sin(g + 1.) * .1 * walk + idle * (sin(time * .7 + ph) * .06 + max(0., sin(time * .31 + ph * 2.) - .6) * .9) - .3 * windup;
  else if (joint < 20.5) {                                                                          // cloth: pivot = where it is fixed
    vec3 along = normalize(q + vec3(1e-5)), side = normalize(cross(along, abs(along.y) > .8 ? X : Y)); float w = time * (5. + 3. * walk) + ph - len * 30., k = min(len * .22, .05);
    off = side * sin(w) * k; off.y += cos(w * .8) * k * .2; n = normalize(n - along * cos(w) * min(1., len * 8.) * .6 * sign(dot(n, side) + 1e-4));
  }
  else if (joint < 21.5) { off.x = sin(time * 2.1 + ph) * len * .2; off.z = -walk * len * .5; off.y = walk * len * (.4 + .14 * sin(g)); }
  else if (joint < 22.5) {                                                                          // oars: both sides together
    float side = piv.x < 0. ? -1. : 1., o = time * (2. + walk * 2.4), b = sin(o) * (.1 + .36 * walk) * side, c = cos(o) * (.05 + .17 * walk) * side;
    q = uTurn(uTurn(q, Z, c), Y, b); n = uTurn(uTurn(n, Z, c), Y, b);
  }
  else if (joint < 23.5) { float w = time * 4.5 + ph + 9. * aim; q = uTurn(q, Y, w); n = uTurn(n, Y, w); } // sling
  else if (joint < 24.5) s = time * 1.1 + ph;                                                       // radar
  else if (joint < 25.5) q *= smoothstep(.34, .355, a) * (1. - smoothstep(.37, .47, a));      // muzzle flash, nothing at rest
  else if (joint < 26.5) q *= 1. - smoothstep(.355, .365, a) * (1. - smoothstep(.72, .84, a));      // arrow or stone: gone while it flies
  else if (joint < 27.5) off.z = .075 * smoothstep(.35, .37, a) * (1. - smoothstep(.6, .85, a)) - .02 * windup; // middle of the bow string
  else if (joint < 28.5) s = -.6 * idle * pow(.5 + .5 * sin(time * 2.6 + ph), 2.) - .2 * walk;      // working arm
  else if (joint < 29.5) off.x = sin(time * 1.3 + ph) * q.y * q.y * .1;
  else if (joint < 30.5) { s = -sin(g) * .36 * walk; knee = max(0., cos(g)) * .6 * walk; }          // legs of the giant
  else { s = sin(g) * .36 * walk; knee = max(0., -cos(g)) * .6 * walk; }

  if (knee > 0.) { float ky = -piv.y * .48, w = 1. - smoothstep(ky - piv.y * .07, ky + piv.y * .07, q.y); vec3 k = vec3(0., ky, 0.); q = mix(q, uTurn(q - k, X, knee) + k, w); n = normalize(mix(n, uTurn(n, X, knee), w)); }
  q *= shown; if (s != 0.) { q = uTurn(q, axis, s); n = uTurn(n, axis, s); }
  p = piv.xyz + q + off;

  float lean = 0., roll = 0.;                                                                       // now the whole body
  if (body < 2.5) {                                                                                 // people
    p.y += abs(cos(g)) * .016 * walk + sin(time * 1.9 + ph) * .0022 * smoothstep(.12, .3, p.y); roll = sin(g) * .03 * walk;
    lean = .07 * walk; if (body < 1.5) { lean += .24 * strike - .1 * windup; p.z += .1 * strike - .03 * windup; } else { lean -= .07 * kick; p.z -= .012 * kick; }
  }
  else if (body < 3.5) { lean = sin(g + .9) * .085 * walk - .3 * windup + .05 * strike; p.y += (.5 + .5 * sin(g + 2.4)) * .045 * walk + .05 * windup; p.z += .17 * strike - .03 * windup; }
  else if (body < 4.5) { roll = sin(time * 1.1 + ph) * .035; lean = sin(time * .83 + ph) * .018 - .02 * walk; p.y += sin(time * 1.37 + ph) * .01; p.z -= .02 * kick; }
  else if (body < 5.5) { p.y -= .75; roll = sin(time * .9 + ph) * .1; lean = .22 * aim + sin(time * .7 + ph) * .03; p = uTurn(uTurn(p, Z, roll), X, lean); n = uTurn(uTurn(n, Z, roll), X, lean); p.y += .75 + sin(time * 1.2 + ph) * .025 - .06 * aim; p.z += .08 * aim; roll = lean = 0.; }
  else if (body < 6.5) { p.y -= .7; roll = sin(time * .8 + ph) * .05; lean = .2 * walk + .1 * aim + sin(time * .6 + ph) * .03; p = uTurn(uTurn(p, Z, roll), X, lean); n = uTurn(uTurn(n, Z, roll), X, lean); p.y += .7 + sin(time * 1.5 + ph) * .02; roll = lean = 0.; }
  else if (body < 7.5) { p.y += sin(time * 41. + p.z * 9.) * .002 * walk; lean = -.07 * kick + sin(time * 5. + ph) * .008 * walk; p.z -= .035 * kick; }
  else if (body < 8.5) { p.y += abs(cos(g)) * .03 * walk; roll = sin(g) * .05 * walk + sin(time * .9) * .01; lean = .05 * walk - .05 * kick; }
  else if (body < 9.5) { float h = p.y * p.y * .55; p.x += sin(time * .55 + ph) * .05 * h; p.z += cos(time * .43 + ph) * .04 * h; }
  else if (body < 10.5) { lean = sin(g) * .1 * walk; p.y += max(0., sin(g + 1.)) * .025 * walk; }
  else if (body < 11.5) { p.y += abs(cos(g)) * .006 * walk; roll = sin(g) * .025 * walk; }
  else if (body < 12.5) { p.z -= .07 * kick; lean = -.06 * kick; p.y += sin(time * 23.) * .002 * walk; }
  else { roll = sin(time * 7. + ph) * .012 * walk; p.y += sin(time * 11. + p.z * 5.) * .003 * walk; }
  if (roll != 0.) { p = uTurn(p, Z, roll); n = uTurn(n, Z, roll); }
  if (lean != 0.) { p = uTurn(p, X, lean); n = uTurn(n, X, lean); }
}
void unitMotion(inout vec3 p, inout vec3 n, vec4 piv, float time, float walk, float attack, float phase) { unitMotion(p, n, piv, time, walk, attack, phase, 0.); }
`;
  // The same as the `motion` argument of GL.modelProgram: instance slots 8 steps, 9 walk, 10 attack, 15 phase.
  const MOTION = MOTION_GLSL + 'void motion(inout vec3 p, inout vec3 n) { unitMotion(p, n, aPiv, uTime.x * (1. - uTime.w), iAct.y, iAct.z, iMore.w, iAct.x); }\n';

  // ---------- materials: name → colour, roughness, metal, glow ----------
  const MAT = {
    steel: ['#b4bcc4', 0.36, 0.55], iron: ['#868d95', 0.45, 0.5], dark: ['#4d535a', 0.5, 0.4], gun: ['#3f4449', 0.45, 0.45], bronze: ['#c8913f', 0.36, 0.5], brass: ['#e0b04a', 0.32, 0.5], gold: ['#f0c04a', 0.3, 0.55],
    wood: ['#936037'], oak: ['#7a4d2b'], pale: ['#c09a63'], tar: ['#4a3323'], leather: ['#7b4d2a', 0.7], hide: ['#a97e50'], fur: ['#8a6a48', 0.88], rope: ['#c9ae78'],
    linen: ['#e9dfc6'], white: ['#f4f0e6'], black: ['#2b2a2c', 0.7], rubber: ['#2c2c2e', 0.88], boot: ['#4a3322', 0.6],
    olive: ['#8b8757'], khaki: ['#b09b68'], drab: ['#8b7f55'], sea: ['#8d9aa5', 0.55, 0.2], deck: ['#b98f5d'], glass: ['#3b6c8c', 0.12, 0.3], fire: ['#ffb347', 1, 0, 0.75],
  };
  const SKIN = ['#e3ad83', '#cf9367', '#dba27a', '#b47a50', '#8f5f3e'], HAIR = ['#3a2618', '#5b3a20', '#2a1d16', '#8a5a2c', '#6e4a2c'], COAT = ['#7a4a28', '#5d3820', '#94643a', '#b9a58a', '#4b352a'];

  // The mesh builder of core with three additions: ink (named materials and team colours), joint/body (see MOTION) and loft (a skin over rings).
  function kit(seed, lod, body) {
    const m = GL.mesh({ seed }), log = [{ from: 0, j: 0, b: body, mark: -1 }], V = GL.V;
    let now = log[0], cur = { c: [200, 200, 200], r: 0.85, m: 0, g: 0, t: 0 };
    const color = m.color, team = m.team; // loft and flash need to know the current ink
    m.color = (c, r = 0.85, me = 0, g = 0) => { cur = { c: GL.rgb(c), r, m: me, g, t: cur.t }; return color(c, r, me, g); };
    m.team = t => { cur = { ...cur, t }; return team(t); };
    m.keepInk = draw => { const k = cur; draw(m); return m.color(k.c, k.r, k.m, k.g).team(k.t); };
    m.hi = !lod; m.n = k => lod ? max(3, Math.round(k * 0.5)) : k;
    m.ink = (v, k = 1) => { // 'M' main colour, 'A' accent, 'M.7' darker; else a material or '#rgb'
      const t = v[0] === 'M' ? 1 : v[0] === 'A' ? 2 : 0;
      if (t) { const b = Math.round(255 * (v.length > 1 ? +v.slice(1) : 1) * k); cur = { c: [b, b, b], r: 0.78, m: 0, g: 0, t }; }
      else { const q = MAT[v] || [v]; cur = { c: GL.rgb(q[0]).map(x => min(255, x * k)), r: q[1] === undefined ? 0.85 : q[1], m: q[2] || 0, g: q[3] || 0, t }; }
      return m.color(cur.c, cur.r, cur.m, cur.g).team(t);
    };
    if (lod) { const box = m.box, extrude = m.extrude; m.box = (w, h, d, o = {}) => box(w, h, d, { ...o, bevel: 0 }); m.extrude = (q, h, o = {}) => extrude(q, h, { ...o, bevel: 0 }); } // no soft edges far away
    const enter = s => { now = s; log.push({ ...s, from: m.count }); };
    m.body = b => { enter({ ...now, b }); return m; };
    m.joint = (j, p = [0, 0, 0], a = [1, 0, 0]) => { // an empty triangle remembers where the pivot ends up
      if (!j) { enter({ j: 0, b: now.b, mark: -1 }); return m; }
      m.group(9, p, a).tri([0, 0, 0], [0, 0, 0], [0, 0, 0]).group(0); enter({ j, b: now.b, mark: m.count - 1 }); return m;
    };
    m.on = (j, p, a, draw) => { const old = now, n = NESTED[now.j + '/' + j]; n ? enter({ ...now, j: n }) : m.joint(j, p, a); draw(m); enter(old); return m; };
    m.put = (x, y, z, draw) => { m.push().translate(x, y, z); draw(m); return m.pop(); };
    m.ball = (x, y, z, r, seg = 8, sq = 1) => m.push().translate(x, y, z).sphere(r, m.n(seg), { squash: sq }).pop();
    m.bar = (a, b, r, seg = 5, r2 = r) => m.tube([a, b], [r, r2], m.n(seg));           // a stick from a to b
    m.slab = (x, y, z, w, h, d, o) => m.push().translate(x, y, z).box(w, h, d, o).pop(); // box with the middle of its base at x, y, z

    // loft: rings = equally long closed loops of points, skinned with smooth normals; edges sharper than `crease` degrees stay hard.
    // paint(ring, side) may return another ink for a face.
    m.loft = (rings, o = {}) => {
      const R = rings.length, N = rings[0].length, lim = cos((o.crease === undefined ? 50 : o.crease) * PI / 180), fn = [];
      const mid = r => { const c = [0, 0, 0]; for (const p of r) for (let k = 0; k < 3; k++) c[k] += p[k] / N; return c; }, mids = rings.map(mid);
      let sign = 0;
      for (let j = 0; j + 1 < R; j++) for (let i = 0; i < N; i++) {
        const a = rings[j][i], b = rings[j][(i + 1) % N], c = rings[j + 1][(i + 1) % N], d = rings[j + 1][i], n = V.cross(V.sub(c, a), V.sub(d, b)), h = V.mul(V.add(a, c), 0.5), e = V.mul(V.add(mids[j], mids[j + 1]), 0.5);
        sign += V.dot(n, V.sub(h, e)); fn.push(n);
      }
      const turn = sign < 0 ? -1 : 1, unit = fn.map(n => V.norm(V.mul(n, turn))), size = fn.map(n => V.len(n));
      const g = { pos: [], nrm: [], col: [], fx: [], idx: [] }, base = cur; let now2 = cur;
      const vert = (p, n) => { g.pos.push(...p); g.nrm.push(...n); g.col.push(...now2.c, now2.t === 1 ? 255 : now2.t === 2 ? 128 : 0); g.fx.push(now2.r * 255, now2.m * 255, now2.g * 255, 0); return g.pos.length / 3 - 1; };
      const smoothN = (j, i, f) => { // corner (ring j, point i) seen from face f
        const s = [0, 0, 0]; for (const jj of [j - 1, j]) if (jj >= 0 && jj < R - 1) for (const ii of [(i + N - 1) % N, i % N]) { const k = jj * N + ii; if (size[k] > 1e-10 && V.dot(unit[k], unit[f]) >= lim) for (let q = 0; q < 3; q++) s[q] += unit[k][q] * size[k]; }
        return V.len(s) > 1e-9 ? V.norm(s) : unit[f];
      };
      for (let j = 0; j + 1 < R; j++) for (let i = 0; i < N; i++) {
        const f = j * N + i; if (size[f] < 1e-10) continue;
        if (o.paint) { const v = o.paint(j, i); if (v) { m.ink(v); now2 = cur; } else now2 = base; }
        const k = (i + 1) % N, A = vert(rings[j][i], smoothN(j, i, f)), Bv = vert(rings[j][k], smoothN(j, i + 1, f)), C = vert(rings[j + 1][k], smoothN(j + 1, i + 1, f)), D = vert(rings[j + 1][i], smoothN(j + 1, i, f));
        turn > 0 ? g.idx.push(A, Bv, C, A, C, D) : g.idx.push(A, C, Bv, A, D, C);
      }
      now2 = base;
      if (o.cap !== false) for (const j of [0, R - 1]) {
        const r = rings[j], n = V.norm(V.sub(mids[j], mids[j ? R - 2 : 1])), c = vert(mids[j], n), v = r.map(p => vert(p, n));
        for (let i = 0; i < N; i++) { const a = v[i], b = v[(i + 1) % N], up = V.dot(V.cross(V.sub(r[i], mids[j]), V.sub(r[(i + 1) % N], mids[j])), n) > 0; up ? g.idx.push(c, a, b) : g.idx.push(c, b, a); }
      }
      m.add(g); return m.color(base.c, base.r, base.m, base.g).team(base.t);
    };
    // A body along a line in the y-z plane: spine = [[y, z, half width, half height], …]; pow > 2 makes it boxy.
    m.skin = (spine, seg = 10, o = {}) => {
      const N = m.n(seg), e = 2 / (o.pow || 2), pw = v => Math.sign(v) * Math.pow(abs(v), e);
      return m.loft(spine.map((s, j) => {
        const a = spine[max(0, j - 1)], b = spine[min(spine.length - 1, j + 1)]; let ty = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(ty, tz) || 1; ty /= l; tz /= l; if (o.upright) { ty = 0; tz = 1; }
        return Array.from({ length: N }, (_, i) => { const t = (i + 0.5) / N * TAU, u = pw(cos(t)) * s[2], v = pw(sin(t)) * s[3]; return [u, s[0] + v * tz, s[1] - v * ty]; });
      }), o);
    };
    m.finish = (o = {}) => {
      const g = m.done({ ao: o.ao === undefined ? 0.62 : o.ao, ground: o.ground }), idx = [], lo = { piv: g.piv };
      g.pivots = {}; log.push({ from: 1e9 });
      for (let t = 0, k = 0; t < g.idx.length / 3; t++) {
        while (log[k + 1].from <= t) k++;
        const s = log[k], p = s.mark >= 0 ? g.idx[s.mark * 3] * 4 : -1, v = [g.idx[t * 3], g.idx[t * 3 + 1], g.idx[t * 3 + 2]];
        if (log.marks.has(t)) continue;
        for (const i of v) { lo.piv.set(p < 0 ? [0, 0, 0, 16] : [g.piv[p], g.piv[p + 1], g.piv[p + 2], g.piv[p + 3] % 4096], i * 4); lo.piv[i * 4 + 3] += 4096 * (s.j + 64 * s.b); g.fx[i * 4 + 3] = GROUP[s.j]; }
        if (p >= 0 && !g.pivots[GROUP[s.j]]) { g.pivots[GROUP[s.j]] = [g.piv[p], g.piv[p + 1], g.piv[p + 2]]; if (GROUP[s.j] === 3) g.pivots.axis = GL.axisOf(g.piv[p + 3]); }
        idx.push(...v);
      }
      g.idx = new Uint32Array(idx); g.tris = idx.length / 3; return g;
    };
    log.marks = { has: t => log.some(s => s.mark === t) };
    return m;
  }

  // ---------- people: 1 unit = the height of a man; scaled to PERSON when placed ----------
  const PERSON = 0.55;
  const SHOULDER = [0.15, 0.755, 0];

  // o: skin, hair, legs, boots, bootH, sleeve, glove, torso, skirt { ink, len, flare }, belt, head(m), back(m), chest(m), ride
  //    left / right: { j, e: elbow, h: hand, held(m) }   or   both: { j, l: [elbow, hand], r: [elbow, hand], held(m) }
  function man(m, o) {
    const n = m.n, hi = m.hi, skin = o.skin || SKIN[Math.floor(m.rnd() * SKIN.length)], hair = o.hair || HAIR[Math.floor(m.rnd() * HAIR.length)], sleeve = o.sleeve || o.torso;
    for (const s of [1, -1]) {
      const z = s > 0 ? 0.045 : -0.045, hip = o.ride || o.kneel ? [s * 0.07, 0.47, 0.01] : [s * 0.066, 0.46, 0], kn = o.ride ? [s * 0.2, 0.37, 0.17] : o.kneel ? (s > 0 ? [0.1, 0.46, 0.21] : [-0.09, 0.27, 0.08]) : [s * 0.086, 0.27, 0.025 + z * 0.5], an = o.ride ? [s * 0.215, 0.12, 0.08] : o.kneel ? (s > 0 ? [0.1, 0.265, 0.2] : [-0.09, 0.265, -0.15]) : [s * 0.094, 0.06, z];
      const bh = o.bootH === undefined ? 0.17 : o.bootH, at = k => [an[0] + (kn[0] - an[0]) * k, an[1] + (kn[1] - an[1]) * k, an[2] + (kn[2] - an[2]) * k];
      const leg = () => {
        m.ink(o.legs || skin).tube([hip, kn, an], [0.064, 0.06, 0.042], n(7), { cap: false });
        m.ink(o.boots || 'boot'); if (bh > 0.08) m.tube([an, at((bh - 0.06) / 0.21)], [0.05, 0.06], n(7));
        m.put(an[0], an[1] - 0.062, an[2] + 0.028, () => { m.rotateY(s * 0.16); m.box(0.082, 0.068, 0.155, { bevel: hi ? 0.02 : 0, taper: 0.8 }); });
      };
      o.ride || o.kneel ? leg() : m.on(s > 0 ? J.LEG_L : J.LEG_R, [s * 0.066, 0.5, 0], undefined, leg);
    }
    // trunk; `kneel` builds on a ground at y = 0.2, see LOW_MAN
    m.push().scale(1, 1, 0.72);
    m.ink(o.torso).lathe([[0.118, 0.42], [0.114, 0.54], [0.152, 0.69], [0.142, 0.765], [0.075, 0.82], [0.048, 0.85]], n(12), { smooth: true });
    if (o.skirt) { const k = o.skirt; m.push().scale(1, 1, 1.24); m.ink(k.ink || o.torso).lathe([[k.flare || 0.17, 0.47 - (k.len || 0.15)], [0.135, 0.46], [0.12, 0.55]], n(12), { smooth: true }); if (k.hem && hi) m.ink(k.hem).lathe([[(k.flare || 0.17) + 0.004, 0.47 - (k.len || 0.15)], [(k.flare || 0.17) - 0.004, 0.5 - (k.len || 0.15)]], n(12)); m.pop(); }
    if (o.belt) m.ink(o.belt).lathe([[0.124, 0.505], [0.13, 0.52], [0.13, 0.545], [0.122, 0.555]], n(12));
    m.pop();
    if (o.chest) o.chest(m);
    if (o.back) o.back(m);
    // head
    m.on(J.HEAD, [0, 0.84, 0], undefined, () => {
      m.ink(skin).tube([[0, 0.8, 0], [0, 0.88, 0.005]], 0.042, n(6), { cap: false });
      m.put(0, 0.94, 0.008, () => {
        m.ink(skin).sphere(0.087, n(10), { squash: 1.14 });
        if (hi) { m.slab(0, -0.025, 0.088, 0.024, 0.036, 0.03, { taper: 0.5 }); m.ink('#2a1c16'); for (const s of [1, -1]) m.slab(s * 0.032, 0.004, 0.077, 0.018, 0.018, 0.01); }
        if (o.beard) m.ink(hair).put(0, -0.055, 0.03, () => m.sphere(0.07, n(7), { squash: 0.9 }));
        if (o.hair !== false) m.ink(hair).put(0, 0.012, -0.014, () => m.sphere(0.093, n(9), { squash: 1.03 }));
        if (o.head) o.head(m);
      });
    });
    // arms
    const arm = (s, e, h) => {
      const S = [s * SHOULDER[0], SHOULDER[1], 0], k = o.bare === undefined ? 1 : o.bare;
      m.ink(sleeve); if (hi) m.ball(s * 0.148, 0.75, 0, 0.055, 8);
      m.tube([S, e], [0.053, 0.048], n(7), { cap: false });
      m.ink(k ? sleeve : skin).tube([e, h], [k ? 0.05 : 0.044, 0.038], n(7), { cap: false }); if (hi) m.ball(e[0], e[1], e[2], k ? 0.05 : 0.046, 7);
      m.ink(o.glove || skin).ball(h[0], h[1], h[2], 0.043, 7);
    };
    if (o.both) { const b = o.both; m.on(b.j, [0, SHOULDER[1], 0], undefined, () => { arm(1, ...b.l); arm(-1, ...b.r); if (b.held) b.held(m); }); }
    else for (const s of [1, -1]) {
      const a = s > 0 ? o.left : o.right, e = a && a.e || [s * 0.205, 0.61, -0.02], h = a && a.h || [s * 0.215, 0.47, 0.05];
      m.on(a && a.j !== undefined ? a.j : s > 0 ? J.ARM_L : J.ARM_R, [s * SHOULDER[0], SHOULDER[1], 0], undefined, () => { arm(s, e, h); if (a && a.held) m.put(h[0], h[1], h[2], a.held); });
    }
    return m;
  }

  // ---------- head gear: origin = middle of the head, whose radius is 0.09 ----------
  const arc = (r, a0, a1, k, y = 0) => Array.from({ length: k + 1 }, (_, i) => { const a = a0 + (a1 - a0) * i / k; return [0, y + sin(a) * r, cos(a) * r]; }); // over the head, front to back
  const plume = (m, ink, path, r) => m.on(J.CLOTH, path[0], undefined, () => m.ink(ink).tube(path, r, m.n(6)));
  const crest = (m, ink, r, w, a0 = 0.5, a1 = 3.3) => m.ink(ink).push().scale(w, 1, 1).tube(arc(r, a0, a1, m.hi ? 8 : 4), 0.042, m.n(6)).pop();
  const dome = (m, ink, r, sq = 1, seg = 12, y = 0) => m.ink(ink).put(0, y, 0, () => m.sphere(r, m.n(seg), { half: true, squash: sq }));
  const brim = (m, ink, r0, r1, y, lift = 0, seg = 14) => m.ink(ink).lathe([[r0, y - 0.008], [r1, y - 0.008 + lift], [r1, y + 0.004 + lift], [r0, y + 0.008]], m.n(seg));
  const HAT = {
    band: ink => m => m.ink(ink).lathe([[0.1, 0.02], [0.103, 0.035], [0.1, 0.052]], m.n(10)),
    legion: crestInk => m => {
      dome(m, 'steel', 0.106, 1.05, 12, 0.0); brim(m, 'brass', 0.1, 0.114, 0.006);
      m.ink('steel').put(0, -0.045, -0.085, () => m.rotateX(-0.35).box(0.17, 0.016, 0.075, { bevel: 0.006 }));
      for (const s of [1, -1]) m.slab(s * 0.088, -0.09, 0.03, 0.02, 0.1, 0.055, { bevel: 0.006 });
      crest(m, crestInk, 0.14, 0.62, 0.35, 2.9);
    },
    corinth: crestInk => m => {
      m.ink('bronze').lathe([[0.098, -0.115], [0.108, -0.05], [0.112, 0.01], [0.096, 0.07], [0.055, 0.11], [0, 0.12]], m.n(12), { smooth: true });
      if (m.hi) { m.ink('#241a14'); m.slab(0, -0.115, 0.1, 0.022, 0.1, 0.02); for (const s of [1, -1]) m.slab(s * 0.04, -0.008, 0.092, 0.046, 0.024, 0.02); }
      crest(m, crestInk, 0.155, 0.6, 0.3, 3.5);
    },
    kettle: m => { dome(m, 'iron', 0.102, 0.95, 12, 0.03); brim(m, 'iron', 0.1, 0.165, 0.035, -0.025); m.ink('#6b5640').lathe([[0.1, -0.1], [0.108, -0.03], [0.1, 0.03]], m.n(10), { smooth: true }); },
    morion: m => { dome(m, 'steel', 0.104, 1.12, 12, 0.03); m.push().scale(0.84, 1, 1.28); brim(m, 'steel', 0.1, 0.16, 0.035, 0.0); m.pop(); m.ink('steel').push().scale(0.22, 1, 1).tube(arc(0.13, 0.45, 2.7, m.hi ? 7 : 4, 0.02), 0.04, m.hi ? 6 : 4).pop(); },
    plumed: (ink, feather) => m => { m.push().translate(0, 0.045, 0).rotateZ(0.1); brim(m, ink, 0.09, 0.2, 0.006, 0.014); m.ink(ink).cylinder(0.1, 0.082, 0.085, m.n(10)); m.ink('A').lathe([[0.101, 0.012], [0.099, 0.034]], m.n(10)); plume(m, feather, [[0.1, 0.05, 0.05], [0.13, 0.14, -0.02], [0.12, 0.16, -0.15], [0.09, 0.09, -0.27]], [0.02, 0.06, 0.05, 0.008]); m.pop(); },
    tricorn: ink => m => { m.push().translate(0, 0.035, 0).rotateY(-PI / 6); dome(m, ink, 0.1, 0.85, 10, 0.02); m.ink(ink).lathe([[0.06, 0.0], [0.155, 0.008], [0.198, 0.085], [0.188, 0.088], [0.12, 0.03]], 3, { flat: true }); m.ink('gold').lathe([[0.199, 0.083], [0.19, 0.094]], 3, { flat: true }); m.pop(); },
    shako: (ink, pom) => m => { m.ink(ink).put(0, 0.03, 0, () => { m.cylinder(0.094, 0.108, 0.16, m.n(12)); m.ink('black').slab(0, -0.004, 0.1, 0.13, 0.014, 0.07, { taper: 0.9 }); m.ink('brass').slab(0, 0.045, 0.101, 0.05, 0.06, 0.012, { taper: 0.7 }); m.ink('A').lathe([[0.108, 0.135], [0.113, 0.162]], m.n(12)); m.ink(pom); m.push().translate(0, 0.16, 0.085).cylinder(0.022, 0.03, 0.08, m.n(6)).pop(); }); },
    kepi: (ink, top) => m => { m.ink(ink).put(0, 0.03, 0.0, () => { m.cylinder(0.098, 0.094, 0.05, m.n(12)); m.put(0, 0.05, 0, () => { m.rotateX(0.14).ink(top).cylinder(0.094, 0.08, 0.05, m.n(12)); }); m.ink('black').put(0, -0.002, 0.11, () => m.rotateX(0.3).box(0.13, 0.012, 0.075, { taper: 0.9 })); }); },
    steel: ink => m => { m.ink(ink).put(0, 0.01, 0, () => m.lathe([[0.128, -0.02], [0.122, 0.005], [0.112, 0.055], [0.072, 0.105], [0, 0.122]], m.n(12), { smooth: true })); },
    brodie: ink => m => { dome(m, ink, 0.1, 0.72, 12, 0.045); brim(m, ink, 0.095, 0.165, 0.05, -0.014); },
    ops: m => { m.ink('#3c4038').put(0, 0.005, -0.005, () => m.sphere(0.115, m.n(11), { half: true, squash: 1 })); m.ink('#2c2f2b'); for (const s of [1, -1]) m.slab(s * 0.1, -0.055, -0.01, 0.035, 0.075, 0.07, { bevel: 0.01 }); m.ink('#35382f').slab(0, -0.1, 0.02, 0.15, 0.085, 0.15, { bevel: 0.03 }); for (const s of [1, -1]) { m.ink('black').bar([s * 0.03, 0.05, 0.09], [s * 0.03, 0.045, 0.16], 0.024, 6); m.ink('#7dffb0', 1).put(s * 0.03, 0.045, 0.161, () => m.rotateX(PI / 2).cylinder(0.017, 0.017, 0.004, 6)); } },
    hood: ink => m => { m.ink(ink).put(0, 0.018, -0.036, () => m.sphere(0.112, m.n(10), { squash: 1.1 })); m.put(0, 0, 0, () => m.lathe([[0.16, -0.17], [0.12, -0.11], [0.085, -0.07]], m.n(10), { smooth: true })); if (m.hi) m.bar([0, 0.08, -0.1], [0, 0.03, -0.19], 0.05, 6, 0.008); },
    straw: m => { m.ink('#e3c27c').put(0, 0.04, 0, () => { m.lathe([[0.1, -0.01], [0.195, -0.03], [0.196, -0.018], [0.1, 0.016], [0.085, 0.07], [0, 0.085]], m.n(12)); m.ink('M').lathe([[0.101, 0.014], [0.095, 0.042]], m.n(12)); }); },
    slouch: m => { m.ink('#8a6a42').put(0, 0.045, 0, () => { m.lathe([[0.09, -0.008], [0.19, 0.012], [0.19, 0.022], [0.1, 0.01], [0.088, 0.085], [0.03, 0.095], [0, 0.085]], m.n(12)); m.ink('A').lathe([[0.101, 0.01], [0.096, 0.034]], m.n(12)); }); },
    great: m => { m.ink('steel').put(0, -0.11, 0, () => { m.lathe([[0.1, 0], [0.108, 0.04], [0.114, 0.14], [0.1, 0.235], [0, 0.25]], m.n(12)); if (m.hi) { m.ink('#1d1a1a').slab(0, 0.135, 0.108, 0.13, 0.016, 0.016); m.ink('brass').slab(0, 0.02, 0.112, 0.016, 0.21, 0.014); } }); },
    busby: m => { m.ink('#3a2c24', 1).put(0, 0.02, 0, () => { m.lathe([[0.1, 0], [0.118, 0.05], [0.12, 0.14], [0.1, 0.19], [0, 0.2]], m.n(10), { smooth: true }); }); m.ink('M').put(0.1, 0.17, 0, () => m.rotateZ(-2.6).cone(0.045, 0.15, m.n(6))); plume(m, 'A', [[-0.03, 0.19, 0.09], [-0.03, 0.27, 0.09], [-0.03, 0.36, 0.05]], [0.018, 0.034, 0.008]); },
    attic: m => { dome(m, 'bronze', 0.108, 1.02, 12, -0.005); m.ink('bronze').slab(0, 0.005, 0.098, 0.13, 0.05, 0.022, { taper: 0.4 }); m.slab(0, -0.075, -0.088, 0.15, 0.08, 0.02); crest(m, 'M', 0.138, 0.5, 0.5, 3.3); },
    pilot: m => { m.ink('leather').sphere(0.1, m.n(10), { squash: 1.1 }); m.ink('brass'); for (const s of [1, -1]) m.ball(s * 0.035, 0.02, 0.085, 0.028, 6); },
    sailor: m => { m.ink('white').put(0, 0.05, 0, () => m.lathe([[0.088, 0], [0.11, 0.03], [0.1, 0.05], [0, 0.055]], m.n(10))); },
  };

  // ---------- weapons and tools: blades and poles stand on the grip (+y up), guns point to +z with the trigger hand at the origin ----------
  const spearHead = (m, y, l, w, ink = 'steel') => m.ink(ink).put(0, y, 0, () => m.scale(1, 1, 0.35).lathe([[w * 0.35, -0.02], [w, l * 0.28], [0, l]], m.n(6)));
  const TOOL = {
    sword: (len = 0.4, w = 0.05) => m => { m.ink('leather').cylinder(0.016, 0.016, 0.05, 5, { cap: false }); m.ink('brass').ball(0, -0.03, 0, 0.024, 6); m.slab(0, 0.045, 0, 0.11, 0.022, 0.03, { bevel: 0.005 }); m.ink('steel').put(0, 0.06, 0, () => { m.scale(1, 1, 0.3); m.lathe([[w * 0.55, 0], [w * 0.6, len * 0.75], [0, len]], 4, { flat: true }); }); },
    sabre: m => { m.ink('brass').tube([[0, -0.03, 0.01], [0, 0, 0.05], [0, 0.05, 0.02]], 0.01, 4); m.ink('steel').push().scale(0.4, 1, 1).tube([[0, 0.03, 0], [0, 0.2, 0.01], [0, 0.36, -0.03], [0, 0.5, -0.11]], [0.024, 0.024, 0.02, 0.003], 4).pop(); },
    club: m => { m.ink('oak').tube([[0, -0.08, 0], [0, 0.12, 0], [0, 0.34, 0.01], [0, 0.4, 0.01]], [0.02, 0.03, 0.058, 0.03], m.n(7)); if (m.hi) { m.ink('#d8d0c0'); for (let i = 0; i < 5; i++) { const a = i * 2.4; m.put(sin(a) * 0.05, 0.22 + i * 0.03, cos(a) * 0.05, () => m.rotateX(PI / 2 * cos(a)).rotateZ(-PI / 2 * sin(a)).cone(0.014, 0.045, 4)); } } },
    axe: m => { m.ink('wood').bar([0, -0.1, 0], [0, 0.38, 0], 0.018, 5); m.ink('#9a9a98').put(0, 0.3, 0.02, () => m.rotateZ(PI / 2).translate(0, -0.016, 0).extrude([[-0.045, -0.05], [0.045, -0.05], [0.07, 0.1], [0, 0.125], [-0.07, 0.1]], 0.032, { bevel: 0.01 })); m.ink('rope').lathe([[0.03, 0.27], [0.034, 0.3], [0.03, 0.33]], 6); },
    spear: (len = 1.5, low = 0.55, ink = 'steel') => m => { m.ink('wood').bar([0, -low, 0], [0, len - low - 0.1, 0], 0.016, 5); spearHead(m, len - low - 0.12, 0.17, 0.042, ink); },
    pike: m => { m.ink('pale').bar([0, -0.55, 0], [0, 1.25, 0], 0.017, 5, 0.013); spearHead(m, 1.22, 0.2, 0.036); m.ink('M').put(0, 1.1, 0, () => m.lathe([[0.02, 0], [0.036, 0.03], [0.02, 0.1]], m.n(6))); },
    shovel: m => { m.ink('wood').bar([0, -0.25, 0], [0, 0.5, 0], 0.017, 5); m.ink('iron').put(0, 0.48, 0, () => m.scale(1, 1, 0.3).lathe([[0.03, 0], [0.075, 0.05], [0.07, 0.13], [0, 0.2]], m.n(8))); },
    pick: m => { m.ink('wood').bar([0, -0.2, 0], [0, 0.42, 0], 0.018, 5); m.ink('iron').tube([[0, 0.33, 0.22], [0, 0.4, 0.1], [0, 0.42, 0], [0, 0.4, -0.1], [0, 0.33, -0.2]], [0.004, 0.02, 0.028, 0.02, 0.008], m.n(5)); },
    hammer: m => { m.ink('wood').bar([0, -0.1, 0], [0, 0.3, 0], 0.017, 5); m.ink('iron').slab(0, 0.27, 0, 0.07, 0.075, 0.16, { bevel: 0.012 }); },
    // long guns
    musket: (len = 0.66, bayonet = 0) => m => {
      m.ink('oak').skin([[-0.055, -0.27, 0.017, 0.045], [-0.04, -0.2, 0.018, 0.04], [0, -0.04, 0.018, 0.026], [0.014, 0.1, 0.02, 0.022], [0.016, len * 0.8, 0.013, 0.014]], 6); m.ink('gun').bar([0, 0.033, 0], [0, 0.033, len], 0.015, 6, 0.012);
      if (m.hi) { m.ink('brass').slab(0.016, 0.012, 0.02, 0.014, 0.03, 0.07); m.slab(0, 0.016, len * 0.5, 0.036, 0.034, 0.02); } if (bayonet) m.ink('steel').bar([0, 0.03, len], [0, 0.03, len + bayonet], 0.013, 4, 0.001);
      flash(m, 0, 0.033, len + 0.02, 0.11);
    },
    rifle: (len = 0.5, o = {}) => m => {
      const c = o.ink || 'oak'; m.ink(c).skin([[-0.04, -0.2, 0.015, 0.034], [-0.005, -0.06, 0.017, 0.022], [0.005, 0.05, 0.02, 0.024], [0.012, len * 0.68, 0.016, 0.018]], 6); m.ink('gun').bar([0, 0.026, 0], [0, 0.026, len], 0.014, 5, 0.011);
      if (o.mag) m.slab(0, -0.1, 0.06, 0.024, 0.1, 0.045); if (o.can) m.bar([0, 0.026, len - 0.14], [0, 0.026, len + 0.02], 0.024, 6); if (o.scope) m.bar([0, 0.07, -0.02], [0, 0.07, 0.12], 0.019, 6);
      flash(m, 0, 0.026, len + 0.03, o.can ? 0.05 : 0.1);
    },
    crossbow: m => {
      m.ink('oak').skin([[-0.02, -0.18, 0.018, 0.034], [0, 0, 0.02, 0.022], [0.004, 0.3, 0.02, 0.022]], 6); m.ink('#5d3c22').tube([[-0.21, 0.01, 0.2], [-0.12, 0.012, 0.28], [0, 0.012, 0.3], [0.12, 0.012, 0.28], [0.21, 0.01, 0.2]], [0.01, 0.02, 0.026, 0.02, 0.01], 5);
      m.ink('linen'); m.bar([-0.21, 0.014, 0.2], [0, 0.026, 0.06], 0.006, 3); m.bar([0.21, 0.014, 0.2], [0, 0.026, 0.06], 0.006, 3);
      m.on(J.LOADED, [0, 0.032, 0.06], undefined, () => { m.ink('pale').bar([0, 0.032, 0.06], [0, 0.032, 0.34], 0.009, 4); m.ink('steel').put(0, 0.032, 0.34, () => m.rotateX(PI / 2).cone(0.018, 0.05, 4)); });
    },
  };
  // A star of fire that only exists for a moment (joint FLASH).
  function flash(m, x, y, z, r) {
    return m.keepInk(() => m.on(J.FLASH, [x, y, z], undefined, () => m.put(x, y, z, () => {
      m.ink('fire').push().rotateX(PI / 2).lathe([[r * 0.18, 0], [r * 0.42, r * 0.7], [0, r * 2.2]], m.n(6), { smooth: true }).pop();
      for (let i = 0; i < 4; i++) m.push().rotateZ(i * PI / 2 + 0.5).translate(0, r * 0.1, r * 0.3).rotateX(0.5).cone(r * 0.16, r, 4).pop();
    })));
  }
  const SHIELD = {
    // round: dome towards +z with a rim, a boss and rays in the accent colour
    round: (r, o = {}) => m => { m.push().rotateX(PI / 2); m.ink(o.ink || 'M').lathe([[r, 0], [r * 0.98, 0.02], [r * 0.6, r * 0.2], [0, r * 0.28]], m.n(14), { smooth: true }); m.ink(o.back || 'oak').cylinder(r * 0.96, r * 0.96, 0.004, m.n(12)); m.ink(o.rim || 'brass').lathe([[r * 0.97, -0.008], [r * 1.05, 0.004], [r * 0.97, 0.026]], m.n(14)); if (o.sign) o.sign(m, r); else m.ink(o.boss || 'brass').ball(0, r * 0.26, 0, r * 0.2, 7, 0.7); m.pop(); },
    star: (m, r) => { m.ink('A'); const k = 6; for (let i = 0; i < k; i++) m.push().rotateY(i / k * TAU).translate(0, r * 0.2, r * 0.4).rotateX(0.32).box(r * 0.17, 0.02, r * 0.62, { taper: 0.9 }).pop(); m.ball(0, r * 0.26, 0, r * 0.2, 7, 0.6); },
    bar: (m, r) => { m.ink('A'); m.put(0, r * 0.2, 0, () => m.box(r * 0.34, 0.03, r * 1.5, { taper: 0.8 })); },
    // curved legionary shield
    scutum: m => {
      const w = 0.17, h = 0.46, ring = y => { const q = []; const k = m.hi ? 6 : 3; for (let i = 0; i <= k; i++) { const a = (i / k - 0.5) * 1.5; q.push([sin(a) * w / 0.68 * 0.9, y, cos(a) * 0.14 - 0.14]); } for (let i = k; i >= 0; i--) { const a = (i / k - 0.5) * 1.5; q.push([sin(a) * w / 0.68 * 0.9, y, cos(a) * 0.14 - 0.162]); } return q; };
      m.ink('M').loft([ring(-h / 2), ring(-h / 2 + 0.03), ring(h / 2 - 0.03), ring(h / 2)], { paint: j => j === 1 ? null : 'brass' });
      m.ink('brass').ball(0, 0, 0.004, 0.045, 8, 1); m.ink('A'); for (const s of [1, -1]) { m.slab(0, s > 0 ? 0.05 : -0.18, -0.002, 0.022, 0.13, 0.014); for (const d of [1, -1]) m.put(d * 0.055, s * 0.085, -0.008, () => m.rotateZ(-s * d * 0.7).slab(0, -0.06, 0, 0.018, 0.12, 0.014)); }
    },
    heater: (k = 1) => m => { m.push().rotateX(-PI / 2).scale(k); const p = [[-0.12, -0.14], [0.12, -0.14], [0.115, 0.03], [0.07, 0.12], [0, 0.19], [-0.07, 0.12], [-0.115, 0.03]]; m.ink('steel').extrude(p.map(q => [q[0] * 1.07, q[1] * 1.06]), 0.016); m.ink('M').extrude(p, 0.028, { bevel: 0.008 }); m.ink('A').slab(0, 0.026, 0, 0.04, 0.008, 0.27); m.slab(0, 0.026, -0.04, 0.2, 0.008, 0.04); m.pop(); },
  };

  // ---------- horse: withers at 0.86, front +z ----------
  function horse(m, o = {}) {
    const n = m.n, coat = o.coat || COAT[Math.floor(m.rnd() * COAT.length)], mane = o.mane || '#2c1f18', y = 0.1;
    const legs = [[J.HLEG_FL, 1, 0.27, 1], [J.HLEG_FR, -1, 0.3, 1], [J.HLEG_BL, 1, -0.37, 0], [J.HLEG_BR, -1, -0.34, 0]];
    for (const [j, s, z, front] of legs) m.on(j, [s * 0.1, 0.62, z], undefined, () => {
      const h = s * 0.095, back = front ? 0 : -0.07;
      m.ink(coat).tube([[h, 0.68, z], [h, 0.5, z + (front ? 0.01 : 0.02)], [h, 0.33, z + back], [h, 0.09, z + back * 0.6]], front ? [0.085, 0.066, 0.045, 0.036] : [0.105, 0.085, 0.048, 0.037], n(7), { cap: false });
      if (o.socks && m.hi) m.ink(o.socks).bar([h, 0.09, z + back * 0.6], [h, 0.2, z + back * 0.8], 0.041, 7);
      m.ink('#2a211c').put(h, 0, z + back * 0.6 + 0.01, () => m.cylinder(0.055, 0.04, 0.095, n(7)));
    });
    m.ink(coat).skin([[0.74, -0.53, 0.03, 0.05], [0.75, -0.5, 0.11, 0.12], [0.75, -0.4, 0.16, 0.18], [0.72, -0.2, 0.17, 0.18], [0.7, 0.0, 0.172, 0.185], [0.72, 0.18, 0.162, 0.19], [0.75, 0.32, 0.13, 0.175], [0.76, 0.41, 0.06, 0.1]], 12);
    m.on(J.TAIL, [0, 0.84, -0.52], undefined, () => m.ink(mane).tube([[0, 0.86, -0.5], [0, 0.84, -0.6], [0, 0.66, -0.66], [0, 0.42, -0.64]], [0.03, 0.05, 0.055, 0.012], n(6)));
    m.on(J.HHEAD, [0, 0.82, 0.28], undefined, () => {
      m.ink(coat).skin([[0.72, 0.24, 0.1, 0.16], [0.86, 0.36, 0.082, 0.135], [1.0, 0.45, 0.064, 0.1], [1.12, 0.5, 0.054, 0.08], [1.18, 0.53, 0.04, 0.05]], 9);
      m.skin([[1.16, 0.45, 0.04, 0.05], [1.16, 0.51, 0.062, 0.082], [1.11, 0.59, 0.056, 0.072], [1.03, 0.69, 0.042, 0.052], [0.985, 0.755, 0.042, 0.048], [0.965, 0.785, 0.026, 0.03]], 9);
      for (const s of [1, -1]) { m.put(s * 0.036, 1.215, 0.475, () => m.rotateZ(-s * 0.2).cone(0.024, 0.085, 5)); if (m.hi) m.ink('#15100d').ball(s * 0.053, 1.14, 0.575, 0.013, 5).ink(coat); }
      m.ink(mane).push().scale(0.3, 1, 1).tube([[0, 1.27, 0.5], [0, 1.22, 0.42], [0, 1.1, 0.35], [0, 0.96, 0.25], [0, 0.88, 0.14]], [0.03, 0.055, 0.065, 0.07, 0.03], n(6)).pop();
      if (o.blaze && m.hi) m.ink('#efe6d8').put(0, 1.1, 0.655, () => m.rotateX(0.9).box(0.03, 0.012, 0.14));
      if (o.bridle !== false && m.hi) { m.ink(o.bridle || 'leather'); m.put(0, 1.02, 0.7, () => m.rotateX(0.9).lathe([[0.05, -0.012], [0.053, 0.012]], 8)); for (const s of [1, -1]) m.tube([[s * 0.046, 1.02, 0.7], [s * 0.1, 0.98, 0.4], [s * 0.05, 0.98, 0.16]], 0.008, 3); }
      if (o.mask) o.mask(m);
    });
    if (o.cloth) { // saddle cloth: a skin a little bigger than the back
      const c = o.cloth, z0 = c.from === undefined ? -0.16 : c.from, z1 = c.to === undefined ? 0.16 : c.to, low = c.low || 0.56, fl = c.flare || 1, k = m.hi ? 8 : 4;
      const ring = z => { const w = 0.2, top = 0.19 + 0.055 * GL.smooth(0.12, 0.34, abs(z)), q = []; for (let i = 0; i <= k; i++) { const a = PI * i / k; q.push([cos(a) * w, 0.72 + sin(a) * top, z]); } q[0][1] = q[k][1] = low; q[0][0] *= fl; q[k][0] *= fl; for (let i = k; i >= 0; i--) q.push([q[i][0] * 0.9, q[i][1] - (i === 0 || i === k ? 0 : 0.014), z]); return q; };
      const zs = [z0, z0 + 0.025]; for (let z = z0 + 0.15; z < z1 - 0.1; z += 0.13) zs.push(z); zs.push(z1 - 0.025, z1); m.ink(c.ink || 'M').loft(zs.map(ring), { paint: j => j && j < zs.length - 2 ? null : c.hem || 'A' });
    }
    if (o.saddle !== false) { m.ink('leather').put(0, 0.895, 0, () => { m.scale(1, 1, 1.15).sphere(0.1, n(8), { half: true, squash: 0.4 }); m.slab(0, 0.0, -0.1, 0.15, 0.075, 0.035, { bevel: 0.01 }); m.slab(0, 0.0, 0.1, 0.07, 0.07, 0.03, { bevel: 0.01 }); }); }
    return m;
  }

  // ---------- foot soldiers ----------
  const person = draw => m => m.push().scale(PERSON * m.range(0.97, 1.03)) && draw(m) && m.pop();
  const SWORD_ARM = { e: [-0.225, 0.6, 0.0], h: [-0.21, 0.565, 0.16] }, SHIELD_ARM = { e: [0.22, 0.6, 0.08], h: [0.15, 0.58, 0.2] }, POLE_ARM = { e: [-0.225, 0.61, -0.01], h: [-0.215, 0.62, 0.15] };
  const tilt = (ax, az, held) => m => { m.rotateX(ax); if (az) m.rotateZ(az); held(m); }, lift = (x, y, z, held) => m => m.put(x, y, z, held);
  // Long gun carried upright across the chest / held low and ready.
  const HIGH = held => ({ j: J.GUN_UP, r: [[-0.22, 0.6, -0.02], [-0.1, 0.52, 0.14]], l: [[0.2, 0.6, 0.06], [0.0, 0.69, 0.205]], held: m => m.put(-0.1, 0.52, 0.14, () => { m.rotateY(0.28).rotateX(-1.02); held(m); }) });
  const LOW = held => ({ j: J.GUN_LOW, r: [[-0.225, 0.6, -0.03], [-0.1, 0.62, 0.13]], l: [[0.2, 0.6, 0.1], [0.05, 0.585, 0.3]], held: m => m.put(-0.1, 0.62, 0.13, () => { m.rotateY(0.45).rotateX(0.34); held(m); }) });
  const POLE = held => ({ j: J.THRUST, r: [[-0.23, 0.6, 0.02], [-0.1, 0.62, 0.17]], l: [[0.21, 0.68, 0.06], [-0.06, 0.82, 0.19]], held: m => m.put(-0.09, 0.7, 0.185, () => { m.rotateZ(-0.06); held(m); }) });
  const cape = (ink, len = 0.5, w = 0.13) => m => m.on(J.CLOTH, [0, 0.79, -0.06], undefined, () => {
    const k = m.hi ? 6 : 3, row = (y, z, ww) => { const q = []; for (let i = 0; i <= k; i++) { const a = (i / k - 0.5) * 2.2; q.push([sin(a) * ww, y, z - cos(a) * 0.05]); } for (let i = k; i >= 0; i--) { const a = (i / k - 0.5) * 2.2; q.push([sin(a) * ww * 0.94, y, z + 0.014 - cos(a) * 0.05]); } return q; };
    m.ink(ink).loft([row(0.8, -0.03, w), row(0.66, -0.085, w * 1.15), row(0.66 - len * 0.5, -0.13, w * 1.3), row(0.8 - len, -0.17, w * 1.45)]);
  });
  const quiver = m => { m.ink('leather').bar([0.07, 0.5, -0.12], [-0.08, 0.8, -0.14], 0.042, 7, 0.05); m.ink('linen'); for (const [x, z] of [[-0.1, -0.13], [-0.075, -0.165], [-0.115, -0.165]]) m.bar([x, 0.8, z], [x - 0.035, 0.89, z], 0.012, 4, 0.018); };
  const pack = (ink, roll) => m => { m.ink(ink).slab(0, 0.55, -0.15, 0.19, 0.19, 0.1, { bevel: 0.02 }); if (roll) m.ink(roll).bar([-0.12, 0.775, -0.15], [0.12, 0.775, -0.15], 0.042, 8); };
  // Apron: a curved sheet on the front of the trunk from y0 to y1, as wide as the angle a
  const apron = (m, y0, y1, a) => m.loft([y0, y0 + (y1 - y0) / 3, y1 - (y1 - y0) / 3, y1].map(y => { const k = m.hi ? 6 : 3, q = [], w = wide(y) + 0.009, d = y < 0.5 ? 0.87 : 0.74; for (let i = 0; i <= k; i++) { const t = (i / k - 0.5) * a; q.push([sin(t) * w, y, cos(t) * w * d]); } for (let i = k; i >= 0; i--) q.push([q[i][0] * 0.93, y, q[i][2] - 0.01]); return q; }));
  // Strap over the trunk through points [x, y] in front (side 1) or behind (side -1), always just outside the cloth
  const TRUNK = [[0.3, 0.165], [0.46, 0.135], [0.54, 0.121], [0.62, 0.136], [0.69, 0.154], [0.765, 0.144], [0.82, 0.09]];
  const wide = y => { for (let i = 1; i < TRUNK.length; i++) if (y <= TRUNK[i][0]) return GL.lerp(TRUNK[i - 1][1], TRUNK[i][1], (y - TRUNK[i - 1][0]) / (TRUNK[i][0] - TRUNK[i - 1][0])); return 0.08; };
  const strap = (m, pts, r = 0.013, sd = 1) => { const out = [];
    for (let i = 0; i + 1 < pts.length; i++) for (let k = i ? 1 : 0; k <= 3; k++) { const x = GL.lerp(pts[i][0], pts[i + 1][0], k / 3), y = GL.lerp(pts[i][1], pts[i + 1][1], k / 3), w = wide(y); out.push([x, y, sd * (Math.sqrt(max(0.05, 1 - (x / w) * (x / w))) * w * 0.72 + r * 0.35)]); } return m.tube(out, r, 4); };
  const belts = ink => m => { m.ink(ink); for (const s of [1, -1]) strap(m, [[s * 0.1, 0.8], [0, 0.67], [-s * 0.1, 0.53]], 0.016); };
  const sash = ink => m => { m.ink(ink); strap(m, [[0.09, 0.805], [0, 0.68], [-0.1, 0.54]], 0.021); strap(m, [[0.09, 0.805], [0, 0.68], [-0.1, 0.54]], 0.019, -1); };
  const plate = (ink, k = 1.08) => m => m.ink(ink).put(0, 0, 0, () => m.scale(k, 1, 0.72 * k + 0.02).lathe([[0.126, 0.5], [0.122, 0.56], [0.155, 0.69], [0.143, 0.77], [0.08, 0.815]], m.n(12), { smooth: true }));
  const epaulette = (ink, r = 0.062) => m => { m.ink(ink); for (const s of [1, -1]) m.put(s * 0.158, 0.765, 0, () => m.sphere(r, m.n(8), { half: true, squash: 0.75 })); };
  const all = (...f) => m => { for (const g of f) g(m); };
  // Three strips side by side, not one cloth on another: they share their edges, so the wind cannot push one through the other.
  const striped = (m, w, h, cols) => { for (const [a, b, c] of [[0, 0.35, 'M'], [0.35, 0.65, 'A'], [0.65, 1, 'M']]) m.ink(c).put(0, a * h, 0, () => m.cloth(w, (b - a) * h, cols, 1)); };
  const flagpole = (h = 1.35, w = 0.42) => m => { m.ink('wood').bar([0, -0.55, 0], [0, h - 0.5, 0], 0.016, 5); m.ink('gold').ball(0, h - 0.48, 0, 0.032, 6, 1.5); m.on(J.CLOTH, [0, h - 0.68, 0], undefined, () => m.put(0, h - 0.83, 0, () => striped(m.rotateY(-PI / 2 - 0.5), w, 0.3, m.hi ? 8 : 4))); };
  const HELMET = m => { HAT.steel('M')(m); m.ink('A').lathe([[0.1225, 0.012], [0.12, 0.028]], m.n(12)); };
  const WORKER = { torso: 'M', bare: 0, sleeve: 'M', legs: '#b59a6a', belt: 'leather', skirt: { len: 0.1, flare: 0.15 }, bootH: 0.1 };

  // part name → { body, draw }. A name after the dot is another figure of the same unit.
  const PART = {
    'settler.man': [B.FOOT, person(m => man(m, { torso: 'M', legs: '#7a6244', belt: 'leather', skirt: { len: 0.14, flare: 0.165 }, beard: true, head: HAT.slouch, back: pack('#a88654', 'linen'), right: { j: J.ARM_R, e: [-0.22, 0.61, 0.02], h: [-0.24, 0.6, 0.17], held: m => m.ink('wood').bar([0, -0.58, 0.02], [0, 0.42, -0.02], 0.016, 5) } }))],
    'settler.woman': [B.FOOT, person(m => man(m, { torso: 'linen', sleeve: 'linen', legs: '#7a6244', belt: 'A', skirt: { ink: 'M.9', len: 0.37, flare: 0.19 }, head: HAT.hood('A'), hair: '#6e4a2c', left: { e: [0.23, 0.6, 0.02], h: [0.17, 0.56, 0.17], held: m => { m.ink('#b98b4e').put(0.03, -0.08, 0.06, () => { m.lathe([[0.06, 0], [0.1, 0.07], [0.095, 0.09]], m.n(8)); m.ink('#c8452e').ball(0.03, 0.09, 0.02, 0.04, 6).ink('#d9b04a').ball(-0.035, 0.09, 0, 0.042, 6).ink('#7f9a3c').ball(0, 0.09, -0.04, 0.038, 6); }); } } }))],
    'builder.pick': [B.FOOT, person(m => man(m, { ...WORKER, head: HAT.straw, right: { j: J.WORK, e: [-0.22, 0.64, 0.08], h: [-0.15, 0.72, 0.22], held: tilt(-0.25, 0, TOOL.pick) } }))],
    'builder.shovel': [B.FOOT, person(m => man(m, { ...WORKER, torso: 'linen', sleeve: 'linen', chest: m => apron(m.ink('M'), 0.36, 0.74, 1.7), head: HAT.straw, right: { j: J.ARM_R, e: [-0.22, 0.61, 0.0], h: [-0.2, 0.6, 0.17], held: TOOL.shovel } }))],
    'builder.hammer': [B.FOOT, person(m => man(m, { ...WORKER, beard: true, head: HAT.band('A'), chest: m => apron(m.ink('leather'), 0.34, 0.72, 1.7), right: { j: J.WORK, e: [-0.22, 0.62, 0.07], h: [-0.18, 0.68, 0.2], held: tilt(-0.1, 0, TOOL.hammer) }, left: { e: [0.19, 0.64, 0.02], h: [0.14, 0.84, 0.02], held: m => m.ink('pale').slab(0.035, 0.0, 0, 0.1, 0.03, 0.85, { bevel: 0.006 }).slab(0.05, 0.03, 0.03, 0.1, 0.03, 0.8, { bevel: 0.006 }) } }))],
    scout: [B.FOOT, person(m => man(m, { torso: '#b08a58', bare: 0, legs: '#6a5136', belt: 'leather', skirt: { len: 0.13, flare: 0.16 }, head: HAT.hood('M'), back: all(cape('M', 0.42), m => m.ink('leather').slab(0.12, 0.43, -0.02, 0.05, 0.11, 0.1, { bevel: 0.015 })), right: { ...POLE_ARM, j: J.THRUST, held: TOOL.spear(1.3, 0.6, '#c9c3b4') } }))],
    warrior: [B.FOOT, person(m => {
      const axe = m.rnd() < 0.5, skin = SKIN[2 + Math.floor(m.rnd() * 3)];
      return man(m, { skin, torso: skin, bare: 0, sleeve: skin, legs: null, boots: 'hide', bootH: 0.2, skirt: { ink: m.pick(['hide', '#8f6b42', '#9c7a4c']), len: 0.16, flare: 0.17 }, belt: 'leather', beard: m.rnd() < 0.6, head: m.rnd() < 0.55 ? HAT.band('M') : all(HAT.band('A'), m => { for (const s of [1, 0, -1]) m.ink(s ? 'linen' : 'M').put(s * 0.035, 0.05, -0.09, () => m.rotateX(-0.25).rotateZ(-s * 0.35).scale(1, 1, 0.3).lathe([[0.006, 0], [0.024, 0.1], [0, 0.2]], 5)); }),
        chest: all(m => m.ink('#d8cfb8').tube(Array.from({ length: 7 }, (_, i) => { const a = (i / 6 - 0.5) * 2.4; return [sin(a) * 0.1, 0.775 - cos(a) * 0.05, 0.035 + cos(a) * 0.07]; }), 0.012, 4), m => m.ink('M').put(0, 0.68, 0.1, () => m.slab(0, 0, 0, 0.2, 0.028, 0.02))), back: m.rnd() < 0.6 ? m => m.ink('fur').tube([[0.13, 0.8, 0.03], [0.0, 0.8, -0.08], [-0.13, 0.79, 0.03]], [0.05, 0.065, 0.05], 6) : null,
        right: { ...SWORD_ARM, j: J.SLASH, held: tilt(0.25, 0, axe ? TOOL.axe : TOOL.club) }, left: { ...SHIELD_ARM, held: lift(0.03, 0.02, 0.04, SHIELD.round(0.155, { ink: 'M', rim: 'hide', back: 'hide', sign: SHIELD.bar })) } });
    })],
    slinger: [B.SHOOT, person(m => man(m, { skin: SKIN[1 + Math.floor(m.rnd() * 3)], torso: 'M', bare: 0, legs: null, boots: 'leather', bootH: 0.09, skirt: { len: 0.17, flare: 0.17, hem: 'A' }, belt: 'leather', head: HAT.band('A'), back: m => m.ink('hide').put(0.15, 0.44, 0.02, () => m.sphere(0.07, 7, { squash: 1.1 })), left: { e: [0.23, 0.63, 0.08], h: [0.2, 0.68, 0.26], held: m => m.ink('#8d8a84').ball(0, 0.03, 0.02, 0.034, 6) },
      right: { j: 0, e: [-0.24, 0.84, 0.0], h: [-0.2, 1.05, 0.02], held: m => m.on(J.SLING, [0, 0.03, 0], undefined, () => { m.ink('leather').tube([[0, 0.03, 0], [0.13, 0.08, 0.03], [0.26, 0.1, 0]], 0.009, 4).tube([[0, 0.03, 0], [0.13, 0.05, -0.03], [0.26, 0.09, -0.02]], 0.009, 4); m.slab(0.28, 0.07, 0, 0.07, 0.03, 0.06); m.on(J.LOADED, [0.28, 0.1, 0], undefined, () => m.ink('#8d8a84').ball(0.28, 0.1, 0, 0.032, 6)); }) } }))],
    archer: [B.SHOOT, person(m => bowman(m, { torso: 'M', bare: 0, legs: null, boots: 'leather', bootH: 0.15, skirt: { len: 0.17, flare: 0.17, hem: 'A' }, belt: 'leather', head: HAT.band('A'), back: quiver }))],
    crossbow: [B.SHOOT, person(m => man(m, { torso: '#c8b48a', sleeve: '#c8b48a', legs: 'M.75', belt: 'leather', skirt: { ink: '#c8b48a', len: 0.16, flare: 0.17, hem: 'M' }, head: HAT.kettle, chest: m => m.ink('M').put(0, 0, 0, () => m.scale(1, 1, 0.76).lathe([[0.124, 0.44], [0.12, 0.54], [0.157, 0.69], [0.12, 0.79]], m.n(12), { smooth: true })), back: pavise, both: LOW(TOOL.crossbow) }))],
    spearman: [B.FOOT, person(m => man(m, { torso: 'linen', bare: 0, legs: null, boots: 'bronze', bootH: 0.23, skirt: { ink: 'M', len: 0.16, flare: 0.17, hem: 'A' }, belt: 'bronze', chest: plate('#d9c9a0', 1.05), head: HAT.corinth('M'), right: { ...POLE_ARM, j: J.THRUST, held: TOOL.spear(1.55, 0.6) }, left: { ...SHIELD_ARM, held: lift(0.02, 0.0, 0.04, SHIELD.round(0.215, { sign: SHIELD.star, rim: 'bronze' })) } }))],
    swordsman: [B.FOOT, person(m => man(m, { torso: 'steel', bare: 0, sleeve: 'M', legs: null, hair: false, boots: 'leather', bootH: 0.16, skirt: { ink: 'M', len: 0.17, flare: 0.17 }, belt: 'leather', chest: all(plate('steel', 1.06), m => { m.ink('iron'); if (m.hi) for (const y of [0.56, 0.615, 0.67]) m.put(0, y, 0, () => m.scale(1, 1, 0.76).lathe([[0.137 + (y - 0.56) * 0.25, 0], [0.142 + (y - 0.56) * 0.25, 0.012]], 12)); }, epaulette('steel', 0.075)), head: HAT.legion('M'), right: { ...SWORD_ARM, j: J.SLASH, held: tilt(0.45, 0, TOOL.sword(0.34, 0.052)) }, left: { ...SHIELD_ARM, held: lift(0.0, -0.05, 0.06, SHIELD.scutum) } }))],
    'swordsman.flag': [B.FOOT, person(m => man(m, { torso: 'steel', bare: 0, sleeve: 'M', legs: null, hair: false, boots: 'leather', bootH: 0.16, skirt: { ink: 'M', len: 0.17, flare: 0.17 }, belt: 'leather', chest: all(plate('brass', 1.06), epaulette('fur', 0.08)), back: cape('fur', 0.3), head: HAT.legion('A'), right: { ...POLE_ARM, j: 0, held: m => { m.ink('wood').bar([0, -0.58, 0], [0, 1.0, 0], 0.017, 5); m.bar([-0.17, 0.92, 0], [0.17, 0.92, 0], 0.012, 4); m.ink('gold').ball(0, 1.06, 0, 0.05, 7, 1.2); m.on(J.NONE, undefined, undefined, () => { m.ink('M').slab(0, 0.57, 0.012, 0.3, 0.35, 0.014); m.ink('A').slab(0, 0.57, 0.014, 0.3, 0.035, 0.016).slab(0, 0.66, 0.014, 0.05, 0.2, 0.018).slab(0, 0.74, 0.014, 0.19, 0.045, 0.018); }); } } }))],
    pikeman: [B.FOOT, person(m => man(m, { torso: 'M', sleeve: 'M.85', legs: '#8f8468', belt: 'leather', skirt: { len: 0.14, flare: 0.17, hem: 'A' }, chest: m => { m.ink('A'); m.slab(0, 0.56, 0.104, 0.035, 0.2, 0.014).slab(0, 0.65, 0.106, 0.13, 0.035, 0.014); }, head: HAT.kettle, both: POLE(TOOL.pike) }))],
    'pikeshot.pike': [B.FOOT, person(m => man(m, { torso: 'M', sleeve: 'M', legs: '#d9c79c', boots: 'black', bootH: 0.2, belt: 'A', skirt: { ink: 'M.85', len: 0.15, flare: 0.185 }, chest: all(plate('steel', 1.08), m => m.ink('linen').lathe([[0.1, 0.8], [0.115, 0.825], [0.06, 0.845]], m.n(10))), head: HAT.morion, both: POLE(TOOL.pike) }))],
    'pikeshot.gun': [B.SHOOT, person(m => man(m, { torso: '#b58a4e', sleeve: 'M', legs: 'M.8', boots: 'black', bootH: 0.2, belt: 'leather', skirt: { ink: '#b58a4e', len: 0.13, flare: 0.17 }, chest: all(sash('A'), m => { m.ink('wood'); if (m.hi) for (let i = 0; i < 4; i++) m.put(0.065 - i * 0.045, 0.7 - i * 0.045, 0.118, () => m.cylinder(0.013, 0.013, 0.05, 5)); }), beard: true, head: HAT.morion, both: HIGH(TOOL.musket(0.62)) }))],
    musketman: [B.SHOOT, person(m => man(m, { torso: 'M', sleeve: 'M', glove: '#d9c79c', legs: '#8a6a44', boots: '#5b3c26', bootH: 0.25, belt: 'leather', skirt: { len: 0.17, flare: 0.19, hem: 'A' }, chest: all(sash('A'), m => m.ink('linen').lathe([[0.11, 0.79], [0.125, 0.815], [0.055, 0.85]], m.n(10))), beard: m.rnd() < 0.5, head: HAT.plumed('#6f5238', m.rnd() < 0.5 ? 'A' : 'white'), both: HIGH(TOOL.musket(0.66)) }))],
    rifleman: [B.SHOOT, person(m => man(m, { torso: 'M', sleeve: 'M', legs: '#e6dfce', boots: 'black', bootH: 0.19, belt: 'white', skirt: { len: 0.13, flare: 0.16 }, chest: all(belts('white'), epaulette('A', 0.066)), back: pack('#6a4a30', '#8d9aa5'), head: HAT.shako('#2c2b30', 'A'), both: HIGH(TOOL.musket(0.6, 0.24)) }))],
    'rifleman.flag': [B.SHOOT, person(m => man(m, { torso: 'M', sleeve: 'M', legs: '#e6dfce', boots: 'black', bootH: 0.19, belt: 'A', skirt: { len: 0.13, flare: 0.16 }, chest: all(sash('A'), epaulette('gold', 0.068)), head: HAT.shako('#2c2b30', 'white'), right: { ...POLE_ARM, j: 0, held: flagpole(1.5, 0.48) } }))],
    infantry: [B.SHOOT, person(m => man(m, { torso: '#b3a26c', sleeve: '#b3a26c', legs: '#a08c5a', boots: 'boot', bootH: 0.2, belt: '#7d683e', skirt: { len: 0.1, flare: 0.15 }, chest: all(m => { m.ink('#7d683e'); for (const s of [1, -1]) { strap(m, [[s * 0.07, 0.81], [s * 0.065, 0.55]]); m.slab(s * 0.068, 0.5, 0.1, 0.06, 0.06, 0.035, { bevel: 0.008 }); } }, band), back: pack('#9b8750', '#6a6d48'), head: HELMET, both: LOW(TOOL.rifle(0.5)) }))],
    ranger: [B.SHOOT, person(m => man(m, { torso: 'M', sleeve: 'M', legs: '#a08a5c', boots: '#5b3c26', bootH: 0.26, belt: 'leather', skirt: { len: 0.15, flare: 0.165, hem: '#c9a468' }, chest: m => { sash('leather')(m); m.ink('M').put(0, 0.79, 0, () => m.lathe([[0.09, 0], [0.1, 0.02], [0.055, 0.055]], m.n(10))); }, back: pack('#8f7346', '#d9c79c'), beard: m.rnd() < 0.5, head: HAT.slouch, both: HIGH(TOOL.rifle(0.56, { scope: 1 })) }))],
    specops: [B.SHOOT, person(m => man(m, { skin: '#c48e66', torso: '#616a55', sleeve: '#616a55', legs: '#666f5b', glove: '#2b2d2b', boots: 'black', bootH: 0.16, belt: 'black', chest: all(m => { m.ink('#2f332d').put(0, 0, 0, () => m.scale(1.1, 1, 0.86).lathe([[0.124, 0.52], [0.15, 0.56], [0.158, 0.72], [0.1, 0.8]], m.n(10), { smooth: true })); m.ink('#3d4238'); for (const x of [-0.07, 0, 0.07]) m.slab(x, 0.55, 0.128, 0.05, 0.075, 0.035, { bevel: 0.008 }); }, band), back: m => { pack('#383c34')(m); m.ink('M').slab(0, 0.6, -0.2, 0.15, 0.11, 0.012); }, head: m => { HAT.ops(m); m.ink('M').push().scale(0.35, 1, 1).tube(arc(0.117, 0.5, 2.9, m.hi ? 6 : 3), 0.026, 5).pop(); }, both: LOW(TOOL.rifle(0.4, { ink: '#2e302f', mag: 1, can: 1, scope: 1 })) }))],
  };
  function band(m) { m.ink('M'); for (const s of [1, -1]) m.put(s * 0.18, 0.66, -0.005, () => m.rotateZ(s * 0.33).cylinder(0.064, 0.062, 0.075, m.n(8))); } // arm bands: the team colour of modern soldiers
  function pavise(m) { m.put(0, 0.3, -0.15, () => { m.rotateX(-0.06); m.ink('oak').slab(0, 0, 0.01, 0.28, 0.5, 0.02, { bevel: 0.01 }); m.ink('M').slab(0, 0.012, -0.012, 0.255, 0.476, 0.03, { bevel: 0.01 }); m.ink('A').slab(0, 0.02, -0.032, 0.05, 0.46, 0.018, { bevel: 0.008 }).slab(0, 0.28, -0.03, 0.24, 0.05, 0.014); }); }
  // Bow drawn and aimed a little upwards; the body stands sideways to the shot.
  function bowman(m, o) {
    const bow = [0.05, 0.8, 0.34], back = [-0.03, 0.83, 0.05];
    return man(m, { ...o, left: { j: 0, e: [0.13, 0.78, 0.17], h: bow }, right: { j: J.DRAW, e: [-0.24, 0.8, -0.05], h: back },
      chest: m => {
        if (o.vest) o.vest(m);
        const tip = (s, k) => [bow[0], bow[1] + s * (k === 2 ? 0.36 : 0.2), bow[2] - (k === 2 ? 0.125 : 0.015)];
        m.ink('#6b4223').tube([tip(1, 2), [bow[0], bow[1] + 0.31, bow[2] - 0.07], tip(1, 1), bow, tip(-1, 1), [bow[0], bow[1] - 0.31, bow[2] - 0.07], tip(-1, 2)], [0.008, 0.016, 0.02, 0.022, 0.02, 0.016, 0.008], m.n(5));
        m.ink('linen'); for (const s of [1, -1]) m.on(J.STRING, tip(s, 2), undefined, () => m.bar(tip(s, 2), back, 0.006, 3));
        m.on(J.LOADED, back, undefined, () => { m.ink('pale').bar(back, [bow[0] + 0.01, bow[1] - 0.005, bow[2] + 0.13], 0.009, 4); m.ink('steel').bar([bow[0] + 0.01, bow[1] - 0.005, bow[2] + 0.12], [bow[0] + 0.015, bow[1] - 0.01, bow[2] + 0.19], 0.02, 4, 0.002); m.ink('A').bar(back, [back[0] + 0.012, back[1] - 0.003, back[2] + 0.07], 0.018, 4, 0.01); });
      } });
  }

  // ---------- riders ----------
  const RIDER = PERSON * 0.86;
  const mounted = (h, r) => m => { m.push().scale(RIDER * m.range(0.98, 1.02)); horse(m, h(m)); m.put(0, 0.43, -0.03, () => man(m, { ride: true, ...r(m) })); m.pop(); };
  const LANCE = m => { m.ink('M').bar([0, -0.5, 0], [0, -0.06, 0], 0.03, 6, 0.036); m.ink('A').bar([0, 0.06, 0], [0, 0.5, 0], 0.032, 6, 0.027); m.ink('M').bar([0, 0.5, 0], [0, 1.15, 0], 0.027, 6, 0.018); m.ink('steel').put(0, -0.02, 0, () => m.lathe([[0.03, 0], [0.085, 0.02], [0.03, 0.14]], m.n(8))); spearHead(m, 1.15, 0.15, 0.034);
    m.on(J.CLOTH, [0, 1.02, 0], undefined, () => { m.ink('A').put(0, 0.9, 0, () => { m.rotateY(PI / 2 + 0.25); m.cloth(0.36, 0.2, m.hi ? 6 : 3, 1, { taper: 0.25 }); }); }); };
  function wheel(m, x, y, z, r, w, ink = 'wood', spokes = 8, tyre = 'iron') { // round the x axis
    m.on(J.WHEEL, [x, y, z], undefined, () => m.put(x, y, z, () => {
      m.rotateZ(PI / 2); const k = m.n(16);
      if (!spokes) { m.ink(tyre).put(0, -w / 2, 0, () => m.lathe([[r * 0.6, 0.0], [r * 0.94, 0], [r, w * 0.2], [r, w * 0.8], [r * 0.94, w], [r * 0.6, w]], k)); m.ink(ink).put(0, -w * 0.42, 0, () => m.cylinder(r * 0.62, r * 0.62, w * 0.84, k)); if (m.hi) for (let i = 0; i < 5; i++) m.put(sin(i * 1.257) * r * 0.36, -w * 0.5, cos(i * 1.257) * r * 0.36, () => m.cylinder(r * 0.09, r * 0.09, w, 5)); return; }
      m.ink(ink).put(0, -w / 2, 0, () => m.lathe([[r * 0.8, 0], [r * 0.94, 0], [r * 0.94, w], [r * 0.8, w], [r * 0.8, 0]], k)); m.ink(tyre).put(0, -w / 2, 0, () => m.lathe([[r * 0.93, 0], [r, 0], [r, w], [r * 0.93, w]], k));
      m.ink(ink).put(0, -w, 0, () => m.cylinder(r * 0.17, r * 0.17, w * 2, m.n(8))); for (let i = 0; i < spokes; i++) { const a = i / spokes * TAU; m.bar([0, 0, 0], [sin(a) * r * 0.86, 0, cos(a) * r * 0.86], r * 0.055, 4); }
    }));
  }
  // A shape drawn from the side: points [z, y], as wide as w, soft edges. Hulls, tracks, turrets.
  const side = (m, pts, w, o = {}) => {
    const x = o.x || 0, b = m.hi && o.bevel || 0, c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]), t = o.taper === undefined ? 1 : o.taper, y0 = min(...pts.map(p => p[1])), y1 = max(...pts.map(p => p[1]));
    const ring = (xx, d) => pts.map(p => { const l = Math.hypot(p[0] - c[0], p[1] - c[1]) || 1, k = 1 - d / l; return [x + xx * (1 - (1 - t) * (p[1] - y0) / (y1 - y0 || 1)), c[1] + (p[1] - c[1]) * k, c[0] + (p[0] - c[0]) * k]; });
    return m.loft(b ? [ring(-w / 2, b), ring(-w / 2 + b, 0), ring(w / 2 - b, 0), ring(w / 2, b)] : [ring(-w / 2, 0), ring(w / 2, 0)], { crease: 32, ...o });
  };
  const loop = (x0, x1, y0, y1, k = 5) => { const r = (y1 - y0) / 2, out = []; for (let i = 0; i <= k; i++) { const a = -PI / 2 + PI * i / k; out.push([x1 - r + cos(a) * r, y0 + r + sin(a) * r]); } for (let i = 0; i <= k; i++) { const a = PI / 2 + PI * i / k; out.push([x0 + r + cos(a) * r, y0 + r + sin(a) * r]); } return out; };

  function ox(m, coat) {
    const n = m.n; for (const [j, s, z, f] of [[J.HLEG_FL, 1, 0.3, 1], [J.HLEG_FR, -1, 0.32, 1], [J.HLEG_BL, 1, -0.36, 0], [J.HLEG_BR, -1, -0.34, 0]]) m.on(j, [s * 0.12, 0.5, z], undefined, () => { m.ink(coat).tube([[s * 0.11, 0.56, z], [s * 0.11, 0.28, z - (f ? 0 : 0.03)], [s * 0.11, 0.08, z]], [0.1, 0.06, 0.045], n(7), { cap: false }); m.ink('#2a211c').put(s * 0.11, 0, z + 0.01, () => m.cylinder(0.062, 0.05, 0.085, n(7))); });
    m.ink(coat).skin([[0.68, -0.54, 0.05, 0.06], [0.68, -0.5, 0.15, 0.15], [0.66, -0.3, 0.2, 0.2], [0.62, -0.05, 0.215, 0.215], [0.66, 0.2, 0.2, 0.23], [0.68, 0.36, 0.14, 0.18], [0.68, 0.43, 0.06, 0.1]], 11);
    m.on(J.TAIL, [0, 0.8, -0.54], undefined, () => m.ink(coat).tube([[0, 0.78, -0.54], [0, 0.6, -0.6], [0, 0.34, -0.58]], [0.02, 0.014, 0.03], 5));
    m.on(J.HHEAD, [0, 0.72, 0.36], undefined, () => {
      m.ink(coat).skin([[0.72, 0.32, 0.11, 0.15], [0.76, 0.48, 0.095, 0.12], [0.76, 0.56, 0.1, 0.11], [0.68, 0.68, 0.075, 0.085], [0.6, 0.77, 0.065, 0.06], [0.57, 0.8, 0.035, 0.035]], 9, { upright: false });
      m.ink('#3a2a22').put(0, 0.585, 0.785, () => m.sphere(0.05, 7, { squash: 0.8 })); m.ink('linen'); for (const s of [1, -1]) m.tube([[s * 0.06, 0.85, 0.53], [s * 0.17, 0.87, 0.54], [s * 0.22, 0.97, 0.56]], [0.03, 0.022, 0.004], 5);
    });
  }
  function hoops(m, z0, z1, w, h, y, inks) { // wagon cover: arches from back to front
    const k = m.hi ? 8 : 5, r = (z, g) => { const q = []; for (let i = 0; i <= k; i++) { const a = PI * i / k; q.push([cos(a) * w * g, y + Math.pow(sin(a), 0.8) * h * g, z]); } for (let i = k; i >= 0; i--) { const a = PI * i / k; q.push([cos(a) * w * g * 0.93, y + Math.pow(sin(a), 0.8) * h * g * 0.93, z]); } return q; }, n = 6, R = [];
    for (let i = 0; i <= n; i++) R.push(r(z0 + (z1 - z0) * i / n, i % 2 ? 0.955 : 1.02)); m.loft(R, { paint: j => inks[j % inks.length], crease: 60 });
  }
  const dog = m => {
    const c = m.pick(['#8a5f38', '#b58a58', '#5b4636']); m.push().scale(PERSON * 0.62);
    for (const [j, s, z] of [[J.HLEG_FL, 1, 0.2], [J.HLEG_FR, -1, 0.22], [J.HLEG_BL, 1, -0.24], [J.HLEG_BR, -1, -0.22]]) m.on(j, [s * 0.07, 0.34, z], undefined, () => m.ink(c).tube([[s * 0.07, 0.36, z], [s * 0.07, 0.18, z], [s * 0.07, 0.0, z + 0.01]], [0.06, 0.035, 0.035], m.n(6)));
    m.ink(c).skin([[0.44, -0.33, 0.04, 0.05], [0.43, -0.28, 0.09, 0.1], [0.43, 0, 0.1, 0.11], [0.45, 0.2, 0.11, 0.13], [0.5, 0.3, 0.07, 0.09]], 8);
    m.on(J.TAIL, [0, 0.48, -0.32], undefined, () => m.ink(c).tube([[0, 0.48, -0.31], [0, 0.6, -0.42], [0, 0.72, -0.43]], [0.03, 0.03, 0.01], 5));
    m.on(J.HHEAD, [0, 0.5, 0.26], undefined, () => { m.ink(c).skin([[0.46, 0.2, 0.08, 0.11], [0.62, 0.3, 0.07, 0.08]], 7); m.skin([[0.68, 0.24, 0.05, 0.05], [0.68, 0.3, 0.085, 0.085], [0.66, 0.38, 0.075, 0.07], [0.62, 0.46, 0.04, 0.045], [0.61, 0.54, 0.036, 0.036]], 7); m.ink('#1c1512').ball(0, 0.63, 0.545, 0.022, 5); m.ink('#4a3222'); for (const s of [1, -1]) m.put(s * 0.06, 0.73, 0.28, () => m.rotateZ(-s * 0.3).cone(0.03, 0.09, 4)); m.ink('M').put(0, 0.56, 0.27, () => m.rotateX(0.7).lathe([[0.085, -0.02], [0.09, 0.025]], 8)); });
    m.pop();
  };

  Object.assign(PART, {
    'settler.wagon': [B.CART, m => {
      m.push().scale(0.47); m.body(B.OX); for (const s of [1, -1]) m.at(s * 0.235, 0, 0.72, 0, 0.92, () => ox(m, s > 0 ? '#a9784c' : '#d9c6a4')); m.ink('wood').slab(0, 0.76, 1.0, 0.72, 0.05, 0.07, { bevel: 0.015 }); m.body(B.CART);
      m.ink('oak').bar([0, 0.4, -0.3], [0, 0.72, 1.0], 0.025, 5); m.slab(0, 0.36, -0.72, 0.56, 0.06, 1.12, { bevel: 0.01 }); m.ink('wood'); for (const s of [1, -1]) m.put(s * 0.3, 0.42, -0.72, () => m.rotateZ(-s * 0.16).box(0.035, 0.2, 1.14, { bevel: 0.01 })); m.ink('M').slab(0, 0.42, -0.13, 0.6, 0.18, 0.04, { bevel: 0.01 }).slab(0, 0.42, -1.3, 0.6, 0.18, 0.04, { bevel: 0.01 });
      m.ink('linen'); hoops(m, -1.27, -0.2, 0.345, 0.56, 0.6, ['linen', 'linen', 'M', 'linen', 'linen', 'linen']); m.ink('#8a6a44').put(0.05, 0.56, -0.35, () => m.blob(0.15, 3, { squash: 0.9 })); m.ink('A').slab(-0.16, 0.5, -0.3, 0.16, 0.22, 0.16, { bevel: 0.02 });
      for (const s of [1, -1]) { wheel(m, s * 0.37, 0.3, -1.06, 0.3, 0.055); wheel(m, s * 0.37, 0.25, -0.3, 0.25, 0.055); } m.pop();
    }],
    'scout.dog': [B.DOG, dog],
    horseman: [B.HORSE, mounted(() => ({ cloth: { ink: 'M', low: 0.62 }, saddle: false }), m => ({ torso: 'M', bare: 0, legs: null, boots: 'leather', bootH: 0.15, belt: 'leather', skirt: { len: 0.06, flare: 0.16 }, chest: plate('bronze'), back: cape('A', 0.44), head: HAT.attic, right: { ...POLE_ARM, j: J.THRUST, held: tilt(0.35, 0, TOOL.spear(1.5, 0.62)) }, left: { e: [0.23, 0.6, 0.03], h: [0.21, 0.6, 0.17], held: m => m.put(0.05, 0, 0.0, () => { m.rotateY(0.85); SHIELD.round(0.165, { sign: SHIELD.bar })(m); }) } }))],
    knight: [B.HORSE, mounted(m => ({ coat: '#8d7f72', cloth: { ink: 'M', from: -0.5, to: 0.36, low: 0.3, flare: 1.2 }, mask: m => { m.ink('M').skin([[0.74, 0.25, 0.115, 0.175], [0.87, 0.365, 0.095, 0.15], [1.0, 0.45, 0.078, 0.117], [1.1, 0.495, 0.066, 0.095]], 9, { paint: j => j === 1 ? 'A' : null }); m.ink('steel').skin([[1.19, 0.5, 0.05, 0.05], [1.15, 0.575, 0.066, 0.075], [1.09, 0.65, 0.052, 0.055]], 8); m.ink('A').put(0, 1.21, 0.55, () => m.rotateX(0.5).cone(0.02, 0.1, 5)); } }),
      m => ({ torso: 'steel', sleeve: 'steel', glove: 'steel', legs: 'steel', boots: 'steel', bootH: 0.2, belt: 'A', hair: false, skirt: { ink: 'M', len: 0.08, flare: 0.17 }, chest: all(m => m.ink('M').push().scale(1.05, 1, 0.77).lathe([[0.124, 0.5], [0.12, 0.56], [0.155, 0.69], [0.143, 0.77]], m.n(12), { smooth: true }).pop(), epaulette('steel', 0.078), m => { m.ink('A').slab(0, 0.57, 0.112, 0.035, 0.19, 0.014).slab(0, 0.66, 0.115, 0.13, 0.035, 0.014); }), head: m => { HAT.great(m); plume(m, 'M', [[0, 0.12, 0], [0, 0.21, -0.03], [0, 0.22, -0.13], [0, 0.13, -0.2]], [0.02, 0.042, 0.036, 0.008]); }, right: { ...POLE_ARM, j: J.THRUST, held: tilt(0.32, 0, LANCE) }, left: { e: [0.23, 0.6, 0.03], h: [0.2, 0.6, 0.17], held: m => m.put(0.05, 0, 0.01, () => { m.rotateY(0.8); SHIELD.heater(1.05)(m); }) } }))],
    cavalry: [B.HORSE, mounted(m => ({ coat: m.pick(['#3a2a22', '#5d3820', '#6e4528']), blaze: m.rnd() < 0.5, socks: '#e6dccb', cloth: { ink: 'M', from: -0.36, to: 0.14, low: 0.5, hem: 'A' } }), m => ({ torso: 'M', sleeve: 'M', glove: 'white', legs: '#e6dfce', boots: 'black', bootH: 0.3, belt: 'A', skirt: { len: 0.07, flare: 0.15 }, chest: all(m => { m.ink('A'); for (let i = 0; i < 4; i++) m.slab(0, 0.57 + i * 0.055, 0.108 - abs(i - 1.5) * 0.004, 0.17 - i * 0.008, 0.02, 0.012); }, epaulette('A', 0.06)), back: m => m.on(J.CLOTH, [0.12, 0.78, -0.05], undefined, () => m.ink('M.8').slab(0.14, 0.5, -0.11, 0.17, 0.3, 0.05, { bevel: 0.02, taper: 0.8 }).ink('fur').slab(0.14, 0.77, -0.1, 0.16, 0.05, 0.07, { bevel: 0.02 })), head: HAT.busby, right: { e: [-0.25, 0.66, 0.03], h: [-0.23, 0.78, 0.16], j: J.SLASH, held: tilt(-0.1, 0.1, TOOL.sabre) }, left: { e: [0.2, 0.6, 0.06], h: [0.08, 0.56, 0.2] } }))],
    chariot: [B.CART, m => {
      m.push().scale(0.47); m.body(B.HORSE); for (const s of [1, -1]) m.at(s * 0.235, 0, 0.56, 0, 0.94, () => horse(m, { coat: s > 0 ? '#8a5a34' : '#a9744a', saddle: false, cloth: { ink: 'M', from: -0.1, to: 0.2, low: 0.62 }, mask: m => { m.ink('A').put(0, 1.2, 0.5, () => { m.rotateX(-0.3); m.scale(1, 1, 0.35).lathe([[0.012, 0], [0.05, 0.1], [0, 0.22]], 6); }); } })); m.body(B.CART);
      m.ink('wood').slab(0, 0.8, 0.82, 0.74, 0.045, 0.06, { bevel: 0.012 }).bar([0, 0.34, -0.5], [0, 0.8, 0.82], 0.026, 5); m.slab(0, 0.32, -0.62, 0.62, 0.05, 0.56, { bevel: 0.012 });
      const q = []; for (let i = 0; i <= 8; i++) { const a = PI * i / 8; q.push([cos(a) * 0.32, 0, -0.62 + Math.pow(sin(a), 0.7) * 0.34]); } const wall = y => [...q.map(p => [p[0], y + (p[2] + 0.62) * 0.3, p[2]]), ...q.slice().reverse().map(p => [p[0] * 0.93, y + (p[2] + 0.62) * 0.3, p[2] - 0.02])]; m.ink('M').loft([wall(0.36), wall(0.66), wall(0.7)], { paint: j => j ? 'gold' : null }); m.ink('A'); for (const s of [1, -1]) m.put(s * 0.27, 0.53, -0.47, () => m.rotateY(s * 0.95).rotateX(PI / 2).cylinder(0.1, 0.1, 0.03, 8));
      for (const s of [1, -1]) wheel(m, s * 0.4, 0.34, -0.66, 0.34, 0.05, 'pale', 6, 'bronze');
      m.body(B.CART); const P = { bare: 0, legs: null, boots: 'leather', belt: 'leather', skirt: { ink: 'linen', len: 0.15, flare: 0.16, hem: 'A' }, torso: 'M' };
      m.put(0.15, 0.37, -0.55, () => man(m, { ...P, head: HAT.band('A'), left: { j: 0, e: [0.2, 0.63, 0.1], h: [0.1, 0.66, 0.27] }, right: { j: 0, e: [-0.2, 0.63, 0.1], h: [-0.06, 0.66, 0.27], held: m => m.ink('leather').bar([0, 0, 0], [-0.2, -0.05, 0.75], 0.01, 3) } })); m.put(-0.14, 0.37, -0.72, () => bowman(m, { ...P, torso: 'linen', head: HAT.band('M'), back: quiver })); m.pop();
    }],
  });

  // ---------- guns and siege engines ----------
  const CREW = { // gunners: hands on a tool, in the dress of their time
    roman: m => ({ torso: 'M', bare: 0, legs: null, boots: 'leather', bootH: 0.12, belt: 'leather', skirt: { len: 0.17, flare: 0.17, hem: 'A' } }),
    medieval: m => ({ torso: 'M', sleeve: 'M.85', legs: '#8f8468', belt: 'leather', skirt: { len: 0.15, flare: 0.17 } }),
    gunner: m => ({ torso: 'M', sleeve: 'M', legs: '#e6dfce', boots: 'black', bootH: 0.2, belt: 'white', skirt: { len: 0.17, flare: 0.175, hem: 'A' }, chest: belts('white') }),
    blue: m => ({ torso: 'M', sleeve: 'M', legs: '#a9a08a', boots: 'black', bootH: 0.2, belt: 'leather', skirt: { len: 0.13, flare: 0.16 }, chest: m => { m.ink('A'); if (m.hi) for (let i = 0; i < 4; i++) m.ball(0, 0.57 + i * 0.05, 0.112, 0.013, 5); } }),
    olive: m => ({ torso: '#b3a26c', sleeve: '#b3a26c', legs: '#a08c5a', boots: 'boot', bootH: 0.2, belt: '#7d683e', skirt: { len: 0.1, flare: 0.15 }, chest: band, back: null }),
  };
  const ROD = tilt(0.3, 0, m => { m.ink('pale').bar([0, -0.5, 0], [0, 0.55, 0], 0.016, 5); m.ink('#b9b0a0').bar([0, 0.53, 0], [0, 0.66, 0], 0.045, 7); });
  const LOW_MAN = draw => person(m => { m.push().translate(0, -0.2, 0); draw(m); m.pop(); });
  const SHELL = (ink = 'brass', r = 0.032, l = 0.2) => m => m.put(0, -0.05, 0.02, () => { m.ink(ink).cylinder(r, r, l * 0.6, 7); m.ink('#6b6f74').put(0, l * 0.6, 0, () => m.lathe([[r, 0], [r * 0.8, l * 0.22], [0, l * 0.42]], 7, { smooth: true })); });
  // barrel along +z through x, y, z, pitched up by `up`, sliding back when it fires
  const barrel = (m, x, y, z, up, draw) => m.put(x, y, z, () => { m.rotateX(-up); m.on(J.RECOIL, [0, 0, 0], [0, 0, 1], () => { m.push().rotateX(PI / 2); draw(m); m.pop(); }); });
  const muzzleAt = (m, x, y, z, up, l, r) => m.put(x, y, z, () => { m.rotateX(-up); flash(m, 0, 0, l, r); });

  Object.assign(PART, {
    catapult: [B.GUN, m => {
      m.push().scale(0.66); m.ink('wood'); for (const s of [1, -1]) { m.slab(s * 0.24, 0.2, 0, 0.09, 0.12, 1.3, { bevel: 0.02 }); m.ink('oak').put(s * 0.24, 0.3, 0.16, () => m.rotateX(-0.12).box(0.08, 0.5, 0.1, { bevel: 0.015 })); m.bar([s * 0.24, 0.74, 0.1], [s * 0.24, 0.3, -0.34], 0.035, 5); m.bar([s * 0.24, 0.74, 0.12], [s * 0.24, 0.3, 0.55], 0.035, 5); m.ink('wood'); }
      for (const z of [-0.56, 0.56]) m.slab(0, 0.2, z, 0.56, 0.1, 0.1, { bevel: 0.02 }); m.ink('M').slab(0, 0.72, 0.1, 0.62, 0.13, 0.13, { bevel: 0.03 }); m.ink('A'); for (const s of [1, -1]) m.slab(s * 0.16, 0.715, 0.1, 0.05, 0.14, 0.14, { bevel: 0.03 });
      m.ink('rope').put(-0.28, 0.3, -0.14, () => m.rotateZ(-PI / 2).cylinder(0.085, 0.085, 0.56, 9)); m.ink('iron'); for (const s of [1, -1]) m.put(s * 0.3, 0.3, -0.14, () => m.rotateZ(-s * PI / 2).cylinder(0.1, 0.08, 0.05, 9));
      m.on(J.CATA, [0, 0.3, -0.14], undefined, () => { m.ink('pale').tube([[0, 0.28, -0.08], [0, 0.36, -0.4], [0, 0.48, -0.86]], [0.05, 0.045, 0.034], 6); m.ink('leather').put(0, 0.48, -0.92, () => m.rotateX(0.2).lathe([[0, -0.03], [0.09, 0], [0.13, 0.07], [0.11, 0.07], [0.07, 0.02]], m.n(9))); });
      m.on(J.LOADED, [0, 0.55, -0.92], undefined, () => m.ink('#8f8c86').put(0, 0.56, -0.92, () => m.blob(0.1, 4, { rough: 0.12 }))); m.ink('iron').bar([0, 0.3, -0.55], [0, 0.42, -0.6], 0.02, 5);
      for (const s of [1, -1]) for (const z of [-0.42, 0.42]) wheel(m, s * 0.35, 0.19, z, 0.19, 0.07, 'oak', 0, 'wood'); m.pop();
    }],
    'catapult.crew': [B.SHOOT, person(m => man(m, { ...CREW.roman(m), head: HAT.legion('M'), right: { j: J.WORK, e: [-0.22, 0.64, 0.06], h: [-0.16, 0.66, 0.2], held: TOOL.hammer } }))],
    'catapult.load': [B.SHOOT, person(m => man(m, { ...CREW.roman(m), head: HAT.band('A'), left: { j: 0, e: [0.2, 0.6, 0.09], h: [0.08, 0.57, 0.22] }, right: { j: 0, e: [-0.2, 0.6, 0.09], h: [-0.08, 0.57, 0.22], held: m => m.ink('#8f8c86').put(0.08, 0.06, 0.02, () => m.blob(0.1, 2, { rough: 0.12 })) } }))],
    trebuchet: [B.CART, m => {
      m.push().scale(0.7); m.ink('wood'); for (const s of [1, -1]) { m.slab(s * 0.24, 0.06, 0, 0.08, 0.09, 1.16, { bevel: 0.015 }); m.bar([s * 0.24, 0.1, 0.5], [s * 0.15, 1.16, 0.0], 0.042, 5, 0.034); m.bar([s * 0.24, 0.1, -0.5], [s * 0.15, 1.16, 0.0], 0.042, 5, 0.034); m.ink('oak').bar([s * 0.2, 0.55, 0.29], [s * 0.2, 0.55, -0.29], 0.03, 5).bar([s * 0.24, 0.12, 0], [s * 0.16, 1.12, 0], 0.03, 5); m.ink('wood'); }
      for (const z of [-0.5, 0, 0.5]) m.slab(0, 0.06, z, 0.66, 0.08, 0.08, { bevel: 0.015 }); m.ink('iron').bar([-0.2, 1.17, 0], [0.2, 1.17, 0], 0.035, 8);
      const a = 0.62, arm = (d, off = 0) => [0, 1.17 - sin(a) * d + cos(a) * off, -cos(a) * d - sin(a) * off];
      m.on(J.CATA, [0, 1.17, 0], undefined, () => { m.ink('pale').tube([arm(-0.36), arm(0), arm(1.2)], [0.062, 0.058, 0.026], 6); m.ink('rope'); for (const d of [0.25, 0.5, 0.75]) m.tube([arm(d), arm(d + 0.04)], 0.056, 7); m.ink('rope').bar(arm(1.2), [0, 0.1, -0.5], 0.01, 3); const q = arm(-0.36); m.put(q[0], q[1] - 0.34, q[2], () => { m.ink('M').box(0.27, 0.3, 0.27, { bevel: 0.025, taper: 1.15 }); m.ink('iron').slab(0, 0.06, 0, 0.3, 0.035, 0.3).slab(0, 0.22, 0, 0.32, 0.035, 0.32).bar([0.09, 0.3, 0], [0.02, 0.36, 0], 0.02, 4).bar([-0.09, 0.3, 0], [-0.02, 0.36, 0], 0.02, 4); m.ink('A').slab(0, 0.1, 0.0, 0.1, 0.11, 0.315, { bevel: 0.01 }); }); });
      m.on(J.LOADED, [0, 0.13, -0.46], undefined, () => m.ink('#8f8c86').put(0, 0.17, -0.46, () => m.blob(0.085, 7, { rough: 0.12 }))); m.ink('M').put(0, 1.22, 0, () => m.on(J.CLOTH, [0, 0.28, 0], undefined, () => m.put(0, 0.16, 0, () => m.rotateY(PI / 2 + 0.5).cloth(0.3, 0.16, 5, 1, { taper: 0.3 })))); m.ink('wood').bar([0, 1.18, 0], [0, 1.55, 0], 0.014, 5);
      for (const s of [1, -1]) for (const z of [-0.44, 0.44]) wheel(m, s * 0.33, 0.13, z, 0.13, 0.05, 'oak', 0, 'wood'); m.pop();
    }],
    'trebuchet.crew': [B.SHOOT, person(m => man(m, { ...CREW.medieval(m), head: HAT.kettle, right: { j: J.WORK, e: [-0.22, 0.64, 0.06], h: [-0.16, 0.66, 0.2], held: TOOL.hammer } }))],
    cannon: [B.GUN, m => {
      m.push().scale(0.6); m.ink('M'); for (const s of [1, -1]) side(m, [[0.34, 0.3], [0.34, 0.44], [0.1, 0.5], [-0.2, 0.36], [-0.95, 0.06], [-0.95, 0], [-0.8, 0]], 0.06, { x: s * 0.125, bevel: 0.012 }); m.ink('oak').slab(0, 0.26, -0.25, 0.22, 0.05, 0.1).slab(0, 0.1, -0.68, 0.22, 0.05, 0.1).slab(0, 0.3, 0.05, 0.66, 0.06, 0.08); m.ink('iron').slab(0, 0.02, -0.96, 0.22, 0.05, 0.1, { bevel: 0.01 });
      barrel(m, 0, 0.53, 0.02, 0.13, () => { m.ink('bronze').put(0, -0.42, 0, () => m.lathe([[0, -0.1], [0.035, -0.09], [0.03, -0.05], [0.115, -0.02], [0.13, 0.02], [0.125, 0.2], [0.105, 0.24], [0.1, 0.5], [0.083, 0.54], [0.075, 0.9], [0.1, 0.96], [0.1, 1.0], [0.06, 1.01], [0.055, 0.97]], m.n(14))); m.put(0, -0.42, 0, () => m.ink('brass').lathe([[0.13, 0.18], [0.136, 0.2], [0.13, 0.225]], m.n(14)).lathe([[0.1, 0.49], [0.107, 0.51], [0.09, 0.53]], m.n(14))); m.bar([-0.17, 0, 0], [0.17, 0, 0], 0.04, 7); });
      m.on(0, undefined, undefined, () => muzzleAt(m, 0, 0.53, 0.02, 0.13, 0.62, 0.15)); for (const s of [1, -1]) wheel(m, s * 0.3, 0.36, 0.06, 0.36, 0.06, 'M', 10);
      m.ink('#3b3d40'); for (const [x, y, z] of [[0.5, 0.055, -0.5], [0.61, 0.055, -0.5], [0.555, 0.055, -0.6], [0.555, 0.14, -0.535]]) m.ball(x, y, z, 0.058, 8); m.pop();
    }],
    'cannon.crew': [B.SHOOT, person(m => man(m, { ...CREW.gunner(m), head: HAT.tricorn('#2d2a2e'), right: { ...POLE_ARM, j: J.ARM_R, held: ROD } }))],
    'cannon.load': [B.SHOOT, person(m => man(m, { ...CREW.gunner(m), head: HAT.tricorn('#2d2a2e'), left: { j: 0, e: [0.2, 0.6, 0.09], h: [0.07, 0.57, 0.2] }, right: { j: 0, e: [-0.2, 0.6, 0.09], h: [-0.07, 0.57, 0.2], held: m => m.ink('#3b3d40').ball(0.07, 0.05, 0.02, 0.06, 8) } }))],
    fieldgun: [B.GUN, m => {
      m.push().scale(0.6); m.ink('olive', 0.9); side(m, [[0.1, 0.36], [0.1, 0.44], [-0.2, 0.4], [-1.0, 0.08], [-1.0, 0.02], [-0.88, 0.02]], 0.16, { bevel: 0.015 }); m.ink('gun').slab(0, 0, -1.02, 0.22, 0.12, 0.05, { bevel: 0.01 }).slab(0, 0.34, 0.04, 0.66, 0.06, 0.07);
      barrel(m, 0, 0.55, 0.05, 0.17, () => { m.ink('dark').put(0, -0.42, 0, () => m.cylinder(0.07, 0.06, 0.45, m.n(10))); m.cylinder(0.052, 0.04, 0.78, m.n(10)); m.put(0, 0.74, 0, () => m.lathe([[0.042, 0], [0.055, 0.02], [0.055, 0.06], [0.03, 0.065]], m.n(10))); m.ink('brass').put(0, -0.46, 0, () => m.cylinder(0.05, 0.075, 0.05, m.n(10))); }); m.ink('olive').put(0, 0.46, 0.05, () => m.rotateX(PI / 2 - 0.17).put(0, -0.35, 0, () => m.cylinder(0.05, 0.05, 0.7, 7)));
      muzzleAt(m, 0, 0.55, 0.05, 0.17, 0.85, 0.15); m.ink('M').put(0, 0.3, 0.16, () => { m.rotateX(-0.16); for (const s of [1, -1]) m.slab(s * 0.19, 0, 0, 0.24, 0.52, 0.025, { bevel: 0.008, taper: 0.92 }); m.slab(0, 0.34, 0, 0.18, 0.19, 0.025, { bevel: 0.008 }).slab(0, 0, 0, 0.18, 0.17, 0.025, { bevel: 0.008 }); m.ink('A'); for (const s of [1, -1]) m.slab(s * 0.19, 0.19, 0.014, 0.215, 0.07, 0.016); });
      for (const s of [1, -1]) wheel(m, s * 0.35, 0.33, 0.06, 0.33, 0.055, 'pale', 12, 'dark'); m.pop();
    }],
    'fieldgun.crew': [B.SHOOT, person(m => man(m, { ...CREW.blue(m), head: HAT.kepi('M', 'M.8'), right: { j: J.ARM_R, e: [-0.21, 0.6, 0.06], h: [-0.12, 0.58, 0.2], held: SHELL() } }))],
    'fieldgun.aim': [B.SHOOT, LOW_MAN(m => man(m, { ...CREW.blue(m), kneel: true, head: HAT.kepi('M', 'M.8'), left: { j: 0, e: [0.19, 0.6, 0.12], h: [0.08, 0.63, 0.27] }, right: { j: 0, e: [-0.19, 0.6, 0.12], h: [-0.1, 0.66, 0.27] } }))],
    artillery: [B.GUN, m => {
      m.push().scale(0.64); m.ink('olive'); for (const s of [1, -1]) { m.tube([[s * 0.1, 0.3, -0.05], [s * 0.3, 0.06, -1.0]], [0.055, 0.045], 4); m.ink('gun').slab(s * 0.31, 0, -1.03, 0.15, 0.14, 0.05, { bevel: 0.01 }); m.ink('olive'); }
      m.slab(0, 0.24, 0.02, 0.34, 0.14, 0.3, { bevel: 0.03 }); m.ink('gun').slab(0, 0.28, 0.05, 0.76, 0.07, 0.08); m.ink('olive', 0.92).slab(0, 0.36, -0.02, 0.2, 0.26, 0.24, { bevel: 0.03, taper: 0.8 });
      const up = 0.52; barrel(m, 0, 0.58, 0.04, up, () => { m.ink('gun').put(0, -0.5, 0, () => m.box(0.17, 0.2, 0.17, { bevel: 0.02 })); m.ink('olive', 0.85).put(0, -0.32, 0, () => m.cylinder(0.085, 0.075, 0.42, m.n(12))); m.ink('olive').put(0, 0.1, 0, () => m.cylinder(0.062, 0.048, 1.0, m.n(12))); m.ink('gun').put(0, 1.08, 0, () => m.lathe([[0.05, 0], [0.078, 0.02], [0.078, 0.07], [0.055, 0.085], [0.078, 0.1], [0.078, 0.15], [0.035, 0.155]], m.n(12))); m.ink('M').put(0, 0.56, 0, () => m.lathe([[0.056, 0], [0.058, 0.02], [0.058, 0.12], [0.053, 0.14]], m.n(12))); });
      m.put(0, 0.58, 0.04, () => { m.rotateX(PI / 2 - up); m.ink('olive', 0.8); for (const s of [1, -1]) m.put(s * 0.065, -0.3, -0.1, () => m.cylinder(0.04, 0.04, 0.86, 7)); }); muzzleAt(m, 0, 0.58, 0.04, up, 1.3, 0.2);
      m.ink('olive').put(0, 0.26, 0.2, () => { m.rotateX(-0.22); for (const s of [1, -1]) { m.slab(s * 0.24, 0, 0, 0.28, 0.5, 0.028, { bevel: 0.008, taper: 0.9 }); m.ink('M').slab(s * 0.24, 0.2, 0.016, 0.24, 0.1, 0.018); m.ink('A').slab(s * 0.24, 0.16, 0.016, 0.24, 0.03, 0.02); m.ink('olive'); } });
      for (const s of [1, -1]) wheel(m, s * 0.42, 0.27, 0.05, 0.27, 0.12, 'olive', 0, 'rubber'); m.ink('#7c6a3e').slab(0.62, 0, -0.62, 0.26, 0.14, 0.34, { bevel: 0.01 }); m.ink('brass'); for (let i = 0; i < 3; i++) m.put(0.54 + i * 0.08, 0.18, -0.76, () => m.rotateX(PI / 2).cylinder(0.035, 0.03, 0.26, 7)); m.pop();
    }],
    'artillery.crew': [B.SHOOT, person(m => man(m, { ...CREW.olive(m), head: HELMET, left: { j: 0, e: [0.2, 0.61, 0.08], h: [0.06, 0.6, 0.2] }, right: { j: 0, e: [-0.2, 0.6, 0.08], h: [-0.06, 0.58, 0.2], held: lift(0.05, -0.02, 0, SHELL('brass', 0.05, 0.34)) } }))],
    'artillery.chief': [B.SHOOT, person(m => man(m, { ...CREW.olive(m), head: HELMET, left: { j: 0, e: [0.2, 0.68, 0.1], h: [0.045, 0.9, 0.15] }, right: { j: 0, e: [-0.2, 0.68, 0.1], h: [-0.045, 0.9, 0.15], held: m => { m.ink('black'); for (const x of [0.012, 0.075]) m.bar([x, 0.03, -0.02], [x, 0.03, 0.09], 0.024, 6, 0.032); } } }))],
    machinegun: [B.GUN, m => {
      m.push().scale(0.56); m.ink('gun'); m.bar([0, 0.34, 0], [0, 0.03, 0.3], 0.022, 5).bar([0, 0.34, -0.02], [0.24, 0.03, -0.24], 0.022, 5).bar([0, 0.34, -0.02], [-0.24, 0.03, -0.24], 0.022, 5).slab(0, 0.32, 0, 0.08, 0.08, 0.1, { bevel: 0.01 });
      barrel(m, 0, 0.45, 0, 0.02, () => { m.ink('gun').put(0, -0.28, 0, () => m.box(0.09, 0.32, 0.12, { bevel: 0.012 })); m.ink('#6d7350').put(0, 0.04, 0, () => m.lathe([[0.03, 0], [0.058, 0.015], [0.058, 0.44], [0.03, 0.46]], m.n(10))); m.ink('gun').put(0, 0.48, 0, () => m.cylinder(0.02, 0.02, 0.12, 6)).put(0, 0.57, 0, () => m.cylinder(0.022, 0.04, 0.05, 7)); }); muzzleAt(m, 0, 0.45, 0, 0.02, 0.64, 0.12);
      m.ink('brass').tube([[-0.06, 0.45, -0.08], [-0.15, 0.42, -0.08], [-0.2, 0.3, -0.08]], 0.02, 4); m.ink('olive').slab(-0.24, 0.14, -0.08, 0.1, 0.15, 0.18, { bevel: 0.015 });
      for (let r = 0; r < 2; r++) for (let i = 0; i < 6 - r; i++) { const a = (i - (5 - r) / 2) * 0.33; m.ink(r ? '#c2ac7c' : '#b39c6c', m.range(0.92, 1.05)).put(sin(a) * 0.68, 0.065 + r * 0.115, cos(a) * 0.62 - 0.18, () => m.rotateY(a).scale(1.5, 0.72, 0.95).sphere(0.093, m.n(7))); } m.pop();
    }],
    'machinegun.gunner': [B.SHOOT, LOW_MAN(m => man(m, { ...CREW.olive(m), kneel: true, head: HAT.brodie('M'), left: { j: 0, e: [0.18, 0.6, 0.12], h: [0.05, 0.64, 0.27] }, right: { j: 0, e: [-0.18, 0.6, 0.12], h: [-0.05, 0.64, 0.27] } }))],
    'machinegun.loader': [B.SHOOT, LOW_MAN(m => man(m, { ...CREW.olive(m), kneel: true, head: HAT.brodie('M'), back: pack('#9b8750'), right: { j: 0, e: [-0.2, 0.6, 0.1], h: [-0.1, 0.57, 0.24], held: m => m.ink('olive').slab(0.06, -0.06, 0.03, 0.2, 0.12, 0.09, { bevel: 0.012 }) }, left: { j: 0, e: [0.2, 0.6, 0.1], h: [0.06, 0.57, 0.24] } }))],
    antitank: [B.GUN, m => {
      m.push().scale(0.6); m.ink('olive', 0.95); for (const s of [1, -1]) { m.tube([[s * 0.08, 0.2, -0.05], [s * 0.34, 0.05, -0.92]], [0.045, 0.035], 4); m.ink('gun').slab(s * 0.35, 0, -0.94, 0.12, 0.1, 0.04); m.ink('olive', 0.95); } m.slab(0, 0.17, 0, 0.56, 0.08, 0.16, { bevel: 0.015 });
      barrel(m, 0, 0.36, 0.05, 0.02, () => { m.ink('gun').put(0, -0.34, 0, () => m.box(0.13, 0.2, 0.15, { bevel: 0.015 })); m.ink('olive', 0.9).put(0, -0.14, 0, () => m.cylinder(0.055, 0.032, 0.98, m.n(10))); m.ink('gun').put(0, 0.82, 0, () => m.lathe([[0.03, 0], [0.058, 0.015], [0.058, 0.05], [0.036, 0.06], [0.058, 0.07], [0.058, 0.11], [0.02, 0.115]], m.n(10))); m.ink('M').put(0, 0.5, 0, () => m.lathe([[0.043, 0], [0.043, 0.02], [0.041, 0.13]], m.n(10))); }); muzzleAt(m, 0, 0.36, 0.05, 0.02, 0.97, 0.16);
      m.ink('olive').put(0, 0.1, 0.17, () => { for (const s of [1, -1]) { m.put(s * 0.1, 0, 0, () => { m.rotateY(s * 0.42).rotateX(-0.3); m.slab(s * 0.17, 0, 0, 0.36, 0.42, 0.028, { bevel: 0.008, taper: 0.88 }); m.ink('M').slab(s * 0.17, 0.2, 0.015, 0.3, 0.13, 0.018); m.ink('A').slab(s * 0.17, 0.155, 0.015, 0.31, 0.03, 0.018); m.ink('olive'); }); } });
      for (const s of [1, -1]) wheel(m, s * 0.33, 0.19, 0.02, 0.19, 0.09, 'olive', 0, 'rubber'); m.pop();
    }],
    'antitank.crew': [B.SHOOT, LOW_MAN(m => man(m, { ...CREW.olive(m), kneel: true, head: HELMET, left: { j: 0, e: [0.2, 0.6, 0.1], h: [0.06, 0.6, 0.24] }, right: { j: 0, e: [-0.2, 0.6, 0.1], h: [-0.06, 0.58, 0.24], held: lift(0.05, -0.02, 0, SHELL('brass', 0.035, 0.3)) } }))],
    'antitank.tube': [B.SHOOT, person(m => man(m, { ...CREW.olive(m), back: pack('#9b8750'), head: HELMET, left: { j: 0, e: [0.16, 0.68, 0.2], h: [-0.06, 0.79, 0.3] }, right: { j: 0, e: [-0.24, 0.62, 0.06], h: [-0.14, 0.75, 0.16], held: m => m.on(J.RECOIL, [0, 0, 0], [0, 0, 1], () => { m.ink('#5f6640').bar([0, 0.09, -0.46], [0, 0.09, 0.44], 0.037, m.n(9)); m.ink('gun').bar([0, 0.09, 0.4], [0, 0.09, 0.47], 0.05, m.n(9)).bar([0, 0.09, -0.5], [0, 0.09, -0.42], 0.05, m.n(9), 0.038).bar([0, 0.0, 0], [0, 0.08, 0], 0.018, 5); m.ink('M').bar([0, 0.09, 0.22], [0, 0.09, 0.33], 0.042, m.n(9)); flash(m, 0, 0.09, 0.56, 0.1); }) } }))],
  });

  // ---------- vehicles ----------
  const along = (m, x, y, z, draw) => m.put(x, y, z, () => { m.rotateX(PI / 2); draw(m); }); // lathe and cylinder lying along +z
  function track(m, x, z0, z1, y1, w, wheels, skirt) { // one chain with its road wheels
    const r = y1 / 2, out = loop(z0, z1, 0, y1, m.hi ? 6 : 3); m.ink('#35322e', 1).loft([out.map(p => [x - w / 2, p[1], p[0]]), out.map(p => [x + w / 2, p[1], p[0]])], { crease: 40 });
    if (m.hi) { m.ink('#4a4640'); const n = Math.round((z1 - z0) / 0.055); for (let i = 0; i <= n; i++) { const z = z0 + r + (z1 - z0 - 2 * r) * i / n; m.slab(x, y1 - 0.004, z, w * 1.04, 0.012, 0.022); } for (const s of [-1, 1]) for (let k = -2; k <= 2; k++) { const a = k * 0.55, cz = s > 0 ? z1 - r : z0 + r; m.put(x, r + sin(a) * r, cz + s * cos(a) * r, () => m.rotateX(s > 0 ? PI / 2 - a : -PI / 2 + a).box(w * 1.04, 0.012, 0.022)); } }
    const o = Math.sign(x); for (let i = 0; i < wheels; i++) { const z = z0 + r + (z1 - z0 - 2 * r) * i / (wheels - 1), big = i && i < wheels - 1, wr = big ? r * 0.7 : r * 0.78; m.on(J.WHEEL, [x, r, z], undefined, () => m.put(x + o * w * 0.5, big ? r * 0.8 : r, z, () => { m.rotateZ(-o * PI / 2); m.ink(skirt).cylinder(wr, wr * 0.9, 0.014, m.n(9)); m.ink('gun').cylinder(wr * 0.35, wr * 0.3, 0.024, 6); })); }
  }
  const pennon = (m, x, y, z, h = 0.3) => { m.ink('gun').bar([x, y, z], [x, y + h, z - 0.02], 0.005, 3); m.on(J.CLOTH, [x, y + h * 0.8, z - 0.015], undefined, () => m.put(x, y + h * 0.62, z - 0.015, () => { m.rotateY(PI / 2 + 0.4); m.ink('M').cloth(0.15, 0.1, 5, 1, { taper: 0.35 }); })); };
  const gunTube = (m, r, l, o = {}) => { m.ink(o.ink || 'gun').lathe([[r * 1.25, 0], [r * 1.25, l * 0.12], [r, l * 0.14], [r * 0.85, l]], m.n(10)); if (o.evac) m.lathe([[r * 0.9, l * 0.55], [r * 1.35, l * 0.58], [r * 1.35, l * 0.72], [r * 0.9, l * 0.75]], m.n(10)); if (o.brake) m.put(0, l - 0.015, 0, () => m.lathe([[r * 0.8, 0], [r * 1.5, 0.01], [r * 1.5, 0.05], [r * 0.6, 0.055]], m.n(10))); else m.put(0, l - 0.02, 0, () => m.lathe([[r * 0.8, 0], [r * 1.1, 0.005], [r * 1.1, 0.03], [r * 0.5, 0.031]], m.n(10))); };
  const commander = (m, x, y, z, hat) => m.put(x, y, z, () => { m.scale(PERSON * 0.92); m.translate(0, -0.6, 0); man(m, { torso: 'olive', sleeve: 'olive', legs: 'olive', ride: true, chest: band, head: hat || HAT.pilot, left: { j: 0, e: [0.2, 0.66, 0.1], h: [0.16, 0.6, 0.18] }, right: { j: 0, e: [-0.2, 0.66, 0.1], h: [-0.16, 0.6, 0.18] } }); });

  Object.assign(PART, {
    landship: [B.TANK, m => { // rhomboid tank of the first world war
      m.push().scale(1.0); const pts = [[-0.34, 0.0], [0.2, 0.0], [0.5, 0.24], [0.51, 0.31], [0.44, 0.36], [-0.12, 0.38], [-0.5, 0.2], [-0.51, 0.12], [-0.46, 0.05]];
      for (const s of [1, -1]) {
        side(m.ink('#3d3933'), pts, 0.13, { x: s * 0.26, bevel: 0.006, crease: 24 }); if (m.hi) { m.ink('#57514a'); for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.round(l / 0.06); for (let q = 0; q < k; q++) { const t = (q + 0.5) / k, z = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; if (y < 0.01) continue; m.put(s * 0.26, y, z, () => m.rotateX(Math.atan2(-(b[1] - a[1]), b[0] - a[0]) + PI).slab(0, -0.005, 0, 0.135, 0.016, 0.03)); } } }
        side(m.ink('olive'), pts.map(p => [p[0] * 0.9, 0.19 + (p[1] - 0.19) * 0.84]), 0.03, { x: s * 0.325, bevel: 0.008, crease: 24 }); m.ink('M').put(s * 0.335, 0.1, 0.27, () => m.slab(0, 0, 0, 0.022, 0.19, 0.07)).slab(s * 0.337, 0.1, 0.35, 0.022, 0.2, 0.06); m.ink('A').slab(s * 0.338, 0.1, 0.312, 0.022, 0.19, 0.022);
        m.ink('olive', 0.94); side(m, [[0.1, 0.08], [0.1, 0.27], [-0.1, 0.27], [-0.17, 0.23], [-0.17, 0.11]], 0.14, { x: s * 0.38, bevel: 0.015 }); m.ink('olive').put(s * 0.42, 0.175, 0.09, () => m.sphere(0.055, 9)); m.on(J.RECOIL, [s * 0.43, 0.175, 0.1], [0, 0, 1], () => along(m, s * 0.43, 0.175, 0.1, () => gunTube(m, 0.02, 0.24))); flash(m, s * 0.43, 0.175, 0.36, 0.09);
      }
      m.ink('olive', 0.95); side(m, [[-0.44, 0.1], [0.3, 0.08], [0.42, 0.2], [0.42, 0.3], [0.3, 0.37], [-0.14, 0.38], [-0.46, 0.22]], 0.4, { bevel: 0.01 }); m.ink('olive').slab(0, 0.35, 0.2, 0.3, 0.115, 0.22, { bevel: 0.02, taper: 0.9 }); m.ink('black'); for (const x of [-0.07, 0.07]) m.slab(x, 0.41, 0.306, 0.08, 0.02, 0.012); m.ink('M').slab(0, 0.464, 0.2, 0.2, 0.012, 0.15, { bevel: 0.004 });
      m.ink('#6b4a35').put(0, 0.37, -0.1, () => m.cylinder(0.035, 0.03, 0.1, 8)).bar([0.0, 0.44, -0.1], [0, 0.4, -0.34], 0.022, 7); m.ink('oak').put(0, 0.395, -0.02, () => m.slab(0, 0, 0, 0.64, 0.035, 0.05, { bevel: 0.008 })); pennon(m, -0.12, 0.38, -0.2, 0.26); m.pop();
    }],
    tank: [B.TANK, m => {
      m.push().scale(0.86); for (const s of [1, -1]) { track(m, s * 0.215, -0.39, 0.39, 0.17, 0.095, 6, '#7d8352'); m.ink('M').slab(s * 0.215, 0.172, -0.01, 0.115, 0.012, 0.7, { bevel: 0.004 }); }
      m.ink('olive'); side(m, [[-0.4, 0.09], [0.36, 0.07], [0.42, 0.13], [0.24, 0.25], [-0.36, 0.25], [-0.43, 0.17]], 0.335, { bevel: 0.012 }); side(m, [[0.2, 0.178], [0.2, 0.255], [-0.34, 0.255], [-0.38, 0.178]], 0.5, { bevel: 0.015 }); m.ink('olive', 0.9); for (const s of [1, -1]) m.slab(s * 0.08, 0.205, 0.285, 0.085, 0.04, 0.06, { bevel: 0.012 }); if (m.hi) { m.ink('#4f4a33').slab(0.19, 0.255, -0.3, 0.09, 0.05, 0.08, { bevel: 0.01 }).slab(-0.17, 0.255, -0.31, 0.12, 0.045, 0.06, { bevel: 0.01 }); m.ink('gun'); for (const s of [1, -1]) m.bar([s * 0.12, 0.16, -0.43], [s * 0.12, 0.22, -0.45], 0.022, 6); m.ink('#d9d2bf'); for (const s of [1, -1]) m.ball(s * 0.19, 0.205, 0.31, 0.018, 6); }
      m.ink('olive', 1.04).put(0, 0.25, -0.02, () => { m.push().scale(1, 1, 1.25).lathe([[0.15, 0], [0.172, 0.03], [0.16, 0.1], [0.12, 0.13], [0, 0.135]], m.n(14), { smooth: true }).pop(); m.slab(0, 0.02, -0.2, 0.2, 0.09, 0.13, { bevel: 0.025 }); m.slab(0, 0.03, 0.18, 0.13, 0.08, 0.08, { bevel: 0.02 }); });
      m.on(J.RECOIL, [0, 0.32, 0.2], [0, 0, 1], () => along(m, 0, 0.32, 0.2, () => gunTube(m, 0.024, 0.42, { brake: 1, ink: '#5a5f45' }))); flash(m, 0, 0.32, 0.68, 0.15); m.ink('M').put(0, 0.315, -0.02, () => m.scale(1, 1, 1.25).lathe([[0.1745, -0.022], [0.173, 0.0], [0.168, 0.02]], m.n(14))); m.ink('A'); for (const s of [1, -1]) m.put(s * 0.166, 0.325, -0.03, () => m.rotateZ(-s * (PI / 2 - 0.18)).cylinder(0.04, 0.04, 0.012, 5));
      m.ink('olive', 0.85).put(-0.06, 0.37, -0.05, () => m.cylinder(0.058, 0.052, 0.035, 9)); commander(m, -0.06, 0.4, -0.05); pennon(m, 0.1, 0.36, -0.15, 0.28); m.pop();
    }],
    modernarmor: [B.TANK, m => {
      const c = '#9a8f6a'; m.push().scale(0.82); for (const s of [1, -1]) { track(m, s * 0.225, -0.42, 0.42, 0.155, 0.1, 7, '#8a8060'); m.ink(c, 0.95); side(m, [[0.38, 0.1], [0.41, 0.17], [0.38, 0.2], [-0.42, 0.2], [-0.42, 0.12], [-0.3, 0.085]], 0.02, { x: s * 0.283, bevel: 0.006 }); m.ink('M').slab(s * 0.291, 0.115, 0.08, 0.014, 0.075, 0.14).slab(s * 0.291, 0.115, -0.24, 0.014, 0.075, 0.08); }
      m.ink(c); side(m, [[-0.43, 0.1], [0.36, 0.06], [0.45, 0.14], [0.2, 0.225], [-0.43, 0.225]], 0.36, { bevel: 0.012 }); side(m, [[0.41, 0.165], [0.2, 0.226], [-0.43, 0.226], [-0.43, 0.165]], 0.55, { bevel: 0.01 }); m.ink('#57523f'); if (m.hi) for (let i = 0; i < 5; i++) m.slab(0, 0.222, -0.25 - i * 0.035, 0.4, 0.012, 0.016);
      m.ink(c, 1.05); const poly = [[-0.06, 0.26], [0.06, 0.26], [0.2, 0.15], [0.21, -0.12], [0.17, -0.34], [-0.17, -0.34], [-0.21, -0.12], [-0.2, 0.15]]; m.put(0, 0.235, -0.02, () => m.extrude(poly, 0.115, { bevel: 0.022 })); m.ink(c, 0.9).slab(0, 0.25, -0.38, 0.32, 0.075, 0.07, { bevel: 0.01 });
      m.ink('M').put(0, 0.351, -0.02, () => m.extrude([[-0.13, -0.02], [-0.13, -0.1], [0, -0.0], [0.13, -0.1], [0.13, -0.02], [0, 0.08]], 0.006)); m.ink('A').put(0, 0.351, -0.1, () => m.extrude([[-0.13, -0.05], [-0.13, -0.09], [0, 0.01], [0.13, -0.09], [0.13, -0.05], [0, 0.05]], 0.006));
      m.on(J.RECOIL, [0, 0.29, 0.22], [0, 0, 1], () => along(m, 0, 0.29, 0.2, () => gunTube(m, 0.025, 0.6, { evac: 1, ink: '#7f7757' }))); flash(m, 0, 0.29, 0.8, 0.16); m.ink('gun').put(0.09, 0.352, -0.02, () => { m.cylinder(0.045, 0.04, 0.03, 9); m.put(0, 0.05, 0, () => m.rotateX(PI / 2).put(0, -0.03, 0, () => m.cylinder(0.012, 0.009, 0.22, 5))); m.slab(0, 0.03, -0.02, 0.04, 0.04, 0.08); }); m.ink('#4a5a58').slab(-0.1, 0.35, 0.07, 0.06, 0.055, 0.06, { bevel: 0.008 }); m.ink('glass').slab(-0.1, 0.368, 0.102, 0.04, 0.025, 0.008); m.ink('gun'); for (const s of [1, -1]) for (let i = 0; i < 3; i++) m.put(s * (0.205 - i * 0.006), 0.29, 0.06 + i * 0.03, () => m.rotateZ(-s * 1.1).cylinder(0.013, 0.013, 0.05, 5)); pennon(m, -0.15, 0.34, -0.3, 0.32); m.pop();
    }],
    'mechinf.carrier': [B.TANK, m => {
      const c = '#7f8657'; m.push().scale(0.84); for (const s of [1, -1]) { track(m, s * 0.215, -0.39, 0.39, 0.155, 0.09, 6, '#767c50'); m.ink('M').slab(s * 0.262, 0.16, -0.05, 0.014, 0.085, 0.42); m.ink('A').slab(s * 0.264, 0.16, 0.17, 0.014, 0.085, 0.035); }
      m.ink(c); side(m, [[-0.41, 0.09], [0.34, 0.07], [0.43, 0.15], [0.22, 0.3], [-0.41, 0.3]], 0.33, { bevel: 0.014 }); side(m, [[0.38, 0.16], [0.21, 0.29], [-0.41, 0.29], [-0.41, 0.15]], 0.52, { bevel: 0.016 }); m.ink(c, 0.88).slab(-0.13, 0.295, 0.12, 0.13, 0.02, 0.12, { bevel: 0.006 }).slab(0, 0.3, -0.27, 0.34, 0.018, 0.17, { bevel: 0.006 });
      m.ink(c, 1.06).put(0.04, 0.3, -0.03, () => m.extrude([[-0.05, 0.14], [0.05, 0.14], [0.12, 0.06], [0.12, -0.13], [-0.12, -0.13], [-0.12, 0.06]], 0.095, { bevel: 0.02 })); m.ink('M').put(0.04, 0.396, -0.05, () => m.extrude([[-0.07, 0.04], [0.07, 0.04], [0.07, -0.05], [-0.07, -0.05]], 0.006)); m.on(J.RECOIL, [0.04, 0.35, 0.1], [0, 0, 1], () => along(m, 0.04, 0.35, 0.1, () => gunTube(m, 0.014, 0.32, { brake: 1 }))); flash(m, 0.04, 0.35, 0.46, 0.09); m.ink('#5d6340').slab(0.19, 0.325, -0.06, 0.055, 0.06, 0.2, { bevel: 0.01 }); pennon(m, -0.2, 0.29, -0.35, 0.3); m.pop();
    }],
    'mechinf.man': [B.SHOOT, person(m => man(m, { torso: '#6f7650', sleeve: '#6f7650', legs: '#7a8057', boots: '#8a7350', bootH: 0.15, belt: '#55593c', chest: all(m => { m.ink('#565c3f').put(0, 0, 0, () => m.scale(1.1, 1, 0.88).lathe([[0.124, 0.52], [0.15, 0.56], [0.158, 0.72], [0.1, 0.8]], m.n(10), { smooth: true })); m.ink('#646a48'); for (const x of [-0.07, 0, 0.07]) m.slab(x, 0.55, 0.13, 0.05, 0.075, 0.035, { bevel: 0.008 }); }, band), back: pack('#5c6142'), head: m => { m.ink('M').put(0, 0.008, -0.004, () => m.sphere(0.116, m.n(11), { half: true })); for (const s of [1, -1]) m.slab(s * 0.1, -0.045, -0.015, 0.03, 0.065, 0.08, { bevel: 0.01 }); m.ink('#565c3f').lathe([[0.117, 0.012], [0.112, 0.036]], m.n(11)); m.ink('#2c2f2b').slab(0, 0.045, 0.108, 0.075, 0.04, 0.025, { bevel: 0.008 }); }, both: LOW(TOOL.rifle(0.42, { ink: '#3a3c36', mag: 1, scope: 1 })) }))],
    rocketart: [B.TANK, m => {
      const c = '#7b8156'; m.push().scale(0.9); m.ink('#44473a').slab(0, 0.13, -0.02, 0.24, 0.06, 1.0, { bevel: 0.01 }); m.ink(c); side(m, [[0.22, 0.13], [0.52, 0.13], [0.52, 0.24], [0.45, 0.41], [0.22, 0.42]], 0.37, { bevel: 0.02 }); m.ink('glass'); side(m, [[0.515, 0.27], [0.465, 0.39], [0.45, 0.39], [0.5, 0.27]], 0.31, { bevel: 0.003 }); for (const s of [1, -1]) { m.slab(s * 0.183, 0.28, 0.35, 0.012, 0.1, 0.13, { bevel: 0.002 }); m.ink('M').slab(s * 0.184, 0.16, 0.35, 0.014, 0.08, 0.22).ink('glass'); } m.ink('#2c2f2b').slab(0, 0.11, 0.53, 0.38, 0.06, 0.04, { bevel: 0.01 }); m.ink('#f0e6c8'); for (const s of [1, -1]) m.slab(s * 0.13, 0.19, 0.523, 0.05, 0.04, 0.012); m.ink(c, 0.92).slab(0, 0.19, -0.16, 0.38, 0.045, 0.66, { bevel: 0.01 });
      for (const s of [1, -1]) for (const z of [0.36, -0.14, -0.36]) wheel(m, s * 0.17, 0.105, z, 0.105, 0.09, '#6d7350', 0, 'rubber');
      m.put(0, 0.27, -0.33, () => { m.ink('gun').put(0, -0.05, 0, () => m.cylinder(0.1, 0.1, 0.06, 9)); m.rotateX(-0.62); m.ink('#6d7350').slab(0, -0.01, 0.17, 0.4, 0.03, 0.62, { bevel: 0.008 }); m.ink(c, 1.05); for (const z of [-0.1, 0.17, 0.42]) m.slab(0, 0.01, z, 0.43, 0.205, 0.035, { bevel: 0.008 }); for (let r = 0; r < 3; r++) for (let i = 0; i < 5; i++) { const x = (i - 2) * 0.077, y = 0.053 + r * 0.063; m.ink('#8d9468').bar([x, y, -0.13], [x, y, 0.47], 0.031, m.hi ? 7 : 4); m.ink('#22231f').bar([x, y, 0.471], [x, y, 0.474], 0.022, m.hi ? 7 : 4); m.ink('M').put(x, y, 0.44, () => m.rotateX(PI / 2).cone(0.02, 0.055, 5)); } m.ink('M'); for (const s of [1, -1]) m.slab(s * 0.216, 0.03, 0.17, 0.012, 0.165, 0.2); flash(m, 0.03, 0.12, 0.5, 0.17); }); pennon(m, 0.16, 0.42, 0.26, 0.28); m.pop();
    }, { ao: 0.5 }],
    deathrobot: [B.MECH, m => {
      const plate = 'M', c = '#8b9098'; m.push().scale(1.08); // about 1.25 high
      for (const s of [1, -1]) m.on(s > 0 ? J.MLEG_L : J.MLEG_R, [s * 0.15, 0.56, 0], undefined, () => {
        m.ink('gun').ball(s * 0.16, 0.56, 0, 0.07, 9); m.ink('dark').bar([s * 0.17, 0.56, 0], [s * 0.19, 0.3, 0.07], 0.05, 7, 0.045); m.ink(c).put(s * 0.185, 0.35, 0.045, () => m.rotateX(-0.26).box(0.125, 0.2, 0.13, { bevel: 0.025, taper: 1.15 })); m.ink(plate).put(s * 0.19, 0.36, 0.105, () => m.rotateX(-0.26).box(0.1, 0.16, 0.03, { bevel: 0.012 })); m.ink('gun').put(s * 0.19 - 0.08, 0.29, 0.07, () => m.rotateZ(-PI / 2).cylinder(0.05, 0.05, 0.16, 9));
        m.ink(c).put(s * 0.195, 0.08, -0.0, () => m.rotateX(0.14).box(0.12, 0.22, 0.13, { bevel: 0.025, taper: 1.2 })); m.ink('A').slab(s * 0.195, 0.22, 0.09, 0.09, 0.035, 0.03, { bevel: 0.008 }); m.ink('dark').slab(s * 0.2, 0, 0.03, 0.18, 0.085, 0.27, { bevel: 0.025, taper: 0.8 }); m.ink(plate).slab(s * 0.2, 0.05, 0.1, 0.14, 0.05, 0.12, { bevel: 0.02, taper: 0.7 }); m.ink('gun'); for (const k of [-1, 1]) m.slab(s * 0.2 + k * 0.05, 0, 0.18, 0.045, 0.05, 0.07, { bevel: 0.012 });
      });
      m.ink('dark').slab(0, 0.5, 0, 0.27, 0.1, 0.17, { bevel: 0.03 }); m.ink('gun').put(0, 0.58, 0, () => m.cylinder(0.08, 0.09, 0.08, 10));
      m.ink(c); side(m, [[-0.14, 0.64], [0.12, 0.63], [0.2, 0.76], [0.16, 0.93], [0.0, 1.0], [-0.17, 0.96], [-0.2, 0.78]], 0.42, { bevel: 0.03, taper: 1.18 }); m.ink(plate); side(m, [[0.13, 0.665], [0.222, 0.775], [0.185, 0.92], [0.155, 0.93], [0.18, 0.77]], 0.34, { bevel: 0.012, taper: 1.15 }); m.ink('A').slab(0, 0.72, 0.19, 0.055, 0.14, 0.05, { bevel: 0.01 });
      m.ink('#ffb648', 1).put(0, 0.79, 0.215, () => { m.color('#ffb648', 0.5, 0, 0.9).rotateX(PI / 2 - 0.1).cylinder(0.05, 0.045, 0.02, 10); });
      m.on(J.HEAD, [0, 1.0, 0.03], undefined, () => { m.ink('dark').put(0, 0.97, 0.03, () => m.cylinder(0.07, 0.06, 0.05, 8)); m.ink(c); side(m, [[-0.07, 1.01], [0.1, 1.01], [0.14, 1.06], [0.08, 1.13], [-0.05, 1.14], [-0.1, 1.08]], 0.17, { bevel: 0.02 }); m.ink(plate).slab(0, 1.125, 0.0, 0.05, 0.035, 0.17, { bevel: 0.012 }); m.color('#ff5a30', 0.4, 0, 1).team(0).slab(0, 1.055, 0.118, 0.125, 0.026, 0.03, { bevel: 0.006 }); m.ink('gun').bar([0.08, 1.1, -0.05], [0.1, 1.26, -0.08], 0.006, 4); });
      for (const s of [1, -1]) { m.ink(plate).put(s * 0.3, 0.84, -0.01, () => { m.rotateZ(-s * 0.18); m.box(0.17, 0.15, 0.24, { bevel: 0.035, taper: 0.8 }); m.ink('A').slab(0, 0.03, 0.118, 0.1, 0.03, 0.014); }); m.ink('gun').ball(s * 0.3, 0.82, 0, 0.065, 9); m.ink('dark').bar([s * 0.32, 0.8, 0], [s * 0.35, 0.64, 0.02], 0.045, 7); }
      // right: gatling, left: claw with a beam gun
      m.ink(c).put(-0.355, 0.6, -0.05, () => m.rotateX(PI / 2).put(0, 0, 0, () => m.cylinder(0.075, 0.08, 0.25, 10))); m.ink(plate).slab(-0.355, 0.66, 0.06, 0.1, 0.03, 0.2, { bevel: 0.012 }); m.on(J.PROP, [-0.355, 0.6, 0.2], [0, 0, 1], () => { m.ink('gun'); for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; m.bar([-0.355 + cos(a) * 0.045, 0.6 + sin(a) * 0.045, 0.18], [-0.355 + cos(a) * 0.045, 0.6 + sin(a) * 0.045, 0.47], 0.016, 5); } along(m, -0.355, 0.6, 0.38, () => m.cylinder(0.066, 0.066, 0.03, 10)); }); flash(m, -0.355, 0.6, 0.49, 0.16);
      m.ink(c).put(0.355, 0.6, -0.06, () => m.rotateX(PI / 2).cylinder(0.07, 0.085, 0.3, 10)); m.ink(plate).slab(0.355, 0.66, 0.08, 0.1, 0.03, 0.2, { bevel: 0.012 }); m.ink('gun'); for (let i = 0; i < 3; i++) { const a = i / 3 * TAU + PI / 2; m.tube([[0.355 + cos(a) * 0.06, 0.6 + sin(a) * 0.06, 0.22], [0.355 + cos(a) * 0.1, 0.6 + sin(a) * 0.1, 0.33], [0.355 + cos(a) * 0.04, 0.6 + sin(a) * 0.04, 0.42]], [0.026, 0.024, 0.006], 5); } m.color('#ffb648', 0.5, 0, 0.9).team(0).ball(0.355, 0.6, 0.25, 0.035, 7);
      // missile racks on the back
      for (const s of [1, -1]) m.put(s * 0.19, 1.0, -0.15, () => { m.rotateX(-0.35); m.ink('dark').box(0.15, 0.13, 0.22, { bevel: 0.015 }); m.ink('M'); for (let i = 0; i < 4; i++) along(m, (i % 2 - 0.5) * 0.065, 0.035 + Math.floor(i / 2) * 0.06, 0.1, () => m.cone(0.022, 0.06, 6)); }); m.ink('gun'); for (const s of [1, -1]) m.bar([s * 0.1, 0.9, -0.2], [s * 0.12, 1.06, -0.25], 0.03, 7); m.pop();
    }],
  });

  // ---------- ships: y = 0 is the water line, bow towards +z ----------
  // stations = [z, half width at the deck, at the water line, deck height, depth]; inks: strake (upper side), side, keel, deck, rail
  function hull(m, st, o) {
    const t = o.wall || 0.018, h = o.rail === undefined ? 0.035 : o.rail, mid = o.mid === undefined ? 0.6 : o.mid, bul = o.bulge || 0.1;
    const ring = ([z, b, w, y, d, lean = 0]) => { const top = y + h, ym = y * mid, bm = w + (b - w) * mid + b * bul * 0.5, e = min(t, b * 0.7), u = Math.max(0.0, b - e), R = [[b, top, lean], [bm, ym, lean * 0.6], [w, 0, 0], [w * 0.45, -d, -lean * 0.4]]; return [...R.map(p => [p[0], p[1], z + p[2]]), ...R.slice().reverse().map(p => [-p[0], p[1], z + p[2]]), [-u, top, z + lean], [-u, y, z + lean], [u, y, z + lean], [u, top, z + lean]]; };
    const ink = [o.strake, o.side, o.keel || o.side, o.keel || o.side, o.keel || o.side, o.side, o.strake, o.railInk || o.side, o.side, o.deck || 'deck', o.side, o.railInk || o.side];
    let list = st; if (o.field) for (const z of o.field) { const k = list.findIndex(q => q[0] > z), a = list[k - 1], b = list[k], t = (z - a[0]) / (b[0] - a[0]); list = [...list.slice(0, k), a.map((v, i) => GL.lerp(v, b[i] || 0, t)), ...list.slice(k)]; }
    const at = o.field ? list.findIndex(q => abs(q[0] - o.field[0]) < 1e-6) : -1; return m.ink(o.side).loft(list.map(ring), { crease: 42, paint: (j, i) => j === at && ink[i] === o.strake ? 'M' : ink[i] });
  }
  // Square sail hanging from a yard, full of wind towards +z; inks = bands from left to right
  // … or a function of (u, v) 0..1 for a painted sign
  function sail(m, x, y0, y1, z, w0, w1, belly, inks) {
    const sign = typeof inks === 'function', nx = sign ? 11 : inks.length * (m.hi && inks.length < 5 ? 2 : 1), ny = sign ? 9 : m.hi ? 6 : 3, rings = [];
    for (let j = 0; j <= ny; j++) { const v = j / ny, w = w0 + (w1 - w0) * v, q = [], bz = sin(PI * min(1, v * 0.9 + 0.06)) * belly; for (let i = 0; i <= nx; i++) { const u = i / nx - 0.5; q.push([x + u * w, y0 + (y1 - y0) * v, z + bz * (1 - u * u * 2.6)]); } for (let i = nx; i >= 0; i--) { const p = q[i]; q.push([p[0], p[1], p[2] - 0.012]); } rings.push(q); }
    return m.ink('linen').loft(rings, { crease: 70, paint: (j, i) => sign ? inks(((i < nx ? i : 2 * nx - i) + 0.5) / nx, (j + 0.5) / ny) : inks[Math.floor((i < nx ? i : i === nx || i === 2 * nx + 1 ? 0 : 2 * nx - i) / nx * inks.length) % inks.length] });
  }
  // Three-cornered sail: points a, b (along the spar), c (the free corner)
  function lateen(m, a, b, c, belly, ink, mark) {
    const k = m.hi ? 5 : 3, rings = [], off = s => GL.V.mul(GL.V.norm(GL.V.cross(GL.V.sub(b, a), GL.V.sub(c, a))), s);
    for (let j = 0; j <= k; j++) { const v = j / k, L = GL.V.add(a, GL.V.mul(GL.V.sub(c, a), v)), Rr = GL.V.add(b, GL.V.mul(GL.V.sub(c, b), v)), q = []; for (let i = 0; i <= 4; i++) { const u = i / 4; q.push(GL.V.add(GL.V.add(L, GL.V.mul(GL.V.sub(Rr, L), u)), off(belly * sin(PI * u) * sin(PI * min(1, v + 0.12)) * (1 - v * 0.5)))); } for (let i = 4; i >= 0; i--) q.push(GL.V.add(q[i], off(0.01))); rings.push(q); }
    return m.ink(ink).loft(rings, { crease: 70, paint: j => mark && j === 1 ? mark : null });
  }
  const mast = (m, x, z, y0, y1, r = 0.016) => m.ink('wood').bar([x, y0, z], [x, y1, z], r, 7, r * 0.6), yard = (m, y, z, w, r = 0.011) => m.ink('oak').bar([-w / 2, y, z], [w / 2, y, z], r, 5);
  const rope = (m, a, b) => m.hi && m.ink('#5a4632').bar(a, b, 0.0032, 3);
  const shipFlag = (m, x, y, z, w = 0.16, h = 0.1) => m.on(J.CLOTH, [x, y + h / 2, z], undefined, () => m.put(x, y, z, () => striped(m.rotateY(-0.9), w, h, 6)));
  const sailorFig = (m, x, y, z, turn = 0, ink = 'M', hat = 'linen') => m.at(x, y, z, turn, 0.17, () => { m.ink('#8a7a60').cylinder(0.11, 0.12, 0.45, m.n(6)); m.ink(ink).put(0, 0.42, 0, () => m.lathe([[0.14, 0], [0.17, 0.25], [0.15, 0.36], [0.05, 0.42]], m.n(7), { smooth: true })); m.ink(SKIN[1]).ball(0, 0.93, 0.01, 0.1, 7); m.ink(hat).put(0, 0.95, -0.01, () => m.sphere(0.115, m.n(7), { half: true })); });
  const oars = (m, n, z0, z1, x, y, len, drop) => { for (let i = 0; i < n; i++) for (const s of [1, -1]) { const z = z0 + (z1 - z0) * i / (n - 1), p = [s * x, y, z]; m.on(J.OAR, p, undefined, () => { m.ink('pale').bar([s * (x - 0.03), y + 0.01, z], [s * (x + len), y - drop, z - 0.05], 0.0075, 4); m.ink('M').put(s * (x + len * 0.92), y - drop * 0.92, z - 0.046, () => m.rotateZ(-s * Math.atan2(drop, len)).slab(0, -0.005, 0, len * 0.24, 0.01, 0.04)); }); } };
  const EMBLEM = (m, y, z, r) => { m.ink('A').put(0, y, z, () => { m.rotateX(PI / 2); m.lathe([[r * 0.72, -0.008], [r, -0.008], [r, 0.012], [r * 0.72, 0.012], [r * 0.72, -0.008]], m.n(14)); for (let i = 0; i < 4; i++) m.push().rotateY(i * PI / 4).slab(0, 0, 0, r * 0.18, 0.012, r * 1.7).pop(); }); };
  const gunHouse = (m, x, y, z, k, n, dir, ink = 'sea') => { // steel turret with n barrels; dir 1 = forward
    m.put(x, y, z, () => { m.rotateY(dir > 0 ? 0 : PI).scale(k); m.ink(ink, 0.9).put(0, 0, 0, () => m.cylinder(0.1, 0.1, 0.035, m.n(12))); m.ink(ink, 1.04); side(m, [[0.11, 0.035], [0.12, 0.08], [0.06, 0.125], [-0.12, 0.125], [-0.13, 0.035]], 0.2, { bevel: 0.015 }); m.ink('M').slab(0, 0.1245, -0.03, 0.14, 0.006, 0.14); for (let i = 0; i < n; i++) { const bx = (i - (n - 1) / 2) * 0.058; m.on(J.RECOIL, [bx, 0.085, 0.1], [0, 0, dir], () => m.ink('gun', 1.3).put(bx, 0.085, 0.09, () => m.rotateX(PI / 2 - 0.12).cylinder(0.016, 0.011, 0.27, 6))); if (dir > 0) flash(m, bx, 0.12, 0.38, 0.09); } });
  };
  const SHIPS = {
    galley: [B.SHIP, m => {
      hull(m, [[-0.62, 0.02, 0.012, 0.3, 0.0, -0.05], [-0.54, 0.07, 0.045, 0.19, 0.03], [-0.38, 0.115, 0.09, 0.12, 0.05], [0, 0.135, 0.11, 0.1, 0.06], [0.34, 0.115, 0.085, 0.11, 0.05], [0.52, 0.06, 0.035, 0.16, 0.03], [0.6, 0.016, 0.01, 0.24, 0.0, 0.04]], { strake: 'M', side: 'wood', deck: 'deck', railInk: 'A', rail: 0.03 });
      m.ink('wood').tube([[0, 0.24, -0.66], [0, 0.36, -0.69], [0, 0.43, -0.63], [0, 0.42, -0.57]], [0.022, 0.02, 0.018, 0.006], 6).tube([[0, 0.2, 0.62], [0, 0.34, 0.68], [0, 0.4, 0.64]], [0.022, 0.02, 0.01], 6); m.ink('bronze').skin([[0.02, 0.5, 0.03, 0.035], [0.015, 0.66, 0.022, 0.025], [0.02, 0.76, 0.012, 0.03]], 7); m.ink('white'); for (const s of [1, -1]) m.ball(s * 0.043, 0.15, 0.56, 0.02, 6).ink('black').ball(s * 0.056, 0.15, 0.568, 0.011, 5).ink('white');
      mast(m, 0, 0.02, 0.1, 0.84); yard(m, 0.76, 0.035, 0.62); sail(m, 0, 0.3, 0.755, 0.04, 0.52, 0.6, 0.11, ['linen', 'M', 'linen', 'M', 'linen']); EMBLEM(m, 0.52, 0.149, 0.1); rope(m, [0, 0.83, 0.02], [0, 0.34, 0.64]); rope(m, [0, 0.83, 0.02], [0, 0.3, -0.6]); shipFlag(m, 0, 0.83, 0.02, 0.15, 0.08);
      oars(m, m.hi ? 8 : 6, -0.36, 0.34, 0.135, 0.115, 0.2, 0.13); for (let i = 0; i < 7; i++) for (const s of [1, -1]) m.put(s * 0.142, 0.13, -0.33 + i * 0.105, () => { m.rotateZ(-s * PI / 2); m.ink(i % 2 ? 'A' : 'M').lathe([[0.034, 0], [0.03, 0.01], [0, 0.016]], m.n(8)); });
      for (const z of [-0.3, -0.12, 0.2, 0.36]) sailorFig(m, z < 0 ? 0.04 : -0.04, 0.1, z); m.ink('M').slab(0, 0.2, -0.47, 0.13, 0.008, 0.16);
    }],
    quadrireme: [B.SHIP, m => {
      hull(m, [[-0.72, 0.02, 0.014, 0.42, 0.0, -0.05], [-0.62, 0.1, 0.06, 0.27, 0.04], [-0.44, 0.16, 0.12, 0.19, 0.06], [0, 0.18, 0.14, 0.17, 0.07], [0.42, 0.155, 0.11, 0.18, 0.06], [0.62, 0.075, 0.04, 0.24, 0.03], [0.7, 0.018, 0.012, 0.34, 0, 0.04]], { strake: 'M', side: 'wood', deck: 'deck', railInk: 'A', rail: 0.04 });
      m.ink('wood').tube([[0, 0.36, -0.76], [0, 0.52, -0.79], [0, 0.6, -0.71], [0, 0.57, -0.63]], [0.026, 0.024, 0.02, 0.006], 6).tube([[0, 0.3, 0.72], [0, 0.46, 0.78], [0, 0.53, 0.72]], [0.026, 0.022, 0.01], 6); m.ink('bronze').skin([[0.02, 0.58, 0.04, 0.045], [0.015, 0.78, 0.028, 0.03], [0.02, 0.9, 0.014, 0.04]], 7); m.slab(0, 0.035, 0.83, 0.07, 0.012, 0.1); m.slab(0, -0.01, 0.83, 0.06, 0.012, 0.1); m.ink('white'); for (const s of [1, -1]) m.ball(s * 0.055, 0.22, 0.65, 0.026, 6).ink('black').ball(s * 0.072, 0.22, 0.66, 0.014, 5).ink('white');
      mast(m, 0, -0.03, 0.17, 1.04, 0.02); yard(m, 0.95, -0.01, 0.78); sail(m, 0, 0.42, 0.945, 0.0, 0.66, 0.76, 0.13, ['M', 'M', 'A', 'M', 'M']); EMBLEM(m, 0.68, 0.128, 0.13); m.ink('wood').bar([0, 0.2, 0.5], [0, 0.62, 0.68], 0.014, 6); yard(m, 0.6, 0.68, 0.34); sail(m, 0, 0.38, 0.6, 0.685, 0.3, 0.33, 0.05, ['linen', 'M', 'linen']); rope(m, [0, 1.03, -0.03], [0, 0.45, 0.76]); rope(m, [0, 1.03, -0.03], [0, 0.42, -0.7]); shipFlag(m, 0, 1.03, -0.03, 0.17, 0.09);
      oars(m, m.hi ? 9 : 6, -0.42, 0.42, 0.18, 0.16, 0.22, 0.17); oars(m, m.hi ? 9 : 6, -0.37, 0.37, 0.17, 0.09, 0.19, 0.1);
      m.ink('wood').slab(0, 0.18, 0.3, 0.2, 0.17, 0.2, { bevel: 0.008, taper: 0.94 }); m.ink('M').slab(0, 0.34, 0.3, 0.22, 0.03, 0.22, { bevel: 0.006 }); m.ink('pale'); for (const s of [1, -1]) for (const z of [0.22, 0.3, 0.38]) m.slab(s * 0.1, 0.37, z, 0.02, 0.035, 0.045); sailorFig(m, 0.03, 0.37, 0.28, 0, 'A', 'bronze'); sailorFig(m, -0.045, 0.37, 0.34, 0, 'A', 'bronze');
      m.ink('linen'); m.put(0, 0.3, -0.5, () => { m.rotateY(PI / 2).prism(0.2, 0.08, 0.22, { over: 0.01 }); }); for (const z of [-0.3, -0.18, 0.1]) { sailorFig(m, 0.07, 0.17, z); sailorFig(m, -0.07, 0.17, z + 0.05); }
    }],
    caravel: [B.SHIP, m => {
      hull(m, [[-0.58, 0.13, 0.05, 0.3, 0.03, -0.04], [-0.44, 0.165, 0.11, 0.24, 0.06], [-0.1, 0.18, 0.145, 0.17, 0.08], [0.2, 0.165, 0.13, 0.18, 0.07], [0.42, 0.1, 0.06, 0.24, 0.04], [0.56, 0.018, 0.012, 0.32, 0.0, 0.05]], { strake: 'wood', side: 'oak', keel: '#5b3a22', deck: 'deck', railInk: 'A', rail: 0.045 });
      m.ink('M'); for (const s of [1, -1]) m.tube([[s * 0.165, 0.25, -0.5], [s * 0.188, 0.19, -0.1], [s * 0.172, 0.2, 0.2], [s * 0.1, 0.265, 0.44]], 0.014, 4); m.ink('wood').slab(0, 0.28, -0.46, 0.3, 0.12, 0.24, { bevel: 0.01 }); m.ink('deck').slab(0, 0.395, -0.46, 0.29, 0.01, 0.24); m.ink('M').slab(0, 0.4, -0.585, 0.31, 0.05, 0.02).ink('A').slab(0, 0.44, -0.585, 0.31, 0.014, 0.024); m.ink('#ffd98a'); m.color('#ffd98a', 0.4, 0, 0.35).team(0); for (const x of [-0.08, 0, 0.08]) m.slab(x, 0.31, -0.583, 0.045, 0.05, 0.012);
      m.ink('wood').bar([0, 0.34, 0.54], [0, 0.46, 0.82], 0.014, 6); mast(m, 0, 0.3, 0.18, 0.84); mast(m, 0, -0.05, 0.17, 0.98, 0.02); mast(m, 0, -0.4, 0.4, 0.86, 0.013);
      yard(m, 0.77, 0.32, 0.46); sail(m, 0, 0.4, 0.765, 0.325, 0.42, 0.45, 0.1, ['linen', 'M', 'linen']); yard(m, 0.9, -0.03, 0.6); sail(m, 0, 0.42, 0.895, -0.03, 0.56, 0.58, 0.14, (u, v) => abs(u - 0.5) < 0.06 && v > 0.1 && v < 0.9 || abs(v - 0.61) < 0.08 && abs(u - 0.5) < 0.3 ? 'M' : 'linen');
      m.ink('oak').bar([0.03, 0.44, -0.2], [0.03, 0.92, -0.62], 0.01, 5); lateen(m, [0.03, 0.45, -0.21], [0.03, 0.91, -0.61], [0.05, 0.46, -0.66], 0.06, 'linen', 'M'); rope(m, [0, 0.83, 0.3], [0, 0.46, 0.8]); for (const s of [1, -1]) { rope(m, [0, 0.95, -0.05], [s * 0.17, 0.22, -0.16]); rope(m, [0, 0.95, -0.05], [s * 0.17, 0.22, 0.02]); } shipFlag(m, 0, 0.97, -0.05, 0.18, 0.1); shipFlag(m, 0, 0.84, 0.3, 0.12, 0.07);
      m.ink('gun'); for (const s of [1, -1]) for (const z of [-0.2, -0.04, 0.12]) m.bar([s * 0.15, 0.13, z], [s * 0.205, 0.13, z], 0.016, 6); flash(m, 0, 0.3, 0.66, 0.12); for (const [x, z] of [[0.07, 0.1], [-0.06, -0.18], [0.05, 0.38]]) sailorFig(m, x, z > 0.3 ? 0.22 : 0.175, z); sailorFig(m, 0, 0.4, -0.45, 0, 'M', '#3f3128');
    }],
    frigate: [B.SHIP, m => {
      hull(m, [[-0.72, 0.13, 0.05, 0.31, 0.03, -0.04], [-0.56, 0.16, 0.11, 0.27, 0.06], [-0.1, 0.175, 0.15, 0.22, 0.08], [0.3, 0.16, 0.13, 0.23, 0.07], [0.54, 0.1, 0.06, 0.28, 0.04], [0.7, 0.018, 0.012, 0.34, 0, 0.05]], { strake: '#efe3c2', side: '#33302e', keel: '#6e3b2a', deck: 'deck', railInk: 'M', rail: 0.05, mid: 0.52 });
      m.ink('M').slab(0, 0.3, -0.62, 0.28, 0.06, 0.24, { bevel: 0.01 }); m.color('#ffd98a', 0.4, 0, 0.35).team(0); for (const x of [-0.08, -0.027, 0.027, 0.08]) m.slab(x, 0.25, -0.772, 0.035, 0.05, 0.012); m.ink('gold').slab(0, 0.315, -0.772, 0.26, 0.016, 0.014).slab(0, 0.225, -0.768, 0.22, 0.014, 0.014).ball(0, 0.4, 0.76, 0.028, 6);
      for (const s of [1, -1]) for (let i = 0; i < 7; i++) { const z = -0.5 + i * 0.14, x = i > 5 ? 0.145 : 0.176; m.ink('#26231f').slab(s * x, 0.165, z, 0.02, 0.05, 0.05); m.ink('gun').bar([s * x, 0.19, z], [s * (x + 0.045), 0.19, z], 0.014, 6); }
      m.ink('wood').bar([0, 0.36, 0.66], [0, 0.52, 1.0], 0.016, 6, 0.009); const M3 = [[0.42, 0.9, 0.52], [-0.05, 1.02, 0.58], [-0.48, 0.8, 0.44]];
      for (const [z, top, w] of M3) { const y0 = z < -0.4 ? 0.34 : 0.22, H = top - 0.36; mast(m, 0, z, y0, top + 0.06, 0.018); for (let i = 0; i < 3; i++) { const a = 0.38 + H * [0, 0.42, 0.76][i], b = 0.38 + H * [0.4, 0.74, 1][i], ww = w * [1, 0.84, 0.64][i]; yard(m, b, z + 0.02, ww * 1.05); sail(m, 0, a, b - 0.004, z + 0.022, ww, ww * 0.86, 0.075, i === 1 ? ['linen', 'M', 'linen'] : ['linen', 'linen', 'linen']); } for (const s of [1, -1]) { rope(m, [0, top, z], [s * 0.165, 0.28, z - 0.09]); rope(m, [0, top, z], [s * 0.165, 0.28, z + 0.06]); } }
      lateen(m, [0, 0.86, 0.47], [0, 0.5, 0.94], [0.02, 0.42, 0.56], 0.05, 'white'); lateen(m, [0.01, 0.42, -0.5], [0.01, 0.66, -0.52], [0.05, 0.42, -0.78], 0.04, 'linen'); rope(m, [0, 0.95, 0.42], [0, 0.52, 0.99]); shipFlag(m, 0, 1.06, -0.05, 0.2, 0.11); shipFlag(m, 0, 0.5, -0.76, 0.18, 0.12); m.ink('oak').bar([0, 0.34, -0.75], [0, 0.62, -0.78], 0.008, 5); for (const s of [1, -1]) flash(m, s * 0.1, 0.27, 0.72, 0.13); for (const [x, z] of [[0.08, 0.16], [-0.07, 0.24], [0.06, -0.24]]) sailorFig(m, x, 0.22, z, 0, 'M', 'black');
    }],
    ironclad: [B.SHIP, m => {
      hull(m, [[-0.66, 0.05, 0.03, 0.15, 0.03, -0.02], [-0.56, 0.13, 0.1, 0.13, 0.05], [-0.2, 0.18, 0.165, 0.11, 0.07], [0.2, 0.175, 0.16, 0.11, 0.07], [0.48, 0.1, 0.085, 0.13, 0.05], [0.62, 0.015, 0.02, 0.16, 0.02, 0.0]], { strake: '#4a4b4d', side: '#3c3d40', keel: '#7a3426', deck: '#a5855a', railInk: 'M', rail: 0.022, mid: 0.4 });
      m.ink('dark').skin([[0.0, 0.56, 0.025, 0.05], [-0.015, 0.68, 0.018, 0.04], [-0.01, 0.76, 0.006, 0.02]], 7); m.ink('#585a5e', 1); m.put(0, 0.11, -0.14, () => m.box(0.3, 0.15, 0.56, { bevel: 0.02, taper: 0.8 })); m.ink('M').slab(0, 0.255, -0.14, 0.2, 0.016, 0.4, { bevel: 0.006 }); m.ink('A'); for (const s of [1, -1]) m.put(s * 0.139, 0.205, -0.14, () => m.rotateZ(s * 0.2).slab(0, 0, 0, 0.012, 0.014, 0.48)); for (const s of [1, -1]) for (let i = 0; i < 4; i++) { m.ink('#1f1f21').slab(s * 0.143, 0.145, -0.33 + i * 0.125, 0.03, 0.05, 0.055); m.ink('gun').bar([s * 0.13, 0.17, -0.33 + i * 0.125], [s * 0.2, 0.17, -0.33 + i * 0.125], 0.018, 7); }
      m.ink('#63666b').put(0, 0.11, 0.31, () => { m.cylinder(0.105, 0.105, 0.105, m.n(16)); m.ink('M').put(0, 0.105, 0, () => m.cylinder(0.105, 0.08, 0.016, m.n(16))); }); for (const s of [1, -1]) { m.on(J.RECOIL, [s * 0.036, 0.165, 0.4], [0, 0, 1], () => along(m, s * 0.036, 0.165, 0.39, () => m.ink('gun').cylinder(0.022, 0.018, 0.12, 8))); flash(m, s * 0.036, 0.165, 0.53, 0.11); }
      m.ink('#2e2e30').put(0, 0.26, -0.12, () => m.lathe([[0.06, 0], [0.055, 0.03], [0.052, 0.27], [0.062, 0.28], [0.062, 0.31], [0.045, 0.312]], m.n(12))); m.ink('M').put(0, 0.44, -0.12, () => m.lathe([[0.0545, 0], [0.0555, 0.005], [0.0545, 0.06]], m.n(12))); m.ink('#6a6d72').slab(0, 0.26, 0.04, 0.12, 0.08, 0.09, { bevel: 0.01 }); m.ink('black').slab(0, 0.3, 0.086, 0.1, 0.02, 0.006);
      mast(m, 0, 0.14, 0.26, 0.72, 0.012); mast(m, 0, -0.4, 0.26, 0.66, 0.012); yard(m, 0.58, 0.14, 0.24, 0.008); yard(m, 0.54, -0.4, 0.22, 0.008); rope(m, [0, 0.7, 0.14], [0, 0.18, 0.6]); rope(m, [0, 0.64, -0.4], [0, 0.18, -0.64]); rope(m, [0, 0.7, 0.14], [0, 0.64, -0.4]); shipFlag(m, 0, 0.56, -0.4, 0.2, 0.12); shipFlag(m, 0, 0.66, 0.14, 0.12, 0.06); m.ink('pale'); for (const s of [1, -1]) m.put(s * 0.13, 0.17, -0.5, () => m.skin([[0, -0.07, 0.008, 0.01], [0, 0, 0.025, 0.02], [0, 0.07, 0.006, 0.01]], 7)); sailorFig(m, 0.06, 0.12, 0.16, 0, '#2f3f5c', 'white'); sailorFig(m, -0.07, 0.12, -0.52, 0, '#2f3f5c', 'white');
    }],
    destroyer: [B.SHIP, m => {
      hull(m, [[-0.76, 0.085, 0.075, 0.1, 0.03, -0.01], [-0.4, 0.105, 0.095, 0.1, 0.05], [0.1, 0.11, 0.095, 0.12, 0.05], [0.45, 0.085, 0.06, 0.16, 0.04], [0.76, 0.012, 0.008, 0.215, 0.01, 0.06]], { strake: 'sea', side: 'sea', keel: '#8a3a2c', deck: '#7c8790', railInk: '#9aa7b1', rail: 0.012, mid: 0.3, field: [0.46, 0.58] });
      gunHouse(m, 0, 0.15, 0.44, 0.62, 1, 1); gunHouse(m, 0, 0.2, 0.28, 0.62, 1, 1); m.ink('sea').slab(0, 0.11, 0.28, 0.13, 0.1, 0.13, { bevel: 0.01 }); side(m, [[0.22, 0.11], [0.2, 0.34], [0.05, 0.34], [-0.02, 0.24], [-0.02, 0.11]], 0.16, { bevel: 0.012 }); m.ink('glass').slab(0, 0.285, 0.2, 0.15, 0.03, 0.02); m.ink('M').slab(0, 0.34, 0.12, 0.13, 0.012, 0.14, { bevel: 0.004 });
      m.ink('gun').bar([0, 0.34, 0.07], [0, 0.66, 0.05], 0.012, 5, 0.006).bar([-0.07, 0.55, 0.055], [0.07, 0.55, 0.055], 0.006, 4); m.on(J.RADAR, [0, 0.62, 0.05], [0, 1, 0], () => m.ink('dark').slab(0, 0.6, 0.05, 0.13, 0.045, 0.018)); for (const z of [-0.1, -0.28]) m.put(0, 0.12, z, () => { m.rotateX(-0.12).scale(0.8, 1, 1.25); m.ink('sea', 0.95).lathe([[0.05, 0], [0.048, 0.17]], m.n(12)); m.ink('M').put(0, 0.1, 0, () => m.lathe([[0.0495, 0], [0.051, 0.005], [0.0495, 0.04]], m.n(12))); m.ink('black').put(0, 0.17, 0, () => m.cylinder(0.052, 0.05, 0.022, m.n(12))); });
      m.ink('dark'); m.put(0, 0.12, -0.2, () => { for (const x of [-0.03, 0, 0.03]) m.bar([x, 0.02, -0.06], [x, 0.02, 0.08], 0.014, 5); }); m.ink('sea').slab(0, 0.1, -0.47, 0.13, 0.08, 0.16, { bevel: 0.01 }); gunHouse(m, 0, 0.18, -0.46, 0.55, 1, -1); gunHouse(m, 0, 0.1, -0.64, 0.58, 1, -1); m.ink('gun').bar([0, 0.18, -0.38], [0, 0.42, -0.38], 0.008, 4); shipFlag(m, 0, 0.33, -0.38, 0.15, 0.09); rope(m, [0, 0.65, 0.05], [0, 0.42, -0.38]);
    }],
    battleship: [B.SHIP, m => {
      hull(m, [[-0.84, 0.05, 0.04, 0.12, 0.03, -0.02], [-0.7, 0.12, 0.11, 0.12, 0.05], [-0.3, 0.17, 0.16, 0.125, 0.07], [0.15, 0.17, 0.155, 0.14, 0.07], [0.5, 0.12, 0.085, 0.17, 0.05], [0.82, 0.014, 0.01, 0.225, 0.01, 0.06]], { strake: 'sea', side: '#77848f', keel: '#8a3a2c', deck: 'deck', railInk: '#9aa7b1', rail: 0.014, mid: 0.32, field: [0.53, 0.66] });
      gunHouse(m, 0, 0.165, 0.5, 0.95, 3, 1); m.ink('sea').put(0, 0.14, 0.27, () => m.cylinder(0.1, 0.1, 0.085, m.n(12))); gunHouse(m, 0, 0.225, 0.27, 0.95, 3, 1); gunHouse(m, 0, 0.13, -0.56, 0.95, 3, -1);
      m.ink('sea').slab(0, 0.13, -0.1, 0.25, 0.08, 0.5, { bevel: 0.015 }); m.ink('sea', 1.06).slab(0, 0.2, 0.02, 0.17, 0.11, 0.22, { bevel: 0.015, taper: 0.9 }); side(m, [[0.13, 0.3], [0.12, 0.5], [-0.02, 0.5], [-0.04, 0.3]], 0.12, { bevel: 0.012, taper: 0.8 }); m.ink('glass').slab(0, 0.435, 0.118, 0.095, 0.028, 0.02).slab(0, 0.265, 0.125, 0.14, 0.022, 0.012); m.ink('M').slab(0, 0.5, 0.05, 0.1, 0.014, 0.13, { bevel: 0.004 }); m.ink('dark').put(0, 0.51, 0.05, () => m.cylinder(0.03, 0.03, 0.03, 8)).slab(0, 0.53, 0.05, 0.16, 0.025, 0.028, { bevel: 0.006 });
      for (const z of [-0.14, -0.3]) m.put(0, 0.2, z, () => { m.rotateX(-0.1).scale(0.85, 1, 1.15); m.ink('sea', 0.95).lathe([[0.068, 0], [0.064, 0.2]], m.n(12)); m.ink('M').put(0, 0.115, 0, () => m.lathe([[0.067, 0], [0.068, 0.005], [0.066, 0.045]], m.n(12))); m.ink('black').put(0, 0.2, 0, () => m.cylinder(0.068, 0.064, 0.025, m.n(12))); }); for (const s of [1, -1]) for (const z of [0.08, -0.06, -0.2]) m.put(s * 0.135, 0.14, z, () => { m.ink('sea', 1.03).sphere(0.036, 8, { half: true, squash: 1.1 }); m.ink('gun').bar([0, 0.02, 0.01], [s * 0.05, 0.035, 0.05], 0.008, 4); });
      m.ink('gun').bar([0, 0.2, -0.38], [0, 0.62, -0.4], 0.013, 5, 0.007).bar([-0.09, 0.5, -0.394], [0.09, 0.5, -0.394], 0.006, 4); m.on(J.RADAR, [0, 0.64, -0.4], [0, 1, 0], () => m.ink('dark').slab(0, 0.615, -0.4, 0.12, 0.05, 0.016)); shipFlag(m, 0, 0.5, -0.4, 0.18, 0.11); rope(m, [0, 0.55, 0.05], [0, 0.6, -0.4]);
    }],
    submarine: [B.SHIP, m => {
      m.ink('#4c5660', 1); m.color('#56616c', 0.45, 0.25); m.skin([[-0.02, -0.72, 0.01, 0.01], [-0.02, -0.66, 0.045, 0.045], [-0.02, -0.45, 0.095, 0.095], [-0.02, -0.1, 0.12, 0.12], [-0.02, 0.35, 0.115, 0.115], [-0.02, 0.58, 0.085, 0.085], [-0.02, 0.7, 0.045, 0.045], [-0.02, 0.74, 0.01, 0.01]], 12); m.ink('#3e464e').slab(0, 0.085, -0.02, 0.1, 0.02, 0.92, { bevel: 0.006 });
      m.color('#56616c', 0.45, 0.25); m.put(0, 0.09, 0.1, () => { m.extrude([[0, 0.17], [0.045, 0.1], [0.045, -0.1], [0, -0.17], [-0.045, -0.1], [-0.045, 0.1]], 0.2, { bevel: 0.015, smooth: true }); }); m.ink('M').put(0, 0.2, 0.1, () => m.extrude([[0, 0.175], [0.048, 0.1], [0.048, -0.1], [0, -0.175], [-0.048, -0.1], [-0.048, 0.1]], 0.05, { smooth: true })); m.ink('A').put(0, 0.188, 0.1, () => m.extrude([[0, 0.174], [0.047, 0.1], [0.047, -0.1], [0, -0.174], [-0.047, -0.1], [-0.047, 0.1]], 0.012, { smooth: true })); m.color('#56616c', 0.45, 0.25).slab(0, 0.15, 0.14, 0.26, 0.012, 0.07, { bevel: 0.004 });
      m.ink('gun').bar([0, 0.28, 0.12], [0, 0.46, 0.12], 0.011, 6).slab(0, 0.445, 0.13, 0.022, 0.025, 0.035).bar([0.015, 0.28, 0.04], [0.015, 0.4, 0.04], 0.008, 5); m.on(J.RADAR, [0.015, 0.4, 0.04], [0, 1, 0], () => m.slab(0.015, 0.385, 0.04, 0.07, 0.024, 0.01)); m.color('#56616c', 0.45, 0.25).slab(0, -0.03, -0.62, 0.34, 0.014, 0.08, { bevel: 0.004 }).slab(0, -0.06, -0.63, 0.014, 0.2, 0.09, { bevel: 0.004 });
      m.ink('gun').put(0, 0.1, 0.44, () => { m.cylinder(0.025, 0.02, 0.03, 7); m.bar([0, 0.045, -0.04], [0, 0.055, 0.16], 0.013, 6); }); flash(m, 0, 0.16, 0.62, 0.1); shipFlag(m, 0, 0.3, -0.05, 0.13, 0.08); m.ink('gun').bar([0, 0.27, -0.05], [0, 0.39, -0.05], 0.006, 4);
    }],
    missilecruiser: [B.SHIP, m => {
      const c = '#a3aeb8', f = (pts, w, x = 0, t = 0.82) => side(m.color(c, 0.5, 0.15).team(0), pts, w, { x, bevel: 0.01, taper: t });
      hull(m, [[-0.8, 0.115, 0.09, 0.13, 0.03, -0.02], [-0.3, 0.135, 0.105, 0.14, 0.05], [0.2, 0.135, 0.1, 0.15, 0.06], [0.52, 0.1, 0.055, 0.19, 0.04], [0.84, 0.014, 0.008, 0.25, 0.01, 0.1]], { strake: '#a3aeb8', side: '#98a4ae', keel: '#8a3a2c', deck: '#77838d', railInk: '#a3aeb8', rail: 0.016, mid: 0.35, bulge: 0, field: [0.53, 0.66] });
      f([[0.3, 0.15], [0.22, 0.36], [0.02, 0.38], [-0.06, 0.15]], 0.25); m.ink('glass'); side(m, [[0.262, 0.285], [0.248, 0.325], [0.23, 0.325], [0.24, 0.285]], 0.2, { bevel: 0.002, taper: 0.97 }); m.ink('#dfe6ea'); for (const s of [1, -1]) m.put(s * 0.075, 0.2, 0.27, () => m.rotateX(-0.36).rotateY(s * 0.12).slab(0, 0, 0.01, 0.07, 0.07, 0.012)); f([[0.16, 0.37], [0.12, 0.56], [0.06, 0.58], [0.0, 0.37]], 0.11, 0, 0.4); m.ink('M').slab(0, 0.375, 0.1, 0.15, 0.01, 0.17); m.on(J.RADAR, [0, 0.62, 0.09], [0, 1, 0], () => m.ink('dark').slab(0, 0.6, 0.09, 0.15, 0.05, 0.02)); m.ink('gun').bar([0, 0.57, 0.09], [0, 0.72, 0.09], 0.009, 5);
      f([[-0.1, 0.14], [-0.12, 0.3], [-0.3, 0.32], [-0.36, 0.14]], 0.2); m.ink('black').slab(0, 0.315, -0.2, 0.09, 0.03, 0.1, { bevel: 0.006 }); m.ink('M').slab(0, 0.26, -0.21, 0.185, 0.028, 0.19); f([[-0.38, 0.14], [-0.39, 0.27], [-0.54, 0.27], [-0.56, 0.14]], 0.2); m.ink('#5f6a73').slab(0, 0.14, -0.69, 0.22, 0.012, 0.22); m.ink('A').put(0, 0.152, -0.69, () => m.lathe([[0.065, 0], [0.065, 0.004], [0.082, 0.004], [0.082, 0]], 16)); m.slab(0, 0.15, -0.69, 0.014, 0.006, 0.08);
      gunHouse(m, 0, 0.19, 0.58, 0.55, 1, 1, '#a3aeb8'); m.ink('#5f6a73').slab(0, 0.165, 0.39, 0.13, 0.014, 0.12); for (let i = 0; i < 8; i++) m.ink(i % 2 ? '#8c98a2' : '#b5bfc8').slab((i % 4 - 1.5) * 0.03, 0.178, 0.365 + Math.floor(i / 4) * 0.05, 0.024, 0.006, 0.04); m.ink('dark'); for (const s of [1, -1]) m.put(s * 0.06, 0.27, -0.44, () => { m.rotateY(s * 0.35).rotateX(-0.35); for (const k of [-1, 1]) m.bar([k * 0.018, 0.03, -0.07], [k * 0.018, 0.03, 0.09], 0.017, 6); }); m.ink('white').put(0, 0.27, -0.5, () => m.cylinder(0.025, 0.025, 0.03, 8)).ball(0, 0.32, -0.5, 0.03, 8);
      m.on(J.FLASH, [0, 0.19, 0.39], undefined, () => { m.ink('fire').put(0, 0.19, 0.39, () => m.lathe([[0.03, 0], [0.07, 0.12], [0, 0.4]], 8, { smooth: true })); }); shipFlag(m, 0, 0.42, -0.5, 0.15, 0.09); m.ink('gun').bar([0, 0.3, -0.5], [0, 0.52, -0.5], 0.006, 4);
    }],
    'boat.old': [B.SHIP, m => {
      hull(m, [[-0.5, 0.06, 0.03, 0.2, 0.02, -0.03], [-0.4, 0.13, 0.09, 0.14, 0.04], [0, 0.175, 0.13, 0.11, 0.06], [0.34, 0.13, 0.085, 0.13, 0.04], [0.52, 0.018, 0.012, 0.22, 0, 0.04]], { strake: 'M', side: 'wood', deck: 'deck', railInk: 'pale', rail: 0.04 }); mast(m, 0, 0.0, 0.11, 0.72); yard(m, 0.66, 0.015, 0.5); sail(m, 0, 0.32, 0.655, 0.02, 0.44, 0.48, 0.09, ['linen', 'M', 'linen']); rope(m, [0, 0.71, 0], [0, 0.25, 0.54]); rope(m, [0, 0.71, 0], [0, 0.22, -0.5]); shipFlag(m, 0, 0.7, 0, 0.13, 0.07); oars(m, 4, -0.26, 0.24, 0.172, 0.14, 0.17, 0.14);
      m.ink('#a88654').slab(0.06, 0.11, -0.28, 0.12, 0.1, 0.12, { bevel: 0.008 }); m.ink('A').put(-0.06, 0.11, -0.3, () => m.cylinder(0.045, 0.045, 0.11, 8)); for (const [x, z] of [[0.08, -0.12], [-0.08, -0.1], [0.07, 0.14], [-0.07, 0.17], [0, 0.3]]) sailorFig(m, x, 0.11, z, 0, 'M', 'steel');
    }],
    'boat.new': [B.SHIP, m => {
      const c = '#7d8a86'; m.ink(c); const ring = (z, w, y, d) => { const t = 0.02; return [[w, y, z], [w, 0.0, z], [w * 0.8, -d, z], [-w * 0.8, -d, z], [-w, 0.0, z], [-w, y, z], [-w + t, y, z], [-w + t, 0.05, z], [w - t, 0.05, z], [w - t, y, z]]; }; m.loft([ring(-0.5, 0.17, 0.17, 0.04), ring(0.3, 0.18, 0.17, 0.05), ring(0.46, 0.17, 0.2, 0.0)], { crease: 40, paint: (j, i) => i === 7 ? '#5d6764' : null }); m.ink('M'); for (const s of [1, -1]) m.slab(s * 0.181, 0.07, -0.05, 0.012, 0.06, 0.5); m.ink(c, 0.9).put(0, 0.02, 0.47, () => m.rotateX(0.3).box(0.32, 0.25, 0.025, { bevel: 0.006 })); m.ink('A').put(0, 0.09, 0.488, () => m.rotateX(0.3).box(0.2, 0.06, 0.016));
      m.ink(c, 1.08).slab(0, 0.05, -0.38, 0.17, 0.24, 0.16, { bevel: 0.012 }); m.ink('glass').slab(0, 0.22, -0.297, 0.14, 0.04, 0.008); m.ink('gun').bar([0, 0.29, -0.4], [0, 0.48, -0.4], 0.006, 4); shipFlag(m, 0, 0.38, -0.4, 0.14, 0.09); for (const [x, z] of [[0.09, -0.16], [-0.09, -0.14], [0.0, -0.05], [0.09, 0.06], [-0.09, 0.08], [0.0, 0.18], [0.09, 0.28], [-0.09, 0.3]]) sailorFig(m, x, 0.05, z, 0, 'olive', '#676d42'); for (const s of [1, -1]) m.ink('rubber').put(s * 0.19, 0.06, 0.22, () => m.rotateZ(PI / 2).put(0, -0.01, 0, () => m.cylinder(0.035, 0.035, 0.02, 8)));
    }],
  };
  for (const k in SHIPS) PART[k] = [...SHIPS[k], { ground: false }];

  // ---------- aircraft: built at their height over the ground ----------
  const ALT = 0.75, HALT = 0.7;
  // Flat wing from its outline [x, z] on the right side, mirrored; dihedral = how much the tip rises
  const wing = (m, y, pts, h, o = {}) => { for (const s of [1, -1]) m.put(0, y, 0, () => { m.rotateZ(s * (o.up || 0)); m.extrude(pts.map(p => [p[0] * s, p[1]]), h, { bevel: h * 0.35, bottom: true }); }); return m; };
  const round = (x0, x1, z0, z1, k = 4) => { const out = [[x0, z1]]; const c = (z0 + z1) / 2, r = (z1 - z0) / 2; for (let i = 0; i <= k; i++) { const a = PI / 2 - PI * i / k; out.push([x1 - r * 0.8 + cos(a) * r * 0.8, c + sin(a) * r]); } out.push([x0, z0]); return out; };
  const fin = (m, x, y, pts, w, lean = 0) => m.put(x, y, 0, () => { m.rotateZ(PI / 2 + lean); m.put(0, -w / 2, 0, () => m.extrude(pts.map(p => [p[1], p[0]]), w, { bevel: w * 0.3, bottom: true })); }); // pts [z, y]
  const roundel = (m, x, y, z, r, up = 1) => m.put(x, y, z, () => { if (up < 0) m.rotateZ(PI); m.ink('M').cylinder(r, r, 0.004, m.n(14)); m.ink('A').cylinder(r * 0.68, r * 0.68, 0.006, m.n(12)); m.ink('M').cylinder(r * 0.36, r * 0.36, 0.008, m.n(8)); });
  const prop = (m, x, y, z, r, n, ink = '#3a2e26') => m.on(J.PROP, [x, y, z], [0, 0, 1], () => { for (let i = 0; i < n; i++) m.put(x, y, z, () => { m.rotateZ(i / n * TAU); m.ink(ink).put(0, 0, 0, () => m.rotateY(0.5).box(r * 0.17, r, 0.01, { taper: 0.6 })); m.ink('A').slab(0, r * 0.86, 0, r * 0.12, r * 0.13, 0.012); }); along(m, x, y, z - 0.01, () => m.ink('M').lathe([[r * 0.17, 0], [r * 0.14, r * 0.14], [0, r * 0.28]], m.n(8), { smooth: true })); });
  const AIR = {
    biplane: [B.PLANE, m => {
      m.put(0, ALT, 0, () => {
        m.ink('M').skin([[0, 0.26, 0.05, 0.055], [0, 0.22, 0.062, 0.068], [0, 0.02, 0.06, 0.072], [0.005, -0.2, 0.034, 0.045], [0.015, -0.36, 0.012, 0.022]], 9, { paint: j => j === 0 ? 'dark' : j === 2 ? 'A' : null }); prop(m, 0, 0, 0.275, 0.13, 2, 'wood'); m.ink('linen'); const w = round(0, 0.43, -0.02, 0.135); wing(m, -0.055, w, 0.014, { up: 0.04 }); wing(m, 0.105, round(0, 0.45, 0.01, 0.165), 0.014, { up: 0.02 }); m.ink('M'); for (const s of [1, -1]) for (const y of [-0.052, 0.107]) m.put(0, y, 0, () => m.rotateZ(s * (y < 0 ? 0.04 : 0.02)).slab(s * 0.39, 0, y < 0 ? 0.058 : 0.088, 0.07, 0.0165, y < 0 ? 0.14 : 0.14, { bevel: 0.003 })); for (const s of [1, -1]) { roundel(m, s * 0.27, 0.125, 0.088, 0.058); roundel(m, s * 0.27, -0.047, 0.055, 0.05, -1); }
        m.ink('wood'); for (const s of [1, -1]) { for (const z of [0.04, 0.12]) { m.bar([s * 0.3, -0.04, z - 0.02], [s * 0.3, 0.115, z + 0.01], 0.007, 4); m.bar([s * 0.045, 0.05, z], [s * 0.07, 0.11, z + 0.01], 0.006, 4); } if (m.hi) { m.ink('dark').bar([s * 0.08, -0.05, 0.06], [s * 0.3, 0.11, 0.09], 0.0025, 3).bar([s * 0.08, 0.11, 0.09], [s * 0.3, -0.04, 0.06], 0.0025, 3).ink('wood'); } m.bar([s * 0.03, -0.05, 0.1], [s * 0.09, -0.14, 0.11], 0.007, 4); m.ink('rubber').put(s * 0.095, -0.145, 0.11, () => m.rotateZ(PI / 2).put(0, -0.01, 0, () => m.cylinder(0.038, 0.038, 0.02, m.n(10)))); m.ink('wood'); }
        m.ink('linen'); wing(m, 0.012, round(0, 0.15, -0.37, -0.28, 3), 0.01); m.ink('M'); fin(m, 0, 0, [[-0.27, 0.02], [-0.3, 0.1], [-0.36, 0.11], [-0.4, 0.06], [-0.38, 0.0]], 0.012); m.ink('black').put(0, 0.045, -0.03, () => m.scale(1, 1, 1.4).cylinder(0.03, 0.032, 0.018, 8)); m.ink('leather').ball(0, 0.095, -0.035, 0.03, 7); m.ink('A').tube([[0.02, 0.075, -0.05], [0.03, 0.085, -0.12], [0.025, 0.08, -0.19]], [0.01, 0.014, 0.004], 4); m.ink('gun').bar([0, 0.072, 0.05], [0, 0.074, 0.2], 0.009, 5); flash(m, 0, 0.075, 0.21, 0.06);
      });
    }],
    fighter: [B.PLANE, m => {
      const c = '#8b9560'; m.put(0, ALT, 0, () => {
        m.ink(c).skin([[0, 0.33, 0.04, 0.045], [0, 0.26, 0.058, 0.066], [0, 0.1, 0.064, 0.08], [0.005, -0.06, 0.056, 0.074], [0.015, -0.24, 0.03, 0.042], [0.03, -0.4, 0.008, 0.016]], 10, { paint: j => j === 0 ? 'M' : j === 3 ? 'M' : null }); prop(m, 0, 0, 0.345, 0.14, 3); m.ink(c); wing(m, -0.035, [[0, 0.17], [0.2, 0.16], [0.36, 0.11], [0.45, 0.045], [0.46, 0.01], [0.4, -0.03], [0.22, -0.05], [0, -0.06]], 0.018, { up: 0.09 }); for (const s of [1, -1]) { m.put(0, -0.035, 0, () => { m.rotateZ(s * 0.09); roundel(m, s * 0.27, 0.0175, 0.05, 0.056); m.ink('M').slab(s * 0.415, -0.001, 0.035, 0.045, 0.0205, 0.1, { bevel: 0.003 }); m.ink('#f1e9d2').slab(s * 0.15, -0.0005, 0.055, 0.022, 0.0195, 0.2).slab(s * 0.105, -0.0005, 0.055, 0.022, 0.0195, 0.2); m.ink('gun'); for (const x of [0.2, 0.235]) m.bar([s * x, 0.01, 0.15], [s * x, 0.01, 0.2], 0.007, 4); }); flash(m, s * 0.22, -0.005, 0.2, 0.07); }
        m.ink(c); wing(m, 0.03, [[0, -0.28], [0.13, -0.3], [0.16, -0.34], [0.14, -0.38], [0, -0.38]], 0.011); m.ink('M'); fin(m, 0, 0.0, [[-0.26, 0.03], [-0.32, 0.13], [-0.36, 0.145], [-0.41, 0.12], [-0.42, 0.02]], 0.014); m.ink('glass').skin([[0.075, 0.09, 0.015, 0.008], [0.085, 0.05, 0.034, 0.034], [0.09, -0.02, 0.034, 0.036], [0.078, -0.1, 0.016, 0.015]], 8); m.ink('#5b6340').slab(0, -0.095, 0.02, 0.05, 0.03, 0.12, { bevel: 0.01 }); if (m.hi) for (const s of [1, -1]) for (let i = 0; i < 4; i++) m.ink('#3a3a38').slab(s * 0.06, 0.015, 0.16 + i * 0.026, 0.014, 0.014, 0.014);
      });
    }],
    bomber: [B.PLANE, m => {
      const c = '#87905c'; m.put(0, ALT, 0, () => {
        m.ink(c).skin([[0.0, 0.52, 0.03, 0.03], [0, 0.48, 0.066, 0.066], [0, 0.34, 0.08, 0.088], [0.004, 0.0, 0.082, 0.092], [0.012, -0.28, 0.055, 0.066], [0.028, -0.52, 0.03, 0.04], [0.034, -0.6, 0.015, 0.02]], 11, { paint: j => j === 0 ? 'glass' : j === 4 ? 'M' : null }); wing(m.ink(c), -0.02, [[0, 0.24], [0.3, 0.19], [0.72, 0.1], [0.76, 0.05], [0.7, 0.0], [0.3, -0.03], [0, -0.06]], 0.026, { up: 0.06 });
        for (const s of [1, -1]) { m.put(0, -0.02, 0, () => { m.rotateZ(s * 0.06); roundel(m, s * 0.56, 0.0255, 0.065, 0.066); m.ink('M').slab(s * 0.7, -0.002, 0.05, 0.05, 0.03, 0.11, { bevel: 0.004 }); });
          for (const [x, z] of [[0.2, 0.25], [0.42, 0.2]]) { const y = -0.01 + x * 0.06; m.put(s * x, 0, 0, () => { m.ink(c, 0.94).skin([[y, z + 0.06, 0.036, 0.036], [y, z + 0.03, 0.045, 0.045], [y, z - 0.06, 0.042, 0.044], [y, z - 0.22, 0.01, 0.014]], 8, { paint: j => j === 0 ? 'A' : null }); prop(m, 0, y, z + 0.07, 0.1, 3); }); } }
        m.ink(c); wing(m, 0.03, [[0, -0.4], [0.22, -0.44], [0.26, -0.48], [0.22, -0.54], [0, -0.55]], 0.016); m.ink('M'); fin(m, 0, 0.0, [[-0.28, 0.05], [-0.42, 0.14], [-0.49, 0.25], [-0.56, 0.26], [-0.6, 0.18], [-0.59, 0.03]], 0.018); m.ink('A'); fin(m, 0, 0.0, [[-0.47, 0.17], [-0.48, 0.2], [-0.598, 0.2], [-0.598, 0.17]], 0.021); m.ink('glass').skin([[0.08, 0.36, 0.02, 0.01], [0.09, 0.32, 0.05, 0.035], [0.095, 0.24, 0.048, 0.034], [0.09, 0.16, 0.02, 0.015]], 8); m.ball(0, 0.095, 0.02, 0.038, 9); m.ball(0, -0.09, -0.08, 0.04, 9); m.ink('gun'); for (const s of [1, -1]) m.bar([s * 0.012, 0.11, 0.02], [s * 0.012, 0.13, 0.13], 0.005, 4).bar([s * 0.012, -0.11, -0.08], [s * 0.012, -0.13, 0.02], 0.005, 4).bar([s * 0.012, 0.035, -0.6], [s * 0.012, 0.035, -0.68], 0.005, 4);
        m.on(J.LOADED, [0, -0.1, 0.08], undefined, () => { for (const s of [1, -1]) { m.ink('#4a4f38').skin([[-0.11, 0.2, 0.004, 0.004], [-0.11, 0.17, 0.02, 0.02], [-0.11, 0.06, 0.02, 0.02], [-0.11, 0.02, 0.006, 0.006]].map(p => p), 6, {}); } });
      });
    }],
    jetfighter: [B.PLANE, m => {
      const c = ['#9fabb6', 0.45, 0.2]; const C = (k = 1) => m.color(c[0], c[1], c[2]).shade(k).team(0); MAT.jet = c; m.put(0, ALT, 0, () => {
        m.ink('jet').skin([[0.0, 0.56, 0.003, 0.003], [0, 0.48, 0.02, 0.022], [0.004, 0.36, 0.038, 0.044], [0.004, 0.2, 0.048, 0.056], [0, 0.0, 0.052, 0.052], [0, -0.3, 0.046, 0.044]], 10, { paint: j => j === 0 ? 'M' : null }); m.ink('jet'); for (const s of [1, -1]) { m.put(s * 0.052, -0.01, 0, () => m.skin([[0, 0.2, 0.03, 0.036], [0, 0.1, 0.036, 0.04], [0, -0.3, 0.036, 0.036], [0, -0.38, 0.03, 0.03]], 8, { pow: 3.2 })); m.ink('#2c2f33').slab(s * 0.052, -0.043, 0.198, 0.05, 0.06, 0.012); m.ink('dark').bar([s * 0.05, -0.008, -0.36], [s * 0.05, -0.008, -0.44], 0.032, m.n(9), 0.024); m.color('#ffad5a', 0.9, 0, 0.9).team(0).bar([s * 0.05, -0.008, -0.441], [s * 0.05, -0.008, -0.445], 0.02, m.n(8)); m.ink('jet'); }
        wing(m, -0.008, [[0.04, 0.14], [0.14, 0.06], [0.4, -0.15], [0.41, -0.22], [0.2, -0.24], [0.04, -0.26]], 0.013); for (const s of [1, -1]) { m.ink('M').put(0, -0.0085, 0, () => m.extrude([[s * 0.3, -0.07], [s * 0.402, -0.152], [s * 0.412, -0.222], [s * 0.3, -0.232]], 0.015, { bevel: 0.002, bottom: true })); m.ink('A').put(0, -0.0085, 0, () => m.extrude([[s * 0.27, -0.045], [s * 0.3, -0.07], [s * 0.3, -0.232], [s * 0.27, -0.234]], 0.0148, { bottom: true })); roundel(m, s * 0.17, 0.005, -0.12, 0.042); m.ink('white').bar([s * 0.415, -0.002, -0.28], [s * 0.415, -0.002, -0.05], 0.011, 5, 0.008); m.ink('M').put(s * 0.415, -0.002, -0.05, () => m.rotateX(PI / 2).cone(0.01, 0.04, 5)); m.ink('white').bar([s * 0.24, -0.035, -0.2], [s * 0.24, -0.035, 0.03], 0.012, 5); m.ink('jet'); }
        wing(m, -0.006, [[0.05, -0.27], [0.2, -0.38], [0.2, -0.43], [0.05, -0.41]], 0.01); for (const s of [1, -1]) { m.ink('jet'); fin(m, s * 0.075, 0.02, [[-0.2, 0], [-0.31, 0.15], [-0.37, 0.155], [-0.38, 0]], 0.011, -s * 0.16); m.ink('M'); m.put(0, 0, 0, () => fin(m, s * 0.075, 0.02, [[-0.275, 0.1], [-0.313, 0.152], [-0.372, 0.157], [-0.376, 0.1]], 0.014, -s * 0.16)); }
        m.ink('glass').skin([[0.045, 0.38, 0.008, 0.005], [0.052, 0.33, 0.025, 0.026], [0.058, 0.26, 0.027, 0.03], [0.05, 0.17, 0.012, 0.012]], 8); flash(m, 0.24, -0.035, 0.05, 0.08); flash(m, -0.24, -0.035, 0.05, 0.08);
      });
    }],
    jetbomber: [B.PLANE, m => {
      MAT.stealth = ['#59616b', 0.5, 0.2]; m.put(0, ALT, 0, () => {
        const half = [[0, 0.3], [0.78, -0.22], [0.72, -0.29], [0.5, -0.145], [0.33, -0.27], [0.17, -0.15], [0, -0.3]]; m.ink('stealth'); m.put(0, -0.012, 0, () => m.extrude([...half, ...half.slice(1, -1).reverse().map(p => [-p[0], p[1]])], 0.03, { bevel: 0.011, bottom: true }));
        m.skin([[0.005, 0.28, 0.01, 0.01], [0.012, 0.2, 0.06, 0.035], [0.018, 0.06, 0.09, 0.056], [0.014, -0.1, 0.075, 0.042], [0.008, -0.26, 0.02, 0.01]], 10); m.ink('glass').skin([[0.05, 0.2, 0.02, 0.006], [0.058, 0.15, 0.045, 0.02], [0.062, 0.1, 0.045, 0.016], [0.06, 0.07, 0.03, 0.004]], 8); m.ink('stealth', 0.9); for (const s of [1, -1]) { m.put(s * 0.16, 0.0, 0, () => m.skin([[0.014, 0.13, 0.05, 0.016], [0.018, 0.08, 0.055, 0.03], [0.014, -0.06, 0.045, 0.022], [0.01, -0.15, 0.03, 0.006]], 8)); m.ink('#202326').slab(s * 0.16, 0.014, 0.131, 0.08, 0.02, 0.01); m.ink('stealth', 0.9); }
        for (const s of [1, -1]) { const q = (a, b) => [[s * a, 0.3 - a * 0.667], [s * b, 0.3 - b * 0.667], [s * b, 0.3 - b * 0.667 - 0.055], [s * a, 0.3 - a * 0.667 - 0.055]].map(p => [p[0], p[1] - 0.02]); m.ink('M').put(0, 0.0172, 0, () => m.extrude(q(0.3, 0.72), 0.003)); m.ink('A').put(0, 0.0172, 0, () => m.extrude(q(0.3, 0.7).map(p => [p[0], p[1] - 0.06]).map((p, i) => i > 1 ? [p[0], p[1] + 0.03] : p), 0.003)); roundel(m, s * 0.34, 0.017, -0.09, 0.05); }
        m.on(J.LOADED, [0, -0.05, 0], undefined, () => { m.ink('dark'); for (const s of [1, -1]) m.bar([s * 0.05, -0.05, -0.06], [s * 0.05, -0.05, 0.1], 0.016, 6, 0.008); });
      });
    }],
    helicopter: [B.HELI, m => {
      const c = '#727b55'; m.put(0, HALT, 0, () => {
        m.ink(c).skin([[-0.02, 0.44, 0.02, 0.025], [-0.01, 0.38, 0.05, 0.055], [0.0, 0.24, 0.066, 0.075], [0.015, 0.06, 0.078, 0.1], [0.02, -0.12, 0.066, 0.085], [0.045, -0.26, 0.03, 0.038], [0.06, -0.56, 0.02, 0.026], [0.07, -0.66, 0.014, 0.022]], 10, { pow: 2.6, paint: j => j === 5 ? 'M' : null }); m.ink('glass').skin([[0.03, 0.37, 0.01, 0.008], [0.045, 0.32, 0.036, 0.034], [0.055, 0.235, 0.044, 0.046], [0.06, 0.225, 0.042, 0.03]], 8, { pow: 2.8 }).skin([[0.085, 0.215, 0.03, 0.02], [0.095, 0.18, 0.044, 0.045], [0.105, 0.09, 0.046, 0.048], [0.1, 0.03, 0.03, 0.02]], 8, { pow: 2.8 }); m.ink(c, 0.95); for (const s of [1, -1]) m.put(s * 0.07, 0.08, 0, () => m.skin([[0, 0.06, 0.03, 0.034], [0, 0.02, 0.038, 0.042], [0, -0.16, 0.034, 0.038], [0, -0.2, 0.024, 0.026]], 8)); m.slab(0, 0.1, -0.05, 0.1, 0.045, 0.16, { bevel: 0.015 });
        m.ink('gun').bar([0, 0.13, -0.03], [0, 0.205, -0.03], 0.018, 8); m.on(J.PROP, [0, 0.2, -0.03], [0, 1, 0], () => { m.ink('gun').put(0, 0.19, -0.03, () => m.cylinder(0.035, 0.03, 0.028, 8)); for (let i = 0; i < 4; i++) m.put(0, 0.2, -0.03, () => { m.rotateY(i * PI / 2); m.ink('#2b2c2a').slab(0.27, 0, 0, 0.5, 0.008, 0.038); m.ink('A').slab(0.49, -0.001, 0, 0.05, 0.01, 0.04); }); });
        m.ink('M'); fin(m, 0, 0.06, [[-0.56, 0], [-0.64, 0.15], [-0.7, 0.15], [-0.68, -0.02]], 0.016); m.ink(c); wing(m, 0.05, [[0, -0.57], [0.12, -0.58], [0.12, -0.63], [0, -0.63]], 0.01); m.on(J.PROP, [0.03, 0.17, -0.65], [1, 0, 0], () => m.put(0.03, 0.17, -0.65, () => { m.ink('#2b2c2a'); for (let i = 0; i < 4; i++) m.push().rotateX(i * PI / 2).slab(0, 0, 0, 0.006, 0.1, 0.02).pop(); }));
        wing(m.ink(c), 0.0, [[0.05, 0.06], [0.23, 0.02], [0.23, -0.06], [0.05, -0.07]], 0.018); for (const s of [1, -1]) { m.ink('M').slab(s * 0.235, -0.01, -0.02, 0.014, 0.04, 0.1, { bevel: 0.004 }); m.ink('#585f42').bar([s * 0.2, -0.035, -0.08], [s * 0.2, -0.035, 0.07], 0.03, m.n(9)); m.ink('#22231f').bar([s * 0.2, -0.035, 0.07], [s * 0.2, -0.035, 0.073], 0.023, m.n(9)); m.ink('#585f42'); for (const k of [-1, 1]) m.bar([s * 0.13 + k * 0.013, -0.03, -0.07], [s * 0.13 + k * 0.013, -0.03, 0.08], 0.012, 5); flash(m, s * 0.2, -0.035, 0.09, 0.09); m.ink('gun').bar([s * 0.06, -0.06, 0.1], [s * 0.11, -0.15, 0.11], 0.01, 5); m.ink('rubber').put(s * 0.12, -0.16, 0.11, () => m.rotateZ(PI / 2).put(0, -0.012, 0, () => m.cylinder(0.034, 0.034, 0.024, m.n(9)))); }
        m.ink('gun').slab(0, -0.1, 0.27, 0.04, 0.05, 0.05, { bevel: 0.01 }).bar([0, -0.085, 0.28], [0, -0.09, 0.44], 0.009, 5); m.ink('dark').ball(0, -0.015, 0.45, 0.028, 8); m.ink('rubber').put(0, 0.01, -0.6, () => m.bar([0, 0.03, 0], [0, -0.03, -0.01], 0.008, 4).ball(0, -0.04, -0.01, 0.018, 6));
      });
    }],
    balloon: [B.BALLOON, m => {
      const y = 1.06, r = 0.33, prof = []; for (let i = 0; i <= 12; i++) { const a = -PI / 2 + PI * i / 12; prof.push([cos(a) * r * (a < 0 ? 1 - 0.14 * sin(-a) * sin(-a) : 1), y + sin(a) * r * (a < 0 ? 1.32 : 1.04)]); } prof[0][0] = 0.06; prof[12][0] = 0.0001;
      const N = m.hi ? 24 : 12; m.ink('linen').loft(prof.map(([q, h]) => Array.from({ length: N }, (_, i) => { const a = i / N * TAU, p = 1 - 0.022 * (1 - abs(cos(a * 4))); return [cos(a) * q * p, h, sin(a) * q * p]; })), { crease: 60, paint: (j, i) => j === 6 ? 'A' : j === 0 ? 'A' : Math.floor(i / (N / 8)) % 2 ? 'M' : 'linen' });
      m.ink('rope'); for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; m.bar([cos(a) * 0.1, y - r * 1.2, sin(a) * 0.1], [cos(a) * 0.075, 0.5, sin(a) * 0.075], 0.004, 3); } m.ink('#b98b4e').put(0, 0.4, 0, () => { m.lathe([[0.07, 0], [0.085, 0.005], [0.095, 0.105], [0.08, 0.105], [0.075, 0.02], [0, 0.02]], m.n(12)); m.ink('M').lathe([[0.096, 0.09], [0.101, 0.1], [0.096, 0.112], [0.08, 0.108]], m.n(12)); }); m.ink('pale'); for (let i = 0; i < 4; i++) { const a = i * PI / 2 + 0.4; m.ball(cos(a) * 0.1, 0.43, sin(a) * 0.1, 0.02, 6, 1.3); }
      m.at(0.01, 0.34, 0.0, 0, 0.25, () => man(m, { ...CREW.blue(m), head: HAT.kepi('M', 'M.8'), left: { j: 0, e: [0.18, 0.72, 0.1], h: [0.06, 0.93, 0.2] }, right: { j: 0, e: [-0.18, 0.72, 0.1], h: [0.0, 0.93, 0.14], held: m => m.ink('brass').bar([0, 0, -0.02], [0, 0.02, 0.24], 0.022, 6, 0.032) } })); m.on(J.CLOTH, [0, 0.47, -0.095], undefined, () => m.put(0, 0.33, -0.1, () => { m.rotateY(PI / 2); m.ink('A').cloth(0.16, 0.08, 4, 1, { taper: 0.4 }); }));
      // the cart with the winch that holds it
      m.ink('rope').bar([0, 0.4, 0], [0, 0.17, -0.02], 0.006, 4); m.body(B.CART); m.ink('wood').slab(0, 0.09, -0.02, 0.2, 0.025, 0.36, { bevel: 0.006 }); m.ink('oak').put(-0.08, 0.16, -0.02, () => m.rotateZ(-PI / 2).cylinder(0.045, 0.045, 0.16, m.n(9))); m.ink('rope').put(-0.06, 0.16, -0.02, () => m.rotateZ(-PI / 2).cylinder(0.052, 0.052, 0.12, m.n(9))); m.ink('iron'); for (const s of [1, -1]) m.slab(s * 0.088, 0.11, -0.02, 0.014, 0.08, 0.06); m.ink('M').slab(0, 0.11, 0.13, 0.19, 0.06, 0.05, { bevel: 0.006 }); for (const s of [1, -1]) for (const z of [0.1, -0.14]) wheel(m, s * 0.115, 0.07, z, 0.07, 0.022, 'pale', 6, 'iron');
    }],
  };
  Object.assign(PART, AIR);

  // ---------- formations ----------
  const row = (part, spots, extra = {}) => spots.map(([x, z, p, rot], i) => ({ part: p || part, x, z, rot: rot || ((i * 37) % 7 - 3) * 0.035, scale: 1, phase: (i * 0.618) % 1, seed: 1 + i % 5, ...extra }));
  const FIVE = [[0, 0.24], [-0.32, 0.12], [0.32, 0.12], [-0.17, -0.2], [0.17, -0.2]], FOUR = [[-0.17, 0.2], [0.2, 0.16], [-0.24, -0.17], [0.14, -0.2]], SIX = [[-0.3, 0.17], [0, 0.22], [0.3, 0.17], [-0.3, -0.15], [0, -0.12], [0.3, -0.15]], THREE = [[0, 0.22], [-0.27, -0.1], [0.27, -0.12]];
  const with1 = (spots, i, part) => spots.map((s, k) => k === i ? [s[0], s[1], part] : s);
  const RIDERS = [[0.02, 0.24], [-0.33, -0.12], [0.34, -0.16]];
  const SQUAD = {
    builder: row('', [[-0.27, 0.1, 'builder.pick'], [0.03, -0.14, 'builder.hammer'], [0.28, 0.14, 'builder.shovel']]), scout: row('scout', [[-0.2, 0.05], [0.18, -0.16], [0.13, 0.22, 'scout.dog']]), ranger: row('ranger', THREE), specops: row('specops', THREE),
    warrior: row('warrior', FIVE), swordsman: row('swordsman', with1(FIVE, 4, 'swordsman.flag')), spearman: row('spearman', FIVE), pikeman: row('pikeman', SIX), pikeshot: row('pikeshot.pike', [[-0.3, 0.2, 'pikeshot.gun'], [0.02, 0.24, 'pikeshot.gun'], [0.33, 0.18, 'pikeshot.gun'], [-0.18, -0.15], [0.16, -0.17]]),
    slinger: row('slinger', FOUR), archer: row('archer', FIVE), crossbow: row('crossbow', FIVE), musketman: row('musketman', FIVE), rifleman: row('rifleman', with1(FIVE, 4, 'rifleman.flag')), infantry: row('infantry', FIVE),
    settler: [...row('settler.wagon', [[-0.06, -0.04]], { rot: 0.12 }), ...row('', [[-0.42, 0.22, 'settler.man'], [0.36, 0.26, 'settler.woman']])],
    chariot: row('chariot', [[0, -0.02]], { rot: 0.08 }), horseman: row('horseman', RIDERS), knight: row('knight', RIDERS), cavalry: row('cavalry', RIDERS),
    catapult: row('catapult', [[0, 0, '', 0.06], [-0.38, -0.12, 'catapult.crew', 0.7], [0.36, -0.3, 'catapult.load', -0.6]]), trebuchet: row('trebuchet', [[0, 0, '', 0.06], [-0.42, -0.05, 'trebuchet.crew', 0.8], [0.42, 0.14, 'trebuchet.crew', -0.7]]),
    cannon: row('cannon', [[0, 0.06, '', 0.05], [-0.34, 0.2, 'cannon.crew', 0.3], [0.32, -0.1, 'cannon.load', -0.5], [-0.3, -0.28, 'cannon.load', 0.4]]), fieldgun: row('fieldgun', [[0, 0.1, '', 0.05], [0.1, -0.2, 'fieldgun.aim', 0.1], [-0.32, -0.12, 'fieldgun.crew', 0.5], [0.38, -0.16, 'fieldgun.crew', -0.5]]),
    artillery: row('artillery', [[0, -0.04, '', 0.05], [-0.4, -0.16, 'artillery.crew', 0.5], [0.42, 0.06, 'artillery.chief', 0], [0.02, -0.38, 'artillery.crew', 0.2]]), machinegun: row('machinegun', [[0, 0.16, '', 0.04], [0.0, -0.06, 'machinegun.gunner', 0.04], [-0.26, 0.04, 'machinegun.loader', 0.4], [0.3, -0.14, 'machinegun.loader', -0.2]]),
    antitank: row('antitank', [[0.05, 0.04, '', 0.05], [0.0, -0.24, 'antitank.crew', 0.1], [0.34, -0.2, 'antitank.crew', -0.4], [-0.38, 0.06, 'antitank.tube', 0.05]]),
    landship: row('landship', [[0, 0]], { rot: 0.06 }), tank: row('tank', [[-0.27, 0.1], [0.27, -0.16]], { rot: 0.05 }), modernarmor: row('modernarmor', [[-0.27, 0.02], [0.28, -0.22]], { rot: 0.05 }),
    mechinf: row('mechinf.man', [[0.14, -0.14, 'mechinf.carrier', 0.05], [-0.36, 0.3], [-0.1, 0.42], [-0.44, -0.02]]), rocketart: row('rocketart', [[0, -0.02]], { rot: 0.06 }), deathrobot: row('deathrobot', [[0, 0]], { rot: 0.05 }),
    balloon: row('balloon', [[0, 0]]), helicopter: row('helicopter', [[-0.18, 0.2], [0.24, -0.22]], { rot: 0.05, scale: 0.86 }),
    biplane: row('biplane', [[-0.22, 0.2], [0.26, -0.22]], { rot: 0.05, scale: 0.86 }), fighter: row('fighter', [[-0.24, 0.2], [0.26, -0.22]], { rot: 0.05, scale: 0.86 }), jetfighter: row('jetfighter', [[-0.24, 0.22], [0.26, -0.24]], { rot: 0.05, scale: 0.86 }),
    bomber: row('bomber', [[0, 0]], { rot: 0.05 }), jetbomber: row('jetbomber', [[0, 0]], { rot: 0.05 }),
    ...Object.fromEntries(Object.keys(SHIPS).map(k => [k, row(k, [[0, 0]], { rot: 0.06, scale: k === 'battleship' ? 0.9 : k === 'frigate' ? 0.94 : 1 })])),
  };

  for (const t in SQUAD) if (!(t in SHIPS) && !(t in AIR) && SQUAD[t].length > 2) for (const f of SQUAD[t]) { f.x *= 1.2; f.z *= 1.2; }

  // ---------- the interface ----------
  const LONG = ['settler', 'builder', 'scout', 'ranger', 'specops', 'balloon', 'warrior', 'swordsman', 'musketman', 'rifleman', 'infantry', 'mechinf', 'spearman', 'pikeman', 'pikeshot', 'antitank', 'chariot', 'horseman', 'knight', 'cavalry', 'landship', 'tank', 'helicopter', 'modernarmor',
    'slinger', 'archer', 'crossbow', 'fieldgun', 'machinegun', 'catapult', 'trebuchet', 'cannon', 'artillery', 'rocketart', 'galley', 'caravel', 'ironclad', 'destroyer', 'submarine', 'quadrireme', 'frigate', 'battleship', 'missilecruiser', 'biplane', 'fighter', 'jetfighter', 'bomber', 'jetbomber', 'deathrobot'];
  const cache = new Map(), infos = {};
  function model(part, o = {}) {
    const lod = o.lod ? 1 : 0, seed = o.seed || 1, key = part + '|' + lod + '|' + seed;
    if (!cache.has(key)) { const d = PART[part]; if (!d) return null; const m = kit(seed, lod, d[0]); d[1](m); cache.set(key, m.finish(d[2])); }
    return cache.get(key);
  }
  const squad = type => SQUAD[type] || null;
  // attack, speed and stride, and the muzzle where it cannot be read from the model. speed = corner radii per second at which legs
  // and wheels fit the ground, stride = length of one cycle of steps.
  const WALK = [0.75, 0.52], RIDE = [1.5, 0.75], ROLL = [0.9, 0.5], SAIL = [0.8, 0.9], FLY = [2.4, 1];
  const INFO = {
    settler: ['melee', [0.5, 0.57]], builder: ['melee', WALK], scout: ['melee', WALK], ranger: ['bullets', WALK], specops: ['bullets', [0.9, 0.63]], balloon: ['bullets', ROLL, [0, 0.5, 0.15]],
    warrior: ['melee', WALK], swordsman: ['melee', WALK], musketman: ['ball', WALK], rifleman: ['bullets', WALK], infantry: ['bullets', WALK], mechinf: ['bullets', ROLL],
    spearman: ['melee', WALK], pikeman: ['melee', WALK], pikeshot: ['ball', WALK], antitank: ['shell', ROLL], chariot: ['arrow', RIDE], horseman: ['melee', RIDE], knight: ['melee', RIDE], cavalry: ['melee', RIDE],
    landship: ['shell', ROLL], tank: ['shell', [1.1, 0.5]], helicopter: ['rocket', FLY], modernarmor: ['shell', [1.3, 0.5]],
    slinger: ['ball', WALK], archer: ['arrow', WALK], crossbow: ['arrow', WALK], fieldgun: ['shell', ROLL], machinegun: ['bullets', ROLL],
    catapult: ['ball', ROLL, [0, 0.85, -0.05]], trebuchet: ['ball', ROLL, [0, 1.55, 0.2]], cannon: ['ball', ROLL], artillery: ['shell', ROLL], rocketart: ['rocket', [1.1, 0.5]],
    galley: ['melee', SAIL], caravel: ['ball', SAIL], ironclad: ['shell', SAIL], destroyer: ['shell', [1.1, 1]], submarine: ['shell', [0.9, 1], [0, 0.02, 0.76]], quadrireme: ['arrow', SAIL, [0.02, 0.5, 0.4]], frigate: ['ball', SAIL], battleship: ['shell', [0.9, 1]], missilecruiser: ['rocket', [1.1, 1], [0, 0.3, 0.39]],
    biplane: ['bullets', FLY], fighter: ['bullets', FLY], jetfighter: ['rocket', [3.6, 1]], bomber: ['bomb', FLY, [0, 0.62, 0.1]], jetbomber: ['bomb', [3.2, 1], [0, 0.68, 0]], deathrobot: ['rocket', [0.55, 0.82]],
    'boat.old': ['melee', SAIL], 'boat.new': ['melee', SAIL],
  };
  // The first flash, else the first arrow or stone, of the squad in the firing pose; for melee a point in front of the chest.
  function muzzle(type) {
    for (const want of [[J.FLASH, J.UP_FLASH, J.LOW_FLASH], [J.LOADED, J.LOW_LOADED, J.SLING_LOADED]]) for (const f of squad(type)) {
      const g = model(f.part, { lod: 1, seed: f.seed });
      for (let i = 0; i < g.pos.length / 3; i++) {
        const j = Math.floor(g.piv[i * 4 + 3] / 4096) % 64; if (!want.includes(j)) continue;
        let p = [g.piv[i * 4], g.piv[i * 4 + 1], g.piv[i * 4 + 2]];
        if (j > 31) { const y = g.pos[i * 3 + 1] - p[1], z = g.pos[i * 3 + 2] - p[2], up = j === J.UP_FLASH, a = up ? 0.92 : j === J.SLING_LOADED ? 0 : -0.34; p = [g.pos[i * 3], p[1] + y * cos(a) - z * sin(a) + (up ? 0.085 : 0.045), p[2] + y * sin(a) + z * cos(a) + (up ? 0.065 : 0.02)]; }
        const c = cos(f.rot) * f.scale, s = sin(f.rot) * f.scale; return [p[0] * c + p[2] * s + f.x, p[1] * f.scale, p[2] * c - p[0] * s + f.z];
      }
    }
    return [0, 0.3, 0.5];
  }
  const MODERN = ['rifleman', 'infantry', 'mechinf', 'antitank', 'specops', 'ranger', 'balloon', 'cavalry', 'landship', 'tank', 'modernarmor', 'helicopter', 'fieldgun', 'machinegun', 'artillery', 'rocketart', 'deathrobot'];
  function info(type) {
    if (infos[type]) return infos[type];
    const d = INFO[type]; if (!d) return null;
    let height = 0; for (const f of squad(type)) { const p = model(f.part, { lod: 1, seed: f.seed }).pos; for (let i = 1; i < p.length; i += 3) if (p[i] * f.scale > height) height = p[i] * f.scale; }
    const altitude = type in AIR ? type === 'helicopter' ? HALT : type === 'balloon' ? 0 : ALT : 0, melee = d[0] === 'melee';
    return infos[type] = { speed: d[1][0], stride: d[1][1], attack: d[0], hit: melee ? 0.44 : 0.32, ms: melee ? 1000 : d[0] === 'bullets' ? 900 : 1300, muzzle: d[2] || (melee ? [0, type in SHIPS ? 0.1 : 0.32, 0.55] : muzzle(type)), height, hovers: type in AIR, altitude, domain: type in SHIPS ? 'sea' : altitude && type !== 'helicopter' ? 'air' : 'land' };
  }
  const afloat = type => type in SHIPS || altitudeOf(type) ? null : MODERN.includes(type) ? 'boat.new' : 'boat.old', altitudeOf = type => info(type) ? info(type).altitude : 0;

  GL.units = { MOTION_GLSL, MOTION, J, B, types: LONG, model, squad, info, afloat, modern: type => MODERN.includes(type), knows: type => type in infos || !INFO[type], learn(type, i) { if (i) infos[type] = i; } }; // learn: an info that a worker found out
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
