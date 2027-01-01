// Turn resolution. Takes a state and both players' orders, returns a new state and what happened.
// Everything the two players compete for is decided at the same moment, never "player 0 first".
// What only the long game has is in engine-long.js and hangs on here as L (null in the short game).
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex, R = FT.rules;
  let N, L;                       // of the live mode
  const refresh = () => { N = HEX.N; L = D.MODE === 'long' ? FT.engineLong : null; };
  refresh();
  FT.onMode(refresh);
  const BEFORE = -1, AFTER = 99;  // event steps outside the movement
  const MAX_QUEUE = 30;           // nobody plans further; keeps junk orders small

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const isTile = i => Number.isInteger(i) && i >= 0 && i < N;
  const clone = o => JSON.parse(JSON.stringify(o));
  // Objects with whole-number keys always list them in ascending order.
  const unitsIn = st => Object.values(st.units);
  const citiesIn = st => Object.values(st.cities);
  const solid = t => !D.TERRAIN[t.t].impassable && !(t.f && D.FEATURES[t.f].impassable);
  // Tile order as seen from the player's own side, so ties are mirrored too.
  const side = (p, i) => p === 1 ? N - 1 - i : i;
  const nearestFirst = (p, from) => (a, b) => HEX.dist(a, from) - HEX.dist(b, from) || side(p, a) - side(p, b);

  // ---------- New game ----------

  function newUnit(st, owner, type, at, rank) {
    const id = st.nextId++;
    const u = st.units[id] = { id, owner, type, at, hp: 100, fort: 0, dest: null, sleep: false, rank };
    if (L) L.newUnit(st, u);
    return u;
  }

  function createGame(config) {
    FT.useMode(config.mode);
    const map = FT.map.generate(config.seed);
    const st = {
      v: D.VERSION, seed: config.seed, turn: 1, maxTurns: D.MAX_TURNS, W: D.W, H: D.H,
      tiles: map.tiles.map(t => ({ t: t.t, f: t.f || null, r: t.r || null, hut: t.hut || null, owner: null })),
      players: [0, 1].map(id => {
        const c = config.players[id];
        return {
          id, name: String(c.name || ''), civ: has(D.CIVS, c.civ) ? c.civ : Object.keys(D.CIVS)[0],
          handicap: Math.max(0, Math.min(5, Math.floor(Number(c.handicap)) || 0)),
          gold: D.START.gold, techs: [], progress: {}, research: null, queue: [], overflow: 0,
          explored: new Array(N).fill(0), kills: 0, wonders: [], met: false, score: 0,
        };
      }),
      cities: {}, units: {}, wondersBuilt: {}, nextId: 1, winner: null, winType: null,
    };
    if (L) L.newGame(st);
    for (const p of [0, 1]) {
      const start = map.starts[p];
      const spots = HEX.within(start, 2).filter(i => solid(st.tiles[i])).sort(nearestFirst(p, start));
      D.START.units.forEach((type, k) => newUnit(st, p, type, spots[k], 0));
    }
    if (L) L.neutrals(st, map, config);
    for (const p of [0, 1]) {
      st.players[p].explored = R.visible(st, p);
      st.players[p].score = R.score(st, p).total;
    }
    return st;
  }

  const emptyOrders = () => ({ units: {}, cities: {}, research: null });

  // ---------- Events and sight ----------

  // owners always see the event, others only if they see one of the tiles before or after the step.
  function emit(ctx, ev, owners, tiles) {
    ev.see = [0, 1].map(p => owners.includes(p) || tiles.some(i => !!ctx.vis[p][i]));
    ctx.events.push(ev);
    if (tiles.length) ctx.unsettled.push({ ev, tiles });
  }

  function look(ctx) {
    const { st } = ctx;
    ctx.vis = [R.visible(st, 0), R.visible(st, 1)];
    for (const p of [0, 1]) {
      const explored = st.players[p].explored;
      for (let i = 0; i < N; i++) if (ctx.vis[p][i]) explored[i] = 1;
    }
    for (const { ev, tiles } of ctx.unsettled) {
      for (const p of [0, 1]) ev.see[p] = ev.see[p] || tiles.some(i => !!ctx.vis[p][i]);
    }
    ctx.unsettled = [];
    if (!st.players[0].met) {
      const seen = x => x.owner < 2 && !!ctx.vis[1 - x.owner][x.at];
      ctx.met = ctx.met || unitsIn(st).some(seen) || citiesIn(st).some(seen);
    }
  }

  // ---------- Phase 1: instant orders ----------

  function cleanResearch(st, p, list) {
    const known = new Set(st.players[p].techs), out = [];
    for (const id of list.slice(0, 100)) {
      if (typeof id !== 'string' || !has(D.TECHS, id) || known.has(id)) continue;
      if (!D.TECHS[id].needs.every(n => known.has(n))) continue;
      known.add(id);
      out.push(id);
    }
    return out;
  }

  // Can work on this item go on? Units keep going even when a newer type exists.
  function canContinue(st, city, id) {
    if (L) return L.canContinue(st, city, id);
    if (has(D.UNITS, id)) return true;
    if (has(D.BUILDINGS, id)) {
      const needs = D.BUILDINGS[id].needs;
      return !city.buildings.includes(id) && (!needs || city.buildings.includes(needs));
    }
    return !(st.wondersBuilt[id] || []).length;
  }

  function cleanQueue(st, city, list, buy) {
    if (L) return L.cleanQueue(st, city, list.slice(0, MAX_QUEUE), buy);
    const options = new Map(R.buildOptions(st, city).map(o => [o.id, o])), out = [];
    for (const id of list.slice(0, MAX_QUEUE)) {
      if (typeof id !== 'string') continue;
      const o = options.get(id), building = has(D.BUILDINGS, id) ? D.BUILDINGS[id] : null;
      if (!has(D.UNITS, id) && out.includes(id)) continue;
      // Fine to plan ahead: a settler before the city is big enough, a university behind its library.
      const later = o && (id === 'settler' || (building && building.needs && (out.includes(building.needs) || building.needs === buy)));
      if ((o && o.ok) || later || (city.queue.includes(id) && canContinue(st, city, id))) out.push(id);
    }
    return out;
  }

  function buyItem(ctx, city, id) {
    const { st } = ctx, pl = st.players[city.owner];
    const o = R.buildOptions(st, city).find(x => x.id === id);
    if (!o || !o.ok || o.buy === null || o.buy > pl.gold) return;
    pl.gold -= o.buy;
    // The purchase finishes what was already in work.
    if (o.kind !== 'unit') city.queue = city.queue.filter(x => x !== id);
    else if (city.queue[0] === id && city.stored[id]) city.queue.shift();
    delete city.stored[id];
    ctx.bought.push({ city, id });
  }

  // Free tiles go to the nearest claiming city; two owners equally near: nobody.
  function claimTiles(st, claims) {
    const wanted = new Map(), gained = new Set();
    for (const { city, radius } of claims) {
      for (const i of HEX.within(city.at, radius)) {
        if (st.tiles[i].owner !== null && i !== city.at) continue;
        const d = HEX.dist(i, city.at), w = wanted.get(i);
        if (!w || d < w.d) wanted.set(i, { d, city, tie: false });
        else if (d === w.d && city.owner !== w.city.owner) w.tie = true;
      }
    }
    for (const [i, w] of wanted) {
      if (w.tie || st.tiles[i].owner === w.city.id) continue;
      st.tiles[i].owner = w.city.id;
      gained.add(w.city);
    }
    return gained;
  }

  function cityName(st, p) {
    const names = D.CIVS[st.players[p].civ].cities;
    const mine = citiesIn(st).filter(c => c.founder === p).map(c => c.name);
    return names.find(n => !mine.includes(n)) || names[mine.length % names.length] + ' ' + (Math.floor(mine.length / names.length) + 1);
  }

  function foundCities(ctx, settlers) {
    const { st } = ctx;
    const ready = settlers.filter(u => R.canFound(st, u).ok), fresh = [];
    for (const u of ready) {
      const p = u.owner;
      if (fresh.some(c => c.owner === p && HEX.dist(c.at, u.at) < D.CITY.minDistance)) continue;
      const id = st.nextId++;
      const city = st.cities[id] = {
        id, owner: p, founder: p, capital: !citiesIn(st).some(c => c.founder === p), name: cityName(st, p), at: u.at,
        pop: 1, food: 0, hp: 0, buildings: [], queue: [], stored: {}, overflow: 0,
        focus: 'balanced', worked: [], hitTurn: 0, foundedTurn: st.turn,
      };
      if (L) L.newCity(st, city);
      city.hp = R.cityMaxHp(st, city);
      delete st.units[u.id];
      fresh.push(city);
    }
    claimTiles(st, fresh.map(city => ({ city, radius: 1 })));
    for (const c of fresh) emit(ctx, { k: 'found', step: BEFORE, city: c.id, at: c.at, owner: c.owner }, [c.owner], [c.at]);
  }

  function instantOrders(ctx, orders) {
    const { st } = ctx, settlers = [], upgrades = [], disbanded = [];
    for (const pl of st.players) {
      const o = orders[pl.id];
      if (Array.isArray(o.research)) {
        const list = cleanResearch(st, pl.id, o.research);
        pl.research = list.length ? list[0] : null;
        pl.queue = list.slice(1);
      }
    }
    for (const c of citiesIn(st)) {
      if (c.owner === 2) continue;
      const all = orders[c.owner].cities, o = has(all, c.id) ? all[c.id] : null;
      if (!isObj(o)) continue;
      if (L) L.cityOrder(st, c, o);
      if (Array.isArray(o.queue)) c.queue = cleanQueue(st, c, o.queue, o.buy);
      if (['balanced', 'food', 'production', 'gold', 'science'].includes(o.focus)) c.focus = o.focus;
      if (typeof o.buy === 'string') buyItem(ctx, c, o.buy);
    }
    for (const u of unitsIn(st)) {
      if (u.owner === 2) continue;
      const all = orders[u.owner].units, o = has(all, u.id) ? all[u.id] : null;
      if (!isObj(o) || (L && L.unitOrder(ctx, u, o))) continue;
      const rest = () => { u.dest = null; u.fort = 0; u.sleep = false; };
      if (o.t === 'move' && isTile(o.dest) && o.dest !== u.at) { rest(); u.dest = o.dest; }
      else if (o.t === 'attack' && R.canMelee(u) && enemySeen(ctx, u.owner, o.target)) { rest(); ctx.attacks.set(u.id, o.target); }
      else if (o.t === 'shoot' && R.isRanged(u) && !(L && R.embarked(st, u)) && enemySeen(ctx, u.owner, o.target)
        && HEX.dist(u.at, o.target) <= D.UNITS[u.type].rng) { rest(); ctx.shots.set(u.id, o.target); }
      else if (o.t === 'fortify' && R.isMilitary(u)) { u.dest = null; u.sleep = false; ctx.fortified.add(u.id); }
      else if (o.t === 'sleep') { u.dest = null; u.sleep = true; }
      else if (o.t === 'stop') rest();
      else if (o.t === 'upgrade') upgrades.push(u);
      else if (o.t === 'found' && u.type === 'settler') settlers.push(u);
      else if (o.t === 'disband' && !R.shielded(st, u)) disbanded.push(u);
    }
    // Only now, so that every order above was checked against the same board.
    for (const u of disbanded) {
      delete st.units[u.id];
      emit(ctx, { k: 'disband', step: BEFORE, unit: u.id, p: u.owner }, [u.owner], []);
    }
    for (const u of upgrades) {
      const up = R.upgradeCost(st, u);
      if (!up || !up.ok || up.gold > st.players[u.owner].gold) continue;
      st.players[u.owner].gold -= up.gold;
      u.type = up.to; u.dest = null; u.fort = 0; u.sleep = false;
      ctx.busy.add(u.id);
    }
    foundCities(ctx, settlers);
    if (L) L.afterOrders(ctx, orders);
    for (const c of citiesIn(st)) c.worked = R.autoWork(st, c);
  }

  // ---------- Fighting ----------

  function enemyOn(st, p, i) {
    const city = R.cityAt(st, i);
    if (city && city.owner !== p) return { city, unit: null };
    const unit = R.groundAt(st, i);
    return unit && unit.owner !== p ? { city: null, unit } : null;
  }
  // The same, but only what may be attacked.
  function foeOn(st, p, i) {
    const foe = enemyOn(st, p, i);
    return foe && foe.unit && R.shielded(st, foe.unit) ? null : foe;
  }
  const enemySeen = (ctx, p, i) => isTile(i) && !!ctx.vis[p][i] && !!foeOn(ctx.st, p, i);

  function killUnit(ctx, u, by, owner, step) {
    const { st } = ctx;
    R.playerOf(st, owner).kills++;
    if (L) L.killed(ctx, owner);
    if (by && owner !== 2) by.rank = Math.min(D.COMBAT.maxRank, by.rank + 1);
    delete st.units[u.id];
    emit(ctx, { k: 'die', step, unit: u.id, type: u.type, owner: u.owner, at: u.at, by: by ? by.id : null }, [0, 1], [u.at]);
  }

  // hits: { unit | city: who is hit, dmg, by: unit or null for a city, owner, melee }. All land at once.
  // The kill goes to whoever did the most damage.
  function applyHits(ctx, hits, step) {
    const { st } = ctx, perUnit = new Map();
    for (const h of hits) {
      if (h.city) {
        // Barbarians never bring a city down.
        h.city.hp = Math.max(h.owner === 2 ? Math.min(1, h.city.hp) : 0, h.city.hp - h.dmg);
        h.city.hitTurn = st.turn;
        if (h.city.minor) h.city.anger[h.owner] = st.turn;
      } else {
        h.unit.hp -= h.dmg;
        if (!perUnit.has(h.unit)) perUnit.set(h.unit, []);
        perUnit.get(h.unit).push(h);
      }
    }
    const dead = [...perUnit.keys()].filter(u => u.hp <= 0).sort((a, b) => a.id - b.id);
    for (const u of dead) {
      const top = perUnit.get(u).sort((a, b) => b.dmg - a.dmg || (a.by ? a.by.id : 0) - (b.by ? b.by.id : 0))[0];
      if (top.melee && !R.isMilitary(u)) R.playerOf(st, top.owner).gold += D.COMBAT.civilianBounty;
      killUnit(ctx, u, top.by, top.owner, step);
    }
  }

  // Both strike at the same moment, nobody defends: clashes and units that attack each other.
  function exchange(st, a, b) {
    if (R.shielded(st, a) || R.shielded(st, b)) return { dmgA: 0, dmgB: 0 };
    const armedA = R.isMilitary(a), armedB = R.isMilitary(b), all = D.COMBAT.maxDamage;
    if (L && !L.armed(a) && !L.armed(b) && !(armedA && armedB)) return { dmgA: 0, dmgB: 0 };
    if (!armedA || !armedB) return { dmgA: armedB ? all : 0, dmgB: armedA ? all : 0 };
    const sa = R.strength(st, a, { role: 'attack', vs: b, at: b.at, from: a.at }).total;
    const sb = R.strength(st, b, { role: 'attack', vs: a, at: a.at, from: b.at }).total;
    return { dmgA: R.damage(sb - sa), dmgB: R.damage(sa - sb) };
  }
  const exchangeHits = (a, b, x) => [
    { unit: a, dmg: x.dmgA, by: b, owner: b.owner, melee: true },
    { unit: b, dmg: x.dmgB, by: a, owner: a.owner, melee: true },
  ].filter(h => h.dmg > 0);

  // ---------- Phase 2: ranged fire ----------

  function rangedFire(ctx) {
    const { st } = ctx, hits = [];
    const shot = (shooter, foe, dmg, at, from, back) => {
      const isUnit = has(shooter, 'type'), to = foe.city || foe.unit;
      hits.push({ unit: foe.unit, city: foe.city, dmg, by: isUnit ? shooter : null, owner: shooter.owner, melee: false });
      const ev = {
        k: 'shot', step: BEFORE, from, to: at, [isUnit ? 'unit' : 'city']: shooter.id,
        target: foe.city ? 'city' : 'unit', id: to.id, dmg,
      };
      if (back) {                 // anti-aircraft fire
        ev.back = back;
        hits.push({ unit: shooter, dmg: back, by: null, owner: to.owner, melee: false });
      }
      emit(ctx, ev, [0, 1], [from, at]);
    };
    for (const [id, target] of ctx.shots) {
      const u = st.units[id], foe = foeOn(st, u.owner, target);
      ctx.busy.add(id);
      if (foe) { const r = R.previewCombat(st, u, target); shot(u, foe, r.dmg, target, u.at, r.back); }
    }
    for (const c of citiesIn(st)) {
      if (c.owner === 2) continue;   // city-states have their own moment later
      const guns = L ? R.strikeTiles(c) : c.buildings.some(b => D.BUILDINGS[b].strike) ? [c.at] : [];
      for (const from of guns) {
        const prey = unitsIn(st).filter(u => u.owner !== c.owner && ctx.vis[c.owner][u.at]
          && HEX.dist(u.at, from) <= D.CITY.strikeRange && !R.isAir(u) && !R.cityAt(st, u.at) && !R.shielded(st, u)).sort((a, b) => a.hp - b.hp || a.id - b.id)[0];
        if (!prey) continue;
        const att = R.cityStrength(st, c, { noGarrison: true }).total;
        const def = R.strength(st, prey, { role: 'defend', vs: c, at: prey.at, from }).total;
        shot(c, { unit: prey, city: null }, R.damage(att - def), prey.at, from, 0);
      }
    }
    applyHits(ctx, hits, BEFORE);
  }

  // ---------- Phase 3: movement ----------
  // A unit's real place is always unit.at, one unit per tile. While it passes through a friend, mover.pos
  // runs ahead and unit.at stays on the last free tile, which nobody else can take. So a unit that gets
  // stuck on top of a friend is simply still on its last free tile.

  function planMoves(ctx) {
    const { st } = ctx, movers = [];
    for (const u of unitsIn(st)) {
      const target = ctx.attacks.has(u.id) ? ctx.attacks.get(u.id) : null;
      const goal = target !== null ? target : u.dest;
      if (goal === null) continue;
      if (R.isAir(u)) { L.rebase(ctx, u); continue; }
      const way = R.findPath(st, u, goal, { attack: target !== null, vis: ctx.vis[u.owner] });
      if (!way || !way.path.length) { u.dest = null; continue; }
      movers.push({ u, target, start: u.at, path: way.path, k: 0, pos: u.at, left: R.movesOf(st, u), fresh: true, active: true, legs: [], result: null });
    }
    return movers;
  }

  function halt(m) { m.active = false; m.u.dest = null; }

  function land(ctx, m, to) {
    const { u } = m, tile = ctx.st.tiles[to];
    ctx.events.push(...m.legs);
    m.legs = [];
    u.at = m.pos = to;
    ctx.busy.add(u.id);
    if (u.dest === to) u.dest = null;
    if (tile.hut) {
      ctx.huts.push({ p: u.owner, at: to, id: tile.hut });
      tile.hut = null;
    }
    if (L) L.landed(ctx, u);
  }

  function advance(ctx, m, step, landing) {
    const { u } = m, from = m.pos, to = m.path[m.k];
    m.left = R.stepFrom(ctx.st, u, from, to, m.left, m.fresh);
    m.fresh = false;
    m.k++;
    if (landing) land(ctx, m, to);
    m.pos = to;
    emit(ctx, { k: 'move', step, unit: u.id, from, to }, [u.owner], [from, to]);
    // A leg on top of a friend only counts once the unit gets off again.
    if (!landing) m.legs.push(ctx.events.pop());
    if (m.k >= m.path.length) m.active = false;
  }

  // The friend underneath has left: the unit passing through now really stands there.
  function settle(ctx, movers) {
    const { st } = ctx, waiting = new Map();
    for (const m of movers) {
      if (!st.units[m.u.id] || m.pos === m.u.at || R.groundAt(st, m.pos) || enemyOn(st, m.u.owner, m.pos)) continue;
      if (!waiting.has(m.pos)) waiting.set(m.pos, []);
      waiting.get(m.pos).push(m);
    }
    for (const [tile, list] of waiting) if (list.every(m => m.u.owner === list[0].u.owner)) land(ctx, list[0], tile);
  }

  // Next tile is possible at all and affordable. New ground may turn out to be a mountain: then look for a way round.
  function readyToStep(ctx, m) {
    const { st } = ctx, { u } = m;
    if (R.moveCost(st, u, m.path[m.k]) === Infinity) {
      const goal = m.path[m.path.length - 1];
      const way = m.pos === u.at ? R.findPath(st, u, goal, { attack: m.target !== null, vis: ctx.vis[u.owner] }) : null;
      if (!way || !way.path.length) { halt(m); return false; }
      m.path = way.path; m.k = 0;
    }
    if (R.stepFrom(st, u, m.pos, m.path[m.k], m.left, m.fresh) >= 0) return true;
    m.active = false;
    return false;
  }

  function captureCity(ctx, city, p, by, from, step) {
    const { st } = ctx, loser = city.owner, inside = R.groundAt(st, city.at);
    if (inside) killUnit(ctx, inside, by, p, step);
    if (city.capital) ctx.capitalLost[loser] = true;
    city.owner = p;
    city.pop = Math.max(1, Math.floor(city.pop / 2));
    city.hp = D.CITY.captureSetsHp;
    city.food = 0;
    const gone = D.CITY.captureLoses || ['walls', 'castle', 'barracks'];
    city.buildings = city.buildings.filter(b => !gone.includes(b));
    city.queue = [];
    city.stored = {};
    city.overflow = 0;
    city.focus = 'balanced';
    if (L) L.captured(ctx, city, loser, by, step);
    city.worked = R.autoWork(st, city);
    ctx.bought = ctx.bought.filter(b => b.city !== city);
    emit(ctx, { k: 'capture', step, city: city.id, from, to: p, at: city.at }, [0, 1], [city.at]);
  }

  function fightStep(ctx, attackers, step) {
    const { st } = ctx, hits = [], fights = new Map();
    for (const m of attackers) fights.set(m.u.id, { m, foe: enemyOn(st, m.u.owner, m.target), dealt: 0 });
    for (const f of fights.values()) {
      const a = f.m.u, { city, unit: b } = f.foe, back = b ? fights.get(b.id) : null;
      const ev = { k: 'melee', step, a: a.id, b: b ? b.id : null, at: f.m.target, from: a.at, dmgA: 0, dmgB: 0 };
      if (back && back.foe.unit === a) {
        if (a.id > b.id) continue;
        const x = exchange(st, a, b);
        f.dealt = ev.dmgB = x.dmgB;
        back.dealt = ev.dmgA = x.dmgA;
        hits.push(...exchangeHits(a, b, x));
      } else {
        const r = R.previewCombat(st, a, f.m.target, a.at);
        f.dealt = ev.dmgB = r.dmg;
        ev.dmgA = r.back;
        hits.push({ unit: b, city, dmg: r.dmg, by: a, owner: a.owner, melee: true });
        if (r.back) hits.push({ unit: a, dmg: r.back, by: b, owner: (b || city).owner, melee: true });
        if (city) ev.city = city.id;
      }
      ctx.busy.add(a.id);
      if (b) ctx.busy.add(b.id);
      emit(ctx, ev, [0, 1], [a.at, f.m.target]);
    }
    applyHits(ctx, hits, step);

    const byTile = new Map();
    for (const f of fights.values()) {
      halt(f.m);
      if (!st.units[f.m.u.id]) continue;
      if (!byTile.has(f.m.target)) byTile.set(f.m.target, []);
      byTile.get(f.m.target).push(f);
    }
    const winners = [];
    for (const list of byTile.values()) {
      const { city, unit } = list[0].foe;
      if (city ? city.hp > 0 : !!st.units[unit.id]) continue;
      list.sort((x, y) => y.dealt - x.dealt || x.m.u.id - y.m.u.id);
      winners.push({ list, city, best: list.length === 1 || list[0].dealt > list[1].dealt ? list[0].m : null });
    }
    // Cities fall first: a garrison that won its own fight outside still goes down with its city.
    for (const w of winners) if (w.city) captureCity(ctx, w.city, w.list[0].m.u.owner, w.best ? w.best.u : null, w.city.owner, step);
    for (const { best: m } of winners) {
      if (!m || !st.units[m.u.id]) continue;
      const from = m.u.at;
      land(ctx, m, m.target);
      emit(ctx, { k: 'move', step, unit: m.u.id, from, to: m.target }, [m.u.owner], [from, m.target]);
    }
  }

  // Decides for every mover: 'land' on the next tile, 'hop' onto a friend that stays there,
  // 'block' by an enemy, or 'clash'. A tile's fate only depends on whether its present unit gets away,
  // so tiles are settled from the front of each column backwards; what remains are closed rings.
  function decideMoves(st, movers) {
    const next = m => m.path[m.k];
    const standing = new Map(unitsIn(st).filter(u => !R.isAir(u)).map(u => [u.at, u])), moverOf = new Map(movers.map(m => [m.u.id, m]));
    const clashes = [], entering = new Map(), lanes = new Map();
    for (const m of movers) {
      m.result = null;
      const lane = m.pos * N + next(m);
      if (!lanes.has(lane)) lanes.set(lane, []);
      lanes.get(lane).push(m);
    }
    const firstOf = (list, p) => list.find(m => m.u.owner === p);
    const clash = (all, at) => {
      for (const m of all) m.result = 'clash';
      clashes.push({ a: firstOf(all, 0).u, b: firstOf(all, 1).u, at });
    };
    const mixed = list => !!firstOf(list, 0) && !!firstOf(list, 1);

    for (const m of movers) {
      if (m.result) continue;
      const against = (lanes.get(next(m) * N + m.pos) || []).filter(x => x.u.owner !== m.u.owner);
      const along = lanes.get(m.pos * N + next(m)).filter(x => x.u.owner === m.u.owner);
      if (against.length) clash(along.concat(against), m.u.owner === 0 ? next(m) : m.pos);
    }
    for (const m of movers) {
      if (m.result) continue;
      const city = R.cityAt(st, next(m));
      if (city && city.owner !== m.u.owner) { m.result = 'block'; continue; }
      if (!entering.has(next(m))) entering.set(next(m), []);
      entering.get(next(m)).push(m);
    }
    const open = (tile, first) => {
      const list = entering.get(tile);
      entering.delete(tile);
      if (mixed(list)) { clash(list, tile); return; }
      for (const m of list) m.result = m === (first || list[0]) ? 'land' : 'hop';
    };
    const inFront = m => { const u = standing.get(next(m)); return u ? moverOf.get(u.id) : undefined; };

    while (entering.size) {
      let progress = false;
      for (const [tile, list] of [...entering]) {
        const u = standing.get(tile), ahead = u ? moverOf.get(u.id) : null;
        if (!u || (ahead && ahead.result === 'land')) open(tile);
        else if (!ahead || ahead.result) {
          for (const m of list) m.result = m.u.owner === u.owner ? 'hop' : 'block';
          entering.delete(tile);
        } else continue;
        progress = true;
      }
      if (progress) continue;
      const seen = new Set();
      for (const start of movers) {
        if (start.result || seen.has(start)) continue;
        const trail = [];
        let m = start;
        while (!seen.has(m)) { seen.add(m); trail.push(m); m = inFront(m); }
        const ring = trail.includes(m) ? trail.slice(trail.indexOf(m)) : [];
        const contested = ring.filter(x => mixed(entering.get(next(x))));
        for (const x of contested.length ? contested : ring) open(next(x), x);
      }
    }
    return clashes;
  }

  function moveStep(ctx, movers, step) {
    const { st } = ctx, clashes = decideMoves(st, movers), hits = [];
    for (const c of clashes) {
      const x = exchange(st, c.a, c.b);
      hits.push(...exchangeHits(c.a, c.b, x));
      ctx.busy.add(c.a.id).add(c.b.id);
      emit(ctx, { k: 'clash', step, a: c.a.id, b: c.b.id, at: c.at, dmgA: x.dmgA, dmgB: x.dmgB }, [0, 1], [c.a.at, c.b.at, c.at]);
    }
    applyHits(ctx, hits, step);
    for (const m of movers) {
      if (m.result === 'land' || m.result === 'hop') advance(ctx, m, step, m.result === 'land');
      else halt(m);
    }
  }

  function movement(ctx) {
    const { st } = ctx, movers = planMoves(ctx);
    for (let step = 0; ; step++) {
      settle(ctx, movers);
      const going = movers.filter(m => m.active && st.units[m.u.id] && readyToStep(ctx, m));
      const striking = going.filter(m => m.path[m.k] === m.target && foeOn(st, m.u.owner, m.target));
      // Nobody strikes from on top of a friend; the friend may still be about to leave.
      const attackers = striking.filter(m => m.pos === m.u.at);
      if (attackers.length) fightStep(ctx, attackers, step);
      const walking = going.filter(m => !striking.includes(m) && st.units[m.u.id]);
      if (walking.length) moveStep(ctx, walking, step);
      look(ctx);
      if (!attackers.length && !walking.length) break;
    }
    for (const m of movers) {
      const { u } = m;
      if (!st.units[u.id] || u.dest === null) continue;
      // A friend stays put on its goal or in its only way: that is as far as it goes, the player decides again.
      // In the long game it waits for a friend in its way that is on the move itself.
      if ((u.at === m.start && !(L && L.queuing(ctx, m))) || m.pos === u.dest) { u.dest = null; continue; }
      // What it sees now sends it back where it came from. Going on by itself, it could walk to and fro for ever.
      const way = R.findPath(st, u, u.dest, { vis: ctx.vis[u.owner] });
      if (!way || way.path.includes(m.start)) u.dest = null;
    }
  }

  // ---------- New units on the map ----------

  // requests: { owner, at }. Returns a tile or null for each. If both players would get the same tile, neither does.
  // fits(request, tile): ground it can stand on.
  function placeUnits(st, requests, fits) {
    fits = fits || ((r, i) => solid(st.tiles[i]));
    const banned = new Set();
    for (;;) {
      const taken = new Map(), out = [];
      let clash = false;
      for (const u of unitsIn(st)) if (!R.isAir(u)) taken.set(u.at, null);
      for (const r of requests) {
        const free = HEX.within(r.at, 2).filter(i => {
          const city = R.cityAt(st, i);
          return fits(r, i) && !banned.has(i) && !st.tiles[i].hut && (!city || city.owner === r.owner)
            && (!taken.has(i) || (taken.get(i) !== null && taken.get(i) !== r.owner));
        }).sort(nearestFirst(r.owner, r.at));
        const spot = free.length ? free[0] : null;
        if (spot !== null && taken.has(spot)) { banned.add(spot); clash = true; }
        if (spot !== null) taken.set(spot, r.owner);
        out.push(spot);
      }
      if (!clash) return out;
    }
  }

  // ---------- Phase 5: huts ----------

  function openHuts(ctx) {
    const { st } = ctx, found = [];
    for (const h of ctx.huts) {
      const hut = D.HUTS[h.id], pl = st.players[h.p];
      emit(ctx, { k: 'hut', step: AFTER, p: h.p, at: h.at, id: h.id }, [h.p], [h.at]);
      if (hut.gold) pl.gold += hut.gold;
      if (hut.science) pl.overflow += hut.science;
      if (hut.culture) pl.culture += hut.culture;
      if (hut.unit) found.push({ owner: h.p, at: h.at, type: hut.unit });
      if (hut.pop) {
        const city = R.citiesOf(st, h.p).sort((a, b) => HEX.dist(a.at, h.at) - HEX.dist(b.at, h.at) || a.id - b.id)[0];
        if (city) {
          city.pop += hut.pop;
          city.worked = R.autoWork(st, city);   // so the newcomer finds food this turn
          emit(ctx, { k: 'grow', step: AFTER, city: city.id, pop: city.pop }, [h.p], []);
        } else pl.gold += D.HUTS.gold.gold;
      }
    }
    placeUnits(st, found).forEach((at, k) => { if (at !== null) newUnit(st, found[k].owner, found[k].type, at, 0); });
  }

  // ---------- Phase 6: economy ----------

  function growCity(ctx, c, y) {
    c.food += y.surplus;
    if (c.food < 0) {
      c.food = 0;
      if (c.pop > 1) {
        c.pop--;
        emit(ctx, { k: 'starve', step: AFTER, city: c.id }, [c.owner], []);
      }
    } else if (c.food >= y.growNeed) {
      c.food -= y.growNeed;
      c.pop++;
      emit(ctx, { k: 'grow', step: AFTER, city: c.id, pop: c.pop }, [c.owner], []);
    }
  }

  // Asks for a new unit; false if the city is too small for a settler right now.
  function orderUnit(orders, city, id, bought) {
    if (id === 'settler') {
      if (city.pop < D.SETTLER.minPop) return false;
      city.pop--;
    }
    orders.push({ city, id, bought, owner: city.owner, at: city.at });
    return true;
  }
  function postpone(st, city, id) {
    city.queue.unshift(id);
    city.stored[id] = R.itemCost(st, city, id);
  }

  function produce(ctx, yields) {
    const { st } = ctx, newUnits = [], finished = [];
    const told = (c, k, item) => emit(ctx, { k, step: AFTER, city: c.id, item }, [c.owner], []);
    for (const { city: c, id } of ctx.bought) {
      if (has(D.BUILDINGS, id)) { c.buildings.push(id); told(c, 'bought', id); }
      else if (!orderUnit(newUnits, c, id, true)) postpone(st, c, id);
    }
    for (const c of citiesIn(st)) {
      const perTurn = yields.get(c.id).total.p, pool = perTurn + c.overflow;
      while (c.queue.length && !canContinue(st, c, c.queue[0])) c.queue.shift();
      const id = c.queue[0];
      if (!id) { c.overflow = Math.min(pool, perTurn); continue; }
      const cost = R.itemCost(st, c, id), need = Math.max(0, cost - (c.stored[id] || 0));
      if (pool < need) { c.stored[id] = (c.stored[id] || 0) + pool; c.overflow = 0; continue; }
      c.stored[id] = cost;
      c.overflow = Math.min(pool - need, perTurn);
      if (has(D.UNITS, id)) orderUnit(newUnits, c, id, false);
      else if (has(D.WONDERS, id)) finished.push({ city: c, id });
      else {
        c.queue.shift();
        delete c.stored[id];
        c.buildings.push(id);
        told(c, 'built', id);
      }
    }
    placeUnits(st, newUnits).forEach((at, k) => {
      const { city: c, id, bought } = newUnits[k];
      if (at === null) {
        if (id === 'settler') c.pop++;
        if (bought) postpone(st, c, id);
        return;
      }
      if (!bought) { c.queue.shift(); delete c.stored[id]; }
      const rank = R.isMilitary({ type: id }) ? c.buildings.reduce((n, b) => n + (D.BUILDINGS[b].unitRank || 0), 0) : 0;
      newUnit(st, c.owner, id, at, rank);
      told(c, bought ? 'bought' : 'built', id);
    });
    finishWonders(ctx, finished);
  }

  function finishWonders(ctx, finished) {
    const { st } = ctx;
    for (const pl of st.players) {
      let pct = -1;
      for (const c of R.citiesOf(st, pl.id)) {
        const id = c.queue[0];
        if (id && has(D.WONDERS, id) && D.WONDERS[id].victory) {
          pct = Math.max(pct, Math.min(100, Math.floor((c.stored[id] || 0) * 100 / R.itemCost(st, c, id))));
        }
      }
      if (pct >= 0) emit(ctx, { k: 'fair', step: AFTER, p: pl.id, pct }, [0, 1], []);
    }
    const drop = (c, id) => { c.queue = c.queue.filter(x => x !== id); delete c.stored[id]; };
    for (const { city: c, id } of finished) {
      const pl = st.players[c.owner];
      if (pl.wonders.includes(id)) continue;
      pl.wonders.push(id);
      if (L) L.wonderBuilt(ctx, c, id);
      st.wondersBuilt[id] = (st.wondersBuilt[id] || []).concat(pl.id).sort((a, b) => a - b);
      if (D.WONDERS[id].victory) ctx.fair[pl.id] = true;
      drop(c, id);
      emit(ctx, { k: 'wonder', step: AFTER, p: pl.id, id, city: c.id }, [0, 1], []);
    }
    for (const id of new Set(finished.map(f => f.id))) {
      for (const c of citiesIn(st)) {
        if (!c.queue.includes(id) && !has(c.stored, id)) continue;
        const gold = L ? L.leftOver(st, c, id) : c.stored[id] || 0;
        st.players[c.owner].gold += gold;
        drop(c, id);
        emit(ctx, { k: 'wonderLost', step: AFTER, p: c.owner, id, city: c.id, gold }, [c.owner], []);
      }
    }
  }

  function learn(ctx, science) {
    const { st } = ctx;
    // Costs use what the other player knew before this turn, so finishing at the same time gives no discount.
    const before = st.players.map(pl => ({ techs: pl.techs.slice() }));
    for (const pl of st.players) {
      const p = pl.id, view = Object.assign({}, st, { players: before.map((b, k) => k === p ? pl : Object.assign({}, st.players[k], b)) });
      let pool = pl.overflow + science[p];
      while (pl.research) {
        // need can be below 0 when the discount came late: the surplus goes on to the next tech.
        const id = pl.research, done = pl.progress[id] || 0, need = R.techCost(view, p, id) - done;
        if (pool < need) { if (pool) pl.progress[id] = done + pool; pool = 0; break; }
        pool -= need;
        delete pl.progress[id];
        pl.techs.push(id);
        pl.research = pl.queue.length ? pl.queue.shift() : null;
        emit(ctx, { k: 'tech', step: AFTER, p, id }, [p], []);
        if (L) L.once(ctx, p, D.TECHS[id].once, null);
      }
      pl.overflow = pool;
    }
  }

  function payUpkeep(ctx, p, earned) {
    const { st } = ctx, pl = st.players[p];
    pl.gold += earned - R.upkeep(st, p);
    if (pl.gold >= 0) return;
    pl.gold = 0;
    const cheapest = R.unitsOf(st, p).filter(R.isMilitary).sort((a, b) => D.UNITS[a.type].cost - D.UNITS[b.type].cost || a.id - b.id)[0];
    delete st.units[cheapest.id];
    emit(ctx, { k: 'disband', step: AFTER, unit: cheapest.id, p }, [p], []);
  }

  function recover(ctx) {
    const { st } = ctx, heal = D.COMBAT.heal, maxFort = D.COMBAT.fortify.length - 1;
    for (const u of unitsIn(st)) {
      const busy = ctx.busy.has(u.id), own = R.ownerAt(st, u.at) === u.owner;
      const rest = (own && R.cityAt(st, u.at) ? heal.city : own ? heal.own : heal.neutral) + (L ? L.healing(st, u) : 0);
      if (!busy) u.hp = Math.min(100, u.hp + rest);
      // fort 0 means "not fortified", so a unit attacked while digging in still gets its first level.
      if (u.sleep || u.fort > 0 || ctx.fortified.has(u.id)) u.fort = busy ? Math.max(1, u.fort) : Math.min(maxFort, u.fort + 1);
    }
    for (const c of citiesIn(st)) if (c.hitTurn !== st.turn) c.hp = Math.min(R.cityMaxHp(st, c), c.hp + D.CITY.heal);
  }

  function economy(ctx) {
    if (L) { L.economy(ctx); return; }
    const { st } = ctx, yields = new Map(), science = [0, 0], gold = [0, 0];
    for (const c of citiesIn(st)) {
      const y = R.cityYields(st, c);
      yields.set(c.id, y);
      science[c.owner] += y.total.s;
      gold[c.owner] += y.total.g;
    }
    for (const c of citiesIn(st)) growCity(ctx, c, yields.get(c.id));
    produce(ctx, yields);
    const big = citiesIn(st).filter(c => c.pop >= D.CITY.borderPop).map(city => ({ city, radius: 2 }));
    for (const c of claimTiles(st, big)) emit(ctx, { k: 'borders', step: AFTER, city: c.id }, [c.owner], [c.at]);
    learn(ctx, science);
    for (const p of [0, 1]) payUpkeep(ctx, p, gold[p]);
    recover(ctx);
    for (const c of citiesIn(st)) c.worked = R.autoWork(st, c);
  }

  // ---------- Phase 7: who won ----------

  const byScore = ([a, b]) => { const d = a.score - b.score || a.kills - b.kills; return d > 0 ? 0 : d < 0 ? 1 : 'draw'; };
  function decideWinner(ctx) {
    const { st } = ctx;
    for (const pl of st.players) pl.score = R.score(st, pl.id).total;
    const one = flags => flags[0] === flags[1] ? null : flags[0] ? 0 : 1;
    const loser = one(ctx.capitalLost), fair = one(ctx.fair);
    if (L) L.decide(ctx);
    else if (loser !== null) { st.winner = 1 - loser; st.winType = 'capital'; }
    else if (!ctx.capitalLost[0] && fair !== null) { st.winner = fair; st.winType = 'fair'; }
    else if (ctx.capitalLost[0] || ctx.fair[0] || st.turn >= st.maxTurns) {
      st.winner = byScore(st.players);
      st.winType = 'score';
    }
    if (st.winner === null) st.turn++;
    else emit(ctx, { k: 'win', step: AFTER, winner: st.winner, winType: st.winType }, [0, 1], []);
  }

  // ---------- A whole turn ----------

  function resolveTurn(state, orders) {
    FT.useMode(FT.modeOf(state));
    const st = clone(state);
    if (st.winner !== null) return { state: st, events: [] };
    const clean = [0, 1].map(p => {
      const o = Array.isArray(orders) && isObj(orders[p]) ? orders[p] : {};
      return { units: isObj(o.units) ? o.units : {}, cities: isObj(o.cities) ? o.cities : {}, research: o.research, policies: o.policies, envoys: o.envoys, resign: o.resign };
    });
    const ctx = {
      st, events: [], unsettled: [], vis: [R.visible(st, 0), R.visible(st, 1)], met: false,
      attacks: new Map(), shots: new Map(), fortified: new Set(), bought: [], huts: [],
      busy: new Set(),            // moved, fought, shot or upgraded: no healing
      capitalLost: [false, false], fair: [false, false],
    };
    if (L && L.start(ctx, clean)) { decideWinner(ctx); return { state: st, events: ctx.events }; }
    instantOrders(ctx, clean);
    look(ctx);
    rangedFire(ctx);
    look(ctx);
    movement(ctx);
    if (L) L.afterMoves(ctx);
    openHuts(ctx);
    economy(ctx);
    look(ctx);
    if (ctx.met) {
      for (const pl of st.players) pl.met = true;
      emit(ctx, { k: 'met', step: AFTER }, [0, 1], []);
    }
    decideWinner(ctx);
    // Steps on top of a friend are only reported when the unit gets off, so put them back in order.
    ctx.events.sort((a, b) => a.step - b.step);
    return { state: st, events: ctx.events };
  }

  FT.engine = { createGame, emptyOrders, resolveTurn };
  FT.engineKit = {                // only for engine-long.js
    AFTER, has, isObj, isTile, unitsIn, citiesIn, solid, side, emit, look, newUnit, claimTiles, killUnit, applyHits,
    placeUnits, growCity, orderUnit, postpone, finishWonders, learn, payUpkeep, recover, byScore,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FT;
    // Node: bring the long half along, fresh, as rules.js does.
    const file = require('path').join(__dirname, 'engine-long.js');
    delete require.cache[file];
    require(file);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
