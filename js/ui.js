// The HUD during a match. Draws a view (see SPEC.md), reports taps through callbacks, holds no rules and no game state.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA;
  const YIELDS = [['f', 'food', 'Food'], ['p', 'production', 'Production'], ['g', 'gold', 'Gold'], ['s', 'science', 'Science']];
  const YNAME = { f: 'food', p: 'production', g: 'gold', s: 'science' };
  const FOCUS = [['balanced', 'Balanced', null], ['food', 'Food', 'f'], ['production', 'Prod.', 'p'], ['gold', 'Gold', 'g'], ['science', 'Science', 's']];
  const CLASS = { civilian: 'Civilian', recon: 'Explorer', melee: 'Infantry', antimounted: 'Anti-cavalry', mounted: 'Cavalry', ranged: 'Ranged', siege: 'Siege' };
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const signed = n => (n < 0 ? '\u2212' + -n : '+' + n);
  const turnsText = n => (Number.isFinite(n) && n > 0 && n < 100 ? plural(n, 'turn') : 'not now');
  const itemDef = id => D.UNITS[id] || D.BUILDINGS[id] || D.WONDERS[id];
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
    if (FT.render && FT.render.icon) return FT.render.icon(id, size);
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
  };
  const bar = (part, cls) => h('span', { class: 'bar ' + (cls || '') }, h('span', { style: `transform:scaleX(${Math.max(0, Math.min(1, part || 0)).toFixed(3)})` }));
  const btn = (cls, onclick, props, ...kids) => h('button', Object.assign({ type: 'button', class: 'btn ' + cls, onclick }, props), ...kids);
  const glyphBtn = (glyph, label, onclick, props) => btn('sq', onclick, Object.assign({ 'aria-label': label, title: label }, props), line(GLYPH[glyph]));

  // ---- Plain words for what things do, always made from DATA so a balance change can't leave stale text. ----
  const yText = (y, after) => YIELDS.filter(([k]) => y && y[k]).map(([k]) => signed(y[k]) + (after || ' ') + YNAME[k]);
  function effectText(id) {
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
  function boostText(t) {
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
  const TREE = (function () {
    const ids = Object.keys(D.TECHS), pos = {}, eras = [], taken = new Set();
    const depth = id => Math.max(0, ...D.TECHS[id].needs.filter(n => D.TECHS[n].era === D.TECHS[id].era).map(n => depth(n) + 1));
    let start = 0;
    D.ERAS.forEach((name, era) => {
      const mine = ids.filter(id => D.TECHS[id].era === era);
      for (const id of mine) {
        const c = start + depth(id);
        let r = id in ROW ? ROW[id] : 0;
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
  })();

  function mount(rootEl, on) {
    const el = document.createElement('div');
    el.className = 'ui';
    rootEl.appendChild(el);
    let view = null, plan = null;
    // What only the HUD itself remembers.
    const local = { pop: null, popX: 0, more: false, armed: null, append: false, tab: null, techWasOpen: false, selection: '', tip: null, drag: null };
    const R = () => FT.rules;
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
      return { state: st, my, spent, paid, colors: [0, 1].map(p => colorsOf(state, p)) };
    }
    function colorsOf(state, p) {
      if (FT.render && FT.render.colors) return FT.render.colors(state, p);
      const c = D.CIVS[state.players[p].civ];
      return { main: c.color, accent: c.accent, ink: '#fff' };
    }
    const canAct = () => view.phase === 'plan';
    const nameOf = p => view.state.players[p].name || 'Player ' + (p + 1);

    // ---- Top bar ----
    function popper(name, cls, label, ...kids) {
      return h('button', { type: 'button', class: 'stat popper ' + cls, 'aria-label': label, 'aria-expanded': String(local.pop === name), onclick: e => { local.pop = local.pop === name ? null : name; local.popX = e.currentTarget.getBoundingClientRect().left; redraw(); } }, ...kids);
    }
    function turnAndClock() {
      const { state, secondsLeft: left } = view, timed = left !== null && left !== undefined, clock = timed ? Math.max(0, Math.ceil(left)) : 0;
      return h('div', { class: 'g-turn' },
        h('span', { class: 'turn' }, h('span', { class: 'dim wide' }, 'Turn '), h('b', { class: 'num' }, Math.min(state.turn, state.maxTurns)), h('span', { class: 'dim num' }, '/' + state.maxTurns)),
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
          popper('bonus', 'bonus', 'Few cities bonus', h('span', { class: 'big num' }, signed(bonus) + '%'), h('span', { class: 'dim' }, plural(cities, 'city').replace('citys', 'cities')))),
        turnAndClock(),
        popper('score', 'g-score', 'Score of both players',
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[me].main }), h('span', { class: 'you' }, 'You'), h('b', { class: 'num' }, R().score(state, me).total)),
          h('span', { class: 'who' }, h('i', { class: 'dot', style: 'background:' + plan.colors[foe].main }), h('span', { class: 'nm' }, peer.name || nameOf(foe)), h('b', { class: 'num' }, R().score(state, foe).total)),
          h('span', { class: 'peer ' + status[0] }, status[1])),
        h('nav', { class: 'g-btns' },
          topBtn('yields', 'Yields', on.toggleYields, view.showYields),
          topBtn('log', 'Log', () => on.openLog(!view.logOpen), view.logOpen),
          topBtn('menu', 'Menu', on.menu, false)));
    }
    const topBtn = (glyph, label, fn, active) => h('button', { type: 'button', class: 'tb' + (active ? ' on' : ''), 'aria-label': label, 'aria-pressed': glyph === 'menu' ? undefined : String(!!active), title: label, onclick: () => fn() }, line(GLYPH[glyph]), h('span', { class: 'lbl' }, label));

    const row = (label, value, cls) => h('div', { class: 'row ' + (cls || '') }, h('span', null, label), h('b', { class: 'num' }, value));
    function popover(inc) {
      const { state, me } = view;
      let title, body;
      if (local.pop === 'gold') {
        title = 'Gold per turn';
        body = [inc.gParts.map(p => row(p.label, signed(p.v))), row('Each turn', signed(inc.g), 'sum'),
          plan.spent ? row('Spent on this turn\u2019s orders', '\u2212' + plan.spent) : null,
          h('p', { class: 'hint' }, 'Gold buys units and buildings at once and upgrades old units. Below zero, units disband.')];
      } else if (local.pop === 'sci') {
        title = 'Science per turn';
        body = [R().citiesOf(plan.state, me).map(c => row(c.name, signed(R().cityYields(plan.state, c).total.s))), row('Each turn', signed(inc.s), 'sum')];
      } else if (local.pop === 'bonus') {
        const n = R().citiesOf(state, me).length, table = D.LOW_CITY_BONUS;
        title = 'Fewer cities, stronger cities';
        body = [h('p', { class: 'hint' }, 'A bonus on everything your cities make. It shrinks as you found or capture more.'),
          table.slice(1).map((v, i) => row((i + 2 === table.length ? i + 1 + ' or more cities' : plural(i + 1, 'city').replace('citys', 'cities')), '+' + v + '%', Math.min(n, table.length - 1) === i + 1 ? 'now' : ''))];
      } else {
        const a = R().score(state, me), b = R().score(state, 1 - me);
        title = 'Score';
        body = [h('div', { class: 'row three head' }, h('span', null, ''), h('b', null, 'You'), h('b', { class: 'nm' }, view.peer.name || nameOf(1 - me))),
          a.parts.map((p, i) => h('div', { class: 'row three' }, h('span', null, p.label), h('b', { class: 'num' }, p.v), h('b', { class: 'num' }, b.parts[i] ? b.parts[i].v : 0))),
          h('div', { class: 'row three sum' }, h('span', null, 'Total'), h('b', { class: 'num' }, a.total), h('b', { class: 'num' }, b.total)),
          h('p', { class: 'hint' }, `The higher score wins after turn ${state.maxTurns}, unless somebody takes the other capital or finishes the World\u2019s Fair first.`)];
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
        const done = plan.my.techs.length >= TREE.ids.length;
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
      return h('div', { class: 'notices', key: 'notices', 'aria-live': 'polite' }, view.notices.map(n =>
        h('div', { class: 'notice panel ' + n.tone, key: n.id },
          h('button', { type: 'button', class: 'say', onclick: () => { if (isTile(n)) on.goTo(n.tile); on.dismissNotice(n.id); } }, n.text),
          h('button', { type: 'button', class: 'x', 'aria-label': 'Dismiss', onclick: () => on.dismissNotice(n.id) }, line(GLYPH.close, 16)))));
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
        if (u.dest !== null && u.dest !== undefined) return R().findPath(view.state, u, u.dest) ? 'On its way' + trip(u.dest) : 'The way is blocked. Give a new order.';
        return u.sleep ? 'Sleeping' : u.fort > 0 ? 'Fortified' : '';
      }
      const target = o.target === undefined ? null : R().cityAt(view.state, o.target) || R().unitAt(view.state, o.target);
      const what = target ? (target.name || D.UNITS[target.type].name) : 'the target';
      const march = o.t === 'attack' && !R().attackTargets(view.state, u).includes(o.target) ? R().findPath(view.state, u, o.target, { attack: true }) : null;
      if (march) return `Marching to attack ${what}, ${plural(march.turns, 'turn')}`;
      return { move: 'Moving' + (o.t === 'move' ? trip(o.dest) : ''), attack: 'Will attack ' + what, shoot: 'Will shoot at ' + what, found: 'Will found a city here', fortify: 'Will fortify',
        sleep: 'Will sleep', upgrade: 'Will be upgraded', disband: 'Will be disbanded', stop: 'Will stop here' }[o.t] || '';
    }
    function unitPanel(u) {
      const { state, me } = view, def = D.UNITS[u.type], mine = u.owner === me;
      const o = mine && view.orders && view.orders.units ? view.orders.units[u.id] : null;
      const own = R().ownerAt(state, u.at) === me, city = R().cityAt(state, u.at);
      const give = order => () => on.unitOrder(u.id, order);
      const military = def.cls !== 'civilian' && def.cls !== 'recon';
      const status = mine ? orderText(u, o) : '';
      const actions = [];
      if (mine && canAct()) {
        if (o) actions.push(btn('', give(null), { key: 'cancel' }, 'Cancel order'));
        else if (u.dest !== null && u.dest !== undefined) actions.push(btn('', give({ t: 'stop' }), { key: 'stop' }, 'Stop'));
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
        if (!o) actions.push(btn('', () => on.skipUnit(u.id), { key: 'skip' }, 'Skip turn'));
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
            h('small', null, (mine ? '' : (view.peer.name || nameOf(u.owner)) + ', ') + CLASS[def.cls] + (u.rank ? ', rank ' + u.rank : '')),
            h('span', { class: 'hp' }, bar(u.hp / 100, u.hp > 60 ? 'good' : u.hp > 30 ? 'mid' : 'bad'), h('small', { class: 'num' }, u.hp + ' hp'))),
          h('div', { class: 'stats' }, def.str ? stat('Strength', def.str + bonus) : null,
            def.rstr ? stat('Ranged', def.rstr + bonus) : null, def.rng ? stat('Range', def.rng) : null, stat('Moves', R().movesOf(state, u))),
          glyphBtn('close', 'Close', () => on.deselect())),
        here.length && def.str && !city ? h('p', { class: 'hint', key: 'here' }, `Defends here with ${defend.total}: ${here.map(x => x.label.toLowerCase() + ' ' + signed(x.v)).join(', ')}`) : null,
        status || hint ? h('p', { class: status ? 'status' : 'hint', key: 'status' }, status || hint) : null,
        actions.length ? h('div', { class: 'acts' }, actions) : null);
    }

    function combatPanel(pv) {
      const { state } = view, u = state.units[pv.unit];
      let r = pv.result;
      if (!u || !r) return null;
      const city = R().cityAt(state, pv.target), foe = city || R().unitAt(state, pv.target);
      if (!foe) return null;
      const foeName = city ? city.name : D.UNITS[foe.type].name, max = city ? R().cityMaxHp(state, city) : 100;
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
      const warn = [fire.by.length ? `${list(fire.by)} also shoots at your unit: \u2212${fire.dmg} hp` : '', help.by.length ? `${list(help.by)} also shoots at the enemy: \u2212${help.dmg} hp` : '',
        fire.near.length ? `${list(fire.near)} has walls and shoots at one unit within ${D.CITY.strikeRange} tiles each turn, now at another one of yours.` : ''].filter(Boolean);
      const side = (title, name, ic, color, strength, hp, loss, top, dies, parts, note) => h('div', { class: 'side', style: '--c:' + color },
        h('div', { class: 'shead' }, ic ? h('span', { class: 'token' }, icon(ic, 38)) : null, h('div', { class: 'txt' }, h('small', null, title), h('b', null, name)), h('b', { class: 'str num' }, strength)),
        h('span', { class: 'bar fight' }, h('span', { class: 'loss', style: `transform:scaleX(${(hp / top).toFixed(3)})` }), h('span', { style: `transform:scaleX(${(Math.max(0, hp - loss) / top).toFixed(3)})` })),
        h('small', { class: 'num hpline' + (dies ? ' neg' : '') }, `${hp} \u2192 ${Math.max(0, hp - loss)} hp` + (note || '')),
        h('div', { class: 'parts' }, parts.map(p => row(p.label, p.base ? p.v : signed(p.v)))));
      return h('section', { class: 'combat panel', key: 'combat' },
        h('div', { class: 'phead' }, h('h3', { class: iDie && !foeDies ? 'neg' : foeDies || r.captures ? 'pos' : '' }, pv.far ? plural(pv.far, 'turn') + ' away' : verdict), glyphBtn('close', 'Close', () => on.cancelPreview())),
        h('div', { class: 'sides scroll' },
          side('You', D.UNITS[u.type].name, u.type, plan.colors[u.owner].main, r.attStrength, u.hp, lossMe, 100, iDie, baseFirst(r.attParts)),
          side(view.peer.name || nameOf(foe.owner), foeName, city ? null : foe.type, plan.colors[foe.owner].main, r.defStrength, foe.hp, lossFoe, max, foeDies, baseFirst(r.defParts))),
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
        h('div', { class: 'txt' }, h('h2', null, c.name), h('small', null, [mine ? '' : view.peer.name || nameOf(c.owner), c.capital ? 'Capital' : '', 'Population ' + c.pop].filter(Boolean).join(' \u00b7 '))),
        glyphBtn('close', 'Close the city', () => on.deselect()));
      const body = [
        h('div', { class: 'defence', key: 'def' }, h('span', { class: 'num' }, `${c.hp}/${max} hp`), bar(c.hp / max, c.hp > max * .6 ? 'good' : c.hp > max * .3 ? 'mid' : 'bad'), h('span', { class: 'num' }, `Defence ${str.total}`)),
      ];
      if (mine) {
        const y = R().cityYields(st, c), act = canAct(), co = (view.orders.cities || {})[c.id] || {};
        body.push(yieldBlock(y), growth(c, y), focusBlock(st, c, y, act), queueBlock(st, c, y, act, co), buildBlock(st, c, act, co));
        if (guard) body.push(h('button', { type: 'button', class: 'guard', key: 'guard', onclick: () => on.selectUnit(guard.id) }, icon(guard.type, 26), h('span', null, D.UNITS[guard.type].name + ' stands in the city'), h('b', null, 'Select')));
      } else {
        body.push(h('p', { class: 'hint', key: 'foe' }, c.capital ? 'Take this city and you win the game. Only units that fight hand to hand can capture it.' : 'Bring it to 0 hp, then a unit that fights hand to hand can capture it.'));
        if (c.buildings.some(b => D.BUILDINGS[b].strike)) body.push(h('p', { class: 'why', key: 'strike' }, `It has walls: each turn it shoots at one unit within ${D.CITY.strikeRange} tiles, the one with the fewest hp.`));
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
    function partRows(y) {
      const flat = y.parts.filter(p => !p.pct).map(p => Object.assign({ label: p.label }, p.y));
      const rows = flat.concat({ label: 'Citizens eat', f: -y.eat }, y.parts.filter(p => p.pct).map(p => Object.assign({ label: p.label, pct: true }, p.pct)));
      rows.push({ label: 'Each turn', cls: 'sum', plain: true, f: y.surplus, p: y.total.p, g: y.total.g, s: y.total.s });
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
      for (const id of next) {
        const need = (D.BUILDINGS[id] || {}).needs;
        if (!need || c.buildings.includes(need) || co.buy === need || out.includes(need)) out.push(id);
      }
      on.cityOrder(c.id, { queue: c.finished ? [c.finished].concat(out) : out });
    }
    function queueBlock(st, c, y, act, co) {
      const q = c.queue, set = next => setQueue(c, co, next), seen = {};
      let need = -c.overflow;
      const used = {};
      const rows = q.map((id, i) => {
        const cost = R().itemCost(st, c, id), stored = used[id] ? 0 : c.stored[id] || 0;
        used[id] = true;
        need += cost - stored;
        const turns = y.total.p > 0 ? Math.max(1, Math.ceil(need / y.total.p)) : Infinity;
        seen[id] = (seen[id] || 0) + 1;
        const swap = () => { const n = q.slice(); n[i - 1] = q[i]; n[i] = q[i - 1]; set(n); };
        return h('div', { class: 'qi' + (i ? '' : ' first'), key: id + seen[id] }, icon(id, 30),
          h('div', { class: 'txt' }, h('b', null, itemDef(id).name), h('small', { class: 'num' }, turnsText(turns)), i ? null : bar((stored + c.overflow) / cost, 'prod')),
          i ? glyphBtn('up', 'Move up', swap, { disabled: !act || (D.BUILDINGS[id] || {}).needs === q[i - 1] }) : null,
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

    // ---- Tech tree ----
    function techTree(sci) {
      const { me } = view, st = plan.state, my = plan.my, act = canAct();
      const order = my.research ? [my.research].concat(my.queue) : [], when = techTurns(order, sci);
      const W = root.innerWidth, H = root.innerHeight, pitch = Math.max(172, Math.min(232, Math.floor((W - 32) / TREE.cols))), card = pitch - 32;
      const top = 34, rowH = Math.max(130, Math.min(200, Math.floor((H - 60 - top - 20) / ROWS))), cardH = Math.min(rowH - 14, 132);
      const X = c => c * pitch, Y = r => top + r * rowH, mid = r => Y(r) + cardH / 2;
      const learned = new Set(my.techs), queued = new Set(order);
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
        return h('div', { key: id, class: 'tcell', style: `left:${X(p.c)}px;top:${Y(p.r)}px;width:${card}px;height:${cardH}px`,
          onpointerenter: e => { if (e.pointerType === 'mouse') tip(true); }, onpointerleave: e => { if (e.pointerType === 'mouse') tip(false); } },
        h('button', { type: 'button', class: 'tech ' + (known ? 'known' : at >= 0 ? 'queued' : open ? 'open' : 'far') + (at === 0 ? ' cur' : ''), disabled: known || !act,
          onclick: e => { if (!(local.drag && local.drag.moved)) on.research(id, local.append || e.shiftKey); } },
          h('b', { class: 'tname' }, t.name), h('small', { class: 'num meta' + (old ? ' pos' : '') }, meta),
          items.map(k => h('span', { class: 'unl' }, icon(k, 18), h('span', null, itemDef(k).name))),
          boostText(t).map(s => h('span', { class: 'unl boost' }, s)),
          at >= 0 ? h('span', { class: 'qn num' }, at + 1) : null, have && !known ? bar(have / cost, 'sci') : null),
        items.length ? h('button', { type: 'button', class: 'tinfo', 'aria-label': 'What ' + t.name + ' gives', onclick: () => tip(local.tip !== id) }, h('i', null, 'i')) : null);
      });
      return h('section', { class: 'techs', key: 'techs', role: 'dialog', 'aria-label': 'Tech tree' },
        h('div', { class: 'thead' }, h('h2', null, 'Tech tree'),
          h('p', { class: 'hint' }, act ? 'Tap a tech to research it and everything it needs first. The turns count all of that.' : view.phase === 'over' ? '' : 'This turn has ended. You can choose again next turn.'),
          turnAndClock(),
          btn(local.append ? 'on tog' : 'tog', () => { local.append = !local.append; redraw(); }, { 'aria-pressed': String(local.append) }, 'Add to queue'),
          glyphBtn('close', 'Close the tech tree', () => on.openTech(false))),
        h('div', Object.assign({ class: 'tscroll' }, treeMouse), h('div', { class: 'tcanvas', style: `width:${X(TREE.cols) - 32}px;height:${Y(ROWS - 1) + cardH}px` },
          TREE.eras.map((e, i) => h('div', { class: 'era' + (i % 2 ? ' odd' : ''), style: `left:${X(e.from) - 16}px;width:${e.cols * pitch}px`, key: e.name }, h('span', null, e.name))),
          h('svg', { class: 'edges', width: X(TREE.cols) - 32, height: Y(ROWS - 1) + cardH, 'aria-hidden': 'true' }, drawn), cards, techTip(X, Y, cardH, X(TREE.cols) - 32))));
    }
    const unlocks = id => [D.UNITS, D.BUILDINGS, D.WONDERS].flatMap(set => Object.keys(set).filter(k => set[k].tech === id));
    // What the things on a card do: for the mouse on hover, for a finger behind the small "i".
    function techTip(X, Y, cardH, width) {
      const id = local.tip, items = id ? unlocks(id) : [];
      if (!items.length) return null;
      const p = TREE.pos[id], low = p.r > 2, cheaper = !plan.my.techs.includes(id) && R().techCost(plan.state, view.me, id) < D.TECHS[id].cost;
      return h('div', { class: 'ttip panel', key: 'tip', style: `left:${Math.min(X(p.c), width - 280)}px;top:${low ? Y(p.r) - 6 : Y(p.r) + cardH + 6}px` + (low ? ';transform:translateY(-100%)' : '') },
        items.map(k => h('div', { class: 'own', key: k }, icon(k, 28), h('span', { class: 'txt' }, h('b', null, itemDef(k).name),
          h('small', null, `${effectText(k)}. Costs ${itemDef(k).cost} production${itemDef(k).needs ? ', needs ' + D.BUILDINGS[itemDef(k).needs].name : ''}.`)))),
        cheaper ? h('small', { class: 'pos' }, 'Cheaper to learn: the other player already knows it.') : null);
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
      plan = makePlan();
      const inc = R().income(plan.state, view.me), sel = view.selected;
      const key = sel ? JSON.stringify(sel) : '';
      let opened = false;
      if (key !== local.selection) {
        local.selection = key; local.armed = null;
        opened = true;
      }
      const unit = sel && sel.unit !== undefined ? view.state.units[sel.unit] : null;
      const city = sel && sel.city !== undefined ? view.state.cities[sel.city] : null;
      patch(el, [
        topBar(inc),
        h('div', { class: 'left' + (city ? ' with-city' : '') },
          researchButton(inc.s),
          view.logOpen ? logPanel() : noticeStack(),
          h('div', { class: 'gap', key: 'gap' }),
          view.preview ? combatPanel(view.preview) : unit ? unitPanel(unit) : null),
        h('div', { class: 'right' }, city ? cityPanel(city) : null),
        action(),
        local.pop ? popover(inc) : null,
        view.techOpen ? techTree(inc.s) : null,
      ]);
      // A city with nothing to build opens at its production.
      if (opened && city && city.owner === view.me && !plan.state.cities[city.id].queue.length) {
        const box = el.querySelector('.city > .scroll'), making = el.querySelector('.making');
        box.scrollTop = making.offsetTop - box.offsetTop - 8;
      }
      if (view.techOpen && !local.techWasOpen) { local.tip = null; showCurrentTech(); }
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
