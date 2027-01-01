// The 3D renderer for computers: same interface as FT.render (render.js), see SPEC-3D.md.
//
//   FT.render3d.create(canvas, { onSlow, onLost, tier }) → { setView, draw, camera, playEvents, skip, tileAt, toScreen, playing, destroy } and more: pause(on), info, ctx
//
// HOW IT IS PUT TOGETHER (for everybody who adds something)
//   core.js     g       GL helpers, mesh builder, g.batch (moving copies of a model), g.scatter (standing things per tile)
//   terrain.js  world   ground, water, the paper map over unknown land, fog of war, borders and highlights, plants, shadow map, world.height(x, z), world.things
//   render3d.js ctx     camera, view, time, turn animation. Everything else is a LAYER (gl/scene.js: cities, things and units; gl/fx.js: effects; gl/overlay.js: 2D signs):
//
//   FT.gl.layers.push(ctx => layer)     register before create(); layers are made once per renderer, in order of registration
//   layer = {                           every part is optional
//     view(v)          the game changed: v = { state, seen, vis, me, colors, view (the raw setView object), playing }
//     update(f)        before drawing, every frame: move things, fill batches. Return true while something still moves by itself.
//     shadow(f)        draw casters into the shadow map (programs: world.model.shadow, or the shadow half of GL.modelProgram)
//     opaque(f)        draw solid things into the HDR scene (world.model.main)
//     clear(f)         draw see-through things: after water, before the paper map (smoke, sparks; additive or blended; depth test on, depth write off)
//     overlay(c, f)    2D drawing on the #map canvas in CSS pixels, above everything
//     event(e, at, ms) during a turn: event e starts now (only events this player may see); at = { x, z } of its place, ms = length of its step
//     prepare()        every frame while nothing can be drawn yet: get ready what takes long
//     skip()           the turn was skipped: forget what is still in the air
//     free()           give back what was made without g
//   }
//   ctx = { g, world, camera, q (quality of this tier), colors, view, anim, layers, project(x, y, z) → { x, y, s } (CSS px and px per unit), people(t) }
//   ctx.people(t) → units as they stand or move right now: [{ u, x, z, yaw?, moving, far, alpha, hit, strike, blow }] already without everything that must stay hidden.
//   ctx.crowd = the same list for this frame.  ctx.poses, ctx.pop, ctx.plain: see gl/scene.js and gl/overlay.js.  ctx.width, ctx.height (CSS px), ctx.tilt (camera angle)
//   ctx.repaint()  the 2D overlay is only drawn again when the camera moved, the view changed or a turn plays: call this (in update) while yours moves.
//   ctx.draw()     asks for a frame.
//   ctx.signAt(x, y) → the tile whose badge or name plate is drawn at this place (CSS px), or -1. The mouse asks it before the ground.
//   f   = { time, dt, vp, view, invVP, eye, focus, dist, zoom 0 near … 1 far, focal, width, height (GL pixels), ratio (GL px per CSS px), calm, playing, moved (the camera) }
//
//   POST: FT.gl.post = { create(ctx) → { run(f, scene), free() } }. scene = { color: [HDR texture, linear light], depth: depth24 texture, w, h }, already
//   resolved; draw to the default framebuffer (gl.bindFramebuffer(FRAMEBUFFER, null), f.width x f.height). GLSL "#include <frame>" has uInvVP to get
//   positions back from depth (normals: cross(dFdx, dFdy) of them). Without FT.gl.post a plain tone mapping runs (TONE below).
//   FX: a normal layer. FT.gl.fx = { create(ctx) → layer } is picked up by itself. The scene (js/gl/scene.js) knows who fires, from where and when, so it
//   calls the effects; layer.event() is not needed for these, or everything would be drawn twice:
//     layer.emit(kind, x, y, z, opts) → true when it draws that kind (false or undefined: the scene shows something plain on the overlay instead)
//       one-off kinds, opts.delay = ms until it starts, opts.size = 1 for a man, 2 for a tank, 3 for a city; y = world height:
//       'muzzle' { yaw, attack }   smoke and light at a gun or bow that fires now       'shot' { to: [x, y, z], ms, attack }   flies there in ms; attack =
//       'arrow'|'ball'|'bullets'|'shell'|'rocket'|'bomb'        'hit' { attack, yaw }   sparks, dust or blood-free splinters where a blow or shot lands
//       'dust' { yaw } feet, hooves, wheels   'wake' { yaw } ships   'splash'   'death' { type }   'blast' something big breaks   'build' dust and sparkle when
//       something new stands   'ring' { color: '#hex' } a circle that runs over the ground   'gold' a glint when something is won   'launch' { ms } a rocket leaves
//     layer.sources(list)          optional: everything that smokes or burns all the time, called when the list changes:
//       [{ kind: 'smoke'|'fire'|'steam'|'burn', x, y, z, size, tile, seen }]   size 1 = chimney of a house; seen = in sight now (not: cold and grey); 'burn' = a badly damaged city
//     In other layers: ctx.emit(kind, x, y, z, opts), always there, also without effects.
//   SHARED TEXTURES and uniforms in any shader: "#include <world>" (see core.js, GLSL.world): sunShadow, cloudShade, seenAt, shade, veil, groundY.
//   Draw order: shadow map, plants and things, opaque layers, ground (after them, so that hidden ground costs nothing), water, clear layers, the paper map (world.clouds), post, overlay.
//   Before "opaque" the depth test is on, blending off. Every pass sets the state it needs itself: the one before it may have been skipped.
//   While nothing moves the shadow map is only drawn every third frame: return true from update(f) when your casters move.
//   New models cost time: build a few per frame (see "todo" in scene.js), never all of them in view(v).
//   Nothing may be drawn on tiles that are not in v.seen; units only when ctx.people gives them.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  GL.layers = GL.layers || [];
  const Q3 = Math.sqrt(3), TAU = Math.PI * 2, GROUND = 0.1, FOV = 26 * Math.PI / 180, TAN = Math.tan(FOV / 2), MAX_R = 185;
  const CREAM = '#fff6df';
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t, now = () => performance.now();
  const ease = t => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  const calm = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const clone = o => JSON.parse(JSON.stringify(o));
  const none = a => Array.isArray(a) && !a.length, same = (a, b) => Object.keys({ ...a, ...b }).every(k => a[k] === b[k] || (none(a[k]) && none(b[k])));
  const listOf = v => !v ? [] : Array.isArray(v) ? v.map(Number) : v instanceof Set ? [...v] : Object.keys(v).map(Number);

  // What each tier costs. scale = inner resolution against the screen (at most maxPixels), near = pixels per hex radius from which on things get their full models, the rest goes to terrain.create.
  const TIERS = [
    { tier: 0, scale: 0.62, maxPixels: 1.1e6, samples: 0, shadow: 1024, taps: 4, pixels: 24, octaves: 4, density: 0.72, mesh: 0, aniso: 2, near: 150 },
    { tier: 1, scale: 0.8, maxPixels: 2.2e6, samples: 2, shadow: 2048, taps: 4, pixels: 32, octaves: 4, density: 0.85, mesh: 1, aniso: 4, near: 110 },
    { tier: 2, scale: 1, maxPixels: 4.2e6, samples: 4, shadow: 2048, taps: 8, pixels: 48, octaves: 5, density: 1, mesh: 1, aniso: 8, near: 76 },
    { tier: 3, scale: 1, maxPixels: 5.6e6, samples: 4, shadow: 4096, taps: 12, pixels: 60, octaves: 6, density: 1.25, mesh: 2, aniso: 8, near: 62 },
  ];
  // Careful: graphics built into a processor start low (Safari only says "Apple GPU"), and tune() lowers the picture further when it is still too much.
  const firstTier = name => /RTX|Radeon RX [6-9]\d{3}|Arc.* (A7|B[5-9])|M\d+ (Max|Ultra)/i.test(name) ? 3 : /GTX|Radeon RX|Arc.* A\d|M\d+ Pro/i.test(name) ? 2 : /U?HD Graphics|Mali|Adreno|PowerVR/i.test(name) ? 0 : 1;
  const LEVEL = 'ft40.gfx.level'; // how far down this graphics card had to go the last time: [name, level]
  const lastLevel = name => { try { const v = JSON.parse(root.localStorage.getItem(LEVEL)); return v && v[0] === name ? clamp(v[1] | 0, 0, 3) : 0; } catch (e) { return 0; } }, keepLevel = (name, n) => { try { root.localStorage.setItem(LEVEL, JSON.stringify([name, n])); } catch (e) { /* blocked or full */ } };

  const TONE = `in vec2 vUv; out vec4 o; uniform sampler2D uScene;
vec3 film(vec3 c) { // AgX: bright colours fade to white instead of turning neon; then a little more contrast and colour
  c = mat3(.842479, .0423282, .0423757, .0784336, .8784686, .0784336, .0792237, .0791661, .879143) * c; c = clamp((log2(max(c, 1e-7)) + 12.47393) / 16.5, 0., 1.); vec3 a = c * c, b = a * a;
  c = 15.5 * b * a - 40.14 * b * c + 31.96 * b - 6.868 * a * c + .4298 * a + .1191 * c - .00232; c = pow(max(c, 0.), vec3(1.32)); c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.42);
  return clamp(mat3(1.196879, -.0528969, -.0529716, -.0980209, 1.1519031, -.0980435, -.0990297, -.0989612, 1.1510737) * c, 0., 1.);
}
void main() { vec3 c = film(texture(uScene, vUv).rgb * .95); vec2 q = vUv - .5; c *= 1. - dot(q, q) * .28; o = vec4(c, 1.); }`;

  // ---------- camera: looks at a point of the ground; near = flat angle, far = steep ----------
  function makeCamera(canvas, getWorld, changed, signAt) {
    const { M4, V } = GL; let vw = 1, vh = 1, insets = { top: 0, right: 0, bottom: 0, left: 0 }, map = { x0: 0, z0: 0, x1: 1, z1: 1 };
    const s = { x: 0, z: 0, r: 0 }; let goal = 0, hold = null, glide = null, mouse = null;
    const view = M4.create(), proj = M4.create(), vp = M4.create(), inv = M4.create(), c = { vp, view, invVP: inv, eye: [0, 0, 0], focus: [0, 0, 0], dist: 1, zoom: 0, focal: 1, corners: [[0, 0], [0, 0], [0, 0], [0, 0]] };
    let right = [1, 0, 0], up = [0, 1, 0], fwd = [0, 0, -1], ox = 0, oy = 0, dirty = true;
    const areaW = () => Math.max(60, vw - insets.left - insets.right), areaH = () => Math.max(60, vh - insets.top - insets.bottom), midX = () => insets.left + areaW() / 2, midY = () => insets.top + areaH() / 2;
    const fitR = () => Math.min(areaW() / (map.x1 - map.x0 + 2.6), areaH() / ((map.z1 - map.z0) * 0.9 + 2.6)) * 0.94, minR = () => Math.min(fitR(), 30);
    const far = r => 1 - clamp(Math.log(r / 26) / Math.log(135 / 26), 0, 1); // 0 near, 1 far
    const angle = r => lerp(40, 64, Math.pow(far(r), 0.8)) * Math.PI / 180;
    function limit() { s.r = clamp(s.r, minR(), MAX_R); const hw = areaW() / 2 / s.r, hh = areaH() / 2 / s.r, lim = (v, a, b, h) => { const k = Math.min(h * 0.55, (b - a) / 2); return clamp(v, a + k, b - k); }; s.x = lim(s.x, map.x0, map.x1, hw); s.z = lim(s.z, map.z0, map.z1, hh); }
    function build() {
      if (!dirty) return c; dirty = false; const a = angle(s.r), focal = vh / 2 / TAN, d = focal / s.r, e = c.eye; c.focal = focal; c.dist = d; c.zoom = far(s.r); c.focus = [s.x, GROUND, s.z];
      e[0] = s.x; e[1] = GROUND + Math.sin(a) * d; e[2] = s.z + Math.cos(a) * d; M4.lookAt(view, e, c.focus, [0, 1, 0]); right = [view[0], view[4], view[8]]; up = [view[1], view[5], view[9]]; fwd = [-view[2], -view[6], -view[10]];
      M4.perspective(proj, FOV, vw / vh, d * 0.3, d * 5 + 30); ox = midX() / vw * 2 - 1; oy = 1 - midY() / vh * 2; proj[8] = -ox; proj[9] = -oy; M4.mul(vp, proj, view); M4.invert(inv, vp);
      const A = getWorld() && getWorld().area; [[0, 0], [vw, 0], [vw, vh], [0, vh]].forEach(([x, y], i) => { const p = plane(x, y, 0, true); c.corners[i][0] = A ? clamp(p[0], A.x + 2, A.x + A.w - 2) : p[0]; c.corners[i][1] = A ? clamp(p[1], A.z + 2, A.z + A.d - 2) : p[1]; });
      return c;
    }
    const ray = (x, y) => { const a = (x / vw * 2 - 1 - ox) * TAN * vw / vh, b = (1 - y / vh * 2 - oy) * TAN; return V.norm([fwd[0] + right[0] * a + up[0] * b, fwd[1] + right[1] * a + up[1] * b, fwd[2] + right[2] * a + up[2] * b]); };
    function plane(x, y, h, raw) { if (!raw) build(); const d = ray(x, y), t = (h - c.eye[1]) / Math.min(d[1], -0.02); return [c.eye[0] + d[0] * t, c.eye[2] + d[2] * t]; }
    const surface = (x, z) => { const w = getWorld(); return w ? Math.max(0, w.height(x, z)) : 0; };
    function pick(x, y) { // the first ground the ray meets → [x, y, z]
      build(); const d = ray(x, y), e = c.eye; if (d[1] > -0.02) return null; let t = (2.3 - e[1]) / d[1], last = t; const end = (-0.02 - e[1]) / d[1];
      for (; t < end; t += 0.05) { if (e[1] + d[1] * t <= surface(e[0] + d[0] * t, e[2] + d[2] * t)) break; last = t; }
      let a = last, b = Math.min(t, end); for (let i = 0; i < 7; i++) { const m = (a + b) / 2; if (e[1] + d[1] * m <= surface(e[0] + d[0] * m, e[2] + d[2] * m)) b = m; else a = m; }
      return [e[0] + d[0] * b, e[1] + d[1] * b, e[2] + d[2] * b];
    }
    function anchor(x, y, p) { dirty = true; limit(); const q = plane(x, y, p[1]); s.x += p[0] - q[0]; s.z += p[2] - q[1]; limit(); dirty = true; } // puts ground point p under the pixel again
    const box = () => canvas.getBoundingClientRect(), stop = () => { glide = null; }, settle = () => { if (goal && s.r !== goal) { s.r = goal; if (hold) anchor(hold.x, hold.y, hold.p); } hold = null; dirty = true; };
    const project = (x, y, z, o = {}) => { build(); const q = M4.apply(vp, x, y, z); o.x = (q[0] + 1) / 2 * vw; o.y = (1 - q[1]) / 2 * vh; o.s = c.focal / q[3]; o.behind = q[3] <= 0; return o; };
    const center = i => { const w = getWorld(); return w && w.center[i] || FT.hex.center(i); };
    const api = {
      pan(dx, dy) { stop(); settle(); const m = mouse || [midX(), midY()], p = pick(m[0] - dx, m[1] - dy), h = p ? p[1] : GROUND, a = plane(m[0] - dx, m[1] - dy, h), b = plane(m[0], m[1], h); s.x += a[0] - b[0]; s.z += a[1] - b[1]; limit(); dirty = true; changed(); },
      zoomAt(x, y, factor) {
        stop(); const b = box(), px = x - b.left, py = y - b.top; if (!hold || Math.hypot(hold.x - px, hold.y - py) > 3) { const p = pick(px, py) || [s.x, GROUND, s.z]; hold = { x: px, y: py, p }; }
        goal = clamp((goal || s.r) * factor, minR(), MAX_R); if (calm()) settle(); changed();
      },
      centerOn(tile, animate) { measure(); const p = center(tile); if (!p) return; settle(); if (animate && !calm()) glide = { x0: s.x, z0: s.z, x1: p.x, z1: p.y, t0: now(), ms: 420 }; else { glide = null; s.x = p.x; s.z = p.y; } limit(); dirty = true; changed(); },
      fit() { measure(); glide = hold = null; s.r = goal = fitR(); s.x = (map.x0 + map.x1) / 2; s.z = (map.z0 + map.z1) / 2 + 0.3; limit(); dirty = true; changed(); },
      setInsets(v) {
        const n = { top: v.top || 0, right: v.right || 0, bottom: v.bottom || 0, left: v.left || 0 }; if (['top', 'right', 'bottom', 'left'].every(k => n[k] === insets[k])) return;
        const x = vw / 2, y = vh / 2, p = s.r ? plane(x, y, GROUND) : null; insets = n; if (p) anchor(x, y, [p[0], GROUND, p[1]]); dirty = true; changed(); // the map stays still under the panels
      },
      tileAt(x, y) { const b = box(), sign = signAt(x - b.left, y - b.top); if (sign >= 0) return sign; const p = pick(x - b.left, y - b.top); return p ? FT.hex.fromPoint(p[0], p[2]) : -1; },
      toScreen(tile) { const b = box(), p = center(tile), w = getWorld(), o = project(p.x, w && w.known(tile) ? surface(p.x, p.y) : GROUND, p.y); return { x: b.left + o.x, y: b.top + o.y, r: o.s }; },
      get zoom() { return goal || s.r; },
    };
    function measure() { const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1; if (w === vw && h === vh) return false; vw = w; vh = h; if (!s.r) s.r = goal = clamp(Math.min(vw, vh) / 11, 40, 84); limit(); goal = clamp(goal, minR(), MAX_R); dirty = true; return true; }
    return {
      api, build, project, pick, measure, get tilt() { return angle(s.r || 60); }, get width() { return vw; }, get height() { return vh; }, point(x, y) { const b = box(); mouse = [x - b.left, y - b.top]; },
      setMap(W, H) { const m = { x0: -Q3 / 2, z0: -1, x1: Q3 * (W - 0.5) + Q3 / 2, z1: 1.5 * (H - 1) + 1 }; if (m.x1 === map.x1 && m.z1 === map.z1) return; map = m; if (s.r) { limit(); goal = clamp(goal, minR(), MAX_R); } dirty = true; },
      step(t, dt) { // → still moving
        let moves = false;
        if (glide) { const p = clamp((t - glide.t0) / glide.ms, 0, 1), e = 1 - Math.pow(1 - p, 3); s.x = lerp(glide.x0, glide.x1, e); s.z = lerp(glide.z0, glide.z1, e); limit(); dirty = true; moves = true; if (p === 1) glide = null; }
        if (goal && s.r !== goal) { const k = 1 - Math.exp(-dt * 17), n = Math.exp(lerp(Math.log(s.r), Math.log(goal), k)); s.r = Math.abs(n / goal - 1) < 0.002 ? goal : n; if (hold) anchor(hold.x, hold.y, hold.p); dirty = true; moves = true; if (s.r === goal) hold = null; }
        return moves;
      },
    };
  }

  // ---------- a turn as a film: who is where at which moment (the same order and timing as the 2D map) ----------
  const visibleFor = (s, me) => FT.rules && FT.rules.visible && me != null ? Array.from(FT.rules.visible(s, me)) : s.tiles.map(() => 1);
  function seenOf(state, me, vis) { const ex = me != null && state.players[me] ? state.players[me].explored : null; return state.tiles.map((_, i) => vis[i] || !ex || ex[i] ? 1 : 0); }
  const SHOWN = { move: 1, melee: 1, clash: 1, shot: 1, die: 1, capture: 1, found: 1, hut: 1, built: 1, bought: 1, wonder: 1, grow: 1, disband: 1, improve: 1, pillage: 1, district: 1, camp: 1, project: 1, suzerain: 1, raid: 1 };
  // say(e, place, ms) for every event the player may see (FT.render.witness), pop(…) for the numbers.
  function makeFilm(events, me, { prevState, nextState, ms }, say, pop) {
    const C = i => FT.hex.center(i), seenBy = FT.render.witness(events, me, prevState, nextState), steps = new Map(), at = i => { const c = C(i); return { x: c.x, z: c.y }; };
    for (const e of events) if (SHOWN[e.k]) { if (!steps.has(e.step)) steps.set(e.step, []); steps.get(e.step).push(e); }
    const phases = [...steps.keys()].sort((a, b) => a - b).map(k => { const list = steps.get(k), shown = list.filter(seenBy), fight = shown.some(e => e.k === 'melee' || e.k === 'clash' || e.k === 'shot'); return { list, fight, ms: !shown.length ? 0 : fight ? 440 : shown.some(e => e.k === 'move') ? 210 : 260 }; });
    const total = phases.reduce((a, p) => a + p.ms, 0), squeeze = total > ms ? ms / total : 1; if (!total || !ms) return null;
    const vis = visibleFor(prevState, me), was = FT.render.known(prevState, me, vis), each = o => { const out = {}; for (const k in o) out[k] = { ...o[k] }; return out; }, state = { ...prevState, tiles: was.tiles.map(t => ({ ...t })), units: each(prevState.units), cities: each(was.cities), players: prevState.players.map(p => ({ ...p })) }; // a full copy of a late game takes 15 ms; below only whole fields are replaced
    const seen = seenOf(prevState, me, vis), people = new Map();
    for (const u of Object.values(state.units)) people.set(u.id, { u, at: u.at, ...at(u.at), yaw: undefined, show: me == null || u.owner === me || !!vis[u.at] });
    let index = -1, start = now(), cur = null; const film = { state, vis, seen, changed: true, people: peopleAt, step, folk: people, get fighting() { return !!cur && cur.fight; } };
    const reveal = (i, sight) => { const fresh = FT.hex.within(i, sight).filter(j => !vis[j]); if (!fresh.length) return; FT.render.uncover(state, prevState, fresh); for (const j of fresh) vis[j] = seen[j] = 1; film.changed = true; }, look = (m, x, z) => { if (Math.hypot(x - m.x, z - m.z) > 0.01) m.yaw = Math.atan2(x - m.x, z - m.z); };
    const hurt = (who, city, dmg, x, z, p) => { if (!dmg) return; const mine = who ? who.u.owner === me : city && city.owner === me; const spot = Math.round(x * 50) + ',' + Math.round(z * 50), n = cur.piles.get(spot) || 0; cur.piles.set(spot, n + 1); pop({ k: 'num', text: '-' + dmg, x, y: 0.3, z, shift: n, low: !who, t0: start + p * cur.dur, ms: 950, color: mine ? '#ffd9cf' : '#fff6e0', edge: mine ? '#a11b12' : '#3a2415' }); cur.hits.push({ who, city, dmg, p }); };
    function enter(t) {
      index++; cur = phases[index]; start = t; if (!cur) return false; cur.dur = cur.ms * squeeze; cur.moves = []; cur.lunges = []; cur.dying = []; cur.hits = []; cur.taken = []; cur.piles = new Map();
      for (const e of cur.list) {
        const ok = seenBy(e), a = people.get(e.a), b = people.get(e.b), m = people.get(e.unit), tile = e.at != null ? e.at : e.to != null ? e.to : e.city != null && state.cities[e.city] ? state.cities[e.city].at : null;
        if (e.k === 'move' && m) {
          const to = at(e.to), late = cur.list.some(o => (o.k === 'melee' && (o.a === e.unit || o.at === e.to)) || (o.k === 'clash' && (o.a === e.unit || o.b === e.unit))); if (ok) { m.show = true; look(m, to.x, to.z); } else if (m.u.owner !== me) m.show = false;
          cur.moves.push({ m, x0: m.x, z0: m.z, x1: to.x, z1: to.z, to: e.to, from: late && ok ? 0.55 : 0 });
        } else if (e.k === 'disband') { if (m) cur.dying.push({ m, from: 0, soft: true }); }
        else if (!ok) { if (e.k === 'die' && m) cur.dying.push({ m, from: 0.6 }); else if (e.k === 'capture') cur.taken.push({ city: state.cities[e.city], to: e.to }); }
        else if (e.k === 'melee' && a) {
          const to = at(e.at), city = e.city != null && typeof e.city !== 'boolean' ? state.cities[e.city] : b ? null : Object.values(state.cities).find(c => c.at === e.at); a.show = true; look(a, to.x, to.z); cur.lunges.push({ m: a, dx: (to.x - a.x) * 0.36, dz: (to.z - a.z) * 0.36, blow: 0.42 });
          if (b) { b.show = true; if (!city) { look(b, a.x, a.z); cur.lunges.push({ m: b, dx: (a.x - to.x) * 0.1, dz: (a.z - to.z) * 0.1, blow: 0.46 }); } } hurt(a, null, e.dmgA, a.x, a.z, 0.42); hurt(city ? null : b, city, e.dmgB, to.x, to.z, 0.42);
        } else if (e.k === 'clash' && a && b) { a.show = b.show = true; for (const [p, o] of [[a, b], [b, a]]) { look(p, o.x, o.z); cur.lunges.push({ m: p, dx: (o.x - p.x) * 0.3, dz: (o.z - p.z) * 0.3, blow: 0.42 }); } hurt(a, null, e.dmgA, a.x, a.z, 0.42); hurt(b, null, e.dmgB, b.x, b.z, 0.42); }
        else if (e.k === 'shot') { const to = at(e.to), city = e.target === 'city' ? state.cities[e.id] : null; const plane = m && FT.DATA.UNITS[m.u.type].domain === 'air'; if (m) { look(m, to.x, to.z); if (plane) { m.show = true; cur.lunges.push({ m, dx: (to.x - m.x) * 0.86, dz: (to.z - m.z) * 0.86, blow: 0.4, far: true }); } else cur.lunges.push({ m, dx: 0, dz: 0, blow: 0.2 }); if (e.back) hurt(m, null, e.back, m.x, m.z, 0.7); } hurt(city ? null : people.get(e.id), city, e.dmg, to.x, to.z, 0.62); }
        else if (e.k === 'die') { if (m) cur.dying.push({ m, from: cur.fight ? 0.6 : 0 }); }
        else if (e.k === 'capture') cur.taken.push({ city: state.cities[e.city], to: e.to });
        else if (e.k === 'found') { const c = nextState.cities[e.city]; if (c) { state.cities[c.id] = clone(c); film.changed = true; } for (const p of people.values()) if (p.at === e.at && p.u.type === 'settler') p.gone = true; }
        else if (e.k === 'hut') { state.tiles[e.at].hut = null; film.changed = true; }
        else if (e.k === 'improve' || e.k === 'pillage' || e.k === 'district' || e.k === 'camp') { const t = state.tiles[e.at], n = nextState.tiles[e.at]; if (e.k === 'improve') t.imp = e.imp; else if (e.k === 'pillage') t.imp = null; else if (e.k === 'camp') t.camp = e.p == null; else { t.d = e.id; t.imp = null; t.f = n.f; t.owner = n.owner; } film.changed = true; }
        else if (e.k === 'wonder' || e.k === 'built') { const c = state.cities[e.city], n = nextState.cities[e.city]; if (c && n && c.owner === n.owner) { c.buildings = n.buildings.slice(); if (n.wonders) c.wonders = n.wonders.slice(); else if (e.k === 'wonder') state.players[e.p].wonders = nextState.players[e.p].wonders.slice(); film.changed = true; } }
        else if (e.k === 'grow') { const c = state.cities[e.city]; if (c) { c.pop = e.pop; film.changed = true; } }
        if (ok) say(e, tile != null ? at(tile) : m ? { x: m.x, z: m.z } : null, cur.dur); // a unit that is disbanded: where it stands
      }
      return true;
    }
    const strike = h => { if (h.done) return; h.done = true; const o = h.who ? h.who.u : h.city; if (o) o.hp = Math.max(0, o.hp - h.dmg); };
    const take = e => { if (e.done || !e.city) return; e.done = true; e.city.owner = e.to; e.city.hp = FT.DATA.CITY.captureSetsHp; if (e.city.minor) e.city.minor = null; film.changed = true; };
    function commit() {
      if (!cur) return; cur.hits.forEach(strike); cur.taken.forEach(take);
      for (const m of cur.moves) { m.m.x = m.x1; m.m.z = m.z1; m.m.at = m.m.u.at = m.to; if (m.m.u.owner === me) reveal(m.to, FT.DATA.UNITS[m.m.u.type].sight); } for (const d of cur.dying) d.m.gone = true;
    }
    function step(t) { while (!cur || t >= start + cur.dur) { const next = cur ? start + cur.dur : t; commit(); if (!enter(next)) return false; } return true; }
    function peopleAt(t) {
      const p = cur && cur.dur ? clamp((t - start) / cur.dur, 0, 1) : 1, more = new Map();
      if (cur) {
        for (const h of cur.hits) if (p >= h.p) { strike(h); if (h.who) more.set(h.who, { hit: clamp(1 - (p - h.p) * 4, 0, 1) }); } if (p >= 0.6) cur.taken.forEach(take);
        for (const l of cur.lunges) { const k = p < 0.4 ? ease(p / 0.4) : p < 0.8 ? 1 - ease((p - 0.4) / 0.4) : 0; more.set(l.m, { ...more.get(l.m), x: l.m.x + l.dx * k, z: l.m.z + l.dz * k, strike: p, blow: l.blow, far: !!l.far && k > 0, ...(l.far && p > 0.5 && l.m.yaw !== undefined ? { yaw: l.m.yaw + Math.PI } : null) }); // a plane turns round and flies home
        }
        for (const m of cur.moves) if (p >= m.from) { const k = ease((p - m.from) / (1 - m.from || 1)); more.set(m.m, { ...more.get(m.m), x: lerp(m.x0, m.x1, k), z: lerp(m.z0, m.z1, k), moving: true }); }
        for (const d of cur.dying) if (p >= d.from) more.set(d.m, { ...more.get(d.m), alpha: Math.min(0.999, 1 - (p - d.from) / (1 - d.from || 1)), soft: d.soft });
      }
      const out = []; for (const m of people.values()) if (m.show && !m.gone) out.push({ u: m.u, x: m.x, z: m.z, yaw: m.yaw, moving: false, far: false, alpha: 1, hit: 0, strike: 0, ...more.get(m) }); return out;
    }
    return film;
  }

  // ---------- the renderer ----------
  function create(canvas, opts = {}) {
    const pen = canvas.getContext('2d'); let dead = false, paused = false, repaint = true, sight = null, raf = 0, ctx = null, view = null, film = null, done = null, last = 0, lastDraw = 0, scene = null, clean = null, dirtyView = true, onscreen = null;
    const glass = document.createElement('canvas'); glass.className = 'map3d'; glass.setAttribute('aria-hidden', 'true'); glass.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;pointer-events:none;background:#4a2f1c;opacity:0;transition:opacity .35s';
    canvas.parentNode.insertBefore(glass, canvas);
    const cam = makeCamera(canvas, () => ctx && ctx.world.area ? ctx.world : null, () => { touched = now(); busy = touched + 250; draw(); }, (x, y) => ctx ? ctx.signAt(x, y) : -1);
    let busy = 0, touched = now(), t0 = now(), meter = null, slow = { ms: 0, since: 0, calmSince: 0, bad: 0, away: [], done: 0, tries: 0, raised: 0, was: [], limit: 24 }, level = 0, settled = 0, shadowAge = 0, dirtyShadow = true;

    function start() {
      const g = GL.context(glass, { keep: opts.keep }); if (!g || g.caps.software && !opts.software) return false;
      const tier = opts.tier != null ? clamp(opts.tier, 0, 3) : firstTier(g.caps.renderer), q = { ...TIERS[tier] }; level = opts.fixed || opts.tier != null ? 0 : lastLevel(g.caps.renderer);
      ctx = { g, q, world: GL.terrain.create(g, q), camera: cam.api, colors: [], view: null, get anim() { return film; }, layers: [], project: cam.project, people, crowd: [], poses: null, get time() { return (now() - t0) / 1000; }, get width() { return cam.width; }, get height() { return cam.height; }, get tilt() { return cam.tilt; },
        repaint() { repaint = true; }, draw, emit: () => false, sources: null, pop() {}, plain() {}, signAt: () => -1 };
      const tone = g.program('tone', GL.GLSL.full, TONE); ctx.post = GL.post ? GL.post.create(ctx) : { run(f, s) { const gl = g.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); tone.use().tex('uScene', s.color[0]); g.full(); }, free() {} };
      for (const part of [...GL.layers.map(create => ({ create })), GL.scene, GL.fx, GL.overlay]) if (part) { const l = part.create(ctx); if (!l) continue; ctx.layers.push(l); if (part === GL.fx) { if (l.emit) ctx.emit = (...a) => l.emit(...a); if (l.sources) ctx.sources = a => l.sources(a); } }
      applyLevel(); slow.away = []; meter = g.timer(); scene = null; dirtyView = dirtyShadow = true; return true;
    }
    function stop() { if (!ctx) return; for (const l of ctx.layers) if (l.free) l.free(); if (ctx.post.free) ctx.post.free(); ctx.world.free(); ctx.g.destroy(); ctx = null; scene = null; }

    // Two lists: what the player sees now, and the same while a turn plays.
    function current() {
      const v = view, me = v.me, s = film ? film.state : v.state; let vis, seen;
      if (film) { vis = film.vis; seen = film.seen; } else { if (!sight || sight.state !== s || sight.visible !== v.visible || sight.me !== me) { const w = v.visible || s.tiles.map(() => 1); sight = { state: s, visible: v.visible, me, vis: w, seen: seenOf(s, me, w), known: FT.render.known(s, me, w) }; } vis = sight.vis; seen = sight.seen; } // the mouse moves much more often than the game
      return { state: film ? s : sight.known, me, vis, seen, colors: ctx.colors, view: v, playing: !!film };
    }
    const LAND = { main: GL.linear('#6d6453'), accent: GL.linear('#f3e6c4') }; // borders of city-states: stone and cream, so that nobody takes them for a player
    function pushView() {
      dirtyView = false; dirtyShadow = repaint = true; if (film) film.changed = false; const s = (film || view).state || view.state; cam.setMap(s.W, s.H);
      ctx.colors = [0, 1, 2].map(p => { const c = FT.render.colors(s, p); return { ...c, linear: GL.linear(c.main), linearAccent: GL.linear(c.accent), pack: GL.pack(c.main), packAccent: GL.pack(c.accent) }; });
      const v = ctx.view = current(); ctx.world.update({ state: GL.scene ? GL.scene.groundOf(v.state, v.seen) : v.state, seen: v.seen, vis: v.vis, me: v.me, colors: ctx.colors.map((c, i) => i === 2 ? LAND : { main: c.linear, accent: c.linearAccent }) });
      const raw = film ? {} : view, sel = raw.selected || {}, unit = sel.unit != null && v.state.units[sel.unit], city = sel.city != null && v.state.cities[sel.city], spots = raw.placing && raw.placing.spots ? raw.placing.spots.map(x => x.tile) : [];
      ctx.world.mark({ reach: listOf(raw.reach), targets: listOf(raw.targets), selected: unit ? unit.at : city && v.seen[city.at] ? city.at : -1, hover: raw.hover == null ? -1 : raw.hover, spots: listOf(raw.citySpots), worked: city && (city.owner === v.me || v.me == null) ? city.worked : [], districts: spots });
      for (const l of ctx.layers) if (l.view) l.view(v);
    }
    function people(t) {
      if (film) return film.people(t); const v = ctx.view; if (!v) return [];
      return Object.values(v.state.units).filter(u => v.me == null || u.owner === v.me || v.vis[u.at]).map(u => { const c = ctx.world.center[u.at]; return { u, x: c.x, z: c.y, yaw: undefined, moving: false, far: false, alpha: 1, hit: 0, strike: 0 }; });
    }

    // The inner picture can be smaller than the screen; `level` lowers it step by step when the card is too slow, and leaves out what costs most.
    const STEPS = [1, 0.85, 0.72, 0.6, 0.5];
    function applyLevel() { const on = ctx.post.on; if (on) { on.blur = level < 2; on.ao = level < 4; } }
    function measure() {
      cam.measure(); const d = Math.min(2, root.devicePixelRatio || 1), w = Math.round(cam.width * d), h = Math.round(cam.height * d); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; repaint = true; }
      let k = ctx.q.scale * d; k *= Math.min(1, Math.sqrt(ctx.q.maxPixels / (cam.width * cam.height * k * k))) * STEPS[level]; const gw = Math.max(2, Math.round(cam.width * k)), gh = Math.max(2, Math.round(cam.height * k));
      if (glass.width !== gw || glass.height !== gh) { glass.width = gw; glass.height = gh; }
      if (!scene || scene.w !== gw || scene.h !== gh) { if (scene) scene.free(); scene = ctx.g.target({ w: gw, h: gh, color: ['hdr'], depth: 'depth24', samples: level > 3 ? 0 : gw * gh > 5e6 || level > 1 ? Math.min(2, ctx.q.samples) : ctx.q.samples }); }
    }
    // slow.ms = how long the card works on a picture, seen from outside: a flag goes along with each picture and we look when it arrives. Only Chrome can really measure it.
    function landed(t) {
      const gl = ctx.g.gl, away = slow.away; let n = 0; while (n < away.length && gl.getSyncParameter(away[n].flag, gl.SYNC_STATUS) === gl.SIGNALED) gl.deleteSync(away[n++].flag); if (!n) return;
      const gap = (t - Math.max(away[0].t, slow.done)) / n; away.splice(0, n); slow.done = t; if (gap < 1500) slow.ms = slow.ms ? lerp(slow.ms, gap, clamp(gap / 400, 0.05, 0.25)) : Math.min(gap, 16);
    }
    function setLevel(n, t) { level = n; slow.since = slow.calmSince = t; applyLevel(); keepLevel(ctx.g.caps.renderer, n); }
    function tune(t, rest) { // calm, never during a turn; at rest the card itself slows down, that says nothing
      const gpu = meter.poll(), ms = slow.ms; if (film || rest || opts.fixed || t < settled) { slow.since = slow.calmSince = slow.bad = t; return; }
      const heavy = ms > slow.limit || (gpu > 13 && ms > 12), easy = gpu ? gpu < 5.5 && ms < 20 : ms < 18 && slow.tries < 2; if (!heavy) slow.since = t; if (!easy) slow.calmSince = t; if (ms < 40) slow.bad = t;
      if (t - slow.bad > 5000 && opts.onSlow && (level === STEPS.length - 1 || slow.limit > 24)) { const f = opts.onSlow; opts.onSlow = null; setTimeout(() => { if (!dead) f(); }, 0); return; } // it takes this renderer away: not in the middle of a picture
      if (t - slow.since > 1000 && level < STEPS.length - 1) {
        if (t - slow.raised < 15000) slow.tries++; // it was better before
        slow.was.push(ms); if (slow.was.length > 2 && gpu < 13 && ms > slow.was[slow.was.length - 3] * 0.92 && slow.limit === 24) { slow.limit = ms * 1.2; setLevel(Math.max(0, level - 2), t); slow.was = []; return; } // two steps did not help: a slow screen or a busy computer, not the card
        setLevel(Math.min(STEPS.length - 1, level + (ms > 45 || gpu > 40 ? 2 : 1)), t);
      } else if (t - slow.calmSince > (gpu ? 6000 : 20000) && level > 0) { slow.raised = t; slow.was = []; setLevel(level - 1, t); }
    }

    function draw() { if (!raf && !dead && !paused && !document.hidden) raf = requestAnimationFrame(frame); }
    function frame(stamp) {
      raf = 0; if (dead || paused || !view || !ctx) return; const t = now(), w = ctx.world; if (ctx.g.gl.isContextLost()) return;
      landed(t); if (slow.away.length && t - slow.away[0].t > 2500) slow.away = []; if (slow.away.length > 1 && t - slow.away[0].t > 50) { draw(); return; } // the card is behind: more pictures in its queue would only make the mouse late
      const quiet = !film && t > busy, pace = (!document.hasFocus() || t - touched > 12000) && !opts.fixed ? 32 : 15.2; /* nobody touches anything (a clock that ticks does not count): half the pictures do */ if (quiet && t - lastDraw < pace) { draw(); return; }
      if (!w.ready()) { if (!film) { if (dirtyView) pushView(); w.grow(3); for (const l of ctx.layers) if (l.prepare) l.prepare(); } draw(); return; } // the card still compiles: order the models meanwhile
      const dt = Math.min(0.1, (t - (last || t)) / 1000); last = lastDraw = t; if (film && !film.step(t)) finish(); if (dirtyView || (film && film.changed)) pushView();
      measure(); const still = calm(), moves = cam.step(t, dt), eases = w.tick(dt, still); w.grow(quiet ? 7 : 3); if (moves) busy = t + 120; if (!w.built || ctx.layers.some(l => l.busy)) settled = t + 2000; /* loading is slow on every card */ tune(t, quiet && pace > 20);
      const c = cam.build(), zooming = onscreen ? onscreen.dist !== c.dist : true, moved = zooming || onscreen.focus[0] !== c.focus[0] || onscreen.focus[2] !== c.focus[2] || onscreen.ratio !== glass.width / cam.width || cam.width !== onscreen.cssW || cam.height !== onscreen.cssH; if (moved) repaint = true;
      const f = onscreen = { ...c, moved, zooming, cssW: cam.width, cssH: cam.height, dpr: canvas.width / cam.width, nearTiles: ctx.q.near, time: still ? 3 : (t - t0) / 1000 % 3600, dt, width: glass.width, height: glass.height, ratio: glass.width / cam.width, calm: still, playing: !!film, grid: view.selected || view.placing ? 0.42 : 0.17, soft: [1, 1.3, 1.6, 2.1][ctx.q.tier] };
      const g = ctx.g, gl = g.gl; g.stats.tris = g.stats.draws = 0; let alive = moves || eases; w.frame(f); if (!w.standing) { ctx.g.gl.flush(); repaint = true; draw(); return; } // the ground is still on its way
      ctx.crowd = people(t); if (film) repaint = true;
      for (const l of ctx.layers) if (l.update && l.update(f)) alive = true;
      meter.begin(); if (!quiet || alive || dirtyShadow || ++shadowAge > 2) { shadowAge = 0; dirtyShadow = false; w.shadow(f, () => { for (const l of ctx.layers) if (l.shadow) l.shadow(f); }); } // nothing moves but leaves: every third picture is enough
      scene.bind(); gl.clearColor(0.07, 0.035, 0.018, 1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); // set here: the shadow pass may have been left out
      if (w.textures) { w.props(f); for (const l of ctx.layers) if (l.opaque) l.opaque(f); w.ground(f); /* last: ground behind trees and houses is then never painted */ gl.disable(gl.CULL_FACE); w.water(f); gl.enable(gl.BLEND); gl.depthMask(false); for (const l of ctx.layers) if (l.clear) l.clear(f); gl.depthMask(true); w.clouds(f); }
      scene.resolve(); ctx.post.run(f, scene); meter.end(); if (glass.style.opacity === '0') glass.style.opacity = ''; /* an empty one is black */ slow.away.push({ t, flag: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) }); gl.flush();
      if (repaint) { repaint = false; const d = f.dpr; pen.setTransform(1, 0, 0, 1, 0, 0); pen.clearRect(0, 0, canvas.width, canvas.height); pen.setTransform(d, 0, 0, d, 0, 0); for (const l of ctx.layers) if (l.overlay) { pen.save(); l.overlay(pen, f); pen.restore(); } }
      if (!still || alive || film) draw();
    }

    // --- the turn ---
    function playEvents(events, me, o) {
      const { nextState, prevState, ms } = o || {}; if (film) skip();
      const settle = () => { if (view && nextState) view = { ...view, state: nextState, visible: view.state === nextState && view.visible ? view.visible : visibleFor(nextState, me), orders: null, selected: null, reach: null, targets: null, path: null, preview: null, citySpots: null, placing: null }; dirtyView = true; draw(); };
      if (!view || !prevState || !nextState || !ctx) { settle(); return Promise.resolve(); }
      const say = (e, at, dur) => { for (const l of ctx.layers) if (l.event) l.event(e, at, dur); }; film = makeFilm(events, me, { prevState, nextState, ms: calm() ? 60 : clamp(ms == null ? 1600 : ms, 0, 1600) }, say, e => ctx.pop(e)); if (!film) { settle(); return Promise.resolve(); }
      dirtyView = true; return new Promise(r => { done = () => { done = null; if (me != null) FT.render.remember(film.state, me, film.vis); film = null; touched = now(); settle(); r(); }; draw(); });
    }
    const finish = () => { if (done) done(); }, skip = () => { if (film && ctx) for (const l of ctx.layers) if (l.skip) l.skip(); finish(); };

    const wake = () => { last = 0; draw(); }, track = e => { touched = now(); cam.point(e.clientX, e.clientY); };
    const lost = e => { e.preventDefault(); lostTimer = setTimeout(() => { if (!dead && opts.onLost) opts.onLost(); }, 3000); }, back = () => { clearTimeout(lostTimer); ctx = null; scene = null; if (!dead && !start() && opts.onLost) opts.onLost(); dirtyView = true; draw(); }; let lostTimer = 0;
    glass.addEventListener('webglcontextlost', lost); glass.addEventListener('webglcontextrestored', back);
    canvas.addEventListener('pointermove', track, { passive: true, capture: true }); canvas.addEventListener('pointerdown', track, { passive: true, capture: true });
    root.addEventListener('resize', wake); root.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake); root.addEventListener('pageshow', wake);
    if (!start()) { glass.remove(); return null; }
    if (FT.DATA) cam.setMap(FT.DATA.W, FT.DATA.H); cam.measure();
    return {
      setView(v) { // the clock of a turn calls this every second with nothing new: then only the signs are drawn again, because orders are changed in place
        const old = view; view = v; if (!film && !dirtyView && old && ctx && ctx.view && same(old, v)) repaint = true; else { dirtyView = true; busy = Math.max(busy, now() + 60); } draw(); }, draw, camera: cam.api, playEvents, skip, tileAt: cam.api.tileAt, toScreen: cam.api.toScreen,
      get playing() { return !!film; }, pause(on) { paused = !!on; if (!on) wake(); },
      // for tests and for the settings panel
      get info() { return { ready: !!(ctx && ctx.world.built), gpu: meter ? meter.poll() : 0, tier: ctx ? ctx.q.tier : 0, level, renderer: ctx ? ctx.g.caps.renderer : '', width: glass.width, height: glass.height, memory: ctx ? Math.round(ctx.g.memory / 1e6) : 0, tris: ctx ? ctx.g.stats.tris : 0, draws: ctx ? ctx.g.stats.draws : 0 }; }, get ctx() { return ctx; },
      destroy() {
        dead = true; cancelAnimationFrame(raf); clearTimeout(lostTimer); glass.removeEventListener('webglcontextlost', lost); stop(); glass.remove(); pen.setTransform(1, 0, 0, 1, 0, 0); pen.clearRect(0, 0, canvas.width, canvas.height);
        canvas.removeEventListener('pointermove', track, { capture: true }); canvas.removeEventListener('pointerdown', track, { capture: true }); root.removeEventListener('resize', wake); root.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake); root.removeEventListener('pageshow', wake); if (done) { const d = done; done = null; film = null; d(); }
      },
    };
  }

  FT.render3d = { create, TIERS };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
