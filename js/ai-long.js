// Computer player of the long game. ai.js hands over to it when the long rules are live.
// Like its little brother it keeps no memory between turns: everything comes from the state, so it can take over any
// seat at any moment. What things are worth is not written down here. It tries them on a copy of the state and lets
// the rules count, so new numbers in data-long.js need no change in this file.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex;

  // noise: random factor on choices. army: size of the standing army. nerve: superiority wanted before an assault.
  // slip: chance to overlook an attack. bargain: worth of a purchase before it is made. thrift: gold kept back.
  // rush: how many turns of science ahead it starts to plan for Mars.
  // whim: how often a city builds just anything. vision: how much it values wonders. lazy: chance to leave envoys and
  // policies for later. from: no attack on the other player before this turn. coach: plays by what a strong human taught it.
  const LEVELS = {
    easy:   { noise: 1,    army: 0.6, nerve: 2.2, slip: 0.4, bargain: 4,   thrift: 300, whim: 0.55, vision: 0.5, lazy: 0.85, from: 90, cities: 0.6, upgrades: false },
    normal: { noise: 0.49, army: 0.8, nerve: 1.85, slip: 0.25, bargain: 2.5, thrift: 180, whim: 0.3, vision: 0.7, lazy: 0.7, from: 65, cities: 0.7, upgrades: true },
    hard:   { noise: 0,    army: 1,   nerve: 1.2, slip: 0,   bargain: 0.6, thrift: 10,  whim: 0,   vision: 1,   lazy: 0,   from: 25, cities: 1, upgrades: true, rush: 100 },
    extreme: { noise: 0,   army: 1,   nerve: 1.2, slip: 0,   bargain: 0.6, thrift: 10,  whim: 0,   vision: 1,   lazy: 0,   from: 25, cities: 1, upgrades: true, rush: 100, coach: true },
  };
  // cities: how many it settles. war: how much it wants to fight (1 = plans for it, 0 = only when it is easy).
  const STYLES = {
    tall:    { cities: 4,  army: 1.0, war: 0,   vision: 1.3, w: { f: 1.1, p: 1.2, g: 0.7, s: 1.2, c: 1.1 } },
    wide:    { cities: 9,  army: 1.0, war: 0.3, vision: 0.8, w: { f: 1.0, p: 1.2, g: 0.7, s: 1.1, c: 0.9 } },
    war:     { cities: 6,  army: 1.4, war: 1,   vision: 0.6, w: { f: 1.0, p: 1.4, g: 0.8, s: 1.1, c: 0.8 } },
    science: { cities: 6,  army: 0.9, war: 0,   vision: 0.9, w: { f: 1.0, p: 1.1, g: 0.7, s: 1.6, c: 0.9 } },
    culture: { cities: 5,  army: 0.9, war: 0,   vision: 1.4, w: { f: 1.0, p: 1.1, g: 0.7, s: 1.1, c: 1.5 } },
    mixed:   { cities: 6,  army: 1.1, war: 0.5, vision: 1,   w: { f: 1.0, p: 1.2, g: 0.7, s: 1.2, c: 1.0 } },
  };
  const ROCKETS = ['satellite', 'moonlanding', 'marscolony'];
  const LAND = 0, AMPH = 1, SEA = 2, FLY = 3;    // ways to get around: on foot, with boats, ships, over everything
  const FAR = 9999;

  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const def = u => D.UNITS[u.type];
  const isCivil = u => def(u).cls === 'civilian';
  const isAir = u => def(u).domain === 'air';
  const isShip = u => def(u).domain === 'sea';
  const isShooter = u => !!def(u).rng;
  const isScout = u => def(u).cls === 'recon';
  const isArmy = u => !isCivil(u) && !isAir(u) && !isShip(u) && !isScout(u);
  const AIR = { tech: 0.55, war: 1.2, full: 5, peace: 12, most: 18, build: 8, first: 4, fields: 0.8, field: 1500 };   // how much the air counts: research, will to fight with `full` aircraft, how many in peace and at most, how gladly they are built, from which era on it goes straight for them, which part of the cities gets an airfield and what one is worth
  // The race to Mars of the other side. watch: from how many turns before their win on we get ready; ramp: until it is all that counts; tech, rocket: turns
  // they need for a technology and a project; push: will to fight; aim: how much the city with the spaceport is preferred; raid: how many run to the spaceport; ward: guards on our own;
  // lead: what is left of the push when we are well ahead of them; heli: how much better a soldier is who flies.
  const SPACE = { watch: 65, ramp: 20, tech: 3, rocket: 8, push: 0.3, aim: 30, raid: 6, ward: 1, lead: 0.3, heli: 20 };
  // Aircraft open the door, somebody has to walk through it. base, perPlane: soldiers wanted in an air war; build: how gladly they are made then;
  // band: so many set out together; takers: of these so many who can walk into a city.
  const TROOPS = { base: 5, perPlane: 0.3, build: 1, band: 5, takers: 5 };
  // What a strong human player taught it. army: size of the army as long as nobody threatens us; calm: most will to fight the other player before we have aircraft; bank: gold kept
  // for bad days instead; builder: no builder before this turn; huts, hutsTill: how far and until when everybody runs for gifts; gardens, gardensTill: how much more the Hanging Gardens
  // are worth early; vassal: soldiers for taking a city-state the other side is suzerain of (never another one), 0 = old habits; front: how much a place for a city towards
  // the other player is worth; walls: none before this turn unless somebody comes; honour, statecraft: worth of these policies; tree: how little a tree counts that is far from full.
  const COACH = { army: 0.6, calm: 0, bank: 0, builder: 20, huts: 14, hutsTill: 80, gardens: 3, gardensTill: 45, vassal: 4, front: 8, walls: 70, honour: 0.3, statecraft: 1.6, tree: 0.7, lasting: 1.6, end: 165, plans: 3 };
  const PLAIN = { army: 1, calm: 9, bank: 0, builder: 0, huts: 4, hutsTill: 999, gardens: 1, gardensTill: 0, vassal: 0, front: 0, walls: 0, honour: 1, statecraft: 1, tree: 1.5, lasting: 0, end: 165, plans: 1 };   // the levels without a coach
  const punchOf = U => Math.max(U.rstr || 0, U.str + (U.att || 0));
  const punch = u => punchOf(def(u));

  // Best element by score, the first one wins ties. Elements scoring null are skipped.
  function best(list, score) {
    let top = null, topScore = -Infinity;
    for (const x of list) {
      const s = score(x);
      if (s !== null && s > topScore) { top = x; topScore = s; }
    }
    return top === null ? null : { x: top, s: topScore };
  }

  // ---------- What the player knows ----------

  function look(state, p, o) {
    const R = FT.rules, tune = o.tune || {}, foe = 1 - p, me = state.players[p];          // tune: other numbers, for tests
    const level = Object.assign({}, LEVELS[o.level] || LEVELS.normal, tune.level);
    const fate = FT.map.rng((state.seed * 31 + p * 7 + 0x5bd1e995) >>> 0);   // the same every turn of a match
    const roll = fate(), styles = Object.keys(STYLES);
    const styleId = STYLES[o.style] ? o.style : styles[Math.floor(roll * styles.length)];
    const g = {
      R, state, p, foe, me, level, styleId, style: Object.assign({}, STYLES[styleId], tune.style), o, turn: state.turn, tiles: state.tiles, known: me.explored,
      rnd: FT.map.rng(((o.seed || state.seed || 1) ^ (state.turn * 7919 + p * 104729)) >>> 0), fate,
      orders: { units: {}, cities: {}, research: null },
      vis: R.visible(state, p), cities: R.citiesOf(state, p), units: R.unitsOf(state, p),
      taken: new Set(), done: new Set(), hit: new Map(),     // tiles spoken for, units with orders, damage already ordered
      fields: new Map(), costs: [], reaches: new Map(), gold: me.gold,
    };
    g.fuzz = () => 1 + (g.rnd() - 0.5) * 2 * level.noise;
    g.home = g.cities.find(c => c.capital) || g.cities[0] || null;
    g.effects = R.effectsOf(state, p).sum;
    g.era = R.era(state, p);
    g.boats = !!g.effects.embark;
    // How many turns an investment gets to pay back.
    g.H = clamp(34 - Math.max(0, g.turn - 100) * 0.16, 14, 34);
    // Gold nobody spends is worth little.
    g.w = Object.assign({}, g.style.w);
    if (me.gold > 250 + g.turn * 6) g.w.g *= 0.5;
    if (R.cultured(state, p)) g.w.c = g.w.s;
    g.yields = new Map(g.cities.map(c => [c.id, R.cityYields(state, c)]));
    g.income = { f: 0, p: 0, g: 0, s: 0, c: 0 };
    for (const y of g.yields.values()) for (const k of D.YIELDS) g.income[k] += y.total[k];
    g.net = g.income.g - R.upkeep(state, p);

    g.foes = Object.values(state.units).filter(u => u.owner !== p && g.vis[u.at]);
    g.foeMil = g.foes.filter(u => R.isMilitary(u) && !isAir(u) && (isShooter(u) || !isScout(u)));
    g.foeCities = R.citiesOf(state, foe).filter(c => g.known[c.at]);
    g.states = R.citiesOf(state, 2).filter(c => g.known[c.at]);
    g.foeAt = new Map(g.foes.filter(u => !isAir(u)).map(u => [u.at, u]));
    g.cityOn = new Map(g.cities.concat(g.foeCities, g.states).map(c => [c.at, c]));
    g.unitOn = new Map(g.units.filter(u => !isAir(u)).map(u => [u.at, u]));
    // Where walls and encampments shoot at us.
    g.fire = new Uint8Array(HEX.N);
    for (const c of g.foeCities) for (const at of R.strikeTiles(c)) for (const i of HEX.within(at, D.CITY.strikeRange)) g.fire[i] = 1;
    for (const c of g.states) {
      const angry = c.anger[p] > 0 && g.turn - c.anger[p] < D.CITY_STATE.anger, s = R.suzerainOf(state, c.id);
      if (angry || s === foe) for (const i of HEX.within(c.at, D.CITY_STATE.strikeRange)) g.fire[i] = 1;
    }
    // Who could strike which tile next turn.
    g.menace = new Map();
    for (const e of g.foeMil) {
      const U = def(e), r = U.rng ? U.rng + U.mv - 1 : U.mv + (U.mv > 2 ? 0 : 1);
      for (const i of HEX.within(e.at, r)) { if (!g.menace.has(i)) g.menace.set(i, []); g.menace.get(i).push(e); }
    }
    g.risky = R.danger(state, p, g.vis);      // the same exactly, by the rules: for those who can't defend themselves
    g.army = g.units.filter(isArmy);
    g.ref = Math.max(20, bestStrength(g, me.techs));                       // what a good unit of ours can do
    g.foeRef = Math.max(20, bestStrength(g, state.players[foe].techs));    // and one of theirs; their techs show in our prices
    // The air: how strong the aircraft are that both sides know how to build. A beginner never thinks of it.
    g.airMind = g.level.noise < 0.5;
    g.coach = g.level.coach ? COACH : PLAIN;
    g.myAir = bestAir(me.techs); g.foeAir = g.airMind ? bestAir(state.players[foe].techs) : 0;
    g.planes = g.units.filter(isAir);
    g.race = race(g);
    return g;
  }
  // How near the other side is to Mars, from what everybody is told: their technologies, their finished projects and, once we have explored that city, where the spaceport is.
  function race(g) {
    const { R, state, foe } = g, none = { eta: 999, mine: 999, alarm: 0, port: null };
    if (!g.airMind) return none;
    const { left, at } = R.spaceRace(state, foe), goal = D.PROJECTS.marscolony.tech, techs = state.players[foe].techs;
    const far = (p, list, n) => n * SPACE.rocket + (list.includes(goal) ? 0 : R.techPath(state, p, goal).length * SPACE.tech);
    const eta = far(foe, techs, left.length), mine = far(g.p, g.me.techs, R.spaceRace(state, g.p).left.length);
    return { eta, mine, alarm: clamp((SPACE.watch - eta) / SPACE.ramp, 0, 1), port: at };
  }
  // The city to take against it: the one with the spaceport, and as long as nobody has seen that, their capital.
  const launcher = (g, c) => !c.minor && (g.race.port !== null ? c.districts && c.districts.spaceport === g.race.port : !!c.capital);
  function bestAir(techs) {
    let top = 0;
    for (const U of Object.values(D.UNITS)) if (U.domain === 'air' && techs.includes(U.tech)) top = Math.max(top, punchOf(U));
    return top;
  }
  // Does something of ours shoot at aircraft that come to this city? `but` = a unit that is about to leave.
  function covered(g, c, but) {
    return c.buildings.some(b => D.BUILDINGS[b].aa) || g.units.some(u => u !== but && def(u).aa && !u.emb && HEX.dist(u.at, c.at) <= D.AIR.aaRange);
  }
  function bestStrength(g, techs) {
    let top = 0;
    for (const id of Object.keys(D.UNITS)) {
      const U = D.UNITS[id];
      if (U.domain === 'land' && U.cls !== 'civilian' && U.cls !== 'recon' && (!U.tech || techs.includes(U.tech))) top = Math.max(top, punchOf(U));
    }
    return top;
  }
  const dangers = (g, i) => g.menace.get(i) || [];
  const ownLand = (g, i) => g.R.ownerAt(g.state, i) === g.p;
  const defOf = (g, i) => g.tiles[i].f ? D.FEATURES[g.tiles[i].f].def : 0;
  const nearestCity = (g, i) => { const b = best(g.cities, c => -HEX.dist(i, c.at)); return b && b.x; };
  const cityDist = (g, i) => g.cities.length ? Math.min(...g.cities.map(c => HEX.dist(c.at, i))) : FAR;

  // ---------- Ways ----------

  const kindOf = (g, u) => def(u).flies ? FLY : isShip(u) ? SEA : g.boats ? AMPH : LAND;
  // What entering a tile costs, as far as we know the map. 0 = no way.
  function costs(g, kind) {
    if (g.costs[kind]) return g.costs[kind];
    const out = new Uint8Array(HEX.N);
    for (let i = 0; i < HEX.N; i++) {
      const t = g.tiles[i], T = D.TERRAIN[t.t], F = t.f ? D.FEATURES[t.f] : null;
      const city = g.cityOn.get(i);
      if (!g.known[i]) out[i] = 2;
      else if (city && city.owner !== g.p) out[i] = 0;
      else if (kind === FLY) out[i] = 1;
      else if (T.sea) out[i] = kind === LAND || (T.deep && !g.effects.ocean) ? 0 : F ? Math.max(T.move, F.move) : T.move;
      else if (kind === SEA) out[i] = city && g.R.isCoastal(g.state, city) ? 1 : 0;
      else out[i] = T.impassable || (F && F.impassable) ? 0 : F ? Math.max(T.move, F.move) : T.move;
    }
    return g.costs[kind] = out;
  }
  // Way from every tile to `goal`, in moves.
  function field(g, goal, kind) {
    const key = goal * 4 + kind;
    let d = g.fields.get(key);
    if (d) return d;
    d = new Int16Array(HEX.N).fill(FAR);
    const cost = costs(g, kind), wet = i => !!D.TERRAIN[g.tiles[i].t].sea, buckets = [[goal]];
    d[goal] = 0;
    for (let k = 0; k < buckets.length; k++) {
      for (const i of buckets[k] || []) {
        if (d[i] !== k) continue;
        for (const n of HEX.neighbors(i)) {
          if (!cost[n]) continue;
          const v = k + (i === goal ? 1 : cost[i]) + (kind === AMPH && wet(i) !== wet(n) ? 2 : 0);
          if (v < d[n]) { d[n] = v; (buckets[v] = buckets[v] || []).push(n); }
        }
      }
    }
    g.fields.set(key, d);
    return d;
  }
  function reach(g, u) {
    if (!g.reaches.has(u.id)) g.reaches.set(u.id, Object.keys(g.R.reachable(g.state, u, g.vis)).map(Number));
    // Tiles of friends who leave this turn are free too: otherwise a column never gets going.
    const left = HEX.neighbors(u.at).filter(i => {
      const x = g.unitOn.get(i), o = x && g.done.has(x.id) && g.orders.units[x.id];
      return o && o.t === 'move' && o.dest !== i && costs(g, kindOf(g, u))[i] && !g.foeAt.has(i);
    });
    return left.length ? g.reaches.get(u.id).concat(left) : g.reaches.get(u.id);
  }

  // ---------- Orders for units ----------

  const finish = (g, u, tile) => { g.done.add(u.id); if (!isAir(u)) g.taken.add(tile); };
  function hold(g, u) {
    if (isCivil(u)) { if (u.dest !== null || u.auto) g.orders.units[u.id] = { t: 'stop' }; } else if (!u.fort || u.dest !== null || u.auto) g.orders.units[u.id] = { t: 'fortify' };
    finish(g, u, u.at);
  }
  function move(g, u, i) {
    if (i === u.at) { hold(g, u); return; }
    g.orders.units[u.id] = { t: 'move', dest: i };
    finish(g, u, i);
  }
  const free = (g, u, i) => i === u.at || (!g.taken.has(i) && !g.foeAt.has(i));

  // One turn's walk down a field. o: careful = not into the fire of walls, brave = ignores enemies, stop = near enough.
  // The unit never goes backwards, so it can't pace.
  function walk(g, u, f, o) {
    o = o || {};
    const wet = i => !isShip(u) && !def(u).flies && !!D.TERRAIN[g.tiles[i].t].sea;
    const price = i => f[i] + (wet(i) ? 1 : 0) + (o.brave ? 0 : Math.min(4, dangers(g, i).length * (isCivil(u) ? 4 : 1.2))) - defOf(g, i) * 0.12 - (isShooter(u) ? 0 : 0.01);
    const b = best(reach(g, u), i => f[i] >= f[u.at] || !free(g, u, i) || (o.careful && g.fire[i]) || (isCivil(u) && dangers(g, i).length) ? null : -price(i));
    if (b) move(g, u, b.x); else hold(g, u);
    return !!b;
  }
  // To `spot` or a good tile within `radius` of it; stays if it is already there.
  function station(g, u, spot, radius) {
    const f = field(g, spot, kindOf(g, u));
    if (HEX.dist(u.at, spot) <= radius && free(g, u, u.at) && !g.taken.has(u.at) && !(D.TERRAIN[g.tiles[u.at].t].sea && !isShip(u))) { hold(g, u); return; }
    if (f[u.at] >= FAR) { hold(g, u); return; }
    walk(g, u, f);
  }
  function retreat(g, u) {
    const c = best(g.cities, x => -field(g, x.at, kindOf(g, u))[u.at]);
    if (!c || -c.s >= FAR) { hold(g, u); return; }
    if (HEX.dist(u.at, c.x.at) <= 1 && !dangers(g, u.at).length) { hold(g, u); return; }
    const f = field(g, c.x.at, kindOf(g, u));
    const b = best(reach(g, u).concat(u.at), i => free(g, u, i) && !g.fire[i] ? -f[i] - dangers(g, i).length * 3 + (i === u.at ? -0.5 : 0) : null);
    if (b) move(g, u, b.x); else hold(g, u);
  }

  // A civilian on its way. As long as nobody is around it follows its order by itself, else it goes step by step
  // where nobody can reach it.
  function sneak(g, u, dest) {
    const f = field(g, dest, kindOf(g, u)), next = best(reach(g, u), i => f[i] < f[u.at] && free(g, u, i) ? -f[i] : null);
    if (!g.risky[u.at] && !(next && g.risky[next.x])) {
      if (u.dest !== dest) g.orders.units[u.id] = { t: 'move', dest };
      finish(g, u, next ? next.x : u.at);
      return;
    }
    const safe = best(reach(g, u).concat(u.at), i => free(g, u, i) ? -f[i] - (g.risky[i] ? 12 + dangers(g, i).length * 6 : 0) - (i === u.at ? 0.5 : 0) : null);
    if (safe.x !== u.at) move(g, u, safe.x); else hold(g, u);
  }

  // ---------- Fighting ----------

  // A rival who builds rockets: whoever gets onto the spaceport sets it on fire, stays there, and does it again as soon as it is repaired.
  function sabotage(g) {
    const at = g.race.port;
    if (at === null) return;
    const c = g.foeCities.find(x => x.districts.spaceport === at), rest = c ? g.R.repairTurns(g.state, c, 'spaceport') : 0, on = g.unitOn.get(at);
    if (on && isArmy(on)) {
      if (g.R.canPillage(g.state, on)) { g.orders.units[on.id] = { t: 'pillage' }; finish(g, on, at); } else hold(g, on);
      return;
    }
    if (on || g.foeAt.has(at) || rest > 2) return;
    const b = best(g.army, u => !g.done.has(u.id) && !g.guards.has(u.id) && u.hp >= 30 && reach(g, u).includes(at) ? u.hp + punch(u) : null);
    if (b) move(g, b.x, at);
  }
  // A few fast ones do not wait for the siege: they run past the walls to the spaceport.
  function raid(g) {
    const first = g.foeCities.find(c => c.capital), at = g.race.port !== null ? g.race.port : first ? first.at : g.home ? HEX.mirror(g.home.at) : null;
    if (at === null || !g.race.alarm || g.unitOn.has(at) || g.race.port === null && (first || g.known[at])) return;
    const turns = u => field(g, at, kindOf(g, u))[u.at] / g.R.movesOf(g.state, u);
    const team = g.army.filter(u => !g.done.has(u.id) && !g.guards.has(u.id) && u.hp >= 55 && def(u).cls !== 'siege' && turns(u) <= 12).sort((a, b) => turns(a) - turns(b) || a.id - b.id).slice(0, SPACE.raid);
    for (const u of team) walk(g, u, field(g, at, kindOf(g, u)), { brave: true });
  }

  // Worth of a blow against our own soldiers' lives, in points that only matter compared with each other.
  function fight(g) {
    const { R, state, vis, level } = g, pairs = [];
    const attackers = g.units.filter(u => !isCivil(u) && (R.isRanged(u) || R.canMelee(u)));
    const marks = g.foes.map(e => e.at).concat(g.foeCities.map(c => c.at), g.target && g.target.minor ? [g.target.at] : []);
    for (const u of attackers) {
      const U = def(u), far = U.rng || R.movesOf(state, u) + 1;
      if (!marks.some(i => HEX.dist(i, u.at) <= far) || (isAir(u) && u.hp < 65)) continue;
      const steps = U.rng ? null : new Set(reach(g, u).concat(u.at));
      for (const t of R.attackTargets(state, u, vis)) {
        const city = g.cityOn.get(t) || null, e = city ? null : g.foeAt.get(t);
        if (city && city.owner === g.foe && !g.ambition && !g.myAir && g.coach.calm < 1 && city.hp > 20) continue;      // it heals, and we do not mean to take it
        if ((!city && !e) || (city && city.minor && city !== g.target) || (level.slip && g.rnd() < level.slip)) continue;
        // The tile it would strike from: the best defended one next to the target.
        let from = u.at;
        if (steps && HEX.dist(u.at, t) > 1) {
          const b = best(HEX.neighbors(t), i => steps.has(i) && !g.taken.has(i) ? defOf(g, i) - (g.fire[i] ? 2 : 0) : null);
          if (!b) continue;
          from = b.x;
        }
        const v = R.previewCombat(state, u, t, from);
        if (v) pairs.push({ u, t, v, city, e, from });
      }
    }
    // What a melee push on a city could do this turn.
    const push = new Map();
    for (const { t, v, city } of pairs) if (city) push.set(t, (push.get(t) || 0) + v.dmg);
    const value = ({ u, t, v, city, e, from }) => {
      if (g.done.has(u.id)) return null;
      const shot = v.kind === 'ranged', hpLeft = (city ? city.hp : e.hp) - (g.hit.get(t) || 0), inside = g.guards.has(u.id) && u.at === g.guards.get(u.id).at;
      if (city) {
        if (!shot && v.dmg >= hpLeft && !v.attackerDies) return city === g.target || !city.minor ? 900 : null;
        if (hpLeft <= 0 || (!shot && inside)) return null;
        if (!shot && (!g.storming || city !== g.target || (v.attackerDies && push.get(t) < hpLeft) || (v.back > v.dmg * 1.3 && push.get(t) < hpLeft))) return null;
        return 30 + 90 * Math.min(1, v.dmg / hpLeft) - v.back * (shot ? 0.7 : 0.4);
      }
      if (hpLeft <= 0) return null;
      const rel = clamp(D.UNITS[e.type].cost / Math.max(20, def(u).cost), 0.3, 2), kill = v.dmg >= hpLeft, near = cityDist(g, t) <= 3;
      let s = kill ? 45 + 30 * rel : Math.min(v.dmg, hpLeft) * (0.6 + 0.4 * rel) * (g.hit.has(t) ? 1.3 : 1);
      if (isCivil(e)) s = 90;
      if (e.emb) s += 15;
      if (near) s += 12;
      if (t === g.race.port) s += 40;      // whoever stands on the spaceport keeps us from burning it
      if (e.owner === 2 && !near) s -= 4;
      s -= v.back * (isAir(u) ? 1.1 : 0.9);
      if (v.attackerDies) s -= 60;
      if (!shot) {
        if (inside && dangers(g, u.at).length > (kill ? 1 : 0)) return null;
        if (!kill && u.hp - v.back < 35) s -= 25;
        // Alone among many is no place to be.
        s -= sum(dangers(g, from), x => x.id !== e.id ? 7 : 0);
        if (g.fire[from] && !g.storming) s -= 15;
      }
      return s > 0 ? s : null;
    };
    for (;;) {
      const b = best(pairs, value);
      if (!b) break;
      const { u, t, v, from } = b.x;
      g.orders.units[u.id] = { t: v.kind === 'ranged' ? 'shoot' : 'attack', target: t };
      g.hit.set(t, (g.hit.get(t) || 0) + v.dmg);
      finish(g, u, v.kind === 'ranged' ? u.at : from);
    }
  }

  // ---------- War plan ----------

  // Strength and health of an enemy city and who stands near it, guessed where we can't see it.
  function guess(g, c) {
    const near = g.foeMil.filter(e => e.owner === c.owner && e.at !== c.at && HEX.dist(e.at, c.at) <= 3);
    if (g.vis[c.at] || c.minor) return { str: g.R.cityStrength(g.state, c).total, hp: c.hp, near };
    const C = D.CITY, B = D.BUILDINGS, techs = g.state.players[g.foe].techs, walls = ['walls', 'castle'].filter(b => techs.includes(B[b].tech));
    return {
      str: C.strBase + Math.min(C.strPopMax, 2 + Math.floor(g.turn / 15)) + C.strPerEra * g.R.era(g.state, g.foe) + C.strGarrison + sum(walls, b => B[b].def),
      hp: C.hp + sum(walls, b => B[b].hp), near: [],
    };
  }
  const vsCity = U => (U.rng ? D.COMBAT[U.cls + 'VsCity'] || 0 : 0) + (U.vsCity || 0);
  // How many times over this group could take the city. 0 = nobody there to walk in.
  function assault(g, c, group) {
    const t = guess(g, c), E = g.effects, plus = (E.unitStr || 0) + (E.str && (E.str.attack || 0) + (E.str.city || 0) + (E.str.abroad || 0) || 0);
    let total = 0, turn = 0, takers = 0;
    for (const u of group) {
      const U = def(u), att = punchOf(U) + vsCity(U) + u.rank * D.COMBAT.rank + plus, hit = g.R.damage(att - t.str);
      total += hit * (U.rng ? 5 : Math.max(1, Math.min(4, Math.floor(u.hp / g.R.damage(t.str - att)))));
      turn += hit;
      if (!U.rng && U.domain !== 'sea') takers++;
    }
    const guards = sum(t.near, e => e.hp * g.R.damage(punch(e) - g.ref) / D.COMBAT.baseDamage * 0.7);
    const need = t.hp + D.CITY.heal * 3 + guards;
    return takers && turn * 6 >= need ? total / need : 0;
  }

  // How much this player wants a war now: 0 = not at all, 1 = it is all about war.
  function ambition(g) {
    const { state, foe, me } = g, them = state.players[foe], first = g.R.originalCapital(state, g.p), theirs = g.R.originalCapital(state, foe);
    g.lost = first && first.owner === foe ? first : null;            // our old capital in their hands: get it back
    g.prize = theirs && theirs.owner === g.p ? theirs : null;        // theirs in ours: sit on it until the match is won
    const rockets = them.projects.filter(x => ROCKETS.includes(x)).length;
    if (g.lost) return 1.5;
    if (g.turn < g.level.from) return 0;
    const edge = g.ref - g.foeRef, ahead = me.score / Math.max(1, them.score);
    let v = g.style.war;
    if (v && v < 1 && g.fate() > v) v = 0.2;
    if (g.level.noise > 0.5) v *= 0.4;
    if (edge >= 10) v += 0.4;
    if (edge <= -10) v -= 0.5;
    if (ahead > 1.35) v += 0.25;
    if (g.airMind && g.myAir > g.foeAir) v += AIR.war * Math.min(1, g.planes.length / AIR.full);      // the sky is ours: now or never
    if (g.army.length > 8 + g.cities.length * 1.5 && edge >= 0) v += 0.4;      // they might as well do something
    // Who already stands at their gates does not turn round because of a detail.
    const out = g.army.filter(u => !ownLand(g, u.at) && g.foeCities.some(c => HEX.dist(c.at, u.at) <= 9)).length;
    if (out >= 4 && out >= g.army.length * 0.35) v += 0.4;
    // They are on their way to Mars and we are not: the only way to stop them.
    const ours = me.projects.filter(x => ROCKETS.includes(x)).length;
    if (rockets > ours) v += 0.35 * (rockets - ours) + 0.2;
    v += SPACE.push * g.race.alarm * (g.race.mine + 6 < g.race.eta ? SPACE.lead : 1);
    // On the ground alone nobody takes a player's city in time. Only when they are close to Mars there is nothing to lose.
    if (!g.myAir && g.race.alarm < 0.5 && !rockets) v = Math.min(v, g.coach.calm);
    return clamp(v, 0, 1.5);
  }

  function warPlan(g) {
    const { level } = g;
    g.ambition = ambition(g);
    g.target = null; g.marching = g.storming = false; g.ratio = 0;
    if (!g.home || g.turn < 12) return;
    const kind = g.boats ? AMPH : LAND, from = c => Math.min(...g.cities.map(x => field(g, c.at, kind)[x.at]));
    const them = g.state.players[g.foe], space = them.projects.length > 0;
    const list = g.foeCities.slice();
    // The map is a mirror image: their capital is expected where ours would be on the other side.
    const mirror = HEX.mirror(g.home.at);
    if ((!list.length || g.race.alarm > 0 && !list.some(c => launcher(g, c))) && g.ambition >= 0.6 && !g.known[mirror]) list.push({ id: 0, owner: g.foe, at: mirror, hp: 200, pop: 6, capital: true, guessed: true });
    const picks = g.ambition >= 0.4 ? list : g.ambition > 0 ? list.filter(c => from(c) <= 14) : [];
    // City-states next door are easy prey for whoever likes that.
    const greedy = (g.coach.vassal || g.style.war >= 0.5) && !g.lost && g.turn >= 25;
    const towns = greedy ? g.states.filter(c => from(c) <= 12 && (g.coach.vassal ? g.R.suzerainOf(g.state, c.id) === g.foe && guess(g, c).str <= g.ref + 14 : g.R.suzerainOf(g.state, c.id) !== g.p)) : [];
    const pick = best(picks.concat(towns), c => {
      const d = from(c);
      if (d >= FAR) return null;
      const t = guess(g, c);
      return -d - (t.str - g.ref) * 0.25 + (c === g.lost ? 60 : 0) + (c.capital ? 4 : 0) + (space && c.districts && c.districts.spaceport !== undefined ? 25 : 0) + (launcher(g, c) ? SPACE.aim * g.race.alarm : 0)
        + 1.5 * Math.min(8, g.army.filter(u => HEX.dist(u.at, c.at) <= 6 && !g.guards.has(u.id)).length) - (c.minor ? 3 : 0) + (c.hp < g.R.cityMaxHp(g.state, c.guessed ? g.home : c) * 0.5 && !c.guessed ? 8 : 0);
    });
    if (!pick) return;
    const target = pick.x, f = field(g, target.at, kind);
    g.target = target;
    const force = g.units.filter(u => (isArmy(u) || (isShip(u) && field(g, target.at, SEA)[u.at] < 40)) && u.hp >= 45 && !g.guards.has(u.id) && (isShip(u) || f[u.at] < FAR));
    g.force = new Set(force.map(u => u.id));
    if (!force.length) return;
    // The army walks as one body: whoever is ahead waits for the middle of it, just out of reach of the walls.
    const way = force.filter(u => !isShip(u)).map(u => Math.min(f[u.at], 60)).sort((a, b) => a - b);
    g.middle = way.length ? way[way.length >> 1] : 60;
    const nerve = level.nerve * (g.ambition >= 1 ? 0.85 : 1) * (target === g.lost ? 0.75 : 1);
    const near = force.filter(u => isShip(u) ? HEX.dist(u.at, target.at) <= 7 : f[u.at] <= 11);
    const wing = g.airMind ? g.planes.filter(u => u.hp >= 65 && HEX.dist(u.at, target.at) <= def(u).rng + def(u).mv) : [], over = wing.filter(u => HEX.dist(u.at, target.at) <= def(u).rng);
    g.ratio = assault(g, target, force.concat(wing));
    // Units at the gates need less to go on than units at home need to set out: no dithering.
    g.marching = g.ratio >= (g.middle <= 12 ? nerve * 0.6 : nerve);
    // Not one after another: a band sets out together, or nobody does.
    if (g.airMind && g.myAir > 0 && g.middle > 8 && force.filter(u => !isShip(u)).length < TROOPS.band) g.marching = false;
    const engaged = near.some(u => !isShip(u) && f[u.at] <= 4), ready = near.length ? assault(g, target, near.concat(over)) : 0;
    g.storming = g.marching && ready >= nerve * (engaged ? 0.5 : 0.85) && (near.length * 2 >= force.length || ready >= nerve * 1.4);
  }

  // ---------- Soldiers ----------

  // One guard for the capital and for every city somebody could walk up to.
  function guards(g) {
    g.guards = new Map();
    g.threat = new Map(g.cities.map(c => {
      const near = g.foeMil.filter(e => HEX.dist(e.at, c.at) <= 5 && !(isShip(e) && !g.R.isCoastal(g.state, c)));
      return [c.id, { near, power: sum(near, e => g.R.damage(punch(e) - g.ref) * e.hp / 100 * (e.owner === 2 ? 0.6 : 1)) }];
    }));
    const prize = g.R.originalCapital(g.state, g.foe);
    const wanted = g.cities.filter(c => g.threat.get(c.id).near.length || c === prize || (c.capital && g.turn >= 8)
      || g.foeCities.some(e => HEX.dist(e.at, c.at) <= 8));
    wanted.sort((a, b) => g.threat.get(b.id).power - g.threat.get(a.id).power || (b === prize) - (a === prize) || b.capital - a.capital || a.id - b.id);
    for (const c of wanted) {
      const f = field(g, c.at, LAND);
      const b = best(g.army, u => g.guards.has(u.id) || f[u.at] > 14 ? null
        : -f[u.at] * 3 + (u.at === c.at ? 6 : 0) + (isShooter(u) ? 3 : 0) - (def(u).cls === 'mounted' || def(u).cls === 'siege' ? 4 : 0) + (g.foeAir && def(u).aa ? 6 : 0) - punch(u) * 0.05);
      if (b) g.guards.set(b.x.id, c);
    }
    // Nobody can burn down what one of ours stands on.
    const home = SPACE.ward && g.airMind ? g.cities.find(c => c.districts.spaceport !== undefined) : null;
    if (home) {
      const at = home.districts.spaceport, f = field(g, at, LAND), b = best(g.army, u => g.guards.has(u.id) || f[u.at] > 14 ? null : -f[u.at] * 3 + (u.at === at ? 8 : 0) - (def(u).cls === 'siege' ? 8 : 0) + (def(u).aa ? 2 : 0));
      if (b) g.guards.set(b.x.id, { at });
    }
  }

  function upgrades(g) {
    if (!g.level.upgrades) return;
    const list = g.units.filter(u => !g.done.has(u.id) && !isCivil(u) && !dangers(g, u.at).length && D.UNITS[u.type].up)
      .sort((a, b) => g.force && (g.force.has(b.id) - g.force.has(a.id)) || b.rank - a.rank || a.id - b.id);
    for (const u of list) {
      const up = g.R.upgradeCost(g.state, u);
      if (!up || !up.ok || up.gold > g.gold - (g.net < 0 ? 25 : 0) || (isScout(u) && g.gold < up.gold * 4)) continue;
      g.orders.units[u.id] = { t: 'upgrade' };
      g.gold -= up.gold;
      finish(g, u, u.at);
    }
  }

  // Barbarian camps worth a visit.
  function campsNear(g) {
    const out = [];
    for (let i = 0; i < HEX.N; i++) if (g.known[i] && g.tiles[i].camp && cityDist(g, i) <= 12) out.push(i);
    return out.sort((a, b) => cityDist(g, a) - cityDist(g, b));
  }

  function soldiers(g) {
    const { R, state, army } = g, todo = () => army.filter(u => !g.done.has(u.id));
    for (const u of todo()) {
      const c = g.guards.get(u.id);
      if (!c) continue;
      if (u.at === c.at) { hold(g, u); continue; }
      const inside = g.unitOn.get(c.at);
      if (g.taken.has(c.at) || (inside && !reach(g, u).includes(c.at) && HEX.dist(u.at, c.at) <= 2)) { station(g, u, c.at, 1); continue; }
      walk(g, u, field(g, c.at, LAND));
    }
    // Wounded: out of the line, then rest.
    for (const u of todo()) {
      const hot = dangers(g, u.at).length || g.fire[u.at];
      if (u.hp < 40 && (hot || !ownLand(g, u.at)) && !(g.storming && g.force.has(u.id) && HEX.dist(u.at, g.target.at) <= 2 && g.target.hp < 60)) retreat(g, u);
      else if (!hot && u.hp < (ownLand(g, u.at) ? 85 : 70) && !(D.TERRAIN[g.tiles[u.at].t].sea)) hold(g, u);
    }
    // Help threatened cities until the defence outweighs what we can see.
    const order = g.cities.filter(c => g.threat.get(c.id).near.length).sort((a, b) => g.threat.get(b.id).power - g.threat.get(a.id).power || a.id - b.id);
    for (const c of order) {
      const t = g.threat.get(c.id), f = field(g, c.at, g.boats ? AMPH : LAND), lead = best(t.near, e => -HEX.dist(e.at, c.at)).x;
      const power = u => R.damage(punch(u) - g.ref) * u.hp / 100;
      let have = sum(army.filter(u => g.done.has(u.id) && HEX.dist(u.at, c.at) <= 3), power);
      for (const u of todo().filter(x => f[x.at] <= (g.storming && g.force.has(x.id) ? 4 : 14)).sort((a, b) => f[a.at] - f[b.at] || a.id - b.id)) {
        if (have >= t.power * 1.4) break;
        have += power(u);
        const b = best(reach(g, u).concat(u.at), i => free(g, u, i) && !D.TERRAIN[g.tiles[i].t].sea && !g.fire[i] && HEX.dist(i, lead.at) >= (isShooter(u) ? 2 : 1)
          ? defOf(g, i) * 0.4 - Math.max(1, HEX.dist(i, lead.at)) - f[i] * 0.3 + (ownLand(g, i) ? 1 : 0) + (i === u.at ? 0.4 : 0) : null);
        if (b) move(g, u, b.x); else hold(g, u);
      }
    }
    if (g.prize && state.holds[g.p] >= 0) {
      for (const u of todo()) if (field(g, g.prize.at, kindOf(g, u))[u.at] < 30) station(g, u, g.prize.at, 2);
    }
    if (g.marching) march(g, todo());
    camps(g, todo);
    settlersWatch(g, todo);
    huts(g, g.coach.huts > PLAIN.huts ? todo().concat(g.units.filter(u => isScout(u) && !g.done.has(u.id))) : todo());
    // Old men with spears go home when there are enough others.
    const many = army.length - (9 + g.cities.length * 2.5);
    if (many > 0) {
      for (const u of todo().filter(x => punch(x) < g.ref - 25 && !dangers(g, x.at).length).sort((a, b) => punch(a) - punch(b) || a.id - b.id).slice(0, 2)) { g.orders.units[u.id] = { t: 'disband' }; g.done.add(u.id); }
    }
    // The rest waits where the enemy would come from, a few in every city that looks at him.
    const aim = g.target && !(g.coach.vassal && g.target.minor) ? g.target : null;
    const toward = aim ? aim.at : g.foeCities.length ? null : g.home ? HEX.mirror(g.home.at) : 0;
    const dist = c => toward !== null ? HEX.dist(c.at, toward) : Math.min(...g.foeCities.map(e => HEX.dist(e.at, c.at)));
    const fronts = g.cities.slice().sort((a, b) => dist(a) - dist(b) || a.id - b.id).slice(0, aim ? 1 : 3);
    todo().forEach((u, k) => {
      if (!fronts.length) { hold(g, u); return; }
      const near = fronts.find(c => HEX.dist(c.at, u.at) <= 3 && u.at !== c.at);
      if (near && !g.taken.has(u.at)) hold(g, u); else station(g, u, (near || fronts[k % fronts.length]).at, 3);
    });
  }

  // Gifts on the map, before the other player gets them. Everybody runs for the one he reaches first.
  function huts(g, list) {
    const far = g.turn <= g.coach.hutsTill ? g.coach.huts : PLAIN.huts;
    if (far <= PLAIN.huts) {
      for (const u of list) {
        const hut = best(HEX.within(u.at, far), i => g.known[i] && g.tiles[i].hut && !g.taken.has(i) && !dangers(g, i).length ? -field(g, i, LAND)[u.at] : null);
        if (hut && hut.s > -8) walk(g, u, field(g, hut.x, LAND));
      }
      return;
    }
    g.hutsGone = g.hutsGone || new Set();
    const all = [];
    for (let i = 0; i < HEX.N; i++) if (g.known[i] && g.tiles[i].hut && !g.hutsGone.has(i) && !dangers(g, i).length) for (const u of list) {
      const d = HEX.dist(u.at, i) <= far ? field(g, i, LAND)[u.at] / def(u).mv : FAR;
      if (d <= far / 1.5) all.push({ u, i, d });
    }
    all.sort((a, b) => a.d - b.d || a.u.id - b.u.id || a.i - b.i);
    for (const { u, i } of all) {
      if (g.done.has(u.id) || g.hutsGone.has(i)) continue;
      g.hutsGone.add(i);
      walk(g, u, field(g, i, LAND));
    }
  }

  function march(g, list) {
    const { target } = g, kind = g.boats ? AMPH : LAND, f = field(g, target.at, kind);
    // In a storm the guns choose their places first: the others fill what is left around them.
    const own = list.filter(u => g.force.has(u.id)).sort((a, b) => (g.storming ? isShooter(b) - isShooter(a) : 0) || f[a.at] - f[b.at] || a.id - b.id);
    const guns = own.filter(isShooter), ready = !guns.length || guns.filter(u => f[u.at] <= 9).length * 2 >= guns.length;
    const ground = f;
    // The walls are down but our own guns stand in the way of who could walk in: the one in front makes room.
    if (g.coach.vassal && g.storming && target.hp <= 30 && !own.some(u => !isShooter(u) && HEX.dist(u.at, target.at) <= 1)) {
      const walker = own.find(u => !isShooter(u) && !g.done.has(u.id) && f[u.at] < 12);
      if (walker && !reach(g, walker).some(i => f[i] < f[walker.at] && free(g, walker, i))) {
        const gun = best(guns.filter(u => !g.done.has(u.id) && f[u.at] < f[walker.at]), u => -HEX.dist(u.at, walker.at) * 2 - f[u.at]);
        const away = gun && best(reach(g, gun.x), i => free(g, gun.x, i) && f[i] > f[gun.x.at] && !D.TERRAIN[g.tiles[i].t].sea ? -Math.abs(HEX.dist(i, target.at) - 2) * 2 - dangers(g, i).length + HEX.dist(i, walker.at) * 0.5 : null);
        if (away) move(g, gun.x, away.x);
      }
    }
    for (const u of own) {
      if (g.done.has(u.id)) continue;
      const d = HEX.dist(u.at, target.at), f = def(u).flies ? field(g, target.at, FLY) : ground;
      if (!g.storming) {
        if (g.fire[u.at]) retreat(g, u);
        else if (f[u.at] < g.middle - 3 || d <= 3) hold(g, u);
        else walk(g, u, f, { careful: true });
        continue;
      }
      if (isShooter(u)) {
        if (d <= def(u).rng) { hold(g, u); continue; }
        // A place to shoot from, as far from the walls as the gun allows.
        const b = best(reach(g, u), i => free(g, u, i) && HEX.dist(i, target.at) <= def(u).rng && !D.TERRAIN[g.tiles[i].t].sea
          ? HEX.dist(i, target.at) * 3 + defOf(g, i) * 0.5 - dangers(g, i).length : null);
        if (b) move(g, u, b.x); else walk(g, u, f, { brave: true });
      } else if (d <= (ready ? 1 : D.CITY.strikeRange + 1)) hold(g, u);
      else walk(g, u, f, { brave: true });
    }
  }

  // Two or three idle units clear the nearest camp.
  function camps(g, todo) {
    for (const at of campsNear(g).slice(0, 2)) {
      const f = field(g, at, LAND), guard = g.foeAt.get(at);
      const pool = todo().filter(u => f[u.at] <= 22 && u.hp >= 60).sort((a, b) => f[a.at] - f[b.at] || a.id - b.id);
      if (!pool.some(u => !isShooter(u)) || pool.length < (guard ? 2 : 1)) continue;
      const melee = pool.find(u => !isShooter(u)), team = [melee].concat(pool.filter(u => u !== melee).slice(0, 2));
      for (const u of team) {
        if (!guard && u === melee && reach(g, u).includes(at)) { move(g, u, at); continue; }
        if (HEX.dist(u.at, at) <= (isShooter(u) ? def(u).rng : 1)) hold(g, u); else walk(g, u, f);
      }
    }
  }

  // Somebody walks with a settler that has a long way to go.
  function settlersWatch(g, todo) {
    for (const s of g.units) {
      if (s.type !== 'settler' || s.dest === null && !g.going.has(s.id)) continue;
      const dest = g.going.get(s.id) !== undefined ? g.going.get(s.id) : s.dest, kind = g.boats ? AMPH : LAND, f = field(g, dest, kind);
      if (f[s.at] < 5) continue;
      const b = best(todo(), u => f[u.at] <= f[s.at] + 4 && HEX.dist(u.at, s.at) <= 6 ? -HEX.dist(u.at, s.at) : null);
      if (b) { if (HEX.dist(b.x.at, dest) <= 1) hold(g, b.x); else walk(g, b.x, f); }
    }
  }

  // ---------- Scouts, ships, planes ----------

  function scouts(g) {
    const list = g.units.filter(u => isScout(u) && !g.done.has(u.id));
    for (const u of list) {
      if (g.done.has(u.id)) continue;
      if (u.auto) { finish(g, u, -1); continue; }
      // `automate` stops by itself when there is nothing left to find. Now and then something new comes into reach.
      const goal = g.R.exploreTarget(g.state, u, { vis: g.vis, taken: new Set() });
      if (goal !== null) { g.orders.units[u.id] = { t: 'automate' }; finish(g, u, -1); continue; }
      const spare = g.R.upkeep(g.state, g.p) > 0 && (list.length > 1 || g.net < 0);
      if (spare) { g.orders.units[u.id] = { t: 'disband' }; g.done.add(u.id); continue; }
      // Keep an eye on the city we want, else on the border.
      const spy = g.target && !g.target.guessed && !g.vis[g.target.at] ? g.target.at : null;
      const post = spy !== null ? spy : g.home ? (g.foeCities.length ? best(g.cities, c => -Math.min(...g.foeCities.map(e => HEX.dist(e.at, c.at)))).x.at : g.home.at) : u.at;
      if (dangers(g, u.at).length || g.fire[u.at]) retreat(g, u);
      else if (HEX.dist(u.at, post) <= (spy !== null ? 3 : 4)) hold(g, u);
      else walk(g, u, field(g, post, kindOf(g, u)), { careful: true });
    }
  }

  function ships(g) {
    const list = g.units.filter(u => isShip(u) && !g.done.has(u.id)), goals = new Set();
    for (const u of list) {
      if (u.hp < 55) { if (ownLand(g, u.at) && !dangers(g, u.at).length) hold(g, u); else retreat(g, u); continue; }
      if (g.marching && g.force.has(u.id)) {
        const f = field(g, g.target.at, SEA), rng = def(u).rng || 1, d = HEX.dist(u.at, g.target.at);
        if (d <= rng) { hold(g, u); continue; }
        // The city itself may lie off the water: then the closest place a shell reaches it from.
        const spot = best(HEX.within(g.target.at, rng), i => costs(g, SEA)[i] && free(g, u, i) ? -field(g, i, SEA)[u.at] + HEX.dist(i, g.target.at) * 2 : null);
        if (f[u.at] < FAR && !g.storming && d <= 4) { hold(g, u); continue; }
        if (spot && spot.s > -60) { walk(g, u, field(g, spot.x, SEA), { careful: !g.storming }); continue; }
      }
      // Hunt what swims near our coast, else look where nobody has been, else guard a port.
      const prey = best(g.foeMil.filter(e => (isShip(e) || e.emb) && cityDist(g, e.at) <= 5), e => punch(e) <= punch(u) + 8 ? -HEX.dist(e.at, u.at) : null);
      if (prey && prey.s > -10) { walk(g, u, field(g, prey.x.at, SEA), { brave: true }); continue; }
      const back = field(g, u.at, SEA);
      // It keeps its course until it is there.
      if (u.dest !== null && g.frontier.includes(u.dest) && back[u.dest] < FAR && !g.fire[u.dest] && !dangers(g, u.dest).length) { for (const i of HEX.within(u.dest, 4)) goals.add(i); finish(g, u, u.dest); continue; }
      const goal = best(g.frontier, i => costs(g, SEA)[i] && back[i] < 40 && !goals.has(i) && !g.fire[i] && !dangers(g, i).length ? -back[i] : null);
      if (goal) { for (const i of HEX.within(goal.x, 4)) goals.add(i); move(g, u, goal.x); continue; }
      const port = best(g.cities.filter(c => g.R.isCoastal(g.state, c)), c => -back[c.at]);
      if (port && -port.s < FAR) station(g, u, port.x.at, 3); else hold(g, u);
    }
  }
  // Known tiles with something unknown next to them.
  function frontier(g) {
    const out = [];
    for (let i = 0; i < HEX.N; i++) if (g.known[i] && D.TERRAIN[g.tiles[i].t].sea && HEX.neighbors(i).some(n => !g.known[n])) out.push(i);
    return out;
  }

  // Planes live in the base nearest to the work, and hit what they can see from there (see fight).
  function planes(g) {
    const watch = new Set(), front = c => g.foeCities.length ? Math.min(...g.foeCities.map(e => HEX.dist(e.at, c.at))) : 99;
    for (const u of g.units.filter(x => isAir(x) && !g.done.has(x.id))) {
      const goal = g.target && g.marching ? g.target.at : g.foeMil.length ? best(g.foeMil, e => -cityDist(g, e.at)).x.at : g.target ? g.target.at : null;
      g.done.add(u.id);
      // A fighter keeps watch over a city near the front that nothing else covers.
      if (g.foeAir && def(u).aa && !watch.has(u.at)) {
        const here = g.cities.find(c => c.at === u.at);
        if (here && !covered(g, here, u) && front(here) <= 14) { watch.add(u.at); continue; }
        const bases = new Set(reach(g, u)), c = best(g.cities, x => bases.has(x.at) && !watch.has(x.at) && front(x) <= 14 && !covered(g, x, u) ? -front(x) : null);
        if (c) { watch.add(c.x.at); g.orders.units[u.id] = { t: 'move', dest: c.x.at }; continue; }
      }
      if (goal === null || HEX.dist(u.at, goal) <= def(u).rng || u.hp < 65) continue;
      const b = best(reach(g, u), i => HEX.dist(i, goal) < HEX.dist(u.at, goal) ? -HEX.dist(i, goal) : null);
      if (b) g.orders.units[u.id] = { t: 'move', dest: b.x };
    }
  }

  // ---------- Settlers and builders ----------

  const yieldWorth = (g, y) => sum(D.YIELDS, k => (y[k] || 0) * g.w[k]);
  function sites(g) {
    if (g.siteList) return g.siteList;
    const { R, state, tiles, known } = g, peak = (D.CIVS[g.me.civ] || {}).mountain;
    const value = new Float32Array(HEX.N), all = g.cities.concat(g.foeCities, g.states);
    for (let i = 0; i < HEX.N; i++) {
      const t = tiles[i];
      if (!known[i] || t.owner !== null && state.cities[t.owner]) continue;
      if (D.TERRAIN[t.t].unworkable) { value[i] = peak ? yieldWorth(g, peak.y) + 1.5 : 0; continue; }
      const y = R.tileYield(state, g.p, i), r = R.resourceAt(state, g.p, i);
      // Two food feed a citizen; what is left is the gain. Improvements and good neighbours come later.
      value[i] = Math.max(0, yieldWorth(g, y) - 0.9 + (r ? 1.6 : 0) + (t.t === 'grass' || t.t === 'plains' ? 0.5 : 0) + (t.f === 'hills' ? 0.4 : 0));
    }
    const out = [], settler = { owner: g.p, type: 'settler', at: 0 };
    // The land between the two of us goes to who comes first; what lies behind us can wait.
    const front = g.home && g.turn < 90 ? g.coach.front : 0, gate = front ? (g.foeCities.find(c => c.capital) || { at: HEX.mirror(g.home.at) }).at : 0, span = front ? Math.max(1, HEX.dist(g.home.at, gate)) : 1;
    for (let i = 0; i < HEX.N; i++) {
      if (!known[i] || D.TERRAIN[tiles[i].t].impassable || all.some(c => HEX.dist(c.at, i) < D.CITY.minDistance) || !R.canFound(state, settler, i).ok) continue;
      const near = HEX.within(i, 2).map(j => value[j]).sort((a, b) => b - a), wide = HEX.within(i, 3).filter(j => HEX.dist(i, j) === 3).map(j => value[j]).sort((a, b) => b - a);
      let v = sum(near.slice(0, 8), x => x) + sum(wide.slice(0, 6), x => x) * 0.45;
      if (HEX.neighbors(i).some(j => D.TERRAIN[tiles[j].t].sea)) v += 2;
      const d = cityDist(g, i), e = g.foeCities.length ? Math.min(...g.foeCities.map(c => HEX.dist(c.at, i))) : 99;
      if (d > 6 && d < FAR) v -= (d - 6) * 1.1;
      if (front) v += front * clamp((HEX.dist(g.home.at, i) - HEX.dist(gate, i) + span) / span, 0, 1) - Math.max(0, 5 - e) * 1.5;
      else if (e < 7) v -= (7 - e) * 2;
      if (v >= 11) out.push({ at: i, v });
    }
    return g.siteList = out;
  }
  // The best place for a settler here; `way` = turns to every tile.
  const findSite = (g, way, safe) => best(sites(g), s => {
    if (way[s.at] < 0 || way[s.at] > 25) return null;
    if (g.claimed.some(c => HEX.dist(c, s.at) < D.CITY.minDistance) || (safe && dangers(g, s.at).length)) return null;
    return s.v - way[s.at] * (g.cities.length ? 2.2 : 3.5);
  });

  function settlers(g) {
    g.claimed = []; g.going = new Map();
    const list = g.units.filter(u => u.type === 'settler' && !g.done.has(u.id));
    // Who is nearly there goes first.
    for (const u of list.sort((a, b) => (b.dest !== null) - (a.dest !== null) || a.id - b.id)) {
      const way = g.R.travelTurns(g.state, u, g.vis), at = sites(g).find(s => s.at === u.at), scared = dangers(g, u.at).length > 0;
      const keep = u.dest !== null && way[u.dest] > 0 && sites(g).some(s => s.at === u.dest) && !dangers(g, u.dest).length && !g.claimed.some(c => HEX.dist(c, u.dest) < D.CITY.minDistance);
      const site = findSite(g, way, true);
      const ok = g.R.canFound(g.state, u).ok && !g.claimed.some(c => HEX.dist(c, u.at) < D.CITY.minDistance);
      const here = at ? at.v : 0;
      if (ok && (!g.cities.length ? !site || site.x.at === u.at || here >= site.s || g.turn >= 4
        : (here && scared) || (u.dest === null && (site ? here >= site.s - 0.5 : here)))) {
        g.orders.units[u.id] = { t: 'found' };
        finish(g, u, u.at);
        g.claimed.push(u.at);
        continue;
      }
      const dest = keep ? u.dest : site ? site.x.at : null;
      if (dest === null) {
        // Nowhere left to go: a citizen is worth more than a settler who waits.
        if (!scared && g.turn > 60 && g.cities.length && !sites(g).length) { g.orders.units[u.id] = { t: 'disband' }; g.done.add(u.id); } else if (!g.cityOn.has(u.at)) retreat(g, u); else hold(g, u);
        continue;
      }
      g.claimed.push(dest);
      g.going.set(u.id, dest);
      sneak(g, u, dest);
    }
  }

  // They keep the job they walk to (`dest`) while it makes sense. That is steadier than `automate`.
  function builders(g) {
    const list = g.units.filter(u => u.type === 'builder' && !g.done.has(u.id)), jobs = new Set();
    const useful = i => !jobs.has(i) && !g.risky[i] && !g.tiles[i].imp && g.R.improvements(g.state, g.p, i).length > 0;
    for (const u of list) if (u.dest !== null && useful(u.dest)) jobs.add(u.dest);
    g.idleBuilders = 0;
    for (const u of list) {
      const keep = u.dest !== null && jobs.has(u.dest);
      const job = keep ? { at: u.dest } : g.R.builderTarget(g.state, u, { vis: g.vis, taken: jobs, bad: g.risky });
      if (!job) {
        g.idleBuilders++;
        if (g.risky[u.at] || !ownLand(g, u.at)) retreat(g, u); else hold(g, u);
        continue;
      }
      jobs.add(job.at);
      if (job.at !== u.at) { sneak(g, u, job.at); continue; }
      g.orders.units[u.id] = { t: 'build', imp: job.imp };
      finish(g, u, u.at);
    }
  }
  // Jobs for builders: what improving our land would bring, best first.
  function jobs(g) {
    if (g.jobList) return g.jobList;
    const out = [];
    for (const c of g.cities) {
      let room = c.pop + 2 - c.worked.filter(i => g.tiles[i].imp).length;
      const mine = [];
      for (const i of HEX.within(c.at, D.CITY.workRadius)) {
        if (g.tiles[i].owner !== c.id || g.tiles[i].imp || g.tiles[i].d) continue;
        const imp = g.R.improvements(g.state, g.p, i)[0];
        if (!imp) continue;
        const gain = yieldWorth(g, g.R.improvedYield(g.state, g.p, i, imp)) - yieldWorth(g, g.R.tileYield(g.state, g.p, i));
        mine.push(gain * (c.worked.includes(i) ? 1 : 0.6));
      }
      mine.sort((a, b) => b - a);
      for (const v of mine) { if (room-- <= 0) break; if (v > 0.5) out.push(v); }
    }
    return g.jobList = out.sort((a, b) => b - a);
  }

  // ---------- What things are worth ----------

  // Everything our cities make, weighted. `mine` and `cities` replace parts of the state.
  function empireWorth(g, mine, city) {
    const { state, p, R } = g, s = Object.assign({}, state);
    if (mine) s.players = state.players.map((pl, k) => k === p ? Object.assign({}, pl, mine) : pl);
    if (city) s.cities = Object.assign({}, state.cities, { [city.id]: city });
    let v = 0;
    for (const c of g.cities) v += cityWorth(g, R.cityYields(s, city && c.id === city.id ? city : c));
    return v;
  }
  const cityWorth = (g, y) => y.surplus * g.w.f + y.total.p * g.w.p + y.total.g * g.w.g + y.total.s * g.w.s + y.total.c * g.w.c;
  const nowWorth = g => g.worth === undefined ? g.worth = empireWorth(g) : g.worth;

  // What the yields don't show, per turn: strength, cheaper things and so on. Rough on purpose.
  function extras(g, e) {
    if (!e) return 0;
    const inc = g.income, n = g.cities.length, soldiers = g.army.length, war = 0.5 + g.style.war + g.ambition;
    const share = { military: 0.15 * war + 0.05, wonder: 0.12 * g.style.vision, building: 0.35, district: 0.15, settler: g.turn < 80 ? 0.1 : 0.02, project: g.era >= 5 ? 0.5 : 0.05, sea: 0.04, air: g.era >= 5 ? 0.06 : 0 };
    const known = g.state.players[g.foe].techs.filter(t => !g.me.techs.includes(t)).length;
    const words = (map, one) => map ? sum(Object.keys(map), k => map[k] * (one[k] || 0)) : 0;
    let v = 0;
    if (e.growth) v += e.growth / 100 * sum(g.cities, c => Math.max(0, g.yields.get(c.id).surplus)) * g.w.f;
    if (e.prodPct) v += words(e.prodPct, share) / 100 * inc.p * g.w.p;
    v += (e.unitStr || 0) * (1 + soldiers * 0.25) * war + words(e.str, { attack: 0.6 * war, defend: 1, home: 0.7, abroad: 0.5 * war, city: 0.4 * war, wild: g.turn < 90 ? 0.4 : 0.1, sea: 0.2, land: 1 }) * (1 + soldiers * 0.15);
    v += (e.unitRank || 0) * 3 * war + (e.heal || 0) * 0.2 * war + (e.moveOwn || 0) * 2 + words(e.move, { land: 3, sea: 0.7, embarked: 0.5 }) + (e.sight || 0);
    v += (e.cityDef || 0) * n * 0.1 + (e.buyPct || 0) / 100 * inc.g * 0.8 + (e.upgradePct || 0) / 100 * soldiers * 0.6;
    v += (e.knownPct || 0) / 100 * inc.s * g.w.s * Math.min(1, known / 6) + (e.policyPct || 0) / 100 * inc.c * g.w.c + (e.envoyPct || 0) / 100 * 2;
    v += (e.charges || 0) * (1 + n * 0.5) + (e.newCityPop || 0) * 2 * (n < g.maxCities ? 1 : 0.1) + (e.borderPop || 0) * n * 0.4 + (e.districtSlots || 0) * n * 1.5;
    v += Math.min(e.upkeepFree || 0, g.R.upkeep(g.state, g.p)) * g.w.g + (e.upkeepPct || 0) / 100 * g.R.upkeep(g.state, g.p) * g.w.g;
    v += e.killY ? sum(Object.keys(e.killY), k => e.killY[k]) * 0.06 * war : 0;
    v += (e.pillagePct || 0) * 0.01 + (e.embark ? 2 + (g.turn > 30 && !sites(g).length ? 3 : 0) : 0) + (e.ocean ? 1.5 : 0) + (e.lowCityPct || 0) / 100 * (D.LOW_CITY_BONUS[Math.min(n, D.LOW_CITY_BONUS.length - 1)] || 0) / 100 * nowWorth(g);
    return v;
  }
  // Gifts given a single time.
  function gifts(g, once) {
    if (!once) return 0;
    const cheap = Object.keys(D.TECHS).filter(t => g.R.canResearch(g.state, g.p, t)).map(t => g.R.techCost(g.state, g.p, t));
    return (once.envoys || 0) * 25 + (once.policies || 0) * g.R.policyCost(g.state, g.p) * g.w.c + (once.techs || 0) * (cheap.length ? Math.min(...cheap) : 0) * g.w.s
      + (once.gold || 0) * g.w.g + (once.culture || 0) * g.w.c + (once.science || 0) * g.w.s + (once.pop || 0) * 50
      + sum(once.units || [], id => id === 'settler' && g.cities.length >= g.maxCities ? 10 : D.UNITS[id].cost * 1.6) + (once.reveal ? 15 : 0);
  }

  // ---------- Research ----------

  function research(g) {
    const { R, state, p, me, level } = g, cur = me.research;
    if (cur && me.queue.length && g.turn % 7) return;           // the plan of a few turns ago still stands
    const science = Math.max(1, g.income.s), n = g.cities.length, H = g.H, open = Object.keys(D.TECHS).filter(id => !me.techs.includes(id));
    if (!open.length) { return; }
    const cost = new Map(open.map(id => [id, Math.max(1, R.techCost(state, p, id) - (me.progress[id] || 0))]));
    const avg = {};
    for (const k of D.YIELDS) avg[k] = g.income[k] / Math.max(1, n);
    const withDistrict = d => !d ? n : n && Math.max(sum(g.cities, c => c.districts[d] !== undefined ? 1 : 0), d === 'docks' ? 0.3 : n * 0.5);
    const army = (0.6 + g.ambition + (g.foeRef > g.ref + 6 ? 0.8 : 0)) * (4 + g.army.length);
    const tops = {};
    for (const id of Object.keys(D.UNITS)) { const U = D.UNITS[id]; if (!U.tech || me.techs.includes(U.tech)) tops[U.domain] = Math.max(tops[U.domain] || 0, punchOf(U)); }
    const topAA = Math.max(0, ...Object.values(D.UNITS).filter(U => U.aa && me.techs.includes(U.tech)).map(U => U.aa));
    const wings = new Set(g.airMind ? Object.values(D.UNITS).filter(U => U.domain === 'air').map(U => U.tech) : []);   // not even the way to Mars puts these off
    const base = nowWorth(g), land = {};
    for (const c of g.cities) for (const i of HEX.within(c.at, D.CITY.workRadius)) {
      const t = g.tiles[i];
      if (t.owner !== c.id || t.d) continue;
      for (const id of Object.keys(D.IMPROVEMENTS)) {
        const m = D.IMPROVEMENTS[id];
        if (me.techs.includes(m.tech)) continue;
        const r = R.resourceAt(state, p, i), rich = m.on.some(x => x.resource && x.resource.includes(r));
        if (rich || (m.on.some(x => (x.terrain && x.terrain.includes(t.t) && (!x.flat || !t.f)) || (x.feature && x.feature.includes(t.f))) && !t.imp)) {
          land[m.tech] = land[m.tech] || [];
          land[m.tech].push(yieldWorth(g, m.y) + (rich ? 0.8 : 0));
        }
      }
    }
    const worth = new Map();
    for (const id of open) {
      const T = D.TECHS[id];
      let v = Math.max(0, empireWorth(g, { techs: me.techs.concat(id) }) - base) * H + extras(g, T.empire) * H + gifts(g, T.once);
      for (const b of Object.values(D.BUILDINGS)) {
        if (b.tech !== id || (b.era > g.era + 1)) continue;
        const gain = yieldWorth(g, b.y || {}) + sum(Object.keys(b.pct || {}), k => b.pct[k] / 100 * avg[k] * g.w[k]) + (b.growth || 0) * 0.05 + (b.boost ? 1.5 : 0) + (b.unitRank || 0) * g.ambition * 3
          + (b.strike ? 1.5 + g.ambition : 0) + (b.def ? 0.7 : 0);
        v += Math.max(0, gain * H - b.cost * 0.6) * withDistrict(b.district);
      }
      for (const d of Object.keys(D.DISTRICTS)) {
        if (D.DISTRICTS[d].tech !== id) continue;
        v += (yieldWorth(g, D.DISTRICTS[d].y) + 2.5) * H * 0.35 * (d === 'docks' ? n * 0.3 : n);
      }
      for (const U of Object.values(D.UNITS)) {
        if (U.tech !== id || U.cls === 'civilian' || U.cls === 'recon') continue;
        const more = punchOf(U) - (tops[U.domain] || 0);
        if (U.domain === 'land') v += Math.max(0, more) * army * 0.55 + (U.cls === 'siege' ? g.ambition * 40 : 0) + 4;
        else if (U.domain === 'sea') v += 5 + (g.cities.some(c => R.isCoastal(state, c)) ? Math.min(20, more) * 0.8 : 0);
        else if (!g.airMind) v += 25 * (0.3 + g.ambition);
        else v += 15 + Math.min(26, Math.max(0, more)) * (army + (g.foeAir > g.myAir ? 6 + n * 1.5 : 0)) * AIR.tech;      // nothing on the ground can strike back at them
        if (g.foeAir && U.aa) v += Math.min(30, Math.max(0, U.aa - topAA)) * n * 0.7;
      }
      for (const w of Object.values(D.WONDERS)) if (w.tech === id) v += w.cost * 0.12 * g.coach.plans * g.style.vision * g.level.vision;
      if (land[id]) v += sum(land[id].sort((a, b) => b - a).slice(0, n * 3), x => x) * H * 0.55;
      if (T.era > g.era) v += 30;
      v += cost.get(id) * 0.05;
      worth.set(id, v * g.fuzz());
    }
    // A beginner learns whatever sounds nice.
    if (level.whim > 0.3) {
      const now = open.filter(id => R.canResearch(state, p, id));
      if (cur && !me.techs.includes(cur)) return;
      g.orders.research = [now[Math.floor(g.rnd() * now.length)]];
      return;
    }
    // Mars: as soon as it is not too far away it is what counts.
    const goal = D.PROJECTS.marscolony.tech, path = me.techs.includes(goal) ? [] : R.techPath(state, p, goal), left = sum(path, id => cost.get(id));
    const space = path.length && left / science < (level.rush || 60) * (g.style.war >= 1 && g.ambition > 0.5 ? 0.5 : 1);
    const list = [], want = id => { for (const t of R.techPath(state, p, id)) if (!list.includes(t)) list.push(t); };
    if (cur && (me.progress[cur] || 0) > cost.get(cur) * 0.4) want(cur);
    // First in the air: what wins wars, and nobody can answer it in time. `first` = from which era on.
    if (g.airMind && g.era >= AIR.first) for (const id of ['flight', 'advflight']) if (!me.techs.includes(id)) want(id);
    const ratio = id => {
      const way = R.techPath(state, p, id).filter(t => !list.includes(t));
      if (!way.length) return null;
      const c = sum(way, t => cost.get(t));
      // The further away, the longer one waits for it.
      return (sum(way, t => worth.get(t) * (space && !path.includes(t) && !wings.has(t) ? 0.35 : 1)) + (space ? sum(way, t => path.includes(t) ? cost.get(t) * 1.5 : 0) : 0)) / c / (1 + c / science / 40);
    };
    while (list.length < 5) {
      const b = best(open, ratio);
      if (!b) break;
      want(b.x);
    }
    g.orders.research = list.slice(0, 8);
  }

  // ---------- Policies and envoys ----------

  function policies(g) {
    const { R, state, p, me, level } = g, planned = [];
    if (!g.home || (level.lazy && g.rnd() < level.lazy)) return;
    for (let n = 0; n < 6; n++) {
      const trees = R.policyOptions(state, p, planned);
      if (!trees.some(t => t.items.some(x => x.ok))) break;
      const have = me.policies.concat(planned), sets = { policies: have }, base = empireWorth(g, sets);
      const gain = id => {
        const P = D.POLICIES[id], T = D.POLICY_TREES[P.tree], left = T.items.filter(x => !have.includes(x) && x !== id).length;
        let v = (empireWorth(g, { policies: have.concat(id) }) - base + extras(g, P.empire)) * g.H + gifts(g, P.once);
        const bonus = (empireWorth(g, { policies: have, trees: me.trees.concat(P.tree) }) - base + extras(g, T.empire)) * g.H + gifts(g, T.once);
        const taste = P.tree === 'honour' && !g.lost && g.ambition < 0.4 ? g.coach.honour : P.tree === 'statecraft' ? g.coach.statecraft : 1;
        return (v + bonus / (1 + left * g.coach.tree)) * taste;
      };
      const all = [];
      for (const t of trees) for (const x of t.items) if (!x.have && t.open) all.push(x);
      const val = new Map(all.map(x => [x.id, gain(x.id)]));
      // What a policy leads to counts for something too.
      const b = best(all.filter(x => x.ok), x => (val.get(x.id) + 0.4 * Math.max(0, ...all.filter(y => D.POLICIES[y.id].needs.includes(x.id)).map(y => val.get(y.id)))) * g.fuzz());
      if (!b) break;
      planned.push(b.x.id);
    }
    if (planned.length) g.orders.policies = planned;
  }

  function envoys(g) {
    const { R, state, p, me } = g;
    let free = me.freeEnvoys;
    if (!free || !g.home || (g.level.lazy && g.rnd() < g.level.lazy)) return;
    const out = [];
    while (free > 0) {
      const mine = Object.assign({}, me.envoys);
      for (const id of out) mine[id] = (mine[id] || 0) + 1;
      const base = empireWorth(g, { envoys: mine });
      const b = best(R.envoyInfo(state, p, out).filter(c => !(g.target && g.target.id === c.city)), c => {
        const S = D.ENVOY.suzerain, goals = D.ENVOY.levels.filter(n => n > c.mine);
        if (c.suzerain !== p) goals.push(Math.max(S, c.theirs + 1));
        // The next step that changes something, per envoy it takes.
        return Math.max(0.01, ...goals.map(n => {
          const k = Math.max(1, n - c.mine), bonus = D.CITY_STATE_TYPES[c.type].bonuses.filter(x => x.at > c.mine && x.at <= n);
          const top = n > c.theirs && n >= S && c.suzerain !== p, own = top ? Object.values(D.CITY_STATES).find(x => x.name === c.name) : null;
          const v = empireWorth(g, { envoys: Object.assign({}, mine, { [c.city]: n }) }) - base + sum(bonus, x => extras(g, x.empire)) + (own ? extras(g, own.empire) + 2.5 : 0);
          return (v + 0.3) / Math.pow(k, 0.9) * (k > free + 3 ? 0.5 : 1);
        })) * g.fuzz();
      });
      if (!b) break;
      out.push(b.x.city);
      free--;
    }
    if (out.length) g.orders.envoys = out;
  }

  // ---------- Cities ----------

  const roleOf = U => U.cls === 'siege' ? 'siege' : U.rng ? 'gun' : U.cls === 'mounted' ? 'horse' : 'foot';
  function armyNeeds(g) {
    const n = g.cities.length, count = { siege: 0, gun: 0, horse: 0, foot: 0, sea: 0, air: 0 }; let takers = 0;
    const add = (id, k) => { const U = D.UNITS[id]; if (U.cls === 'civilian' || U.cls === 'recon') return; count[U.domain !== 'land' ? U.domain : roleOf(U)] += k; if (U.domain === 'land' && !U.rng) takers += k; };
    for (const u of g.units) add(u.type, 1);
    for (const c of g.cities) if (c.queue[0] && D.UNITS[c.queue[0]]) add(c.queue[0], 1);
    const soldiers = count.siege + count.gun + count.horse + count.foot;
    const seen = g.foeMil.filter(e => e.owner === g.foe && cityDist(g, e.at) <= 8).length;
    let want = (1.5 + n * 0.6 + g.era * 0.35) * g.style.army * g.level.army;
    if (!seen && g.ambition < 0.4 && !g.race.alarm) want *= g.coach.army;
    want = Math.max(want, seen * 1.1 + 1);
    if (campsNear(g).length && g.turn < 90) want += 1;
    // For a war: enough to take the target, and some more.
    let arming = false;
    if (g.target && g.ambition >= 0.4) {
      const nerve = g.level.nerve * 1.5;
      arming = g.ratio < nerve;
      want = Math.max(want, soldiers < 7 + n + g.era ? (g.ratio < nerve ? soldiers + 1 + Math.ceil(n / 3) : soldiers) : 0, 5 + n * 0.5);
    }
    // A city-state of theirs has no soldiers: a small band and something to break the walls will do.
    const errand = g.coach.vassal > 0 && g.target && g.target.minor && g.ambition < 0.4;
    if (errand) want = Math.max(want, g.coach.vassal + g.guards.size);
    // Somebody has to walk in, and who guards a city does not come along.
    const walkIn = !errand ? 9 : g.army.filter(u => !isShooter(u) && !g.guards.has(u.id)).length + g.cities.filter(c => c.queue[0] && D.UNITS[c.queue[0]] && D.UNITS[c.queue[0]].domain === 'land' && !D.UNITS[c.queue[0]].rng && !['civilian', 'recon'].includes(D.UNITS[c.queue[0]].cls)).length;
    if (walkIn < 2) want = Math.max(want, soldiers + 1);
    const airWar = g.airMind && g.myAir > 0 && g.ambition >= 0.4;
    if (airWar) want = Math.max(want, TROOPS.base + count.air * TROOPS.perPlane);
    if (g.prize || g.lost) want += 3;
    if (g.ambition >= 0.4 && g.gold > 800) want = Math.max(want, soldiers + g.gold / 1200);
    const most = 9 + n * 2.5;     // nobody can use more than that, and every one of them takes time
    want = Math.min(want, most);
    const coast = g.cities.filter(c => g.R.isCoastal(g.state, c)).length, foeShips = g.foeMil.filter(isShip).length;
    const landing = g.target && !g.target.guessed && g.ambition >= 0.4 && HEX.within(g.target.at, 2).some(i => costs(g, SEA)[i]);
    const ships = coast ? Math.min(6, (g.turn > 40 ? 1 : 0) + (coast > 2 ? 1 : 0) + foeShips + (landing ? 2 : 0)) : 0;
    const planesWanted = g.era < 5 ? 0 : !g.airMind ? Math.round((g.ambition >= 0.4 ? 4 : 1) * g.style.army)
      : Math.round(((g.ambition >= 0.4 ? Math.min(AIR.most, 4 + n) : AIR.peace) + (g.foeAir ? n * 0.5 : 0)) * g.style.army);
    const fighters = g.planes.filter(u => def(u).aa).length, flak = g.army.filter(u => def(u).aa).length;
    g.needs = { count, soldiers, short: want - soldiers, most, arming, ships: ships - count.sea, planes: planesWanted - count.air, fighters, flak, takers, airWar, walkIn };
  }

  // Which of the units this city can make suits us best.
  function unitPick(g, options) {
    const { count, soldiers, short, ships, planes: sky, arming } = g.needs, out = new Map();
    const horses = g.foeMil.some(e => def(e).cls === 'mounted'), besiege = g.target && (g.ambition >= 0.4 || g.coach.vassal > 0 && g.target.minor);
    const list = options.filter(x => x.kind === 'unit' && x.ok && !['civilian', 'recon'].includes(D.UNITS[x.id].cls));
    const pick = (dom, f) => best(list.filter(x => D.UNITS[x.id].domain === dom), f);
    const land = pick('land', x => {
      const U = D.UNITS[x.id], role = roleOf(U);
      let v = punchOf(U) - (U.rng ? 3 : 0) - x.cost * 0.06;
      if (role === 'siege') v += besiege && count.siege < soldiers * 0.35 ? 22 : -14;
      if (role === 'gun') v += count.gun < soldiers * 0.4 ? 7 : -8;
      if (role === 'foot') v += count.foot < soldiers * 0.35 ? 9 : 0;
      if (role === 'horse') v += count.horse < soldiers * 0.25 ? 2 : -6;
      if (role === 'horse' && g.race.alarm && count.horse < SPACE.raid) v += 14 * g.race.alarm;
      if (U.flies && (g.needs.airWar || g.race.alarm)) v += SPACE.heli;
      if (g.needs.airWar) v += U.rng ? (role === 'siege' ? -14 : 0) : g.needs.takers < TROOPS.takers ? 20 : 4;
      if (g.needs.walkIn < 2) v += U.rng ? -20 : 12;
      if (U.cls === 'antimounted') v += horses ? 8 : -3;
      if (U.aa && g.foeAir && g.needs.flak < g.cities.length * 0.7) v += 16;
      return v;
    });
    if (land && soldiers < g.needs.most * 1.4) out.set(land.x.id, short > 0 ? Math.max(arming || g.ambition > 1 ? 4.5 : 1.8 + Math.min(2.5, short * 0.6), g.needs.airWar ? AIR.build * TROOPS.build * (1.6 + g.ambition + Math.min(1.5, short * 0.25)) : 0) : 0.05);
    const ship = pick('sea', x => punchOf(D.UNITS[x.id]) + (D.UNITS[x.id].rng ? 4 : 0) - x.cost * 0.05);
    if (ship) out.set(ship.x.id, ships > 0 ? 1.3 + ships * 0.3 : 0.02);
    const plane = pick('air', x => punchOf(D.UNITS[x.id]) + (D.UNITS[x.id].cls === 'air' && D.UNITS[x.id].vsCity > 0 && besiege ? 12 : 0) + (g.foeAir && D.UNITS[x.id].aa && g.needs.fighters < g.cities.length * 0.5 ? 18 : 0) - x.cost * 0.05);
    if (plane) out.set(plane.x.id, sky > 0 ? (1.6 + g.ambition + (g.airMind ? Math.min(1.5, sky * 0.25) : 0)) * (g.airMind ? AIR.build : 1) : 0.02);
    return out;
  }

  // Yields a building, district or wonder would add, with all it changes elsewhere, plus what yields don't show.
  function tryItem(g, c, id, kind) {
    const y0 = cityWorth(g, g.yields.get(c.id)), { R, state } = g;
    if (kind === 'building') {
      const b = D.BUILDINGS[id], danger = g.threat.get(c.id).near.length, exposed = g.foeCities.some(e => HEX.dist(e.at, c.at) <= 9);
      let v = (cityWorth(g, R.cityYields(state, Object.assign({}, c, { buildings: c.buildings.concat(id) }))) - y0 + extras(g, { growth: b.growth && b.growth / g.cities.length, unitRank: b.unitRank && b.unitRank * (c.capital ? 1 : 0.4) })
        + (b.prodPct ? sum(Object.keys(b.prodPct), k => b.prodPct[k]) / 100 * g.yields.get(c.id).total.p * 0.25 * (0.4 + g.ambition) : 0)) * g.H + 6;
      const foes = g.coach.walls ? g.foeMil.filter(e => e.owner === g.foe && HEX.dist(e.at, c.at) <= 9) : [], besieged = g.coach.walls ? foes.length >= 2 && foes.some(e => HEX.dist(e.at, c.at) <= 5) || foes.length >= 3 : danger;
      if (b.def && g.turn < g.coach.walls && !besieged) return 0;      // they only help when somebody comes, and barbarians never take a city
      if (b.def) v += besieged ? b.cost * 5 : exposed ? b.cost * 1.5 : c.capital ? b.cost * 0.9 : b.cost * 0.45;
      if (b.aa) v += g.foes.some(isAir) || g.foeAir ? 150 : 0;
      if (b.heal) v += 15;
      return v;
    }
    if (kind === 'district') {
      const spot = (c.place[id] !== undefined ? R.districtSpots(state, c, id).find(s => s.tile === c.place[id]) : null) || R.districtSpots(state, c, id)[0];
      if (!spot) return 0;
      const pct = g.yields.get(c.id).pct;
      let v = sum(D.YIELDS, k => spot.y[k] * g.w[k] * (k === 'f' ? 1 : 1 + pct[k] / 100)) * g.H;
      const there = Object.assign({}, c, { districts: Object.assign({}, c.districts, { [id]: spot.tile }) });
      const now = cityWorth(g, R.cityYields(state, there));
      const open = Object.keys(D.BUILDINGS).filter(b => D.BUILDINGS[b].district === id && (!D.BUILDINGS[b].tech || g.me.techs.includes(D.BUILDINGS[b].tech)));
      const inside = [];
      for (const b of open) {      // in the order they are built
        inside.push(b);
        const more = (cityWorth(g, R.cityYields(state, Object.assign({}, there, { buildings: c.buildings.concat(inside) }))) - now) * g.H - sum(inside, x => D.BUILDINGS[x].cost) * 1.1;
        if (b === open[open.length - 1]) v += Math.max(0, more) * 0.45;
      }
      if (D.DISTRICTS[id].strike) v += 25 + 60 * Math.min(1, g.ambition) + (g.threat.get(c.id).near.length ? 80 : 0) + (g.foeCities.some(e => HEX.dist(e.at, c.at) <= 9) ? 60 : 0) + (g.cities.some(x => x.districts.encampment !== undefined) ? -50 : 0);
      // A city without one can't build aircraft, so one for all of them is not enough. The good workshops first.
      if (D.DISTRICTS[id].air && g.airMind) v += sum(g.cities, x => x.districts[id] !== undefined || x.queue.includes(id) && x !== c ? 1 : 0) < Math.ceil(g.cities.length * AIR.fields) ? AIR.field * (0.5 + g.yields.get(c.id).total.p / Math.max(1, g.income.p / g.cities.length)) : -40;
      else if (D.DISTRICTS[id].air) v += g.cities.some(x => x.districts.airfield !== undefined) ? -40 : 60 + 200 * g.ambition;
      return v + 15;
    }
    const w = D.WONDERS[id], mine = { wonders: g.me.wonders.concat(id) };
    return (empireWorth(g, mine, Object.assign({}, c, { wonders: c.wonders.concat(id) })) - nowWorth(g) + extras(g, w.empire)) * Math.max(g.H, g.coach.lasting * (g.coach.end - g.turn)) + gifts(g, w.once) + 20;      // a wonder pays until the last turn
  }

  // The city that builds the rockets: where the spaceport is, else the strongest one that can get one.
  function spaceCity(g, options) {
    const port = g.cities.filter(c => c.districts.spaceport !== undefined);
    const b = best(port.length ? port : g.cities, c => {
      if (!port.length && !(options.get(c.id) || []).some(x => x.id === 'spaceport' && x.ok)) return null;
      return g.yields.get(c.id).total.p - (g.threat.get(c.id).near.length ? 50 : 0);
    });
    return b && b.x;
  }

  function production(g) {
    const { R, state, p, me, level, cities } = g;
    if (!cities.length) return;
    armyNeeds(g);
    const options = new Map(cities.map(c => [c.id, R.buildOptions(state, c)])), needs = g.needs;
    const rocket = ROCKETS.find(x => !me.projects.includes(x)), space = g.era >= 5 ? spaceCity(g, options) : null;
    const top = Math.max(1, ...cities.map(c => g.yields.get(c.id).total.p));
    // Nobody fills the last district slot of the strongest city when the space age is near.
    const saving = g.era >= 5 && !cities.some(c => c.districts.spaceport !== undefined) ? best(cities, c => g.yields.get(c.id).total.p).x : null;
    const star = level.rush && g.era >= 2 ? space || best(cities, c => g.yields.get(c.id).total.p).x : null;
    const walkers = g.units.filter(u => u.type === 'settler').length + cities.filter(c => c.queue[0] === 'settler').length;
    const workers = g.units.filter(u => u.type === 'builder'), coming = cities.filter(c => c.queue[0] === 'builder').length;
    let settlersLeft = Math.min(g.maxCities - cities.length - walkers, Math.max(1, Math.ceil(cities.length / 3)) - walkers);
    let jobsLeft = jobs(g).slice(sum(workers, u => u.charges) + coming * 3);
    if (workers.length + coming >= Math.ceil(cities.length * 0.8) + 1 || g.idleBuilders) jobsLeft = [];
    const seats = settlersLeft > 0 && g.home ? best(sites(g), s => g.claimed.some(x => HEX.dist(x, s.at) < D.CITY.minDistance) || dangers(g, s.at).length ? null
      : s.v - Math.min(...cities.map(c => field(g, s.at, g.boats ? AMPH : LAND)[c.at])) * 0.5) : null;
    if (!seats || seats.s < 6) settlersLeft = 0;
    const inWork = new Set(cities.map(c => c.queue[0]).filter(Boolean));
    const picks = new Map();

    // Worth of everything a city could do, per point of production; 1 = pays for itself within the horizon.
    const judge = c => {
      const list = options.get(c.id), y = g.yields.get(c.id), rate = Math.max(1, y.total.p), danger = g.threat.get(c.id), units = unitPick(g, list), out = [];
      const have = sum(g.army.filter(u => HEX.dist(u.at, c.at) <= 4), u => R.damage(punch(u) - g.ref) * u.hp / 100);
      const room = R.districtLimit(state, c) - Object.keys(c.districts).length;
      for (const x of list) {
        if (!x.ok) continue;
        if (x.gives) {          // comes at once and for sure, but never to more than a real building would bring
          out.push({ x, v: 0, r: yieldWorth(g, x.gives) / rate * 0.8 });
          continue;
        }
        const help = 1 + R.prodPct(state, c, x.id) / 100, rest = Math.max(1, x.cost - (c.stored[x.id] || 0));
        let v = 0;
        if (x.id === 'settler') {
          if (settlersLeft <= 0 || danger.near.length) continue;
          const B = D.LOW_CITY_BONUS, n = Math.min(cities.length, B.length - 1), n1 = Math.min(n + 1, B.length - 1);
          // In the end it will be a city like the others.
          v = (Math.max(8 + seats.s * 0.35, nowWorth(g) / cities.length * 0.5) - nowWorth(g) * (B[n] - B[n1]) / (130 + B[n])) * g.H * 1.3;
        } else if (x.id === 'builder') {
          if (g.turn < g.coach.builder) continue;
          v = sum(jobsLeft.slice(0, 3 + (g.effects.charges || 0)), j => j) * g.H * 0.75;
        } else if (x.kind === 'unit') {
          if (D.UNITS[x.id].cls === 'recon') {
            // A second pair of eyes finds the first places to settle.
            if (x.id !== 'scout' || g.turn > 10 || inWork.has('scout') || g.units.filter(isScout).length > 1) continue;
            v = rest * 5;
          }
          else {
            const u = units.get(x.id);
            if (u === undefined) continue;
            v = rest * u;
            if (danger.near.length && D.UNITS[x.id].domain === 'land' && have < danger.power * 1.3) v = rest * (9 + danger.power * 0.05);
          }
        } else if (x.kind === 'project') {
          if (x.id !== rocket || c !== space) continue;
          v = rest * 40;
        } else if (x.id === 'spaceport') {
          if (c !== space) continue;
          v = rest * 40;
        } else {
          if (x.kind === 'wonder' && (inWork.has(x.id) && c.queue[0] !== x.id || rest / rate / help > 30 || danger.near.length)) continue;
          if (x.kind === 'district' && c === saving && room <= 1) continue;
          // The rockets will all be built in one place, so a good player makes one city a great workshop.
          const w = g.w;
          if (c === star && x.kind !== 'wonder') g.w = Object.assign({}, w, { p: w.p * (level.star || 1.7) });
          v = tryItem(g, c, x.id, x.kind);
          g.w = w;
          if (x.id === 'gardens' && c.capital && g.turn < g.coach.gardensTill && cities.length + walkers > 1) v *= g.coach.gardens;      // early food grows into everything else
          if (x.kind === 'wonder') v *= level.vision * g.style.vision * (rest / rate > 15 ? 0.75 : 1) * (rate >= top * 0.6 ? 1 : 0.7);
        }
        // The longer it takes, the later it pays.
        const r = v * help / rest / (1 + rest / rate / help / 50);
        out.push({ x, v, r: r * g.fuzz() });
      }
      return out.sort((a, b) => b.r - a.r);
    };

    for (const c of cities) {
      const now = c.queue[0] || null, cur = now && (R.endless(now) || R.waiting(state, c, now)) ? null : now, danger = g.threat.get(c.id).near.length, mine = {};   // Wealth and Research can be left at any time, and a ship without water waits by itself
      const needNew = !cur || (danger && !D.UNITS[cur]) || (c === space && cur !== 'spaceport' && !D.PROJECTS[cur]) || (cur === 'settler' && g.maxCities - cities.length < 0)
        || (D.UNITS[cur] && !['settler', 'builder'].includes(cur) && needs.short < -2 && !danger);
      let list = null;
      if (needNew || g.gold > level.thrift + 20) list = judge(c);
      if (needNew && list && list.length) {
        let pick = list[0];
        if (!danger && level.whim && g.rnd() < level.whim) pick = list[Math.floor(g.rnd() * list.length)];
        const old = cur && list.find(z => z.x.id === cur);
        // Only an emergency or something far better is worth leaving work half done.
        if (!cur || !old || pick.r > old.r * 2.5) {
          if (pick.x.id !== now) mine.queue = [pick.x.id];
          if (pick.x.id === 'settler') settlersLeft--;
          if (pick.x.id === 'builder') jobsLeft = jobsLeft.slice(3);
          if (D.UNITS[pick.x.id]) {
            const U = D.UNITS[pick.x.id];
            if (U.domain === 'sea') needs.ships--; else if (U.domain === 'air') needs.planes--; else if (U.cls !== 'civilian' && U.cls !== 'recon') { needs.short--; needs.soldiers++; needs.count[roleOf(U)]++; }
          }
          inWork.add(pick.x.id);
        }
      }
      picks.set(c.id, { list, mine, id: mine.queue ? mine.queue[0] : now });
    }
    shopping(g, picks, needs);

    for (const c of cities) {
      const { mine, id } = picks.get(c.id);
      let focus = 'balanced';
      if (id && (D.PROJECTS[id] && !R.endless(id) || id === 'spaceport')) focus = 'production';
      else if (me.gold < 20 && g.net < 0 && c === best(cities, x => g.yields.get(x.id).base.g).x) focus = 'gold';
      else if (g.styleId === 'science' && c.pop >= 8 && g.yields.get(c.id).surplus > 3) focus = 'science';
      if (focus !== c.focus && level.noise < 0.5) mine.focus = focus;
      if (Object.keys(mine).length) g.orders.cities[c.id] = mine;
    }
  }

  // Gold: what helps most for its price. In danger first of all soldiers.
  function shopping(g, picks, needs) {
    const all = [];
    for (const c of g.cities) {
      const { list, id } = picks.get(c.id), danger = g.threat.get(c.id).near.length > 0;
      for (const z of list || []) {
        if (!z.x.buy || z.x.buy > g.gold || z.v <= 0) continue;
        const U = D.UNITS[z.x.id];
        if (U && !U.domain) continue;
        all.push({ c, z, urgent: danger && !!U && z.r >= 8, s: z.v / z.x.buy * (z.x.id === id ? 0.9 : 1) });
      }
    }
    all.sort((a, b) => b.urgent - a.urgent || b.s - a.s || a.c.id - b.c.id);
    // The more of it lies around, the less it has to bring.
    const bargain = g.level.bargain * clamp(1.3 - g.gold / (300 + g.turn * 8), 0.1, 1);
    const done = new Set(), keep = g.coach.bank * (1 + g.turn / 30) + g.level.thrift + Math.max(0, -g.net) * 6 + (g.ambition >= 0.4 ? 30 : 0);
    let bought = 0;
    for (const { c, z, urgent, s } of all) {
      const id = z.x.id, U = D.UNITS[id];
      if (done.has(c.id) || z.x.buy > g.gold - (urgent ? 0 : keep) || (!urgent && s < bargain)) continue;
      if (U && id === 'settler' && c.pop < 3) continue;
      if (U && U.cls !== 'civilian' && !urgent && bought >= Math.max(1, needs.short)) continue;
      if (U && U.cls === 'civilian' && all.some(a => done.has(a.c.id) && g.orders.cities[a.c.id] && g.orders.cities[a.c.id].buy === id)) continue;
      done.add(c.id);
      g.gold -= z.x.buy;
      if (U) bought++;
      const order = picks.get(c.id).mine;
      order.buy = id;
      if (!U) {                   // it is there next turn, so work on something else
        const queue = (order.queue || c.queue).filter(x => x !== id);
        if (!queue.length) { const next = picks.get(c.id).list.find(x => x.x.id !== id && x.x.id !== 'settler'); if (next) queue.push(next.x.id); }
        order.queue = queue;
      }
      g.orders.cities[c.id] = order;
    }
  }

  // ---------- A turn ----------

  function plan(state, p, opts) {
    const g = look(state, p, opts || {});
    g.maxCities = g.o.cities || Math.max(2, Math.round(g.style.cities * g.level.cities));
    g.frontier = g.units.some(isShip) ? frontier(g) : [];
    guards(g);
    warPlan(g);
    sabotage(g);
    fight(g);
    raid(g);
    upgrades(g);
    settlers(g);
    soldiers(g);
    scouts(g);
    ships(g);
    planes(g);
    builders(g);
    research(g);
    policies(g);
    envoys(g);
    production(g);
    if (g.o.trace) g.o.trace(g);
    return g.orders;
  }

  FT.aiLong = { plan, LEVELS: Object.keys(LEVELS), STYLES: Object.keys(STYLES) };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
