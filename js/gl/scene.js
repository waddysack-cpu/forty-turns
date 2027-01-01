// Everything that stands and moves in the 3D world: cities, districts, wonders, improvements, resources, camps and the units.
// A layer of render3d.js (see the top of that file). It also tells the effects (fx.js) who fires, falls and smokes.
//
//   FT.gl.scene = { create(ctx) → layer, groundOf(state, seen) }
//   ctx.poses  Map unit id → { x, y, z, top, inside, air }   where the figures really are now: `top` = height over the ground where a badge can float
//
// STANDING THINGS are kept per tile. A tile has a key made of everything that is visible on it; another key = the tile is built again,
// cities first, then nearest to the camera, and only for a few milliseconds per frame. Equal models share one draw call (world.things).
// The models come from GL.shop (workers, see core.js). At the start of a match a tile is shown with the simple models as soon as they are there; the full ones replace them.
// UNITS: one instance per figure, all figures with the same model in one draw call. They are written again only when something moved.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const TAU = Math.PI * 2, { clamp, lerp } = GL, { sin, cos, max, min, abs, hypot, atan2, round } = Math;
  const fract = v => v - Math.floor(v), isSea = t => t.t === 'water' || t.t === 'ocean';
  const turnTo = (a, b) => { const d = (b - a) % TAU; return (2 * d) % TAU - d; }; // the short way from angle a to b
  const clock = () => performance.now();

  // What a player knows about the resource of a tile (the same as on the 2D map).
  function resourceOf(state, me, i) {
    const r = state.tiles[i].r; if (!r || me == null) return r || null; if (FT.rules && FT.rules.resourceAt) return FT.rules.resourceAt(state, me, i) || null;
    const need = (FT.DATA.RESOURCES[r] || {}).reveal; return need && !state.players[me].techs.includes(need) ? null : r;
  }
  // The terrain levels the ground and keeps plants away where a city or district is. Improvements, huts and camps need the same.
  const asIs = t => t.imp === 'mine' && t.f === 'hills'; // a mine is dug into its hill
  function groundOf(state, seen) {
    let out = null;
    for (let i = 0; i < state.tiles.length; i++) { const t = state.tiles[i]; if (t.d || !seen[i] || !(t.imp || t.hut || t.camp) || isSea(t) || asIs(t)) continue; if (!out) out = { ...state, tiles: state.tiles.slice() }; out.tiles[i] = { ...t, d: t.imp || (t.hut ? 'hut' : 'camp') }; }
    return out || state;
  }

  // What a wonder stands on, so that it does not hang over a slope. Here and not in models.js: nothing else needs it.
  if (GL.models && !GL.models.terrace) GL.models.terrace = ({ lod }) => {
    const m = GL.mesh({ seed: 5 }), n = lod ? 9 : 22; m.color('#b9a67f', 0.95).lathe([[0.66, -0.5], [0.625, -0.02], [0.6, 0.004], [0, 0.01]], n, { flat: false }); m.color('#8d7c5c', 0.95); for (let i = 0; i < n; i += 2) { const a = i / n * TAU; m.at(cos(a) * 0.622, -0.2, sin(a) * 0.622, -a, 1, q => q.box(0.03, 0.185, 0.075, { bottom: false })); } return m.done({ ao: 0.5 });
  };

  // ---------- where the wonders of a city stand: on the corners round it, the best places first ----------
  const ROCKETS = { satellite: 1, moonlanding: 1, marscolony: 1 }; // the other projects (gold or science for ever) have nothing to show
  const BY_SEA = { pharos: 1, colossus: 1, opera: 1, goldengate: 1, venetian: 1, liberty: 1 }, WONDER = 0.56;
  function corners(state, i, center, ids) {
    const c = center[i], list = [], put = [], N = center.length;
    for (const ring of [1, 2]) for (let k = 0; k < 6; k++) {
      const a = (30 + k * 60) * Math.PI / 180, x = c.x + cos(a) * ring, z = c.y + sin(a) * ring, by = []; for (const j of FT.hex.within(i, ring + 1)) if (j >= 0 && j < N && j !== i && hypot(center[j].x - x, center[j].y - z) < 1.05) by.push(state.tiles[j]);
      const wet = by.filter(isSea).length, bad = by.filter(t => t.t === 'mountain' || t.f === 'volcano').length, rough = by.filter(t => t.f === 'hills').length; list.push({ x, z, wet, cost: (ring - 1) * 6 + bad * 5 + rough * 0.8 + wet * 3 + (by.length < ring ? 4 : 0) + sin(a) * 1.3 + (k % 2) * 0.1 });
    }
    for (const id of ids) { let best = null, low = 99; for (const p of list) { const q = p.cost - (BY_SEA[id] && p.wet === 1 ? 4.5 : 0); if (!p.used && q < low) { low = q; best = p; } } if (!best) break; best.used = true; put.push({ id, x: best.x, z: best.z }); }
    return put;
  }

  function create(ctx) {
    const { g, world } = ctx, M = GL.models || {}, U = GL.units, H = FT.hex, things = world.things; let v = null;

    // ================= standing things =================
    const keys = [], todo = new Set(), owns = new Map(), refs = new Map(), smokes = new Map(); let cityAt = new Map(), sourcesDirty = true, sourcesAt = 0, seed = null, terrace = null;
    const eraOf = (s, owner) => owner < 2 && s.players[owner] ? FT.rules && FT.rules.era ? FT.rules.era(s, owner) : 0 : clamp(Math.floor(s.turn / 25), 0, 7), step = e => e <= 2 ? 1 : e <= 4 ? 3 : e <= 6 ? 5 : 7; // districts and improvements have only a few looks
    const colorOf = (s, c) => FT.render.cityColors && c.minor ? FT.render.cityColors(s, c) : null, packs = new Map(), packOf = k => { let p = packs.get(k); if (!p) packs.set(k, p = GL.pack(k)); return p; };
    const wondersOf = (s, c) => c.wonders ? c.wonders : c.capital && c.owner < 2 && c.founder === c.owner ? s.players[c.owner].wonders || [] : []; // the short game does not know which city built one: they adorn the capital
    const rocketOf = (s, c) => { const q = c && c.queue && c.queue[0]; return q && ROCKETS[q] ? q : null; };

    // What one has seen of a city. Of a foreign city out of sight only the walls are known, as on the 2D map.
    const memory = new Map(); function buildingsOf(s, c) { if (v.me == null || c.owner === v.me || v.vis[c.at]) { memory.set(c.id, c.buildings); return c.buildings; } const old = memory.get(c.id); return old || c.buildings.filter(b => b === 'walls' || b === 'castle'); }
    const wondersSeen = (s, c) => c.wonders || v.me == null || c.owner === v.me || v.vis[c.at] ? wondersOf(s, c) : [];
    function keyOf(s, i) { // '' = nothing to see
      const t = s.tiles[i], c = cityAt.get(i), home = t.owner != null ? s.cities[t.owner] : null;
      if (c) return ['c', c.id, c.owner, c.pop, buildingsOf(s, c).join('.'), c.capital ? 1 : 0, eraOf(s, c.owner), c.minor || '', wondersSeen(s, c).join('.')].join();
      if (t.d) return ['d', t.d, home ? [home.owner, step(eraOf(s, home.owner)), districtBuildings(s, home, t.d).join('.'), t.d === 'spaceport' ? rocketOf(s, home) : ''].join() : ''].join();
      const r = resourceOf(s, v.me, i), e = t.imp && home ? step(eraOf(s, home.owner)) : 1;
      return r || t.imp || t.hut || t.camp || t.f === 'geyser' || t.f === 'monolith' || t.f === 'reef' || t.f === 'volcano' ? ['t', r, t.imp || '', t.imp ? e : '', home && t.imp ? home.owner : '', t.hut ? 1 : 0, t.camp ? 1 : 0, t.f].join() : '';
    }
    const districtBuildings = (s, c, d) => buildingsOf(s, c).filter(b => FT.DATA.BUILDINGS[b] && FT.DATA.BUILDINGS[b].district === d);

    // → the list of things on a tile: [{ model, opts, x, y, z (world), rot, scale, ground, own: made for this tile alone, main, accent }]
    function contents(s, i) {
      const t = s.tiles[i], c = world.center[i], out = [], city = cityAt.get(i), sea = isSea(t), home = t.owner != null ? s.cities[t.owner] : null;
      const tint = k => k ? { main: packOf(k.main), accent: packOf(k.accent) } : null, team = o => ctx.colors[o] ? { main: ctx.colors[o].pack, accent: ctx.colors[o].packAccent } : null;
      const put = (model, opts, x = 0, z = 0, rot = 0, scale = 1, more) => { if (M[model]) out.push({ model, opts, x: c.x + x, y: 0, z: c.y + z, rot, scale, ground: sea ? 0 : 1, ...more }); };
      const add = (list, k, spread = 1, more) => { for (const e of list) put(e.model, e.opts, (e.x || 0) * spread, (e.z || 0) * spread, e.rot || 0, (e.scale || 1) * (spread < 1 ? 0.92 : 1), { y: e.y || 0, ...(e.sea ? { ground: 0 } : null), ...k, ...more }); };
      const around = far => { if (!GL.terrain.plantsOf || sea || asIs(t)) return; for (const p of GL.terrain.plantsOf(t, i, c, ctx.q.density || 1, false)) if (hypot(p.x - c.x, p.z - c.y) > far) out.push({ model: p.name, opts: p.opts, x: p.x, y: 0, z: p.z, rot: p.yaw, scale: p.scale, ground: 1, near: p.near, plant: true }); }; // the plants that the terrain left out
      if (city) {
        const era = eraOf(s, city.owner), k = tint(colorOf(s, city)) || team(city.owner), near = H.neighbors(i), wet = near.filter(j => j >= 0 && isSea(s.tiles[j])); let water = null; if (wet.length) { let x = 0, z = 0; for (const j of wet) { x += world.center[j].x - c.x; z += world.center[j].y - c.y; } if (hypot(x, z) < 0.5) { x = world.center[wet[0]].x - c.x; z = world.center[wet[0]].y - c.y; } water = atan2(z, x); }
        if (city.minor && M.cityState) put('cityState', { type: city.minor, era: step(era), seed: city.id % 5 }, 0, 0, 0, 1, { ...k, own: true });
        else if (M.cityLayout) add(M.cityLayout({ seed: city.id, pop: city.pop, era, civ: (s.players[city.owner] || {}).civ || 'valoria', capital: !!city.capital, buildings: buildingsOf(s, city), mode: s.mode || 'short', terrain: t.t, water }), k);
        const ids = wondersSeen(s, city).filter(id => M['wonder_' + id]); for (const w of corners(s, i, world.center, ids)) { put('terrace', {}, w.x - c.x, w.z - c.y, 0, WONDER, { lift: 1, ground: 1 }); put('wonder_' + w.id, {}, w.x - c.x, w.z - c.y, 0, WONDER, { lift: 1, y: 0.012, ground: 1, ...k }); }
        return out;
      }
      if (t.d) {
        let rot = 0; if (t.d === 'docks') { let x = 0, z = 0; for (const j of H.neighbors(i)) if (j >= 0 && !isSea(s.tiles[j])) { const q = home && home.at === j ? 3 : 1; x += (world.center[j].x - c.x) * q; z += (world.center[j].y - c.y) * q; } rot = round(atan2(-x, -z) / (TAU / 12)) * (TAU / 12); }
        const era = home ? step(eraOf(s, home.owner)) : 1, opts = { era, civ: home && s.players[home.owner] ? s.players[home.owner].civ : 'valoria', buildings: home ? districtBuildings(s, home, t.d) : [], seed: i % 4 }; if (t.d === 'spaceport') opts.project = rocketOf(s, home);
        put('district_' + t.d, opts, 0, 0, rot, 1, { own: true, ...(home ? team(home.owner) : null) }); return out;
      }
      const r = resourceOf(s, v.me, i), e = home && t.imp ? step(eraOf(s, home.owner)) : 1;
      if (t.camp) { put('camp', { seed: i % 3 }, 0, 0, 0, 1); around(0.58); return out; }
      if (t.hut) { put('village', { v: i % 2 }); around(0.56); return out; }
      if (r && M.resourceLayout) {
        const keep = { pasture: 0.62, camp: 0.95, mine: 1.12, boats: 1.05 }[t.imp]; // an improvement shows its crop, stone or wine itself; animals and ore stay
        if (!t.imp || keep) add(M.resourceLayout({ id: r, seed: i, feature: t.f }), null, keep || 1, /wheat|wine|spices/.test(r) ? { ground: 2 } : null);
      }
      if (t.imp) { const flat = /farm|pasture|plantation/.test(t.imp); put('improvement_' + t.imp, { era: e, seed: t.imp === 'farm' ? (i * 7 + (i >> 3)) % 5 : i % 3, ...(sea ? { sea: true } : {}) }, 0, 0, t.imp === 'farm' ? (i * 5 + (i >> 2)) % 6 * TAU / 6 : t.imp === 'plantation' ? [0, 0.12, -0.1][i % 3] : 0, t.imp === 'mine' ? 1.18 : 1, { ground: sea ? 0 : flat ? 2 : 1, ...(home ? team(home.owner) : null) }); around({ farm: 0.72, pasture: 0.66, plantation: 0.7, lumbermill: 0.5, camp: 0.46, mine: 0.58, quarry: 0.6, oilwell: 0.58 }[t.imp] || 0.6); }
      if (t.f === 'geyser' || t.f === 'monolith') put(t.f, {}); if (t.f === 'reef') put('reef', {}, 0, 0, i % 6, 1, { ground: 0 });
      return out;
    }

    const nameOf = e => (e.near ? 'near ' : '') + e.model + JSON.stringify(e.opts || {});
    // Makes the model when its parts have come → is it there? Models of one tile alone (districts, city-states) are thrown away with it.
    const job = (e, lod) => ['model', e.model, { ...(e.opts || {}), lod }], halves = new Map(), plans = new Map();
    function put(e, geos) { const old = things.kinds.get(e.kind), made = things.model(e.kind, geos, { near: !!e.near, shadow: !e.near }), { smoke, fire, steam, spin } = geos[0]; made.geo = { smoke, fire, steam, spin }; made.own = !!e.own; return !old || JSON.stringify(old.geo) !== JSON.stringify(made.geo); } // → does it smoke or turn in another way than the one before?
    function kind(e) {
      if (things.has(e.kind)) return true; const city = /^(city|wall|house|gate)/i.test(e.model), rank = city ? 1 : 3;
      if (first && !GL.shop.alone) { const far = GL.shop.take([job(e, 1)], rank); GL.shop.ask([job(e, 0)], rank + 3); if (!far) return false; put(e, far); halves.set(e.kind, { e, far, tiles: [] }); return true; }
      const geos = GL.shop.take([job(e, 0), job(e, 1)], rank); if (!geos) return false; put(e, geos); return true;
    }
    function fullModels(t0, budget) { // the second part of what stands there with its simple model
      for (const [k, h] of halves) { if (!things.has(k)) { halves.delete(k); continue; } const near = GL.shop.take([job(h.e, 0)], 4); if (!near) continue; halves.delete(k); if (put(h.e, [near[0], h.far[0]])) for (const i of h.tiles) if (keys[i]) todo.add(i); if (clock() - t0 > budget) return; }
    }
    function release(list) { for (const k of list || []) { const n = (refs.get(k) || 1) - 1; if (n > 0) { refs.set(k, n); continue; } refs.delete(k); const q = things.kinds.get(k); if (!q || !q.own) continue; for (const b of [...q.lods, q.shade]) if (b) { b.mesh.free(); b.free(); } things.kinds.delete(k); } }
    function planOf(i) { let l = plans.get(i); if (!l) { plans.set(i, l = contents(v.state, i)); for (const e of l) e.kind = nameOf(e); } return l; }
    function build(i, t0, budget) { // → false when not all models of this tile exist yet
      const s = v.state, list = planOf(i); let all = true; for (const e of list) { if (things.has(e.kind)) continue; if (clock() - t0 > budget && GL.shop.alone) return false; if (!kind(e)) all = false; } if (!all || clock() - t0 > budget) return false; plans.delete(i);
      const used = new Set(), c = world.center[i], sm = []; things.set(i, 'scene', list.map(e => {
        const geo = things.kinds.get(e.kind).geo, spin = geo.spin === undefined ? 1.2 : geo.spin, half = halves.get(e.kind); if (half) half.tiles.push(i); if (things.kinds.get(e.kind).own) used.add(e.kind);
        for (const what of ['smoke', 'fire', 'steam']) for (const p of geo[what] || []) { const a = e.rot, x = e.x + (p[0] * cos(a) + p[2] * sin(a)) * e.scale, z = e.z + (p[2] * cos(a) - p[0] * sin(a)) * e.scale; sm.push({ kind: what, x, z, x0: e.x, z0: e.z, dy: (e.y || 0) + p[1] * e.scale, size: (p[3] || 1) * e.scale, ground: e.ground }); }
        return { m: e.kind, x: e.x, y: e.y + (e.lift ? liftAt(e.x, e.z) : 0), z: e.z, yaw: e.rot, scale: e.scale, ground: e.ground, main: e.main, accent: e.accent, spinSpeed: spin };
      }));
      for (const k of used) refs.set(k, (refs.get(k) || 0) + 1); release(owns.get(i)); if (used.size) owns.set(i, [...used]); else owns.delete(i);
      if (s.tiles[i].f === 'volcano') sm.push({ kind: 'smoke', x: c.x, z: c.y, x0: c.x, z0: c.y, dy: 0.12, size: 5, ground: 1 }); if (cityAt.has(i)) { let n = 0; for (let k = sm.length - 1; k >= 0; k--) if (sm[k].kind === 'smoke' && ++n > 4) sm.splice(k, 1); } // a few chimneys are enough, a city must not vanish in its smoke
      if (sm.length) smokes.set(i, sm); else smokes.delete(i); sourcesDirty = true; return true;
    }
    // A wonder stands on the higher part of its corner: how much higher than the ground in the middle of it.
    function liftAt(x, z) { const h = world.height(x, z); let top = 0; for (let k = 0; k < 8; k++) top += max(0, min(0.3, world.height(x + cos(k * TAU / 8) * 0.24, z + sin(k * TAU / 8) * 0.24) - h)); return max(0.015 - min(h, 0), top / 8 + 0.02) ; }

    function look() { // compares every tile with what stands there
      lastKeys++;
      const s = v.state; if (s.seed !== seed || keys.length !== s.tiles.length) { seed = s.seed; keys.length = 0; keys.length = s.tiles.length; todo.clear(); plans.clear(); halves.clear(); things.clear('scene'); for (const l of owns.values()) release(l); owns.clear(); smokes.clear(); poses.clear(); memory.clear(); first = true; patience = clock() + 5000; }
      cityAt = new Map(); for (const id in s.cities) cityAt.set(s.cities[id].at, s.cities[id]);
      for (let i = 0; i < s.tiles.length; i++) {
        const k = v.seen[i] ? keyOf(s, i) : ''; if ((keys[i] || '') === k) continue; keys[i] = k; plans.delete(i); if (k) { todo.add(i); continue; }
        todo.delete(i); things.set(i, 'scene', null); release(owns.get(i)); owns.delete(i); if (smokes.delete(i)) sourcesDirty = true; // at once: nothing may be left of a hidden thing
      }
    }
    let first = true, patience = clock() + 5000; const order = [];
    function work(f) {
      if (!todo.size && !halves.size) return; const t0 = clock(), budget = v.playing ? 3 : first ? 16 : 6; order.length = 0; for (const i of todo) order.push(i); const c = world.center, d = i => abs(c[i].x - f.focus[0]) + abs(c[i].y - f.focus[2]) - (cityAt.has(i) ? 15 : 0), n = order.length; if (n < 900) order.sort((a, b) => d(a) - d(b));
      for (const i of order) { if (build(i, t0, budget)) todo.delete(i); else if (GL.shop.alone) break; if (clock() - t0 > budget) break; } if (halves.size && clock() - t0 < budget) fullModels(t0, budget); if (!todo.size && !halves.size) first = false;
    }
    // While the ground is still on its way: have everything made that will be needed.
    function prepare() { if (!v || GL.shop.alone) return; const t0 = clock(); learn(); for (const i of todo) { for (const e of planOf(i)) if (!things.has(e.kind)) { const city = cityAt.has(i) && /^(city|wall|house|gate)/i.test(e.model), rank = city ? 1 : 3; GL.shop.ask([job(e, 1)], rank); GL.shop.ask([job(e, 0)], rank + 3); } if (clock() - t0 > 12) return; } }
    // What the program must know about a kind of unit (its height, where its gun ends) is measured on its models: a worker does that too. First those on the map, then all others.
    const typesLeft = new Set(); let learnt = null;
    function learn() {
      if (GL.shop.alone || !v) return true; if (learnt !== (v.state.mode || 'short')) { learnt = v.state.mode || 'short'; typesLeft.clear(); for (const t of ['boat.old', 'boat.new', ...U.types]) if (!U.knows(t)) typesLeft.add(t); }
      if (!typesLeft.size) return true; let here = true; const now = new Set(Object.values(v.state.units).map(u => u.type)); for (const t of typesLeft) { const i = GL.shop.take([['info', t]], now.has(t) ? 0 : 20); if (i) { U.learn(t, i[0]); typesLeft.delete(t); } else if (now.has(t) || /^boat/.test(t)) here = false; } return here;
    }

    // Smoke, fire and steam for the effects: one flat list, made again when something changed.
    function sources() {
      sourcesDirty = false; sourcesAt = clock(); if (!ctx.sources) return; const s = v.state, out = [];
      for (const [i, l] of smokes) if (v.seen[i]) for (const p of l) out.push({ kind: p.kind, x: p.x, y: (p.ground ? max(0, world.height(p.x0, p.z0)) : 0) + p.dy, z: p.z, size: p.size, tile: i, seen: !!v.vis[i] });
      for (const [i, c] of cityAt) if (v.seen[i] && v.vis[i] && FT.rules.cityMaxHp) { const part = c.hp / FT.rules.cityMaxHp(s, c); if (part < 0.5) for (let k = 0; k < (part < 0.25 ? 4 : 2); k++) { const a = c.id * 1.7 + k * 2.3, q = 0.42 + k * 0.05; out.push({ kind: 'burn', x: world.center[i].x + cos(a) * q, y: max(0, world.height(world.center[i].x, world.center[i].y)) + 0.1, z: world.center[i].y + sin(a) * q * 0.8, size: 2, tile: i, seen: true }); } }
      ctx.sources(out);
    }
    let burning = '', version = -1;

    // ================= units =================
    const prog = GL.modelProgram(g, 'unit', U.MOTION), batches = new Map(), poses = ctx.poses = new Map(), fallen = [], wanted = new Map(); let dirty = true, lastPeople = 0, lastVersion = -1, lastKeys = 0;
    const SIZE = 1, squads = new Map();
    // The flag bearer comes first: he is the last one to fall.
    const squadOf = type => { let q = squads.get(type); if (!q) { const l = U.squad(type) || U.squad('warrior'); q = [...l].sort((a, b) => /flag/.test(b.part) - /flag/.test(a.part)); q.people = l.length > 2 && !U.info(type).hovers && U.info(type).domain !== 'sea'; squads.set(type, q); } return q; };
    const batchOf = (part, sd, lod) => { const k = part + '|' + sd + '|' + lod; let b = batches.get(k); if (b) return b; if (!wanted.has(k)) wanted.set(k, [part, sd, lod]); return lod ? null : batches.get(part + '|' + sd + '|1') || null; }; // far model until the near one is there
    const WHEELS = /^(landship|tank|modernarmor|mechinf\.carrier|antitank|fieldgun|machinegun|cannon|artillery|rocketart|catapult|trebuchet|chariot|settler\.wagon|horseman|knight|cavalry)$/;
    const baseAt = (s, i) => cityAt.has(i) || (s.tiles[i] && s.tiles[i].d === 'airfield');

    // A garrison camps before the walls, on the side of the city where there is room: among the roofs men would look like giants.
    const gates = new Map(); function gateOf(s, i) { const k = i + '|' + lastKeys; let g = gates.get(k); if (!g) { const c = world.center[i], near = H.neighbors(i); g = [0, 0.3]; for (const tight of [0, 1]) for (const a of g[2] ? [] : [60, 120, 0, 180, 300, 240]) { const x = cos(a * TAU / 360), z = sin(a * TAU / 360), j = near.find(n => n >= 0 && hypot(world.center[n].x - c.x - x * 1.732, world.center[n].y - c.y - z * 1.732) < 0.2); if (j === undefined || !v.seen[j] || isSea(s.tiles[j]) || s.tiles[j].t === 'mountain' || s.tiles[j].f === 'volcano' || cityAt.has(j) || !tight && s.tiles[j].d) continue; g = [x * 0.8, z * 0.8, 1]; break; } if (gates.size > 200) gates.clear(); gates.set(k, g); } return g; }
    // Eases everything about one unit towards where it should be → true while it moves.
    function pose(p, dt, s, slots, calm) {
      const u = p.u, def = FT.DATA.UNITS[u.type] || {}, air = def.domain === 'air'; let q = poses.get(u.id), fresh = false;
      if (!q) { poses.set(u.id, q = { x: p.x, z: p.z, y: 0, yaw: u.owner === 0 ? 0.42 : u.owner === 1 ? -0.42 : 0.1, walk: 0, steps: 0, ox: 0, oz: 0, size: 1, lift: air ? 1 : 0, fade: first || p.moving ? 1 : 0, alive: -1, attack: 0, hit: 0, flash: 0, top: 0.4, spin: u.id * 2.1, type: u.type }); fresh = true; }
      if (q.type !== u.type) { q.type = u.type; q.alive = -1; } q.at = lastPeople;
      const tile = p.moving || p.far ? H.fromPoint(p.x, p.z) : u.at, t = s.tiles[tile] || s.tiles[u.at], ship = def.domain === 'sea', city = !p.moving && !p.far && cityAt.get(u.at), d = !p.moving && !city && s.tiles[u.at].d;
      q.boat = !ship && !air && !def.flies && t && isSea(t) && def.domain !== undefined; q.inside = !!city; q.air = air; q.ship = ship || q.boat;
      let ox = 0, oz = 0, size = SIZE, lift = air ? 1 : 0; const slot = slots && slots.get(u.id);
      if (air && !p.moving && !p.far) { if (city) { q.spin += dt * (calm ? 0 : 0.42); ox = cos(q.spin) * 0.62; oz = sin(q.spin) * 0.46; size = 0.72; lift = 1.5; } else if (slot) { ox = (slot[0] - (slot[1] - 1) / 2) * 0.5; oz = 0.12; size = 0.56; lift = 0; } }
      else if (city && ship) { const wet = H.neighbors(u.at).filter(j => j >= 0 && isSea(s.tiles[j])); if (wet.length) { const c = world.center[u.at], a = atan2(world.center[wet[0]].y - c.y, world.center[wet[0]].x - c.x); ox = cos(a) * 1.02; oz = sin(a) * 1.02; size = 0.6; } } // in port
      else if (city) { const g = gateOf(s, u.at); size = 0.5; ox = g[0]; oz = g[1]; } else if (d) { size = 0.8; oz = d === 'docks' ? 0.3 : 0.22; }
      const k = fresh || calm ? 1 : 1 - Math.exp(-dt * 9), near = (a, b) => abs(a - b) < 0.002 ? b : a + (b - a) * k; let moves = false; const was = q.x + q.z + q.yaw + q.walk + q.ox + q.oz + q.size + q.lift + q.fade + q.attack + q.hit;
      const dx = p.x - q.x, dz = p.z - q.z, way = hypot(dx, dz); q.x = p.x; q.z = p.z; q.ox = near(q.ox, ox); q.oz = near(q.oz, oz); q.size = near(q.size, size); q.lift = near(q.lift, lift);
      const info = q.info = U.info(q.boat ? U.afloat(u.type) || 'boat.old' : u.type) || U.info('warrior'), run = way > 0.0005 && way < 3; q.walk = fresh ? 0 : clamp(q.walk + (run ? dt * 9 : -dt * 6), 0, 1); if (run) q.steps += min(way, dt * 2.6 * max(1, info.speed)) / info.stride * TAU;
      let yaw = p.yaw; if (air && city && !p.moving && !p.far) yaw = atan2(-sin(q.spin) * 0.62, cos(q.spin) * 0.46); else if (slot && lift === 0) yaw = 0.5; if (yaw !== undefined) { const a = turnTo(q.yaw, yaw), e = calm || (air && city) ? 1 : 1 - Math.exp(-dt * 16); q.yaw = abs(a) < 0.01 ? yaw : q.yaw + a * e; }
      q.fade = min(1, q.fade + dt * 4); q.attack = p.strike ? p.strike < p.blow ? p.strike / p.blow * info.hit : info.hit + (p.strike - p.blow) / (1 - p.blow) * (1 - info.hit) : 0; q.hit = p.hit || 0; q.alpha = p.alpha;
      const x = q.x + q.ox, z = q.z + q.oz, h = world.height(x, z); q.y = q.ship ? 0 : air && !fresh && !calm ? q.y + (max(0, h) - q.y) * min(1, dt * 5) : max(0, h);
      q.top = (info.height + (q.lift - 1) * (info.altitude || 0)) * q.size; if (!air) q.top = info.height * q.size;
      if (run && p.moving && !calm && !air) { if (q.ship) ctx.emit('wake', x + sin(q.yaw) * 0.2, 0, z + cos(q.yaw) * 0.2, { id: u.id, size: info.height > 0.7 ? 2 : 1 }); else if (lastPeople % 5 === 0 && (!squadOf(u.type).people || def.cls === 'mounted')) ctx.emit('dust', x, q.y, z, { yaw: q.yaw, size: 1 }); }
      moves = fresh || was !== q.x + q.z + q.yaw + q.walk + q.ox + q.oz + q.size + q.lift + q.fade + q.attack + q.hit || p.alpha < 1; if (moves && !(air && city && q.fade === 1)) ctx.repaint(); return moves; // the badge of an aircraft that circles over a city stays where it is
    }

    function figure(f, sd, q, col, near, o) { // one instance; o = { x, z (in the squad), rot, scale, phase, fall 0…1, dead }
      const b = batchOf(f.part, sd, near ? 0 : 1); if (!b) return false; const c = cos(q.yaw) * q.size, s = sin(q.yaw) * q.size, x = q.x + q.ox + f.x * c + f.z * s, z = q.z + q.oz + f.z * c - f.x * s, wet = q.ship;
      let y = 0, ground = 1, pitch = 0, roll = 0; const info = q.info; if (wet) ground = 0; else if (q.air || info.hovers) { ground = 0; y = q.y + (info.altitude || 0) * (q.lift - 1) * q.size; } else { const h = world.height(x, z); if (h < 0) y = -h; if (WHEELS.test(f.part)) { const e = 0.16, a = q.yaw + f.rot, sl = world.height(x + sin(a) * e, z + cos(a) * e) - world.height(x - sin(a) * e, z - cos(a) * e), sr = world.height(x + cos(a) * e, z - sin(a) * e) - world.height(x - cos(a) * e, z + sin(a) * e); pitch = -atan2(clamp(sl, -0.25, 0.25), 2 * e) * 0.85; roll = atan2(clamp(sr, -0.25, 0.25), 2 * e) * 0.85; } }
      let fade = q.fade * (o && o.fade !== undefined ? o.fade : 1); if (o && o.fall) { const k = o.fall, e = min(1, k * 1.7), way = fract(f.phase * 7.3) > 0.5 ? 1 : -1; if (wet) { roll = e * 0.9 * way; y -= e * e * 0.3; } else if (info.hovers) { pitch = e * 0.7; y -= e * e * 0.7; } else if (WHEELS.test(f.part) && !/horse|knight|cavalry|chariot/.test(f.part)) roll += e * 0.35 * way; else { pitch = way * e * e * 1.5; y += e * 0.02; } fade *= 1 - clamp((k - 0.55) / 0.45, 0, 1); }
      const i = b.add(x, y, z, f.scale * q.size, q.yaw + f.rot, ground), d = b.data; d[i + 5] = pitch; d[i + 6] = roll; d[i + 7] = fade; d[i + 8] = q.steps || 0; d[i + 9] = q.walk; d[i + 10] = o && o.fall ? 0 : q.attack; d[i + 11] = q.hit * 0.18; d[i + 15] = fract(f.phase + q.spin * 0.377); b.ints[i + 16] = col.pack; b.ints[i + 17] = col.packAccent; if (o && o.burnt) b.ints[i + 18] = (0xffffff | round(o.burnt * 200) << 24) >>> 0; return true;
    }

    function slotsOf(s, list) { const at = new Map(), out = new Map(); for (const { u } of list) if ((FT.DATA.UNITS[u.type] || {}).domain === 'air' && baseAt(s, u.at)) { if (!at.has(u.at)) at.set(u.at, []); at.get(u.at).push(u.id); } for (const l of at.values()) l.sort((a, b) => a - b).forEach((id, k) => out.set(id, [k, l.length])); return out; }

    function squadsNow(f, moved) {
      const s = v.state, list = ctx.crowd || [], slots = slotsOf(s, list), now = clock(); let moves = false; lastPeople++;
      for (const p of list) if (pose(p, f.dt, s, slots, f.calm)) moves = true;
      if (poses.size > list.length) for (const [id, q] of poses) if (q.at !== lastPeople) { poses.delete(id); moves = true; }
      for (let i = fallen.length - 1; i >= 0; i--) if (now - fallen[i].t0 > fallen[i].ms) fallen.splice(i, 1); if (fallen.length) moves = true;
      if (!moves && !moved && !dirty && world.version === lastVersion) return false; if (world.version !== lastVersion) ctx.repaint(); lastVersion = world.version; dirty = false;
      for (const b of batches.values()) b.clear();
      for (const p of list) {
        const u = p.u, q = poses.get(u.id), P = ctx.project(q.x, q.y, q.z, spot); if (P.behind || P.x < -P.s * 1.4 || P.y < -P.s * 1.4 || P.x > ctx.width + P.s * 1.4 || P.y > ctx.height + P.s * 2) continue;
        const near = P.s * f.ratio > (ctx.q.tier > 1 ? 118 : 170), col = ctx.colors[u.owner], squad = squadOf(q.boat ? U.afloat(u.type) || 'boat.old' : u.type), n = squad.people ? max(1, Math.ceil(squad.length * clamp(u.hp, 1, 100) / 100 - 0.001)) : squad.length;
        if (p.alpha < 1 && !p.soft) { if (!q.fell) { q.fell = true; for (let k = 0; k < n; k++) fallen.push({ f: squad[k], q: { ...q, attack: 0, walk: 0, hit: 0 }, col, t0: now + (squad.people ? k * 45 : 0), ms: squad.people ? 850 : 1100, burnt: squad.people ? 0 : 0.8 }); } continue; } // they fall, and lie there a little longer than the unit exists
        if (q.alive > n && q.alive <= squad.length && p.alpha === 1) for (let k = n; k < q.alive; k++) fallen.push({ f: squad[k], q: { ...q, attack: 0, walk: 0 }, col, t0: now, ms: 700 }); q.alive = n;
        for (let k = 0; k < n; k++) { const m = squad[k]; if (!figure(m, m.seed, q, col, near, p.alpha < 1 ? { fade: p.alpha } : u.hp < 50 && !squad.people ? { burnt: 0.35 } : null)) dirty = true; }
      }
      for (const a of fallen) figure(a.f, a.f.seed, a.q, a.col, false, { fall: clamp((now - a.t0) / a.ms, 0.001, 1), burnt: a.burnt });
      return moves;
    }
    const spot = {};
    function makeFigures() { // the models somebody waits for, a few milliseconds per frame, far ones first
      if (!wanted.size) return; const t0 = clock(); for (const lod of [1, 0]) for (const [k, [part, sd, l]] of wanted) { if (l !== lod) continue; const geo = GL.shop.take([['unit', part, { lod: l, seed: sd }]], lod ? 0 : 2); if (!geo) continue; wanted.delete(k); if (geo[0]) batches.set(k, g.batch(geo[0], 16)); dirty = true; if (clock() - t0 > (first ? 16 : 6)) return; }
    }

    // ================= a turn: what happens becomes effects =================
    const rise = (x, z) => max(0, world.height(x, z));
    function emit(kind, x, y, z, o) { if (!ctx.emit(kind, x, y, z, o)) ctx.plain(kind, x, y, z, o || {}); }
    function mouth(p, yaw) { // where the shot leaves the squad
      const q = poses.get(p.u.id) || { size: 1, ox: 0, oz: 0 }, i = U.info(p.u.type), m = i ? i.muzzle : [0, 0.3, 0.4], c = cos(yaw) * q.size, s = sin(yaw) * q.size; return [p.x + q.ox + m[0] * c + m[2] * s, (q.ship ? 0 : rise(p.x, p.z)) + m[1] * q.size, p.z + q.oz + m[2] * c - m[0] * s];
    }
    const heavy = type => { const i = U.info(type); return i && (i.domain === 'sea' || /shell|rocket|bomb/.test(i.attack) && squadOf(type).length < 3); };
    function blow(a, to, ms, when) { // a melee attack: blades meet, or men with guns fire from close by
      const i = U.info(a.u.type), yaw = atan2(to[0] - a.x, to[2] - a.z), x = lerp(a.x, to[0], 0.6), z = lerp(a.z, to[2], 0.6), y = rise(x, z); if (i && i.attack !== 'melee') { const m = mouth(a, yaw); emit('muzzle', m[0], m[1], m[2], { yaw, attack: i.attack, delay: ms * (when - 0.06), size: heavy(a.u.type) ? 2 : 1 }); emit('hit', to[0], to[1] + 0.15, to[2], { attack: i.attack, yaw, delay: ms * when, size: heavy(a.u.type) ? 2 : 1 }); } else emit('hit', x, y + 0.22, z, { attack: 'melee', yaw, delay: ms * when, size: 1 });
      if (!isSea(v.state.tiles[H.fromPoint(a.x, a.z)] || {})) emit('dust', a.x, rise(a.x, a.z), a.z, { yaw, delay: ms * 0.1, size: 1 });
    }
    function event(e, at, ms) {
      const film = ctx.anim, s = film && film.state; if (!film) return; const who = id => film.folk.get(id), D = FT.DATA, c = e.city != null && s.cities[e.city], here = at && [at.x, rise(at.x, at.z), at.z], color = p => p == null ? '#fff6df' : ctx.colors[p].accent || '#fff6df', icon = (id, t = 1000) => ctx.pop({ k: 'icon', id, x: here[0], y: here[1], z: here[2], ms: t }), ring = (k, delay = 0) => emit('ring', here[0], here[1], here[2], { color: k, delay, size: 3 });
      if (!here && e.k !== 'shot' && e.k !== 'clash') return;
      if (e.k === 'melee') { const a = who(e.a), b = e.b != null && !c && who(e.b); if (a) blow(a, here, ms, 0.42); if (b && e.dmgA) { const i = U.info(b.u.type); if (i && i.attack !== 'melee') { const yaw = atan2(a.x - b.x, a.z - b.z), m = mouth(b, yaw); emit('muzzle', m[0], m[1], m[2], { yaw, attack: i.attack, delay: ms * 0.4, size: 1 }); } } if (cityAt.has(e.at)) emit('hit', here[0], here[1] + 0.2, here[2], { attack: 'shell', delay: ms * 0.44, size: 3 }); }
      else if (e.k === 'clash') { const a = who(e.a), b = who(e.b); if (a && b) { blow(a, [b.x, rise(b.x, b.z), b.z], ms, 0.42); blow(b, [a.x, rise(a.x, a.z), a.z], ms, 0.45); } }
      else if (e.k === 'shot') {
        const a = who(e.unit), T = world.center[e.to], F = world.center[e.from], toCity = e.target === 'city' || cityAt.has(e.to), to = [T.x, rise(T.x, T.y) + (toCity ? 0.22 : 0.14), T.y], plane = a && (D.UNITS[a.u.type] || {}).domain === 'air', i = a && U.info(a.u.type), attack = i ? i.attack === 'melee' ? 'ball' : i.attack : [[5, 'shell'], [3, 'ball'], [0, 'arrow']].find(q => eraOf(s, (s.cities[e.city] || { owner: 0 }).owner) >= q[0])[1], size = a && !heavy(a.u.type) ? 1 : 2, yaw = atan2(to[0] - F.x, to[2] - F.y);
        if (plane) { const m = [lerp(a.x, to[0], 0.86), to[1] + 0.75, lerp(a.z, to[2], 0.86)]; emit('shot', m[0], m[1], m[2], { to, ms: ms * 0.2, attack, delay: ms * 0.42, size, yaw }); } else { const m = a ? mouth(a, yaw) : [F.x + sin(yaw) * 0.5, rise(F.x, F.y) + 0.42, F.y + cos(yaw) * 0.5]; emit('muzzle', m[0], m[1], m[2], { yaw, attack, delay: ms * 0.19, size: a ? size : 3 }); emit('shot', m[0], m[1], m[2], { to, ms: ms * 0.42, attack, delay: ms * 0.2, size, yaw }); }
        emit('hit', to[0], to[1], to[2], { attack, yaw, delay: ms * 0.62, size: toCity || !a ? 3 : size }); if (isSea(s.tiles[e.to])) emit('splash', to[0], 0, to[2], { delay: ms * 0.62, size });
      }
      else if (e.k === 'die') { const t = e.type || 'warrior', m = who(e.unit), x = m ? m.x : here[0], z = m ? m.z : here[2]; emit(heavy(t) ? 'blast' : 'death', x, rise(x, z) + 0.05, z, { type: t, delay: film.fighting ? ms * 0.6 : 0, size: heavy(t) ? 2 : 1 }); }
      else if (e.k === 'disband') emit('death', here[0], here[1] + 0.05, here[2], { type: 'disband', delay: 0, size: 1 });
      else if (e.k === 'capture') { ring(color(e.to), ms * 0.5); emit('blast', here[0], here[1] + 0.1, here[2], { delay: ms * 0.5, size: 3 }); }
      else if (e.k === 'found') { ring('#fff6df'); emit('build', here[0], here[1], here[2], { size: 3 }); }
      else if (e.k === 'hut') { const gift = { gold: 'g', science: 's', pop: 'person', scout: 'scout', culture: 'c', builder: 'builder' }[e.id]; if (gift) icon(gift); ring('#ffcf4a'); emit('gold', here[0], here[1] + 0.2, here[2], { size: 2 }); }
      else if (e.k === 'built' || e.k === 'bought' || e.k === 'wonder') { const id = e.k === 'wonder' ? e.id : e.item; if (here && !(e.k === 'built' && (D.WONDERS[id] || (D.DISTRICTS || {})[id] || (D.PROJECTS || {})[id]))) { icon(id); if (!D.UNITS[id]) emit('build', here[0], here[1], here[2], { size: e.k === 'wonder' ? 4 : 2 }); if (e.k === 'wonder') { ring('#ffcf4a'); emit('gold', here[0], here[1] + 0.4, here[2], { size: 3 }); } } }
      else if (e.k === 'improve') { icon(e.imp, 900); emit('build', here[0], here[1], here[2], { size: 2 }); }
      else if (e.k === 'pillage') { icon('pillage', 900); emit('blast', here[0], here[1] + 0.05, here[2], { delay: ms * 0.2, size: 2 }); }
      else if (e.k === 'district') { ring('#fff6df'); icon(e.id); emit('build', here[0], here[1], here[2], { size: 3 }); }
      else if (e.k === 'camp') { ring(e.p == null ? '#d9733a' : '#ffcf4a'); if (e.p == null) emit('dust', here[0], here[1], here[2], { size: 3 }); else { icon('g'); emit('gold', here[0], here[1] + 0.2, here[2], { size: 2 }); } }
      else if (e.k === 'raid') ring('#e2503a');
      else if ((e.k === 'project' || e.k === 'suzerain') && c && v.seen[c.at]) {
        ring(color(e.p)); if (e.k === 'project') icon(e.id); else { ctx.pop({ k: 'icon', id: 'suzerain', color: e.p == null ? '#8a6a3c' : ctx.colors[e.p].main, x: here[0], y: here[1], z: here[2], ms: 1100 }); emit('gold', here[0], here[1] + 0.2, here[2], { size: 3 }); } const pad = e.k === 'project' && c.districts && c.districts.spaceport; if (pad != null && pad !== false && v.seen[pad] && ROCKETS[e.id]) { const p = world.center[pad]; emit('launch', p.x, rise(p.x, p.y) + 0.05, p.y, { ms: 1600, size: 3, id: e.id }); }
      }
    }

    return {
      view(n) { const s0 = v && v.state; v = n; if (n.state.seed !== seed || s0 !== n.state || n.playing || look.seen !== n.seen) { look.seen = n.seen; look(); } dirty = true; const b = n.playing ? burning : Object.values(n.state.cities).map(c => c.hp + '' + n.vis[c.at]).join(); if (b !== burning) { burning = b; sourcesDirty = true; } },
      update(f) {
        if (!v || !world.standing) return false; work(f); makeFigures(); const known = learn(); const moved = f.moved || version !== world.version; if (version !== world.version) { version = world.version; sourcesDirty = true; }
        const moves = (known || clock() > patience) && squadsNow(f, moved); if (sourcesDirty && !v.playing && !todo.size && clock() - sourcesAt > 250) sources(); return moves || !known || todo.size > 0;
      },
      shadow() { prog.shadow.use(); for (const b of batches.values()) b.draw(); },
      opaque() { const gl = g.gl; gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); prog.main.use(); for (const b of batches.values()) b.draw(); gl.enable(gl.CULL_FACE); },
      event, prepare, get busy() { return todo.size + halves.size + wanted.size; },
      skip() { fallen.length = 0; }, free() { for (const b of batches.values()) b.free(); batches.clear(); },
    };
  }

  GL.scene = { create, groundOf, resourceOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
