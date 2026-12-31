// Everything that is not the match itself: menu, lobby, join, how to play, pause, end screen, overlays.
// Each screen is built once and then only updated, so typing in a field survives network events.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA;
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
    const c = D.CIVS[civ];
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

  // Name field plus the two civ cards. Used by menu, lobby and join.
  function identity(id, onChange) {
    let civ = null;
    const input = h('input.field', {
      type: 'text', id: id + '-name', maxlength: NAME_MAX, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false',
      oninput: () => onChange(value()),
      onkeydown: e => { if (e.key === 'Enter') input.blur(); },
    });
    const cards = Object.keys(D.CIVS).map(key => {
      const c = D.CIVS[key];
      const card = h('button.civ', { type: 'button', role: 'radio', onclick: () => { pick(key); onChange(value()); } },
        crest(key),
        h('span.civ-text', null,
          h('span.civ-name', null, c.name), h('span.civ-leader', null, c.leader),
          h('span.civ-ability', null, h('b', null, c.ability + ':'), ' ' + c.abilityText),
          h('span.civ-ability', null, h('b', null, c.leaderAbility + ':'), ' ' + c.leaderText)));
      card.style.setProperty('--civ', c.color);
      card.style.setProperty('--civ-accent', c.accent);
      return { key, card };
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
      set(me) {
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
  const civName = civ => (D.CIVS[civ] ? D.CIVS[civ].name : '');

  function relayText(relays) {
    return relays > 0 ? '' : 'Connecting to the relay servers. If this stays here, check your internet connection.';
  }

  const sheet = (...kids) => h('section.sheet', null, h('div.sheet-in', null, kids));
  const dialog = (label, ...kids) => h('div.veil', null, h('section.panel.dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, kids));
  const button = (text, fn, cls = '') => h('button.btn' + cls, { type: 'button', onclick: fn }, text);

  const TIMER = `${D.TURN_SECONDS.first} seconds for turn 1, then ${D.TURN_SECONDS.from}, growing to ${D.TURN_SECONDS.to} by turn ${D.MAX_TURNS}`;
  const MAC = /Mac/.test(navigator.platform) && !navigator.maxTouchPoints;
  const LEVELS = [['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']];

  const build = {
    menu(on) {
      const id = identity('menu', v => on.saveMe(v));
      const levels = LEVELS.map(([key, text]) => {
        const b = h('button.level', { type: 'button', role: 'radio', onclick: () => { pick(key); on.setLevel(key); } }, text);
        return { key, b };
      });
      function pick(key) { for (const l of levels) l.b.setAttribute('aria-checked', String(l.key === key)); }
      const saves = h('div.saves');
      const cont = (s, i) => h('button.btn.continue' + (i ? '' : '.main'), { type: 'button', onclick: () => on.continueGame(s.id) },
        h('span', null, s.over ? 'Show the result' : 'Continue'),
        h('span.sub', null, (s.over ? 'Match' : `Turn ${s.turn} of ${s.maxTurns},`) + ` against ${s.opponent}`));
      const online = button('Create online game', () => on.createOnline(), '.main.wide');
      const el = sheet(
        h('header.title', null, h('h1', null, 'Forty Turns'), h('p', null, 'Two players, one map, thirty minutes.')),
        saves, id.el, online,
        h('div.practice', null,
          button('Practise against the computer', () => on.practise()),
          h('div.levels', { role: 'radiogroup', 'aria-label': 'Computer level' }, levels.map(l => l.b))),
        button('How to play', () => on.howTo(), '.quiet.link'));
      return {
        el,
        update(p) {
          id.set(p);
          pick(p.level);
          const list = p.saves || [];
          if (saves.childElementCount !== list.length) saves.replaceChildren(...list.map(cont));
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
      let settings = { timer: true, handicaps: [0, 0] };
      const send = change => on.setSettings({ ...settings, ...change });
      const timer = h('input', { type: 'checkbox', onchange: () => send({ timer: timer.checked }) });
      const bonus = [0, 1].map(i => {
        const who = h('span.handicap-who'), val = h('output.num');
        const step = d => { const v = settings.handicaps.slice(); v[i] = Math.max(0, Math.min(5, v[i] + d)); send({ handicaps: v }); };
        const less = h('button.btn.round', { type: 'button', onclick: () => step(-1) }, '−');
        const more = h('button.btn.round', { type: 'button', onclick: () => step(1) }, '+');
        return {
          el: h('div.handicap', null, who, less, val, more),
          set(name, v) {
            setText(who, name); setText(val, v ? `+${v * D.HANDICAP_STEP}%` : 'None');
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
        h('div.label', null, 'Match settings'),
        h('label.check', null, timer, h('span', null, 'Turn timer', h('small', null, TIMER))),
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
          id.set(p.me);
          const other = p.peer ? p.peer.name || 'Guest' : 'Nobody yet';
          mine.set(p.me.name || 'Host', civName(p.me.civ), p.relays > 0);
          peer.set(other, p.peer ? (p.peerOnline ? civName(p.peer.civ) : 'Offline') : 'Waiting', p.peer && p.peerOnline);
          timer.checked = p.settings.timer;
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
      const host = person('Host');
      const note = h('p.note', { role: 'status' }), error = h('p.error', { role: 'alert' });
      const el = sheet(
        h('header.title', null, h('h1', null, 'Forty Turns'), h('p', null, 'You are invited to a match.')),
        h('div.people', null, host.el), id.el, error, go, note,
        button('How to play', () => on.howTo(), '.quiet.link'), button('Leave', () => on.leave(), '.quiet.link'));
      return {
        el,
        update(p) {
          waiting = !!p.waiting;
          id.set(p.me);
          const name = p.peer ? p.peer.name || 'Host' : 'Looking for the host';
          host.set(name, p.peer ? (p.peerOnline ? civName(p.peer.civ) : 'Offline') : '', p.peer && p.peerOnline);
          host.el.hidden = !waiting && !p.peer;
          go.hidden = waiting;
          setText(error, p.error || '');
          const s = p.settings, extra = s && s.handicaps[1] ? ` You get +${s.handicaps[1] * D.HANDICAP_STEP}% on all yields.` : '', clock = !s ? '' : s.timer ? ` Turn timer: ${TIMER}.` : ' No turn timer.';
          setText(note, p.full || !waiting ? '' : relayText(p.relays)
            || (p.peer && p.peerOnline ? `You are in. ${name} starts the match.` + extra + clock : 'You are in. The host is not online yet, keep this page open.'));
        },
      };
    },

    howto(on) {
      const pct = D.LOW_CITY_BONUS;
      const icons = (...ids) => h('span.how-icons', null, ids.map(i => FT.render && FT.render.icon ? FT.render.icon(i, 28) : null));
      const rule = (title, text, ids) => h('li', null, h('h3', null, title), h('p', null, text), ids && icons(...ids));
      const el = dialog('How to play',
        h('h2', null, 'How to play'),
        h('ol.how', null,
          rule('Win', `Capture the enemy capital, finish the World's Fair, or have the higher score after turn ${D.MAX_TURNS}.`),
          rule('Turns', 'You both plan at the same time. When both have pressed End turn, everything happens at once. If the turn timer is on, your turn ends by itself at zero.'),
          rule('Cities', `A settler founds a city, at least ${D.CITY.minDistance} tiles from any other. Few cities earn more on everything: one +${pct[1]}%, two +${pct[2]}%, three +${pct[3]}%, four +${pct[4]}%, five or more nothing.`, ['settler']),
          rule('Yields', 'Food grows the city, production builds, gold buys and pays the army, science learns technologies.', ['f', 'p', 'g', 's']),
          rule('Fighting', 'No luck involved. You see the exact damage before you attack. Hills, forest and fortifying help the defender. Only units that fight up close can take a city. A city with walls shoots at one enemy within ' + D.CITY.strikeRange + ' tiles each turn, before anyone moves. A settler is safe while its owner has no city.', ['warrior', 'archer']),
          rule('Controls', 'Tap a unit, then tap a tile to send it there. Tap an enemy to see the fight, tap again to attack. Drag to move the map, ' + (MAC ? 'pinch to zoom (with a mouse: Command and the wheel).' : 'pinch or scroll to zoom.'))),
        h('p.keys', null, 'Keys: Space next step, Esc close, arrows move the map, + and − zoom, T technologies, Y yields. Right click also gives orders.'),
        button('Got it', () => on.back(), '.main.wide'));
      return { el, update() {} };
    },

    pause(on) {
      const copy = button('Copy the match link', async () => {
        const ok = await on.copyLink();
        setText(copy, ok === false ? 'Could not copy' : 'Copied');
        clearTimeout(copy.timer);
        copy.timer = setTimeout(() => setText(copy, 'Copy the match link'), 1800);
      });
      const el = dialog('Menu', h('h2', null, 'Menu'), h('div.stack', null,
        button('Back to the match', () => on.resume(), '.main'), button('How to play', () => on.howTo()), copy,
        button('Leave the match', () => on.leave())),
        h('p.fine', null, 'The match is saved. You can continue it from the main menu.'));
      return { el, update(p) { copy.hidden = !p.online || !p.link; } };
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
    const turn = Math.min(state.turn, state.maxTurns);
    const totals = `${res[me].total} to ${res[1 - me].total}`;
    if (w === 'draw') return `Nothing between you after ${turn} turns: ${totals}.`;
    const capital = `${D.CIVS[state.players[1 - w].civ].capital}`;
    if (state.winType === 'capital') return w === me ? `You captured ${capital}, the capital of ${name(1 - me)}, on turn ${turn}.` : `${name(w)} captured your capital, ${capital}, on turn ${turn}.`;
    if (state.winType === 'fair') return w === me ? `Your World's Fair opened on turn ${turn}.` : `${name(w)} opened the World's Fair on turn ${turn}.`;
    return `On score, ${totals}, after ${turn} turns.`;
  }

  // Score by turn: two direct-labelled lines, mine drawn on top and thicker.
  function chart(history, colors, me, names) {
    if (history.length < 2) return null;
    const W = 420, H = 210, L = 34, R = 74, T = 14, B = 26;
    const top = Math.max(10, ...history.flat());
    const unit = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find(u => top / u <= 4) || Math.ceil(top / 4);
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
    s.append(svg('text', { x: L, y: H - 7 }, 'Turn 1'), svg('text', { x: W - R, y: H - 7, 'text-anchor': 'end' }, String(history.length)));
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
