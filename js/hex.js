// Hex maths. Pointy-top hexes, "odd-r" offset rows (odd rows shifted right by half a hex).
// A tile is always one integer index: i = row * W + col. The map does not wrap.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  let W, H, N;                    // of the live mode, see refresh()
  const EVEN = [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
  const ODD = [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]];
  const col = i => i % W, row = i => (i - i % W) / W;
  const at = (c, r) => (c < 0 || r < 0 || c >= W || r >= H) ? -1 : r * W + c;
  let neighborTable = [];
  const q = i => col(i) - (row(i) - (row(i) & 1)) / 2;
  function dist(a, b) {
    const dq = q(a) - q(b), dr = row(a) - row(b);
    return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
  }
  const ringCache = new Map();
  // All tiles within `radius` of i, including i, sorted by index.
  function within(i, radius) {
    const key = i * 64 + radius;
    let out = ringCache.get(key);
    if (!out) {
      out = [];
      for (let j = 0; j < N; j++) if (dist(i, j) <= radius) out.push(j);
      ringCache.set(key, out);
    }
    return out;
  }
  FT.hex = {
    N: 0, col, row, at, dist, within,
    neighbors: i => neighborTable[i],
    mirror: i => N - 1 - i,       // 180 degree rotation of the map
    // Centre of tile i in units where a hex has "size" 1 (corner radius).
    center: i => ({ x: Math.sqrt(3) * (col(i) + 0.5 * (row(i) & 1)), y: 1.5 * row(i) }),
    // Inverse of center(): nearest tile to a point in the same units, or -1.
    fromPoint(x, y) {
      let best = -1, bd = 1.0001;
      const r0 = Math.round(y / 1.5);
      for (let r = r0 - 1; r <= r0 + 1; r++) {
        const c0 = Math.round(x / Math.sqrt(3) - 0.5 * (r & 1));
        for (let c = c0 - 1; c <= c0 + 1; c++) {
          const i = at(c, r); if (i < 0) continue;
          const p = this.center(i), d = Math.hypot(p.x - x, p.y - y);
          if (d < bd) { bd = d; best = i; }
        }
      }
      return best;
    },
  };
  // Another mode has another map size: same object, new tables.
  function refresh() {
    W = FT.DATA.W; H = FT.DATA.H;
    FT.hex.N = N = W * H;
    ringCache.clear();
    neighborTable = [];
    for (let i = 0; i < N; i++) {
      const c = col(i), r = row(i);
      neighborTable.push((r & 1 ? ODD : EVEN).map(([dc, dr]) => at(c + dc, r + dr)).filter(x => x >= 0));
    }
  }
  refresh();
  FT.onMode(refresh);
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
