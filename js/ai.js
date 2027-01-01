// Computer player. It keeps no memory between turns: everything it needs is in the state
// (a unit's `dest` is its only long-term plan), so it can take over any seat at any moment.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const { DATA, hex } = FT;
  let UNITS, BUILDINGS, WONDERS, TECHS, TERRAIN, FEATURES, RESOURCES, FAIR;   // of the live mode
  function refresh() {
    ({ UNITS, BUILDINGS, WONDERS, TECHS, TERRAIN, FEATURES, RESOURCES } = DATA);
    FAIR = Object.keys(WONDERS).find(id => WONDERS[id].victory);
  }
  refresh();
  FT.onMode(refresh);

  // noise: random factor on choices. army: size of the standing army.
  // nerve: superiority wanted before an assault (lower = bolder). slip: chance to overlook an attack.
  // campaign: largest force it will raise to take a city. thrift: gold kept back. bargain: worth of a purchase before
  // it is made (higher = gold lies around). vision: how much it values wonders.
  // fear: worth of walls nobody threatens yet. daring: how often it plans a big attack.
  // whim: how often it builds just anything.
  const LEVELS = {
    easy:   { noise: 1,   army: 1,   nerve: 2.0, slip: 0.45, offenceFrom: 20, campaign: 0, thrift: 80, bargain: 2.5,  upgrades: false, vision: 0.4, fear: 1.5, daring: 0, whim: 0.5 },
    normal: { noise: 0.2, army: 0.8, nerve: 1.4, slip: 0.12, offenceFrom: 12, campaign: 4, thrift: 25, bargain: 0.7, upgrades: true,  vision: 0.8, fear: 1, daring: 1, whim: 0 },
    hard:   { noise: 0,   army: 0.9, nerve: 1.2, slip: 0,    offenceFrom: 0,  campaign: 6, thrift: 4,  bargain: 0.35, upgrades: true,  vision: 1, fear: 0.5, daring: 0.6, whim: 0 },
  };
  const STYLES = {
    tall:    { cities: 2, army: 0.9, w: { f: 1.1, p: 1.2, g: 0.8, s: 1.2 } },
    wide:    { cities: 5, army: 1.0, w: { f: 1.1, p: 1.2, g: 0.8, s: 1.0 } },
    war:     { cities: 3, army: 1.2, w: { f: 1.0, p: 1.4, g: 1.0, s: 1.1 } },
    science: { cities: 3, army: 0.8, w: { f: 1.1, p: 1.0, g: 0.7, s: 1.6 } },
    mixed:   { cities: 3, army: 1.0, w: { f: 1.1, p: 1.2, g: 0.8, s: 1.2 } },
  };
  const GOALS = {
    peace: ['pottery', 'writing', 'archery', 'masonry', 'currency', 'bronze', 'iron', 'mathematics', 'education', 'feudalism',
      'engineering', 'sailing', 'machinery', 'guilds', 'astronomy', 'metallurgy', 'banking', 'steam', 'science', 'electricity'],
    war: ['pottery', 'writing', 'bronze', 'masonry', 'iron', 'mathematics', 'currency', 'archery', 'education', 'riding', 'chivalry',
      'feudalism', 'engineering', 'machinery', 'metallurgy', 'gunpowder', 'astronomy', 'ballistics', 'tactics', 'rifling'],
    science: ['pottery', 'writing', 'currency', 'archery', 'masonry', 'mathematics', 'education', 'bronze', 'astronomy', 'iron',
      'feudalism', 'sailing', 'guilds', 'banking', 'engineering', 'machinery', 'metallurgy', 'science', 'steam', 'electricity'],
  };
  // Chance that a player of this style plans a big attack in this game, and the turns between which it starts.
  const CAMPAIGN = { war: { chance: 1, from: 11, to: 22 }, mixed: { chance: 0.4, from: 15, to: 27 } };
  const CAMPAIGN_TURNS = 15;
  const RUSH_CHANCE = 0.4;
  const POINT = 5;               // what one point of final score is worth, in yield units

  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const isCivil = u => UNITS[u.type].cls === 'civilian';
  const isRecon = u => UNITS[u.type].cls === 'recon';
  const isMil = u => !isCivil(u) && !isRecon(u);
  const isShooter = u => UNITS[u.type].rng > 0;
  const punch = u => UNITS[u.type].rstr || UNITS[u.type].str;

  // Best element by score, first one wins ties. Elements scoring null are skipped.
  function best(list, score) {
    let top = null, topScore = -Infinity;
    for (const x of list) {
      const s = score(x);
      if (s !== null && s > topScore) { top = x; topScore = s; }
    }
    return top === null ? null : { x: top, s: topScore };
  }

  function plan(state, p, opts) {
    FT.useMode(FT.modeOf(state));
    // The long game has its own player in ai-long.js (FT.aiLong). Without that file the seat just waits.
    if (DATA.MODE === 'long') return FT.aiLong ? FT.aiLong.plan(state, p, opts) : { units: {}, cities: {}, research: null };
    const o = opts || {};
    const R = FT.rules;
    const level = LEVELS[o.level] || LEVELS.normal;
    const style = STYLES[o.style] || STYLES.mixed;
    const styleId = STYLES[o.style] ? o.style : 'mixed';
    const rnd = FT.map.rng(((o.seed || state.seed || 1) ^ (state.turn * 7919 + p * 104729)) >>> 0);
    const fuzz = () => 1 + (rnd() - 0.5) * 2 * level.noise;
    const orders = { units: {}, cities: {}, research: null };
    const foe = 1 - p;
    const me = state.players[p];
    const left = state.maxTurns - state.turn + 1;     // turns still to be resolved, this one included
    const vis = R.visible(state, p);
    const known = me.explored;
    const tiles = state.tiles;
    const cities = R.citiesOf(state, p);
    const units = R.unitsOf(state, p);
    const home = cities.find(c => c.capital) || cities[0] || null;

    // ---- What we know about the enemy: units in sight, cities on explored tiles.
    const foes = R.unitsOf(state, foe).filter(u => vis[u.at]);
    const foeMil = foes.filter(isMil);
    const foeCities = R.citiesOf(state, foe).filter(c => known[c.at]);
    // The World's Fair is announced to both players, wherever it is built.
    const foeFair = R.citiesOf(state, foe).find(c => c.queue[0] === FAIR && (c.stored[FAIR] || 0) > 0) || null;
    const foeAt = new Map(foes.map(u => [u.at, u]));
    const foeCityAt = new Map(foeCities.map(c => [c.at, c]));
    const myCityAt = new Map(cities.map(c => [c.at, c]));
    const behind = state.players[foe].score - me.score;
    // Big attacks are decided by the game's seed, so the plan stays the same from turn to turn.
    const fate = FT.map.rng((state.seed * 31 + p * 7 + 0x5bd1e995) >>> 0);
    const plans = CAMPAIGN[styleId], bold = plans && level.campaign > 0 && fate() < plans.chance * (styleId === 'war' ? 1 : level.daring);
    const setOut = bold ? plans.from + Math.floor(fate() * (plans.to - plans.from + 1)) : 99;
    // What they know shows in our tech prices, so we can tell who will be first to build the World's Fair.
    const rider = plans && fate() < 0.4;
    const compact = styleId === 'mixed' && fate() < 0.5;       // one city fewer than others
    const toFair = [0, 1].map(q => R.techPath(state, q, WONDERS[FAIR].tech).length);
    const outrun = !!foeFair || (state.turn >= 22 && toFair[foe] <= 6 && toFair[p] > toFair[foe]);
    const onCampaign = (state.turn >= setOut && state.turn < setOut + CAMPAIGN_TURNS) || (level.campaign > 0 && outrun);

    const landKnown = i => known[i] && !TERRAIN[tiles[i].t].impassable;
    const enterCost = i => {
      if (!known[i]) return 1;
      if (TERRAIN[tiles[i].t].impassable) return Infinity;
      return tiles[i].f ? FEATURES[tiles[i].f].move : TERRAIN[tiles[i].t].move;
    };
    // Walking cost from every tile to `goal`, over what we know of the map.
    const fields = new Map();
    function field(goal) {
      let d = fields.get(goal);
      if (d) return d;
      d = new Array(hex.N).fill(Infinity);
      d[goal] = 0;
      const buckets = [[goal]];
      for (let k = 0; k < buckets.length; k++) {
        for (const i of buckets[k] || []) {
          if (d[i] !== k) continue;
          const step = i === goal ? 1 : enterCost(i);
          for (const n of hex.neighbors(i)) {
            if (enterCost(n) === Infinity || d[n] <= k + step) continue;
            d[n] = k + step;
            (buckets[k + step] = buckets[k + step] || []).push(n);
          }
        }
      }
      fields.set(goal, d);
      return d;
    }
    const nearestCity = i => best(cities, c => -hex.dist(i, c.at));
    const defOf = i => tiles[i].f ? FEATURES[tiles[i].f].def : 0;

    // Enemy fighters that could strike tile i next turn.
    const dangerAt = i => foeMil.filter(e => hex.dist(e.at, i) <= Math.max(UNITS[e.type].mv, UNITS[e.type].rng || 0) + (isShooter(e) ? 0 : 1));

    // ---- Orders for units. `taken` = tiles where one of our units will stand at the end of the turn.
    const taken = new Set();
    const done = new Set();
    const finish = (u, tile) => { done.add(u.id); taken.add(tile); };
    const hold = u => { orders.units[u.id] = { t: 'fortify' }; finish(u, u.at); };
    const free = (u, i) => !taken.has(i) && !foeAt.has(i) && !foeCityAt.has(i) && landKnown(i) &&
      !units.some(x => x.at === i && x.id !== u.id && (done.has(x.id) ? orders.units[x.id] && orders.units[x.id].t !== 'move' : false));
    function go(u, dest) {
      if (u.at === dest) return hold(u);
      if (u.dest !== dest) {
        if (!R.findPath(state, u, dest, { vis })) return hold(u);
        orders.units[u.id] = { t: 'move', dest };
      }
      finish(u, dest);
    }
    // Go to `spot` or the best free tile close to it.
    function goNear(u, spot, radius) {
      const f = field(spot);
      const b = best(hex.within(spot, radius), i => free(u, i) && f[i] < Infinity ? -f[i] * 2 - hex.dist(i, u.at) * 0.1 + defOf(i) * 0.2 : null);
      if (b) go(u, b.x); else hold(u);
    }

    // One turn's walk towards `goal`, never backwards. Long orders make a column of units step aside for each other.
    const underWalls = i => foeCities.some(c => hex.dist(c.at, i) <= DATA.CITY.strikeRange);
    function advance(u, goal, careful) {
      const f = field(goal), near = hex.within(u.at, R.movesOf(state, u)).filter(i => f[i] < f[u.at] && free(u, i) && !(careful && underWalls(i)))
        .sort((a, b) => f[a] - f[b] || defOf(b) - defOf(a) || a - b);
      for (const i of near.slice(0, 8)) {
        const way = R.findPath(state, u, i, { vis });
        if (way && way.path.length && way.reachThisTurn >= way.path.length) {
          orders.units[u.id] = { t: 'move', dest: i };
          finish(u, i);
          return;
        }
      }
      hold(u);
    }

    // ---- Threat to each of our cities, in "enemy hit points weighted by strength".
    const refStr = Math.max(20, ...units.filter(isMil).map(punch));
    const worth = (str, hp) => R.damage(str - refStr) * hp / 100;
    const threats = new Map(cities.map(c => {
      const near = foeMil.filter(e => hex.dist(e.at, c.at) <= 5);
      return [c.id, { near, power: sum(near, e => worth(punch(e), e.hp)) }];
    }));
    const underThreat = cities.filter(c => threats.get(c.id).near.length > 0);

    const army = units.filter(isMil);
    const planned = new Map();     // damage already ordered, by target tile

    // How many of our best attackers would take city c in about three rounds.
    function attackersFor(c, types) {
      const g = cityGuess(c);
      const hit = Math.max(1, ...types.map(id => {
        const d = UNITS[id];
        return R.damage((d.rstr || d.str) + (d.cls === 'siege' ? DATA.COMBAT.siegeVsCity : d.rng ? DATA.COMBAT.rangedVsCity : 0) - g.str);
      }));
      return Math.ceil((g.hp + DATA.CITY.heal * 2 + g.near.length * 50) / (hit * 3)) + 1;
    }

    // ---- Garrisons: the unit already inside, else the closest one.
    const garrison = new Map();    // unit id -> city
    const cityOrder = cities.slice().sort((a, b) =>
      threats.get(b.id).power - threats.get(a.id).power || (b.capital - a.capital) || a.id - b.id);
    for (const c of cityOrder) {
      const danger = threats.get(c.id);
      const foeNear = foeCities.some(e => hex.dist(e.at, c.at) <= 9);
      const wanted = danger.near.length > 0 || (c.capital ? state.turn >= 6 : !onCampaign && (state.turn >= 14 || foeNear));
      if (!wanted) continue;
      const f = field(c.at);
      const b = best(army, u => garrison.has(u.id) || f[u.at] === Infinity || f[u.at] > 14 ? null
        : -f[u.at] * 3 + (u.at === c.at ? 6 : 0) + (isShooter(u) ? 3 : 0) + (UNITS[u.type].cls === 'mounted' ? -3 : 0));
      if (b) garrison.set(b.x.id, c);
    }

    // ---- Is there an enemy city worth marching on, and are we strong enough?
    function cityGuess(c) {
      if (vis[c.at]) {
        const near = foeMil.filter(e => e.at !== c.at && hex.dist(e.at, c.at) <= 3);
        return { str: R.cityStrength(state, c).total, hp: c.hp, near };
      }
      // Not in sight, so assume walls and a guard. Which techs the other side has shows in our own tech prices.
      const walls = state.turn >= 13 && state.players[foe].techs.includes(BUILDINGS.walls.tech) ? 1 : 0;
      const era = R.era(state, foe);
      const C = DATA.CITY;
      return {
        str: C.strBase + 2 + Math.floor(state.turn / 5) + C.strPerEra * era + C.strGarrison + walls * BUILDINGS.walls.def,
        hp: C.hp + walls * BUILDINGS.walls.hp + 20, near: [],
      };
    }
    function assault(c, group) {
      const g = cityGuess(c);
      let total = 0, perTurn = 0, takers = 0;
      for (const u of group) {
        const cls = UNITS[u.type].cls;
        const att = punch(u) + (cls === 'siege' ? DATA.COMBAT.siegeVsCity : cls === 'ranged' ? DATA.COMBAT.rangedVsCity : 0) + u.rank * DATA.COMBAT.rank;
        const hit = R.damage(att - g.str);
        const back = isShooter(u) ? 12 : R.damage(g.str - att);
        total += hit * Math.min(4, Math.max(1, Math.floor(u.hp / back)));
        perTurn += hit;
        if (!isShooter(u)) takers++;
      }
      const need = g.hp + DATA.CITY.heal * 2 + sum(g.near, e => e.hp * R.damage(punch(e) - refStr) / DATA.COMBAT.baseDamage) * 0.5;
      return takers && perTurn * 4 >= need ? total / need : 0;
    }
    let nerve = level.nerve;
    // A warlike player may stake a lot on an early attack, before there are walls.
    const gamble = styleId === 'war' && level.noise === 0 && state.turn <= 18 && FT.map.rng((state.seed ^ 0x5bd1e995) >>> 0)() < RUSH_CHANCE;
    if (gamble) nerve *= 0.6;
    if (state.turn >= 28 && behind > 0) nerve *= 0.8;
    if (foeFair) nerve *= 0.6;
    if (styleId === 'war') nerve *= 0.9;

    // Guards stay behind, unless the whole game hangs on this attack.
    const force = army.filter(u => u.hp >= 45 && (foeFair || !garrison.has(u.id)));
    let target = null;
    // The map is a mirror image, so the enemy capital is expected where ours would be on the other side.
    const guess = home && hex.mirror(home.at);
    const targets = foeCities.length || !home || vis[guess] ? foeCities : [{ id: 0, at: guess, capital: true }];
    if (targets.length && state.turn >= level.offenceFrom && force.length) {
      // Seen from home and not from the army, so that it does not turn round half way.
      const pick = best(targets, c => -Math.min(field(c.at)[(home || c).at], 60) + (c.capital ? 3 : 0) + (foeFair && foeFair.id === c.id ? 40 : 0));
      if (pick) target = pick.x;
    }
    // The army walks as one body: whoever is ahead waits for the middle of it, just out of reach of the walls.
    let marching = false, storming = false, middle = 0;
    if (target) {
      const f = field(target.at);
      const far = force.map(u => Math.min(f[u.at], 40)).sort((a, b) => a - b);
      middle = far.length ? far[far.length >> 1] : 40;
      const near = force.filter(u => f[u.at] <= middle + 3);
      // Units already at the gates need less to go on than units at home need to set out: no dithering.
      marching = assault(target, force) >= (middle <= 11 ? nerve * 0.65 : nerve);
      const engaged = near.some(u => f[u.at] <= 3);
      storming = marching && middle <= 7 && assault(target, near) >= nerve * (engaged ? 0.5 : 0.85);
    }

    if (o.trace) o.trace({ t: state.turn, setOut, onCampaign, target: target && target.at, guess: target && cityGuess(target), force: force.map(u => u.type).join(), hp: force.map(u => u.hp).join(), orders, ids: force.map(u => u.id + "@" + u.at), under: underThreat.map(c => c.at + ":" + threats.get(c.id).near.map(e => e.type + e.at)), ratio: target && assault(target, force), nerve, marching, storming, d: target && force.map(u => field(target.at)[u.at]).join() });
    // ---- Fighting: again and again the best pair of unit and target, so fire concentrates and kills are finished.
    {
      const pairs = [];
      for (const u of army) {
        for (const t of R.attackTargets(state, u, vis)) {
          if (rnd() < level.slip) continue;
          const v = R.previewCombat(state, u, t);
          if (v) pairs.push({ u, t, v, city: foeCityAt.get(t) || null, foe: foeAt.get(t) || null });
        }
      }
      // Running up a city wall is only for the last push, or for units that hurt it more than it hurts them.
      const push = new Map();
      for (const { u, t, v, city } of pairs) if (city) push.set(t, (push.get(t) || 0) + v.dmg * (v.back ? Math.max(1, Math.min(3, Math.floor(u.hp / v.back))) : 3));
      const value = pr => {
        const { u, t, v, city, foe: e } = pr;
        if (done.has(u.id)) return null;
        const hurt = planned.get(t) || 0;
        const hpLeft = (city ? city.hp : e.hp) - hurt;
        const shot = v.kind === 'ranged';
        const inside = garrison.has(u.id) && u.at === garrison.get(u.id).at;
        if (city) {
          if (!shot && v.dmg >= hpLeft) return city.capital ? 9000 : 900;
          if (hpLeft <= 0) return null;
          if (!shot && (!storming || (push.get(t) < city.hp && v.back > v.dmg * 1.1))) return null;
          if (inside && !shot) return null;
          return 25 + 90 * Math.min(1, v.dmg / hpLeft) - (shot ? 0 : v.back * (v.attackerDies ? 1.2 : 0.4));
        }
        if (hpLeft <= 0) return null;
        const price = UNITS[e.type].cost;
        const kill = v.dmg >= hpLeft;
        const nearHome = cities.some(c => hex.dist(c.at, t) <= 3);
        let s = kill ? 40 + price * 0.6 : Math.min(v.dmg, hpLeft) * (0.5 + price / 150) * (hurt ? 1.3 : 1);
        if (isCivil(e)) s = 90;
        if (nearHome) s += 12;
        if (!shot) {
          s -= v.back * (0.6 + UNITS[u.type].cost / 150);
          if (v.attackerDies) s -= 40;
          if (inside && dangerAt(u.at).length > 1) return null;      // an attacker may leave the city it guards
          if (!kill && u.hp - v.back < 35) s -= 25;
          const alone = foeMil.filter(x => x.id !== e.id && hex.dist(x.at, t) <= 2).length;
          s -= alone * 8;
        }
        return s > 0 ? s : null;
      };
      for (;;) {
        const b = best(pairs, value);
        if (!b) break;
        const { u, t, v } = b.x;
        orders.units[u.id] = { t: v.kind === 'ranged' ? 'shoot' : 'attack', target: t };
        planned.set(t, (planned.get(t) || 0) + v.dmg);
        finish(u, u.at);
      }
    }

    // ---- Gold: defence first, then upgrades, then the best investment. Tracked here so it is never spent twice.
    let gold = me.gold;
    const income = R.income(state, p);

    if (level.upgrades) {
      const list = army.filter(u => !done.has(u.id) && dangerAt(u.at).length === 0)
        .sort((a, b) => (garrison.has(b.id) - garrison.has(a.id)) || b.rank - a.rank || a.id - b.id);
      for (const u of list) {
        const up = R.upgradeCost(state, u);
        if (!up || !up.ok || up.gold > gold - (income.g < 0 ? 20 : 0)) continue;
        orders.units[u.id] = { t: 'upgrade' };
        gold -= up.gold;
        finish(u, u.at);
      }
    }

    // ---- Settlers.
    const inOwnLand = i => tiles[i].owner !== null && state.cities[tiles[i].owner] && state.cities[tiles[i].owner].owner === p;
    const ringValue = new Map();
    // A mountain as it will be with Mining and, half the time, with everything later on.
    const peak = DATA.CIVS[me.civ].mountain;
    const worthOf = y => (y.f || 0) * 1.2 + (y.p || 0) * 1.2 + (y.g || 0) * 0.6 + (y.s || 0);
    const peakWorth = peak ? worthOf(peak.y) + sum(Object.keys(peak.tech), id => worthOf(peak.tech[id])) * 0.6 : 0;
    function tileWorth(i) {
      if (ringValue.has(i)) return ringValue.get(i);
      const t = tiles[i];
      let v = 0;
      if (known[i] && !(t.owner !== null && vis[i]) && !inOwnLand(i)) {
        if (!TERRAIN[t.t].unworkable) {
          const y = { f: 0, p: 0, g: 0, s: 0 };
          for (const src of [TERRAIN[t.t].y, t.f ? FEATURES[t.f].y : null, t.r ? RESOURCES[t.r].y : null]) {
            if (src) for (const k of ['f', 'p', 'g', 's']) y[k] += src[k];
          }
          v = y.f * 1.2 + y.p * 1.2 + y.g * 0.6 + y.s + (t.r ? 0.8 : 0) + (t.t === 'grass' || t.t === 'plains' ? 0.6 : 0);
        } else if (DATA.CIVS[me.civ].mountain) v = peakWorth;
      }
      ringValue.set(i, v);
      return v;
    }
    const siteCache = new Map();
    function siteWorth(i) {
      if (siteCache.has(i)) return siteCache.get(i);
      let v = null;
      if (landKnown(i) && R.canFound(state, { owner: p, type: 'settler', at: i }, i).ok) {
        const inner = hex.within(i, 1).map(tileWorth), outer = hex.within(i, 2).filter(j => hex.dist(i, j) === 2).map(tileWorth);
        const top = list => list.sort((a, b) => b - a);
        v = sum(top(inner).slice(0, 5), x => x) + sum(top(outer).slice(0, 6), x => x) * 0.6;
        const d = foeCities.length ? Math.min(...foeCities.map(c => hex.dist(c.at, i))) : 99;
        if (d < 6) v -= (6 - d) * 3;
      }
      siteCache.set(i, v);
      return v;
    }
    const settlers = units.filter(isCivil);
    const settling = new Set(settlers.filter(u => u.dest !== null).map(u => u.dest));
    function findSite(from, safe) {
      const f = field(from);
      return best(Array.from({ length: hex.N }, (_, i) => i), i => {
        if (f[i] > 16) return null;
        const v = siteWorth(i);
        if (v === null || v < 9) return null;
        if ([...settling].some(s => hex.dist(s, i) < DATA.CITY.minDistance)) return null;
        if (safe && dangerAt(i).length) return null;
        return v - f[i] * 1.1;
      });
    }
    for (const u of settlers) {
      if (!cities.length && settlers[0].id === u.id && R.canFound(state, u).ok) {
        orders.units[u.id] = { t: 'found' };
        finish(u, u.at);
        continue;
      }
      const here = siteWorth(u.at);
      const threat = dangerAt(u.at);
      if (u.dest !== null) settling.delete(u.dest);
      const near = here !== null && ![...settling].some(s => hex.dist(s, u.at) < DATA.CITY.minDistance);
      // With enemies around every site, take a chance now and then instead of waiting for ever.
      const site = findSite(u.at, true) || (rnd() < 0.35 ? findSite(u.at, false) : null);
      const keep = u.dest !== null && siteWorth(u.dest) !== null && !dangerAt(u.dest).length;
      let foundNow = near && here >= 5 && (threat.length > 0 || left <= 3);
      if (near && !keep && (!site || here >= site.s - 0.5)) foundNow = true;
      if (near && u.dest === null && site && site.x === u.at) foundNow = true;
      if (foundNow) {
        orders.units[u.id] = { t: 'found' };
        finish(u, u.at);
        settling.add(u.at);
      } else if (threat.length && !myCityAt.has(u.at) && cities.length) {
        goNear(u, nearestCity(u.at).x.at, 1);
      } else if (keep) {
        settling.add(u.dest);
        finish(u, u.dest);
      } else if (site) {
        settling.add(site.x);
        go(u, site.x);
      } else {
        // Nowhere left to settle: stop paying for it once the map is known.
        if (state.turn > 20 && threat.length === 0) { orders.units[u.id] = { t: 'disband' }; done.add(u.id); } else hold(u);
      }
    }

    // ---- Everybody else in the army.
    const front = home && (best(cities, c => {
      const anchor = foeCities.length ? Math.min(...foeCities.map(e => hex.dist(e.at, c.at))) : hex.dist(c.at, hex.mirror(home.at));
      return -anchor;
    }) || { x: home }).x;

    for (const u of army) {
      const c = garrison.get(u.id);
      if (!c || done.has(u.id)) continue;
      if (taken.has(c.at) && u.at !== c.at) continue;
      // Whoever sits in the city without guarding it steps out in the same turn (they get other orders below).
      go(u, c.at);
    }

    // Reinforce threatened cities until the defence outweighs what we can see.
    for (const c of cityOrder) {
      const t = threats.get(c.id);
      if (!t.near.length || (storming && !c.capital)) continue;
      const lead = best(t.near, e => -hex.dist(e.at, c.at)).x;
      let have = sum(army.filter(u => done.has(u.id) && hex.dist(u.at, c.at) <= 3), u => worth(punch(u), u.hp));
      const f = field(c.at);
      const helpers = army.filter(u => !done.has(u.id) && f[u.at] <= 12).sort((a, b) => f[a.at] - f[b.at] || a.id - b.id);
      for (const u of helpers) {
        if (have >= t.power * 1.3) break;
        have += worth(punch(u), u.hp);
        const spot = best(hex.within(c.at, 1), i => free(u, i) || i === u.at
          ? defOf(i) - hex.dist(i, lead.at) * (isShooter(u) ? -1 : 1.5) - hex.dist(i, u.at) * 0.7 + (i === u.at ? 2 : 0) : null);
        if (spot) go(u, spot.x); else hold(u);
      }
    }

    // Fighters wait out of reach of the walls until at least half of the guns are there.
    const guns = marching && target ? force.filter(isShooter) : [];
    const gunsReady = !guns.length || guns.filter(u => field(target.at)[u.at] <= 7).length * 2 >= guns.length;
    // On the march the ones in front go first, so the others can follow.
    const column = marching && target ? army.slice().sort((a, b) => field(target.at)[a.at] - field(target.at)[b.at] || a.id - b.id) : army;
    for (const u of column) {
      if (done.has(u.id)) continue;
      const threat = dangerAt(u.at);
      if (u.hp < 45 && !inOwnLand(u.at) && cities.length) { goNear(u, nearestCity(u.at).x.at, 2); continue; }
      if (u.hp < 85 && inOwnLand(u.at) && !threat.length) {
        if (myCityAt.has(u.at) || !units.some(x => x.at === u.at && x.id !== u.id)) { hold(u); continue; }
      }
      // Coins on the way.
      const hut = best(hex.within(u.at, state.turn <= 8 ? 5 : 3), i => known[i] && tiles[i].hut && free(u, i) && !dangerAt(i).length ? -field(i)[u.at] : null);
      if (hut && hut.s > -8 && !storming) { go(u, hut.x); continue; }

      if (marching && target) {
        const f = field(target.at);
        if (storming || f[u.at] <= 3) {
          if (isShooter(u)) {
            const rng = UNITS[u.type].rng;
            const b = best(hex.within(target.at, rng), i => free(u, i) && f[i] < Infinity
              ? hex.dist(i, target.at) * 3 + defOf(i) * 0.4 - field(i)[u.at] * 1.2 : null);
            if (b) { if (b.x === u.at) hold(u); else advance(u, b.x); continue; }
          } else if (hex.dist(u.at, target.at) <= (gunsReady ? 1 : DATA.CITY.strikeRange + 1)) { hold(u); continue; }
          advance(u, target.at);
          continue;
        }
        if (underWalls(u.at)) goNear(u, nearestCity(u.at).x.at, 2);
        else if (f[u.at] < middle - 2 || f[u.at] <= 5) hold(u); else advance(u, target.at, true);
        continue;
      }

      // Early on, unused fighters look around close to home.
      if (home && state.turn <= 7 && UNITS[u.type].cls === 'melee') {
        const b = best(hex.within(home.at, 5), i => !known[i] || !free(u, i) ? null
          : hex.neighbors(i).filter(n => !known[n]).length * 2 - field(i)[u.at] - hex.dist(i, home.at) * 0.3);
        if (b && b.s > -4) { go(u, b.x); continue; }
      }
      // Guard a settler on its way.
      const ward = best(settlers.filter(s => s.dest !== null && !cities.some(c => c.at === s.dest)), s => {
        const d = field(s.dest)[u.at];
        return d <= 10 && !taken.has(-1 - s.id) ? -d : null;
      });
      if (ward) {
        taken.add(-1 - ward.x.id);
        const spot = best(hex.neighbors(ward.x.dest), i => free(u, i) ? defOf(i) - field(i)[u.at] : null);
        if (spot) { go(u, spot.x); continue; }
      }
      // Wait around the city that faces the enemy.
      if (front) {
        const near = best(cities, c => hex.dist(c.at, u.at) <= 2 && c.id === front.id ? 1 : null);
        const crowded = myCityAt.has(u.at) && taken.has(u.at);
        if (near && !crowded && !taken.has(u.at)) hold(u); else goNear(u, front.at, 2);
      } else hold(u);
    }

    // ---- Scouts.
    const frontierValue = i => {
      let n = 0;
      for (const j of hex.within(i, 2)) if (!known[j]) n++;
      return n;
    };
    const scouts = units.filter(u => isRecon(u));
    for (const u of scouts) {
      const threat = dangerAt(u.at);
      // One slow fighter is no reason to run. Otherwise get out of its way, late in the game all the way home.
      if (threat.length > 1 || (threat.length && (u.hp < 70 || UNITS[threat[0].type].mv >= UNITS[u.type].mv))) {
        if (state.turn > 12 && front && !dangerAt(front.at).length) { goNear(u, front.at, 3); continue; }
        const run = best(Object.keys(R.reachable(state, u, vis)).map(Number), i => free(u, i) && i !== u.at
          ? Math.min(...foeMil.map(e => hex.dist(e.at, i))) * 2 + Math.min(4, frontierValue(i)) * 0.5 : null);
        if (run) { go(u, run.x); continue; }
      }
      if (u.dest !== null && free(u, u.dest) && (frontierValue(u.dest) >= 2 || (known[u.dest] && tiles[u.dest].hut) || cities.some(c => hex.dist(c.at, u.dest) <= 3) || foeCities.some(c => hex.dist(c.at, u.dest) === 3)) && !dangerAt(u.dest).length && R.findPath(state, u, u.dest, { vis })) {
        finish(u, u.dest);
        continue;
      }
      const goal = best(Array.from({ length: hex.N }, (_, i) => i), i => {
        if (!free(u, i) || dangerAt(i).length) return null;
        const hut = known[i] && tiles[i].hut ? 25 : 0;
        const n = frontierValue(i);
        if (!hut && n < 2) return null;
        const d = field(i)[u.at];
        if (d === Infinity) return null;
        const crowd = scouts.some(s => s.id !== u.id && s.dest !== null && hex.dist(s.dest, i) <= 3) ? 6 : 0;
        return hut + Math.min(n, 9) * 1.4 - d * 1.5 - crowd + rnd() * 0.5;
      });
      // Late in the game only what is close is still worth a look.
      if (goal && (state.turn < 15 || (state.turn < 20 && goal.s > 0)) && R.findPath(state, u, goal.x, { vis })) { go(u, goal.x); continue; }
      // Map known: keep watch on the road from the enemy, or stop paying for a second pair of eyes.
      if (scouts.length > 1 && scouts[0].id !== u.id && R.upkeep(state, p) > 0) { orders.units[u.id] = { t: 'disband' }; done.add(u.id); continue; }
      // Every few turns somebody goes and looks at the city we may want to attack.
      const spy = target && state.turn >= 12 && (hex.dist(u.at, target.at) <= 5 || (state.turn + u.id) % 7 === 0) ? target : null;
      if (spy && hex.dist(u.at, spy.at) === 3 && !threat.length) { hold(u); continue; }
      const lookout = spy && !vis[spy.at] && best(hex.within(spy.at, 3), i => hex.dist(i, spy.at) === 3 && free(u, i) && !dangerAt(i).length && field(i)[u.at] < 25 ? defOf(i) * 0.5 - field(i)[u.at] : null);
      if (lookout) { go(u, lookout.x); continue; }
      if (front && hex.dist(front.at, u.at) <= 5 && state.turn >= 20) { hold(u); continue; }
      if (front) {
        const toward = foeCities.length ? best(foeCities, c => -hex.dist(c.at, front.at)).x.at : hex.mirror(front.at);
        const post = best(hex.within(front.at, 5), i => free(u, i) || i === u.at
          ? (hex.dist(i, front.at) >= 4 ? 2 : 0) - hex.dist(i, toward) * 0.8 + (tiles[i].f === 'hills' ? 1.5 : 0) : null);
        if (post && post.x !== u.at && hex.dist(post.x, u.at) > 1) { go(u, post.x); continue; }
      }
      hold(u);
    }

    // ---- Research.
    const has = new Set(me.techs);
    const yields = new Map(cities.map(c => [c.id, R.cityYields(state, c)]));
    const science = Math.max(1, income.s);
    const bestProd = Math.max(1, ...cities.map(c => yields.get(c.id).total.p));
    const costOf = path => sum(path, id => Math.max(0, R.techCost(state, p, id) - (me.progress[id] || 0)));
    const fairPath = has.has(WONDERS[FAIR].tech) ? [] : R.techPath(state, p, WONDERS[FAIR].tech);
    // Yields keep growing: on average over the turns left they are this much higher than today.
    const fairTurns = costOf(fairPath) / (science * (1 + left * 0.035)) + WONDERS[FAIR].cost / (bestProd * (1 + left * 0.035));
    const fairPossible = fairTurns <= left - 1;
    const raceForFair = fairPossible && styleId !== 'war' && state.turn >= 18;
    {
      const near = home ? hex.within(home.at, 2) : [];
      const count = f => near.filter(i => known[i] && f(tiles[i])).length;
      const opening = [
        ['farming', count(t => (t.t === 'grass' || t.t === 'plains') && !t.f) * 1.0],
        ['mining', count(t => t.f === 'hills' || t.r === 'stone' || t.r === 'iron') * 1.3 + (DATA.CIVS[me.civ].mountain ? count(t => t.t === 'mountain') : 0)],
        ['husbandry', count(t => t.r === 'cattle' || t.r === 'horses') * 2.2],
      ].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).filter(x => x[1] >= 2).map(x => x[0]);
      const listed = GOALS[styleId === 'war' ? 'war' : styleId === 'science' || styleId === 'tall' ? 'science' : 'peace'];
      // Some players prefer horses to swords.
      const goals = opening.concat(rider ? listed.filter(id => id !== 'riding').map(id => id === 'iron' ? ['riding', 'iron'] : [id]).flat() : listed);
      const open = Object.keys(TECHS).filter(id => !has.has(id));
      const cheap = open.filter(id => R.canResearch(state, p, id)).sort((a, b) => costOf([a]) - costOf([b]) || (a < b ? -1 : 1));
      let list = [];
      const want = id => { for (const t of R.techPath(state, p, id)) if (!has.has(t) && !list.includes(t)) list.push(t); };
      const hardest = Math.max(0, ...foeMil.map(e => UNITS[e.type].str));
      if (underThreat.length && hardest > refStr + 4) {
        const answer = best(Object.keys(UNITS).filter(id => UNITS[id].tech && !has.has(UNITS[id].tech) && Math.max(UNITS[id].str, UNITS[id].rstr || 0) >= hardest),
          id => -costOf(R.techPath(state, p, UNITS[id].tech)));
        if (answer && -answer.s < science * 8) want(UNITS[answer.x].tech);
      }
      if (state.turn >= 24 && !fairPossible) cheap.forEach(want);       // no big plan left: every tech is points
      else if (raceForFair) want(WONDERS[FAIR].tech);
      if (level.noise > 0.5 && cheap.length && !me.research && rnd() < 0.7) want(cheap[Math.floor(rnd() * cheap.length)]);
      // Finish what is nearly done before changing plans.
      const cur = me.research;
      if (cur && !has.has(cur) && ((me.progress[cur] || 0) > 0 || level.noise > 0.5)) list = [cur].concat(list.filter(x => x !== cur));
      goals.forEach(want);
      cheap.forEach(want);
      orders.research = list.slice(0, 6);
    }

    // ---- Cities: what to build, what to buy, what to work on.
    const inWork = new Set();
    for (const c of cities) if (c.queue[0]) inWork.add(c.queue[0]);
    const settlersComing = cities.filter(c => c.queue[0] === 'settler').length;
    const maxCities = o.cities || Math.max(1, style.cities - (compact ? 1 : 0));
    let cityRoom = maxCities - cities.length - settlers.length - settlersComing;
    const openSite = home && left > 6 ? findSite(home.at, true) : null;
    const rush = gamble && state.turn <= 9;
    const wantArmy = rush ? 5 : Math.round((1 + cities.length * 0.7 + state.turn / 9) * style.army * level.army);
    const armyComing = cities.filter(c => c.queue[0] && UNITS[c.queue[0]] && !['civilian', 'recon'].includes(UNITS[c.queue[0]].cls)).length;
    // Where the enemy looks weak, build what it takes to walk in.
    let campaign = 0;
    if (target && level.campaign && state.turn >= 10 && left > 8 && home) {
      const types = R.buildOptions(state, home).filter(x => x.kind === 'unit' && x.ok && UNITS[x.id].cls !== 'civilian' && UNITS[x.id].cls !== 'recon').map(x => x.id);
      const k = attackersFor(target, types);
      if (k <= level.campaign + (onCampaign ? 4 : 0)) campaign = k;
    }
    let armyShort = Math.max(wantArmy, campaign ? garrison.size + campaign : 0) - army.length - armyComing;
    // From a few turns before a big attack until it is won: everything goes into the army, up to what is enough.
    const arming = level.campaign > 0 && left > 5 && target && (onCampaign || (state.turn >= setOut - 5 && state.turn < setOut));
    if (arming && army.length + armyComing < 12 && assault(target, force) < nerve * 1.7) armyShort = Math.max(armyShort, cities.length);
    const shooters = army.filter(isShooter).length;
    const sieges = army.filter(u => UNITS[u.type].cls === 'siege').length;
    const foeMounted = foes.some(e => UNITS[e.type].cls === 'mounted');
    const totals = cities.length ? sum(cities, c => { const t = yields.get(c.id).base; return t.f * 0.5 + t.p + t.g + t.s; }) : 0;

    function unitWorth(id) {
      const d = UNITS[id];
      const strong = Math.max(d.str, d.rstr || 0);
      let v = strong;
      if (d.rng) v += shooters * 2 < army.length + 1 ? 6 : -8;
      else if (arming && (army.length - shooters) * 2 < army.length) v += 12;
      if (d.cls === 'siege') v += (foeCities.length || styleId === 'war') && sieges * 2 < army.length && (styleId === 'war' || marching || campaign || arming) ? 20 : -14;
      if (d.cls === 'antimounted') v += foeMounted ? 8 : -3;
      if (d.cls === 'mounted') v += rider ? 5 : 1;
      return v;
    }

    // Worth of an item for this city per point of production; about 1 = pays for itself.
    function itemWorth(c, opt) {
      const y = yields.get(c.id);
      const danger = threats.get(c.id);
      const T = Math.max(0, left - (opt.turns || 1));
      const w = style.w;
      if (opt.kind === 'unit') {
        const d = UNITS[opt.id];
        if (d.cls === 'civilian') {
          if ((cityRoom <= 0 && c.queue[0] !== 'settler') || !openSite || c.pop < DATA.SETTLER.minPop || danger.near.length) return 0;
          const B = DATA.LOW_CITY_BONUS;
          const n = Math.min(cities.length, B.length - 1), n1 = Math.min(cities.length + 1, B.length - 1);
          const gain = 11 * Math.max(0, T - 7) + 15 * POINT - totals * (B[n] - B[n1]) / 100 * T * 0.6;
          return Math.max(gain, 0) / opt.cost;
        }
        if (d.cls === 'recon') return state.turn <= 6 && scouts.length < 2 && !d.flies && maxCities >= 3 ? 2.2 : 0;
        const top = best(R.buildOptions(state, c).filter(x => x.kind === 'unit' && x.ok && !['civilian', 'recon'].includes(UNITS[x.id].cls)), x => unitWorth(x.id));
        if (!top || top.x.id !== opt.id) return 0;
        if (danger.near.length) {
          const have = sum(army.filter(u => hex.dist(u.at, c.at) <= 4), u => worth(punch(u), u.hp));
          if (have < danger.power * 1.3) return 9;
        }
        if (left <= 2) return 0;
        if (rush) return armyShort > 0 ? 7 : 0;
        return armyShort > 0 ? arming ? 6 : Math.min(2.6, 1.2 + armyShort * 0.4) : marching || styleId === 'war' ? 0.9 : 0.15;
      }
      if (opt.kind === 'wonder') {
        const d = WONDERS[opt.id];
        const spent = c.stored[opt.id] || 0;
        const need = Math.ceil((d.cost - spent) / Math.max(1, y.total.p));
        if (d.victory) return need <= left && y.total.p >= bestProd * 0.8 ? 50 : 0;
        if (need > left || need > 14 || (c.queue[0] !== opt.id && inWork.has(opt.id))) return 0;
        const e = d.empire || {}, f = d.y || {};
        let v = 15 * POINT + ((f.f || 0) * w.f + (f.p || 0) * w.p + (f.g || 0) * w.g + (f.s || 0) * w.s) * T;
        for (const k of ['p', 'g', 's']) if (e.pct && e.pct[k]) v += sum(cities, x => yields.get(x.id).base[k]) * e.pct[k] / 100 * w[k] * T;
        v += (e.growth || 0) * 0.08 * T + (e.buyPct || 0) * 0.05 * T + (e.unitStr || 0) * army.length * 4 + (e.cityDef || 0) * cities.length * 2;
        // Long projects may be lost to the other player.
        return v / d.cost * (need > 8 ? 0.7 : 1) * level.vision;
      }
      const d = BUILDINGS[opt.id];
      const f = d.y || {}, pct = d.pct || {};
      let v = POINT + (f.f || 0) * w.f * T;
      for (const k of ['p', 'g', 's']) v += ((f[k] || 0) * (100 + y.pct[k]) + (pct[k] || 0) * y.base[k]) / 100 * w[k] * T;
      if (d.growth) v += Math.max(0, y.surplus) * d.growth / 100 * w.f * T * 1.5;
      if (d.perWater) v += c.worked.filter(i => tiles[i].t === 'water').length * (d.perWater.g || 0) * w.g * T;
      if (d.perMountain) v += c.worked.filter(i => tiles[i].t === 'mountain').length * (d.perMountain.s || 0) * w.s * T;
      if (d.def) {
        const exposed = foeCities.some(e => hex.dist(e.at, c.at) <= 10) || state.turn >= 16;
        v += danger.near.length ? 260 : exposed ? (c.capital ? 80 : 40) * level.fear : 0;
      }
      if (d.unitRank) v += styleId === 'war' && c.capital ? 60 : 5;
      return v / d.cost;
    }

    const lists = new Map();
    for (const c of cities) {
      const options = R.buildOptions(state, c).filter(x => x.ok);
      // A beginner often just builds whatever looks nice.
      const whim = rnd() < level.whim ? Math.floor(rnd() * options.length) : -1;
      lists.set(c.id, options.map((opt, k) => ({ opt, v: k === whim && opt.id !== 'settler' ? 7 : itemWorth(c, opt) * fuzz() })));
    }
    const spentBuy = new Map();

    // One emergency purchase or the best investment; more of them when rich.
    const buys = [];
    for (const c of cities) {
      for (const { opt, v } of lists.get(c.id)) {
        if (opt.kind === 'wonder' || !opt.buy || opt.buy > gold || v <= 0) continue;
        const urgent = v >= 8;
        const paid = c.stored[opt.id] || 0;
        buys.push({ c, opt, urgent, s: urgent ? 1000 + v : v * opt.cost / opt.buy + paid * 0.001 });
      }
    }
    buys.sort((a, b) => b.s - a.s || a.c.id - b.c.id || (a.opt.id < b.opt.id ? -1 : 1));
    const reserve = left <= 4 ? 0 : level.thrift + Math.max(0, -income.g) * 5;
    let boughtArmy = 0;
    for (const b of buys) {
      if (spentBuy.has(b.c.id) || b.opt.buy > gold - (b.urgent ? 0 : reserve)) continue;
      const cls = UNITS[b.opt.id] ? UNITS[b.opt.id].cls : null;
      if (!b.urgent && b.s < (left <= 4 && level.bargain < 1 ? 0.01 : level.bargain)) continue;
      const hurry = cls === 'civilian' && b.c.queue[0] === b.opt.id && b.c.stored[b.opt.id] > 0 && level.upgrades;
      if (cls === 'civilian' && cityRoom <= 0 && !hurry) continue;
      if (cls && cls !== 'civilian' && !b.urgent && boughtArmy >= armyShort) continue;
      spentBuy.set(b.c.id, b.opt.id);
      gold -= b.opt.buy;
      if (cls === 'civilian') { if (!hurry) cityRoom--; } else if (cls) boughtArmy++;
    }
    armyShort -= boughtArmy;

    for (const c of cities) {
      const order = {};
      const buy = spentBuy.get(c.id) || null;
      if (buy) order.buy = buy;
      const options = lists.get(c.id).filter(x => x.opt.id !== buy || UNITS[buy]);
      const current = c.queue[0] || null;
      const now = current && options.find(x => x.opt.id === current);
      const top = best(options, x => {
        const cls = x.opt.kind === 'unit' ? UNITS[x.opt.id].cls : null;
        if (x.opt.id !== current) {
          if (cls === 'civilian' && cityRoom <= 0) return null;
          if (cls && cls !== 'civilian' && cls !== 'recon' && armyShort <= 0 && x.v > 0.9 && x.v < 8) return 0.3;
          if (x.opt.kind === 'wonder' && inWork.has(x.opt.id)) return null;
        }
        return x.v;
      });
      // Switching is for emergencies, the World's Fair, or when the old order makes no sense any more.
      let pick = current;
      const nowWorth = now ? now.v : 0;
      const settlerOk = current === 'settler' && openSite && !threats.get(c.id).near.length;
      if (top && (!now || (!settlerOk && nowWorth < 0.1) || (top.s >= 8 && nowWorth < 8 && current !== FAIR))) pick = top.x.opt.id;
      if (pick && pick !== current) {
        const cls = UNITS[pick] ? UNITS[pick].cls : null;
        if (cls === 'civilian') cityRoom--; else if (cls && cls !== 'recon') armyShort--;
        inWork.add(pick);
      }
      const queue = pick ? [pick] : [];
      // A second item, so production is not idle when the first one finishes with some left over.
      const next = best(options, x => x.opt.id !== pick && x.opt.kind !== 'wonder' && x.opt.id !== 'settler' ? x.v : null);
      if (next) queue.push(next.x.opt.id);
      if (queue.length !== c.queue.length || queue.some((x, i) => x !== c.queue[i])) order.queue = queue;

      const y = yields.get(c.id);
      let focus = 'balanced';
      if (pick === FAIR) focus = 'production';
      else if (income.g < 0 && me.gold < 25 && c.id === (best(cities, x => yields.get(x.id).base.g) || {}).x.id) focus = 'gold';
      else if (left <= 12 && WONDERS[pick]) focus = 'production';
      else if ((styleId === 'science' || (raceForFair && !has.has(WONDERS[FAIR].tech))) && c.pop >= 5 && y.surplus > 2) focus = 'science';
      else if (styleId === 'war' && c.pop >= 4 && y.surplus > 2 && armyShort > 0) focus = 'production';
      if (focus !== c.focus && (level.noise < 0.5 || focus === 'production')) order.focus = focus;
      if (Object.keys(order).length) orders.cities[c.id] = order;
    }
    return orders;
  }

  FT.ai = { plan, LEVELS: Object.keys(LEVELS), STYLES: Object.keys(STYLES) };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
