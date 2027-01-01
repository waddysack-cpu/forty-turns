// The long half of the engine: culture, districts, builders, aircraft, city-states, barbarians and the ways to win of
// "Endless". engine.js runs the turn and calls in here (as L) at fixed places. Loaded after engine.js.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex, R = FT.rules;
  const { AFTER, has, isObj, isTile, unitsIn, citiesIn, solid, side, emit, look, newUnit: addUnit, claimTiles, killUnit, applyHits,
    placeUnits, growCity, orderUnit, postpone, finishWonders, learn, payUpkeep, recover, byScore } = FT.engineKit;
  const WILD = 50, WILD_END = 98;  // event steps of the neutral phase: after all movement, before the economy
  const BOTH = [0, 1];
  const num = (st, p, key) => R.effectsOf(st, p).sum[key] || 0;
  const canExplore = u => D.UNITS[u.type].cls === 'recon';
  const nearest = (p, from) => (a, b) => HEX.dist(a, from) - HEX.dist(b, from) || side(p, a) - side(p, b);

  // ---------- New game ----------

  function newGame(st) {
    Object.assign(st, { mode: 'long', holds: [0, 0], resigned: null });
    for (const t of st.tiles) Object.assign(t, { imp: null, d: null, camp: false });
    for (const pl of st.players) {
      Object.assign(pl, { culture: 0, policies: [], freePolicies: 0, trees: [], projects: [], envoys: {}, freeEnvoys: 0, envoyProgress: 0 });
    }
    st.wild = { id: 2, name: 'Barbarians', civ: null, handicap: 0, gold: 0, techs: [], wonders: [], policies: [], trees: [], projects: [], envoys: {}, kills: 0, camps: false };
  }
  // What every new unit and city has besides the fields of the short game.
  function newUnit(st, u) {
    const charges = D.UNITS[u.type].charges || 0;
    Object.assign(u, { charges: charges ? charges + num(st, u.owner, 'charges') : 0, auto: false, emb: R.embarked(st, u) });
  }
  function newCity(st, city) {
    Object.assign(city, { districts: {}, place: {}, wonders: [] });
    city.pop += num(st, city.owner, 'newCityPop');
    reseat(st, city.owner);       // somebody may own a captured city before founding the first own one
  }

  function neutrals(st, map, config) {
    const types = Object.keys(D.CITY_STATE_TYPES), rnd = FT.map.rng((config.seed ^ 0x51ed27) >>> 0);
    for (let k = types.length - 1; k > 0; k--) {
      const m = Math.floor(rnd() * (k + 1));
      [types[k], types[m]] = [types[m], types[k]];
    }
    const claims = [];
    // A mirrored pair is the two city-states of one type: fair, and not the same.
    (map.cityStates || []).forEach((at, k) => {
      const type = types[Math.floor(k / 2) % types.length];
      const name = Object.values(D.CITY_STATES).filter(c => c.type === type)[k % 2].name, id = st.nextId++;
      const city = st.cities[id] = {
        id, owner: 2, founder: 2, capital: false, name, at, pop: D.CITY_STATE.pop, food: 0, hp: 0, buildings: D.CITY_STATE.buildings.slice(),
        queue: [], stored: {}, overflow: 0, focus: 'balanced', worked: [], hitTurn: 0, foundedTurn: 1,
        districts: {}, place: {}, wonders: [], minor: type, anger: [0, 0],
      };
      city.hp = R.cityMaxHp(st, city);
      claims.push({ city, radius: 1 });
    });
    claimTiles(st, claims);
    if (config.barbarians === false) return;
    st.wild.camps = true;
    for (const i of map.camps || []) st.tiles[i].camp = true;
  }

  // ---------- Instant orders ----------

  // True if the match is over at once: somebody gave up.
  function start(ctx, orders) {
    const { st } = ctx, out = BOTH.filter(p => orders[p].resign === true);
    Object.assign(ctx, { builds: new Map(), marched: new Set(), pillages: new Set(), gifts: [], wins: [[], []], spare: [0, 0], suzerains: suzerains(st) });
    if (out.length) st.resigned = out[0];
    ctx.resigned = out;
    return out.length > 0;
  }

  const prerequisites = (city, def) => (!def.district || has(city.districts, def.district)) && (!def.needs || city.buildings.includes(def.needs));
  // Work on a district goes on even if the tile turns out to hold iron.
  function siteOk(st, city, id) {
    const i = city.place[id], t = st.tiles[i];
    return has(city.place, id) && (R.spotOk(st, city, id, i) || (!!city.stored[id] && t.owner === city.id && !t.d && !t.camp && !R.cityAt(st, i)));
  }
  function canContinue(st, city, id) {
    if (has(D.UNITS, id)) return true;
    if (has(D.BUILDINGS, id)) return !city.buildings.includes(id) && prerequisites(city, D.BUILDINGS[id]);
    if (has(D.DISTRICTS, id)) return !has(city.districts, id) && (siteOk(st, city, id) || R.districtSpots(st, city, id).length > 0);
    if (has(D.WONDERS, id)) return !(st.wondersBuilt[id] || []).length && prerequisites(city, D.WONDERS[id]);
    const pl = R.playerOf(st, city.owner), x = D.PROJECTS[id];
    return !pl.projects.includes(id) && prerequisites(city, x) && (!x.needsProject || pl.projects.includes(x.needsProject));
  }
  function cleanQueue(st, city, list, buy) {
    const options = new Map(R.buildOptions(st, city).map(o => [o.id, o])), out = [], b = typeof buy === 'string' ? options.get(buy) : null;
    const bought = b && b.ok && b.buy !== null && b.buy <= st.players[city.owner].gold ? buy : null;
    let slots = R.districtLimit(st, city) - Object.keys(city.districts).length;
    for (const id of list) {
      if (typeof id !== 'string' || (!has(D.UNITS, id) && out.includes(id))) continue;
      const o = options.get(id);
      if (has(D.DISTRICTS, id)) {
        if (!o || slots < 1 || !canContinue(st, city, id)) continue;
        slots--;
        out.push(id);
        continue;
      }
      // Fine to plan ahead: a library behind its campus, a settler before the city is big enough.
      const later = o && (id === 'settler' || (o.waits.length > 0 && o.waits.every(w => out.includes(w) || w === bought)));
      if ((o && o.ok) || later || (city.queue.includes(id) && canContinue(st, city, id))) out.push(id);
    }
    return R.endlessLast(out);
  }
  // Tiles the player wants for districts. Without one the engine takes the best.
  function cityOrder(st, city, o) {
    if (!isObj(o.place)) return;
    for (const id of Object.keys(o.place).slice(0, 20)) {
      if (!has(D.DISTRICTS, id) || has(city.districts, id)) continue;
      const i = o.place[id];
      if (i === null) delete city.place[id];
      else if (isTile(i) && R.spotOk(st, city, id, i)) city.place[id] = i;
    }
  }

  const VERBS = ['move', 'attack', 'shoot', 'fortify', 'sleep', 'stop', 'upgrade', 'found', 'disband', 'build', 'pillage'];
  // True if the order was one of the long game; the others are left to engine.js.
  function unitOrder(ctx, u, o) {
    const { st } = ctx, rest = () => { u.dest = null; u.fort = 0; u.sleep = false; };
    if (o.t === 'automate') {
      if (u.type === 'builder' || canExplore(u)) { rest(); u.auto = !u.auto; }
      return true;
    }
    if (VERBS.includes(o.t)) u.auto = false;
    if (o.t === 'build') {
      const can = u.type === 'builder' && u.charges > 0 ? R.improvements(st, u.owner, u.at) : [];
      if (can.includes(o.imp)) { rest(); ctx.builds.set(u.id, o.imp); }
      return true;
    }
    if (o.t === 'pillage') {
      if (R.canPillage(st, u)) { rest(); ctx.pillages.add(u.id); }
      return true;
    }
    return false;
  }

  // After all other orders, so that nothing above is judged by rules the player could not see yet.
  function afterOrders(ctx, orders) {
    for (const p of BOTH) {
      if (Array.isArray(orders[p].policies)) adopt(ctx, p, orders[p].policies.slice(0, 40));
      if (Array.isArray(orders[p].envoys)) sendEnvoys(ctx, p, orders[p].envoys.slice(0, 100));
    }
    tellSuzerains(ctx);
    automate(ctx);
  }

  function adopt(ctx, p, list) {
    const { st } = ctx, pl = st.players[p];
    for (const id of list) {
      if (typeof id !== 'string' || !has(D.POLICIES, id) || pl.policies.includes(id)) continue;
      const P = D.POLICIES[id], T = D.POLICY_TREES[P.tree];
      if (R.era(st, p) < T.era || !P.needs.every(n => pl.policies.includes(n))) continue;
      const cost = pl.freePolicies > 0 ? 0 : R.policyCost(st, p);
      if (cost > pl.culture) break;
      if (pl.freePolicies > 0) pl.freePolicies--;
      pl.culture -= cost;
      pl.policies.push(id);
      const ev = { k: 'policy', step: -1, p, id };
      if (T.items.every(x => pl.policies.includes(x))) { pl.trees.push(P.tree); ev.tree = P.tree; }
      emit(ctx, ev, ev.tree ? BOTH : [p], []);
      once(ctx, p, P.once, null);
      if (ev.tree) once(ctx, p, T.once, null);
    }
  }

  function sendEnvoys(ctx, p, list) {
    const { st } = ctx, pl = st.players[p], sent = new Set();
    for (const id of list) {
      const city = Number.isInteger(id) && has(st.cities, id) ? st.cities[id] : null;
      if (pl.freeEnvoys < 1 || !city || !city.minor || !R.exploredBy(st, p, city.at)) continue;
      pl.freeEnvoys--;
      pl.envoys[id] = (pl.envoys[id] || 0) + 1;
      sent.add(city);
    }
    for (const c of sent) emit(ctx, { k: 'envoy', step: -1, p, city: c.id, n: pl.envoys[c.id] }, [p], [c.at]);
  }
  const suzerains = st => new Map(citiesIn(st).filter(c => c.minor).map(c => [c.id, R.suzerainOf(st, c.id)]));
  function tellSuzerains(ctx) {
    for (const [city, p] of suzerains(ctx.st)) {
      if (ctx.suzerains.get(city) !== p) emit(ctx, { k: 'suzerain', step: -1, p, city }, BOTH, []);
    }
  }

  // Builders and scouts that work by themselves get a new order every turn.
  function automate(ctx) {
    const { st } = ctx, taken = [new Set(), new Set()];
    for (const u of unitsIn(st)) if (ctx.builds.has(u.id)) taken[u.owner].add(u.at);
    for (const u of unitsIn(st)) {
      if (!u.auto || u.owner === 2) continue;
      const p = u.owner, opts = { vis: ctx.vis[p], taken: taken[p] };
      u.dest = null;
      if (u.type !== 'builder') {
        u.dest = R.exploreTarget(st, u, opts);
        if (u.dest === null) u.auto = false;   // nothing left to find: the player decides again
        else taken[p].add(u.dest);
        continue;
      }
      // Work where nobody can hit it; on the way there it never stops where somebody can.
      const bad = R.danger(st, p, ctx.vis[p]), job = R.builderTarget(st, u, opts);
      if (job && !(bad[u.at] && R.groundAt(st, job.stop))) {
        taken[p].add(job.at);
        if (job.at === u.at) ctx.builds.set(u.id, job.imp);
        else {
          const way = R.findPath(st, u, job.at, { vis: ctx.vis[p] });
          u.dest = way && way.path.length && !bad[way.path[Math.max(0, way.reachThisTurn - 1)]] ? job.at : job.stop;
        }
      } else if (bad[u.at]) u.dest = shelter(st, u, bad, ctx.vis[p]);
    }
  }
  // Where somebody without weapons runs to: a safe tile in reach, near a city; else to the nearest city.
  function shelter(st, u, bad, vis) {
    const p = u.owner, homes = R.citiesOf(st, p).map(c => c.at), far = i => Math.min(...homes.map(h => HEX.dist(h, i)));
    if (!homes.length) return null;
    const safe = Object.keys(R.reachable(st, u, vis)).map(Number).filter(i => !bad[i]).sort((a, b) => far(a) - far(b) || HEX.dist(a, u.at) - HEX.dist(b, u.at) || side(p, a) - side(p, b));
    if (safe.length) return safe[0];
    const home = homes.filter(i => !R.groundAt(st, i)).sort(nearest(p, u.at))[0];
    return home === undefined ? null : home;
  }

  // ---------- Gifts ----------

  // The seat of the empire: the first capital while the player has it, else what it was, else the biggest city.
  function reseat(st, p) {
    const own = R.citiesOf(st, p), first = R.originalCapital(st, p);
    if (!own.length) return;
    const seat = own.includes(first) ? first : own.filter(c => c.capital)[0] || own.slice().sort((a, b) => b.pop - a.pop || a.id - b.id)[0];
    for (const c of own) c.capital = c === seat;
  }
  const capitalOf = (st, p) => R.citiesOf(st, p).find(c => c.capital) || null;

  // Things given a single time. city: where it was built, else the capital.
  function once(ctx, p, gift, city) {
    if (!gift) return;
    const { st } = ctx, pl = st.players[p];
    city = city || capitalOf(st, p);
    pl.freeEnvoys += gift.envoys || 0;
    pl.freePolicies += gift.policies || 0;
    pl.gold += gift.gold || 0;
    pl.culture += gift.culture || 0;
    pl.overflow += gift.science || 0;
    if (gift.pop && city) {
      city.pop += gift.pop;
      city.worked = R.autoWork(st, city);
      emit(ctx, { k: 'grow', step: AFTER, city: city.id, pop: city.pop }, [p], []);
    }
    for (const id of gift.units || []) {
      const at = city ? city.at : (R.unitsOf(st, p)[0] || { at: null }).at;
      if (at !== null) ctx.gifts.push({ city, id, owner: p, at });
    }
    if (gift.reveal) pl.explored.fill(1);
    for (let n = gift.techs || 0; n > 0; n--) freeTech(ctx, p);
  }
  function freeTech(ctx, p) {
    const { st } = ctx, pl = st.players[p];
    const open = Object.keys(D.TECHS).filter(id => R.canResearch(st, p, id));
    if (!open.length) return;
    const id = pl.research && open.includes(pl.research) ? pl.research : open.reduce((a, b) => D.TECHS[b].cost < D.TECHS[a].cost ? b : a);
    delete pl.progress[id];
    pl.techs.push(id);
    pl.queue = pl.queue.filter(x => x !== id);
    if (pl.research === id) pl.research = pl.queue.length ? pl.queue.shift() : null;
    emit(ctx, { k: 'tech', step: AFTER, p, id }, [p], []);
    once(ctx, p, D.TECHS[id].once, null);
  }

  function killed(ctx, owner) {
    const y = owner === 2 ? null : R.effectsOf(ctx.st, owner).sum.killY;
    if (!y) return;
    const pl = ctx.st.players[owner];
    pl.gold += y.g || 0; pl.overflow += y.s || 0; pl.culture += y.c || 0;
  }

  // ---------- Movement ----------

  function rebase(ctx, u) {
    const from = u.at, to = u.dest;
    u.dest = null;
    if (!R.airBases(ctx.st, u).includes(to)) return;
    u.at = to;
    ctx.busy.add(u.id);
    emit(ctx, { k: 'move', step: 0, unit: u.id, from, to }, [u.owner], [from, to]);
  }

  // Who can hurt somebody without weapons by running into them. Scouts cannot attack.
  const armed = u => R.isMilitary(u) && !canExplore(u);
  // Got no further than onto a friend that has moved this turn too: next turn the way may be free.
  function queuing(ctx, m) {
    const friend = m.pos !== m.u.at && R.groundAt(ctx.st, m.pos);
    return !!friend && friend.owner === m.u.owner && ctx.marched.has(friend.id);
  }

  // A unit of a player has stopped on a tile, or walks through it.
  function landed(ctx, u) {
    const { st } = ctx, t = st.tiles[u.at];
    ctx.marched.add(u.id);
    if (!R.canMelee(u)) return;
    if (t.camp) {
      const pl = st.players[u.owner], B = D.BARBARIANS;
      const gold = Math.floor((B.gold + B.goldPerEra * R.era(st, u.owner)) * (100 + num(st, u.owner, 'pillagePct')) / 100);
      t.camp = false;
      pl.gold += gold;
      pl.culture += B.culture;
      for (const w of unitsIn(st)) if (w.owner === 2 && w.home === u.at) w.home = null;
      emit(ctx, { k: 'camp', step: AFTER, at: u.at, p: u.owner, gold, culture: B.culture }, [u.owner], [u.at]);
    }
    if (t.d && D.DISTRICTS[t.d].air) destroyAircraft(ctx, u.at, u, u.owner, AFTER);
  }
  function destroyAircraft(ctx, at, by, owner, step) {
    for (const a of R.airAt(ctx.st, at)) if (a.owner !== owner) killUnit(ctx, a, by, owner, step);
  }

  // The rest of a city changing hands; the owner is already the new one.
  function captured(ctx, city, loser, by, step) {
    const { st } = ctx, p = city.owner;
    city.place = {};
    destroyAircraft(ctx, city.at, by, p, step);
    for (const d of Object.keys(city.districts)) if (D.DISTRICTS[d].air) destroyAircraft(ctx, city.districts[d], by, p, step);
    if (city.minor) {
      delete city.minor;
      delete city.anger;
      for (const pl of st.players) delete pl.envoys[city.id];
      ctx.suzerains.delete(city.id);
    }
    // Wonders stay in the city, what they do for the empire goes to its owner.
    for (const id of city.wonders) {
      const from = R.playerOf(st, loser);
      from.wonders = from.wonders.filter(w => w !== id);
      if (!st.players[p].wonders.includes(id)) st.players[p].wonders.push(id);
    }
    city.capital = false;
    if (loser !== 2) reseat(st, loser);
    reseat(st, p);
  }

  // After all movement: burning down, then the neutrals, then builders, who need their tile until the end of the turn.
  function afterMoves(ctx) {
    const { st } = ctx;
    for (const id of ctx.pillages) {
      const u = st.units[id], t = u && st.tiles[u.at];
      if (!u || !R.canPillage(st, u)) continue;
      const imp = t.imp, gold = R.pillageGold(st, u.owner), victim = R.ownerAt(st, u.at), more = {};
      if (imp) t.imp = null; else Object.assign(more, damageDistrict(st, st.cities[t.owner], t.d));
      st.players[u.owner].gold += gold;
      u.hp = Math.min(100, u.hp + D.PILLAGE.heal);
      ctx.busy.add(id);
      emit(ctx, Object.assign({ k: 'pillage', step: WILD - 1, unit: id, p: u.owner, at: u.at, imp, gold }, more), [u.owner, victim], [u.at]);
    }
    wildPhase(ctx);
    for (const [id, imp] of ctx.builds) {
      const u = st.units[id];
      if (!u || !R.improvements(st, u.owner, u.at).includes(imp)) continue;
      st.tiles[u.at].imp = imp;
      u.charges--;
      ctx.busy.add(id);
      if (!u.charges) delete st.units[id];
      emit(ctx, { k: 'improve', step: AFTER, unit: id, p: u.owner, at: u.at, imp, charges: u.charges }, [u.owner], [u.at]);
    }
  }

  // A pillaged district stands still for some turns, and what was being built with it loses a good part.
  function damageDistrict(st, city, d) {
    const { turns, lose } = D.DISTRICTS[d].damage;
    city.broken = Object.assign({}, city.broken, { [d]: st.turn + turns });
    for (const id of Object.keys(city.stored)) {
      if (has(D.PROJECTS, id) && D.PROJECTS[id].district === d) city.stored[id] = Math.max(0, city.stored[id] - Math.floor(R.itemCost(st, city, id) * lose / 100));
    }
    return { d, city: city.id, turns };
  }

  // ---------- The neutral phase ----------
  // Nobody neutral plans together with the players. They act one after another, every other turn in the opposite order.

  const since = (table, turn) => table.reduce((v, [from, x]) => turn >= from ? x : v, table[0][1]);

  function wildPhase(ctx) {
    const { st } = ctx, all = unitsIn(st).concat(citiesIn(st).filter(c => c.minor)).filter(x => x.owner === 2).map(x => x.id).sort((a, b) => a - b);
    if (st.turn % 2) all.reverse();
    ctx.wildStep = WILD;
    for (const id of all) {
      if (st.units[id]) raid(ctx, st.units[id]);
      else if (st.cities[id] && st.cities[id].minor) cityStateShot(ctx, st.cities[id]);
    }
    if (st.wild.camps) { newCamps(ctx); campsSend(ctx); look(ctx); }
  }
  // One thing after another on the screen too.
  const nextStep = ctx => Math.min(WILD_END, ctx.wildStep++);

  // City-states only shoot: at enemies of their suzerain and at whoever attacked them lately.
  function cityStateShot(ctx, c) {
    const { st } = ctx, S = D.CITY_STATE, friend = R.suzerainOf(st, c.id);
    const angry = p => c.anger[p] > 0 && st.turn - c.anger[p] < S.anger;
    const prey = unitsIn(st).filter(u => HEX.dist(u.at, c.at) <= S.strikeRange && !R.isAir(u) && !R.cityAt(st, u.at) && !R.shielded(st, u)
      && (u.owner === 2 ? friend !== null : angry(u.owner) || (friend !== null && friend !== u.owner))).sort((a, b) => a.hp - b.hp || a.id - b.id)[0];
    if (!prey || c.hp < 1) return;
    const att = R.cityStrength(st, c).total + S.strike, def = R.strength(st, prey, { role: 'defend', vs: c, at: prey.at, from: c.at }).total;
    const dmg = R.damage(att - def), step = nextStep(ctx);
    emit(ctx, { k: 'shot', step, from: c.at, to: prey.at, city: c.id, target: 'unit', id: prey.id, dmg }, BOTH, [c.at, prey.at]);
    applyHits(ctx, [{ unit: prey, city: null, dmg, by: null, owner: 2, melee: false }], step);
    look(ctx);
  }

  // One barbarian: hit something if that pays, else burn what it stands on, else walk to something to burn.
  function raid(ctx, u) {
    const { st } = ctx, all = R.visible(st, 2), home = u.home;
    const mates = unitsIn(st).filter(x => x.owner === 2 && x !== u && home !== null && x.home === home);
    const guard = u.at === home && mates.length > 0, tired = u.hp < 50 && home !== null;
    const foe = pickFight(st, u, all, guard ? 1 : 99);
    if (foe) { strike(ctx, u, foe, all); return; }
    const t = st.tiles[u.at], victim = R.ownerAt(st, u.at);
    if (t.imp && (victim === 0 || victim === 1) && !tired) {
      emit(ctx, { k: 'pillage', step: nextStep(ctx), unit: u.id, p: 2, at: u.at, imp: t.imp, gold: 0 }, [victim], [u.at]);
      emit(ctx, { k: 'raid', step: AFTER, p: victim, at: u.at }, [victim], []);
      t.imp = null;
      u.hp = Math.min(100, u.hp + D.PILLAGE.heal);
      ctx.busy.add(u.id);
      return;
    }
    if (guard) return;
    const to = tired ? home : prize(st, u, all);
    if (to !== null && to !== u.at) walk(ctx, u, to, all);
  }

  // The most useful target in reach, or null. They take what is weak and only scratch at cities.
  function pickFight(st, u, all, reach) {
    let best = null, top = 0;
    for (const at of R.attackTargets(st, u, all)) {
      if (HEX.dist(at, u.at) > reach + (D.UNITS[u.type].rng || 0)) continue;
      const r = R.previewCombat(st, u, at);
      if (!r || r.attackerDies) continue;
      const city = R.cityAt(st, at);
      if (city && (u.hp - r.back < 40 || city.hp <= 1)) continue;
      const v = (r.defenderDies ? 60 : 0) + r.dmg - r.back - (city ? 5 : 0) + 1;
      if (v > top || (v === top && best !== null && at < best)) { best = at; top = v; }
    }
    return best;
  }

  // Where a raider goes: improvements, people without weapons and cities within reach of its camp, else home.
  function prize(st, u, all) {
    const B = D.BARBARIANS, centre = u.home === null ? u.at : u.home, far = R.travelTurns(st, u, all), at = new Map(unitsIn(st).filter(x => !R.isAir(x)).map(x => [x.at, x]));
    let best = null, top = 0;
    const take = (i, v) => {
      if (far[i] < 0) return;
      v = v * 10 - far[i] * 15 - HEX.dist(i, centre);
      if (best === null || v > top || (v === top && i < best)) { best = i; top = v; }
    };
    for (const i of HEX.within(centre, B.raid)) {
      const t = st.tiles[i], o = R.ownerAt(st, i), who = at.get(i);
      if (who && who.owner === 2 && who !== u) continue;
      if (o !== 2 && o !== null && t.imp && !who) take(i, 12);
      const city = R.cityAt(st, i), soft = who && who.owner !== 2 && !R.isMilitary(who) && !city && !R.shielded(st, who);
      if (soft || (city && city.owner !== 2)) for (const j of HEX.neighbors(i)) if (!at.has(j) || j === u.at) take(j, soft ? 11 : 6);
    }
    return best !== null ? best : u.home;
  }

  // Walks as far as it gets this turn and stops on a free tile.
  function walk(ctx, u, to, all) {
    const { st } = ctx, way = R.findPath(st, u, to, { vis: all });
    if (!way) return;
    let n = way.reachThisTurn;
    while (n > 0 && R.groundAt(st, way.path[n - 1])) n--;
    for (let k = 0; k < n; k++) {
      const from = k ? way.path[k - 1] : u.at;
      emit(ctx, { k: 'move', step: nextStep(ctx), unit: u.id, from, to: way.path[k] }, [], [from, way.path[k]]);
    }
    if (!n) return;
    u.at = way.path[n - 1];
    ctx.busy.add(u.id);
    look(ctx);
  }

  function strike(ctx, u, at, all) {
    const { st } = ctx, ranged = R.isRanged(u);
    if (!ranged && HEX.dist(u.at, at) > 1) {
      const way = R.findPath(st, u, at, { attack: true, vis: all });
      if (!way || way.path.length < 2) return;
      walk(ctx, u, way.path[way.path.length - 2], all);
      if (way.reachThisTurn < way.path.length || HEX.dist(u.at, at) > 1) return;
    }
    const r = R.previewCombat(st, u, at, u.at), city = R.cityAt(st, at), b = city ? null : R.groundAt(st, at), step = nextStep(ctx);
    if (!r) return;
    const victim = (city || b).owner;
    if (ranged) emit(ctx, { k: 'shot', step, from: u.at, to: at, unit: u.id, target: city ? 'city' : 'unit', id: (city || b).id, dmg: r.dmg }, BOTH, [u.at, at]);
    else {
      const ev = { k: 'melee', step, a: u.id, b: b ? b.id : null, at, from: u.at, dmgA: r.back, dmgB: r.dmg };
      if (city) ev.city = city.id;
      emit(ctx, ev, BOTH, [u.at, at]);
    }
    emit(ctx, { k: 'raid', step: AFTER, p: victim, at, [city ? 'city' : 'unit']: (city || b).id }, [victim], []);
    ctx.busy.add(u.id);
    if (b) ctx.busy.add(b.id);
    const hits = [{ unit: b, city, dmg: r.dmg, by: u, owner: 2, melee: !ranged }];
    if (r.back) hits.push({ unit: u, dmg: r.back, by: b, owner: victim, melee: true });
    applyHits(ctx, hits, step);
    if (!ranged && b && !st.units[b.id] && st.units[u.id]) {
      const from = u.at;
      u.at = at;
      emit(ctx, { k: 'move', step, unit: u.id, from, to: at }, [], [from, at]);
    }
    look(ctx);
  }

  // Camps send their units in mirrored pairs, so that nobody gets more trouble than the other.
  function campsSend(ctx) {
    const { st } = ctx, B = D.BARBARIANS, turn = st.turn;
    if (turn < B.first || (turn - B.first) % B.every) return;
    const camps = [], types = since(B.units, turn), cap = since(B.cap, turn);
    for (let i = 0; i < HEX.N; i++) if (st.tiles[i].camp) camps.push(i);
    const key = i => Math.min(i, HEX.mirror(i)), round = Math.floor((turn - B.first) / B.every);
    const pairs = [...new Set(camps.map(key))].sort((a, b) => a - b);
    for (let n = 0; n < pairs.length; n++) {
      const pair = pairs[(n + round) % pairs.length];
      const ready = camps.filter(i => key(i) === pair && unitsIn(st).filter(u => u.home === i).length < B.perCamp);
      if (!ready.length || unitsIn(st).filter(u => u.owner === 2).length + ready.length > cap) continue;
      for (const i of ready) {
        const free = HEX.within(i, 1).filter(j => solid(st.tiles[j]) && !R.groundAt(st, j) && !R.cityAt(st, j)).sort(nearest(2, i));
        if (free.length) addUnit(st, 2, types[(round + n) % types.length], free[0], 0).home = i;
      }
    }
  }
  // Now and then a new pair where nobody is looking, until the world is settled.
  function newCamps(ctx) {
    const { st } = ctx, B = D.BARBARIANS, turn = st.turn;
    if (turn > B.newUntil || turn % B.newEvery) return;
    const camps = [], spots = [], cities = citiesIn(st);
    for (let i = 0; i < HEX.N; i++) if (st.tiles[i].camp) camps.push(i);
    if (camps.length > 2 * B.pairs - 2) return;
    const fits = i => {
      const t = st.tiles[i];
      return solid(t) && t.owner === null && !t.r && !t.hut && !(t.f && D.FEATURES[t.f].natural) && !ctx.vis[0][i] && !ctx.vis[1][i] && !R.groundAt(st, i)
        && cities.every(c => HEX.dist(c.at, i) >= (c.minor ? 4 : B.minStart)) && camps.every(j => HEX.dist(i, j) >= B.minApart);
    };
    for (let i = 0; i < HEX.N / 2; i++) if (HEX.dist(i, HEX.mirror(i)) >= B.minApart && fits(i) && fits(HEX.mirror(i))) spots.push(i);
    if (!spots.length) return;
    const i = spots[Math.floor(FT.map.rng((st.seed + turn * 7919) >>> 0)() * spots.length)];
    for (const at of [i, HEX.mirror(i)]) {
      st.tiles[at].camp = true;
      emit(ctx, { k: 'camp', step: AFTER, at, p: null }, [], [at]);
    }
  }

  // ---------- Economy ----------

  function economy(ctx) {
    const { st } = ctx, yields = new Map(), sum = BOTH.map(() => ({ g: 0, s: 0, c: 0 })), mine = citiesIn(st).filter(c => c.owner !== 2);
    for (const c of mine) {
      const y = R.cityYields(st, c);
      yields.set(c.id, y);
      for (const k of ['g', 's', 'c']) sum[c.owner][k] += y.total[k];
    }
    for (const c of mine) growCity(ctx, c, yields.get(c.id));
    for (const c of citiesIn(st)) if (c.minor && st.turn % D.CITY_STATE.growEvery === 0) c.pop = Math.min(D.CITY_STATE.popMax, c.pop + 1);
    produce(ctx, yields);
    for (const c of claimTiles(st, borders(st))) emit(ctx, { k: 'borders', step: AFTER, city: c.id }, [c.owner], [c.at]);
    for (const p of BOTH) {
      if (R.cultured(st, p)) sum[p].s += sum[p].c; else st.players[p].culture += sum[p].c;
      envoyTime(st, p);
    }
    learn(ctx, sum.map(y => y.s));
    for (const p of BOTH) payUpkeep(ctx, p, sum[p].g);
    recover(ctx);
    for (const u of unitsIn(st)) u.emb = R.embarked(st, u);
    for (const c of mine) {
      for (const d of Object.keys(c.broken || {})) if (c.broken[d] <= st.turn + 1) delete c.broken[d];
      if (c.broken && !Object.keys(c.broken).length) delete c.broken;
      for (const id of Object.keys(c.place)) if (!c.queue.includes(id) && !c.stored[id]) delete c.place[id];
      c.worked = R.autoWork(st, c);
    }
  }

  function borders(st) {
    const out = [];
    for (const city of citiesIn(st)) {
      const sooner = num(st, city.owner, 'borderPop');
      let radius = 1;
      D.CITY.borders.forEach((pop, k) => { if (k && city.pop >= Math.max(2, pop - sooner)) radius = k + 1; });
      out.push({ city, radius: city.minor ? Math.min(2, radius) : radius });   // city-states leave room for the players
    }
    return out.filter(x => x.radius > 1);
  }

  function envoyTime(st, p) {
    const pl = st.players[p], V = D.ENVOY;
    if (st.turn < V.from) return;
    pl.envoyProgress += 100 + num(st, p, 'envoyPct');
    while (pl.envoyProgress >= V.every * 100) { pl.envoyProgress -= V.every * 100; pl.freeEnvoys++; }
  }

  const take = (c, id) => { c.queue.splice(c.queue.indexOf(id), 1); };
  function produce(ctx, yields) {
    const { st } = ctx, newUnits = [], finished = [], projects = [];
    const told = (c, k, item) => emit(ctx, { k, step: AFTER, city: c.id, item }, [c.owner], []);
    for (const { city: c, id } of ctx.bought) {
      if (has(D.BUILDINGS, id)) { c.buildings.push(id); told(c, 'bought', id); }
      else if (!orderUnit(newUnits, c, id, true)) postpone(st, c, id);
    }
    for (const c of citiesIn(st)) {
      if (c.owner === 2) continue;
      const perTurn = yields.get(c.id).total.p;
      for (const w of new Set(c.queue)) if (R.waiting(st, c, w)) emit(ctx, { k: 'noRoom', step: AFTER, city: c.id, item: w }, [c.owner], []);
      let id = R.inWork(st, c);
      while (id && !canContinue(st, c, id)) { take(c, id); id = R.inWork(st, c); }
      if (!id) { c.overflow = Math.min(c.overflow + perTurn, perTurn); continue; }
      // Wealth and Research: cityYields has turned all of it into gold or science already, unless it only now came to the front.
      if (R.endless(id)) { c.overflow = yields.get(c.id).parts.some(x => x.made) ? 0 : Math.min(c.overflow + perTurn, perTurn); continue; }
      if (has(D.PROJECTS, id) && R.repairTurns(st, c, D.PROJECTS[id].district)) { c.overflow = Math.min(c.overflow + perTurn, perTurn); continue; }
      const pool = R.towards(st, c, id, perTurn) + c.overflow;
      const cost = R.itemCost(st, c, id), had = c.stored[id], need = Math.max(0, cost - (had || 0));
      // From now on the tile is taken.
      if (has(D.DISTRICTS, id) && !siteOk(st, c, id)) c.place[id] = R.districtSpots(st, c, id)[0].tile;
      if (pool < need) { c.stored[id] = (c.stored[id] || 0) + pool; c.overflow = 0; continue; }
      c.stored[id] = cost;
      c.overflow = Math.min(pool - need, perTurn);
      if (has(D.UNITS, id)) orderUnit(newUnits, c, id, false);
      else if (has(D.WONDERS, id)) finished.push({ city: c, id });
      else if (has(D.PROJECTS, id)) projects.push({ city: c, id, over: pool + (had || 0) - cost });
      else {
        take(c, id);
        if (has(D.DISTRICTS, id)) buildDistrict(ctx, c, id);
        else { c.buildings.push(id); told(c, 'built', id); }
        delete c.stored[id];
      }
    }
    place(st, newUnits).forEach((at, k) => {
      const { city: c, id, bought } = newUnits[k];
      if (at === null) {
        if (id === 'settler') c.pop++;
        if (bought) postpone(st, c, id);
        emit(ctx, { k: 'noRoom', step: AFTER, city: c.id, item: id }, [c.owner], []);
        return;
      }
      if (!bought) { take(c, id); delete c.stored[id]; }
      const rank = R.isMilitary({ type: id }) ? (R.cityEffects(c).unitRank || 0) + num(st, c.owner, 'unitRank') : 0;
      addUnit(st, c.owner, id, at, Math.min(D.COMBAT.maxRank, rank));
      told(c, bought ? 'bought' : 'built', id);
    });
    finishWonders(ctx, finished);
    finishProjects(ctx, projects);
    // Gifts come last: what wonders, policies and technologies brought this turn.
    place(st, ctx.gifts).forEach((at, k) => { if (at !== null) addUnit(st, ctx.gifts[k].owner, ctx.gifts[k].id, at, 0); });
  }

  // Free tiles for new units: land units on land, ships on water or in a port, aircraft at a base of the city.
  function place(st, requests) {
    const air = new Map(), rest = requests.filter(r => D.UNITS[r.id].domain !== 'air');
    const asked = rest.map(r => {
      const ship = D.UNITS[r.id].domain === 'sea';
      return Object.assign({ ship }, r, { at: r.city ? R.exitOf(st, r.city, ship) : r.at });
    });
    const spots = placeUnits(st, asked, (r, i) => R.canAppear(st, r.owner, r.ship, i));
    return requests.map(r => {
      if (D.UNITS[r.id].domain !== 'air') return spots[rest.indexOf(r)];
      const bases = [r.at, ...Object.keys(r.city.districts).filter(d => D.DISTRICTS[d].air).map(d => r.city.districts[d])];
      const at = bases.find(i => R.airAt(st, i).length + (air.get(i) || 0) < D.AIR.slots);
      if (at === undefined) return null;
      air.set(at, (air.get(at) || 0) + 1);
      return at;
    });
  }

  function buildDistrict(ctx, c, id) {
    const { st } = ctx, i = c.place[id], t = st.tiles[i];
    t.d = id;
    t.imp = null;
    if (D.DISTRICT.clears.includes(t.f)) t.f = null;
    c.districts[id] = i;
    delete c.place[id];
    emit(ctx, { k: 'district', step: AFTER, city: c.id, id, at: i }, [c.owner], [i]);
  }
  function wonderBuilt(ctx, city, id) {
    city.wonders.push(id);
    once(ctx, city.owner, D.WONDERS[id].once, city);
  }

  // What half done work is worth when it has become useless. Against the rival all of it; but whoever finished the thing
  // in another own city gets no more than Wealth would have brought, or doing everything twice would pay.
  const asWealth = work => Math.floor(work / D.PROJECTS.wealth.per) * D.PROJECTS.wealth.endless.g;
  const leftOver = (st, c, id) => st.players[c.owner].wonders.includes(id) ? asWealth(c.stored[id] || 0) : c.stored[id] || 0;

  function finishProjects(ctx, finished) {
    const { st } = ctx;
    for (const pl of st.players) {
      const working = new Set(R.citiesOf(st, pl.id).map(c => R.inWork(st, c)).filter(id => has(D.PROJECTS, id) && !R.endless(id)));
      for (const id of working) {
        if (!finished.some(f => f.id === id && f.city.owner === pl.id)) emit(ctx, { k: 'projectProgress', step: AFTER, p: pl.id, id, pct: R.projectPct(st, pl.id, id) }, BOTH, []);
      }
    }
    for (const { city, id, over } of finished) {
      const p = city.owner, pl = st.players[p], x = D.PROJECTS[id];
      if (pl.projects.includes(id)) continue;
      pl.projects.push(id);
      emit(ctx, { k: 'project', step: AFTER, p, id, city: city.id }, BOTH, []);
      for (const c of R.citiesOf(st, p)) {
        if (c !== city) pl.gold += asWealth(c.stored[id] || 0);   // the same work in a second city is not all lost
        c.queue = c.queue.filter(q => q !== id);
        delete c.stored[id];
      }
      once(ctx, p, x.once, city);
      if (x.wins) { ctx.wins[p].push(x.wins); ctx.spare[p] = over; }
    }
  }

  // What a unit heals on top of the usual.
  function healing(st, u) {
    if (u.owner === 2) return 0;
    const c = st.cities[st.tiles[u.at].owner];
    return num(st, u.owner, 'heal') + (c && c.owner === u.owner ? R.cityEffects(c).heal || 0 : 0);
  }

  // ---------- Who won ----------

  function decide(ctx) {
    const { st } = ctx;
    if (ctx.resigned.length) {
      st.winner = ctx.resigned.length > 1 ? byScore(st.players) : 1 - ctx.resigned[0];
      st.winType = 'resign';
      return;
    }
    for (const p of BOTH) {
      const first = R.originalCapital(st, 1 - p);
      st.holds[p] = first && first.owner === p ? st.holds[p] + 1 : 0;
      if (st.holds[p]) emit(ctx, { k: 'hold', step: AFTER, p, turns: st.holds[p] }, BOTH, []);
      if (st.holds[p] >= D.VICTORY.holdTurns || (first && !R.citiesOf(st, 1 - p).length)) ctx.wins[p].unshift('conquest');
    }
    const [a, b] = ctx.wins;
    if (!a.length && !b.length) return;
    // Both found their colony in the same turn: whoever had more production to spare was first.
    if (a.includes('space') && b.includes('space')) {
      const d = ctx.spare[0] - ctx.spare[1];
      st.winner = d > 0 ? 0 : d < 0 ? 1 : byScore(st.players);
      st.winType = 'space';
      return;
    }
    st.winner = a.length && b.length ? byScore(st.players) : a.length ? 0 : 1;
    st.winType = a.length && b.length ? 'score' : (a[0] || b[0]);
  }

  FT.engineLong = {
    newGame, newUnit, newCity, neutrals, start, canContinue, cleanQueue, cityOrder, unitOrder, afterOrders, once, killed,
    rebase, armed, queuing, landed, captured, afterMoves, economy, wonderBuilt, leftOver, healing, decide,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
