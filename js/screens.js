// Everything that is not the match itself: menu, lobby, join, how to play, pause, end screen, overlays.
// Each screen is built once and then only updated, so typing in a field survives network events.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  // The rules of every mode that is loaded: a screen may talk about the game that is not being played right now.
  const RULES = {}, now = FT.useMode ? FT.DATA.MODE : 'short';
  for (const m of FT.modes ? FT.modes() : ['short']) { if (FT.useMode) FT.useMode(m); RULES[m] = { ...FT.DATA }; }
  if (FT.useMode) FT.useMode(now);
  const rulesOf = mode => RULES[mode] || RULES.short;
  const CIVS = RULES.short.CIVS;          // names, colours and leaders are the same in both, only the texts differ
  const MODES = {
    short: { name: RULES.short.MAX_TURNS + ' turns', about: 'About 25 minutes' },
    long: { name: 'Endless', about: 'No turn limit, much bigger' },
  };
  const NAME_MAX = 16;
  const SVG = 'http://www.w3.org/2000/svg';

  // h('button.btn.main', { onclick, disabled }, 'text', node, ...)
  function h(spec, attrs, ...kids) {
    const [tag, ...cls] = spec.split('.');
    const el = document.createElement(tag);
    if (cls.length) el.className = cls.join(' ');
    return fill(el, attrs, kids);
  }
  function svg(tag, attrs, ...kids) { return fill(document.createElementNS(SVG, tag), attrs, kids); }
  function fill(el, attrs, kids) {
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  const setText = (el, text) => { if (el.textContent !== String(text)) el.textContent = text; };
  const setOff = (el, off) => { if (el.disabled !== off) el.disabled = off; };
  const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

  function crest(civ) {
    const c = CIVS[civ];
    const s = svg('svg', { viewBox: '0 0 48 56', class: 'crest', 'aria-hidden': 'true' },
      svg('path', { d: 'M4 4h40v26c0 12-9 19-20 24C13 49 4 42 4 30z', fill: c.color, stroke: c.accent, 'stroke-width': 3 }));
    if (c.mountain) {
      s.append(svg('path', { d: 'M9 36l11-19 6 9 4-6 9 16c-3 5-9 9-15 12-6-3-12-7-15-12z', fill: c.accent }),
        svg('path', { d: 'M20 17l4.4 6.6-3 2-2.4-2-2.7 1.6z', fill: '#fff' }));
    } else {
      s.append(svg('path', { d: 'M12 34V18l6 5 6-9 6 9 6-5v16z', fill: c.accent }),
        svg('path', { d: 'M12 37h24v4H12z', fill: c.accent }));
    }
    return s;
  }

  // A few choices side by side, one is on. options: [[key, text, small?], ...]
  function choice(cls, label, options, onPick) {
    const all = options.map(([key, text, small]) => ({
      key, b: h('button.level', { type: 'button', role: 'radio', onclick: () => { pick(key); onPick(key); } }, small ? [h('strong', null, text), h('small', null, small)] : text),
    }));
    function pick(key) { for (const o of all) o.b.setAttribute('aria-checked', String(o.key === key)); }
    const each = (key, f) => { for (const o of all) if (o.key === key) f(o.b); };
    return { el: h('div.levels' + cls, { role: 'radiogroup', 'aria-label': label }, all.map(o => o.b)), pick, off: (key, off) => each(key, b => setOff(b, off)), hide: (key, hide) => each(key, b => { b.hidden = hide; }) };
  }
  const modeChoice = onPick => {
    const c = choice('.modes', 'Length of the game', Object.keys(RULES).map(m => [m, MODES[m].name, MODES[m].about]), onPick);
    c.el.hidden = Object.keys(RULES).length < 2;
    return c;
  };
  // The graphics setting, in the menu and during a match. p.gfx = { setting, now, can }
  function graphics(on) {
    const note = h('small'), c = choice('', 'Graphics', [['auto', 'Auto'], ['high', 'High'], ['simple', 'Simple']], s => on.setGraphics(s));
    const el = h('div.graphics', null, h('span', null, 'Graphics', note), c.el);
    return {
      el,
      set(g) {
        el.hidden = !g;
        if (!g) return;
        c.pick(g.setting);
        c.off('high', !g.can);
        setText(note, !g.can ? 'This browser cannot show the 3D world' : g.now === 'high' ? 'The map is a 3D world' : g.setting === 'high' ? '3D does not work here right now' : 'The map is flat, easy on the device');
      },
    };
  }

  // Name field plus the two civ cards. Used by menu, lobby and join.
  function identity(id, onChange) {
    let civ = null, mode = null;
    const input = h('input.field', {
      type: 'text', id: id + '-name', maxlength: NAME_MAX, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false',
      oninput: () => onChange(value()),
      onkeydown: e => { if (e.key === 'Enter') input.blur(); },
    });
    const cards = Object.keys(CIVS).map(key => {
      const c = CIVS[key], ability = h('span'), leader = h('span');
      const card = h('button.civ', { type: 'button', role: 'radio', onclick: () => { pick(key); onChange(value()); } },
        crest(key),
        h('span.civ-text', null,
          h('span.civ-name', null, c.name), h('span.civ-leader', null, c.leader),
          h('span.civ-ability', null, h('b', null, c.ability + ':'), ' ', ability),
          h('span.civ-ability', null, h('b', null, c.leaderAbility + ':'), ' ', leader)));
      card.style.setProperty('--civ', c.color);
      card.style.setProperty('--civ-accent', c.accent);
      return { key, card, ability, leader };
    });
    function pick(key) {
      civ = key;
      for (const c of cards) c.card.setAttribute('aria-checked', String(c.key === key));
    }
    const value = () => ({ name: cleanName(input.value), civ });
    return {
      el: h('div.identity', null,
        h('label.label', { for: id + '-name' }, 'Your name'), input,
        h('div.label', { id: id + '-civ' }, 'Your civilisation'),
        h('div.civs', { role: 'radiogroup', 'aria-labelledby': id + '-civ' }, cards.map(c => c.card))),
      value,
      set(me, m = 'short') {
        if (m !== mode) {
          mode = m;
          for (const c of cards) { const r = rulesOf(m).CIVS[c.key]; setText(c.ability, r.abilityText); setText(c.leader, r.leaderText); }
        }
        if (document.activeElement !== input && input.value !== me.name) input.value = me.name || '';
        if (me.civ !== civ) pick(me.civ);
      },
    };
  }

  function person(label) {
    const name = h('strong'), note = h('span.person-note'), dot = h('i.lamp', { 'aria-hidden': 'true' });
    const el = h('div.person', null, dot, h('span.person-text', null, h('span.label', null, label), name), note);
    return { el, set(n, text, online) { setText(name, n); setText(note, text); dot.classList.toggle('on', !!online); } };
  }
  const civName = civ => (CIVS[civ] ? CIVS[civ].name : '');

  function relayText(relays) {
    return relays > 0 ? '' : 'Connecting to the relay servers. If this stays here, check your internet connection.';
  }

  const sheet = (...kids) => h('section.sheet', null, h('div.sheet-in', null, kids));
  const dialog = (label, ...kids) => h('div.veil', null, h('section.panel.dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, kids));
  const button = (text, fn, cls = '') => h('button.btn' + cls, { type: 'button', onclick: fn }, text);

  const clockText = mode => { const r = rulesOf(mode), t = r.TURN_SECONDS; return `${t.first} seconds for turn 1, then ${t.from}, growing to ${t.to} by turn ${t.until || r.MAX_TURNS}`; };
  const MAC = /Mac/.test(navigator.platform) && !navigator.maxTouchPoints;
  const LEVELS = [['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard'], ['extreme', 'Extreme']];      // the last one only in Endless

  const build = {
    menu(on) {
      const FIRST = 4;           // so many matches to go on with are shown at once
      let all = false, last = null;
      const id = identity('menu', v => on.saveMe(v));
      const levels = choice('', 'Computer level', LEVELS, key => on.setLevel(key)), mode = modeChoice(m => on.setMode(m)), look = graphics(on);
      const saves = h('div.saves');
      const cont = (s, i) => h('button.btn.continue' + (i ? '' : '.main'), { type: 'button', onclick: () => on.continueGame(s.id) },
        h('span', null, s.over ? 'Show the result' : 'Continue'),
        h('span.sub', null, (s.over ? 'Match' : s.maxTurns ? `Turn ${s.turn} of ${s.maxTurns},` : `Endless, turn ${s.turn},`) + ` against ${s.opponent}`));
      // A new practice match takes the place of the old one of the same length.
      const running = () => last.saves.find(s => s.practice && !s.over && s.turn > 1 && !s.maxTurns === (last.mode === 'long'));
      const question = h('p'), sure = h('div.sure', { hidden: true }, question, h('div.btn-row', null, button('Yes, start again', () => on.practise()), button('No, keep it', () => ask(false), '.main')));
      const ask = open => {
        sure.hidden = !open;
        if (!open) return;
        setText(question, `Start again? Your match on turn ${running().turn} will be lost.`);
        sure.scrollIntoView({ block: 'nearest' });
        sure.querySelector('.main').focus({ preventScroll: true });
      };
      const online = button('Create online game', () => on.createOnline(), '.main.wide');
      const el = sheet(
        h('header.title', null, h('h1', null, 'Forty Turns'), h('div.under', null, h('p', null, 'Two players, one map.'), button('How to play', () => on.howTo(), '.quiet.link'))),
        saves, mode.el, id.el, online,
        h('div.practice', null,
          button('Practise against the computer', () => { if (running()) ask(true); else on.practise(); }),
          levels.el), sure,
        look.el);
      return {
        el,
        update(p) {
          id.set(p, p.mode);
          levels.hide('extreme', p.mode !== 'long');
          levels.pick(p.level);
          mode.pick(p.mode);
          look.set(p.gfx);
          const list = p.saves || [];
          const key = JSON.stringify(list), some = all || list.length <= FIRST + 1 ? list : list.slice(0, FIRST);
          if (last && (last.mode !== p.mode || saves.key !== key)) ask(false);
          last = { mode: p.mode, saves: list };
          const draw = some => saves.replaceChildren(...some.map(cont), ...(some.length < list.length ? [button(`Show ${list.length - some.length} older matches`, () => { all = true; draw(list); }, '.quiet.link')] : []));
          if (saves.key !== key) { saves.key = key; draw(some); }
          saves.hidden = !list.length;
          online.classList.toggle('main', !list.length);
        },
      };
    },

    lobby(on) {
      const link = h('input.field.linkbox', { type: 'text', readonly: true, 'aria-label': 'Link to this match', onfocus: e => e.target.select() });
      const copy = button('Copy link', async () => {
        const ok = await on.copyLink();
        if (ok === false) link.focus();
        setText(copy, ok === false ? 'Copy it by hand' : 'Copied');
        clearTimeout(copy.timer);
        copy.timer = setTimeout(() => setText(copy, 'Copy link'), 1800);
      }, '.main');
      const share = button('Share', () => on.shareLink());
      const mine = person('You'), peer = person('Other player');
      const id = identity('lobby', v => on.setMe(v));
      let settings = { timer: true, handicaps: [0, 0], mode: 'short', barbarians: true };
      const send = change => on.setSettings({ ...settings, ...change });
      const timer = h('input', { type: 'checkbox', onchange: () => send({ timer: timer.checked }) }), clock = h('small');
      const wild = h('input', { type: 'checkbox', onchange: () => send({ barbarians: wild.checked }) });
      const wildRow = h('label.check', null, wild, h('span', null, 'Barbarians', h('small', null, 'Camps in the wild send raiders now and then')));
      const mode = modeChoice(m => send({ mode: m }));
      const bonus = [0, 1].map(i => {
        const who = h('span.handicap-who'), val = h('output.num');
        const step = d => { const v = settings.handicaps.slice(); v[i] = Math.max(0, Math.min(5, v[i] + d)); send({ handicaps: v }); };
        const less = h('button.btn.round', { type: 'button', onclick: () => step(-1) }, '−');
        const more = h('button.btn.round', { type: 'button', onclick: () => step(1) }, '+');
        return {
          el: h('div.handicap', null, who, less, val, more),
          set(name, v) {
            setText(who, name); setText(val, v ? `+${v * rulesOf(settings.mode).HANDICAP_STEP}%` : 'None');
            setOff(less, v <= 0); setOff(more, v >= 5);
            less.setAttribute('aria-label', 'Less for ' + name); more.setAttribute('aria-label', 'More for ' + name);
          },
        };
      });
      const start = button('Start', () => on.startMatch(), '.main.wide');
      const note = h('p.note', { role: 'status' }), error = h('p.error', { role: 'alert' });
      const el = sheet(
        h('h2', null, 'Invite the other player'),
        h('p.lead', null, 'Send this link. It opens the game in their browser.'),
        link, h('div.btn-row', null, copy, share),
        h('div.people', null, mine.el, peer.el), error, note, start,
        h('div.label', null, 'Match settings'), mode.el,
        h('label.check', null, timer, h('span', null, 'Turn timer', clock)), wildRow,
        h('p.fine', null, 'Extra yields for a less experienced player:'),
        bonus[0].el, bonus[1].el,
        h('details.change', null, h('summary', null, 'Change my name or civilisation'), id.el),
        button('Leave', () => on.leave(), '.quiet.link'));
      return {
        el,
        update(p) {
          settings = p.settings;
          if (link.value !== p.link) link.value = p.link;
          share.hidden = !p.canShare;
          id.set(p.me, settings.mode);
          const other = p.peer ? p.peer.name || 'Guest' : 'Nobody yet';
          mine.set(p.me.name || 'Host', civName(p.me.civ), p.relays > 0);
          peer.set(other, p.peer ? (p.peerOnline ? civName(p.peer.civ) : 'Offline') : 'Waiting', p.peer && p.peerOnline);
          timer.checked = p.settings.timer;
          setText(clock, clockText(settings.mode));
          wild.checked = p.settings.barbarians !== false;
          wildRow.hidden = settings.mode !== 'long';
          mode.pick(settings.mode);
          bonus[0].set(p.me.name || 'You', p.settings.handicaps[0]);
          bonus[1].set(p.peer ? other : 'Other player', p.settings.handicaps[1]);
          const ready = !!(p.peer && p.peerOnline);
          setOff(start, !ready);
          copy.classList.toggle('main', !ready);
          setText(start, ready ? 'Start the match' : 'Waiting for the other player');
          setText(note, relayText(p.relays) || (p.peer && !p.peerOnline ? `${other} was here but is offline now. The link still works.` : ''));
          setText(error, p.error || '');
        },
      };
    },

    join(on) {
      const id = identity('join', v => on.setMe(v));
      let waiting = false;
      const go = button('Join the match', () => on.join(id.value()), '.main.wide');
      const host = person('Host'), kind = h('p.kind');
      const note = h('p.note', { role: 'status' }), error = h('p.error', { role: 'alert' });
      const el = sheet(
        h('header.title', null, h('h1', null, 'Forty Turns'), h('p', null, 'You are invited to a match.')),
        kind, h('div.people', null, host.el), id.el, error, go, note,
        button('How to play', () => on.howTo(), '.quiet.link'), button('Leave', () => on.leave(), '.quiet.link'));
      return {
        el,
        update(p) {
          waiting = !!p.waiting;
          const s = p.settings, mode = s && s.mode || 'short';
          id.set(p.me, mode);
          kind.hidden = !p.peer;
          kind.replaceChildren(h('strong', null, MODES[mode].name), ' ' + (mode === 'long' ? 'No turn limit. It is saved after every turn, so you can go on another day.' : MODES[mode].about + '.'));
          const name = p.peer ? p.peer.name || 'Host' : 'Looking for the host';
          host.set(name, p.peer ? (p.peerOnline ? civName(p.peer.civ) : 'Offline') : '', p.peer && p.peerOnline);
          host.el.hidden = !waiting && !p.peer;
          go.hidden = waiting;
          setText(error, p.error || '');
          const extra = s && s.handicaps[1] ? ` You get +${s.handicaps[1] * rulesOf(mode).HANDICAP_STEP}% on all yields.` : '', clock = !s ? '' : s.timer ? ` Turn timer: ${clockText(mode)}.` : ' No turn timer.';
          setText(note, p.full || !waiting ? '' : relayText(p.relays)
            || (p.peer && p.peerOnline ? `You are in. ${name} starts the match.` + extra + clock : 'You are in. The host is not online yet, keep this page open.'));
        },
      };
    },

    howto(on) {
      const icons = (...ids) => h('span.how-icons', null, ids.map(i => FT.render && FT.render.icon ? FT.render.icon(i, 28) : null));
      const rule = (title, text, ids) => h('li', null, h('h3', null, title), h('p', null, text), ids && icons(...ids));
      const few = n => ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n];
      function pageOf(mode) {
        const D = rulesOf(mode), long = mode === 'long', pct = D.LOW_CITY_BONUS, none = pct.findIndex((v, n) => n && !v);
        const bonus = pct.slice(1, none).map((v, i) => `${few(i + 1)} +${v}%`).join(', ') + `, ${few(none)} or more nothing`;
        const shared = {
          turns: 'You both plan at the same time. When both have pressed End turn, everything happens at once. If the turn timer is on, your turn ends by itself at zero.',
          fight: 'No luck involved. You see the exact damage before you attack. Hills, forest and fortifying help the defender. Only units that fight up close can take a city. A city with walls shoots at one enemy within ' + D.CITY.strikeRange + ' tiles each turn, before anyone moves. A settler is safe while its owner has no city.',
          control: 'Tap a unit, then tap a tile to send it there. Tap an enemy to see the fight, tap again to attack. Drag to move the map, ' + (MAC ? 'pinch to zoom (with a mouse: Command and the wheel).' : 'pinch or scroll to zoom.'),
        };
        if (!long) {
          return [
            rule('Win', `Capture the enemy capital, finish the World's Fair, or have the higher score after turn ${D.MAX_TURNS}.`),
            rule('Turns', shared.turns),
            rule('Cities', `A settler founds a city, at least ${D.CITY.minDistance} tiles from any other. Few cities earn more on everything: ${bonus}.`, ['settler']),
            rule('Yields', 'Food grows the city, production builds, gold buys and pays the army, science learns technologies.', ['f', 'p', 'g', 's']),
            rule('Fighting', shared.fight, ['warrior', 'archer']),
            rule('Controls', shared.control),
          ];
        }
        const E = D.ENVOY, charges = D.UNITS.builder.charges;
        return [
          rule('Win', `There is no turn limit. Hold the enemy capital for ${D.VICTORY.holdTurns} turns in a row or take every city. Or found a colony on Mars: build a spaceport, then finish its three projects. You can also resign.`),
          rule('Turns', shared.turns + ' The match is saved after every turn: go on another day with Continue in the main menu.'),
          rule('Cities', `A settler founds a city, at least ${D.CITY.minDistance} tiles from any other. Few cities earn more on everything: ${bonus}. Borders grow at ${D.CITY.borders[1]} and ${D.CITY.borders[2]} citizens.`, ['settler']),
          rule('Yields', 'Food grows the city, production builds, gold buys and pays the army, science learns technologies, culture adopts policies. A city with nothing better to do can turn production into gold or science: Wealth and Research.', ['f', 'p', 'g', 's', 'c']),
          rule('Builders', `A builder makes farms, mines and other improvements, ${few(charges)} times. Press Automate and it works by itself. Scouts can explore by themselves too.`, ['builder', 'farm', 'mine']),
          rule('Districts', `Most buildings stand in a district. A city may have one, and one more for every ${D.DISTRICT.popPer} citizens. The tiles around it matter: a campus likes mountains, an industrial zone likes mines. Choose the tile yourself or let the game take the best one.`, ['campus', 'industry', 'theatre']),
          rule('Policies', 'Culture adopts policies, and they stay for good. A finished tree gives an extra bonus. Once you have all policies, your culture becomes science.'),
          rule('Stop a rocket', `You are told about every step of the other player to Mars. Take the city with the spaceport, or stand on the spaceport with a soldier and pillage it: its projects lose ${D.DISTRICTS.spaceport.damage.lose}% and stand still for ${D.DISTRICTS.spaceport.damage.turns} turns.`, ['spaceport']),
          rule('City-states', `Every ${few(E.every)} turns or so you get a free envoy. With ${E.levels[0]}, ${E.levels[1]} and ${E.levels[2]} envoys a city-state gives growing bonuses. Whoever has the most there, and at least ${E.suzerain}, is its suzerain and gets something special on top.`),
          rule('Barbarians', 'Camps in the wild send raiders. They do damage but never take a city. Step on a camp with a soldier to clear it and get gold.'),
          rule('Sea and air', `Land units can cross coastal water after ${D.TECHS.sailing.name} and the ocean after ${D.TECHS.cartography.name}, but they are weak there. Ships come from cities by the water, aircraft from cities with an airfield.`, ['galley', 'biplane']),
          rule('Fighting', shared.fight, ['warrior', 'archer']),
          rule('Controls', shared.control),
        ];
      }
      const list = h('ol.how'), keys = h('p.keys');
      function open(m) {
        list.replaceChildren(...pageOf(m));
        setText(keys, 'Keys: Space next step, Esc close, arrows move the map, + and − zoom, T technologies, ' + (m === 'long' ? 'P policies, C city-states, V ways to win, ' : '') + 'Y yields. Right click also gives orders.');
      }
      const mode = modeChoice(open);
      const el = dialog('How to play',
        h('h2', null, 'How to play'), mode.el, list,
        keys,
        button('Got it', () => on.back(), '.main.wide'));
      let shown = null;
      return { el, update(p) { if (shown) return; shown = RULES[p.mode] ? p.mode : 'short'; mode.pick(shown); open(shown); } };
    },

    pause(on) {
      const copy = button('Copy the match link', async () => {
        const ok = await on.copyLink();
        setText(copy, ok === false ? 'Could not copy' : 'Copied');
        clearTimeout(copy.timer);
        copy.timer = setTimeout(() => setText(copy, 'Copy the match link'), 1800);
      });
      const look = graphics(on), question = h('p'), resign = button('Resign', () => ask(true));
      const sure = h('div.sure', null, question, h('div.btn-row', null, button('Yes, resign', () => on.resign()), button('No, play on', () => ask(false), '.main')));
      const ask = open => { sure.hidden = !open; resign.hidden = open; if (open) sure.querySelector('.main').focus({ preventScroll: true }); };
      const el = dialog('Menu', h('h2', null, 'Menu'), h('div.stack', null,
        button('Back to the match', () => on.resume(), '.main'), button('How to play', () => on.howTo()), copy,
        button('Leave the match', () => on.leave()), resign, sure), look.el,
        h('p.fine', null, 'The match is saved. You can continue it from the main menu.'));
      let first = true;
      return {
        el,
        update(p) {
          copy.hidden = !p.online || !p.link;
          look.set(p.gfx);
          setText(question, `Really resign? ${p.opponent || 'The other player'} wins the match.`);
          if (first) { first = false; ask(!!p.askResign); }
          if (!p.canResign) resign.hidden = sure.hidden = true;
        },
      };
    },

    end(on) {
      const el = h('div.end-wrap');
      let shown = null;
      const again = button('Rematch', () => on.rematch(), '.main.wide');
      const note = h('p.note', { role: 'status' });
      function render(p) {
        const { state, me } = p, other = 1 - me, names = state.players.map(x => x.name);
        const res = [0, 1].map(i => FT.rules.score(state, i));
        const colors = [0, 1].map(i => FT.render.colors(state, i).main);
        const labels = [];
        for (const r of res) for (const x of r.parts) if (!labels.includes(x.label)) labels.push(x.label);
        const part = (i, l) => { const x = res[i].parts.find(y => y.label === l); return x ? x.v : 0; };
        const head = i => h('th', { scope: 'col' }, swatch(colors[i]), i === me ? 'You' : names[i]);
        el.replaceChildren(h('section.panel.end', { 'aria-label': 'Result' },
          h('header', null,
            h('h1', null, state.winner === 'draw' ? 'A draw' : state.winner === me ? 'You win' : `${names[other]} wins`),
            h('p', null, reason(state, me, res))),
          h('div.end-body', null,
            h('table.score.num', null,
              h('thead', null, h('tr', null, h('td'), head(me), head(other))),
              h('tbody', null, labels.map(l => h('tr', null, h('th', { scope: 'row' }, l), h('td', null, part(me, l)), h('td', null, part(other, l))))),
              h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, 'Score'), h('td', null, res[me].total), h('td', null, res[other].total)))),
            chart(p.history || [], colors, me, names)),
          note,
          h('div.btn-row', null, again, button('View the map', () => on.viewMap()), button('Main menu', () => on.leave()))));
      }
      return {
        el,
        update(p) {
          if (shown !== p.state) { shown = p.state; render(p); }
          const name = p.state.players[1 - p.me].name;
          setText(again, p.rematchWanted === 'me' ? `Waiting for ${name}` : p.rematchWanted === 'peer' ? 'Accept the rematch' : 'Rematch');
          setOff(again, p.rematchWanted === 'me' || p.online === false);
          setText(note, p.online === false ? `${name} is offline` + (p.delivered ? '.' : ' and may not have seen the last turn yet. Keep this page open until they are back.') : p.rematchWanted === 'peer' ? `${name} wants a rematch.` : '');
        },
      };
    },

    overlay(on) {
      const title = h('h2'), text = h('p.lead'), b = button('', () => on.overlayButton(), '.main.wide');
      return {
        el: dialog('Message', title, text, b),
        update(p) { setText(title, p.title); setText(text, p.text || ''); setText(b, p.button || ''); b.hidden = !p.button; },
      };
    },
  };

  const swatch = color => { const s = h('i.swatch', { 'aria-hidden': 'true' }); s.style.background = color; return s; };

  function reason(state, me, res) {
    const w = state.winner, name = i => state.players[i].name;
    const turn = state.maxTurns ? Math.min(state.turn, state.maxTurns) : state.turn;
    const totals = `${res[me].total} to ${res[1 - me].total}`;
    if (w === 'draw') return `Nothing between you after ${turn} turns: ${totals}.`;
    const capital = CIVS[state.players[1 - w].civ].capital;
    if (state.winType === 'capital') return w === me ? `You captured ${capital}, the capital of ${name(1 - me)}, on turn ${turn}.` : `${name(w)} captured your capital, ${capital}, on turn ${turn}.`;
    if (state.winType === 'fair') return w === me ? `Your World's Fair opened on turn ${turn}.` : `${name(w)} opened the World's Fair on turn ${turn}.`;
    if (state.winType === 'space' && state.players[1 - w].projects.includes('marscolony')) return `You both founded a colony on Mars on turn ${turn}, but ${w === me ? 'yours' : 'the one of ' + name(w)} was ready first.`;
    if (state.winType === 'space') return w === me ? `Your colony on Mars was founded on turn ${turn}.` : `${name(w)} founded a colony on Mars on turn ${turn}.`;
    if (state.winType === 'resign') return w === me ? `${name(1 - me)} resigned on turn ${turn}.` : `You resigned on turn ${turn}.`;
    if (state.winType === 'conquest') {
      const gone = !FT.rules.citiesOf(state, 1 - w).length;
      return w === me ? (gone ? `${name(1 - me)} has no city left on turn ${turn}.` : `You held ${capital}, the capital of ${name(1 - me)}, until turn ${turn}.`)
        : gone ? `You lost your last city on turn ${turn}.` : `${name(w)} held your capital, ${capital}, until turn ${turn}.`;
    }
    if (!state.maxTurns) return `You both got there on turn ${turn}. The score decided: ${totals}.`;
    return `On score, ${totals}, after ${turn} turns.`;
  }

  // Score by turn: two direct-labelled lines, mine drawn on top and thicker.
  function chart(history, colors, me, names) {
    if (history.length < 2) return null;
    const W = 420, H = 210, L = 34, R = 74, T = 14, B = 26;
    const turns = history.length;
    // A long match has hundreds of turns: about one point for every two pixels is all one can see. The last one stays.
    if (turns > 160) { const step = Math.ceil(turns / 160); history = history.filter((_, t) => (turns - 1 - t) % step === 0); }
    const top = Math.max(10, ...history.flat());
    const unit = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000].find(u => top / u <= 4) || Math.ceil(top / 4);
    const max = Math.ceil(top / unit) * unit, last = history.length - 1;
    const x = t => L + (W - L - R) * t / last, y = v => H - B - (H - T - B) * v / max;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart num', role: 'img', 'aria-label': `Score by turn. You ${history[last][me]}, ${names[1 - me]} ${history[last][1 - me]}.` });
    for (let v = 0; v <= max; v += unit) {
      s.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }), svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v)));
    }
    const ends = [0, 1].map(i => y(history[last][i]));
    if (Math.abs(ends[0] - ends[1]) < 15) {   // keep the two names apart
      const up = history[last][0] >= history[last][1] ? 0 : 1, mid = (ends[0] + ends[1]) / 2;
      ends[up] = mid - 7.5; ends[1 - up] = mid + 7.5;
    }
    for (const i of [1 - me, me]) {
      s.append(svg('polyline', { points: history.map((p, t) => `${x(t).toFixed(1)},${y(p[i]).toFixed(1)}`).join(' '), fill: 'none', stroke: colors[i], 'stroke-width': i === me ? 3 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
        svg('circle', { cx: x(last), cy: y(history[last][i]), r: 4, fill: colors[i] }));
      const label = i === me ? 'You' : names[i].length > 9 ? names[i].slice(0, 8) + '…' : names[i];
      s.append(svg('text', { x: W - R + 9, y: ends[i] + 4, class: 'name' }, label));
    }
    s.append(svg('text', { x: L, y: H - 7 }, 'Turn 1'), svg('text', { x: W - R, y: H - 7, 'text-anchor': 'end' }, String(turns)));
    return h('figure', null, h('figcaption.label', null, 'Score by turn'), s);
  }

  FT.screens = {
    cleanName,
    mount(rootEl, on) {
      let name = null, screen = null, returnFocus = null;
      return {
        get current() { return name; },
        show(next, props = {}) {
          if (next !== name) {
            if (!name) returnFocus = document.activeElement;
            screen = build[next](on);
            name = next;
            screen.update(props);
            rootEl.replaceChildren(screen.el);
            rootEl.dataset.screen = next;
            if (['howto', 'pause', 'overlay'].includes(next)) {
              const first = screen.el.querySelector('.btn.main:not([hidden])');
              if (first) first.focus({ preventScroll: true });
            }
          } else screen.update(props);
        },
        hide() {
          if (!name) return;
          name = screen = null;
          rootEl.replaceChildren();
          delete rootEl.dataset.screen;
          if (returnFocus && returnFocus.isConnected && returnFocus !== document.body) returnFocus.focus({ preventScroll: true });
          returnFocus = null;
        },
      };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
