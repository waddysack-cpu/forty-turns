// Map generation. Everything is painted in pairs (tile + its mirror), so the map is symmetric by construction.
// A map that misses any guarantee is thrown away and the next derived seed is tried.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const { DATA, hex } = FT;
  const { W, H, TERRAIN, RESOURCES, HUTS } = DATA;
  const { N, col, row, dist, within, neighbors, mirror } = hex;
  const HALF = N / 2;

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const CENTERS = [];
  for (let i = 0; i < N; i++) CENTERS.push(hex.center(i));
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

  // Steps from `from` to every tile through tiles where ok(i); -1 = not reachable.
  function flood(from, ok) {
    const d = new Array(N).fill(-1), todo = [from];
    d[from] = 0;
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

  function attempt(rand) {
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
    const water = is('water'), mountain = is('mountain');
    const land = i => !water(i);
    const walk = i => !TERRAIN[tiles[i].t].impassable;
    const count = (list, test) => list.reduce((n, i) => n + (test(i) ? 1 : 0), 0);
    const half = [], all = [];
    for (let i = 0; i < N; i++) { all.push(i); if (i < HALF) half.push(i); }
    // Highest score first; the index settles ties so every browser sorts alike.
    const ranked = (list, score) => list.map(i => [score(i), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(e => e[1]);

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

  function generate(seed) {
    const seeds = rng(seed);
    for (;;) {
      const map = attempt(rng(Math.floor(seeds() * 4294967296)));
      if (map) return map;
    }
  }

  FT.map = { rng, generate };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
