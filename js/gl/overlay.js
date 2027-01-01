// What lies on top of the 3D world, drawn in 2D on the #map canvas so that it is always crisp: badges of units, name plates, yields,
// planned orders, marks, numbers. The drawings are those of the 2D map (FT.render.kit). A layer of render3d.js, always the last one.
//
//   FT.gl.overlay = { create(ctx) → layer }     it gives the other layers
//   ctx.pop({ k, x, y, z, ms, t0, … })          something short: 'num' { text, color, edge, shift }, 'icon' { id }, 'burst', 'puff', 'ring' { color }, 'shot' { to }
//   ctx.signAt(x, y) → tile                     whose badge or name plate is there, see render3d.js
//   ctx.plain(kind, x, y, z, opts)              the plain version of an effect (see fx in render3d.js), for when there is no better one
//
// LAYOUT OF ONE TILE. With yields shown the badge of a unit sits in the upper part of the tile and the yields in the lower part, drawn last.
// Rows of tiles are closer together on the screen here than on the 2D map, so name plates then lie on their city instead of above it.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const GL = FT.gl = FT.gl || {};
  const TAU = Math.PI * 2, { clamp } = GL, now = () => performance.now();
  const listOf = v => !v ? [] : Array.isArray(v) ? v.map(Number) : v instanceof Set ? [...v] : Object.keys(v).map(Number);

  function create(ctx) {
    const { world } = ctx, K = FT.render.kit, { INK, CREAM, RED } = K, box = K.spriteBox(), A = { x: 0, y: 0, s: 1 }; let pops = [], v = null, zoomEnd = 0;
    const center = i => world.center[i], known = i => world.known(i);
    // Middle of a tile on the screen { x, y, s: radius of a hex there }. Mountains are measured at their foot, or their signs would hang in the next row.
    const spot = i => { const c = center(i); return ctx.project(c.x, known(i) ? clamp(world.height(c.x, c.y), 0, 0.32) : 0, c.y, { x: 0, y: 0, s: 1 }); };
    const on = (p, m = 1.6) => !p.behind && p.x > -p.s * m && p.y > -p.s * m && p.x < ctx.width + p.s * m && p.y < ctx.height + p.s * (m + 0.6);
    const flat = () => clamp(Math.sin(ctx.tilt || 0.9), 0.5, 1); // how high a hex is on the screen against its width

    // --- planned orders ---
    let routes = new Map(), routesFor = null, yields = new Map(), yieldsFor = null, yieldsOf = -1;
    function route(state, unit, order, dest) {
      if (routesFor !== state) { routes = new Map(); routesFor = state; } const attack = order === 'attack', key = unit.id + order + dest;
      if (!routes.has(key)) routes.set(key, FT.rules && FT.rules.findPath && FT.rules.findPath(state, unit, dest, { attack }) || { path: [], turns: 0, reachThisTurn: 0 }); return routes.get(key); // no way: no arrow
    }
    const way = (c, from, p, color, edge) => { const pts = [from, ...p.path].map(spot); if (pts.some(q => on(q, 3))) K.arrow(c, pts, pts[0].s, p.reachThisTurn, color, edge, p.turns); };
    const exists = i => i != null && !!center(i);
    function drawOrders(c, s, me, orders) {
      for (const id of Object.keys(s.units).map(Number).sort((a, b) => a - b)) {
        const u = s.units[id]; if (u.owner !== me) continue; const o = orders.units && orders.units[id];
        if (!o) { if (exists(u.dest) && u.dest !== u.at) { c.globalAlpha = 0.72; way(c, u.at, route(s, u, 'move', u.dest), CREAM, INK); c.globalAlpha = 1; } }
        else if (o.t === 'move' && exists(o.dest) && o.dest !== u.at) way(c, u.at, route(s, u, 'move', o.dest), CREAM, INK);
        else if (o.t === 'attack' && exists(o.target)) way(c, u.at, route(s, u, 'attack', o.target), RED, CREAM);
        else if (o.t === 'shoot' && exists(o.target)) { const a = spot(u.at); K.shotArc(c, a, spot(o.target), a.s, RED, CREAM); }
        else if (o.t === 'found') { const a = spot(u.at); K.foundMark(c, a.x, a.y, a.s); }
      }
    }
    function yieldsAt(s, p, i) { if (yieldsFor !== s || yieldsOf !== p) { yields = new Map(); yieldsFor = s; yieldsOf = p; } let y = yields.get(i); if (!y) yields.set(i, y = FT.rules && FT.rules.tileYield ? FT.rules.tileYield(s, p, i) : FT.DATA.TERRAIN[s.tiles[i].t].y); return y; }
    const plateH = R => clamp(R * 0.255, 10.5, 17) * 1.62; // how high a name plate is
    const lowY = (q, k) => q.y + q.s * k * 0.44; // where the yields of a tile are
    // From far away a name plate is wider than its tile: it then moves up, between the yields of its own row and those of the row above.
    const plateUp = (q, k) => clamp(plateH(q.s) * 0.5 + 2 + clamp(q.s * 0.27, 7, 22) * 1.06 - q.s * k * 0.44, 0, q.s * k * 0.31);

    // --- units ---
    const isRecon = type => { const d = FT.DATA.UNITS[type]; return !!d && d.cls === 'recon'; };
    function markOf(u, me, o) {
      let m = o ? { fortify: 'guard', sleep: 'sleep', upgrade: 'up', disband: 'cross', pillage: 'pillage', automate: 'automate', build: K.hasGlyph(o.imp) ? o.imp : 'builder' }[o.t] || null : u.auto ? 'automate' : u.sleep ? 'sleep' : u.fort > 0 ? 'guard' : null;
      if (m === 'automate' && isRecon(u.type)) m = 'explore'; if (u.owner !== me && (m === 'sleep' || m === 'automate' || m === 'explore')) m = m === 'sleep' ? 'guard' : null; return m;
    }
    // Aircraft share a city or airfield: unit id → [place in the row, how many].
    function hangars(s, list, cityOn) {
      const at = new Map(), out = new Map(); for (const p of list) if (!p.moving && (FT.DATA.UNITS[p.u.type] || {}).domain === 'air' && (cityOn.has(p.u.at) || s.tiles[p.u.at].d)) { if (!at.has(p.u.at)) at.set(p.u.at, []); at.get(p.u.at).push(p.u.id); }
      for (const l of at.values()) l.sort((a, b) => a - b).forEach((id, k) => out.set(id, [k, l.length])); return out;
    }

    const progress = (s, c, item) => { const D = FT.DATA, cost = FT.rules && FT.rules.itemCost ? FT.rules.itemCost(s, c, item) : (D.UNITS[item] || D.BUILDINGS[item] || D.WONDERS[item] || { cost: 1 }).cost; return clamp((c.stored[item] || 0) / cost, 0, 1); };

    function overlay(c, f) {
      signs.length = 0; if (!v || !v.state) return; const t = now(), s = v.state, D = FT.DATA, me = v.me, raw = v.playing ? {} : v.view, orders = raw.orders, k = flat(); box.dpr = f.dpr; c.lineJoin = 'round';
      box.coarse = f.moved && f.zooming; if (box.coarse) { clearTimeout(zoomEnd); zoomEnd = setTimeout(() => { box.coarse = false; ctx.repaint(); ctx.draw(); }, 150); }
      const cities = Object.values(s.cities).filter(x => v.seen[x.at]).map(x => ({ c: x, q: spot(x.at) })).filter(x => on(x.q, 2.4)).sort((a, b) => a.c.at - b.c.at), cityOn = new Map(Object.values(s.cities).map(x => [x.at, x])), busyAt = new Set((ctx.crowd || []).map(p => p.u.at));
      const sel = raw.selected || {}, selCity = sel.city != null ? s.cities[sel.city] : null, selUnit = sel.unit != null ? s.units[sel.unit] : null, targets = listOf(raw.targets), placing = raw.placing, spotOn = new Set(placing && placing.spots ? placing.spots.map(x => x.tile) : []), withYields = !!raw.showYields, visible = world.visible;

      // signs that belong to the ground
      if (selCity && !placing && selCity.worked && (selCity.owner === me || me == null)) for (const i of selCity.worked) { const q = spot(i), r = clamp(q.s * 0.15, 6, 12), col = ctx.colors[selCity.owner].main; if (!on(q)) continue; const x = q.x + q.s * 0.52, y = q.y - q.s * k * 0.34; K.bubble(c, x, y, r, CREAM, col); K.glyph(c, 'person', x, y, r * 1.15, col, CREAM); }
      for (const i of listOf(raw.citySpots)) { const q = spot(i); if (on(q)) K.citySpot(c, q.x, q.y, q.s, busyAt.has(i)); }
      if (D.FEATURES) for (const i of visible) { const F = s.tiles[i].f && D.FEATURES[s.tiles[i].f]; if (!F || !F.natural || !v.seen[i]) continue; const q = spot(i); if (q.s >= 30 && on(q)) K.placeName(c, F.name, q.x, q.y + q.s * k * 0.86, q.s); }
      for (const { c: x, q } of cities) if (x.wonders && x.wonders.length && q.s >= 58) K.wonderRow(c, box, x.wonders, q.x - (withYields ? 0 : q.s * 0.3), q.y - q.s * 0.69 + (withYields ? -plateH(q.s) * 0.5 - clamp(q.s * 0.15, 7, 13) : q.s * (k * 0.86 - 0.11)), q.s * 0.86); // over the plate, or at the foot of the city

      // orders
      if (orders && !v.playing) {
        for (const x of Object.values(s.cities)) if (x.owner === me && x.queue && D.DISTRICTS) { const o = orders.cities && orders.cities[x.id] || {}, queue = o.queue || x.queue, places = { ...x.place, ...o.place }; for (const id in places) { const i = places[id]; if (!D.DISTRICTS[id] || !queue.includes(id) || !exists(i) || s.tiles[i].d || placing && placing.id === id && placing.city === x.id) continue; const q = spot(i); if (on(q)) K.districtMark(c, id, q.x, q.y, q.s, busyAt.has(i)); } }
        drawOrders(c, raw.state, me, orders);
      }
      if (raw.path && selUnit) { const p = Array.isArray(raw.path) ? { path: raw.path, turns: 1, reachThisTurn: raw.path.length } : raw.path, steps = p.path[0] === selUnit.at ? p.path.slice(1) : p.path; if (steps.length) { const hit = targets.includes(steps[steps.length - 1]); way(c, selUnit.at, { path: steps, reachThisTurn: p.reachThisTurn, turns: p.turns }, hit ? RED : CREAM, hit ? CREAM : INK); } }

      // what a fight would cost
      const pre = raw.preview && raw.preview.result ? raw.preview : null, lose = new Map(), tags = [];
      if (pre) { const aim = cityOn.get(pre.target), foe = Object.values(s.units).find(u => u.at === pre.target); lose.set('u' + pre.unit, pre.result.back || 0); if (aim) lose.set('c' + aim.id, pre.result.dmg); else if (foe) lose.set('u' + foe.id, pre.result.dmg); }

      // badges. A city: its garrison on it, its aircraft in a row over the name plate; with yields and from far away all of them in one row under the plate.
      const plateLow = (i, q) => withYields ? q.y + plateH(q.s) * 0.5 - plateUp(q, k) : Math.min(ctx.project(center(i).x, clamp(world.height(center(i).x, center(i).y), 0, 0.4) + (cityOn.get(i).capital ? 0.46 : 0.36), center(i).y - 0.5, A).y, q.y - q.s * 0.5); // lower edge of the name plate
      const list = [], hangar = hangars(s, ctx.crowd || [], cityOn), guarded = new Set(), planes = new Map(); for (const p of ctx.crowd || []) if (!p.moving && cityOn.has(p.u.at)) { const slot = hangar.get(p.u.id); if (slot) planes.set(p.u.at, slot[1]); else guarded.add(p.u.at); }
      for (const p of ctx.crowd || []) {
        const u = p.u, pose = ctx.poses && ctx.poses.get(u.id), x0 = pose ? pose.x : p.x, z0 = pose ? pose.z : p.z, city = !p.moving && !p.far && cityOn.has(u.at), g0 = ctx.project(x0, city || !pose ? clamp(world.height(x0, z0), 0, 0.5) : Math.min(pose.y, 0.5), z0, { x: 0, y: 0, s: 1 }); if (!on(g0)) continue;
        const R = g0.s, slot = hangar.get(u.id); let d = withYields ? clamp(R * 0.46, Math.min(24, R * 0.8), 42) : clamp(R * 0.5, Math.min(30, R * 1.15), 46), x = g0.x, y; if (city || slot) d *= 0.84;
        const low = city && (withYields || R < 64), n = low ? (planes.get(u.at) || 0) + (guarded.has(u.at) ? 1 : 0) : slot ? slot[1] : 1; // how many stand in the row
        if (slot || (low && n > 1)) { x += ((slot ? slot[0] + n - slot[1] : 0) - (n - 1) / 2) * Math.min(d * 1.08, R * 1.75 / n) + (!city && withYields ? R * (n > 2 ? 0.25 : 0.1) : 0); /* beside the sign of a resource */ y = !city ? g0.y - R * k * (withYields ? 0.42 : 0.62) : low ? plateLow(u.at, g0) + 6 + d * 0.5 : plateLow(u.at, g0) - plateH(R) - d * 0.6; }
        else if (city) { x += withYields ? 0 : pose && !pose.ship ? pose.ox * R : R * 0.36; y = withYields ? plateLow(u.at, g0) + 6 + d * 0.5 : pose && !pose.ship ? g0.y + pose.oz * R * k - R * 0.2 - d * 0.5 : g0.y + R * k * 0.4; if (!withYields) y = Math.max(y, plateLow(u.at, g0) + 9 + d * 0.5); }
        else if (withYields && !p.moving) y = g0.y - R * k * 0.34;
        else { const top = ctx.project(x0, (pose ? pose.y + pose.top : 0.4) + 0.05, z0, A); y = Math.min(top.y - d * 0.5, g0.y - R * 0.3); }
        list.push({ p, u, x, y, d, R, city });
      }
      list.sort((a, b) => a.y - b.y || a.u.id - b.u.id);
      for (const { p, u, x, y, d, R, city } of list) {
        const o = orders && u.owner === me && orders.units && orders.units[u.id], minus = lose.get('u' + u.id), tiny = R < 30 && selUnit !== u, def = D.UNITS[u.type] || {}, T = D.TERRAIN[s.tiles[u.at].t];
        K.unitToken(c, box, u, ctx.colors[u.owner], { x, y, d, alpha: spotOn.has(u.at) ? 0.45 : p.alpha < 1 ? p.alpha : undefined, mark: tiny ? null : markOf(u, me, o), plain: tiny, minus, raised: !city, ring: selUnit === u, afloat: !!(T && T.sea && def.domain === 'land' && !def.flies) });
        signs.push({ tile: u.at, x: x - d * 0.5, y: y - d * 0.5, w: d, h: d * 1.04 }); if (minus) tags.push([minus, x, y - d * 0.95, R]);
      }

      // what one may strike: on top of everything, so that nobody misses it
      for (const i of targets) { const q = spot(i); if (!on(q)) continue; const d = clamp(q.s * 0.62, 24, 60), y = q.y; for (const [w, col] of [[6, INK], [3.5, '#e8402c']]) { c.lineWidth = w; c.strokeStyle = col; c.beginPath(); c.arc(q.x, y, d * 0.62, 0, TAU); for (let n = 0; n < 4; n++) { const a = n * TAU / 4; c.moveTo(q.x + Math.cos(a) * d * 0.48, y + Math.sin(a) * d * 0.48); c.lineTo(q.x + Math.cos(a) * d * 0.8, y + Math.sin(a) * d * 0.8); } c.stroke(); } }

      // cities
      const plates = []; for (const { c: x, q } of cities) {
        const mine = x.owner === me, minor = !!x.minor && x.owner === 2, minus = lose.get('c' + x.id), plan = mine && orders && orders.cities && orders.cities[x.id], queue = plan && plan.queue ? plan.queue : x.queue, item = mine && queue.length ? queue[0] : null, patron = minor && FT.render.suzerain ? FT.render.suzerain(s, x) : null, h = plateH(q.s), low = plateLow(x.at, q);
        const at = K.cityPlate(c, x, FT.render.cityColors ? FT.render.cityColors(s, x) : ctx.colors[x.owner], { x: q.x, y: low + q.s * (placing && !withYields ? 1.3 : 0.72), /* not under the chips of the tile behind */ R: q.s, item, done: item ? progress(s, x, item) : 0, max: FT.rules && FT.rules.cityMaxHp ? FT.rules.cityMaxHp(s, x) : D.CITY.hp, minus, kind: minor ? x.minor : null, patron: patron == null ? null : ctx.colors[patron] });
        signs.push({ tile: x.at, ...at }); plates.push(at); if (minus) tags.push([minus, q.x, low + h * 0.7, q.s]);
      }

      // which resource it is, in the upper left of its tile, or as far to the right as the name of a city next to it reaches: with the yields, and while somebody looks for a place to work or to settle
      const seeker = selUnit && (D.UNITS[selUnit.type] || {}).cls === 'civilian'; if ((withYields || seeker || placing) && !v.playing && GL.scene) for (const i of visible) if (v.seen[i] && s.tiles[i].r && !cityOn.has(i)) { const id = GL.scene.resourceOf(s, me, i), q = id && spot(i); if (!q || q.s < 26 || !on(q)) continue; const r = clamp(q.s * 0.15, 6.5, 12), y = q.y - q.s * k * 0.34, e = r * 1.3 + 1.5, n = box.size(Math.round(r * 2 * box.dpr)), cv = box.get('r' + id + n, n, n, g => { g.translate(-n / 2, -n / 2); K.paintIcon(g, id, n); }); if (cv) { let x = q.x - q.s * 0.52; for (const p of plates) if (x + e > p.x && x - e < p.x + p.w && y + e > p.y && y - e < p.y + p.h) x = p.x + p.w * 0.5 < q.x ? Math.min(p.x + p.w + e, q.x + q.s * 0.6) : p.x - e; K.bubble(c, x, y, r * 1.3, CREAM, '#8a6a3c'); c.drawImage(cv, x - r, y - r, r * 2, r * 2); } }

      // yields last: nothing may cover them
      if (withYields && !v.playing) for (const i of visible) if (v.seen[i] && !cityOn.has(i) && !spotOn.has(i)) { const q = spot(i); if (on(q)) K.yieldPlates(c, box, yieldsAt(s, me == null ? 0 : me, i), q.x, lowY(q, k), q.s * (k < 0.8 ? 0.92 : 1)); }
      if (placing && placing.spots) { const col = FT.render.QUARTER[placing.id] || CREAM, plan = orders && orders.cities && orders.cities[placing.city], home = s.cities[placing.city], chosen = plan && plan.place && plan.place[placing.id] != null ? plan.place[placing.id] : home && home.place ? home.place[placing.id] : null;
        placing.spots.forEach((p, n) => { if (!exists(p.tile)) return; const q = spot(p.tile); if (!on(q)) return; const r = clamp(q.s * 0.22, 8, 18), y = q.y - q.s * k * 0.36; if (p.tile === chosen) { c.lineWidth = r * 0.5; c.strokeStyle = INK; c.beginPath(); c.arc(q.x, y, r * 1.35, 0, TAU); c.stroke(); c.lineWidth = r * 0.3; c.strokeStyle = '#ffcf4a'; c.stroke(); } K.bubble(c, q.x, y, r, col, CREAM); K.glyph(c, n ? placing.id : 'star', q.x, y, r * 1.25, n ? CREAM : '#ffe08a', col); K.yieldPlates(c, box, p.y || {}, q.x, lowY(q, k), q.s); }); }
      for (const [n, x, y, R] of tags) K.label(c, '-' + n, x, y, clamp(R * 0.36, 15, 26), '#ffe3d6', '#8e1b14');
      for (const e of pops) { const p = (t - e.t0) / e.ms; if (p >= 0 && p < 1) draw(c, e, p); }
    }

    // --- short things ---
    const blob = (c, x, y, a, b) => { c.beginPath(); c.ellipse(x, y, a, b, 0, 0, TAU); c.fill(); };
    function draw(c, e, p) {
      const q = ctx.project(e.x, e.y, e.z, A), { x, y, s: R } = q; if (q.behind) return;
      if (e.k === 'num') { const z = clamp(R * 0.4, 16, 32) * (p < 0.12 ? 0.6 + p * 4 : 1.08); c.globalAlpha = p > 0.65 ? (1 - p) / 0.35 : 1; const Z = Math.round(clamp(R * 0.4, 16, 32) * 1.08 * box.dpr), n = box.size(Z * (e.text.length * 0.75 + 1)), cv = box.get('n' + e.text + e.color + n, n, n, g => { g.lineJoin = 'round'; K.label(g, e.text, 0, 0, Z, e.color || '#fff3e2', e.edge || '#8e1b14'); }); /* written once, then only made bigger */ if (cv) { const w = n / Z * z; c.drawImage(cv, x + (e.shift || 0) * z * 1.5 - w / 2, y - R * ((e.low ? -0.1 : 0.35) + 0.5 * (1 - (1 - p) * (1 - p))) - w / 2, w, w); } }
      else if (e.k === 'icon') { const z = clamp(R * 0.62, 24, 46), up = clamp(p * 1.6, 0, 1), yy = y - R * (0.85 + 0.35 * up * (2 - up)); if (e.id === 'pillage' || e.color) { const col = e.color || RED, y1 = e.color ? yy - z * 0.55 : yy; /* over the name of the city */ c.globalAlpha = p > 0.7 ? (1 - p) / 0.3 : 1; K.bubble(c, x, y1, z * 0.46, CREAM, col); K.glyph(c, e.id, x, y1, z * 0.56, col, CREAM); c.globalAlpha = 1; return; } const n = box.size(Math.round(z * box.dpr)), cv = box.get('i' + e.id + n, n, n, g => { g.translate(-n / 2, -n / 2); K.paintIcon(g, e.id, n); }); if (cv) { c.globalAlpha = p > 0.7 ? (1 - p) / 0.3 : 1; c.drawImage(cv, x - z / 2, yy - z / 2, z, z); } }
      else if (e.k === 'burst') { c.globalAlpha = 1 - p; const r0 = R * (0.08 + p * 0.2), r1 = R * (0.2 + p * 0.3); c.lineCap = 'round'; for (const [col, w] of [['#7a1d10', R * 0.07], ['#ffd76a', R * 0.035]]) { c.strokeStyle = col; c.lineWidth = w * (1 - p * 0.5); c.beginPath(); for (let n = 0; n < 9; n++) { const a = n * TAU / 9 + 0.3, l = n % 2 ? 1 : 0.72; c.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0); c.lineTo(x + Math.cos(a) * r1 * l, y + Math.sin(a) * r1 * l); } c.stroke(); } }
      else if (e.k === 'puff') for (let n = 0; n < 6; n++) { const a = n * TAU / 6 + 0.4, d = R * 0.34 * p; c.globalAlpha = 0.5 * (1 - p); c.fillStyle = n % 2 ? '#efe3c8' : '#cdbb97'; blob(c, x + Math.cos(a) * d, y + Math.sin(a) * d * 0.6, R * (0.09 + p * 0.1), R * (0.07 + p * 0.08)); }
      else if (e.k === 'ring') { c.globalAlpha = 1 - p; c.lineWidth = R * 0.1 * (1 - p) + 1; c.strokeStyle = e.color; c.beginPath(); c.ellipse(x, y, R * (0.4 + p * 0.8), R * (0.4 + p * 0.8) * flat(), 0, 0, TAU); c.stroke(); }
      else if (e.k === 'shot') { const b = ctx.project(e.to[0], e.to[1], e.to[2], { x: 0, y: 0, s: 1 }), cx = (x + b.x) / 2, cy = Math.min(y, b.y) - Math.hypot(b.x - x, b.y - y) * 0.3, at = u => [(1 - u) * (1 - u) * x + 2 * u * (1 - u) * cx + u * u * b.x, (1 - u) * (1 - u) * y + 2 * u * (1 - u) * cy + u * u * b.y]; for (let n = 5; n >= 0; n--) { const [m, o] = at(Math.max(0, p - n * 0.045)); c.globalAlpha = n ? 0.4 - n * 0.06 : 1; c.fillStyle = n ? '#fff3cf' : INK; blob(c, m, o, R * (n ? 0.04 : 0.055), R * (n ? 0.04 : 0.055)); } }
      c.globalAlpha = 1;
    }
    // Badges and plates stand above their tile, over the one behind it: a click on them means what is written there. In the order they were drawn.
    // While a tile for a district is chosen only the ground counts.
    const signs = []; ctx.signAt = (x, y) => { if (v && !v.playing && v.view.placing) return -1; for (let i = signs.length - 1; i >= 0; i--) { const b = signs[i]; if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b.tile; } return -1; };
    ctx.pop = e => { e.t0 = e.t0 || now(); pops.push(e); ctx.repaint(); };
    ctx.plain = (kind, x, y, z, o) => {
      const t0 = now() + (o.delay || 0), k = kind === 'hit' ? 'burst' : kind === 'ring' ? 'ring' : kind === 'shot' ? 'shot' : kind === 'death' || kind === 'blast' || kind === 'build' || kind === 'splash' ? 'puff' : null; if (!k) return;
      ctx.pop({ k, x, y, z, t0, ms: k === 'burst' ? 320 : k === 'ring' ? 800 : k === 'shot' ? Math.max(60, o.ms || 200) : 560, color: o.color, to: o.to });
    };

    return {
      view(n) { v = n; }, overlay,
      update() { if (!pops.length) return false; const t = now(); pops = pops.filter(e => t < e.t0 + e.ms); ctx.repaint(); return true; },
      skip() { pops = []; }, free() { clearTimeout(zoomEnd); box.drop(); },
    };
  }

  GL.overlay = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
