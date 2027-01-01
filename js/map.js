// Map generation. Everything is painted in pairs (tile + its mirror), so the map is symmetric by construction.
// A map that misses any guarantee is thrown away and the next derived seed is tried.
// attempt() makes the map of the short game, attemptLong() the far bigger one of the long game.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const { DATA, hex } = FT;
  const { col, row, dist, within, neighbors, mirror } = hex;
  let W, H, N, HALF, TERRAIN, RESOURCES, HUTS, CENTERS;   // of the live mode
  function refresh() {
    ({ W, H, TERRAIN, RESOURCES, HUTS } = DATA);
    N = hex.N; HALF = N / 2;
    CENTERS = [];
    for (let i = 0; i < N; i++) CENTERS.push(hex.center(i));
  }
  refresh();
  FT.onMode(refresh);

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const edge = i => Math.min(col(i), W - 1 - col(i), row(i), H - 1 - row(i));

  // Smooth value noise per tile, the same on a tile and its mirror. `size` = blob size in hex units.
  function noise(rand, size) {
    const gw = Math.floor(W * 1.8 / size) + 3, gh = Math.floor(H * 1.5 / size) + 3;
    const grid = [];
    for (let k = 0; k < gw * gh; k++) grid.push(rand());
    const ox = rand(), oy = rand();
    const smooth = t => t * t * (3 - 2 * t);
    const raw = CENTERS.map(({ x, y }) => {
      const gx = x / size + ox, gy = y / size + oy;
      const x0 = Math.floor(gx), y0 = Math.floor(gy);
      const fx = smooth(gx - x0), fy = smooth(gy - y0);
      const k = y0 * gw + x0;
      return (grid[k] * (1 - fx) + grid[k + 1] * fx) * (1 - fy) + (grid[k + gw] * (1 - fx) + grid[k + gw + 1] * fx) * fy;
    });
    return raw.map((v, i) => (v + raw[mirror(i)]) / 2);
  }

  // Steps from `from` (one tile or a list) to every tile through tiles where ok(i); -1 = not reachable.
  function flood(from, ok) {
    const d = new Array(N).fill(-1), todo = [].concat(from);
    for (const i of todo) d[i] = 0;
    for (let k = 0; k < todo.length; k++) {
      for (const j of neighbors(todo[k])) if (d[j] < 0 && ok(j)) { d[j] = d[todo[k]] + 1; todo.push(j); }
    }
    return d;
  }

  function regions(ok) {
    const seen = new Array(N).fill(false), out = [];
    for (let i = 0; i < N; i++) {
      if (seen[i] || !ok(i)) continue;
      const d = flood(i, ok), tiles = [];
      for (let j = 0; j < N; j++) if (d[j] >= 0) { seen[j] = true; tiles.push(j); }
      out.push(tiles);
    }
    return out;
  }

  // No single tile can cut the starts off from each other, and there is a second way that stays
  // at least 2 tiles away from the shortest one, except close to the two starts.
  function hasTwoRoutes(a, b, walk) {
    const d = flood(b, walk);
    const blocked = new Array(N).fill(false);
    for (let i = a; i !== b;) {
      i = neighbors(i).find(j => d[j] === d[i] - 1);
      const cut = i;
      if (i !== b && flood(a, j => walk(j) && j !== cut)[b] < 0) return false;
      for (const j of within(i, 1)) if (dist(j, a) > 2 && dist(j, b) > 2) blocked[j] = true;
    }
    return flood(a, i => walk(i) && !blocked[i])[b] >= 0;
  }

  // What both generators paint on: an empty map and the small tools for it, all with the same random stream.
  function board(rand) {
    const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
    const pick = list => list[Math.floor(rand() * list.length)];
    const shuffle = list => {
      for (let k = list.length - 1; k > 0; k--) {
        const m = Math.floor(rand() * (k + 1));
        [list[k], list[m]] = [list[m], list[k]];
      }
      return list;
    };
    const tiles = [];
    for (let i = 0; i < N; i++) tiles.push({ t: 'grass', f: null, r: null, hut: null, owner: null });
    const paint = (i, key, value) => { tiles[i][key] = value; tiles[mirror(i)][key] = value; };
    const is = t => i => tiles[i].t === t;
    const count = (list, test) => list.reduce((n, i) => n + (test(i) ? 1 : 0), 0);
    const half = [], all = [];
    for (let i = 0; i < N; i++) { all.push(i); if (i < HALF) half.push(i); }
    // Highest score first; the index settles ties so every browser sorts alike.
    const ranked = (list, score) => list.map(i => [score(i), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(e => e[1]);
    return { int, pick, shuffle, tiles, paint, is, count, half, all, ranked };
  }

  function attempt(rand) {
    const { int, pick, shuffle, tiles, paint, is, count, half, all, ranked } = board(rand);
    const water = is('water'), mountain = is('mountain');
    const land = i => !water(i);
    const walk = i => !TERRAIN[tiles[i].t].impassable;

    // --- Coast and lakes
    const big = noise(rand, 7), mid = noise(rand, 3.2);
    const lakePairs = int(1, 3);
    const seaPairs = Math.round(N * (0.245 + rand() * 0.045) / 2) - lakePairs;
    const falloff = [0.46, 0.2, 0.06];
    const height = i => big[i] + mid[i] * 0.55 - (falloff[edge(i)] || 0);
    for (const i of ranked(half, i => -height(i)).slice(0, seaPairs)) paint(i, 't', 'water');
    for (const region of regions(water)) if (region.length < 3 && region.every(i => edge(i) > 0)) for (const i of region) paint(i, 't', 'grass');
    const inland = all.filter(i => land(i) && edge(i) >= 3 && neighbors(i).every(land));
    if (!inland.length) return null;
    const lake = [pick(inland)];
    while (lake.length < lakePairs) lake.push(pick(neighbors(pick(lake)).filter(j => !lake.includes(j))));
    for (const i of lake) paint(i, 't', 'water');
    const mainland = regions(land).sort((a, b) => b.length - a.length || a[0] - b[0]);
    for (const island of mainland.slice(1)) for (const i of island) paint(i, 't', 'water');

    // --- Starts: near water, room around
    const spots = all.filter(i => {
      const d = dist(i, mirror(i)), wet = count(within(i, 2), water);
      return land(i) && edge(i) >= 2 && row(i) >= 3 && row(i) <= H - 4 && d >= 11 && d <= 13 && wet >= 2 && wet <= 6 && count(neighbors(i), land) >= 4;
    });
    if (!spots.length) return null;
    const start = pick(spots), other = mirror(start);
    const home = within(start, 2).filter(i => i !== start);
    const fromStart = i => Math.min(dist(i, start), dist(i, other));

    // --- Mountain chains. The first one begins at the edge of the home area and runs away from it.
    const peaks = new Array(N).fill(-1);
    const chain = (id, first, dir, length) => {
      let i = first;
      for (let k = 0; k < length; k++) {
        peaks[i] = peaks[mirror(i)] = id;
        paint(i, 't', 'mountain');
        const next = [dir, (dir + pick([1, 5])) % 6, (dir + 1) % 6, (dir + 5) % 6].map(d => [neighbors(i)[d], d])
          .find(([j]) => land(j) && !mountain(j) && neighbors(j).length === 6 && fromStart(j) >= 2 &&
            neighbors(j).every(n => peaks[n] < 0 || peaks[n] === id));
        if (!next) return;
        i = next[0];
        if (rand() < 0.6) dir = next[1];
      }
    };
    const inner = i => land(i) && neighbors(i).length === 6;
    const gate = home.filter(i => dist(i, start) === 2 && inner(i));
    if (!gate.length) return null;
    const first = pick(gate);
    const away = ranked([0, 1, 2, 3, 4, 5], d => dist(neighbors(first)[d], start) + rand());
    chain(0, first, away[0], int(3, 5));
    const mountainPairs = int(12, 14);
    for (let id = 1; id < 12 && count(half, mountain) < mountainPairs - 1; id++) {
      const free = half.filter(i => inner(i) && fromStart(i) > 3 && within(i, 2).every(j => !mountain(j)));
      if (free.length) chain(id, pick(free), int(0, 5), Math.min(int(3, 6), mountainPairs - count(half, mountain)));
    }
    // Pockets nobody can walk into become part of the ridge.
    const walkable = regions(walk).sort((a, b) => b.length - a.length || a[0] - b[0]);
    for (const pocket of walkable.slice(1)) {
      if (pocket.length > 3) return null;
      for (const i of pocket) paint(i, 't', 'mountain');
    }
    const peaksHome = count(home, mountain);
    if (!walk(start) || peaksHome < 2 || peaksHome > 3) return null;

    // --- Climate
    const wetness = noise(rand, 5), cold = noise(rand, 4), rough = noise(rand, 2.4), woods = noise(rand, 3);
    const ground = half.filter(walk);
    const byWetness = ranked(ground, i => wetness[i]), green = ground.length * (0.45 + rand() * 0.2);
    byWetness.forEach((i, k) => {
      const pole = Math.min(row(i), H - 1 - row(i));
      if (fromStart(i) > 1 && pole + (cold[i] - 0.5) * 3 < 1.6) paint(i, 't', 'tundra');
      else paint(i, 't', k < green ? 'grass' : 'plains');
    });
    for (let k = int(1, 2); k > 0; k--) {
      const dry = i => (is('grass')(i) || is('plains')(i)) && fromStart(i) > 3;
      const options = ranked(half.filter(i => dry(i) && row(i) >= 4), i => -wetness[i]).slice(0, 8);
      if (!options.length) break;
      const patch = [pick(options)];
      for (let size = int(4, 7); patch.length < size;) {
        const rim = all.filter(i => dry(i) && !patch.includes(i) && neighbors(i).some(j => patch.includes(j)));
        if (!rim.length) break;
        patch.push(ranked(rim, i => count(neighbors(i), j => patch.includes(j)) * 0.15 - wetness[i])[0]);
      }
      for (const i of patch) paint(i, 't', 'desert');
    }

    // --- Hills lean on the mountains, forests grow in patches. The home area gets its own fixed share.
    const bare = i => walk(i) && !tiles[i].f && i !== start && i !== other;
    const hilly = i => rough[i] + Math.min(2, count(neighbors(i), mountain)) * 0.13;
    const grow = (feature, pairs, score, ok) => {
      for (const i of ranked(home.filter(ok), score).slice(0, int(2, 3))) paint(i, 'f', feature);
      const missing = pairs - count(half, i => tiles[i].f === feature);
      for (const i of ranked(half.filter(i => ok(i) && fromStart(i) > 2), score).slice(0, missing)) paint(i, 'f', feature);
    };
    grow('hills', int(20, 23), hilly, bare);
    grow('forest', int(23, 26), i => woods[i], i => bare(i) && !is('desert')(i));
    const meadow = home.filter(i => bare(i));
    for (const i of ranked(meadow, i => wetness[i]).slice(0, 4)) paint(i, 't', 'grass');

    // --- Resources: two at home first, then a fixed mix over the rest of the map
    const workable = i => !TERRAIN[tiles[i].t].unworkable;
    const flatOnly = { wheat: true, cattle: true, horses: true };
    const taken = i => tiles[i].r !== null;
    const fits = (r, i) => RESOURCES[r].on.includes(tiles[i].t) && !(flatOnly[r] && tiles[i].f) && i !== start && i !== other &&
      (land(i) || neighbors(i).some(land)) && within(i, 1).every(j => !taken(j)) && dist(i, mirror(i)) > 1;
    const place = (r, area) => {
      const options = area.filter(i => fits(r, i));
      if (options.length) paint(pick(options), 'r', r);
      return options.length > 0;
    };
    const food = shuffle(['wheat', 'cattle', 'fish']);
    if (!food.some(r => place(r, home))) return null;
    if (!shuffle(['horses', 'iron', 'stone', 'gems']).some(r => place(r, home))) return null;
    const wild = half.filter(i => fromStart(i) > 2);
    const resourcePairs = Math.round(count(half, workable) / 8);
    const mix = ['iron', 'horses', 'goldore', 'wheat', 'fish', 'stone', 'cattle', 'gems'];
    for (let k = 0; k < 40 && count(half, taken) < resourcePairs; k++) place(mix[k % mix.length], wild);

    // --- Huts: three different kinds, spread out
    for (const id of shuffle(Object.keys(HUTS)).slice(0, 3)) {
      const options = half.filter(i => walk(i) && !taken(i) && fromStart(i) >= 3 && dist(i, mirror(i)) > 2 &&
        within(i, 3).every(j => tiles[j].hut === null));
      if (!options.length) return null;
      paint(pick(options), 'hut', id);
    }

    return good() ? { tiles, starts: [start, other] } : null;

    function good() {
      const share = test => count(all, test) * 100 / N;
      const between = (v, lo, hi) => v >= lo && v <= hi;
      if (!between(share(water), 22, 30) || !between(share(mountain), 7, 10)) return false;
      if (count(all, i => water(i) && edge(i) < 2) < count(all, water) * 0.65) return false;
      if (!between(share(i => tiles[i].f === 'hills'), 12, 16) || !between(share(i => tiles[i].f === 'forest'), 14, 18)) return false;
      if (!between(count(all, workable) / count(all, taken), 7, 9)) return false;
      if (count(home, i => is('grass')(i) && !tiles[i].f) < 3 || count(home, water) < 2 || count(neighbors(start), walk) < 4) return false;
      if (count(home, i => tiles[i].f === 'hills') < 2 || count(home, i => tiles[i].f === 'forest') < 2) return false;
      if (!between(share(is('tundra')), 5, 18) || share(is('desert')) < 2) return false;
      const dots = count(all, i => mountain(i) && !neighbors(i).some(mountain));
      if (dots > count(all, mountain) * 0.25) return false;
      if (all.some(i => is('desert')(i) && !neighbors(i).some(is('desert')))) return false;
      if (regions(walk).length !== 1 || !between(flood(start, walk)[other], 11, 14)) return false;
      return hasTwoRoutes(start, other, walk) && hasCityRoom();
    }

    // Three more places for cities near home that can all be used together.
    function hasCityRoom() {
      const near = within(start, 5).filter(i => walk(i) && dist(i, start) >= DATA.CITY.minDistance && fertile(i));
      const apart = (a, b) => dist(a, b) >= DATA.CITY.minDistance;
      return near.some(a => near.some(b => b > a && apart(a, b) && near.some(c => c > b && apart(a, c) && apart(b, c))));
    }
    function fertile(i) {
      let f = 0, sum = 0;
      for (const j of neighbors(i)) {
        const t = tiles[j];
        for (const y of [TERRAIN[t.t].y, t.f && DATA.FEATURES[t.f].y, t.r && RESOURCES[t.r].y]) {
          if (y) { f += y.f; sum += y.f + y.p + y.g + y.s; }
        }
      }
      return f >= 5 && sum >= 10 && count(neighbors(i), walk) >= 3;
    }
  }

  // ---------- The long game ----------

  // Shapes of the big landmass, drawn round the middle of the map in hex units (x about -29..29, y about -16..16).
  // land and sea = [x, y, radius], x and y jittered; every blob also counts turned by 180 degrees.
  const SHAPES = [
    { name: 'continent', land: [[0, 0, 14], [12, -3, 12], [15, 7, 7], [8, -11, 5]], sea: [[19, 13, 6], [2, 15, 6], [26, -4, 4]] },
    { name: 'gulfs',     land: [[2, 0, 10], [14, -6, 10], [15, 5, 9], [-6, -9, 7]], sea: [[4, -11, 5], [3, -6, 4], [24, 14, 6]] },
    { name: 'twins',     land: [[0, 0, 8], [14, -2, 12], [17, 7, 7], [16, -10, 6]], sea: [[1, 13, 8], [3, -13, 7], [27, 3, 4]] },
    { name: 'claws',     land: [[0, 0, 10], [10, -7, 9], [20, -6, 8], [12, 5, 8]], sea: [[16, 0.5, 4], [25, 2, 5], [4, 14, 6]] },
  ];

  // How many ways from a to b that share no tile (shortest first, so maybe one too few), at most `max`.
  function routes(a, b, walk, max) {
    const used = new Array(N).fill(false);
    let n = 0;
    for (; n < max; n++) {
      const d = flood(b, i => walk(i) && !used[i]);
      if (d[a] < 0) break;
      for (let i = a; ;) {
        i = neighbors(i).find(j => d[j] === d[i] - 1);
        if (i === b) break;
        used[i] = true;
      }
    }
    return n;
  }

  function attemptLong(rand, shape) {
    const { FEATURES, CITY, CITY_STATE, BARBARIANS } = DATA;
    const { int, pick, shuffle, tiles, paint, is, count, half, all, ranked } = board(rand);
    const chance = p => rand() < p;
    const mountain = is('mountain');
    const sea = i => tiles[i].t === 'water' || tiles[i].t === 'ocean';
    const land = i => !sea(i);
    const has = f => i => tiles[i].f === f;
    const natural = i => tiles[i].f !== null && !!FEATURES[tiles[i].f].natural;
    const walk = i => !TERRAIN[tiles[i].t].impassable && !(tiles[i].f && FEATURES[tiles[i].f].impassable);
    const near = (i, radius, test) => within(i, radius).some(test);
    const bySize = (a, b) => b.length - a.length || a[0] - b[0];
    const lat = i => Math.abs(row(i) * 2 - (H - 1)) / (H - 1);   // 0 = equator, 1 = pole
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    // --- The big landmass
    const flip = chance(0.5) ? -1 : 1;
    const jitter = list => list.map(([x, y, r]) => [x + (x ? rand() * 5 - 2.5 : 0), (y + (y ? rand() * 4 - 2 : 0)) * flip, r * (0.9 + rand() * 0.2)]);
    // Places for islands: a big one east and west, and one or two in the corners or in the gulfs north and south.
    const isles = [{ x: 21.5 + rand() * 3.5, y: (rand() * 14 - 7), size: int(12, 18) }];
    for (const [x, y] of shuffle([[22, 11], [22, -11], [7, 12], [7, -12]]).slice(0, int(1, 2))) {
      if (Math.abs(y - isles[0].y) > 8 || x < 15) isles.push({ x: x + rand() * 5 - 2.5, y: y - (y > 0 ? 1 : -1) * rand() * 2.5, size: int(7, 12) });
    }
    const lands = jitter(shape.land), seas = jitter(shape.sea).concat(isles.map(o => [o.x, o.y, o.size > 11 ? 8 : 6.5]));
    const cx = (CENTERS[0].x + CENTERS[N - 1].x) / 2, cy = (CENTERS[0].y + CENTERS[N - 1].y) / 2;
    const blob = (list, x, y) => {
      let best = -9;
      for (const [bx, by, r] of list) for (const s of [1, -1]) {
        const dx = x - bx * s, dy = y - by * s;
        best = Math.max(best, 1 - Math.sqrt(dx * dx + dy * dy) / r);
      }
      return best;
    };
    const n1 = noise(rand, 8), n2 = noise(rand, 4), n3 = noise(rand, 2.2);
    const falloff = [9, 0.35, 0.1];
    const height = CENTERS.map(({ x, y }, i) => Math.min(0.55, blob(lands, x - cx, y - cy)) - Math.max(0, blob(seas, x - cx, y - cy)) * 1.3 +
      (n1[i] - 0.5) * 0.9 + (n2[i] - 0.5) * 0.65 + (n3[i] - 0.5) * 0.35 - (falloff[edge(i)] || 0));
    const landPairs = Math.round(N * (0.42 + rand() * 0.05) / 2);
    for (const i of ranked(half, i => -height[i]).slice(0, HALF - landPairs)) paint(i, 't', 'water');
    // No inlets one tile wide, no threads of land.
    for (let k = 0; k < 2; k++) {
      for (const i of half) {
        if (!edge(i)) continue;
        const wet = count(neighbors(i), sea);
        if (sea(i) && wet <= 1) paint(i, 't', 'grass');
        else if (land(i) && wet >= 5) paint(i, 't', 'water');
      }
    }
    const fillLakes = () => {
      for (const lake of regions(sea)) if (!lake.some(i => !edge(i)) && lake.length < 3) for (const i of lake) paint(i, 't', 'grass');
    };
    fillLakes();
    const lands0 = regions(land).sort(bySize);
    for (const islet of lands0.slice(1)) if (islet.length < 5) for (const i of islet) paint(i, 't', 'water');
    const main = new Array(N).fill(false);
    for (const i of lands0[0]) main[i] = true;
    if (!main[mirror(lands0[0][0])] || lands0[0].length < 270) return null;
    const mainland = i => main[i];
    const inland = regions(sea).filter(r => !r.some(i => !edge(i)));
    if (inland.some(r => r.length > 14)) return null;
    // A lake or two far from the sea.
    for (let k = inland.length ? int(0, 1) : int(1, 2); k > 0; k--) {
      const dry = half.filter(i => mainland(i) && dist(i, mirror(i)) > 4 && within(i, 2).every(land));
      if (!dry.length) break;
      const lake = [pick(dry)];
      for (let size = int(3, 5); lake.length < size;) {
        const rim = all.filter(i => land(i) && !lake.includes(i) && neighbors(i).some(j => lake.includes(j)) && within(i, 1).every(j => land(j) || lake.includes(j)));
        if (!rim.length) break;
        lake.push(ranked(rim, i => count(neighbors(i), j => lake.includes(j)) * 0.3 + rand())[0]);
      }
      if (lake.length >= 3) for (const i of lake) { paint(i, 't', 'water'); main[i] = main[mirror(i)] = false; }
    }

    // --- Islands: what the noise left over, and more until there are enough
    const islandsNow = () => regions(land).filter(r => !main[r[0]]).sort(bySize);
    const settle = (spot, size, gap) => {                  // grows one pair of islands out of the sea, `gap` steps from all land
      const shore = flood(all.filter(land), sea);
      const free = all.filter(i => shore[i] > gap && edge(i) >= 2);
      if (!free.length) return false;
      const off = i => { const x = CENTERS[i].x - cx - spot.x, y = CENTERS[i].y - cy - spot.y; return x * x + y * y; };
      const first = spot ? ranked(free, i => -off(i))[0] : pick(free), island = [first], dir = { x: rand() - 0.5, y: rand() - 0.5 };
      while (island.length < size) {
        const rim = [];
        for (const a of island) for (const j of neighbors(a)) {
          if (!rim.includes(j) && !island.includes(j) && shore[j] >= gap && edge(j) >= 1 && within(j, 2).every(m => !island.includes(mirror(m)))) rim.push(j);
        }
        if (!rim.length) break;
        const along = i => Math.abs((CENTERS[i].x - CENTERS[first].x) * dir.y - (CENTERS[i].y - CENTERS[first].y) * dir.x);
        island.push(ranked(rim, i => count(neighbors(i), j => island.includes(j)) * 0.25 - along(i) * 0.5 - dist(i, first) * 0.1 + rand() * 0.5)[0]);
      }
      if (island.length < 7) return false;
      for (const i of island) paint(i, 't', 'grass');
      return true;
    };
    // The first pair lies close to the coast, the others further out if there is space: a reason to cross the ocean.
    isles.forEach((spot, k) => (k && settle(spot, spot.size, 4)) || settle(spot, spot.size, 3));
    for (let k = int(0, 2); k > 0; k--) settle(null, int(7, 9), 4);
    fillLakes();
    const islands = islandsNow();
    const beaches = count(all, i => main[i] && neighbors(i).some(sea)) / count(all, mainland);
    if (islands.length < 4 || beaches < 0.28) return null; // a plain blob is no interesting continent
    const open = flood(all.filter(i => !edge(i)), sea);   // >= 0: the one sea that all ships share

    // --- Starts: on the same landmass, close to the sea, with a lot of own land
    const legs = new Map();
    const spots = half.filter(i => {
      const o = mirror(i), wet = count(within(i, 2), sea);
      if (!main[i] || edge(i) < 2 || lat(i) > 0.68 || dist(i, o) < 12 || wet < 2 || wet > 7 || count(neighbors(i), land) < 4 || !near(i, 2, j => open[j] >= 0)) return false;
      const d = flood(i, land);
      if (d[o] < 14 || d[o] > 19) return false;
      const back = flood(o, land);
      legs.set(i, count(all, j => d[j] >= 0 && d[j] <= 9 && d[j] < back[j]));
      return true;
    });
    if (!spots.length) return null;
    const start = pick(ranked(spots, i => legs.get(i)).slice(0, Math.max(1, Math.ceil(spots.length / 3)))), other = mirror(start);
    const home = within(start, 2).filter(i => i !== start);
    const fromStart = i => Math.min(dist(i, start), dist(i, other));

    // --- Mountain ranges: long, gently bent, never touching each other, so there is always a pass between them
    const range = new Array(N).fill(-1);
    const chain = (id, first, dir, length, gap) => {
      const fits = i => land(i) && range[i] < 0 && edge(i) >= 1 && fromStart(i) >= gap && within(i, 2).every(j => range[j] < 0 || range[j] === id);
      const line = [];
      for (let i = first; line.length < length && fits(i);) {
        line.push(i);
        const ways = shuffle([dir, dir, (dir + 1) % 6, (dir + 5) % 6]).filter(d => {
          const j = neighbors(i).length === 6 ? neighbors(i)[d] : -1;
          return j >= 0 && fits(j) && !line.includes(j) && count(neighbors(j), sea) < 3;
        });
        if (!ways.length) break;
        i = neighbors(i)[ways[0]];
      }
      if (line.length < 3) return false;
      // Here and there the range is two peaks wide.
      for (const i of line.slice(1, -1)) {
        const side = neighbors(i).filter(j => !line.includes(j) && fits(j) && count(neighbors(j), m => line.includes(m)) === 2 && count(neighbors(j), sea) < 2);
        if (side.length && chance(0.3)) line.push(pick(side));
      }
      for (const i of line) { range[i] = range[mirror(i)] = id; paint(i, 't', 'mountain'); }
      return true;
    };
    const deep = flood(all.filter(sea), land);            // steps from the sea
    const gate = all.filter(i => dist(i, start) === 3 && land(i) && deep[i] >= 2);
    if (!gate.length) return null;
    const raise = () => {                                 // tried again if the ranges block too much
      range.fill(-1);
      for (const i of all) if (mountain(i)) tiles[i].t = 'grass';
      // One near each home, at the edge of the land the first city works.
      const first = pick(gate);
      const outward = ranked([0, 1, 2, 3, 4, 5], d => dist(neighbors(first)[d], start) + rand() * 1.5)[0];
      if (!chain(0, first, outward, int(4, 6), 2)) return false;
      // Sometimes a spine right through the middle of the world.
      const middle = H / 2 * W - W / 2;
      if (chance(0.45) && land(middle)) chain(1, middle, pick([1, 2, 3]), int(3, 5), 4);
      const peaks = Math.round(count(half, land) * (0.1 + rand() * 0.02));
      for (let id = 2; id < 30 && count(half, mountain) < peaks - 2; id++) {
        const free = ranked(half.filter(i => main[i] && deep[i] >= 2 && fromStart(i) > 3 && within(i, 2).every(j => range[j] < 0)), i => Math.min(deep[i], 4) * 0.25 + rand());
        if (free.length) chain(id, free[0], int(0, 5), Math.min(int(4, 9), peaks - count(half, mountain) + 1), 4);
      }
      for (const pocket of regions(walk)) {                 // places nobody can walk to join the range round them
        if (!pocket.some(i => mountain(i) || neighbors(i).some(mountain)) || pocket.length > 2 || !main[pocket[0]]) continue;
        for (const i of pocket) paint(i, 't', 'mountain');
      }
      const chains = regions(mountain);
      if (chains.length < 4 || !chains.some(c => c.length >= 5)) return false;
      // The homes are a real march apart, and armies can choose between three ways that share no tile.
      const march = walk(start) ? flood(start, walk) : [];
      return march[other] >= 14 && march[other] <= 20 && !all.some(i => main[i] && walk(i) && march[i] < 0) && routes(start, other, walk, 3) >= 3;
    };
    let crossed = false;
    for (let tries = 0; tries < 6 && !crossed; tries++) crossed = raise();
    if (!crossed) return null;

    // --- Deep sea: everything away from the coast. One shelf of shallow water leads to the nearest islands, for the time
    // before ships can cross the ocean.
    const shelf = noise(rand, 3), shore = flood(all.filter(land), sea);
    const shallow = i => shore[i] === 1 || open[i] < 0 || (shore[i] === 2 && shelf[i] > 0.6 && within(i, 2).every(j => sea(j) || main[j]));
    const fromMain = flood(all.filter(mainland), sea);
    const gapTo = r => r.reduce((m, i) => Math.min(m, ...neighbors(i).map(j => sea(j) && fromMain[j] > 0 ? fromMain[j] : 99)), 99);
    const closest = ranked(islands.map((_, k) => k), k => -gapTo(islands[k]))[0];
    const fromIsle = flood(islands[closest], sea), width = gapTo(islands[closest]) + 1;
    const ford = i => fromMain[i] > 0 && fromIsle[i] > 0 && fromMain[i] + fromIsle[i] === width;
    const deeps = all.filter(i => sea(i) && !shallow(i) && !ford(i) && !ford(mirror(i)));
    for (const i of deeps) tiles[i].t = 'ocean';
    for (const hole of regions(is('ocean'))) if (hole.length < 4) for (const i of hole) paint(i, 't', 'water');

    // --- Climate: cold at the poles, wet at the equator, dry in between
    const wetness = noise(rand, 6), cold = noise(rand, 4.5), rough = noise(rand, 2.6), woods = noise(rand, 3.2);
    const chill = i => lat(i) + (cold[i] - 0.5) * 0.4;
    const ground = half.filter(walk);
    for (const i of ground) {
      const c = chill(i);
      if (c > (main[i] ? 0.84 : 0.9) && fromStart(i) > 2) paint(i, 't', 'snow');
      else if (c > 0.69 && fromStart(i) > 1) paint(i, 't', 'tundra');
    }
    const temperate = i => is('grass')(i) || is('plains')(i);
    const mild = ranked(ground.filter(temperate), i => wetness[i]), green = mild.length * (0.5 + rand() * 0.15);
    mild.forEach((i, k) => paint(i, 't', k < green ? 'grass' : 'plains'));
    const patch = (size, seedsOk, ok, score) => {         // a blob grown from one of the best places
      const options = ranked(half.filter(seedsOk), score).slice(0, 6);
      if (!options.length) return [];
      const out = [pick(options)];
      while (out.length < size) {
        const rim = [];
        for (const a of out) for (const j of neighbors(a)) if (ok(j) && !out.includes(j) && !out.includes(mirror(j)) && !rim.includes(j)) rim.push(j);
        if (!rim.length) break;
        out.push(ranked(rim, i => count(neighbors(i), j => out.includes(j)) * 0.15 + score(i))[0]);
      }
      return out;
    };
    const dry = i => temperate(i) && fromStart(i) > 3 && lat(i) > 0.12 && lat(i) < 0.68;
    for (let k = int(2, 3); k > 0; k--) {
      const sand = patch(int(5, 10), i => dry(i) && main[i] && neighbors(i).filter(dry).length >= 4, dry, i => -wetness[i]);
      if (sand.length >= 4) for (const i of sand) paint(i, 't', 'desert');
    }

    // --- Features. The home area gets its own fixed share of hills and woods.
    const bare = i => walk(i) && !tiles[i].f && i !== start && i !== other;
    const walkable = ground.length;
    const grow = (feature, pairs, score, ok) => {
      const missing = pairs - count(half, has(feature));
      for (const i of ranked(half.filter(i => ok(i) && fromStart(i) > 2), score).slice(0, Math.max(0, missing))) paint(i, 'f', feature);
    };
    const hilly = i => rough[i] + Math.min(3, count(neighbors(i), mountain)) * 0.12;
    const bush = i => woods[i] + wetness[i] * 0.3;
    for (const i of ranked(home.filter(bare), hilly).slice(0, int(3, 4))) paint(i, 'f', 'hills');
    for (const i of ranked(home.filter(bare), bush).slice(0, int(3, 4))) paint(i, 'f', 'forest');
    grow('hills', Math.round(walkable * (0.2 + rand() * 0.04)), hilly, bare);
    // Jungle round the equator, over plains; woods further out.
    const steamy = i => bare(i) && temperate(i) && lat(i) < 0.4;
    grow('jungle', Math.round(Math.min(count(half, steamy) * 0.55, walkable * 0.09)), i => wetness[i] + woods[i] * 0.5 - lat(i) * 0.5, steamy);
    for (const i of half) if (has('jungle')(i)) paint(i, 't', 'plains');
    for (let k = int(2, 3); k > 0; k--) {
      const bog = i => bare(i) && is('grass')(i) && lat(i) < 0.62 && fromStart(i) > 2;
      for (const i of patch(int(2, 4), i => bog(i) && near(i, 1, sea), bog, i => wetness[i] - Math.min(deep[i], 4) * 0.1)) paint(i, 'f', 'marsh');
    }
    grow('forest', Math.round(walkable * (0.16 + rand() * 0.03)), i => bush(i) + Math.min(lat(i), 0.6) * 0.3, i => bare(i) && (temperate(i) || is('tundra')(i)));
    for (let k = int(1, 2); k > 0; k--) {
      const pool = half.filter(i => bare(i) && is('desert')(i) && count(neighbors(i), is('desert')) >= 4 && within(i, 3).every(j => !has('oasis')(j)));
      if (pool.length) paint(pick(pool), 'f', 'oasis');
    }
    for (const i of ranked(home.filter(bare), i => wetness[i]).slice(0, 5)) paint(i, 't', 'grass');
    for (let k = int(3, 4); k > 0; k--) {
      const warm = i => is('water')(i) && !tiles[i].f && open[i] >= 0 && lat(i) < 0.7 && near(i, 1, land);
      for (const i of patch(int(1, 3), i => warm(i) && within(i, 2).every(j => !has('reef')(j)), warm, i => shelf[i])) paint(i, 'f', 'reef');
    }

    // --- Natural wonders: one pair of each, prizes far from home
    const zones = flood(start, walk);
    const split = i => {                                  // would a tile nobody can enter cut the land here?
      const rim = neighbors(i).filter(walk), d = flood(rim[0], j => walk(j) && j !== i && j !== mirror(i));
      return rim.some(j => d[j] < 0);
    };
    const wonderSpot = i => bare(i) && fromStart(i) >= 5 && dist(i, mirror(i)) > 3 && within(i, 4).every(j => !natural(j)) && neighbors(i).length === 6;
    const scenic = {
      volcano: i => temperate(i) && count(neighbors(i), walk) >= 2 && !split(i) ? count(neighbors(i), mountain) * 0.3 + (main[i] ? 0 : 0.5) + rand() : -1,
      geyser: i => FEATURES.geyser.on.includes(tiles[i].t) ? lat(i) * 0.6 + count(neighbors(i), has('hills')) * 0.1 + rand() : -1,
      monolith: i => is('desert')(i) ? 1 + rand() : is('plains')(i) ? rand() * 0.9 : -1,
    };
    for (const id of Object.keys(scenic)) {
      const options = half.filter(wonderSpot), score = new Map(options.map(i => [i, scenic[id](i)]));
      const best = ranked(options, i => score.get(i))[0];
      if (best === undefined || score.get(best) < 0) return null;
      paint(best, 'f', id);
    }

    // --- Room: the places where a player could put the next cities. City-states only get land beyond those.
    const apart = (i, list, d) => list.every(j => dist(i, j) >= d && dist(mirror(i), j) >= d);
    const worth = i => {
      let f = 0, p = 0, rest = 0;
      for (const j of within(i, 2)) {
        const t = tiles[j];
        for (const y of [TERRAIN[t.t].y, t.f && FEATURES[t.f].y, t.r && RESOURCES[t.r].y]) if (y) { f += y.f; p += y.p; rest += y.g + y.s + y.c; }
      }
      return f >= 16 && p >= 4 ? f + p * 1.5 + rest * 0.7 : 0;
    };
    const buildable = i => walk(i) && !natural(i) && !has('oasis')(i) && count(neighbors(i), walk) >= 3 && worth(i) > 0;
    const away = flood(other, walk), plan = [];
    const mine = ranked(all.filter(i => zones[i] >= CITY.minDistance && zones[i] < away[i] && buildable(i)), i => worth(i) * 0.25 - zones[i] * 2.2);
    for (const i of mine) if (plan.length < 6 && dist(i, mirror(i)) >= CITY.minDistance && apart(i, plan.concat(start), CITY.minDistance)) plan.push(i);
    if (plan.length < 6) return null;
    const spare = islands.filter(r => r.length >= 7).length, free = half.filter(i => buildable(i) && fromStart(i) > CITY_STATE.minStart &&
      dist(i, mirror(i)) >= CITY_STATE.minApart && apart(i, plan.concat(start), CITY.minDistance));
    let neutral = [];
    for (let tries = 0; tries < 8 && neutral.length < CITY_STATE.pairs; tries++) {
      neutral = [];
      for (let k = 0; k < CITY_STATE.pairs; k++) {
        const overseas = k === 0 && spare >= 6;           // one pair on islands if there are plenty
        const options = free.filter(i => main[i] !== overseas && apart(i, neutral, CITY_STATE.minApart));
        if (options.length) neutral.push(ranked(options, i => worth(i) * 0.02 + (near(i, 1, sea) ? 0.4 : 0) + rand())[0]);
      }
    }
    if (neutral.length < CITY_STATE.pairs) return null;
    const cityStates = [];
    for (const i of neutral) {
      cityStates.push(i, mirror(i));
      if (!temperate(i) && !is('desert')(i)) paint(i, 't', 'plains');
      paint(i, 'f', null);
    }

    // --- Resources by climate
    const taken = i => tiles[i].r !== null;
    const centre = i => i === start || i === other || cityStates.includes(i);
    const fits = (r, i) => RESOURCES[r].on.includes(tiles[i].t) && RESOURCES[r].with.includes(tiles[i].f) && !centre(i) &&
      (land(i) || (open[i] >= 0 && shore[i] <= 2)) && within(i, 1).every(j => !taken(j)) && dist(i, mirror(i)) > 1;
    // Where a kind is at home: 0 to 1, by latitude.
    const warm = i => 1 - lat(i), band = mid => i => 1 - Math.abs(lat(i) - mid) * 1.6;
    const climate = { deer: lat, whales: lat, pearls: warm, spices: warm, gems: warm, wine: band(0.45), silk: band(0.35), horses: band(0.5), coal: band(0.6), uranium: lat };
    const put = (r, area, same) => {
      const options = area.filter(i => fits(r, i) && within(i, same || 1).every(j => tiles[j].r !== r));
      if (!options.length) return false;
      paint(ranked(options, i => (climate[r] ? climate[r](i) * 1.2 : 0) + rand())[0], 'r', r);
      return true;
    };
    const some = (list, n, area) => { for (const r of shuffle(list.slice())) { if (n <= 0) break; if (put(r, area)) n--; } return n <= 0; };
    const LUXURY = Object.keys(RESOURCES).filter(r => RESOURCES[r].kind === 'luxury');
    const yard = all.filter(i => dist(i, start) === 3);
    if (!some(['wheat', 'cattle', 'fish', 'deer'], 2, home) || !some(['horses', 'iron', 'stone'], 1, home.concat(yard)) || !some(LUXURY, 1, home.concat(yard))) return null;
    for (const r of ['horses', 'iron']) if (!all.some(i => tiles[i].r === r && zones[i] >= 0 && zones[i] <= 8) && !put(r, mine.filter(i => zones[i] <= 8))) return null;
    const beachOf = isle => all.filter(i => sea(i) && neighbors(i).some(j => isle.includes(j)));
    for (const isle of islands.filter(r => r[0] < mirror(r[r.length - 1]))) {           // something worth a ship on every island
      const shoreline = beachOf(isle);
      if (!some(shuffle(['oil', 'coal', 'uranium']).concat(LUXURY), 1, isle)) some(['stone', 'wheat', 'deer', 'cattle'], 1, isle);
      some(LUXURY.concat('stone', 'deer', 'cattle', 'wheat'), 1, isle);
      some(['fish', 'pearls', 'whales'], isle.length > 11 ? 2 : 1, shoreline);
    }
    const wild = half.filter(i => fromStart(i) > 2);
    const have = r => count(half, i => tiles[i].r === r);
    const WANTED = { horses: 2, iron: 3, coal: 3, oil: 3, uranium: 2, fish: 6, wheat: 3, cattle: 3, deer: 3, stone: 3 };
    for (const r of LUXURY) WANTED[r] = int(1, 2);
    for (let round = 1; round <= 6; round++) for (const r of Object.keys(WANTED)) if (have(r) < Math.min(round, WANTED[r])) put(r, wild, 4);

    // --- Camps in empty land, then huts: one pair of every kind
    const camps = [], lairs = [];
    for (let k = 0; k < BARBARIANS.pairs; k++) {
      const options = half.filter(i => main[i] && walk(i) && !natural(i) && !has('oasis')(i) && !taken(i) && fromStart(i) >= BARBARIANS.minStart && dist(i, mirror(i)) >= BARBARIANS.minApart &&
        apart(i, lairs, BARBARIANS.minApart) && apart(i, neutral, 4));
      if (!options.length) return null;
      const spot = ranked(options, i => Math.min(fromStart(i), 10) * 0.06 + (near(i, 1, mountain) ? 0.3 : 0) - Math.max(0, lat(i) - 0.7) * 2 + rand())[0];
      lairs.push(spot);
      camps.push(spot, mirror(spot));
    }
    for (const id of shuffle(Object.keys(HUTS))) {
      const options = half.filter(i => walk(i) && !natural(i) && !taken(i) && !centre(i) && !camps.includes(i) && fromStart(i) >= 3 && dist(i, mirror(i)) > 3 &&
        within(i, 3).every(j => tiles[j].hut === null));
      if (!options.length) return null;
      paint(pick(options), 'hut', id);
    }

    return good() ? { tiles, starts: [start, other], cityStates, camps, shape: shape.name } : null;

    function good() {
      const share = test => count(all, test) * 100 / N;
      const between = (v, lo, hi) => v >= lo && v <= hi;
      return between(share(sea), 42, 57) && share(is('ocean')) >= 9 && between(share(mountain), 4, 8) && between(count(all, is('desert')) / count(all, walk), 0.025, 0.17) &&
        count(all, is('snow')) >= 4 && between(count(all, is('tundra')) / count(all, walk), 0.05, 0.24) && count(all, has('jungle')) >= 10 &&
        between(flood(start, walk)[other], 14, 20) && routes(start, other, walk, 3) >= 3 && routes(start, other, i => walk(i) && !cityStates.includes(i), 2) >= 2 && coastal() &&
        islands.some(r => count(r.concat(beachOf(r)), i => taken(i) || natural(i)) >= 3 && r.some(i => buildable(i) && apart(i, cityStates, CITY.minDistance)));
    }
    // Small ships can sail from one home to the other, and to the nearest islands, without crossing the ocean.
    function coastal() {
      const port = within(start, 2).find(i => is('water')(i) && open[i] >= 0), d = flood(port, is('water'));
      return within(other, 2).some(i => d[i] > 0) && islands[closest].some(i => neighbors(i).some(j => d[j] >= 0));
    }
  }

  function generate(seed) {
    const seeds = rng(seed), shape = DATA.MODE === 'long' ? SHAPES[Math.floor(seeds() * SHAPES.length)] : null;
    for (;;) {
      const rand = rng(Math.floor(seeds() * 4294967296)), map = shape ? attemptLong(rand, shape) : attempt(rand);
      if (map) return map;
    }
  }

  FT.map = { rng, generate };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
