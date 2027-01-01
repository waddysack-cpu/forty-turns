// The long half of the rules: what "Endless" does in another way than the short game (FT.rulesLong, called through
// FT.rules) and the questions only it has. Loaded after rules.js. Read-only as well.
// Everything a building, tech, policy and so on does is written down as effect keys in data-long.js and added up here.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex, R = FT.rules;
  const { side, addTo, sumParts, isCity, knownBoard, flood, heapPush, heapPop } = FT.rulesKit;
  const MAX_GROWTH = 75;          // % less food to grow, however many things help
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const zero = () => ({ f: 0, p: 0, g: 0, s: 0, c: 0 });
  const any = y => !!y && D.YIELDS.some(k => y[k]);
  const other = p => 1 - p;
  let N, cache, recent, cityCache, dangers; // see refresh() at the bottom

  // ---------- Effects ----------

  // Adds up effect objects: numbers add, lists join, true stays true.
  function merge(into, e) {
    for (const k of Object.keys(e)) {
      const v = e[k];
      if (Array.isArray(v)) into[k] = (into[k] || []).concat(v);
      else if (v && typeof v === 'object') merge(into[k] || (into[k] = {}), v);
      else if (v === true) into[k] = true;
      else into[k] = (into[k] || 0) + v;
    }
    return into;
  }

  const envoysOf = (state, p, id) => has(state.players[p].envoys, id) ? state.players[p].envoys[id] : 0;
  function suzerainOf(state, id) {
    const c = state.cities[id];
    if (!c || !c.minor) return null;
    const a = envoysOf(state, 0, id), b = envoysOf(state, 1, id);
    return a === b || Math.max(a, b) < D.ENVOY.suzerain ? null : a > b ? 0 : 1;
  }
  const stateOfCity = city => {
    for (const id of Object.keys(D.CITY_STATES)) if (D.CITY_STATES[id].name === city.name) return D.CITY_STATES[id];
    return null;
  };

  // Everything that works for the whole empire of p, added up (`sum`) and by source (`list`, for texts).
  function collect(state, p) {
    const pl = state.players[p], list = [], civ = D.CIVS[pl.civ] || {};
    const add = (name, e) => { if (e) list.push({ name, e }); };
    add(civ.name, civ.empire);
    let era = 0;
    for (const id of pl.techs) {
      const t = D.TECHS[id];
      era = Math.max(era, t.era);
      if (t.boost || t.empire) add(t.name, t.boost ? Object.assign({ boost: t.boost }, t.empire) : t.empire);
    }
    for (const id of pl.wonders) add(D.WONDERS[id].name, D.WONDERS[id].empire);
    for (const id of pl.policies || []) add(D.POLICIES[id].name, D.POLICIES[id].empire);
    for (const id of pl.trees || []) add(D.POLICY_TREES[id].name, D.POLICY_TREES[id].empire);
    for (const id of pl.projects || []) add(D.PROJECTS[id].name, D.PROJECTS[id].empire);
    let suzerain = 0;
    for (const id of Object.keys(pl.envoys || {})) {
      const c = state.cities[id];
      if (!c || !c.minor) continue;
      for (const b of D.CITY_STATE_TYPES[c.minor].bonuses) if (pl.envoys[id] >= b.at) add(c.name, b.empire);
      if (suzerainOf(state, id) === p) { suzerain++; add(c.name, (stateOfCity(c) || {}).empire); }
    }
    const sum = {};
    for (const s of list) merge(sum, s.e);
    return {
      sum, era, suzerain, list, tiles: new Map(),
      // Only what each question needs, so that nobody walks through 64 technologies.
      yields: list.filter(({ e }) => e.y || e.pct || e.capitalY || e.capitalPct || e.suzerainY),
      fighting: list.filter(({ e }) => e.unitStr || e.str),
      cities: list.filter(({ e }) => e.cityDef),
    };
  }
  const NOTHING = { sum: {}, era: 0, suzerain: 0, list: [], tiles: new Map(), yields: [], fighting: [], cities: [] };
  // Cached by everything it depends on. recent: the last answer for this very player object, good while its lists
  // are the same ones and have not grown; that saves making the long key thousands of times a turn.
  const LISTS = ['techs', 'wonders', 'policies', 'trees', 'projects'];
  function effectsOf(state, p) {
    if (p === 2) return NOTHING;
    const pl = state.players[p], last = recent.get(pl);
    let envoys = pl.civ;
    for (const id in pl.envoys) {
      const c = state.cities[id];
      if (c && c.minor) envoys += '|' + c.name + pl.envoys[id] + (suzerainOf(state, id) === p ? '*' : '');
    }
    if (last && last.envoys === envoys && LISTS.every((k, n) => last.lists[n] === pl[k] && (!pl[k] || last.sizes[n] === pl[k].length))) return last.out;
    const key = envoys + '|' + LISTS.map(k => (pl[k] || []).join()).join('|');
    let out = cache.get(key);
    if (!out) {
      if (cache.size > 300) cache.clear();
      cache.set(key, out = collect(state, p));
    }
    recent.set(pl, { envoys, out, lists: LISTS.map(k => pl[k]), sizes: LISTS.map(k => pl[k] ? pl[k].length : 0) });
    return out;
  }
  // The same for what works only in one city: its buildings and wonders.
  function cityEffects(city) {
    const key = city.buildings.join() + '|' + (city.wonders || []).join();
    let out = cityCache.get(key);
    if (!out) {
      if (cityCache.size > 2000) cityCache.clear();
      out = {};
      const add = def => { for (const k of Object.keys(D.EFFECTS)) if (def && k in def && D.EFFECTS[k].at !== 'empire') merge(out, { [k]: def[k] }); };
      for (const id of city.buildings) if (has(D.BUILDINGS, id)) add(D.BUILDINGS[id]);
      for (const id of city.wonders || []) if (has(D.WONDERS, id)) add(D.WONDERS[id]);
      cityCache.set(key, out);
    }
    return out;
  }
  const num = (e, k) => e.sum[k] || 0;
  // What an effect map like { melee: 2, land: 1, any: 3 } gives to something that is all of these words.
  const forWords = (map, words) => map ? words.reduce((n, w) => n + (has(map, w) ? map[w] : 0), 0) : 0;
  const era = (state, p) => effectsOf(state, p).era;

  // ---------- Tiles ----------

  const knows = (state, p, tech) => !tech || R.playerOf(state, p).techs.includes(tech);
  const visibleResource = (techs, r) => r && (!D.RESOURCES[r].reveal || techs.includes(D.RESOURCES[r].reveal)) ? r : null;
  // The resource as p knows it: null where the tech that shows it is missing.
  const resourceAt = (state, p, i) => visibleResource(R.playerOf(state, p).techs, state.tiles[i].r);
  const sea = t => !!D.TERRAIN[t.t].sea;
  const solid = t => !D.TERRAIN[t.t].impassable && !(t.f && D.FEATURES[t.f].impassable);
  const matches = (on, t, r) => !(on.terrain && !on.terrain.includes(t.t)) && !(on.feature && !on.feature.includes(t.f))
    && !(on.resource && !on.resource.includes(r)) && !(on.imp && !on.imp.includes(t.imp)) && !(on.flat && t.f);

  function rawYield(state, p, t) {
    const pl = R.playerOf(state, p), civ = D.CIVS[pl.civ] || {}, y = zero();
    if (D.TERRAIN[t.t].unworkable) {
      if (civ.mountain && t.t === 'mountain') {
        addTo(y, civ.mountain.y, 1);
        for (const id of pl.techs) addTo(y, civ.mountain.tech[id], 1);
      }
      return y;
    }
    const r = visibleResource(pl.techs, t.r);
    addTo(y, D.TERRAIN[t.t].y, 1);
    if (t.f) addTo(y, D.FEATURES[t.f].y, 1);
    if (r) addTo(y, D.RESOURCES[r].y, 1);
    if (t.imp) addTo(y, D.IMPROVEMENTS[t.imp].y, 1);
    for (const b of effectsOf(state, p).sum.boost || []) if (matches(b.on, t, r)) addTo(y, b.y, 1);
    return y;
  }
  const NO_YIELD = zero();
  // Returns i => yields (do not change them). District tiles are not worked: they pay through cityYields.
  function yieldTable(state, p) {
    const table = p === 2 ? new Map() : effectsOf(state, p).tiles;
    return i => {
      const t = state.tiles[i];
      if (t.d) return NO_YIELD;
      const k = t.t + ',' + t.f + ',' + t.r + ',' + t.imp;
      let y = table.get(k);
      if (!y) table.set(k, y = rawYield(state, p, t));
      return y;
    };
  }
  const tileYield = (state, p, i) => Object.assign({}, yieldTable(state, p)(i));
  function workable(state, p, i) {
    const t = state.tiles[i];
    return !t.d && (!D.TERRAIN[t.t].unworkable || (t.t === 'mountain' && !!(D.CIVS[R.playerOf(state, p).civ] || {}).mountain));
  }
  // What buildings and wonders of this city add to a tile it works.
  function cityBoost(state, city, i) {
    const y = zero(), boost = cityEffects(city).boost;
    if (boost) {
      const t = state.tiles[i], r = resourceAt(state, city.owner, i);
      for (const b of boost) if (matches(b.on, t, r)) addTo(y, b.y, 1);
    }
    return y;
  }

  function visible(state, p) {
    if (p === 2) return new Array(N).fill(1);
    const out = new Array(N).fill(0), more = num(effectsOf(state, p), 'sight');
    const see = (i, r) => { for (const j of HEX.within(i, r)) out[j] = 1; };
    for (const id in state.units) {
      const u = state.units[id];
      if (u.owner !== p) continue;
      see(u.at, (embarked(state, u) ? D.EMBARK.sight : D.UNITS[u.type].sight + (state.tiles[u.at].f === 'hills' ? 1 : 0)) + more);
    }
    const mine = {};
    for (const id in state.cities) {
      const c = state.cities[id];
      if (c.owner !== p && suzerainOf(state, id) !== p) continue;
      mine[id] = true;
      see(c.at, D.CITY.sight);
      for (const d of Object.keys(c.districts || {})) see(c.districts[d], D.DISTRICT.sight);
    }
    for (let i = 0; i < N; i++) if (!out[i] && mine[state.tiles[i].owner]) out[i] = 1;
    return out;
  }

  // ---------- Movement ----------

  const isLand = U => U.domain === 'land' && !U.flies;
  // A land unit on water is on a boat.
  const embarked = (state, unit, i) => isLand(D.UNITS[unit.type]) && sea(state.tiles[i === undefined || i === null ? unit.at : i]);
  const isCoastal = (state, city) => HEX.neighbors(city.at).some(i => sea(state.tiles[i]));

  function walker(state, unit) {
    const U = D.UNITS[unit.type], p = unit.owner, e = effectsOf(state, p), move = e.sum.move;
    const cost = i => {
      const t = state.tiles[i], ter = D.TERRAIN[t.t], f = t.f ? D.FEATURES[t.f] : null;
      if (U.domain === 'air') return Infinity;
      if (U.flies) return 1;
      if (ter.sea) {
        if ((ter.deep && !e.sum.ocean) || (U.domain === 'land' && !e.sum.embark)) return Infinity;
        return f ? Math.max(ter.move, f.move) : ter.move;
      }
      const city = R.cityAt(state, i);
      if (U.domain === 'sea') return city && isCoastal(state, city) ? 1 : Infinity;
      if (ter.impassable || (f && f.impassable) || (p === 2 && city && city.owner === 2)) return Infinity;
      return f && !U.rough ? Math.max(ter.move, f.move) : ter.move;
    };
    const atSea = isLand(U) ? i => sea(state.tiles[i]) : null;
    const dry = U.mv + forWords(move, [U.cls, U.domain]), own = U.domain === 'land' ? num(e, 'moveOwn') : 0;
    const wet = D.EMBARK.mv[e.era] + forWords(move, ['embarked']);
    return {
      cost,
      full: i => atSea && atSea(i) ? wet : dry + (own && R.ownerAt(state, i) === p ? own : 0),
      // Getting on or off a boat takes all moves that are left.
      shore: atSea && ((from, to) => atSea(from) !== atSea(to)),
      // Nobody fights from or against the land and the water at once, except ships at cities and landings on a shore.
      canStrike: i => !atSea || !atSea(i),
    };
  }
  const moveCost = (state, unit, i) => walker(state, unit).cost(i);
  const movesFrom = (state, unit, i) => walker(state, unit).full(i);

  const isBase = (state, p, i) => {
    const city = R.cityAt(state, i), t = state.tiles[i];
    return city ? city.owner === p : !!t.d && !!D.DISTRICTS[t.d].air && R.ownerAt(state, i) === p;
  };
  const roomForAir = (state, i) => R.airAt(state, i).length < D.AIR.slots;
  // Where an aircraft can move to in one turn.
  function airBases(state, unit) {
    const out = [];
    for (const i of HEX.within(unit.at, movesFrom(state, unit, unit.at))) {
      if (i !== unit.at && isBase(state, unit.owner, i) && roomForAir(state, i)) out.push(i);
    }
    return out;
  }

  // ---------- Fighting ----------

  const wound = unit => -Math.floor((100 - unit.hp) / 10) * D.COMBAT.woundPer10;

  function strength(state, unit, ctx) {
    ctx = ctx || {};
    const C = D.COMBAT, U = D.UNITS[unit.type], role = ctx.role || 'defend', vs = ctx.vs || null;
    const p = unit.owner, parts = [], e = effectsOf(state, p), fights = role !== 'defend';
    const add = (label, v) => { if (v) parts.push({ label, v }); };
    const at = ctx.at === undefined || ctx.at === null ? (fights && vs ? vs.at : unit.at) : ctx.at;
    const from = fights ? (ctx.from === undefined || ctx.from === null ? unit.at : ctx.from) : at;   // where this unit is
    const boat = embarked(state, unit, from), landing = boat && role === 'attack' && !sea(state.tiles[at]);
    if (boat && !landing) parts.push({ label: 'On a boat', v: D.EMBARK.str[e.era] });
    else parts.push({ label: U.name, v: role === 'shoot' ? U.rstr || 0 : U.str });
    if (landing) add('Landing', D.EMBARK.landing);
    if (role === 'attack') add('Attack', U.att);
    add('Wounded', wound(unit));
    add('Experience', Math.min(unit.rank, C.maxRank) * C.rank);
    if (p === 2) add('Barbarians', D.BARBARIANS.str);

    const home = R.ownerAt(state, from) === p;
    const words = [U.cls, U.domain, fights ? 'attack' : 'defend', home ? 'home' : 'abroad'];
    if (isCity(vs)) words.push('city');
    else if (vs && vs.owner === 2) words.push('wild');
    for (const s of e.fighting) add(s.name, (s.e.unitStr || 0) + forWords(s.e.str, words));

    if (!fights) {
      const t = state.tiles[at];
      add(D.TERRAIN[t.t].name, D.TERRAIN[t.t].def);
      if (t.f) add(D.FEATURES[t.f].name, D.FEATURES[t.f].def);
      if (!boat) add('Fortified', C.fortify[Math.min(unit.fort, C.fortify.length - 1)]);
    } else {
      if (role === 'attack' && vs) {
        let n = 0;
        for (const id in state.units) {
          const u = state.units[id];
          if (u.owner === p && u.id !== unit.id && R.isMilitary(u) && !R.isAir(u) && HEX.dist(u.at, at) === 1) n++;
        }
        add('Flanking', Math.min(n, C.flankMax) * C.flank);
      }
      const civ = D.CIVS[R.playerOf(state, p).civ] || {};
      if (civ.attackAbroad && !home) add(civ.leaderAbility, civ.attackAbroad);
    }
    if (isCity(vs)) {
      if (fights) add('Against a city', (role === 'shoot' ? C[U.cls + 'VsCity'] || 0 : 0) + (U.vsCity || 0));
    } else if (vs) {
      const V = D.UNITS[vs.type], bonus = D.CLASS_BONUS[U.cls];
      if (role === 'shoot') add('Against a unit', C[U.cls + 'VsUnit']);
      // No class bonus while being shot at from a distance, and none on a boat.
      if (!(role === 'defend' && R.isRanged(vs)) && !boat) {
        add('Against ' + V.name, (bonus && bonus[V.cls] || 0) + forWords(U.vs, [V.cls, vs.type]));
      }
    }
    return sumParts(parts);
  }

  function cityStrength(state, city, opts) {
    const C = D.CITY, parts = [], p = city.owner;
    const add = (label, v) => { if (v) parts.push({ label, v }); };
    if (city.minor) {
      add('City-state', D.CITY_STATE.str);
      add('Grows with time', Math.floor(D.CITY_STATE.strPer100 * state.turn / 100));
      return sumParts(parts);
    }
    const civ = D.CIVS[R.playerOf(state, p).civ] || {}, e = effectsOf(state, p);
    add('City', C.strBase);
    add('Population', Math.min(C.strPopMax, city.pop * C.strPerPop));
    add(D.ERAS[e.era] + ' era', e.era * C.strPerEra);
    for (const b of city.buildings) if (has(D.BUILDINGS, b)) add(D.BUILDINGS[b].name, D.BUILDINGS[b].def);
    for (const s of e.cities) add(s.name, s.e.cityDef);
    if (civ.mountainCityDef && HEX.neighbors(city.at).some(i => state.tiles[i].t === 'mountain')) add(civ.leaderAbility, civ.mountainCityDef);
    if (!(opts && opts.noGarrison)) {
      const u = R.groundAt(state, city.at);
      if (u && u.owner === p && R.isMilitary(u)) add('Garrison', C.strGarrison);
    }
    return sumParts(parts);
  }
  function cityMaxHp(state, city) {
    if (city.minor) return D.CITY_STATE.hp;
    return D.CITY.hp + (cityEffects(city).hp || 0) + num(effectsOf(state, city.owner), 'cityHp');
  }
  // Tiles this city shoots from, one shot each: the city itself with walls, its encampment.
  function strikeTiles(city) {
    const out = [];
    if (cityEffects(city).strike) out.push(city.at);
    for (const d of Object.keys(city.districts || {})) if (D.DISTRICTS[d].strike) out.push(city.districts[d]);
    return out;
  }

  // The strongest thing that shoots at aircraft of p when they attack tile i: { v, name } or null.
  function aaAt(state, i, p) {
    let best = null;
    const take = (v, name) => { if (!best || v > best.v) best = { v, name }; };
    for (const id in state.units) {
      const u = state.units[id], U = D.UNITS[u.type];
      if (U.aa && u.owner !== p && HEX.dist(u.at, i) <= D.AIR.aaRange && !embarked(state, u)) take(U.aa + wound(u), U.name);
    }
    for (const id in state.cities) {
      const c = state.cities[id], aa = c.owner !== p && !c.minor && cityEffects(c).aa;
      if (aa && HEX.dist(c.at, i) <= D.AIR.aaRange) take(aa, c.name);
    }
    return best;
  }
  // Damage an aircraft takes for attacking tile i.
  function returnFire(state, unit, i) {
    const aa = R.isAir(unit) ? aaAt(state, i, unit.owner) : null;
    if (!aa) return 0;
    return R.damage(aa.v - D.UNITS[unit.type].str - wound(unit) - Math.min(unit.rank, D.COMBAT.maxRank) * D.COMBAT.rank);
  }

  // ---------- Research and culture ----------

  const share = (n, off) => Math.floor(n * (100 - Math.min(90, off)) / 100);
  function techCost(state, p, id) {
    const cost = D.TECHS[id].cost;
    return state.players[other(p)].techs.includes(id) ? share(cost, D.TECH_KNOWN_DISCOUNT + num(effectsOf(state, p), 'knownPct')) : cost;
  }

  // Price of the next policy; `more` = that many others are taken before it.
  function policyCost(state, p, more) {
    const P = D.POLICY, n = (state.players[p].policies || []).length + (more || 0);
    const cost = P.base + P.lin * n + Math.floor(P.quad * n * n / 100);
    const cities = Math.max(0, R.citiesOf(state, p).length - 1);
    return share(Math.floor(cost * (100 + P.perCity * cities) / 100), num(effectsOf(state, p), 'policyPct'));
  }
  // planned: policies already in the orders of this turn; they count as owned and paid.
  function policyOptions(state, p, planned) {
    if (!D.POLICY) return [];
    const pl = state.players[p], owned = (pl.policies || []).slice(), now = era(state, p), known = [];
    let free = pl.freePolicies || 0, culture = pl.culture || 0;
    for (const id of planned || []) {
      if (!has(D.POLICIES, id) || owned.includes(id)) continue;
      if (free > 0) free--; else culture -= policyCost(state, p, known.length);
      known.push(id);
      owned.push(id);
    }
    const cost = free > 0 ? 0 : policyCost(state, p, known.length);
    return Object.keys(D.POLICY_TREES).map(tree => {
      const T = D.POLICY_TREES[tree], open = now >= T.era;
      const items = T.items.map(id => {
        const P = D.POLICIES[id], have = owned.includes(id), missing = P.needs.find(n => !owned.includes(n));
        const why = have ? '' : !open ? `Opens in the ${D.ERAS[T.era]} era` : missing ? 'Needs ' + D.POLICIES[missing].name
          : culture < cost ? 'Not enough culture' : '';
        return { id, name: P.name, text: P.text, ok: !have && !why, why, have };
      });
      return { tree, name: T.name, era: T.era, text: T.text, open, done: items.every(x => x.have), items };
    });
  }

  // City-states p has found. planned: envoys already in the orders of this turn, a list of city ids.
  function envoyInfo(state, p, planned) {
    const out = [];
    for (const id of Object.keys(state.cities)) {
      const c = state.cities[id];
      if (!c.minor || !R.exploredBy(state, p, c.at)) continue;
      const mine = envoysOf(state, p, id) + (planned || []).filter(x => String(x) === id).length, theirs = envoysOf(state, other(p), id);
      const top = Math.max(mine, theirs), suzerain = mine === theirs || top < D.ENVOY.suzerain ? null : mine > theirs ? p : other(p);
      const type = D.CITY_STATE_TYPES[c.minor];
      out.push({
        city: c.id, type: c.minor, typeName: type.name, name: c.name, at: c.at, mine, theirs, suzerain,
        bonuses: type.bonuses.map(b => ({ at: b.at, text: b.text, on: mine >= b.at })),
        unique: (stateOfCity(c) || { text: '' }).text, uniqueOn: suzerain === p,
      });
    }
    return out;
  }

  // ---------- Districts ----------

  const ofDistrict = (map, id) => map ? [map[id], map.any] : [];
  // Yields of a district of this city on tile i, and where they come from.
  function districtYield(state, city, id, i) {
    const dd = D.DISTRICTS[id], p = city.owner, E = effectsOf(state, p).sum, C = cityEffects(city), parts = [];
    const add = (label, y) => { if (any(y)) parts.push({ label, y }); };
    add(dd.name, addTo(zero(), dd.y, 1));
    const next = zero();
    for (const a of dd.adj) {
      const names = [];
      let n = 0;
      for (const j of HEX.neighbors(i)) {
        const t = state.tiles[j], want = a.on.district;
        let name = null;
        if (want) {
          const centre = R.cityAt(state, j);
          if (centre ? want.includes('city') || want.includes('any') : t.d && (want.includes('any') || want.includes(t.d))) name = centre ? 'City centre' : D.DISTRICTS[t.d].name;
        } else if (!t.d && matches(a.on, t, resourceAt(state, p, j))) {
          name = a.on.resource ? D.RESOURCES[t.r].name : a.on.imp ? D.IMPROVEMENTS[t.imp].name : a.on.feature ? D.FEATURES[t.f].name : D.TERRAIN[t.t].name;
        }
        if (!name) continue;
        n++;
        if (!names.includes(name)) names.push(name);
      }
      n = Math.floor(n / (a.per || 1));
      if (!n) continue;
      const y = addTo(zero(), a.y, n);
      addTo(next, y, 1);
      add(names.join(', '), y);
    }
    const pct = [...ofDistrict(E.adjPct, id), ...ofDistrict(C.adjPct, id)].reduce((n, v) => n + (v || 0), 0);
    if (pct) {
      const y = zero();
      for (const k of D.YIELDS) y[k] = Math.floor(next[k] * pct / 100);
      add(`Neighbours +${pct}%`, y);
    }
    const more = zero();
    for (const y of [...ofDistrict(E.districtY, id), ...ofDistrict(C.districtY, id)]) addTo(more, y, 1);
    add('Bonuses', more);
    if (dd.perWonder) add('Wonders', addTo(zero(), dd.perWonder, (city.wonders || []).length));
    return { y: parts.reduce((sum, x) => addTo(sum, x.y, 1), zero()), parts, next };
  }

  function spotOk(state, city, id, i) {
    const t = state.tiles[i], dd = D.DISTRICTS[id], place = dd.place || {};
    if (!t || t.owner !== city.id || t.d || t.camp || t.hut || HEX.dist(i, city.at) > D.CITY.workRadius || R.cityAt(state, i)) return false;
    for (const k of Object.keys(city.place || {})) if (k !== id && city.place[k] === i) return false;
    if (place.terrain ? !place.terrain.includes(t.t) : !solid(t)) return false;
    if (D.DISTRICT.notOn.includes(t.f) || resourceAt(state, city.owner, i)) return false;
    if (place.flat && t.f && !D.DISTRICT.clears.includes(t.f)) return false;
    const around = HEX.neighbors(i);
    return !(place.notByCity && around.some(j => R.cityAt(state, j))) && !(place.byLand && !around.some(j => solid(state.tiles[j])));
  }
  const worth = y => y.f * 3 + y.p * 3 + y.g * 2 + y.s * 3 + y.c * 3;
  // Tiles for a new district, best first: good neighbours count double, the tile it uses up counts against it.
  function districtSpots(state, city, id) {
    if (!has(D.DISTRICTS, id) || has(city.districts, id)) return [];
    const table = yieldTable(state, city.owner), out = [];
    for (const i of HEX.within(city.at, D.CITY.workRadius)) {
      if (!spotOk(state, city, id, i)) continue;
      const { y, parts, next } = districtYield(state, city, id, i);
      out.push({ tile: i, y, parts, v: 2 * worth(next) - worth(table(i)) - (state.tiles[i].imp ? 2 : 0) });
    }
    out.sort((a, b) => b.v - a.v || HEX.dist(a.tile, city.at) - HEX.dist(b.tile, city.at) || side(city.owner, a.tile) - side(city.owner, b.tile));
    return out.map(({ tile, y, parts }) => ({ tile, y, parts }));
  }
  const districtLimit = (state, city) => D.DISTRICT.base + Math.floor(city.pop / D.DISTRICT.popPer) + num(effectsOf(state, city.owner), 'districtSlots');

  // ---------- Yields of a city ----------

  function lowCityBonus(state, p) {
    const n = R.citiesOf(state, p).length, bonus = D.LOW_CITY_BONUS[Math.min(n, D.LOW_CITY_BONUS.length - 1)];
    return Math.floor(bonus * (100 + num(effectsOf(state, p), 'lowCityPct')) / 100);
  }

  function cityYields(state, city) {
    const C = D.CITY, p = city.owner, pl = R.playerOf(state, p), civ = D.CIVS[pl.civ] || {}, table = yieldTable(state, p);
    const e = effectsOf(state, p), E = e.sum, here = cityEffects(city), wonders = city.wonders || [];
    const parts = [], base = zero(), pct = zero();
    const flat = (label, y) => { if (any(y)) { parts.push({ label, y }); addTo(base, y, 1); } };
    const percent = (label, y) => { if (any(y)) { const all = addTo(zero(), y, 1); parts.push({ label, pct: all }); addTo(pct, all, 1); } };
    const times = (y, n) => addTo(zero(), y, n);

    const centre = table(city.at), c = zero();
    for (const k of D.YIELDS) c[k] = Math.max(centre[k], C.centerMin[k]);
    flat('City centre', c);
    const land = zero(), extra = zero();
    for (const i of city.worked) { addTo(land, table(i), 1); addTo(extra, cityBoost(state, city, i), 1); }
    flat('Worked tiles', land);
    flat('Buildings on tiles', extra);
    const people = times(C.perPop, city.pop);
    for (const k of D.YIELDS) {
      const n = (C.popPct[k] || 0) + (E.popPct && E.popPct[k] || 0) + (here.popPct && here.popPct[k] || 0);
      people[k] += Math.floor(city.pop * n / 100);
    }
    flat('Citizens', people);
    flat('Citizens without a tile', times(C.unemployed, Math.max(0, city.pop - city.worked.length)));
    if (city.capital) flat('Capital', times(C.capital, 1));
    if (civ.cityY) flat(civ.name, times(civ.cityY, 1));
    for (const id of city.buildings) {
      if (!has(D.BUILDINGS, id)) continue;
      const y = times(D.BUILDINGS[id].y, 1);
      if (E.buildingY) addTo(y, E.buildingY[id], 1);
      if (here.buildingY) addTo(y, here.buildingY[id], 1);
      flat(D.BUILDINGS[id].name, y);
    }
    let growth = (E.growth || 0) + (here.growth || 0);
    for (const id of Object.keys(city.districts || {})) {
      flat(D.DISTRICTS[id].name, districtYield(state, city, id, city.districts[id]).y);
      growth += D.DISTRICTS[id].growth || 0;
    }
    for (const id of wonders) flat(D.WONDERS[id].name, times(D.WONDERS[id].y, 1));
    if (wonders.length) flat('Wonders here', addTo(times(E.perWonder, wonders.length), here.perWonder, wonders.length));
    for (const s of e.yields) {
      const y = times(s.e.y, 1);
      if (city.capital) addTo(addTo(y, s.e.capitalY, 1), s.e.suzerainY, e.suzerain);
      flat(s.name, y);
    }

    const everywhere = v => ({ f: v, p: v, g: v, s: v, c: v });
    if (p !== 2) percent('Few cities', everywhere(lowCityBonus(state, p)));
    percent('Handicap', everywhere((pl.handicap || 0) * D.HANDICAP_STEP));
    if (civ.mountainPct) {
      const n = HEX.within(city.at, C.workRadius).filter(i => state.tiles[i].owner === city.id && state.tiles[i].t === 'mountain').length;
      percent(civ.leaderAbility, times(civ.mountainPct.y, Math.min(n, civ.mountainPct.max)));
    }
    for (const id of city.buildings) if (has(D.BUILDINGS, id)) percent(D.BUILDINGS[id].name, D.BUILDINGS[id].pct);
    for (const id of wonders) percent(D.WONDERS[id].name, D.WONDERS[id].pct);
    for (const s of e.yields) percent(s.name, city.capital ? addTo(times(s.e.pct, 1), s.e.capitalPct, 1) : s.e.pct);

    const total = zero();
    for (const k of ['p', 'g', 's', 'c']) total[k] = Math.floor(base[k] * (100 + pct[k]) / 100);
    const eat = city.pop * C.eatPerPop, n = city.pop - 1;
    let surplus = base.f - eat;
    if (surplus > 0) surplus = Math.floor(surplus * (100 + pct.f) / 100);
    total.f = eat + surplus;
    const need = C.growBase + C.growPerPop * n + Math.floor(C.growQuad * n * n / 100);
    // Production that goes into Wealth or Research. `made` is not in `base`: no percentage counts for it.
    const now = city.queue ? inWork(state, city) : undefined, job = now ? endless(now) : null;
    if (job) {
      const made = turned(state, city, now, total.p);
      if (any(made)) { addTo(total, made, 1); parts.push({ label: job.name, made }); }
    }
    const growNeed = Math.max(1, Math.floor(need * (100 - Math.min(MAX_GROWTH, growth)) / 100));
    const turnsToGrow = surplus > 0 ? Math.max(1, Math.ceil((growNeed - city.food) / surplus)) : null;
    return { total, base, pct, eat, surplus, growNeed, turnsToGrow, parts };
  }

  const FOCUS = {
    balanced:   { f: 10, p: 10, g: 5, s: 8, c: 8 },
    food:       { f: 1000, p: 10, g: 5, s: 8, c: 8 },
    production: { f: 6, p: 40, g: 4, s: 5, c: 5 },
    gold:       { f: 6, p: 6, g: 40, s: 5, c: 5 },
    science:    { f: 6, p: 6, g: 4, s: 40, c: 6 },
  };
  // As in the short game, with a wider reach.
  function autoWork(state, city) {
    if (city.minor) return [];
    const p = city.owner, table = yieldTable(state, p), spots = [];
    for (const i of HEX.within(city.at, D.CITY.workRadius)) {
      if (i === city.at || state.tiles[i].owner !== city.id || !workable(state, p, i)) continue;
      spots.push({ i, d: HEX.dist(i, city.at), s: side(p, i), y: addTo(cityBoost(state, city, i), table(i), 1) });
    }
    const w = FOCUS[has(FOCUS, city.focus) ? city.focus : 'balanced'];
    const want = w === FOCUS.balanced ? 2 + Math.floor(city.pop / 3) : 0;
    const fixed = cityYields(state, Object.assign({}, city, { worked: [] })).base.f - city.pop * D.CITY.eatPerPop;
    let best = null, bestFood = 0;
    for (const f of [w.f, 15, 20, 30, 60, 1000]) {
      if (f < w.f) continue;
      for (const s of spots) s.v = s.y.f * f + s.y.p * w.p + s.y.g * w.g + s.y.s * w.s + s.y.c * w.c;
      const picked = spots.slice().sort((a, b) => b.v - a.v || a.d - b.d || a.s - b.s).slice(0, city.pop);
      const food = picked.reduce((n, s) => n + s.y.f, fixed);
      if (!best || food > bestFood) { best = picked; bestFood = food; }
      if (bestFood >= want) break;
    }
    return best.map(s => s.i).sort((a, b) => a - b);
  }

  // ---------- Building and buying ----------

  const SETS = [['unit', 'UNITS'], ['building', 'BUILDINGS'], ['district', 'DISTRICTS'], ['wonder', 'WONDERS'], ['project', 'PROJECTS']];
  function itemOf(id) {
    if (typeof id === 'string') for (const [kind, set] of SETS) if (has(D[set], id)) return { kind, def: D[set][id] };
    return null;
  }
  // A project that never ends, or null.
  const endless = id => has(D.PROJECTS, id) && D.PROJECTS[id].endless ? D.PROJECTS[id] : null;
  // What a city that makes p production gets out of it in a turn.
  const turned = (state, city, id, p) => addTo(zero(), D.PROJECTS[id].endless, Math.floor((towards(state, city, id, p) + city.overflow) / D.PROJECTS[id].per));
  // Nothing comes after work that never ends, so it always stands last, and only the one chosen last.
  function endlessLast(queue) {
    const jobs = queue.filter(endless);
    return jobs.length ? queue.filter(id => !endless(id)).concat(jobs[jobs.length - 1]) : queue;
  }
  function itemCost(state, city, id) {
    if (endless(id)) return Infinity;
    const { def } = itemOf(id), p = city.owner;
    return def.cost + (def.perTech || 0) * R.playerOf(state, p).techs.length
      + (id === 'settler' ? D.SETTLER.extraCostPerCity * R.citiesOf(state, p).length : 0);
  }
  const storedFor = (city, id) => has(city.stored, id) ? city.stored[id] : 0;
  function buyCost(state, city, id) {
    const { kind } = itemOf(id);
    if (kind !== 'unit' && kind !== 'building') return null;
    const rest = Math.max(0, itemCost(state, city, id) - storedFor(city, id));
    return share(Math.ceil(rest * D.BUY.num / D.BUY.den), num(effectsOf(state, city.owner), 'buyPct'));
  }
  // % more production towards an item.
  function prodPct(state, city, id) {
    const { kind, def } = itemOf(id), words = [id, kind];
    if (kind === 'unit') {
      words.push(def.cls, def.domain);
      if (def.cls !== 'civilian') words.push('military');
    }
    return forWords(effectsOf(state, city.owner).sum.prodPct, words) + forWords(cityEffects(city).prodPct, words);
  }
  // Production of one turn when it goes into this item.
  const towards = (state, city, id, perTurn) => perTurn + Math.floor(perTurn * prodPct(state, city, id) / 100);

  const canDock = (state, city) => isCoastal(state, city) || has(city.districts, 'docks');
  // Where new units of a city come out: ships of a city that is not on the coast at its harbour.
  const exitOf = (state, city, ship) => ship && has(city.districts, 'docks') && !isCoastal(state, city) ? city.districts.docks : city.at;
  // Ground a new unit of p can be put on.
  function canAppear(state, p, ship, i) {
    const t = state.tiles[i], city = R.cityAt(state, i);
    if (t.camp) return false;
    if (!ship) return solid(t);
    return city ? isCoastal(state, city) : sea(t) && (!D.TERRAIN[t.t].deep || !!num(effectsOf(state, p), 'ocean'));
  }
  // Is there a free tile for a new unit of this kind?
  function hasRoom(state, city, id) {
    const { domain } = D.UNITS[id], ship = domain === 'sea';
    if (domain === 'air') return airRoom(state, city);
    return HEX.within(exitOf(state, city, ship), 2).some(i => {
      const c = R.cityAt(state, i);
      return canAppear(state, city.owner, ship, i) && !state.tiles[i].hut && (!c || c.owner === city.owner) && !R.groundAt(state, i);
    });
  }
  // A finished unit that finds no free tile. It waits in the queue and the city works on what comes after it.
  const waiting = (state, city, id) => has(D.UNITS, id) && storedFor(city, id) >= itemCost(state, city, id) && !hasRoom(state, city, id);
  const inWork = (state, city) => city.queue.find(id => !waiting(state, city, id));
  const airRoom = (state, city) => [city.at, ...Object.keys(city.districts || {}).filter(d => D.DISTRICTS[d].air).map(d => city.districts[d])].some(i => roomForAir(state, i));
  const wonderNear = (state, city, w) => HEX.within(city.at, D.DISTRICT.wonderNear).some(i => w.near.some(on => matches(on, state.tiles[i], resourceAt(state, city.owner, i))));
  const inQueue = city => city.queue.filter(id => has(D.DISTRICTS, id) && !has(city.districts, id));

  // waits: districts and buildings of this city that are missing; with those ahead in the queue the item may be planned.
  // gives: what an endless project brings every turn; it has no turns and costs Infinity.
  // group: unit, city (buildings of the centre), a district id, district, wonder or project, for sorting.
  function buildOptions(state, city) {
    const p = city.owner, pl = R.playerOf(state, p), out = [], perTurn = cityYields(state, city).total.p;
    const add = (id, kind, def, group, why, waits, queue) => {
      const cost = itemCost(state, city, id), rest = cost - storedFor(city, id) - city.overflow, rate = towards(state, city, id, perTurn);
      const planned = !!waits && waits.length > 0 && waits.every(x => city.queue.includes(x));
      out.push({
        id, kind, group, name: def.name, cost, turns: rest <= 0 ? 1 : rate > 0 ? Math.ceil(rest / rate) : null,
        buy: buyCost(state, city, id), ok: !why, why, queue: !why || !!queue || planned, waits: waits || [],
      });
    };
    // The district and the building something needs in this city.
    const missing = def => {
      const waits = [];
      if (def.district && !has(city.districts, def.district)) waits.push(def.district);
      if (def.needs && !city.buildings.includes(def.needs)) waits.push(def.needs);
      return waits;
    };
    const names = waits => waits.length ? 'Needs ' + itemOf(waits[0]).def.name : '';
    let water = null;             // the same for all ships
    const noWater = id => (water === null ? water = hasRoom(state, city, id) : water) ? '' : 'No free water near the city';

    for (const id of Object.keys(D.UNITS)) {
      const u = D.UNITS[id];
      if (!knows(state, p, u.tech) || R.newestUpgrade(state, p, id)) continue;
      if (id === 'settler') add(id, 'unit', u, 'unit', city.pop < D.SETTLER.minPop ? 'Needs population ' + D.SETTLER.minPop : '', null, true);
      else if (u.domain === 'sea') add(id, 'unit', u, 'unit', canDock(state, city) ? noWater(id) : 'Needs a city on the coast');
      else if (u.domain === 'air') {
        const waits = has(city.districts, 'airfield') ? [] : ['airfield'];
        add(id, 'unit', u, 'unit', names(waits) || (airRoom(state, city) ? '' : 'No room for more aircraft'), waits);
      } else add(id, 'unit', u, 'unit', '');
    }
    for (const id of Object.keys(D.BUILDINGS)) {
      const b = D.BUILDINGS[id];
      if (!knows(state, p, b.tech) || city.buildings.includes(id)) continue;
      const waits = missing(b);
      let why = names(waits);
      if (!why && b.needsWater && !HEX.within(city.at, D.CITY.workRadius).some(i => state.tiles[i].owner === city.id && sea(state.tiles[i]))) why = 'Needs water in its borders';
      add(id, 'building', b, b.district || 'city', why, waits);
    }
    const queued = inQueue(city), used = Object.keys(city.districts || {}).length + queued.length, limit = districtLimit(state, city);
    for (const id of Object.keys(D.DISTRICTS)) {
      const d = D.DISTRICTS[id];
      if (!knows(state, p, d.tech) || has(city.districts, id)) continue;
      const full = used - (queued.includes(id) ? 1 : 0) >= limit;
      const why = full ? 'Needs population ' + (limit - num(effectsOf(state, p), 'districtSlots') - D.DISTRICT.base + 1) * D.DISTRICT.popPer
        : districtSpots(state, city, id).length ? '' : 'No tile for it';
      add(id, 'district', d, 'district', why);
    }
    for (const id of Object.keys(D.WONDERS)) {
      const w = D.WONDERS[id];
      if (!knows(state, p, w.tech) || (state.wondersBuilt[id] || []).length) continue;
      const waits = missing(w), near = w.near && !wonderNear(state, city, w) ? w.nearText : '';
      add(id, 'wonder', w, 'wonder', near || names(waits), near ? null : waits);
    }
    for (const id of Object.keys(D.PROJECTS)) {
      const x = D.PROJECTS[id];
      if (!knows(state, p, x.tech) || (pl.projects || []).includes(id)) continue;
      const waits = missing(x), first = x.needsProject && !(pl.projects || []).includes(x.needsProject) ? 'Needs ' + D.PROJECTS[x.needsProject].name : '';
      add(id, 'project', x, 'project', first || names(waits), first ? null : waits);
      if (x.endless) Object.assign(out[out.length - 1], { turns: null, gives: turned(state, city, id, perTurn) });
      else if (x.district) { const o = out[out.length - 1], wait = repairTurns(state, city, x.district); if (wait && o.turns !== null) o.turns += wait; }
    }
    return out;
  }

  function upgradeCost(state, unit) {
    const from = D.UNITS[unit.type], p = unit.owner;
    if (!from.up) return null;
    const newest = R.newestUpgrade(state, p, unit.type), to = newest || from.up;
    const full = D.UPGRADE.base + Math.ceil(Math.max(0, D.UNITS[to].cost - from.cost) * D.UPGRADE.num / D.UPGRADE.den);
    const gold = share(full, num(effectsOf(state, p), 'upgradePct'));
    const why = !newest ? 'Needs ' + D.TECHS[D.UNITS[to].tech].name
      : R.ownerAt(state, unit.at) !== p ? 'Only inside your borders'
      : embarked(state, unit) ? 'Not on a boat'
      : R.playerOf(state, p).gold < gold ? 'Not enough gold' : '';
    return { to, gold, ok: !why, why };
  }

  // ---------- Builders and scouts ----------

  // What can be built on tile i, best first: what a resource asks for, then in the order of the list.
  function improvements(state, p, i) {
    const t = state.tiles[i];
    if (!t || R.ownerAt(state, i) !== p || t.d || t.camp || R.cityAt(state, i)) return [];
    const r = resourceAt(state, p, i), first = [], rest = [];
    for (const id of Object.keys(D.IMPROVEMENTS)) {
      const m = D.IMPROVEMENTS[id];
      if (t.imp === id || !knows(state, p, m.tech)) continue;
      const on = m.on.filter(x => matches(x, t, r));
      if (on.length) (on.some(x => x.resource) ? first : rest).push(id);
    }
    return first.concat(rest);
  }
  const wantsImp = (r, id) => !!r && D.IMPROVEMENTS[id].on.some(x => x.resource && x.resource.includes(r));
  const improvedYield = (state, p, i, imp) => rawYield(state, p, Object.assign({}, state.tiles[i], { imp }));

  // Turns and moves to every tile as the owner knows the board: turns * 16 + moves used up, -1 = no way there.
  // bad: tiles it does not enter. stops: gets for every tile where the unit is after the first turn on its way there.
  function travel(state, unit, board, bad, stops) {
    const cost = new Int32Array(N).fill(-1), done = new Uint8Array(N), heap = [], p = unit.owner;
    const full = i => Math.min(15, board.full(i));
    const add = (i, v, from) => {
      if (cost[i] >= 0 && v >= cost[i]) return;
      cost[i] = v;
      if (stops) stops[i] = v < 16 ? i : stops[from];
      heapPush(heap, v * N + side(p, i));
    };
    add(unit.at, 15 - full(unit.at), unit.at);
    while (heap.length) {
      const key = heapPop(heap), i = side(p, key % N), v = Math.floor(key / N);
      if (done[i]) continue;
      done[i] = 1;
      const left = 15 - v % 16, turn = Math.floor(v / 16), all = full(i);
      for (const j of HEX.neighbors(i)) {
        if (done[j] || board.enemy[j] || (bad && bad[j])) continue;
        let rest = board.step(i, j, left, left === all), t = turn;
        if (rest < 0 && !board.own[i]) { rest = board.step(i, j, all, true); t++; }
        if (rest >= 0 && t < 60) add(j, t * 16 + 15 - rest, i);
      }
    }
    return cost;
  }
  // Tiles within `radius` of an enemy that can hurt somebody, as far as p sees.
  function near(state, p, vis, radius) {
    const out = new Uint8Array(N);
    for (const id in state.units) {
      const u = state.units[id];
      if (u.owner !== p && vis[u.at] && R.isMilitary(u) && !R.isAir(u)) for (const i of HEX.within(u.at, radius)) out[i] = 1;
    }
    return out;
  }

  // Tiles where somebody without weapons can really be hit next turn, as far as p sees: what hostile units reach and
  // strike with one turn of walking, what they can shoot at from where they are or can walk to, and what cities shoot at.
  // Own cities are safe: there the walls take the blow.
  function danger(state, p, vis) {
    vis = vis || visible(state, p);
    const last = dangers.get(vis);
    if (last && last.state === state && last.p === p) return last.out;
    const out = new Uint8Array(N), around = (i, r) => { for (const j of HEX.within(i, r)) out[j] = 1; };
    for (const id in state.units) {
      const u = state.units[id];
      if (u.owner === p || !vis[u.at] || !R.isMilitary(u) || R.isAir(u)) continue;
      const U = D.UNITS[u.type], melee = R.canMelee(u);
      if (!melee && !U.rng) continue;
      const board = knownBoard(state, u, vis), left = flood(state, u, board);
      for (let i = 0; i < N; i++) {
        if (left[i] < 0 || (i !== u.at && board.own[i])) continue;
        if (!melee) { if (board.canStrike(i)) around(i, U.rng); continue; }
        out[i] = 1;
        for (const j of HEX.neighbors(i)) if (!out[j] && board.canStrike(j) && board.step(i, j, left[i], i === u.at) >= 0) out[j] = 1;
      }
    }
    for (const id in state.cities) {
      const c = state.cities[id];
      if (c.owner === p || !R.exploredBy(state, p, c.at)) continue;
      if (!c.minor) for (const i of strikeTiles(c)) around(i, D.CITY.strikeRange);
      else if (suzerainOf(state, id) === other(p) || (c.anger[p] > 0 && state.turn - c.anger[p] < D.CITY_STATE.anger)) around(c.at, D.CITY_STATE.strikeRange);
    }
    for (const c of R.citiesOf(state, p)) out[c.at] = 0;
    dangers.set(vis, { state, p, out });
    return out;
  }

  // The best job for a builder that works by itself, by a way on which no turn ends in danger: { at, imp, stop } or null.
  // stop: where it is after this turn. opts: vis, taken: Set of tiles others go to, bad: tiles to keep away from.
  function builderTarget(state, unit, opts) {
    const p = unit.owner, vis = opts && opts.vis || visible(state, p), taken = opts && opts.taken || new Set();
    const board = knownBoard(state, unit, vis), bad = opts && opts.bad || danger(state, p, vis), jobs = [], stops = new Int32Array(N);
    let way = null;
    for (const city of R.citiesOf(state, p)) {
      for (const i of HEX.within(city.at, D.CITY.workRadius)) {
        const t = state.tiles[i];
        if (t.owner !== city.id || taken.has(i) || bad[i] || board.own[i] || Object.values(city.place || {}).includes(i)) continue;
        const imp = improvements(state, p, i)[0], asked = !!imp && wantsImp(resourceAt(state, p, i), imp);
        if (!imp || (t.imp && !asked)) continue;
        way = way || travel(state, unit, board, bad, stops);
        if (way[i] < 0) continue;
        const gain = worth(improvedYield(state, p, i, imp)) - worth(yieldTable(state, p)(i));
        const v = gain * 2 + (asked ? 6 : 0) + (city.worked.includes(i) ? 6 : 0) - HEX.dist(i, city.at) - 4 * Math.floor(way[i] / 16);
        jobs.push({ at: i, imp, v, way: way[i] });
      }
    }
    jobs.sort((a, b) => b.v - a.v || a.way - b.way || side(p, a.at) - side(p, b.at));
    return jobs.length ? { at: jobs[0].at, imp: jobs[0].imp, stop: stops[jobs[0].at] } : null;
  }

  // Where a scout that explores by itself goes: a tile, or null when there is nothing left to find.
  function exploreTarget(state, unit, opts) {
    const p = unit.owner, explored = state.players[p].explored, vis = opts && opts.vis || visible(state, p), taken = opts && opts.taken || new Set();
    const board = knownBoard(state, unit, vis), way = travel(state, unit, board), bad = near(state, p, vis, 2);
    const close = new Uint8Array(N);
    for (const t of taken) for (const i of HEX.within(t, 4)) close[i] = 1;
    let best = null, top = 0;
    for (let i = 0; i < N; i++) {
      if (way[i] < 0 || i === unit.at || !explored[i] || bad[i] || board.own[i]) continue;
      let n = state.tiles[i].hut ? 8 : 0;
      for (const j of HEX.within(i, 2)) if (!explored[j]) n++;
      if (!n) continue;
      const v = (n * 4 - 3 * Math.floor(way[i] / 16) - (close[i] ? 25 : 0)) * N - side(p, i);
      if (best === null || v > top) { best = i; top = v; }
    }
    return best;
  }

  // Turns until a pillaged district of this city works again, this one included. 0 = it works.
  const repairTurns = (state, city, id) => has(city.broken, id) ? Math.max(0, city.broken[id] - state.turn) : 0;
  // Stands on something of somebody else that can be burnt down: an improvement, or a district that can be damaged.
  function canPillage(state, unit) {
    const t = state.tiles[unit.at], o = R.ownerAt(state, unit.at);
    return (!!t.imp || (!!t.d && !!D.DISTRICTS[t.d].damage && !repairTurns(state, state.cities[t.owner], t.d))) && o !== null && o !== unit.owner && R.isMilitary(unit) && !R.isAir(unit) && !embarked(state, unit);
  }
  const pillageGold = (state, p) => Math.floor((D.PILLAGE.gold + D.PILLAGE.goldPerEra * era(state, p)) * (100 + num(effectsOf(state, p), 'pillagePct')) / 100);

  // ---------- Whole empire ----------

  function upkeep(state, p) {
    const U = D.UPKEEP, E = effectsOf(state, p).sum, units = R.unitsOf(state, p).filter(R.isMilitary).length;
    const free = U.freeBase + U.freePerCity * R.citiesOf(state, p).length + (E.upkeepFree || 0);
    return Math.ceil(Math.max(0, units - free) * U.gold * (100 - Math.min(100, E.upkeepPct || 0)) / 100);
  }
  function income(state, p) {
    const gParts = [];
    let s = 0, c = 0;
    for (const city of R.citiesOf(state, p)) {
      const t = cityYields(state, city).total;
      s += t.s; c += t.c;
      gParts.push({ label: city.name, v: t.g });
    }
    const cost = upkeep(state, p), extra = cultured(state, p) ? c : 0;
    if (cost) gParts.push({ label: 'Unit upkeep', v: -cost });
    return { g: gParts.reduce((n, x) => n + x.v, 0), s: s + extra, c, extra, gParts };   // extra: the part of s that comes from culture
  }
  // All policies adopted: from now on culture is science.
  const cultured = (state, p) => (state.players[p].policies || []).length >= Object.keys(D.POLICIES).length;
  function score(state, p) {
    const S = D.SCORE, pl = state.players[p], cities = R.citiesOf(state, p);
    const count = f => cities.reduce((n, c) => n + f(c), 0);
    return sumParts([
      { label: 'Cities', v: cities.length * S.city },
      { label: 'Population', v: count(c => c.pop) * S.pop },
      { label: 'Buildings', v: count(c => c.buildings.length) * S.building },
      { label: 'Districts', v: count(c => Object.keys(c.districts || {}).length) * S.district },
      { label: 'Technologies', v: pl.techs.length * S.tech },
      { label: 'Policies', v: (pl.policies || []).length * S.policy },
      { label: 'Wonders', v: pl.wonders.length * S.wonder },
      { label: 'Projects', v: (pl.projects || []).length * S.project },
      { label: 'Kills', v: pl.kills * S.kill },
    ]);
  }
  function turnSeconds(turn) {
    const T = D.TURN_SECONDS;
    return turn <= 1 ? T.first : turn >= T.until ? T.to : T.from + Math.floor((turn - 2) * (T.to - T.from) / (T.until - 2));
  }

  // The first city a player ever founded, whoever has it now. Cities are never destroyed.
  function originalCapital(state, p) {
    for (const id of Object.keys(state.cities)) if (state.cities[id].founder === p) return state.cities[id];
    return null;
  }
  // How far p is with a project, in %, over all cities.
  // What player p still has to do for a colony on Mars, and how the other one can stop it. `at`: the spaceport, if known.
  function spaceRace(state, p) {
    const foe = other(p), ports = R.citiesOf(state, p).filter(c => has(c.districts, 'spaceport') && R.exploredBy(state, foe, c.at));
    const left = Object.keys(D.PROJECTS).filter(id => !endless(id) && !(state.players[p].projects || []).includes(id));
    const stop = ports.length ? `take ${ports.map(c => c.name).join(' and ')} or pillage the spaceport there` : 'find the city with the spaceport and take it or pillage the spaceport';
    return { left, at: ports.length ? ports[0].districts.spaceport : null, stop: `To stop them, ${stop}, or hold their first capital for ${D.VICTORY.holdTurns} turns.` };
  }
  function projectPct(state, p, id) {
    if ((state.players[p].projects || []).includes(id)) return 100;
    return R.citiesOf(state, p).reduce((n, c) => Math.max(n, Math.min(99, Math.floor(storedFor(c, id) * 100 / itemCost(state, c, id)))), 0);
  }
  // Every way to win and how far p is with it.
  function victory(state, p) {
    const V = D.VICTORY, pl = state.players[p], foe = state.players[other(p)];
    if (!V) return [];
    const way = (id, name, text, steps, part) => {
      const done = steps.filter(s => s.done).length, total = steps.length;
      return { id, name, text, done, total, pct: done === total ? 100 : Math.min(99, Math.floor((done * 100 + part) / total)), steps };
    };
    const held = (state.holds || [0, 0])[p], first = originalCapital(state, other(p));
    // Its name is a secret until one has been there.
    const target = first && R.exploredBy(state, p, first.at) ? first : null, name = target ? target.name : 'the enemy capital';
    const conquest = {
      id: 'conquest', name: 'Conquest', text: `Hold ${target ? name + ', the first capital of ' + foe.name + ',' : name} for ${V.holdTurns} turns in a row, or take every city.`,
      done: held, total: V.holdTurns, pct: Math.min(100, Math.floor(held * 100 / V.holdTurns)),
      steps: [{ text: 'Take ' + name, done: !!first && first.owner === p }, { text: `Hold it for ${V.holdTurns} turns (${held} so far)`, done: held >= V.holdTurns }],
    };
    const build = id => ({ text: D.PROJECTS[id].name + (projectPct(state, p, id) % 100 ? ` (${projectPct(state, p, id)}%)` : ''), done: (pl.projects || []).includes(id) });
    const rockets = Object.keys(D.PROJECTS).filter(id => !endless(id)), next = rockets.find(id => !(pl.projects || []).includes(id));
    const space = way('space', 'Space', 'Be the first to found a colony on Mars.', [
      { text: 'Learn ' + D.TECHS[D.DISTRICTS.spaceport.tech].name, done: knows(state, p, D.DISTRICTS.spaceport.tech) },
      { text: 'Build a spaceport', done: R.citiesOf(state, p).some(c => has(c.districts, 'spaceport')) },
      ...rockets.map(build),
    ], next ? projectPct(state, p, next) : 0);
    return [conquest, space];
  }

  // ---------- Everything in its place ----------

  function refresh() {
    N = HEX.N;
    cache = new Map();
    recent = new WeakMap();
    cityCache = new Map();
    dangers = new WeakMap();      // by the list of visible tiles it was worked out for
  }
  refresh();
  FT.onMode(refresh);

  // In another way than in the short game, see SHORT in rules.js.
  FT.rulesLong = {
    visible, moveCost, movesFrom, walker, airBases, returnFire,
    strength, cityStrength, cityMaxHp, era, lowCityBonus, techCost,
    tileYield, workable, cityYields, autoWork, itemCost, buyCost, buildOptions, upgradeCost, upkeep, income, score, turnSeconds,
  };
  // Only in the long game. With a short state they find nothing.
  Object.assign(R, {
    resourceAt, improvements, improvedYield, builderTarget, exploreTarget, travelTurns,
    districtSpots, districtLimit, districtYield, spotOk, strikeTiles,
    exitOf, canAppear, waiting, inWork,
    policyCost, policyOptions, envoyInfo, suzerainOf, effectsOf, cityEffects, prodPct, towards, endless, endlessLast, spaceRace, danger, repairTurns, cultured,
    victory, projectPct, originalCapital, aaAt, isBase, roomForAir, embarked, isCoastal, canPillage, pillageGold,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;

  // Turns to every tile for a unit, -1 = no way: for whoever has to compare many places.
  function travelTurns(state, unit, vis) {
    return Array.from(travel(state, unit, knownBoard(state, unit, vis)), v => v < 0 ? -1 : Math.floor(v / 16) + 1);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
