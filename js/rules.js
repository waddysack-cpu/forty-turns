// Read-only rules queries. Nothing in here changes the state it is given.
// Everything both modes share, and the short game. What the long game does in another way is in rules-long.js.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex;
  let N, YIELDS, zero;            // of the live mode, see refresh() at the bottom
  let M;                          // the functions of the live mode that are not the same in both
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const addTo = (sum, y, times) => {
    if (y) for (const k of YIELDS) if (y[k]) sum[k] += y[k] * times;
    return sum;
  };
  // Ties are broken by index as seen from the player's own side, so a mirrored game plays out mirrored.
  const side = (p, i) => p === 1 ? N - 1 - i : i;

  // ---------- Who is where ----------

  function ofOwner(all, p) {
    const out = [];
    for (const id of Object.keys(all)) if (all[id].owner === p) out.push(all[id]);
    return out.sort((a, b) => a.id - b.id);
  }
  // 2 = everything neutral (long game only).
  const playerOf = (state, p) => p === 2 ? state.wild : state.players[p];
  const unitsOf = (state, p) => ofOwner(state.units, p);
  const citiesOf = (state, p) => ofOwner(state.cities, p);
  const isAir = unit => D.UNITS[unit.type].domain === 'air';
  // Who stands on the tile. Aircraft share their base with others and never stand in the way.
  function groundAt(state, i) {
    for (const id in state.units) if (state.units[id].at === i && !isAir(state.units[id])) return state.units[id];
    return null;
  }
  const airAt = (state, i) => Object.values(state.units).filter(u => u.at === i && isAir(u));
  // The same, and the first aircraft if nobody else is there.
  const unitAt = (state, i) => groundAt(state, i) || airAt(state, i)[0] || null;
  function cityAt(state, i) {
    // A city always owns the tile it stands on. The big map asks this too often to go through all cities.
    if (M !== SHORT) {
      const c = state.cities[state.tiles[i].owner];
      return c && c.at === i ? c : null;
    }
    for (const id in state.cities) if (state.cities[id].at === i) return state.cities[id];
    return null;
  }
  function ownerAt(state, i) {
    const c = state.tiles[i].owner;
    return c !== null && state.cities[c] ? state.cities[c].owner : null;
  }
  const civOf = (state, p) => D.CIVS[playerOf(state, p).civ] || {};
  const knows = (state, p, tech) => !tech || playerOf(state, p).techs.includes(tech);
  const clsOf = unit => D.UNITS[unit.type].cls;
  const isMilitary = unit => clsOf(unit) !== 'civilian';
  const isRanged = unit => !!D.UNITS[unit.type].rng;
  // Until a player has a city, nobody can touch their settler: losing it would end the match on the spot.
  const shielded = (state, unit) => unit.type === 'settler' && !citiesOf(state, unit.owner).length;
  const canMelee = unit => isMilitary(unit) && !isRanged(unit) && clsOf(unit) !== 'recon';

  function visible(state, p) {
    const out = new Array(N).fill(0);
    for (const id in state.units) {
      const u = state.units[id];
      if (u.owner !== p) continue;
      const r = D.UNITS[u.type].sight + (state.tiles[u.at].f === 'hills' ? 1 : 0);
      for (const i of HEX.within(u.at, r)) out[i] = 1;
    }
    for (const id in state.cities) {
      const c = state.cities[id];
      if (c.owner === p) for (const i of HEX.within(c.at, 3)) out[i] = 1;
    }
    for (let i = 0; i < N; i++) if (!out[i] && ownerAt(state, i) === p) out[i] = 1;
    return out;
  }
  const exploredBy = (state, p, i) => p === 2 || !!state.players[p].explored[i];

  // ---------- Movement ----------

  function moveCost(state, unit, i) {
    if (D.UNITS[unit.type].flies) return 1;
    const t = state.tiles[i], ter = D.TERRAIN[t.t];
    if (ter.impassable) return Infinity;
    return t.f ? Math.max(ter.move, D.FEATURES[t.f].move) : ter.move;
  }
  // Moves of a unit that starts its turn on tile i.
  function movesFrom(state, unit, i) {
    let m = D.UNITS[unit.type].mv;
    if (ownerAt(state, i) === unit.owner) {
      for (const t of state.players[unit.owner].techs) {
        const e = D.TECHS[t].empire;
        if (e && e.moveOwn) m += e.moveOwn;
      }
    }
    return m;
  }
  const movesOf = (state, unit) => M.movesFrom(state, unit, unit.at);
  // How a unit moves: cost of a tile, full moves of a turn that starts there, and (long game) which steps are
  // from land to sea or back. Made once per question, so that it need not look at technologies for every tile.
  const walker = (state, unit) => ({
    cost: i => moveCost(state, unit, i), full: i => movesFrom(state, unit, i), shore: null, canStrike: () => true,
  });
  // Moves left after a step, -1 = not possible. fresh = nothing used up this turn, then one step always works.
  function stepLeft(cost, shore, from, to, left, fresh) {
    const c = cost(to);
    if (c === Infinity) return -1;
    if (shore && shore(from, to)) return left >= 1 || fresh ? 0 : -1;
    return left >= c || fresh ? Math.max(0, left - c) : -1;
  }
  function stepFrom(state, unit, from, to, left, fresh) {
    const w = M.walker(state, unit);
    return stepLeft(w.cost, w.shore, from, to, left, fresh);
  }

  // What the owner of a unit knows about the board: step costs, own units (2 = asleep or dug in, it will still be there
  // next turn), enemies in the way (2 = shielded).
  function knownBoard(state, unit, vis) {
    const p = unit.owner, explored = p === 2 ? null : state.players[p].explored, w = M.walker(state, unit);
    vis = vis || M.visible(state, p);
    const known = i => vis[i] || !explored || explored[i];
    const own = new Uint8Array(N), enemy = new Uint8Array(N);
    for (const id in state.units) {
      const u = state.units[id];
      if (isAir(u)) continue;
      if (u.owner !== p) { if (vis[u.at]) enemy[u.at] = shielded(state, u) ? 2 : 1; } else if (u.id !== unit.id) own[u.at] = u.sleep || u.fort > 0 ? 2 : 1;
    }
    for (const id in state.cities) {
      const c = state.cities[id];
      if (c.owner !== p && known(c.at)) enemy[c.at] = 1;
    }
    const costs = new Int16Array(N);   // 0 = not asked yet, -1 = no way
    const cost = i => {
      if (!costs[i]) {
        const c = known(i) ? w.cost(i) : 1;
        costs[i] = c === Infinity ? -1 : c;
      }
      return costs[i] < 0 ? Infinity : costs[i];
    };
    const shore = w.shore && ((from, to) => known(from) && known(to) && w.shore(from, to));
    return { vis, own, enemy, cost, full: w.full, canStrike: w.canStrike, step: (from, to, left, fresh) => stepLeft(cost, shore, from, to, left, fresh) };
  }

  function heapPush(h, v) {
    let i = h.length;
    h.push(v);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (h[up] <= v) break;
      h[i] = h[up]; i = up;
    }
    h[i] = v;
  }
  function heapPop(h) {
    const top = h[0], v = h.pop(), n = h.length;
    if (n) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= n) break;
        if (k + 1 < n && h[k + 1] < h[k]) k++;
        if (h[k] >= v) break;
        h[i] = h[k]; i = k;
      }
      h[i] = v;
    }
    return top;
  }

  // Is there any way at all? Much cheaper than finding out with a full search.
  function connected(board, from, dest) {
    const seen = new Uint8Array(N), todo = [from];
    seen[from] = 1;
    for (let k = 0; k < todo.length; k++) {
      for (const i of HEX.neighbors(todo[k])) {
        if (i === dest) return true;
        if (seen[i] || board.enemy[i] || board.cost(i) === Infinity) continue;
        seen[i] = 1;
        todo.push(i);
      }
    }
    return false;
  }

  // Dijkstra over (tile, moves left, fresh = at the start of a turn), ordered by turns, then most moves left,
  // then fewest steps, then tile seen from the player's side. avoidOwn: never end a turn on an own unit. In the long game
  // that is only for this turn, and for units that stay where they are: the others will have moved on by then.
  function search(state, unit, dest, attack, board, avoidOwn) {
    const p = unit.owner, SLOTS = 32, STEP = 1024, long = D.MODE === 'long';
    const { own, enemy } = board;
    const best = new Int32Array(N * SLOTS).fill(-1), parent = new Int32Array(N * SLOTS).fill(-1);
    const done = new Uint8Array(N * SLOTS), heap = [];
    const add = (tile, m, fresh, turn, steps, from) => {
      const node = tile * SLOTS + m * 2 + fresh, v = turn * STEP + steps;
      if (best[node] >= 0 && best[node] <= v) return;
      best[node] = v; parent[node] = from;
      heapPush(heap, (((turn * 16 + 15 - m) * STEP + steps) * N + side(p, tile)) * 2 + fresh);
    };
    const full = i => Math.min(15, board.full(i));
    add(unit.at, full(unit.at), 1, 0, 0, -1);
    while (heap.length) {
      let key = heapPop(heap);
      const fresh = key % 2; key = (key - fresh) / 2;
      const sideTile = key % N; key = (key - sideTile) / N;
      const steps = key % STEP; key = (key - steps) / STEP;
      const m = 15 - key % 16, turn = Math.floor(key / 16);
      const tile = side(p, sideTile), node = tile * SLOTS + m * 2 + fresh;
      if (done[node]) continue;
      done[node] = 1;
      if (tile === dest) {
        const path = [];
        let reachThisTurn = 0;
        for (let n = node, last = -1; n >= 0; n = parent[n]) {
          const t = Math.floor(n / SLOTS);
          // A tile where a turn ended appears twice: arriving, then fresh for the next turn.
          if (t !== last) path.push(t);
          last = t;
          if (best[n] < STEP) reachThisTurn = Math.max(reachThisTurn, best[n]);
        }
        path.pop();
        path.reverse();
        return { path, turns: turn + 1, reachThisTurn };
      }
      const canStop = !avoidOwn || !own[tile] || (long && turn > 0 && own[tile] === 1);
      for (const next of HEX.neighbors(tile)) {
        if (enemy[next] && !(attack && next === dest && canStop)) continue;
        const left = board.step(tile, next, m, fresh);
        if (left >= 0) add(next, left, 0, turn, steps + 1, node);
      }
      if (!fresh && canStop && turn < 200) add(tile, full(tile), 1, turn + 1, steps, node);
    }
    return null;
  }

  // opts: { attack, vis } where vis is an already computed visible() array (saves time in loops).
  // Paths avoid ending any turn on an own unit. If there is no such path, they may, because that unit
  // could be moving away in the same turn; whoever moves the unit has to check.
  function findPath(state, unit, dest, opts) {
    opts = opts || {};
    if (!Number.isInteger(dest) || dest < 0 || dest >= N) return null;
    if (dest === unit.at) return { path: [], turns: 0, reachThisTurn: 0 };
    if (isAir(unit)) return M.airBases(state, unit).includes(dest) ? { path: [dest], turns: 1, reachThisTurn: 1 } : null;
    const board = knownBoard(state, unit, opts.vis);
    if (board.cost(dest) === Infinity || (board.enemy[dest] && !opts.attack) || board.enemy[dest] === 2) return null;
    if ((opts.attack && !board.canStrike(dest)) || !connected(board, unit.at, dest)) return null;
    return search(state, unit, dest, !!opts.attack, board, true)
      || search(state, unit, dest, !!opts.attack, board, false);
  }

  // Most moves left on every tile this turn, -1 = out of reach.
  function flood(state, unit, board) {
    const left = new Int8Array(N).fill(-1), full = movesOf(state, unit);
    const byMoves = Array.from({ length: full + 1 }, () => []);
    left[unit.at] = full;
    byMoves[full].push(unit.at);
    for (let m = full; m >= 0; m--) {
      for (const i of byMoves[m]) {
        if (left[i] !== m) continue;
        for (const next of HEX.neighbors(i)) {
          if (board.enemy[next]) continue;
          const rest = board.step(i, next, m, i === unit.at);
          if (rest > left[next]) { left[next] = rest; byMoves[rest].push(next); }
        }
      }
    }
    return left;
  }
  function reachable(state, unit, vis) {
    if (isAir(unit)) return Object.fromEntries(M.airBases(state, unit).map(i => [i, 0]));
    const board = knownBoard(state, unit, vis), left = flood(state, unit, board), out = {};
    for (let i = 0; i < N; i++) if (left[i] >= 0 && i !== unit.at && !board.own[i]) out[i] = left[i];
    return out;
  }
  function attackTargets(state, unit, vis) {
    const out = [];
    if (!isRanged(unit) && !canMelee(unit)) return out;
    const board = knownBoard(state, unit, vis);
    if (isRanged(unit)) {
      if (!board.canStrike(unit.at)) return out;   // not from a boat
      for (const i of HEX.within(unit.at, D.UNITS[unit.type].rng)) if (board.enemy[i] === 1 && board.vis[i]) out.push(i);
      return out;
    }
    const left = flood(state, unit, board);
    for (let i = 0; i < N; i++) {
      if (board.enemy[i] !== 1 || !board.vis[i]) continue;
      if (!board.canStrike(i)) continue;
      const near = n => n === unit.at ? board.step(n, i, left[n], true) >= 0 : left[n] >= 0 && !board.own[n] && board.step(n, i, left[n], false) >= 0;
      if (HEX.neighbors(i).some(near)) out.push(i);
    }
    return out;
  }

  function canFound(state, unit, i) {
    const no = why => ({ ok: false, why });
    if (i === undefined || i === null) i = unit.at;
    if (unit.type !== 'settler') return no('Only settlers can found a city');
    if (i !== unit.at && !exploredBy(state, unit.owner, i)) return no('Not explored yet');
    const t = state.tiles[i];
    if (D.TERRAIN[t.t].impassable || (t.f && D.FEATURES[t.f].impassable)) return no('Cities need solid ground');
    if (t.camp) return no('There is a camp here');
    if (t.d) return no('There is a district here');
    const o = ownerAt(state, i);
    if (o !== null && o !== unit.owner) return no('Inside enemy borders');
    for (const id in state.cities) {
      if (HEX.dist(state.cities[id].at, i) < D.CITY.minDistance) return no('Too close to another city');
    }
    return { ok: true, why: '' };
  }

  // ---------- Fighting ----------

  const sumParts = parts => ({ total: parts.reduce((n, x) => n + x.v, 0), parts });
  const isCity = x => !!x && x.type === undefined;

  function strength(state, unit, ctx) {
    ctx = ctx || {};
    const C = D.COMBAT, U = D.UNITS[unit.type], role = ctx.role || 'defend', vs = ctx.vs || null;
    const p = unit.owner, parts = [];
    const add = (label, v) => { if (v) parts.push({ label, v }); };
    parts.push({ label: U.name, v: role === 'shoot' ? U.rstr || 0 : U.str });
    add('Wounded', -Math.floor((100 - unit.hp) / 10) * C.woundPer10);
    add('Experience', Math.min(unit.rank, C.maxRank) * C.rank);
    for (const w of state.players[p].wonders) {
      const e = D.WONDERS[w].empire;
      if (e && e.unitStr) add(D.WONDERS[w].name, e.unitStr);
    }
    if (role === 'defend') {
      const t = state.tiles[ctx.at === undefined || ctx.at === null ? unit.at : ctx.at];
      add(D.TERRAIN[t.t].name, D.TERRAIN[t.t].def);
      if (t.f) add(D.FEATURES[t.f].name, D.FEATURES[t.f].def);
      add('Fortified', C.fortify[Math.min(unit.fort, C.fortify.length - 1)]);
    } else {
      const at = ctx.at === undefined || ctx.at === null ? (vs ? vs.at : unit.at) : ctx.at;
      const from = ctx.from === undefined || ctx.from === null ? unit.at : ctx.from;
      if (role === 'attack' && vs) {
        let n = 0;
        for (const id in state.units) {
          const u = state.units[id];
          if (u.owner === p && u.id !== unit.id && isMilitary(u) && HEX.dist(u.at, at) === 1) n++;
        }
        add('Flanking', Math.min(n, C.flankMax) * C.flank);
      }
      const civ = civOf(state, p);
      if (civ.attackAbroad && ownerAt(state, from) !== p) add(civ.leaderAbility, civ.attackAbroad);
    }
    if (isCity(vs)) {
      if (role === 'shoot') add('Against a city', U.cls === 'siege' ? C.siegeVsCity : C.rangedVsCity);
    } else if (vs) {
      const cls = clsOf(vs), bonus = D.CLASS_BONUS[U.cls];
      if (role === 'shoot' && U.cls === 'siege') add('Against a unit', C.siegeVsUnit);
      // No class bonus while being shot at from a distance.
      if (bonus && bonus[cls] && !(role === 'defend' && isRanged(vs))) add('Against ' + D.UNITS[vs.type].name, bonus[cls]);
    }
    return sumParts(parts);
  }

  function era(state, p) {
    let e = 0;
    for (const t of state.players[p].techs) e = Math.max(e, D.TECHS[t].era);
    return e;
  }

  // opts.noGarrison: strength of the shot a city fires by itself.
  function cityStrength(state, city, opts) {
    const C = D.CITY, parts = [], p = city.owner, civ = civOf(state, p);
    const add = (label, v) => { if (v) parts.push({ label, v }); };
    add('City', C.strBase);
    add('Population', city.pop * C.strPerPop);
    add(D.ERAS[era(state, p)] + ' era', era(state, p) * C.strPerEra);
    for (const b of city.buildings) if (has(D.BUILDINGS, b)) add(D.BUILDINGS[b].name, D.BUILDINGS[b].def);
    for (const w of state.players[p].wonders) {
      const e = D.WONDERS[w].empire;
      if (e) add(D.WONDERS[w].name, e.cityDef);
    }
    if (civ.mountainCityDef && HEX.neighbors(city.at).some(i => state.tiles[i].t === 'mountain')) {
      add(civ.leaderAbility, civ.mountainCityDef);
    }
    if (!(opts && opts.noGarrison)) {
      const u = unitAt(state, city.at);
      if (u && u.owner === p && isMilitary(u)) add('Garrison', C.strGarrison);
    }
    return sumParts(parts);
  }
  function cityMaxHp(state, city) {
    let hp = D.CITY.hp;
    for (const b of city.buildings) if (has(D.BUILDINGS, b)) hp += D.BUILDINGS[b].hp || 0;
    return hp;
  }

  let damageTable = null;
  function makeDamageTable() {
    const C = D.COMBAT, out = [];
    const clamp = v => Math.max(C.minDamage, Math.min(C.maxDamage, Math.round(v)));
    let up = C.baseDamage, down = C.baseDamage;
    for (let i = 0; i <= C.maxDiff; i++) {
      out[C.maxDiff + i] = clamp(up);
      out[C.maxDiff - i] = clamp(down);
      up = up * C.stepNum / C.stepDen;
      down = down * C.stepDen / C.stepNum;
    }
    return out;
  }
  function damage(diff) {
    const max = D.COMBAT.maxDiff;
    return damageTable[max + Math.max(-max, Math.min(max, Math.round(diff)))];
  }

  // from: the tile a melee attacker strikes from; worked out from its path when left out.
  function previewCombat(state, unit, target, from) {
    const ranged = isRanged(unit);
    if (!ranged && !canMelee(unit)) return null;
    let foe = cityAt(state, target);
    if (!foe || foe.owner === unit.owner) foe = groundAt(state, target);
    if (!foe || foe.owner === unit.owner || shielded(state, foe)) return null;
    if (from === undefined || from === null) {
      from = unit.at;
      if (!ranged && HEX.dist(from, target) > 1) {
        const way = findPath(state, unit, target, { attack: true });
        if (way && way.path.length > 1) from = way.path[way.path.length - 2];
      }
    }
    const att = M.strength(state, unit, { role: ranged ? 'shoot' : 'attack', vs: foe, at: target, from });
    const def = isCity(foe) ? M.cityStrength(state, foe)
      : M.strength(state, foe, { role: 'defend', vs: unit, at: target, from });
    const overrun = !ranged && !isCity(foe) && !isMilitary(foe), wild = unit.owner === 2 && isCity(foe);
    let dmg = overrun ? D.COMBAT.maxDamage : damage(att.total - def.total);
    if (wild) dmg = Math.max(1, Math.floor(dmg * D.BARBARIANS.cityDamage / 100));
    const back = ranged ? M.returnFire(state, unit, target) : overrun ? 0 : damage(def.total - att.total);
    const attackerDies = back >= unit.hp, beaten = dmg >= foe.hp;
    return {
      kind: ranged ? 'ranged' : 'melee', dmg, back, attackerDies,
      defenderDies: !isCity(foe) && beaten,
      captures: isCity(foe) && !ranged && beaten && !attackerDies && !wild,
      attStrength: att.total, defStrength: def.total, attParts: att.parts, defParts: def.parts,
    };
  }

  // ---------- Research ----------

  function techCost(state, p, id) {
    const cost = D.TECHS[id].cost;
    return state.players[1 - p].techs.includes(id) ? Math.floor(cost * (100 - D.TECH_KNOWN_DISCOUNT) / 100) : cost;
  }
  function canResearch(state, p, id) {
    return typeof id === 'string' && has(D.TECHS, id) && !knows(state, p, id) && D.TECHS[id].needs.every(n => knows(state, p, n));
  }
  function techPath(state, p, id) {
    const out = [];
    const visit = t => {
      if (knows(state, p, t) || out.includes(t)) return;
      D.TECHS[t].needs.forEach(visit);
      out.push(t);
    };
    if (typeof id === 'string' && has(D.TECHS, id)) visit(id);
    return out;
  }

  // ---------- Yields ----------

  function lowCityBonus(state, p) {
    const n = citiesOf(state, p).length;
    return D.LOW_CITY_BONUS[Math.min(n, D.LOW_CITY_BONUS.length - 1)];
  }

  function rawTileYield(civ, techs, t) {
    const ter = D.TERRAIN[t.t];
    if (ter.unworkable) {
      const y = zero();
      if (civ.mountain && t.t === 'mountain') {
        addTo(y, civ.mountain.y, 1);
        for (const id of techs) addTo(y, civ.mountain.tech[id], 1);
      }
      return y;
    }
    const y = addTo(zero(), ter.y, 1);
    if (t.f) addTo(y, D.FEATURES[t.f].y, 1);
    if (t.r) addTo(y, D.RESOURCES[t.r].y, 1);
    for (const id of techs) {
      for (const b of D.TECHS[id].boost || []) {
        if (b.on.terrain && !b.on.terrain.includes(t.t)) continue;
        if (b.on.feature && !b.on.feature.includes(t.f)) continue;
        if (b.on.resource && !b.on.resource.includes(t.r)) continue;
        if (b.on.flat && t.f) continue;
        addTo(y, b.y, 1);
      }
    }
    return y;
  }
  // Tile yields depend only on civ, techs and what is on the tile, so they are cached by exactly that.
  const yieldCache = new Map();
  function yieldTable(state, p) {
    const pl = state.players[p], key = pl.civ + ':' + pl.techs.join();
    let table = yieldCache.get(key);
    if (!table) {
      if (yieldCache.size > 400) yieldCache.clear();
      yieldCache.set(key, table = new Map());
    }
    return i => {
      const t = state.tiles[i], k = t.t + ',' + t.f + ',' + t.r;
      let y = table.get(k);
      if (!y) table.set(k, y = rawTileYield(D.CIVS[pl.civ], pl.techs, t));
      return y;
    };
  }
  const tileYield = (state, p, i) => Object.assign({}, yieldTable(state, p)(i));
  function workable(state, p, i) {
    const t = state.tiles[i].t;
    return !D.TERRAIN[t].unworkable || (t === 'mountain' && !!civOf(state, p).mountain);
  }

  // What buildings of this city add to one worked tile (harbour on water, observatory on mountains).
  function buildingTileYield(state, city, i) {
    const t = state.tiles[i].t, y = zero();
    for (const id of city.buildings) {
      const b = has(D.BUILDINGS, id) ? D.BUILDINGS[id] : null;
      if (b && t === 'water') addTo(y, b.perWater, 1);
      if (b && t === 'mountain') addTo(y, b.perMountain, 1);
    }
    return y;
  }

  // parts: where it comes from. Flat ones are { label, y }, percentages { label, pct }, both { f, p, g, s }.
  function cityYields(state, city) {
    const C = D.CITY, p = city.owner, pl = state.players[p], civ = civOf(state, p), table = yieldTable(state, p);
    const parts = [], base = zero(), pct = zero();
    const flat = (label, y) => {
      if (YIELDS.some(k => y[k])) { parts.push({ label, y }); addTo(base, y, 1); }
    };
    const percent = (label, y) => {
      const full = addTo(zero(), y, 1);
      if (YIELDS.some(k => full[k])) { parts.push({ label, pct: full }); addTo(pct, full, 1); }
    };

    const centre = table(city.at), c = zero();
    for (const k of YIELDS) c[k] = Math.max(centre[k], C.centerMin[k]);
    flat('City centre', c);
    const land = zero(), extra = zero();
    for (const i of city.worked) { addTo(land, table(i), 1); addTo(extra, buildingTileYield(state, city, i), 1); }
    flat('Worked tiles', land);
    flat('Citizens', addTo(zero(), C.perPop, city.pop));
    flat('Citizens without a tile', addTo(zero(), C.unemployed, Math.max(0, city.pop - city.worked.length)));
    if (city.capital) flat('Capital', addTo(zero(), C.capital, 1));
    if (civ.cityY) flat(civ.name, addTo(zero(), civ.cityY, 1));
    flat('Buildings on tiles', extra);

    const all = D.LOW_CITY_BONUS[Math.min(citiesOf(state, p).length, D.LOW_CITY_BONUS.length - 1)];
    const everywhere = v => ({ f: v, p: v, g: v, s: v });
    let growth = 0;
    percent('Few cities', everywhere(all));
    percent('Handicap', everywhere((pl.handicap || 0) * D.HANDICAP_STEP));
    for (const id of city.buildings) {
      const b = has(D.BUILDINGS, id) ? D.BUILDINGS[id] : null;
      if (!b) continue;
      if (b.y) flat(b.name, addTo(zero(), b.y, 1));
      if (b.pct) percent(b.name, b.pct);
      growth += b.growth || 0;
    }
    for (const id of pl.wonders) {
      const w = D.WONDERS[id], e = w.empire || {};
      // The state keeps wonders per player, not per city: what they yield goes to the capital.
      if (w.y && city.capital) flat(w.name, addTo(zero(), w.y, 1));
      if (e.y) flat(w.name, addTo(zero(), e.y, 1));
      if (e.pct) percent(w.name, e.pct);
      growth += e.growth || 0;
    }

    const total = zero();
    for (const k of ['p', 'g', 's']) total[k] = Math.floor(base[k] * (100 + pct[k]) / 100);
    const eat = city.pop * C.eatPerPop;
    let surplus = base.f - eat;
    if (surplus > 0) surplus = Math.floor(surplus * (100 + pct.f) / 100);
    total.f = eat + surplus;
    const growNeed = Math.max(1, Math.floor((C.growBase + C.growPerPop * (city.pop - 1)) * (100 - growth) / 100));
    const turnsToGrow = surplus > 0 ? Math.max(1, Math.ceil((growNeed - city.food) / surplus)) : null;
    return { total, base, pct, eat, surplus, growNeed, turnsToGrow, parts };
  }

  const FOCUS = {
    balanced:   { f: 10, p: 10, g: 5, s: 8 },
    food:       { f: 1000, p: 10, g: 5, s: 8 },
    production: { f: 6, p: 40, g: 4, s: 5 },
    gold:       { f: 6, p: 6, g: 40, s: 5 },
    science:    { f: 6, p: 6, g: 4, s: 40 },
  };
  function autoWork(state, city) {
    const p = city.owner, table = yieldTable(state, p), spots = [];
    for (const i of HEX.within(city.at, 2)) {
      if (i === city.at || state.tiles[i].owner !== city.id || !workable(state, p, i)) continue;
      spots.push({ i, d: HEX.dist(i, city.at), y: addTo(buildingTileYield(state, city, i), table(i), 1) });
    }
    const w = FOCUS[has(FOCUS, city.focus) ? city.focus : 'balanced'];
    // Food left over (before percentages) that is worth aiming for.
    const want = w === FOCUS.balanced ? 2 + Math.floor(city.pop / 3) : 0;
    const fixed = cityYields(state, Object.assign({}, city, { worked: [] })).base.f - city.pop * D.CITY.eatPerPop;
    let best = null, bestFood = 0;
    // Value food more and more until the city grows (or at least does not starve).
    for (const f of [w.f, 15, 20, 30, 60, 1000]) {
      if (f < w.f) continue;
      const value = s => s.y.f * f + s.y.p * w.p + s.y.g * w.g + s.y.s * w.s;
      const picked = spots.slice().sort((a, b) => value(b) - value(a) || a.d - b.d || side(p, a.i) - side(p, b.i)).slice(0, city.pop);
      const food = picked.reduce((n, s) => n + s.y.f, fixed);
      if (!best || food > bestFood) { best = picked; bestFood = food; }
      if (bestFood >= want) break;
    }
    return best.map(s => s.i).sort((a, b) => a - b);
  }

  // ---------- Building and buying ----------

  const itemOf = id => typeof id !== 'string' ? null
    : has(D.UNITS, id) ? { kind: 'unit', def: D.UNITS[id] }
    : has(D.BUILDINGS, id) ? { kind: 'building', def: D.BUILDINGS[id] }
    : has(D.WONDERS, id) ? { kind: 'wonder', def: D.WONDERS[id] } : null;

  function itemCost(state, city, id) {
    const cost = itemOf(id).def.cost;
    return id === 'settler' ? cost + D.SETTLER.extraCostPerCity * citiesOf(state, city.owner).length : cost;
  }
  const storedFor = (city, id) => has(city.stored, id) ? city.stored[id] : 0;
  // Gold to finish an item right now, null for wonders.
  function buyCost(state, city, id) {
    if (itemOf(id).kind === 'wonder') return null;
    const rest = Math.max(0, itemCost(state, city, id) - storedFor(city, id));
    let off = 0;
    for (const w of state.players[city.owner].wonders) off += (D.WONDERS[w].empire || {}).buyPct || 0;
    return Math.floor(Math.ceil(rest * D.BUY.num / D.BUY.den) * (100 - off) / 100);
  }

  // The newest unit this type can be upgraded to with the techs known, or null.
  function newestUpgrade(state, p, type) {
    let out = null;
    for (let t = D.UNITS[type].up; t; t = D.UNITS[t].up) if (knows(state, p, D.UNITS[t].tech)) out = t;
    return out;
  }

  function buildOptions(state, city) {
    const p = city.owner, out = [], perTurn = cityYields(state, city).total.p;
    // ok: can be made or bought now. queue: may be added to the queue, where it waits until it is possible.
    const add = (id, kind, def, why, queue) => {
      const cost = itemCost(state, city, id), rest = cost - storedFor(city, id) - city.overflow;
      out.push({
        id, kind, name: def.name, cost,
        turns: rest <= 0 ? 1 : perTurn > 0 ? Math.ceil(rest / perTurn) : null,
        buy: buyCost(state, city, id), ok: !why, why, queue: !why || !!queue,
      });
    };
    for (const id of Object.keys(D.UNITS)) {
      const u = D.UNITS[id];
      if (!knows(state, p, u.tech) || newestUpgrade(state, p, id)) continue;
      add(id, 'unit', u, id === 'settler' && city.pop < D.SETTLER.minPop ? 'Needs population ' + D.SETTLER.minPop : '', true);
    }
    for (const id of Object.keys(D.BUILDINGS)) {
      const b = D.BUILDINGS[id];
      if (!knows(state, p, b.tech) || city.buildings.includes(id)) continue;
      let why = '';
      if (b.needs && !city.buildings.includes(b.needs)) why = 'Needs ' + D.BUILDINGS[b.needs].name;
      else if (b.needsWater && !HEX.within(city.at, 2).some(i => state.tiles[i].owner === city.id && state.tiles[i].t === 'water')) why = 'Needs water in its borders';
      add(id, 'building', b, why, b.needs && city.queue.includes(b.needs));
    }
    for (const id of Object.keys(D.WONDERS)) {
      const w = D.WONDERS[id], done = state.wondersBuilt[id];
      if (knows(state, p, w.tech) && !(done && done.length)) add(id, 'wonder', w, '');
    }
    return out;
  }

  function upgradeCost(state, unit) {
    const from = D.UNITS[unit.type], p = unit.owner;
    if (!from.up) return null;
    const newest = newestUpgrade(state, p, unit.type), to = newest || from.up;
    const gold = D.UPGRADE.base + Math.ceil(Math.max(0, D.UNITS[to].cost - from.cost) * D.UPGRADE.num / D.UPGRADE.den);
    const why = !newest ? 'Needs ' + D.TECHS[D.UNITS[to].tech].name
      : ownerAt(state, unit.at) !== p ? 'Only inside your borders'
      : state.players[p].gold < gold ? 'Not enough gold' : '';
    return { to, gold, ok: !why, why };
  }

  // ---------- Whole empire ----------

  function upkeep(state, p) {
    const units = unitsOf(state, p).filter(isMilitary).length;
    const free = D.UPKEEP.freeBase + D.UPKEEP.freePerCity * citiesOf(state, p).length;
    return Math.max(0, units - free) * D.UPKEEP.gold;
  }
  function income(state, p) {
    const gParts = [];
    let s = 0;
    for (const c of citiesOf(state, p)) {
      const t = cityYields(state, c).total;
      s += t.s;
      gParts.push({ label: c.name, v: t.g });
    }
    const cost = upkeep(state, p);
    if (cost) gParts.push({ label: 'Unit upkeep', v: -cost });
    return { g: gParts.reduce((n, x) => n + x.v, 0), s, gParts };
  }
  function score(state, p) {
    const S = D.SCORE, pl = state.players[p], cities = citiesOf(state, p);
    const count = f => cities.reduce((n, c) => n + f(c), 0);
    return sumParts([
      { label: 'Cities', v: cities.length * S.city },
      { label: 'Population', v: count(c => c.pop) * S.pop },
      { label: 'Buildings', v: count(c => c.buildings.filter(b => has(D.BUILDINGS, b)).length) * S.building },
      { label: 'Technologies', v: pl.techs.length * S.tech },
      { label: 'Wonders', v: pl.wonders.length * S.wonder },
      { label: 'Kills', v: pl.kills * S.kill },
    ]);
  }
  function turnSeconds(turn) {
    const T = D.TURN_SECONDS;
    return turn <= 1 ? T.first : T.from + Math.floor((turn - 2) * (T.to - T.from) / (D.MAX_TURNS - 2));
  }

  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join() + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join() + '}';
    }
    return JSON.stringify(v);
  }
  function hash(state) {
    const text = canonical(state);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  // Everything that is not the same in the long game: FT.rulesLong has all of these too. Shared code calls them
  // through M, everybody else through FT.rules, which always leads to the live mode.
  const SHORT = {
    visible, moveCost, movesFrom, walker, airBases: () => [], returnFire: () => 0,
    strength, cityStrength, cityMaxHp, era, lowCityBonus, techCost,
    tileYield, workable, cityYields, autoWork, itemCost, buyCost, buildOptions, upgradeCost, upkeep, income, score, turnSeconds,
  };

  // Everything derived from DATA. Runs again whenever the mode changes.
  function refresh() {
    M = D.MODE === 'long' ? FT.rulesLong : SHORT;
    N = HEX.N;
    YIELDS = D.YIELDS;
    zero = YIELDS.includes('c') ? () => ({ f: 0, p: 0, g: 0, s: 0, c: 0 }) : () => ({ f: 0, p: 0, g: 0, s: 0 });
    damageTable = makeDamageTable();
    yieldCache.clear();
  }
  refresh();
  FT.onMode(refresh);

  FT.rules = {
    playerOf, exploredBy, unitsOf, citiesOf, unitAt, groundAt, airAt, cityAt, ownerAt,
    isMilitary, isRanged, isAir, canMelee, shielded,
    movesOf, stepFrom, findPath, reachable, attackTargets, canFound,
    damage, previewCombat, canResearch, techPath, newestUpgrade, hash,
  };
  for (const k of Object.keys(SHORT)) FT.rules[k] = (...args) => M[k](...args);
  FT.rulesKit = { side, addTo, sumParts, isCity, knownBoard, flood, heapPush, heapPop };   // only for rules-long.js

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FT;
    // Node: bring the long half along, fresh, so that tests need not know that there are two files.
    const file = require('path').join(__dirname, 'rules-long.js');
    delete require.cache[file];
    require(file);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
