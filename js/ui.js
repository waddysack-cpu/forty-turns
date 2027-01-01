// The HUD during a match. Draws a view (see SPEC.md and SPEC-LONG.md), reports taps through callbacks, holds no rules and no game state.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA;
  const ALL_YIELDS = [['f', 'food', 'Food'], ['p', 'production', 'Production'], ['g', 'gold', 'Gold'], ['s', 'science', 'Science'], ['c', 'culture', 'Culture']];
  const YNAME = { f: 'food', p: 'production', g: 'gold', s: 'science', c: 'culture' };
  const FOCUS = [['balanced', 'Balanced', null], ['food', 'Food', 'f'], ['production', 'Prod.', 'p'], ['gold', 'Gold', 'g'], ['science', 'Science', 's']];
  const CLASS = { civilian: 'Civilian', recon: 'Explorer', melee: 'Infantry', antimounted: 'Anti-cavalry', mounted: 'Cavalry', ranged: 'Ranged', siege: 'Siege',
    naval: 'Warship', navalranged: 'Ranged warship', air: 'Aircraft', titan: 'Titan' };
  // The long game has culture, the short one does not.
  let YIELDS;
  const refresh = () => { YIELDS = ALL_YIELDS.filter(([k]) => D.YIELDS.includes(k)); };
  refresh();
  FT.onMode(refresh);
  const long = () => D.MODE === 'long';
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const signed = n => (n < 0 ? '\u2212' + -n : '+' + n);
  const turnsText = n => (Number.isFinite(n) && n > 0 && n < 100 ? plural(n, 'turn') : 'not now');
  const citiesText = n => plural(n, 'city').replace('citys', 'cities');
  const itemDef = id => D.UNITS[id] || D.BUILDINGS[id] || D.WONDERS[id] || D.DISTRICTS[id] || D.PROJECTS[id] || D.IMPROVEMENTS[id];
  // What has to stand in the city first: its district, the building before it.
  const requires = id => { const d = D.BUILDINGS[id] || D.WONDERS[id] || D.PROJECTS[id] || {}; return [D.UNITS[id] && D.UNITS[id].domain === 'air' ? 'airfield' : d.district, d.needs].filter(Boolean); };
  const list = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

  // ---- A very small keyed DOM patcher: only what changed is touched, so scroll, focus and open lists survive. ----
  const SVG = new Set(['svg', 'path', 'circle']);
  function h(tag, props, ...kids) {
    return { tag, props: props || {}, kids: kids.flat(3) };
  }
  function setProp(el, name, value, old) {
    if (name === 'key' || name === 'icon' || name === 'size') return;
    if (name.startsWith('on')) { el[name] = value || null; return; }
    if (value === old) return;
    if (value === undefined || value === null || value === false) el.removeAttribute(name);
    else el.setAttribute(name, value === true ? '' : value);
  }
  function patch(el, kids) {
    const before = el._kids || [], map = new Map(), next = [];
    for (const v of before) map.set(v.k, v);
    kids.forEach((kid, i) => {
      if (kid === null || kid === undefined || kid === false) return;
      const v = typeof kid === 'object' ? kid : { tag: '#', text: String(kid), props: {} };
      v.k = v.tag + ':' + (v.props.key !== undefined ? 'k' + v.props.key : i);
      const old = map.get(v.k);
      map.delete(v.k);
      if (v === old) { next.push(v); return; }      // the very same picture as last time (see keep)
      if (v.tag === '#') {
        v.el = old ? old.el : document.createTextNode(v.text);
        if (old && old.text !== v.text) v.el.nodeValue = v.text;
      } else {
        v.el = old ? old.el : SVG.has(v.tag) ? document.createElementNS('http://www.w3.org/2000/svg', v.tag) : document.createElement(v.tag);
        const was = old ? old.props : {};
        for (const name in was) if (!(name in v.props)) setProp(v.el, name, undefined, was[name]);
        for (const name in v.props) setProp(v.el, name, v.props[name], was[name]);
        if (v.props.icon) {
          if (v.props.icon !== was.icon || v.props.size !== was.size) v.el.replaceChildren(iconNode(v.props.icon, v.props.size));
        } else patch(v.el, v.kids);
      }
      next.push(v);
    });
    for (const v of map.values()) v.el.remove();
    let ref = el.firstChild;
    for (const v of next) {
      if (v.el === ref) ref = ref.nextSibling;
      else el.insertBefore(v.el, ref);
    }
    el._kids = next;
  }

  function iconNode(id, size) {
    // A picture that is missing must never take the HUD down with it.
    try { if (FT.render && FT.render.icon) return FT.render.icon(id, size); } catch (e) { /* the letter below */ }
    const s = document.createElement('b');
    const def = itemDef(id) || D.TECHS[id] || D.RESOURCES[id];
    s.className = 'ic-text y-' + id;
    s.style.fontSize = Math.round(size * .55) + 'px';
    s.textContent = (def ? def.name : id)[0].toUpperCase();
    return s;
  }
  const icon = (id, size) => h('i', { class: 'ic', style: `width:${size}px;height:${size}px`, icon: id, size, 'aria-hidden': 'true' });
  const line = (d, size) => h('svg', { class: 'ln', viewBox: '0 0 24 24', width: size || 22, height: size || 22, 'aria-hidden': 'true' }, h('path', { d }));
  const GLYPH = {
    menu: 'M4 7h16M4 12h16M4 17h16', log: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    yields: 'M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM12 9v6M9 12h6', close: 'M6 6l12 12M18 6L6 18',
    up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6',
    prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', fold: 'M6 9l6 6 6-6', check: 'M5 12.5l5 5 9-11', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
    pin: 'M12 21c-4-5-6.5-8-6.5-11.5a6.5 6.5 0 0 1 13 0C18.5 13 16 16 12 21zM12 9.5h.01',
    policies: 'M6 4h9l4 4v12H6zM14.5 4v4.5H19M9 12.5h7M9 16h7', states: 'M6 21V4M6 5h13l-3 4 3 4H6',
    victory: 'M8 4h8v5a4 4 0 0 1-8 0zM8 5.5H4.5c0 3 1.2 4.7 3.8 5M16 5.5h3.5c0 3-1.2 4.7-3.8 5M12 13v4M8 20h8M9.5 20c0-2 1-3 2.5-3s2.5 1 2.5 3',
    realm: 'M5 19h14M5 15.5L3.5 7l5 3.5L12 5l3.5 5.5 5-3.5-1.5 8.5z',
  };
  const bar = (part, cls) => h('span', { class: 'bar ' + (cls || '') }, h('span', { style: `transform:scaleX(${Math.max(0, Math.min(1, part || 0)).toFixed(3)})` }));
  const btn = (cls, onclick, props, ...kids) => h('button', Object.assign({ type: 'button', class: 'btn ' + cls, onclick }, props), ...kids);
  const glyphBtn = (glyph, label, onclick, props) => btn('sq', onclick, Object.assign({ 'aria-label': label, title: label }, props), line(GLYPH[glyph]));

  // ---- Plain words for what things do, always made from DATA so a balance change can't leave stale text. ----
  const yText = (y, after) => YIELDS.filter(([k]) => y && y[k]).map(([k]) => signed(y[k]) + (after || ' ') + YNAME[k]);
  function effectText(id) {
    if (long()) return longText(id);
    const u = D.UNITS[id], b = D.BUILDINGS[id] || D.WONDERS[id], out = [];
    if (u) {
      if (u.cls === 'civilian') return 'Founds a city, uses 1 population';
      if (u.rstr) return `Ranged ${u.rstr}, range ${u.rng}, strength ${u.str}`;
      return `Strength ${u.str}, moves ${u.mv}` + (u.flies ? ', flies' : '');
    }
    if (b.victory) return 'Finish it to win the game';
    out.push(...yText(b.y), ...yText(b.pct, '% '));
    if (b.perWater) out.push(yText(b.perWater) + ' per water tile');
    if (b.perMountain) out.push(yText(b.perMountain) + ' per mountain');
    if (b.growth) out.push(`grows with ${b.growth}% less food`);
    if (b.def) out.push(`+${b.def} defence`);
    if (b.hp) out.push(`+${b.hp} health`);
    if (b.strike) out.push(`shoots at one enemy within ${D.CITY.strikeRange} tiles each turn`);
    if (b.unitRank) out.push(`new units start at rank ${b.unitRank}`);
    const e = b.empire;
    if (e) {
      if (e.pct) out.push(list(yText(e.pct, '% ')) + ' in all cities');
      if (e.growth) out.push(`all cities grow with ${e.growth}% less food`);
      if (e.buyPct) out.push(`buying is ${e.buyPct}% cheaper`);
      if (e.unitStr) out.push(`+${e.unitStr} strength for all units`);
      if (e.cityDef) out.push(`+${e.cityDef} defence for all cities`);
    }
    const s = out.join(', ');
    return s && s[0].toUpperCase() + s.slice(1);
  }
  // The long set brings its own sentences, made from its numbers. Units get theirs here.
  function longText(id) {
    const u = D.UNITS[id];
    if (D.IMPROVEMENTS[id]) return list(yText(D.IMPROVEMENTS[id].y)) + ', made by a builder';
    if (!u) return itemDef(id).text.replace(/\.$/, '');
    if (id === 'settler') return 'Founds a city, uses 1 population';
    if (id === 'builder') return `Improves the land, ${plural(u.charges, 'time')}`;
    const fight = u.rstr ? `ranged ${u.rstr}, range ${u.rng}` + (u.domain === 'air' ? '' : `, strength ${u.str}`) : `strength ${u.str}`;
    const s = (u.cls === 'ranged' ? '' : CLASS[u.cls] + ', ') + fight;
    return s[0].toUpperCase() + s.slice(1) + (u.domain === 'air' ? '' : `, moves ${u.mv}`) + (u.flies && u.domain !== 'air' ? ', flies' : '') + (u.aa ? ', hits back at aircraft' : '');
  }
  function boostText(t) {
    if (long()) return t.text ? [t.text.replace(/\.$/, '')] : [];
    const out = (t.boost || []).map(({ on, y }) => {
      const where = [].concat((on.terrain || []).map(x => D.TERRAIN[x].name), (on.feature || []).map(x => D.FEATURES[x].name), (on.resource || []).map(x => D.RESOURCES[x].name));
      return list(yText(y)) + ' on ' + (on.flat ? 'flat ' : '') + list(where).toLowerCase();
    });
    if (t.empire && t.empire.moveOwn) out.push(`+${t.empire.moveOwn} move on your own land`);
    return out;
  }

  // Cities with walls shoot before anybody moves, each at the enemy unit near it with the fewest hp (engine.js, rangedFire).
  // Returns the damage the unit u takes from that, who shoots at it, and cities in range that will pick another unit.
  function cityFire(state, u, orders) {
    const R = FT.rules, dist = FT.hex.dist, range = D.CITY.strikeRange, out = { dmg: 0, by: [], near: [] };
    const target = v => {
      const o = orders && orders.units && orders.units[v.id];
      return !R.cityAt(state, v.at) && !(o && (o.t === 'found' || o.t === 'disband'));
    };
    if (D.MODE === 'long') {
      // Walls and encampments each shoot, at anybody who is not a friend. City-states do it only after the fights.
      for (const c of Object.values(state.cities)) {
        if (c.owner === u.owner || c.owner === 2 || !target(u) || R.isAir(u) || R.shielded(state, u)) continue;
        for (const from of R.strikeTiles(c)) {
          if (dist(u.at, from) > range) continue;
          const prey = Object.values(state.units).filter(v => v.owner !== c.owner && dist(v.at, from) <= range && target(v) && !R.isAir(v) && !R.shielded(state, v)).sort((a, b) => a.hp - b.hp || a.id - b.id)[0];
          const names = prey.id === u.id ? out.by : out.near;
          if (!names.includes(c.name)) names.push(c.name);
          if (prey.id === u.id) out.dmg += R.damage(R.cityStrength(state, c, { noGarrison: true }).total - R.strength(state, u, { role: 'defend', vs: c, at: u.at, from }).total);
        }
      }
      return out;
    }
    for (const c of R.citiesOf(state, 1 - u.owner)) {
      if (!target(u) || dist(u.at, c.at) > range || !c.buildings.some(b => D.BUILDINGS[b].strike)) continue;
      const prey = R.unitsOf(state, u.owner).filter(v => dist(v.at, c.at) <= range && target(v)).sort((a, b) => a.hp - b.hp || a.id - b.id)[0];
      if (prey.id !== u.id) { out.near.push(c.name); continue; }
      out.by.push(c.name);
      out.dmg += R.damage(R.cityStrength(state, c, { noGarrison: true }).total - R.strength(state, u, { role: 'defend', vs: c, at: u.at, from: c.at }).total);
    }
    return out;
  }

  // ---- Tech tree layout: columns by need inside an era, rows by hand so that lines stay readable. ----
  const ROWS = 5;
  const ROW = {
    husbandry: 0, archery: 1, mining: 2, farming: 4, pottery: 4, writing: 3, riding: 0, bronze: 1, masonry: 2, currency: 3, sailing: 4,
    iron: 1, mathematics: 2, chivalry: 0, feudalism: 1, engineering: 2, education: 3, machinery: 2, guilds: 4,
    gunpowder: 1, metallurgy: 2, astronomy: 3, banking: 4, tactics: 0, rifling: 1, steam: 2, science: 3, ballistics: 4, combustion: 1, electricity: 3,
  };
  const trees = {};                    // one layout per mode, made when it is first opened
  const tree = () => trees[D.MODE] || (trees[D.MODE] = layTree());
  function layTree() {
    const ids = Object.keys(D.TECHS), pos = {}, eras = [], taken = new Set();
    const depth = id => Math.max(0, ...D.TECHS[id].needs.filter(n => D.TECHS[n].era === D.TECHS[id].era).map(n => depth(n) + 1));
    let start = 0;
    D.ERAS.forEach((name, era) => {
      const mine = ids.filter(id => D.TECHS[id].era === era);
      for (const id of mine) {
        const c = start + depth(id);
        let r = D.TECHS[id].row !== undefined ? D.TECHS[id].row : id in ROW ? ROW[id] : 0;
        while (taken.has(c + ':' + r)) r = (r + 1) % ROWS;
        taken.add(c + ':' + r);
        pos[id] = { c, r };
      }
      const cols = Math.max(0, ...mine.map(depth)) + 1;
      eras.push({ name, from: start, cols });
      start += cols;
    });
    const edges = [];
    for (const id of ids) for (const need of D.TECHS[id].needs) {
      const a = pos[need], b = pos[id];
      const free = r => { for (let c = a.c + 1; c < b.c; c++) if (taken.has(c + ':' + r)) return false; return true; };
      // Long lines run along an empty row where there is one, otherwise between two rows.
      edges.push({ from: need, to: id, a, b, via: free(a.r) ? 'a' : free(b.r) ? 'b' : 'gap' });
    }
    return { ids, pos, eras, edges, cols: start };
  }

  const PANELS = [['policies', 'Policies'], ['states', 'City-states'], ['victory', 'Victory']];
  const FOLD = 1300, FOLD_ALL = 900;   // widths (px) up to which Policies, City-states and Victory fold into one button, and Yields and Log too
  const CLOSE = 70;                    // % of a way to win from which the other player counts as close
  const NEUTRAL = { main: '#6b6257', accent: '#d9cdb4', ink: '#fff' };

  function mount(rootEl, on) {
    const el = document.createElement('div');
    el.className = 'ui';
    rootEl.appendChild(el);
    let view = null, plan = null;
    // What only the HUD itself remembers.
    const local = { pop: null, popX: 0, more: false, armed: null, append: false, tab: null, techWasOpen: false, selection: '', tip: null, drag: null,
      acts: false, later: false, built: false, spot: false, find: '', hit: 0 };
    const mouse = !!root.matchMedia && root.matchMedia('(pointer: fine)').matches;
    const R = () => FT.rules;
    // The long game has far more to count and to draw. What depends only on the state and my orders is worked out once per
    // plan, and a panel that got the same key as last time is the same picture, which `patch` skips.
    let planKey = '', planState = null, planNo = 0, facts = {};
    const once = (name, fn) => (name in facts ? facts[name] : facts[name] = fn());
    const kept = {};
    function keep(name, key, fn) {         // fn must give a node with a key of its own
      if (!long()) return fn();
      const k = planNo + '|' + view.phase + '|' + key, was = kept[name];
      return was && was.k === k ? was.v : (kept[name] = { k, v: fn() }).v;
    }
    const redraw = () => { if (view) draw(); };

    // Keep the page's focus (and so the Space key) away from buttons that were only tapped.
    el.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
    const outside = e => {
      if (local.pop && !(e.target.closest && e.target.closest('.pop, .popper'))) { local.pop = null; redraw(); }
    };
    document.addEventListener('pointerdown', outside, true);
    root.addEventListener('resize', redraw);

    // The state as it will be with my orders of this turn, without the turn itself.
    function makePlan() {
      const { state, me, orders } = view, cities = Object.assign({}, state.cities);
      const players = state.players.slice(), my = players[me] = Object.assign({}, state.players[me]);
      const st = Object.assign({}, state, { cities, players }), o = orders || {};
      if (o.research) { my.research = o.research[0] || null; my.queue = o.research.slice(1); }
      const refocused = [];
      for (const id in o.cities || {}) {
        const c = state.cities[id], co = o.cities[id];
        if (!c || c.owner !== me || !co) continue;
        cities[id] = Object.assign({}, c, { queue: co.queue || c.queue, focus: co.focus || c.focus });
        if (cities[id].focus !== c.focus) refocused.push(cities[id]);
      }
      for (const c of refocused) c.worked = R().autoWork(st, c);
      let spent = 0;
      const paid = {};
      for (const id in o.cities || {}) {
        const c = cities[id], buy = c && c.owner === me && o.cities[id] && o.cities[id].buy;
        if (!buy) continue;
        spent += paid[id] = R().buyCost(st, c, buy);
        // As in the engine: buying finishes the one that was already in work.
        const all = c.queue;
        c.queue = D.BUILDINGS[buy] ? all.filter(x => x !== buy) : all[0] === buy && c.stored[buy] ? all.slice(1) : all;
        c.finished = c.queue.length < all.length ? buy : null;
        c.stored = Object.assign({}, c.stored, { [buy]: 0 });
      }
      for (const id in o.units || {}) {
        const u = state.units[id];
        if (u && u.owner === me && o.units[id] && o.units[id].t === 'upgrade') { const up = R().upgradeCost(state, u); if (up) spent += up.gold; }
      }
      my.gold -= spent;
      if (long()) planLong(st, my, o);
      return { state: st, my, spent, paid, colors: [0, 1, 2].slice(0, long() ? 3 : 2).map(p => colorsOf(state, p)) };
    }
    // Policies, envoys and wished district tiles of this turn.
    function planLong(st, my, o) {
      for (const id in o.cities || {}) {
        const c = st.cities[id], place = o.cities[id] && o.cities[id].place;
        if (place && c && c.owner === view.me) c.place = Object.assign({}, c.place, place);
      }
      my.policies = (my.policies || []).slice();
      my.trees = (my.trees || []).slice();
      const known = my.policies.length;
      for (const id of o.policies || []) {
        if (my.policies.includes(id) || !D.POLICIES[id]) continue;
        if (my.freePolicies > 0) my.freePolicies--;
        else my.culture -= R().policyCost(view.state, view.me, my.policies.length - known);
        my.policies = my.policies.concat(id);            // new lists, so that nothing remembered for the old ones is used
        const t = D.POLICIES[id].tree;
        if (!my.trees.includes(t) && D.POLICY_TREES[t].items.every(x => my.policies.includes(x))) my.trees = my.trees.concat(t);
      }
      my.envoys = Object.assign({}, my.envoys);
      for (const id of o.envoys || []) { my.envoys[id] = (my.envoys[id] || 0) + 1; my.freeEnvoys--; }
    }
    function colorsOf(state, p) {
      if (p === 2) return NEUTRAL;
      if (FT.render && FT.render.colors) return FT.render.colors(state, p);
      const c = D.CIVS[state.players[p].civ];
      return { main: c.color, accent: c.accent, ink: '#fff' };
    }
    const canAct = () => view.phase === 'plan';
    const nameOf = p => view.state.players[p].name || 'Player ' + (p + 1);
    // Whose it is, for everything that is not mine. Owner 2 = barbarians and city-states (long game).
    const foeName = (p, city) => (p === 2 ? (city ? 'City-state' : 'Barbarians') : view.peer.name || nameOf(p));
    const incomeOf = () => (!long() ? R().income(plan.state, view.me) : once('income', () =>
      Object.assign({ c: R().citiesOf(plan.state, view.me).reduce((n, c) => n + yieldsOf(c).total.c, 0) }, R().income(plan.state, view.me))));
    const scoreOf = p => (long() ? once('score' + p, () => R().score(view.state, p)) : R().score(view.state, p));
    const yieldsOf = c => (long() ? once('y' + c.id, () => R().cityYields(plan.state, c)) : R().cityYields(plan.state, c));
    const policies = () => once('policies', () => R().policyOptions(view.state, view.me, view.orders.policies));
    const nextPolicy = () => R().policyCost(view.state, view.me, (view.orders.policies || []).length);       // its price after the ones chosen now
    const envoys = () => once('envoys', () => R().envoyInfo(view.state, view.me, view.orders.envoys));
    const ways = p => once('ways' + p, () => R().victory(plan.state, p));
    const canAdopt = () => policies().some(t => t.items.some(x => x.ok));
    // The other player is close to this way to win.
    const close = w => w.pct >= CLOSE && w.done < w.total || w.id === 'conquest' && w.done > 0 || w.id === 'space' && w.steps[w.steps.length - 2].done;     // only Mars left
    const alarms = () => ways(1 - view.me).filter(close);
    // What waits behind the three buttons of the long game, in words (the dot on the button shows that there is something).
    function todo() {
      return once('todo', () => {
        const act = canAct(), n = plan.my.freeEnvoys || 0, red = alarms();
        return {
          policies: act && canAdopt() ? 'You can adopt one' : '',
          states: act && n > 0 && envoys().length ? plural(n, 'envoy') + ' to send' : '',
          victory: red.length ? `${foeName(1 - view.me)}: ${red[0].name.toLowerCase()} ${Math.round(red[0].pct)}%` : '',
        };
      });
    }

    // ---- Top bar ----
    function popper(name, cls, label, ...kids) {
      return h('button', { type: 'button', class: 'stat popper ' + cls, 'aria-label': label, 'aria-expanded': String(local.pop === name), onclick: e => { local.pop = local.pop === name ? null : name; local.popX = e.currentTarget.getBoundingClientRect().left; redraw(); } }, ...kids);
    }
    function turnAndClock() {
      const { state, secondsLeft: left } = view, timed = left !== null && left !== undefined, clock = timed ? Math.max(0, Math.ceil(left)) : 0;
      return h('div', { class: 'g-turn' },
        state.maxTurns ? h('span', { class: 'turn' }, h('span', { class: 'dim wide' }, 'Turn '), h('b', { class: 'num' }, Math.min(state.turn, state.maxTurns)), h('span', { class: 'dim num' }, '/' + state.maxTurns))
          : h('span', { class: 'turn' }, h('span', { class: 'dim' }, 'Turn '), h('b', { class: 'num' }, state.turn), h('span', { class: 'dim era-now' }, ' \u00b7 ' + D.ERAS[R().era(state, view.me)])),
        timed ? h('span', { class: 'clock num' + (clock <= 10 && view.phase === 'plan' ? ' hot' : ''), role: 'timer', 'aria-label': 'Time left' }, Math.floor(clock / 60) + ':' + String(clock % 60).padStart(2, '0')) : null);
    }
    function topBar(inc) {
      const { state, me, peer } = view, foe = 1 - me;
      const cities = R().citiesOf(state, me).length, bonus = R().lowCityBonus(state, me);
      const status = peer.noLink ? ['off', 'no connection'] : !peer.online ? ['off', 'offline'] : peer.ready ? ['ready', 'ready'] : ['busy', view.phase === 'over' ? 'here' : 'planning'];
      return h('header', { class: 'top' },
        h('div', { class: 'g-res' },
          popper('gold', 'gold', 'Gold', icon('g', 26), h('span', { class: 'big num' }, plan.my.gold), h('span', { class: 'num ' + (inc.g < 0 ? 'neg' : 'dim') }, signed(inc.g))),
          popper('sci', 'sci', 'Science per turn', icon('s', 26), h('span', { class: 'big num' }, signed(inc.s)), h('span', { class: 'dim wide' }, 'per turn')),
          long() ? popper('cult', 'cult', 'Culture', icon('c', 26), h('span', { class: 'big num' }, plan.my.culture), h('span', { class: 'dim num' }, signed(inc.c || 0))) : null,
          long() ? popper('bonus', 'bonus', 'Your cities', h('span', { class: 'big num' }, cities), h('b', null, cities === 1 ? 'city' : 'cities'), h('span', { class: 'dim num' }, signed(bonus) + '%'))
            : popper('bonus', 'bonus', 'Few cities bonus', h('span', { class: 'big num' }, signed(bonus) + '%'), h('span', { class: 'dim' }, plural(cities, 'city').replace('citys', 'cities')))),
        turnAndClock(),
        popper('score', 'g-score', 'Score of both players',
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[me].main }), h('span', { class: 'you' }, 'You'), h('b', { class: 'num' }, scoreOf(me).total)),
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[foe].main }), h('span', { class: 'nm' }, peer.name || nameOf(foe)), h('b', { class: 'num' }, scoreOf(foe).total)),
          h('span', { class: 'peer ' + status[0] }, status[1])),
        h('nav', { class: 'g-btns' + (long() ? ' many' : '') },
          long() ? panelButtons() : null,
          long() && root.innerWidth <= FOLD_ALL ? null : [
            topBtn('yields', 'Yields', on.toggleYields, view.showYields),
            topBtn('log', 'Log', () => on.openLog(!view.logOpen), view.logOpen)],
          topBtn('menu', 'Menu', on.menu, false)));
    }
    // Policies, City-states, Victory. Where the bar is narrow they fold into one button with the same dot.
    function panelButtons() {
      const t = todo();
      const dot = (n, red) => (n ? h('i', { class: 'todo num' + (red ? ' red' : ''), 'aria-hidden': 'true' }, red ? '!' : n) : null);
      if (root.innerWidth <= FOLD) {
        const open = local.pop === 'realm';
        return h('button', { type: 'button', key: 'realm', class: 'tb popper' + (open ? ' on' : ''), 'aria-label': 'Empire', 'aria-expanded': String(open),
          onclick: e => { local.pop = open ? null : 'realm'; local.popX = e.currentTarget.getBoundingClientRect().right - 320; redraw(); } },
        line(GLYPH.realm), h('span', { class: 'lbl always' }, 'Empire'), dot([t.policies, t.states].filter(Boolean).length, t.victory));
      }
      return PANELS.map(([id, label]) => h('button', { type: 'button', key: id, class: 'tb pb' + (view.panel === id ? ' on' : ''), 'aria-label': label + (t[id] ? ': ' + t[id] : ''), 'aria-pressed': String(view.panel === id), title: t[id] || label,
        onclick: () => on.openPanel(view.panel === id ? null : id) }, line(GLYPH[id]), h('span', { class: 'lbl' }, label), dot(t[id] ? id === 'states' ? plan.my.freeEnvoys : 1 : 0, id === 'victory')));
    }
    const topBtn = (glyph, label, fn, active) => h('button', { type: 'button', class: 'tb' + (active ? ' on' : ''), 'aria-label': label, 'aria-pressed': glyph === 'menu' ? undefined : String(!!active), title: label, onclick: () => fn() }, line(GLYPH[glyph]), h('span', { class: 'lbl' }, label));

    const row = (label, value, cls) => h('div', { class: 'row ' + (cls || '') }, h('span', null, label), h('b', { class: 'num' }, value));
    function popover(inc) {
      const { state, me } = view;
      let title, body;
      const byCity = k => R().citiesOf(plan.state, me).map(c => row(c.name, signed(yieldsOf(c).total[k])));
      if (local.pop === 'cult') {
        const cost = nextPolicy(), have = plan.my.culture, free = plan.my.freePolicies || 0;
        const wait = inc.c > 0 ? Math.ceil((cost - have) / inc.c) : Infinity;
        title = 'Culture';
        if (R().cultured(plan.state, me)) body = [h('p', { class: 'hint' }, 'You have all policies, so your culture now counts as science.'), byCity('c'), row('Becomes science', signed(inc.c || 0), 'sum')];
        else body = [h('p', { class: 'hint' }, 'Culture pays for policies. They last for the whole game. Once you have all of them, culture becomes science.'),
          row(free ? 'Next policy' : `Next policy, ${cost} culture`, free ? 'free' : have >= cost ? 'now' : turnsText(wait)), free ? null : bar(have / cost, 'cult'),
          byCity('c'), row('Each turn', signed(inc.c || 0), 'sum'), btn('', () => { local.pop = null; on.openPanel('policies'); }, null, 'Open policies')];
      } else if (local.pop === 'realm') {
        const t = todo(), entry = (id, label, note, red, fn) => h('button', { type: 'button', class: 'go', key: id, onclick: () => { local.pop = null; fn(); redraw(); } }, line(GLYPH[id]),
          h('span', { class: 'txt' }, h('b', null, label), note ? h('small', { class: red ? 'neg' : 'pos' }, note) : null), line(GLYPH.next, 18));
        title = 'Empire';
        body = [PANELS.map(([id, label]) => entry(id, label, t[id], id === 'victory', () => on.openPanel(id))),
          root.innerWidth <= FOLD_ALL ? [entry('log', 'Log of the last turn', '', false, () => on.openLog(!view.logOpen)), entry('yields', view.showYields ? 'Hide yields on the map' : 'Show yields on the map', '', false, on.toggleYields)] : null];
      } else if (local.pop === 'bonus' && long()) {
        const all = R().citiesOf(plan.state, me), table = D.LOW_CITY_BONUS, n = all.length, more = R().effectsOf(plan.state, me).sum.lowCityPct || 0;
        const b = k => Math.floor(table[Math.min(k, table.length - 1)] * (100 + more) / 100), last = table.reduce((m, v, i) => (v ? i : m), 0);
        title = 'Your cities';
        body = [h('div', { class: 'towns' }, all.map(c => {
          const y = yieldsOf(c), id = R().inWork(plan.state, c) || c.queue[0], held = id && R().waiting(plan.state, c, id), on = id && D.PROJECTS[id] && D.PROJECTS[id].endless, rest = id && !on ? R().itemCost(plan.state, c, id) - (c.stored[id] || 0) - c.overflow : 0, rate = id ? R().towards(plan.state, c, id, y.total.p) : 0;
          return h('button', { type: 'button', class: 'go', key: c.id, onclick: () => { local.pop = null; on.selectCity(c.id); } }, h('b', { class: 'num cnt-pop' }, c.pop),
            h('span', { class: 'txt' }, h('b', null, c.name), h('small', { class: id ? '' : 'neg' }, id ? itemDef(id).name : 'Builds nothing')),
            held ? h('small', null, 'Waits for room') : on ? h('small', { class: 'num' }, madeText(y)) : id ? h('small', { class: 'num' }, rate > 0 ? plural(Math.max(1, Math.ceil(rest / rate)), 'turn') : '\u2013') : null);
        })),
        h('p', { class: 'hint' }, `The fewer cities you have, the more each of them makes: a bonus for up to ${citiesText(last)}.` + (n && n <= last ? ` Now it is ${signed(b(n))}%, with one more city ${signed(b(n + 1))}%.` : ''))];
      } else if (local.pop === 'gold') {
        title = 'Gold per turn';
        body = [inc.gParts.map(p => row(p.label, signed(p.v))), row('Each turn', signed(inc.g), 'sum'),
          plan.spent ? row('Spent on this turn\u2019s orders', '\u2212' + plan.spent) : null,
          h('p', { class: 'hint' }, 'Gold buys units and buildings at once and upgrades old units. Below zero, units disband.')];
      } else if (local.pop === 'sci') {
        title = 'Science per turn';
        body = [byCity('s'), inc.extra ? row('From culture', signed(inc.extra)) : null, row('Each turn', signed(inc.s), 'sum')];
      } else if (local.pop === 'bonus') {
        const n = R().citiesOf(state, me).length, table = D.LOW_CITY_BONUS;
        title = 'Fewer cities, stronger cities';
        body = [h('p', { class: 'hint' }, 'A bonus on everything your cities make. It shrinks as you found or capture more.'),
          table.slice(1).map((v, i) => row((i + 2 === table.length ? i + 1 + ' or more cities' : plural(i + 1, 'city').replace('citys', 'cities')), '+' + v + '%', Math.min(n, table.length - 1) === i + 1 ? 'now' : ''))];
      } else {
        const a = scoreOf(me), b = scoreOf(1 - me);
        title = 'Score';
        body = [h('div', { class: 'row three head' }, h('span', null, ''), h('b', null, 'You'), h('b', { class: 'nm' }, view.peer.name || nameOf(1 - me))),
          a.parts.map((p, i) => h('div', { class: 'row three' }, h('span', null, p.label), h('b', { class: 'num' }, p.v), h('b', { class: 'num' }, b.parts[i] ? b.parts[i].v : 0))),
          h('div', { class: 'row three sum' }, h('span', null, 'Total'), h('b', { class: 'num' }, a.total), h('b', { class: 'num' }, b.total)),
          long() ? [h('p', { class: 'hint' }, 'The score only shows who is ahead. It does not decide this game.'), btn('', () => { local.pop = null; on.openPanel('victory'); }, null, 'How to win')]
            : h('p', { class: 'hint' }, `The higher score wins after turn ${state.maxTurns}, unless somebody takes the other capital or finishes the World\u2019s Fair first.`)];
      }
      return h('section', { class: 'pop panel', key: 'pop', style: `left:${Math.round(Math.max(8, Math.min(local.popX, root.innerWidth - 328)))}px` }, h('h3', null, title), body);
    }

    // ---- Left column: research, notices or log, unit or combat ----
    function techTurns(ids, sci) {
      let need = -plan.my.overflow;
      return ids.map(id => {
        need += R().techCost(plan.state, view.me, id) - (plan.my.progress[id] || 0);
        return sci > 0 ? Math.max(1, Math.ceil(need / sci)) : Infinity;
      });
    }
    function researchButton(sci) {
      const id = plan.my.research;
      const open = () => on.openTech(true);
      if (!id) {
        const done = plan.my.techs.length >= tree().ids.length;
        return h('button', { type: 'button', class: 'research panel' + (done ? '' : ' call'), onclick: open, key: 'research' }, icon('s', 34),
          h('span', { class: 'txt' }, h('b', null, done ? 'Everything is learned' : 'Choose research'), h('small', null, 'Open the tech tree')));
      }
      const cost = R().techCost(plan.state, view.me, id), have = (plan.my.progress[id] || 0) + plan.my.overflow;
      return h('button', { type: 'button', class: 'research panel', onclick: open, key: 'research' }, icon(id, 38),
        h('span', { class: 'txt' }, h('b', null, D.TECHS[id].name),
          h('small', null, (sci > 0 ? turnsText(techTurns([id], sci)[0]) : 'Starts with your first city') + (plan.my.queue.length ? ', then ' + D.TECHS[plan.my.queue[0]].name : '')), bar(have / cost, 'sci')));
    }
    const isTile = n => n.tile !== undefined && n.tile !== null && n.tile >= 0;
    function noticeStack() {
      if (!view.notices.length) return null;
      // Never more than five in the long game, and fewer on a phone, where the bad ones come first.
      // A short word about what was just tapped (passing) is always among them.
      const small = root.innerHeight <= 500 ? 2 : root.innerWidth <= 700 ? 3 : 0, most = small || (long() ? 5 : 99);
      const now = view.notices.filter(n => n.passing), news = view.notices.filter(n => !n.passing), rank = n => (n.first ? 0 : n.tone === 'bad' ? 1 : 2);
      if (small) news.sort((a, b) => rank(a) - rank(b));
      const shown = news.slice(0, Math.max(0, most - now.length)).concat(now);
      const rest = view.notices.length - shown.length;
      return h('div', { class: 'notices', key: 'notices', 'aria-live': 'polite' }, shown.map(n =>
        h('div', { class: 'notice panel ' + n.tone, key: n.id },
          h('button', { type: 'button', class: 'say', onclick: () => { if (isTile(n)) on.goTo(n.tile); on.dismissNotice(n.id); } }, n.text),
          h('button', { type: 'button', class: 'x', 'aria-label': 'Dismiss', onclick: () => on.dismissNotice(n.id) }, line(GLYPH.close, 16)))),
      rest > 0 ? h('button', { type: 'button', class: 'rest panel', key: 'rest', onclick: () => on.openLog(true) }, `${rest} more in the log`) : null);
    }
    function logPanel() {
      return h('section', { class: 'log panel', key: 'log' },
        h('div', { class: 'phead' }, h('h3', null, 'Last turn'), glyphBtn('close', 'Close the log', () => on.openLog(false))),
        h('div', { class: 'scroll' }, view.log.length ? view.log.map((n, i) => isTile(n)
          ? h('button', { type: 'button', class: 'entry ' + n.tone, key: i, onclick: () => on.goTo(n.tile) }, n.text)
          : h('div', { class: 'entry ' + n.tone, key: i }, n.text)) : h('p', { class: 'hint' }, 'Nothing has happened yet.')));
    }

    function orderText(u, o) {
      const trip = dest => { const p = R().findPath(view.state, u, dest); return p ? `, arrives in ${plural(p.turns, 'turn')}` : ''; };
      if (!o) {
        if (u.auto) return D.UNITS[u.type].cls === 'recon' ? 'Explores by itself' : 'Works by itself';
        if (u.dest !== null && u.dest !== undefined) return R().findPath(view.state, u, u.dest) ? (view.danger ? 'An enemy is near. ' : '') + 'On its way' + trip(u.dest) : 'The way is blocked. Give a new order.';
        return u.sleep ? 'Sleeping' : u.fort > 0 ? 'Fortified' : '';
      }
      const target = o.target === undefined ? null : R().cityAt(view.state, o.target) || R().unitAt(view.state, o.target);
      const what = target ? (target.name || D.UNITS[target.type].name) : 'the target';
      const march = o.t === 'attack' && !R().attackTargets(view.state, u).includes(o.target) ? R().findPath(view.state, u, o.target, { attack: true }) : null;
      if (march) return `Marching to attack ${what}, ${plural(march.turns, 'turn')}`;
      return { move: 'Moving' + (o.t === 'move' ? trip(o.dest) : ''), attack: 'Will attack ' + what, shoot: 'Will shoot at ' + what, found: 'Will found a city here', fortify: 'Will fortify',
        sleep: 'Will sleep', upgrade: 'Will be upgraded', disband: 'Will be disbanded', stop: 'Will stop here',
        build: 'Will build: ' + ((D.IMPROVEMENTS[o.imp] || {}).name || ''), pillage: 'Will pillage this tile',
        automate: u.auto ? 'Will wait for your orders' : D.UNITS[u.type].cls === 'recon' ? 'Will explore by itself' : 'Will work by itself' }[o.t] || '';
    }
    // What an improvement adds to the tile, techs and all: the tile with it minus the tile as it is.
    function gain(i, imp) {
      const now = R().tileYield(plan.state, view.me, i), then = R().improvedYield(plan.state, view.me, i, imp), out = {};
      for (const [k] of YIELDS) out[k] = (then[k] || 0) - (now[k] || 0);
      return list(yText(out));
    }
    // Buttons only the long game has: improve the land, pillage, let it work by itself.
    function longActions(u, o, def, give) {
      const { state, me } = view, out = [], tile = state.tiles[u.at], auto = !!u.auto, scout = def.cls === 'recon';
      const toggle = o && o.t === 'automate';
      if (def.charges && !auto && !toggle) {
        R().improvements(state, me, u.at).filter(imp => !(o && o.t === 'build' && o.imp === imp)).forEach((imp, i) =>
          out.push(btn('imp' + (i || o ? '' : ' main'), give({ t: 'build', imp }), { key: 'imp' + imp }, icon(imp, 28), h('span', { class: 'txt' }, h('b', null, D.IMPROVEMENTS[imp].name), h('small', null, gain(u.at, imp) || 'No change now')))));
      }
      if (R().canPillage(state, u) && !(o && o.t === 'pillage')) out.push(btn('', give({ t: 'pillage' }), { key: 'pillage', title: tile.imp ? undefined : D.DISTRICTS[tile.d].text }, 'Pillage the ' + (D.IMPROVEMENTS[tile.imp] || D.DISTRICTS[tile.d]).name.toLowerCase(), icon('g', 18), h('span', { class: 'num' }, '+' + R().pillageGold(state, me))));
      if ((def.charges || scout) && !toggle) out.push(btn(auto ? 'main' : '', give({ t: 'automate' }), { key: 'auto' }, auto ? 'Take over' : scout ? 'Explore' : 'Automate'));
      return out;
    }
    // The ones needed less often wait behind "More", so that a unit never shows a wall of buttons.
    const SELDOM = new Set(['sleep', 'city', 'garrison', 'disband']);
    function sortActions(all) {
      const dear = all.some(v => v.props.key === 'upgrade' && v.props.disabled);
      const seldom = v => SELDOM.has(v.props.key) || dear && (v.props.key === 'upgrade' || v.props.key === 'uwhy');
      const rest = all.filter(seldom);
      if (rest.length < 2) return all;
      return all.filter(v => !seldom(v)).concat(local.acts ? rest : [], btn('quiet', () => { local.acts = !local.acts; redraw(); }, { key: 'more', 'aria-expanded': String(local.acts) }, local.acts ? 'Less' : 'More\u2026'));
    }
    function unitPanel(u) {
      const { state, me } = view, def = D.UNITS[u.type], mine = u.owner === me;
      const o = mine && view.orders && view.orders.units ? view.orders.units[u.id] : null;
      const own = R().ownerAt(state, u.at) === me, city = R().cityAt(state, u.at);
      const give = order => () => on.unitOrder(u.id, order);
      const military = def.cls !== 'civilian' && def.cls !== 'recon' && def.cls !== 'air', boat = long() && R().embarked(state, u);
      const status = mine ? orderText(u, o) : '';
      const actions = [];
      if (mine && canAct()) {
        if (o) actions.push(btn('', give(null), { key: 'cancel' }, 'Cancel order'));
        else if (u.dest !== null && u.dest !== undefined && !u.auto) actions.push(btn('', give({ t: 'stop' }), { key: 'stop' }, 'Stop'));
        if (long()) actions.push(...longActions(u, o, def, give));
        if (u.type === 'settler' && !(o && o.t === 'found')) {
          const f = R().canFound(state, u);
          actions.push(btn('main', give({ t: 'found' }), { key: 'found', disabled: !f.ok }, 'Found city'));
          if (!f.ok && f.why) actions.push(h('span', { class: 'why', key: 'fwhy' }, f.why));
        }
        if (military && !(o && o.t === 'fortify')) actions.push(btn('', give({ t: 'fortify' }), { key: 'fortify' }, 'Fortify'));
        if (!(o && o.t === 'sleep') && !(u.sleep && !o)) actions.push(btn('', give({ t: 'sleep' }), { key: 'sleep' }, 'Sleep'));
        const up = R().upgradeCost(state, u);
        if (up && plan.my.techs.includes(D.UNITS[up.to].tech) && !(o && o.t === 'upgrade')) {
          const why = up.why || (up.gold > plan.my.gold ? 'Not enough gold' : '');
          actions.push(btn('up', give({ t: 'upgrade' }), { key: 'upgrade', disabled: !!why }, 'Upgrade to ' + D.UNITS[up.to].name, icon('g', 18), h('span', { class: 'num' }, up.gold)));
          if (why) actions.push(h('span', { class: 'why', key: 'uwhy' }, why));
        }
        if (!o && view.danger) actions.push(btn('', () => on.goOn(u.id), { key: 'goon' }, 'Go on'));
        else if (!o && !u.auto) actions.push(btn('', () => on.skipUnit(u.id), { key: 'skip' }, 'Skip turn'));
        if (city && city.owner === me) actions.push(btn('', () => on.selectCity(city.id), { key: 'city' }, 'Open city'));
        else {
          const reach = R().reachable(state, u), home = R().citiesOf(state, me).find(c => reach[c.at] !== undefined && !R().unitAt(state, c.at)
            && !Object.keys(view.orders.units).some(id => +id !== u.id && view.orders.units[id].dest === c.at));
          if (home && !(o && o.dest === home.at)) actions.push(btn('', give({ t: 'move', dest: home.at }), { key: 'garrison' }, 'Go into ' + home.name));
        }
        if (!(o && o.t === 'disband') && !R().shielded(state, u)) {     // never throw away the only way to get a city
          const armed = local.armed === u.id;
          actions.push(btn(armed ? 'danger' : 'quiet', () => {
            if (armed) { local.armed = null; on.unitOrder(u.id, { t: 'disband' }); } else { local.armed = u.id; redraw(); }
          }, { key: 'disband' }, armed ? 'Tap again to disband' : 'Disband'));
        }
      }
      const hint = !mine && R().shielded(state, u) ? 'Nobody can attack this settler until its owner has a city.' : !mine || !canAct() || o ? '' : u.type === 'settler' ? 'Tap a bright tile to move there. The houses mark good places for a city.'
        : def.charges ? (actions.some(v => /^imp/.test(v.props.key)) ? 'Building takes this turn. Or tap a bright tile to move there.' : R().ownerAt(state, u.at) === me ? 'Nothing to improve here. Tap a bright tile to move, or let it work by itself.' : 'It improves land inside your borders. Tap a bright tile to move, or let it work by itself.')
        : def.domain === 'air' ? 'Tap another city or airfield of yours to move there, a red enemy to attack.'
        : boat ? 'At sea it is weak. Going on land takes all its moves.'
        : def.rng ? 'Tap a bright tile to move, a red enemy to shoot.' : def.cls === 'recon' ? 'Tap a bright tile to move there.' : 'Tap a bright tile to move, a red enemy to attack.';
      // The base with wounds, rank and wonders. What the place adds counts only in defence and gets its own line.
      const defend = R().strength(state, u, { role: 'defend', at: u.at }), tile = state.tiles[u.at];
      const places = [D.TERRAIN[tile.t].name, tile.f ? D.FEATURES[tile.f].name : '', 'Fortified'];
      const here = defend.parts.slice(1).filter(x => places.includes(x.label));
      const bonus = defend.total - def.str - here.reduce((n, x) => n + x.v, 0);
      const stat = (label, value) => h('span', { class: 'st' }, h('b', { class: 'num' }, value), h('small', null, label));
      return h('section', { class: 'unit panel', key: 'unit', style: '--c:' + plan.colors[u.owner].main },
        h('div', { class: 'phead' }, h('span', { class: 'token' }, icon(u.type, 48)),
          h('div', { class: 'txt' }, h('h3', null, def.name),
            h('small', null, (mine ? '' : foeName(u.owner) + ', ') + CLASS[def.cls] + (u.rank ? ', rank ' + u.rank : '')),
            h('span', { class: 'hp' }, bar(u.hp / 100, u.hp > 60 ? 'good' : u.hp > 30 ? 'mid' : 'bad'), h('small', { class: 'num' }, u.hp + ' hp'))),
          h('div', { class: 'stats' }, def.str ? stat('Strength', def.str + bonus) : null,
            def.rstr && !boat ? stat('Ranged', def.rstr + bonus) : null, def.rng && !boat ? stat('Range', def.rng) : null, u.charges ? stat('Builds left', u.charges) : null,
            stat(def.domain === 'air' ? 'Rebase' : 'Moves', R().movesOf(state, u))),
          glyphBtn('close', 'Close', () => on.deselect())),
        here.length && def.str && !city ? h('p', { class: 'hint', key: 'here' }, `Defends here with ${defend.total}: ${here.map(x => x.label.toLowerCase() + ' ' + signed(x.v)).join(', ')}`) : null,
        status || hint ? h('p', { class: status ? 'status' : 'hint', key: 'status' }, status || hint) : null,
        actions.length ? h('div', { class: 'acts' }, long() ? sortActions(actions) : actions) : null);
    }

    function combatPanel(pv) {
      const { state } = view, u = state.units[pv.unit];
      let r = pv.result;
      if (!u || !r) return null;
      const city = R().cityAt(state, pv.target), foe = city || R().unitAt(state, pv.target);
      if (!foe) return null;
      const what = city ? city.name : D.UNITS[foe.type].name, max = city ? R().cityMaxHp(state, city) : 100;
      // Cities shoot first (an attack order ends fortifying), so a melee fight starts with what is left.
      const fire = cityFire(state, Object.assign({}, u, { fort: 0 }), view.orders), help = city ? { dmg: 0, by: [], near: [] } : cityFire(state, foe, null);
      const shotFirst = r.kind === 'melee' && (fire.dmg >= u.hp || help.dmg >= foe.hp);
      if (shotFirst) r = Object.assign({}, r, { dmg: 0, back: 0, captures: false });
      else if (r.kind === 'melee' && (fire.dmg || help.dmg)) {
        const units = Object.assign({}, state.units, { [u.id]: Object.assign({}, u, { hp: u.hp - fire.dmg }) });
        if (!city) units[foe.id] = Object.assign({}, foe, { hp: foe.hp - help.dmg });
        r = R().previewCombat(Object.assign({}, state, { units }), units[u.id], pv.target);
      }
      const lossMe = fire.dmg + r.back, lossFoe = help.dmg + r.dmg, iDie = lossMe >= u.hp, foeDies = !city && lossFoe >= foe.hp;
      const verdict = r.captures ? `You capture ${city.name}` : iDie && foeDies ? 'Both are destroyed' : foeDies ? 'The enemy is destroyed'
        : iDie ? 'Your unit is destroyed' + (shotFirst ? ' before it strikes' : '') : `You deal ${lossFoe}` + (lossMe ? ` and take ${lossMe}` : ', and take none');
      const warn = [fire.by.length ? `${list(fire.by)} also ${fire.by.length > 1 ? 'shoot' : 'shoots'} at your unit: \u2212${fire.dmg} hp` : '', help.by.length ? `${list(help.by)} also ${help.by.length > 1 ? 'shoot' : 'shoots'} at the enemy: \u2212${help.dmg} hp` : '',
        fire.near.length ? `${list(fire.near)} has walls and shoots at one unit within ${D.CITY.strikeRange} tiles each turn, now at another one${long() ? '' : ' of yours'}.` : ''].filter(Boolean);
      const side = (title, name, ic, color, strength, hp, loss, top, dies, parts, note) => h('div', { class: 'side', style: '--c:' + color },
        h('div', { class: 'shead' }, ic ? h('span', { class: 'token' }, icon(ic, 38)) : null, h('div', { class: 'txt' }, h('small', null, title), h('b', null, name)), h('b', { class: 'str num' }, strength)),
        h('span', { class: 'bar fight' }, h('span', { class: 'loss', style: `transform:scaleX(${(hp / top).toFixed(3)})` }), h('span', { style: `transform:scaleX(${(Math.max(0, hp - loss) / top).toFixed(3)})` })),
        h('small', { class: 'num hpline' + (dies ? ' neg' : '') }, `${hp} \u2192 ${Math.max(0, hp - loss)} hp` + (note || '')),
        h('div', { class: 'parts' }, parts.map(p => row(p.label, p.base ? p.v : signed(p.v)))));
      return h('section', { class: 'combat panel', key: 'combat' },
        h('div', { class: 'phead' }, h('h3', { class: iDie && !foeDies ? 'neg' : foeDies || r.captures ? 'pos' : '' }, pv.far ? plural(pv.far, 'turn') + ' away' : verdict), glyphBtn('close', 'Close', () => on.cancelPreview())),
        h('div', { class: 'sides scroll' },
          side('You', D.UNITS[u.type].name, u.type, plan.colors[u.owner].main, r.attStrength, u.hp, lossMe, 100, iDie, baseFirst(r.attParts)),
          side(foeName(foe.owner, !!city), what, city ? null : foe.type, plan.colors[foe.owner].main, r.defStrength, foe.hp, lossFoe, max, foeDies, baseFirst(r.defParts))),
        warn.map(t => h('p', { class: 'why', key: t }, t)),
        h('div', { class: 'acts' }, btn('main grow', () => on.confirmAttack(), { disabled: !canAct() }, pv.far ? 'Move closer' : r.kind === 'ranged' ? 'Shoot' : 'Attack'), btn('', () => on.cancelPreview(), null, 'Cancel')),
        h('p', { class: 'hint' }, pv.far ? `Once it is there: ${verdict[0].toLowerCase() + verdict.slice(1)}, if nothing changes until then.` : 'Exactly this happens if nothing else changes first.'));
    }
    const baseFirst = parts => parts.map((p, i) => ({ label: p.label, v: p.v, base: i === 0 }));

    // ---- City ----
    function cityPanel(c0) {
      const st = plan.state, c = st.cities[c0.id], mine = c.owner === view.me;
      const max = R().cityMaxHp(st, c), str = R().cityStrength(st, c), guard = R().unitAt(view.state, c.at);
      const head = h('div', { class: 'chead', style: `background:${plan.colors[c.owner].main};color:${plan.colors[c.owner].ink || '#fff'}` },
        h('span', { class: 'pop-n num', 'aria-label': 'Population' }, c.pop),
        h('div', { class: 'txt' }, h('h2', null, c.name), h('small', null, [mine ? '' : c.minor ? D.CITY_STATE_TYPES[c.minor].name + ' city-state' : foeName(c.owner), c.capital ? 'Capital' : '', mine && long() ? (c.capital ? '' : 'City') : 'Population ' + c.pop].filter(Boolean).join(' \u00b7 '))),
        mine && long() ? cityArrows(c) : null,
        glyphBtn('close', 'Close the city', () => on.deselect()));
      const body = [
        h('div', { class: 'defence', key: 'def' }, h('span', { class: 'num' }, `${c.hp}/${max} hp`), bar(c.hp / max, c.hp > max * .6 ? 'good' : c.hp > max * .3 ? 'mid' : 'bad'), h('span', { class: 'num' }, `Defence ${str.total}`)),
      ];
      if (mine) {
        const y = R().cityYields(st, c), act = canAct(), co = (view.orders.cities || {})[c.id] || {};
        body.push(yieldBlock(y), growth(c, y), focusBlock(st, c, y, act), queueBlock(st, c, y, act, co), long() ? buildLong(st, c, act, co) : buildBlock(st, c, act, co));
        if (long()) body.push(...Object.values(view.state.units).filter(u => u.at === c.at && u.owner === view.me).map(u => h('button', { type: 'button', class: 'guard', key: 'u' + u.id, onclick: () => on.selectUnit(u.id) }, icon(u.type, 26), h('span', null, D.UNITS[u.type].name + ' is in the city'), h('b', null, 'Select'))));
        else if (guard) body.push(h('button', { type: 'button', class: 'guard', key: 'guard', onclick: () => on.selectUnit(guard.id) }, icon(guard.type, 26), h('span', null, D.UNITS[guard.type].name + ' stands in the city'), h('b', null, 'Select')));
      } else if (c.minor) body.push(...minorCity(c));
      else {
        body.push(h('p', { class: 'hint', key: 'foe' }, long() ? (c.capital && c.founder === c.owner ? `Take this city and hold it for ${D.VICTORY.holdTurns} turns in a row to win the game.` : 'Bring it to 0 hp, then a unit that fights hand to hand can capture it.') : c.capital ? 'Take this city and you win the game. Only units that fight hand to hand can capture it.' : 'Bring it to 0 hp, then a unit that fights hand to hand can capture it.'));
        if (long() && R().strikeTiles(c).length > 1) body.push(h('p', { class: 'why', key: 'strike' }, `Its walls and its encampment each shoot at one unit within ${D.CITY.strikeRange} tiles every turn, the one with the fewest hp.`));
        else if (long() ? R().strikeTiles(c).length : c.buildings.some(b => D.BUILDINGS[b].strike)) body.push(h('p', { class: 'why', key: 'strike' }, `It has walls: each turn it shoots at one unit within ${D.CITY.strikeRange} tiles, the one with the fewest hp.`));
      }
      if (long()) {
        body.push(builtLong(c, mine));
        return h('section', { class: 'city panel', key: 'city' }, head, h('div', { class: 'scroll' }, body));
      }
      // The state keeps wonders per player and their yields go to the capital, so they are listed there.
      const built = c.buildings.concat(c.capital ? st.players[c.owner].wonders : []);
      if (built.length || mine) {
        body.push(h('section', { key: 'owned' }, h('h3', null, 'Built here'), built.length
          ? h('div', { class: 'owned' }, built.map(id => h('div', { class: 'own', key: id }, icon(id, 26), h('span', { class: 'txt' }, h('b', null, itemDef(id).name), h('small', null, effectText(id))))))
          : h('p', { class: 'hint' }, 'None yet.')));
      }
      return h('section', { class: 'city panel', key: 'city' + c.id }, head, h('div', { class: 'scroll' }, body));
    }
    function yieldBlock(y) {
      return h('section', { key: 'yields', class: 'yields' },
        h('div', { class: 'four' }, YIELDS.map(([k, , label]) => h('div', { class: 'yl y-' + k }, icon(k, 24), h('b', { class: 'num' }, k === 'f' ? signed(y.surplus) : y.total[k]), h('small', null, label)))),
        h('button', { type: 'button', class: 'more', 'aria-expanded': String(local.more), onclick: () => { local.more = !local.more; redraw(); } }, local.more ? 'Hide details' : 'Where does it come from?'),
        local.more ? h('div', { class: 'table' },
          h('div', { class: 'tr th' }, h('span', null, ''), YIELDS.map(([k]) => icon(k, 18))),
          partRows(y).map(r => h('div', { class: 'tr ' + (r.cls || '') }, h('span', null, r.label), YIELDS.map(([k]) => h('b', { class: 'num' }, r[k] ? (r.pct ? signed(r[k]) + '%' : r.plain ? r[k] : signed(r[k])) : '\u00b7'))))) : null);
    }
    // What Wealth or Research brings: "+5 gold".
    const madeText = y => { const p = y.parts.find(x => x.made); return p ? list(yText(p.made)) : '\u2013'; };
    function partRows(y) {
      const flat = y.parts.filter(p => p.y).map(p => Object.assign({ label: p.label }, p.y));
      const rows = flat.concat({ label: 'Citizens eat', f: -y.eat }, y.parts.filter(p => p.pct).map(p => Object.assign({ label: p.label, pct: true }, p.pct)), y.parts.filter(p => p.made).map(p => Object.assign({ label: p.label }, p.made)));
      rows.push({ label: 'Each turn', cls: 'sum', plain: true, f: y.surplus, p: y.total.p, g: y.total.g, s: y.total.s, c: y.total.c });
      return rows;
    }
    function growth(c, y) {
      const text = y.surplus > 0 ? `Grows in ${turnsText(y.turnsToGrow)}` : y.surplus < 0 ? 'Starving: change the focus to food' : 'Not growing';
      return h('div', { class: 'growth', key: 'growth' }, h('span', { class: y.surplus < 0 ? 'neg' : '' }, text), h('small', { class: 'num' }, `${c.food}/${y.growNeed} food`), bar(c.food / y.growNeed, 'food'));
    }
    function focusBlock(st, c, y, act) {
      const sum = z => JSON.stringify([z.surplus, z.total]), now = sum(y);
      const same = FOCUS.map(([id]) => {
        const t = Object.assign({}, c, { focus: id });
        t.worked = R().autoWork(st, t);
        return id !== c.focus && sum(R().cityYields(st, t)) === now;
      });
      return h('section', { key: 'focus' }, h('h3', null, 'Citizens work for'), h('div', { class: 'seg', role: 'group' }, FOCUS.map(([id, label, ic], i) =>
        h('button', { type: 'button', class: c.focus === id ? 'on' : same[i] ? 'same' : '', 'aria-pressed': String(c.focus === id), disabled: !act, onclick: () => on.cityOrder(c.id, { focus: id }) },
          ic ? icon(ic, 20) : h('span', { class: 'mix' }, YIELDS.map(([k]) => h('i', { class: 'bg-' + k }))), h('small', null, label)))),
        same.includes(true) ? h('p', { class: 'hint' }, 'The pale ones would change nothing right now.') : null);
    }
    // What goes into the orders: without buildings whose requirement is gone, with the one that a purchase finishes (for Undo).
    function setQueue(c, co, next) {
      const out = [];
      if (long()) {
        for (const id of next) if (requires(id).every(need => stands(c, need) || co.buy === need || out.includes(need))) out.push(id);
      } else for (const id of next) {
        const need = (D.BUILDINGS[id] || {}).needs;
        if (!need || c.buildings.includes(need) || co.buy === need || out.includes(need)) out.push(id);
      }
      on.cityOrder(c.id, { queue: (c.finished ? [c.finished] : []).concat(long() ? R().endlessLast(out) : out) });
    }
    function queueBlock(st, c, y, act, co) {
      const q = c.queue, set = next => setQueue(c, co, next), seen = {};
      let need = long() && y.total.p > 0 ? -c.overflow / y.total.p : -c.overflow;
      const used = {};
      const rows = q.map((id, i) => {
        const P = D.PROJECTS[id];
        if (P && P.endless) return h('div', { class: 'qi' + (i ? '' : ' first'), key: id }, icon(id, 30),
          h('div', { class: 'txt' }, h('b', null, P.name), h('small', { class: 'num' }, i ? 'After everything else' : madeText(y) + ' each turn, until you choose something')),
          glyphBtn('close', 'Remove', () => set(q.filter((_, j) => j !== i)), { disabled: !act }));
        const broken = long() && P ? R().repairTurns(st, c, P.district) : 0;
        const cost = R().itemCost(st, c, id), stored = used[id] ? 0 : c.stored[id] || 0;
        used[id] = true;
        const held = long() && R().waiting(st, c, id);       // finished, but there is no free tile to put it on
        // In the long game some cities are quicker with some things, so there the turns of each item are added up.
        const rate = long() ? R().towards(st, c, id, y.total.p) : y.total.p;
        need = long() ? need + broken + (held ? 0 : (cost - stored) / rate) : need + cost - stored;
        const turns = rate > 0 ? Math.max(1, Math.ceil(long() ? need : need / rate)) : Infinity;
        seen[id] = (seen[id] || 0) + 1;
        const swap = () => { const n = q.slice(); n[i - 1] = q[i]; n[i] = q[i - 1]; set(n); };
        return h('div', { class: 'qi' + (i ? '' : ' first'), key: id + seen[id] }, icon(id, 30),
          h('div', { class: 'txt' }, h('b', null, itemDef(id).name), h('small', { class: 'num' }, held ? `Finished, waits for a free ${D.UNITS[id].domain === 'sea' ? 'water ' : ''}tile` : turnsText(turns) + (D.DISTRICTS[id] ? spotText(st, c, id) : broken ? ` \u00b7 spaceport under repair for ${plural(broken, 'turn')}` : '')), i ? null : bar((stored + c.overflow) / cost, 'prod')),
          D.DISTRICTS[id] ? glyphBtn('pin', 'Choose the tile', () => on.startPlacing(c.id, id), { disabled: !act }) : null,
          i ? glyphBtn('up', 'Move up', swap, { disabled: !act || (long() ? requires(id).includes(q[i - 1]) : (D.BUILDINGS[id] || {}).needs === q[i - 1]) }) : null,
          glyphBtn('close', 'Remove', () => set(q.filter((_, j) => j !== i)), { disabled: !act }));
      });
      return h('section', { key: 'queue', class: 'making' }, h('h3', null, 'Production'), rows.length ? h('div', { class: 'queue' }, rows) : h('p', { class: 'call-text' }, 'Nothing yet. Tap something below to build it.'),
        co.buy ? h('div', { class: 'qi bought', key: 'bought' }, icon(co.buy, 30), h('div', { class: 'txt' }, h('b', null, itemDef(co.buy).name), h('small', null, `Bought for ${plan.paid[c.id]} gold`)),
          btn('', () => on.cityOrder(c.id, { buy: null }), { disabled: !act }, 'Undo')) : null);
    }
    function buildBlock(st, c, act, co) {
      const all = R().buildOptions(st, c).filter(o => o.kind === 'unit' || !c.queue.includes(o.id) && co.buy !== o.id);
      const tabs = [['unit', 'Units'], ['building', 'Buildings'], ['wonder', 'Wonders']];
      // Opens on the tab used last; before that on buildings, unless an enemy is in sight.
      const has = kind => all.some(o => o.kind === kind), foes = R().unitsOf(st, 1 - view.me).some(u => view.visible[u.at]);
      const tab = local.tab || (foes || !has('building') ? 'unit' : 'building');
      const shown = all.filter(o => o.kind === tab);
      return h('section', { key: 'build', class: 'build' },
        h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), class: tab === id ? 'on' : '', onclick: () => { local.tab = id; redraw(); } }, label, ' ', h('span', { class: 'num cnt' }, all.filter(o => o.kind === id).length)))),
        shown.length ? shown.map(o => {
          // Not possible yet, but it can wait in the queue: a settler for its population, a building behind the one it needs.
          const need = (D.BUILDINGS[o.id] || {}).needs, canAdd = o.ok || o.queue || !!need && co.buy === need;
          const poor = o.buy > plan.my.gold, canBuy = act && o.ok && !poor && !co.buy;
          const text = o.ok ? effectText(o.id) : !canAdd ? o.why : need ? 'Comes after ' + D.BUILDINGS[need].name : `Waits in the queue for population ${D.SETTLER.minPop}`;
          return h('div', { class: 'opt' + (canAdd ? '' : ' no'), key: o.id },
            h('button', { type: 'button', class: 'add', disabled: !act || !canAdd, onclick: () => setQueue(c, co, c.queue.concat(o.id)) }, icon(o.id, 32),
              h('span', { class: 'txt' }, h('b', null, o.name), h('small', null, text)), h('span', { class: 'tn num' }, Number.isFinite(o.turns) && o.turns < 100 ? plural(o.turns, 'turn') : '\u2013')),
            o.kind === 'wonder' ? null : h('button', { type: 'button', class: 'buy', disabled: !canBuy, 'aria-label': `Buy ${o.name} for ${o.buy} gold`, onclick: () => on.cityOrder(c.id, { buy: o.id }) }, h('small', null, 'Buy'), h('span', { class: 'num' + (poor ? ' neg' : '') }, icon('g', 16), o.buy)));
        }) : h('p', { class: 'hint' }, tab === 'wonder' ? 'No wonder to build now. New techs unlock them.' : 'Nothing left to build now. New techs unlock more.'));
    }

    // ---- City in the long game: everything in groups, what can't be built yet folded away ----
    const stands = (c, id) => c.buildings.includes(id) || !!c.districts && c.districts[id] !== undefined;
    function cityArrows(c) {
      const all = R().citiesOf(view.state, view.me), i = all.findIndex(x => x.id === c.id);
      const go = step => () => on.selectCity(all[(i + step + all.length) % all.length].id);
      return all.length > 1 ? [glyphBtn('prev', 'Previous city', go(-1)), glyphBtn('next', 'Next city', go(1))] : null;
    }
    const spotsOf = (st, c, id) => once('spots' + c.id + id, () => R().districtSpots(st, c, id));
    // Where a district will stand: the chosen tile if it is still good, otherwise the best one.
    function spotText(st, c, id) {
      const spots = spotsOf(st, c, id), want = (c.place || {})[id], s = spots.find(x => x.tile === want) || spots[0];
      return s ? ' \u00b7 ' + (yText(s.y).join(', ') || 'no extra yields') : ' \u00b7 no tile for it now';
    }
    function buildLong(st, c, act, co) {
      const all = once('options' + c.id, () => R().buildOptions(st, c)).filter(o => o.kind === 'unit' || !c.queue.includes(o.id) && co.buy !== o.id);
      const tabs = [['building', 'City'], ['unit', 'Units'], ['wonder', 'Wonders']], KIND = { district: 'building', project: 'wonder' };
      const tabOf = o => o.gives ? 'building' : KIND[o.kind] || o.kind, can = o => o.ok || o.queue || o.waits.length > 0 && o.waits.every(n => co.buy === n || c.queue.includes(n));
      // Opens on the tab used last, before that on the city's own things, unless an enemy is near this city.
      const foes = Object.values(st.units).some(u => u.owner !== view.me && view.visible[u.at] && R().isMilitary(u) && FT.hex.dist(u.at, c.at) < 5), has = kind => all.some(o => tabOf(o) === kind && can(o));
      const tab = local.tab || (foes || !has('building') ? 'unit' : 'building'), mine = all.filter(o => tabOf(o) === tab);
      const used = Object.keys(c.districts || {}).length + c.queue.filter(id => D.DISTRICTS[id]).length, limit = R().districtLimit(st, c);
      const group = o => {
        if (o.kind === 'district') return ['d', `Districts, ${Math.min(used, limit)} of ${limit} used`];
        if (o.kind === 'building') { const d = D.BUILDINGS[o.id].district; return d ? [d, D.DISTRICTS[d].name] : ['city', 'City centre']; }
        if (o.kind === 'unit') { const u = D.UNITS[o.id]; return u.cls === 'civilian' || u.cls === 'recon' ? ['civ', 'Civilians and scouts'] : u.domain === 'sea' ? ['sea', 'Ships'] : u.domain === 'air' ? ['air', 'Aircraft'] : ['land', 'Army']; }
        return o.gives ? ['e', 'Instead of building'] : o.kind === 'project' ? ['p', 'Projects'] : ['w', 'Wonders, one of each in the world'];
      };
      const groups = new Map();
      for (const o of mine.filter(can)) { const [k, name] = group(o); if (!groups.has(k)) groups.set(k, { name, items: [] }); groups.get(k).items.push(o); }
      const later = mine.filter(o => !can(o)), order = ['p', 'd', 'city', 'land', 'sea', 'air'].filter(k => groups.has(k));
      const keys = order.concat([...groups.keys()].filter(k => !order.includes(k)));
      const option = o => {
        const ok = can(o), missing = o.waits[0], district = o.kind === 'district', buys = o.buy !== null;
        const poor = o.buy > plan.my.gold, spots = district ? spotsOf(st, c, o.id) : null, canBuy = act && o.ok && !poor && !co.buy;
        const text = !ok ? o.why : !o.ok && missing ? 'Comes after ' + itemDef(missing).name : !o.ok && o.id === 'settler' ? `Waits in the queue for population ${D.SETTLER.minPop}`
          : district ? (spots.length ? 'Best tile: ' + (yText(spots[0].y).join(', ') || 'no extra yields') : 'No tile for it now') : effectText(o.id);
        return h('div', { class: 'opt' + (ok ? '' : ' no'), key: o.id },
          h('button', { type: 'button', class: 'add', disabled: !act || !ok, title: district ? itemDef(o.id).text : effectText(o.id), onclick: () => setQueue(c, co, c.queue.concat(o.id)) }, icon(o.id, 32),
            h('span', { class: 'txt' }, h('b', null, o.name), h('small', null, text)), h('span', { class: 'tn num' }, o.gives ? list(yText(o.gives)) || '\u2013' : Number.isFinite(o.turns) && o.turns !== null && o.turns < 100 ? plural(o.turns, 'turn') : '\u2013')),
          district && ok ? h('button', { type: 'button', class: 'buy pin', disabled: !act, 'aria-label': `Choose the tile for ${o.name}`, onclick: () => on.startPlacing(c.id, o.id) }, line(GLYPH.pin, 18), h('small', null, 'Tile')) : null,
          buys && ok ? h('button', { type: 'button', class: 'buy', disabled: !canBuy, 'aria-label': `Buy ${o.name} for ${o.buy} gold`, onclick: () => on.cityOrder(c.id, { buy: o.id }) }, h('small', null, 'Buy'), h('span', { class: 'num' + (poor ? ' neg' : '') }, icon('g', 16), o.buy)) : null);
      };
      const full = tab === 'building' && used >= limit && later.some(o => o.kind === 'district'), P = D.DISTRICT.popPer;
      return h('section', { key: 'build', class: 'build' },
        h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), class: tab === id ? 'on' : '', onclick: () => { local.tab = id; redraw(); } }, label, ' ', h('span', { class: 'num cnt' }, all.filter(o => tabOf(o) === id && can(o)).length)))),
        keys.length ? keys.map(k => h('div', { class: 'grp', key: k }, keys.length > 1 || k !== 'land' ? h('h4', null, groups.get(k).name) : null, groups.get(k).items.map(option)))
          : h('p', { class: 'hint' }, tab === 'wonder' ? 'No wonder to build now. New techs unlock them.' : 'Nothing to build now. New techs unlock more.'),
        full ? h('p', { class: 'hint', key: 'full' }, `One more district at population ${(Math.floor(c.pop / P) + 1) * P}.`) : null,
        later.length ? h('button', { type: 'button', class: 'more fold', key: 'fold', 'aria-expanded': String(local.later), onclick: () => { local.later = !local.later; redraw(); } }, line(GLYPH[local.later ? 'fold' : 'next'], 16), `Not possible yet (${later.length})`) : null,
        later.length && local.later ? h('div', { class: 'grp', key: 'later' }, later.map(option)) : null);
    }
    function builtLong(c, mine) {
      const parts = mine ? yieldsOf(c).parts : [], all = Object.keys(c.districts || {}).concat(c.buildings, c.wonders || []);
      const text = id => {
        if (!D.DISTRICTS[id]) return effectText(id);
        const wait = R().repairTurns(view.state, c, id);
        if (wait) return `Pillaged, works again in ${plural(wait, 'turn')}`;
        const p = parts.find(x => !x.pct && x.y && x.label === D.DISTRICTS[id].name);
        return p ? list(yText(p.y)) : '';
      };
      return h('section', { key: 'owned' }, all.length ? h('button', { type: 'button', class: 'more fold', 'aria-expanded': String(local.built), onclick: () => { local.built = !local.built; redraw(); } }, line(GLYPH[local.built ? 'fold' : 'next'], 16), `Built here (${all.length})`) : h('p', { class: 'hint' }, 'Nothing built here yet.'),
        !all.length ? null : local.built ? h('div', { class: 'owned', key: 'list' }, all.map(id => h('div', { class: 'own', key: id }, icon(id, 26), h('span', { class: 'txt' }, h('b', null, itemDef(id).name), h('small', null, text(id))))))
          : h('div', { class: 'chips', key: 'chips' }, all.map(id => h('span', { key: id, title: itemDef(id).name }, icon(id, 28)))));
    }
    // A city-state: what it gives and who stands well with it.
    function minorCity(c) {
      const info = envoys().find(s => s.city === c.id);
      return [info ? stateCard(info, true) : null, btn('', () => on.openPanel('states'), { key: 'all' }, 'All city-states'),
        h('p', { class: 'hint', key: 'foe' }, 'City-states attack nobody. Win them with envoys, or capture them like any city.')];
    }
    // Which tile for a district: the map shows the yields, this list says where they come from.
    function placingPanel(p) {
      const st = plan.state, c = st.cities[p.city], def = D.DISTRICTS[p.id], spots = p.spots || spotsOf(st, c, p.id), want = (c.place || {})[p.id];
      const ground = i => { const t = st.tiles[i]; return D.TERRAIN[t.t].name + [t.f && D.FEATURES[t.f].name, t.imp && D.IMPROVEMENTS[t.imp].name].filter(Boolean).map(x => ', ' + x.toLowerCase()).join(''); };
      const why = s => (s.parts.length > 1 ? s.parts.map(x => x.label + ' ' + yText(x.y).join(', ')).join(' \u00b7 ') : '');
      // Where every tile gives the same, a list of them says nothing: then it is only about the place on the map.
      const same = spots.every(s => yText(s.y).join() === yText(spots[0].y).join()), shown = same ? [] : spots.slice(0, 5);
      return h('section', { class: 'city panel placing', key: 'placing' },
        h('div', { class: 'phead' }, icon(p.id, 36), h('div', { class: 'txt' }, h('h3', null, 'Tile for the ' + def.name.toLowerCase()), h('small', null, c.name)), glyphBtn('close', 'Back to the city', () => on.cancelPlacing())),
        h('div', { class: 'scroll' },
          h('p', { class: 'hint' }, !spots.length ? 'No tile in this city can take it now.' : same ? `Tap a bright tile on the map. It gives ${list(yText(spots[0].y)) || 'the same'} on any of them. An improvement there is lost.` : 'Tap a tile on the map or one of these. An improvement there is lost.'),
          shown.map((s, i) => h('button', { type: 'button', class: 'spot' + (s.tile === want ? ' on' : ''), key: s.tile, onclick: () => on.placeDistrict(c.id, p.id, s.tile) },
            h('b', { class: 'num' }, yText(s.y).join(', ') || 'No extra yields', i ? null : h('em', null, 'best')), h('small', null, ground(s.tile)), why(s) ? h('small', null, why(s)) : null)),
          btn('main', () => {
            const co = (view.orders.cities || {})[c.id] || {};
            on.placeDistrict(c.id, p.id, null);
            if (!c.queue.includes(p.id)) setQueue(c, co, c.queue.concat(p.id));
          }, { key: 'auto', disabled: !spots.length }, 'Choose for me'),
          h('button', { type: 'button', class: 'more', key: 'what', 'aria-expanded': String(local.spot), onclick: () => { local.spot = !local.spot; redraw(); } }, local.spot ? 'Hide' : 'What does it do?'),
          local.spot ? h('p', { class: 'hint', key: 'text' }, def.text) : null));
    }

    // ---- Policies, City-states, Victory: one frame, three pages ----
    function frame(id, title, hint, side, body) {
      const close = () => on.openPanel(null);
      return h('div', { class: 'veil', key: 'panel', onclick: e => { if (e.target === e.currentTarget) close(); } },
        h('section', { class: 'sheet panel ' + id, key: id, role: 'dialog', 'aria-label': title },
          h('div', { class: 'thead' }, h('h2', null, title), h('p', { class: 'hint' }, hint), side, turnAndClock(), glyphBtn('close', 'Close', close)), body));
    }
    function policiesPanel(inc) {
      const all = R().cultured(plan.state, view.me), my = plan.my, cost = nextPolicy(), free = my.freePolicies || 0, act = canAct();
      const before = new Set(view.state.players[view.me].policies || []), ready = canAdopt();
      const wait = inc.c > 0 ? Math.ceil((cost - my.culture) / inc.c) : Infinity;
      const purse = all ? h('div', { class: 'purse' }, h('span', null, icon('s', 22), h('b', { class: 'num' }, signed(inc.extra || 0)), h('small', null, 'science from culture'))) : h('div', { class: 'purse' }, h('span', null, icon('c', 22), h('b', { class: 'num' }, free ? plural(free, 'free policy').replace('policys', 'policies') : `${my.culture}/${cost}`), h('small', null, free || ready ? 'You can adopt one' : wait < 100 ? 'Next one in ' + turnsText(wait) : 'Culture pays for them')), free ? null : bar(my.culture / cost, 'cult'));
      const body = keep('policies', view.me, () => h('div', { class: 'trees', key: 'trees' }, policies().map(t => {
        const kids = railOf(t.tree), got = t.items.filter(x => x.have).length, bonus = D.POLICY_TREES[t.tree];
        return h('section', { class: 'ptree' + (t.open ? '' : ' shut') + (t.done ? ' done' : ''), key: t.tree },
          h('header', null, h('h3', null, t.name), h('small', { class: 'num' }, t.open ? `${got} of ${t.items.length}` : `Opens in the ${D.ERAS[bonus.era]} era`)),
          t.items.map((x, i) => {
            const fresh = x.have && !before.has(x.id), can = act && (fresh || x.ok), state = x.have ? (fresh ? 'fresh' : 'have') : x.ok ? 'ok' : 'no';
            return h('button', { type: 'button', class: 'pol ' + state, key: x.id, disabled: !can, 'aria-pressed': String(!!x.have), title: !x.have && !x.ok && x.why ? x.why : undefined, onclick: () => on.policy(x.id) },
              rail(kids, i, t.items), h('span', { class: 'txt' }, h('b', null, x.name), h('small', null, x.text.replace(/\.$/, '')),
                fresh ? h('em', null, 'Adopted now. Tap to undo.') : x.ok && act ? h('em', null, 'Adopt') : null));
          }),
          h('footer', null, h('small', null, h('b', null, t.done ? 'Finished: ' : 'All five: '), (bonus.text || '').replace(/\.$/, ''))));
      })));
      return frame('policies', 'Policies', all ? 'You have all policies. Your culture now counts as science.' : act ? 'A policy lasts for the whole game. Once you have all of them, culture becomes science.' : 'This turn has ended. You can choose again next turn.', purse, h('div', { class: 'scroll' }, body));
    }
    // The line beside the five policies of a tree, like a branch picture: lane 0 and 1, which lines pass each row.
    const rails = {};
    function railOf(id) {
      if (rails[id]) return rails[id];
      const items = D.POLICY_TREES[id].items, lane = [], ways = [], first = new Set();
      items.forEach((p, i) => {
        const from = D.POLICIES[p].needs.map(n => items.indexOf(n));
        lane[i] = !from.length ? 0 : first.has(from[0]) ? 1 : lane[from[0]];
        from.forEach((a, k) => { first.add(a); ways.push({ a, b: i, lane: k ? lane[a] : lane[i] }); });
      });
      return rails[id] = { lane, ways };
    }
    function rail({ lane, ways }, i, items) {
      const X = [9, 24], lines = [];
      for (const w of ways) {
        const la = X[lane[w.a]], lb = X[lane[w.b]], x = X[w.lane], cls = items[w.a].have ? 'got' : '';
        const d = i === w.a ? (la === x ? `M${x} 50V100` : `M${la} 50C${la} 80 ${x} 70 ${x} 100`) : i === w.b ? (x === lb ? `M${x} 0V50` : `M${x} 0C${x} 30 ${lb} 20 ${lb} 50`) : i > w.a && i < w.b ? `M${x} 0V100` : '';
        if (d) lines.push(h('path', { d, class: cls, key: w.a + '-' + w.b }));
      }
      return h('span', { class: 'rail', 'aria-hidden': 'true' }, h('svg', { viewBox: '0 0 40 100', preserveAspectRatio: 'none' }, lines), h('i', { style: `left:${X[lane[i]] - 7}px` }, items[i].have ? line(GLYPH.check, 10) : null));
    }

    function statesPanel() {
      const all = envoys(), n = plan.my.freeEnvoys || 0, total = D.CITY_STATE.pairs * 2, prog = (plan.my.envoyProgress || 0) / (D.ENVOY.every * 100);
      const purse = h('div', { class: 'purse' }, h('span', null, line(GLYPH.states, 20), h('b', { class: 'num' }, n), h('small', null, n === 1 ? 'envoy to send' : 'envoys to send')), n ? null : bar(prog, 'cult'));
      return frame('states', 'City-states', canAct() ? 'Send envoys for bonuses. Whoever has more, and at least ' + D.ENVOY.suzerain + ', becomes suzerain.' : 'This turn has ended. You can send envoys next turn.', purse,
        h('div', { class: 'scroll' }, keep('states', view.me, () => h('div', { class: 'cards', key: 'cards' }, all.map(s => stateCard(s, false)),
          all.length < total ? h('p', { class: 'hint', key: 'rest' }, all.length ? `There are more city-states to find: you know ${all.length}.` : 'You have not met a city-state yet. Explore the map to find them.') : null))));
    }
    const TYPE_ICON = { scientific: 's', industrial: 'p', trade: 'g', cultural: 'c', militaristic: 'barracks', maritime: 'docks' };
    function stateCard(s, small) {
      const c = view.state.cities[s.city], me = view.me, sent = (view.orders.envoys || []).filter(x => +x === +s.city).length, n = plan.my.freeEnvoys || 0, act = canAct();
      const who = s.suzerain === null || s.suzerain === undefined ? 'Nobody is suzerain' : s.suzerain === me ? 'You are suzerain' : foeName(s.suzerain) + ' is suzerain';
      return h('section', { class: 'cs' + (s.suzerain === me ? ' mine' : s.suzerain === 1 - me ? ' theirs' : ''), key: 's' + s.city },
        small ? null : h('header', null, icon(TYPE_ICON[s.type], 34), h('div', { class: 'txt' }, h('h3', null, s.name), h('small', null, D.CITY_STATE_TYPES[s.type].name)),
          c ? glyphBtn('pin', 'Show on the map', () => { on.openPanel(null); on.goTo(c.at); }) : null),
        h('div', { class: 'send' },
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[me].main }), 'You ', h('b', { class: 'num' }, s.mine)),
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[1 - me].main }), h('span', { class: 'nm' }, foeName(1 - me)), ' ', h('b', { class: 'num' }, s.theirs)),
          act && sent ? glyphBtn('minus', 'Take an envoy back', () => on.envoy(s.city, -1)) : null,
          act && (n > 0 || sent) ? btn('', () => on.envoy(s.city, 1), { disabled: n < 1, key: 'send', 'aria-label': 'Send an envoy to ' + s.name }, sent ? `Sent ${sent}` : small ? 'Send' : 'Send envoy') : null),
        h('ul', null, s.bonuses.map(b => h('li', { class: b.on ? 'on' : '', key: b.at }, h('b', { class: 'num' }, b.at), h('span', null, b.text.replace(/\.$/, '')))),
          h('li', { class: 'uni' + (s.suzerain === me ? ' on' : ''), key: 'u' }, h('b', null, line(GLYPH.realm, 15)), h('span', null, String(s.unique).replace(/\.$/, ''), h('small', null, who)))));
    }

    const WAY_ICON = { conquest: 'swordsman', space: 'spaceport' };
    function victoryPanel() {
      const me = view.me, foe = 1 - me, mine = ways(me), theirs = ways(foe), red = alarms();
      const name = foeName(foe), side = (who, color, w, hot) => h('div', { class: 'pace' + (hot ? ' hot' : '') }, h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + color }), h('span', { class: 'nm' }, who)),
        h('span', { class: 'bar' }, h('span', { style: `transform:scaleX(${Math.max(0, Math.min(1, w.pct / 100)).toFixed(3)});background:${hot ? 'var(--bad)' : color}` })), h('b', { class: 'num' }, Math.round(w.pct) + '%'));
      return frame('victory', 'Victory', 'The first to finish one of these wins. There is no turn limit.', null, h('div', { class: 'scroll' },
        red.length ? h('p', { class: 'alarm', key: 'alarm' }, `${name} is close to winning: ${list(red.map(w => w.name.toLowerCase()))}.` + (red.some(w => w.id === 'space') ? ' ' + R().spaceRace(plan.state, foe).stop : '')) : null,
        h('div', { class: 'cards', key: 'cards' }, mine.map(w => {
          const t = theirs.find(x => x.id === w.id) || w, hot = close(t);
          return h('section', { class: 'way' + (hot ? ' hot' : ''), key: w.id },
            h('header', null, WAY_ICON[w.id] ? icon(WAY_ICON[w.id], 36) : null, h('div', { class: 'txt' }, h('h3', null, w.name), h('small', null, w.text))),
            side('You', plan.colors[me].main, w, false), side(name, plan.colors[foe].main, t, hot),
            w.steps && w.steps.length ? h('div', { class: 'steps' }, h('div', { class: 'step head' }, h('span', null, 'Steps'), h('small', null, 'You'), h('small', { class: 'nm' }, name)),
              stepsOf(w, t).map(([text, a, b], i) => h('div', { class: 'step', key: i }, h('span', null, text), a, b))) : null);
        })),
        view.phase !== 'over' ? h('div', { class: 'giveup', key: 'resign' }, btn('quiet', () => on.resign(), null, 'Resign\u2026')) : null));       // the app asks once more
    }
    const tick = (done, sofar) => h('i', { class: 'tick' + (done ? ' on' : ''), 'aria-label': done ? 'done' : sofar || 'not yet' }, done ? line(GLYPH.check, 15) : sofar || '\u2013');
    // Each row stands for both players, so what differs between them (the city to take, how far it is) goes into their own column.
    function stepsOf(w, t) {
      const theirs = t.steps || [];
      if (w.id === 'conquest') return [['Take the first capital of the other', tick(w.steps[0].done), tick(theirs[0] && theirs[0].done)],
        ['Turns held in a row', tick(w.done >= w.total, `${w.done}/${w.total}`), tick(t.done >= t.total, `${t.done}/${t.total}`)]];
      const pct = s => (/\((\d+%)\)$/.exec(s ? s.text : '') || [])[1];
      return w.steps.map((s, i) => [s.text.replace(/ \(\d+%\)$/, ''), tick(s.done, pct(s)), tick(theirs[i] && theirs[i].done, pct(theirs[i]))]);
    }

    // ---- Tech tree ----
    function techTree(sci) {
      const TREE = tree();
      const { me } = view, st = plan.state, my = plan.my, act = canAct();
      const order = my.research ? [my.research].concat(my.queue) : [], when = techTurns(order, sci);
      const W = root.innerWidth, H = root.innerHeight, pitch = Math.max(long() ? 200 : 172, Math.min(232, Math.floor((W - 32) / TREE.cols))), card = pitch - 32;
      const top = 34, rowH = Math.max(long() ? 138 : 130, Math.min(200, Math.floor((H - 60 - top - 20) / ROWS))), cardH = Math.min(rowH - 14, long() ? 160 : 132);
      const X = c => c * pitch, Y = r => top + r * rowH, mid = r => Y(r) + cardH / 2;
      const learned = new Set(my.techs), queued = new Set(order), find = long() ? local.find.trim().toLowerCase() : '';
      const picture = () => {
      const paths = TREE.edges.map(e => {
        const x0 = X(e.a.c) + card, x1 = X(e.b.c), ya = mid(e.a.r), yb = mid(e.b.r);
        const slot = 6 + e.a.r * 5;
        let d = `M${x0} ${ya}`;
        if (e.via === 'a') d += ya === yb ? '' : `H${x1 - 32 + slot}V${yb}`;
        else if (e.via === 'b') d += `H${x0 + slot}V${yb}`;
        else { const g = Y(Math.max(e.a.r, e.b.r)) - 7; d += `H${x0 + slot}V${g}H${x1 - 32 + slot}V${yb}`; }
        const cls = learned.has(e.from) ? 'got' : queued.has(e.from) && queued.has(e.to) ? 'plan' : '';
        return { cls, node: h('path', { class: 'edge ' + cls, d: d + `H${x1}`, key: e.from + e.to }) };
      });
      // Lines that matter most are drawn last, on top.
      const drawn = ['', 'got', 'plan'].flatMap(cls => paths.filter(p => p.cls === cls).map(p => p.node));
      const cards = TREE.ids.map(id => {
        const t = D.TECHS[id], p = TREE.pos[id], at = order.indexOf(id), known = learned.has(id);
        const cost = R().techCost(st, me, id), have = my.progress[id] || 0, open = !known && R().canResearch(st, me, id);
        // Not in the queue: the turns count everything that has to be learned before it too.
        const path = known || at >= 0 ? [] : R().techPath(st, me, id), turns = at >= 0 ? when[at] : techTurns(path, sci).pop();
        const items = unlocks(id);
        const meta = known ? 'Learned' : `${cost} science` + (sci > 0 ? ', ' + (turns < 100 ? plural(turns, 'turn') : '100+ turns') : '');
        const old = !known && cost < t.cost;
        const tip = open => { local.tip = open ? id : null; redraw(); };
        return h('div', { key: id, class: 'tcell' + (find ? found(id, find) ? ' hit' : ' miss' : ''), style: `left:${X(p.c)}px;top:${Y(p.r)}px;width:${card}px;height:${cardH}px`,
          onpointerenter: e => { if (e.pointerType === 'mouse') tip(true); }, onpointerleave: e => { if (e.pointerType === 'mouse') tip(false); } },
        h('button', { type: 'button', class: 'tech ' + (known ? 'known' : at >= 0 ? 'queued' : open ? 'open' : 'far') + (at === 0 ? ' cur' : ''), disabled: known || !act,
          onclick: e => { if (!(local.drag && local.drag.moved)) on.research(id, local.append || e.shiftKey); } },
          h('b', { class: 'tname' }, t.name), h('small', { class: 'num meta' + (old ? ' pos' : '') }, meta),
          long() ? gives(id, t, items, card, cardH) : [
            items.map(k => h('span', { class: 'unl' }, icon(k, 18), h('span', null, itemDef(k).name))),
            boostText(t).map(s => h('span', { class: 'unl boost' }, s))],
          at >= 0 ? h('span', { class: 'qn num' }, at + 1) : null, have && !known ? bar(have / cost, 'sci') : null),
        items.length || long() ? h('button', { type: 'button', class: 'tinfo', 'aria-label': 'What ' + t.name + ' gives', onclick: () => tip(local.tip !== id) }, h('i', null, 'i')) : null);
      });
      return [TREE.eras.map((e, i) => h('div', { class: 'era' + (i % 2 ? ' odd' : ''), style: `left:${X(e.from) - 16}px;width:${e.cols * pitch}px`, key: e.name }, h('span', null, e.name))),
        h('svg', { class: 'edges', width: X(TREE.cols) - 32, height: Y(ROWS - 1) + cardH, 'aria-hidden': 'true' }, drawn), cards];
      };
      return h('section', { class: 'techs', key: 'techs', role: 'dialog', 'aria-label': 'Tech tree' },
        h('div', { class: 'thead' }, h('h2', null, 'Tech tree'),
          h('p', { class: 'hint' }, act ? 'Tap a tech to research it and everything it needs first. The turns count all of that.' : view.phase === 'over' ? '' : 'This turn has ended. You can choose again next turn.'),
          long() && mouse && W >= 1000 ? h('input', { class: 'find', type: 'search', key: 'find', placeholder: 'Search', 'aria-label': 'Search the tech tree', autocomplete: 'off', spellcheck: 'false', value: local.find,
            oninput: e => { local.find = e.currentTarget.value; redraw(); showFound(0); },
            onkeydown: e => {
              if (e.key === 'Enter') showFound(1);
              else if (e.key === 'Escape' && local.find) { e.currentTarget.value = local.find = ''; e.stopPropagation(); redraw(); }
            } }) : null,
          turnAndClock(),
          btn(local.append ? 'on tog' : 'tog', () => { local.append = !local.append; redraw(); }, { 'aria-pressed': String(local.append) }, 'Add to queue'),
          glyphBtn('close', 'Close the tech tree', () => on.openTech(false))),
        h('div', Object.assign({ class: 'tscroll' }, treeMouse), h('div', { class: 'tcanvas', style: `width:${X(TREE.cols) - 32}px;height:${Y(ROWS - 1) + cardH}px` },
          long() ? keep('techs', [W, H, find].join('|'), () => h('div', { key: 'picture' }, picture())) : picture(), techTip(X, Y, cardH, X(TREE.cols) - 32))));
    }
    const unlocks = id => [D.UNITS, D.BUILDINGS, D.WONDERS, D.DISTRICTS, D.IMPROVEMENTS, D.PROJECTS].flatMap(set => Object.keys(set).filter(k => set[k].tech === id));
    const reveals = id => Object.keys(D.RESOURCES).filter(r => D.RESOURCES[r].reveal === id);
    // What a card of the long game shows: names while they fit, otherwise only the pictures. The full text is in the tip.
    function gives(id, t, items, card, cardH) {
      const text = boostText(t).concat(reveals(id).map(r => 'Shows ' + D.RESOURCES[r].name.toLowerCase() + ' on the map')).join('. ');
      const wrap = (s, w) => Math.ceil(s.length * w / (card - 24)), room = Math.floor((cardH - 34 - 18 * wrap(t.name + '  ', 7.2)) / 18);
      const names = items.length + Math.min(2, wrap(text, 6.4)) <= room, left = Math.max(1, room - (names ? items.length : items.length ? 2 : 0));
      return [names ? items.map(k => h('span', { class: 'unl' }, icon(k, 18), h('span', null, itemDef(k).name))) : items.length ? h('span', { class: 'pics' }, items.map(k => h('span', { title: itemDef(k).name }, icon(k, 26)))) : null,
        text ? h('span', { class: 'unl boost' }, h('span', { class: 'cut', style: `-webkit-line-clamp:${left}` }, text)) : null];
    }
    const found = (id, find) => [D.TECHS[id].name].concat(unlocks(id).map(k => itemDef(k).name), reveals(id).map(r => D.RESOURCES[r].name)).some(n => n.toLowerCase().includes(find));
    // Brings the first hit into the middle, or the next one after it (Enter).
    function showFound(step) {
      const find = local.find.trim().toLowerCase(), box = el.querySelector('.tscroll'), T = tree();
      if (!find || !box) return;
      const hits = T.ids.filter(id => found(id, find)).sort((a, b) => T.pos[a].c - T.pos[b].c || T.pos[a].r - T.pos[b].r);
      if (!hits.length) return;
      local.hit = step ? (local.hit + 1) % hits.length : 0;
      const cell = [...el.querySelectorAll('.tcell.hit')].sort((a, b) => a.offsetLeft - b.offsetLeft || a.offsetTop - b.offsetTop)[local.hit];
      if (cell) box.scrollLeft = cell.offsetLeft - (box.clientWidth - cell.offsetWidth) / 2;
    }
    // What the things on a card do: for the mouse on hover, for a finger behind the small "i".
    function techTip(X, Y, cardH, width) {
      const TREE = tree();
      const id = local.tip, items = id ? unlocks(id) : [];
      if (!items.length && !(id && long())) return null;
      const p = TREE.pos[id], low = p.r > 2, cheaper = !plan.my.techs.includes(id) && R().techCost(plan.state, view.me, id) < D.TECHS[id].cost;
      return h('div', { class: 'ttip panel', key: 'tip', style: `left:${Math.min(X(p.c), width - 280)}px;top:${low ? Y(p.r) - 6 : Y(p.r) + cardH + 6}px` + (low ? ';transform:translateY(-100%)' : '') },
        items.map(k => h('div', { class: 'own', key: k }, icon(k, 28), h('span', { class: 'txt' }, h('b', null, itemDef(k).name),
          h('small', null, long() ? longTip(k) : `${effectText(k)}. Costs ${itemDef(k).cost} production${itemDef(k).needs ? ', needs ' + D.BUILDINGS[itemDef(k).needs].name : ''}.`)))),
        long() ? boostText(D.TECHS[id]).concat(reveals(id).map(r => 'Shows ' + D.RESOURCES[r].name.toLowerCase() + ' on the map')).map(s => h('p', { class: 'pos', key: s }, s)) : null,
        cheaper ? h('small', { class: 'pos' }, 'Cheaper to learn: the other player already knows it.') : null);
    }
    function longTip(k) {
      const d = itemDef(k), needs = requires(k).map(n => itemDef(n).name);
      return effectText(k) + '.' + (D.IMPROVEMENTS[k] || d.endless ? '' : ` Costs ${R().itemCost(plan.state, R().citiesOf(plan.state, view.me)[0] || { owner: view.me, buildings: [], stored: {} }, k)} production${needs.length ? ', needs ' + list(needs) : ''}.`) + (d.nearText ? ' ' + d.nearText + '.' : '');
    }
    // With a mouse the tree moves by wheel and by dragging. Fingers and trackpads scroll it by themselves.
    const treeMouse = {
      onwheel(e) {
        const box = e.currentTarget;
        if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || box.scrollHeight > box.clientHeight + 1) return;
        box.scrollLeft += e.deltaY * (e.deltaMode ? 30 : 1);
        e.preventDefault();
      },
      onpointerdown(e) { local.drag = e.pointerType === 'mouse' && e.button === 0 ? { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop, moved: false } : null; },
      onpointermove(e) {
        const d = local.drag;
        if (!d || !(e.buttons & 1)) return;
        if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 6) d.moved = true;
        if (d.moved) { e.currentTarget.scrollLeft = d.left + d.x - e.clientX; e.currentTarget.scrollTop = d.top + d.y - e.clientY; }
      },
      onpointerup() { setTimeout(() => { local.drag = null; }); },      // after the click that follows
    };
    function showCurrentTech() {
      const box = el.querySelector('.tscroll'), cur = el.querySelector('.tech.cur') || el.querySelector('.tech.open');
      if (box && cur) box.scrollLeft = Math.max(0, cur.parentNode.offsetLeft - 200);
    }

    // ---- The one big button ----
    function action() {
      const n = view.next || { kind: 'end', label: 'End turn' };
      if (view.phase === 'over') return null;
      const idle = view.phase === 'playing' || n.kind === 'waiting' || view.phase === 'waiting';
      const label = view.phase === 'playing' ? 'The turn is playing\u2026' : n.label;
      return h('div', { class: 'act' },
        !idle && n.kind !== 'end' ? btn('now', () => on.endTurn(), { key: 'now' }, 'End turn now') : null,
        btn('main next k-' + (idle ? 'idle' : n.kind), () => on.next(), { key: 'next', disabled: idle }, label));
    }

    function draw() {
      const orders = long() ? JSON.stringify(view.orders) : '';
      if (!long() || planState !== view.state || planKey !== orders) { plan = makePlan(); planKey = orders; planState = view.state; planNo++; facts = {}; }
      el.classList.toggle('long', long());
      const inc = incomeOf(), sel = view.selected;
      const key = sel ? JSON.stringify(sel) : '';
      let opened = false;
      if (key !== local.selection) {
        local.selection = key; local.armed = null; local.acts = false;
        opened = true;
      }
      const unit = sel && sel.unit !== undefined ? view.state.units[sel.unit] : null;
      const city = sel && sel.city !== undefined ? view.state.cities[sel.city] : null;
      const placing = long() && view.placing && plan.state.cities[view.placing.city] ? view.placing : null, panel = long() ? view.panel : null;

      const shown = !city ? null : !long() ? cityPanel(city)
        : keep('city', [city.id, local.more, local.tab, local.later, local.built, view.peer.name].join('|'), () => cityPanel(city));
      patch(el, [
        topBar(inc),
        h('div', { class: 'left' + (city || placing ? ' with-city' : '') },
          researchButton(inc.s),
          view.logOpen ? logPanel() : noticeStack(),
          h('div', { class: 'gap', key: 'gap' }),
          view.preview ? combatPanel(view.preview) : !unit ? null : long() ? keep('unit', [unit.id, local.armed, local.acts, view.danger, view.peer.name].join('|'), () => unitPanel(unit)) : unitPanel(unit)),
        h('div', { class: 'right' }, placing ? placingPanel(placing) : shown),
        action(),
        local.pop ? popover(inc) : null,
        panel === 'policies' ? policiesPanel(inc) : panel === 'states' ? statesPanel() : panel === 'victory' ? victoryPanel() : null,
        view.techOpen ? techTree(inc.s) : null,
      ]);
      // A city with nothing to build opens at its production.
      if (opened && city && city.owner === view.me && !plan.state.cities[city.id].queue.length) {
        const box = el.querySelector('.city > .scroll'), making = el.querySelector('.making');
        if (making) box.scrollTop = making.offsetTop - box.offsetTop - 8;
      }
      if (view.techOpen && !local.techWasOpen) { local.tip = null; local.hit = 0; showCurrentTech(); }
      local.techWasOpen = view.techOpen;
    }

    return {
      update(v) { view = v; draw(); },
      insets() {
        const box = sel => { const n = el.querySelector(sel); return n ? n.getBoundingClientRect() : null; };
        const W = root.innerWidth, H = root.innerHeight, top = box('.top'), city = box('.city'), low = box('.unit, .combat'), act = box('.act');
        const sheet = city && city.width > W * .6;
        const bottoms = [low, act, sheet ? city : null].filter(Boolean).map(b => H - b.top);
        return { top: top ? Math.round(top.bottom) : 0, right: city && !sheet ? Math.round(W - city.left) : 0, bottom: Math.round(Math.max(0, ...bottoms)), left: 0 };
      },
      destroy() {
        document.removeEventListener('pointerdown', outside, true);
        root.removeEventListener('resize', redraw);
        el.remove();
        view = null;
      },
    };
  }

  FT.ui = { mount, cityFire };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
