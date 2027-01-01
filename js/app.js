// The controller: menu, lobby, session, turn loop, timer, input on the map, saving.
// It never changes a game state. What I plan lives in M.orders; the panels show state + orders.
// One set of rules is live at a time (FT.useMode): that of the match on the table, or of the menu choice.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const D = FT.DATA, HEX = FT.hex;
  const params = new URLSearchParams(location.search);
  const LOCAL = params.has('local'), FAST = params.has('fast');
  const ANIMATION_MS = FAST ? 60 : 1400;
  const RAN_OUT = 'Time ran out. The turn ended with the orders given so far.';
  const OTHER_VERSION = 'The other computer has another version of the game. Reload the page on both.';
  const EMPTY = () => ({ units: {}, cities: {}, research: null });
  const clone = o => JSON.parse(JSON.stringify(o));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const isAt = i => Number.isInteger(i) && i >= 0;
  const cap = text => text[0].toUpperCase() + text.slice(1);
  const a = noun => (/^[AEIOU]/.test(noun) ? 'an ' : 'a ') + noun;
  const canStrike = type => !!D.UNITS[type].rng || !['civilian', 'recon'].includes(D.UNITS[type].cls);
  const flying = u => D.UNITS[u.type].domain === 'air';
  const isLong = () => D.MODE === 'long';
  const isBotSave = id => id === 'bot' || id === 'bot-long';     // one practice match for each mode

  let ui = null, screens = null, renderer = null, hud = null, canvas = null;
  let M = null;               // the match on the table, or null
  let session = null;         // the online session, in the lobby and in a match
  let parting = null;         // { session, id, ms }: a finished match whose last turn the other side may still need
  let lobby = null;           // { role, room, key, link, peer, peerOnline, relays, settings, error, waiting, full }
  let showCurrent = null;     // draws the screen that is open, again with fresh props
  let me = { name: '', civ: 'valoria' }, level = 'normal', mode = 'short';
  let gfx = 'simple', broken = false, lostAt = -1e9, errors = 0, errorAt = -1e9;     // the renderer in use; broken: 3D has failed on this page
  let queued = false, stale = false, sayTimer = 0, noticeId = 0, setMeTimer = 0;

  // ---------- Storage: every access can fail (private mode, full disk) ----------
  function read(key, store) {
    try { return JSON.parse((store || localStorage).getItem('ft40.' + key)); } catch (e) { return null; }
  }
  function write(key, value, store) {
    try {
      if (value === null) (store || localStorage).removeItem('ft40.' + key);
      else (store || localStorage).setItem('ft40.' + key, JSON.stringify(value));
      return true;
    } catch (e) { return false; }
  }
  const tab = { get: key => { try { return read(key, sessionStorage); } catch (e) { return null; } }, set: (key, v) => { try { write(key, v, sessionStorage); } catch (e) { /* blocked */ } } };
  const KEEP_SAVES = 20, LOG_MAX = 80;
  const BREAK = 120000;       // ms away from a match after which the clock of the turn starts anew
  const saveIds = () => { const l = read('saves'); return Array.isArray(l) ? l : []; };
  function dropSave(id) {
    write('save.' + id, null);
    if (!isBotSave(id)) write('net.' + id, null);
    write('saves', saveIds().filter(x => x !== id));
  }
  function save() {
    if (!M || M.lost) return;
    const data = {
      v: D.VERSION, id: M.id, kind: M.kind, role: M.role, room: M.room, key: M.key, me: M.me, level: M.level, config: M.config,
      state: M.state, orders: M.orders, submitted: M.phase === 'waiting', history: M.history, log: M.log,
      skipped: [...M.skipped], woken: [...M.woken], left: timeLeft(), at: Date.now(), extended: M.extended, delivered: M.delivered,
      seen: once(M.state, 'seen', () => FT.render.notes(M.state, M.me)),       // how places in the fog looked when they were last in sight
    };
    const known = saveIds(), ids = [M.id, ...known.filter(x => x !== M.id)];
    // A new match makes room: what is over goes first. The practice matches do not push out a match against a friend.
    if (!known.includes(M.id)) {
      const online = ids.filter(x => x !== M.id && !isBotSave(x)), over = online.filter(isOver);
      for (const x of over.concat(online.filter(x => !over.includes(x)).slice(KEEP_SAVES - 1))) { dropSave(x); ids.splice(ids.indexOf(x), 1); }
    }
    write('saves', ids);
    let ok = write('save.' + M.id, data);
    // The disk is full: only matches that are over may go. One that still goes on is worth more than this turn.
    for (const x of ok ? [] : ids.filter(x => x !== M.id && isOver(x)).reverse()) { dropSave(x); if (ok = write('save.' + M.id, data)) break; }
    M.unsaved = !ok;
    tab.set('tab', M.id);
  }
  // Nobody needs it any more: it has ended, and the other side has surely seen that.
  function isOver(id) { const s = read('save.' + id); return !s || (!!s.state && s.state.winner !== null && s.delivered !== false); }
  function loadSave(id) {
    const s = id && read('save.' + id);
    return s && s.v === D.VERSION && s.state && s.state.players && s.config && s.orders && knownMode(s.state.mode) ? s : null;
  }
  const knownMode = m => !m || FT.modes().includes(m);
  // Matches to go on with, newest first. A finished one stays until the other side has surely seen its end.
  const openSaves = () => saveIds().map(loadSave).filter(s => s && (s.state.winner === null || s.delivered === false));

  // ---------- Screens ----------
  function go(fn) { showCurrent = fn; fn(); hud.inert = true; }
  function closeScreen() {
    showCurrent = null; screens.hide(); hud.inert = false;
    canvas.style.pointerEvents = 'none';       // the second half of a double click is not meant for the map
    setTimeout(() => { canvas.style.pointerEvents = ''; }, 350);
  }
  const clearHash = () => { if (location.hash) history.replaceState(null, '', location.pathname + location.search); };
  const redrawScreen = () => { if (showCurrent) showCurrent(); };
  function overlay(title, text, button, action) {
    screenOn.overlayButton = action || (() => {});
    go(() => screens.show('overlay', { title, text, button }));
  }

  // The rules and the picture behind the menu and the lobby follow the choice made there.
  function table(m) { FT.useMode(m); scenery.start(); }
  // Extreme plays only the long game. The choice is kept for when one comes back to it.
  const levelNow = () => (level === 'extreme' && mode !== 'long' ? 'hard' : level);
  const look = () => ({ setting: FT.gfx.get(), now: gfx, can: !!FT.render3d && FT.gfx.supported().can });
  function showMenu() {
    session = null; lobby = null;
    tab.set('tab', null); tab.set('lobby', null); tab.set('joined', null);
    clearHash();
    colour(me.civ);
    const saves = openSaves().map(s => ({ id: s.id, over: s.state.winner !== null, turn: s.state.turn, maxTurns: s.state.maxTurns, opponent: s.state.players[1 - s.me].name, practice: isBotSave(s.id) }));
    go(() => screens.show('menu', { name: me.name, civ: me.civ, level: levelNow(), mode, saves, gfx: look() }));
    table(mode);
  }
  const lobbyError = () => lobby.error || (lobby.differs ? OTHER_VERSION : '');
  function showLobby() {
    go(() => screens.show('lobby', { ...lobby, error: lobbyError(), me, canShare: !!navigator.share }));
    table(lobby.settings.mode);
  }
  function showJoin() {
    go(() => screens.show('join', { ...lobby, error: lobbyError(), me }));
    table(lobby.settings.mode);
  }
  function showEnd() {
    if (!M || M.phase !== 'over') return;
    go(() => screens.show('end', {
      state: M.state, me: M.me, history: M.history, online: M.kind === 'bot' ? null : !!(lobby && lobby.peerOnline), delivered: M.delivered,
      rematchWanted: M.wantRematch ? 'me' : M.peerWantsRematch ? 'peer' : null,
    }));
  }
  function showPause(askResign) {
    go(() => screens.show('pause', {
      online: M.kind === 'online', link: lobby && lobby.link, gfx: look(), askResign,
      canResign: isLong() && M.phase === 'plan', opponent: M.state.players[1 - M.me].name,
    }));
  }
  function colour(civ, foe) {
    const set = (k, v) => document.documentElement.style.setProperty(k, v);
    set('--mine', D.CIVS[civ].color); set('--mine-accent', D.CIVS[civ].accent);
    if (foe) set('--theirs', foe);
  }
  function setMe(next) {
    me = { name: FT.screens.cleanName(next.name), civ: D.CIVS[next.civ] ? next.civ : me.civ };
    write('me', me);
    if (!M) colour(me.civ);
    clearTimeout(setMeTimer);
    if (session) setMeTimer = setTimeout(() => { if (session) session.setMe(me); }, 350);
    redrawScreen();
  }

  const screenOn = {
    saveMe: setMe, setMe,
    createOnline() { openLobby(FT.net.newRoom()); },
    setLevel(lv) { level = lv; write('level', level); redrawScreen(); },
    setMode(m) { mode = m; write('mode', mode); table(mode); redrawScreen(); },
    setGraphics(setting) { FT.gfx.set(setting); broken = false; errors = 0; useRenderer(); redrawScreen(); },
    // The screen asks first when this would wipe a match that goes on.
    practise() {
      const other = Object.keys(D.CIVS).find(c => c !== me.civ);
      startMatch({ id: mode === 'long' ? 'bot-long' : 'bot', kind: 'bot', me: 0, level: levelNow() }, {
        seed: newSeed(), timer: false, ...modeConfig(mode, true),
        players: [{ name: me.name || 'You', civ: me.civ, handicap: 0 }, { name: 'Computer', civ: other, handicap: 0 }],
      });
    },
    continueGame(id) { const s = loadSave(id); if (s) resume(s); else showMenu(); },
    howTo() {
      const back = showCurrent;
      screenOn.back = () => { if (back) go(back); else closeScreen(); };
      go(() => screens.show('howto', { mode: D.MODE }));
    },
    copyLink: () => copyText(lobby.link),
    shareLink() { navigator.share({ title: 'Forty Turns', text: 'Play Forty Turns with me', url: lobby.link }).catch(() => {}); },
    setSettings(s) {
      const other = s.mode !== lobby.settings.mode;
      lobby.settings = s;
      if (other) { mode = s.mode; write('mode', mode); lobby.error = ''; table(mode); }
      session.setSettings(s);
      rememberLobby();
      redrawScreen();
    },
    startMatch: hostStart,
    join(who) {
      setMe(who);
      lobby.waiting = true; lobby.error = '';
      tab.set('joined', lobby.room);
      connect();
      redrawScreen();
    },
    resume() { closeScreen(); },
    resign() {
      closeScreen();
      if (!M || M.state.winner !== null || !isLong()) return;
      if (M.phase !== 'plan') return say('This turn has already ended. You can resign in the next one.');
      M.orders.resign = true;
      endTurn(true);
    },
    leave() {
      if (session && !(parting && parting.session === session)) session.close();
      session = null;
      if (M) { M.epoch++; renderer.skip(); ui.destroy(); ui = null; M = null; }
      showMenu();
    },
    rematch() {
      if (M.kind === 'bot') return startMatch({ id: M.id, kind: 'bot', me: 0, level: M.level }, { ...M.config, seed: newSeed() });
      M.wantRematch = true;
      session.rematch();
      if (!tryRematch()) redrawScreen();
    },
    viewMap() { closeScreen(); say('Open the menu to see the result again.'); },
  };

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* older way below */ }
    const box = document.createElement('textarea');
    box.value = text; box.readOnly = true; box.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(box); box.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* not allowed */ }
    box.remove();
    return ok;
  }
  function newSeed() {
    const fixed = parseInt(params.get('seed'), 10);
    return Number.isInteger(fixed) ? fixed >>> 0 : crypto.getRandomValues(new Uint32Array(1))[0];
  }

  // ---------- Online: lobby and session ----------
  const pageUrl = () => location.origin === 'null' || location.protocol === 'file:' ? location.href.split(/[?#]/)[0] + location.search : location.origin + location.pathname + location.search;
  function newLobby(role, room, key) {
    return {
      role, room, key, link: FT.net.makeLink(pageUrl(), room, key), peer: null, peerOnline: false, relays: 0,
      settings: { timer: true, handicaps: [0, 0], mode: role === 'host' ? mode : 'short', barbarians: true }, error: '', waiting: false, full: false,
    };
  }
  const rememberLobby = () => tab.set('lobby', { room: lobby.room, key: lobby.key, settings: lobby.settings });
  function openLobby(at) {
    lobby = newLobby('host', at.room, at.key);
    clearHash();                 // this tab may have been given its own link
    if (at.settings) lobby.settings = { ...lobby.settings, ...at.settings };
    if (location.protocol === 'file:' && !LOCAL) lobby.error = 'This page is opened from a file, so the link only works on this computer.';
    rememberLobby();
    connect();
    session.setSettings(lobby.settings);
    showLobby();
  }
  function openJoin(at) {
    lobby = newLobby('guest', at.room, at.key);
    showJoin();
    if (tab.get('joined') === at.room) screenOn.join(me);
  }
  function connect() {
    if (session) session.close();
    if (parting && parting.session.room === lobby.room) { parting.session.close(); parting = null; }
    const s = session = FT.net.createSession({
      role: lobby.role, room: lobby.room, key: lobby.key, me, transport: LOCAL ? 'local' : 'mqtt',
      onEvent: e => { if (s === session && onSession[e.type]) onSession[e.type](e); },
    });
  }
  function hostStart() {
    const peer = session && session.peer;
    if (!peer || !lobby.peerOnline || M) return;
    if (lobby.settings.mode === 'long' && !session.peerModes.includes('long')) {
      lobby.error = `${FT.screens.cleanName(peer.name) || 'The other player'} has an older version of this page, without the endless game. They have to reload it first.`;
      return redrawScreen();
    }
    const mine = me.name || 'Host', theirs = FT.screens.cleanName(peer.name) || 'Guest';
    session.start({
      seed: newSeed(), timer: lobby.settings.timer, ...modeConfig(lobby.settings.mode, lobby.settings.barbarians),
      players: [
        { name: mine, civ: me.civ, handicap: lobby.settings.handicaps[0] },
        { name: theirs, civ: D.CIVS[peer.civ] ? peer.civ : 'valoria', handicap: lobby.settings.handicaps[1] },
      ],
    });
  }
  function tryRematch() {
    if (M.role !== 'host' || !M.wantRematch || !M.peerWantsRematch) return false;
    return session.start({ ...M.config, seed: newSeed() });
  }
  // A short match carries no word about modes, as before there were any.
  const modeConfig = (m, barbarians) => m === 'long' ? { mode: 'long', barbarians: barbarians !== false } : {};
  const validConfig = c => c && knownMode(c.mode) && Number.isInteger(c.seed) && Array.isArray(c.players) && c.players.length === 2 && c.players.every(p => p && typeof p.name === 'string' && D.CIVS[p.civ]);
  const onlineMatch = () => ({ id: `${lobby.room}.${lobby.role}`, kind: 'online', role: lobby.role, room: lobby.room, key: lobby.key, me: lobby.role === 'host' ? 0 : 1 });
  function lost(title, text, button, action) {
    if (M) { M.epoch++; M.lost = true; M.phase = 'waiting'; M.deadline = null; renderer.skip(); }   // lost: a newer tab may own the save now
    if (parting && parting.session === session) parting = null;
    session.close();
    overlay(title, text, button, action);
  }

  const onSession = {
    status(e) {
      const cut = lobby.relays > 0 && !e.relays;
      lobby.relays = e.relays; lobby.peerOnline = e.peerOnline;
      if (M && cut && M.phase === 'plan') say('No connection. You can go on planning, the game keeps trying to reconnect.', 'bad');
      if (M) refresh();
      redrawScreen();
    },
    version(e) {
      lobby.differs = !e.same;
      if (M) { tellVersion(); refresh(); }
      redrawScreen();
    },
    peer(e) {
      lobby.peer = { name: FT.screens.cleanName(e.name), civ: e.civ };
      if (lobby.full) { lobby.full = false; lobby.error = ''; }
      if (M) refresh();
      redrawScreen();
    },
    settings(e) {
      lobby.settings = { timer: e.timer, handicaps: e.handicaps, mode: e.mode, barbarians: e.barbarians };
      if (!M) table(e.mode);
      redrawScreen();
    },
    start(e) {
      if (!validConfig(e.config)) return lost('This match cannot start', 'The two computers run different versions of the game. Reload the page on both.', 'Reload', () => location.reload());
      startMatch(onlineMatch(), e.config);
    },
    submitted(e) {
      if (!M || M.phase !== 'plan' || e.turn !== M.state.turn) return;
      M.orders = { ...EMPTY(), ...clone(e.orders) };
      M.phase = 'waiting'; M.preview = null; M.deadline = null;
      save(); refresh();
    },
    peerReady(e) { if (M) { M.peerReady = e.turn; refresh(); } },
    turn(e) { playTurn(e.turn, e.orders); },
    state(e) { adopt(e.state); },
    rematch() {
      if (!M) return;
      M.peerWantsRematch = true;
      if (tryRematch()) return;
      if (M.phase === 'over' && !showCurrent) showEnd(); else redrawScreen();
    },
    full() {
      if (M) return lost('Open on another device', 'This match is open on another device or in another browser. Close it there, then continue here from the main menu in about a minute.', 'Main menu', screenOn.leave);
      // The session goes on asking, and gets in as soon as the seat is free.
      lobby.full = true;
      lobby.error = 'Your seat is still in use on another device or in another browser. Close the game there. This page then joins by itself, within about a minute.';
      redrawScreen();
    },
    replaced() { lost('Open in another tab', 'This match is now running in a newer tab.', 'Play here instead', () => location.reload()); },
    error(e) { lobby.error = e.text; redrawScreen(); },
  };

  // ---------- Starting, resuming, catching up ----------
  function enter(base, config, state) {
    scenery.stop();
    FT.useMode(FT.modeOf(state));
    if (M) { M.epoch++; renderer.skip(); }
    if (ui) ui.destroy();
    M = {
      ...base, config, state, shown: state, orders: EMPTY(), phase: 'plan', epoch: 0, history: [], log: [], notices: [],
      selected: null, preview: null, techOpen: false, techByNext: false, logOpen: false, panel: null, panelByNext: null, placing: null, showYields: false, hover: null,
      skipped: new Set(), woken: new Set(), deadline: null, held: null, extended: false, peerReady: 0, openedAt: 0,
      wantRematch: false, peerWantsRematch: false, delivered: base.kind === 'bot', auto: 0, autoDone: null,
    };
    if (parting && parting.session === session) parting = null;     // a rematch on the same session
    colour(config.players[M.me].civ);
    if (FT.render.colors) {
      const mine = FT.render.colors(state, M.me);
      document.documentElement.style.setProperty('--mine', mine.main);
      document.documentElement.style.setProperty('--mine-accent', mine.accent);
      document.documentElement.style.setProperty('--theirs', FT.render.colors(state, 1 - M.me).main);
    }
    tab.set('lobby', null);
    closeScreen();
    ui = FT.ui.mount(hud, uiOn);
  }
  function lookHome() {
    const { state } = M, cities = FT.rules.citiesOf(state, M.me), units = FT.rules.unitsOf(state, M.me);
    const home = cities.find(c => c.capital) || cities[0] || units[0];
    refreshNow();
    if (!home) return;
    // The menu left its own zoom behind. The 3D world is worth a closer look.
    const side = Math.min(innerWidth, innerHeight), size = gfx === 'high' ? Math.max(44, Math.min(92, side / 11)) : Math.max(40, Math.min(66, side / 13));
    renderer.camera.zoomAt(innerWidth / 2, innerHeight / 2, size / renderer.camera.zoom);
    renderer.camera.centerOn(home.at, false);
  }
  function startMatch(base, config) {
    const state = FT.engine.createGame({ seed: config.seed, players: config.players, ...(config.mode ? modeConfig(config.mode, config.barbarians) : {}) });
    enter(base, config, state);
    if (session) session.setLocalState(state);
    lookHome();
    openTurn();
  }
  function resume(s) {
    if (s.kind === 'online') {
      lobby = newLobby(s.role, s.room, s.key);
      Object.assign(lobby.settings, { timer: s.config.timer, mode: FT.modeOf(s.state), barbarians: s.config.barbarians !== false });
      lobby.peer = { name: s.state.players[1 - s.me].name, civ: s.state.players[1 - s.me].civ };
      me = { ...me, name: s.state.players[s.me].name || me.name };
      if (s.role === 'guest') history.replaceState(null, '', lobby.link); else clearHash();
      connect();
      session.setLocalState(s.state);     // same task as createSession, so the session knows the match first
    } else session = null;
    FT.useMode(FT.modeOf(s.state));
    if (s.seen) FT.render.recall(s.state, s.me, s.seen);       // before the first picture
    enter({ id: s.id, kind: s.kind, role: s.role, room: s.room, key: s.key, me: s.me, level: s.level }, s.config, s.state);
    M.history = s.history || []; M.log = s.log || []; M.notices = pickNotices(M.log); M.delivered = s.delivered !== false;
    lookHome();
    openTurn(s);
  }
  // The other computer is ahead (or the host's version counts): take its state, whatever was going on here.
  function adopt(state) {
    if (!M) {
      const config = { seed: state.seed, timer: lobby.settings.timer, ...modeConfig(state.mode, !state.wild || state.wild.camps), players: state.players.map(p => ({ name: p.name, civ: p.civ, handicap: p.handicap })) };
      enter(onlineMatch(), config, state);
      lookHome();
    }
    FT.useMode(FT.modeOf(state));
    M.epoch++;
    renderer.skip();
    M.state = M.shown = state;
    M.orders = EMPTY(); M.log = []; M.notices = []; M.selected = M.preview = M.placing = null; M.woken = new Set();
    fillHistory();
    openTurn();
    if (state.winner === null && state.turn > 1 && !lobby.differs) say('Caught up with the other computer.');
  }
  function fillHistory() {
    const turns = M.state.winner === null ? M.state.turn - 1 : M.state.turn;
    const now = [0, 1].map(p => FT.rules.score(M.state, p).total);
    M.history.length = Math.min(M.history.length, turns);
    while (M.history.length < turns) M.history.push(now);
  }

  // ---------- Turn loop ----------
  // saved: this very turn was open before a refresh, with these orders.
  function openTurn(saved) {
    const over = M.state.winner !== null, now = Date.now();
    M.shown = M.state;
    M.phase = over ? 'over' : 'plan';
    M.openedAt = performance.now();
    M.preview = M.placing = null; M.hover = null;
    M.skipped = new Set(saved ? saved.skipped : []);
    if (saved) { M.orders = saved.orders; M.woken = new Set(saved.woken); }
    M.extended = !!(saved && saved.extended);
    M.deadline = M.held = null;
    if (!over && M.config.timer) {
      if (!saved) M.deadline = now + fullTime();
      else if (Number.isFinite(saved.left) && now - saved.at < BREAK) M.deadline = now + Math.max(saved.left, 15000);
      else M.held = fullTime();
    }
    if (over) {
      M.selected = M.panel = null; M.notices = []; M.techOpen = M.logOpen = false;
      if (!M.delivered) {
        if (parting && parting.session !== session) parting.session.close();
        parting = { session, id: M.id, ms: 0 };
      }
      save(); refreshNow(); showEnd();
      if (M.autoDone) M.autoDone();
      return;
    }
    if (saved && saved.submitted) { endTurn(true); return; }
    const first = needyUnits()[0];
    if (first) select({ unit: first.id }, true);
    save();
    tellVersion();
    if (M.held !== null && !peerHere()) say(`The clock starts when ${M.state.players[1 - M.me].name} is here too.`);
    refresh();
    if (M.auto > 0) autoStep(); else if (M.autoDone) M.autoDone();
  }

  const peerHere = () => M.kind === 'bot' || lobby.peerOnline;
  const fullTime = () => FT.rules.turnSeconds(M.state.turn) * 1000;
  // ms left in this turn, null without a clock. held: the clock of a turn that was left for long waits for the other player.
  const timeLeft = () => M.phase !== 'plan' ? null : M.held !== null ? M.held : M.deadline === null ? null : Math.max(0, M.deadline - Date.now());
  // These two stay until they are closed, and come again with the next turn.
  function stay(key, text) { if (!M.notices.some(n => n.key === key)) M.notices = [{ id: ++noticeId, key, tone: 'bad', text, first: true }].concat(M.notices); }
  function tellVersion() {
    if (M.kind === 'online' && lobby.differs) stay('version', OTHER_VERSION); else M.notices = M.notices.filter(n => n.key !== 'version');
    if (M.unsaved) stay('unsaved', 'This browser has no room to save the match. Keep this page open.');
  }

  function endTurn(force) {
    if (!M || M.phase !== 'plan') return;
    // A second click meant for the last turn must not end the next one.
    if (!force && performance.now() - M.openedAt < 400) return;
    const m = M, turn = m.state.turn;
    m.phase = 'waiting'; m.preview = m.placing = null; m.deadline = null; m.hover = null;
    save();
    refresh();
    if (m.kind === 'online') { session.submit(turn, m.orders); return; }
    setTimeout(() => {
      if (M !== m || m.phase !== 'waiting' || m.state.turn !== turn) return;
      playTurn(turn, [m.orders, FT.ai.plan(m.state, 1, { level: m.level, seed: m.state.seed })]);
    }, 20);
  }

  async function playTurn(turn, orders) {
    const m = M;
    if (!m || turn !== m.state.turn || m.state.winner !== null) return;
    const prev = m.state, { state, events } = FT.engine.resolveTurn(prev, orders);
    const epoch = ++m.epoch;
    m.state = state;
    m.orders = EMPTY(); m.phase = 'playing'; m.preview = m.placing = null; m.selected = null; m.hover = null; m.deadline = null;
    m.skipped = new Set(); m.woken = wokenBy(prev, state); m.extended = false;
    m.log = tell(events, prev, state); m.notices = [];
    fillHistory();
    if (session) session.setLocalState(state);
    save();
    refreshNow();
    // Whatever goes wrong in the film, the next turn has to open.
    try {
      // A tab that gets hidden half-way stops animating: never wait for it longer than this.
      if (!document.hidden) await Promise.race([renderer.playEvents(events, m.me, { prevState: prev, nextState: state, ms: ANIMATION_MS }), wait(ANIMATION_MS + 1500)]);
      if (M !== m || m.epoch !== epoch) return;
      renderer.skip();
    } catch (e) {
      if (M !== m || m.epoch !== epoch) return;
      mapFailed(e);
    }
    m.notices = pickNotices(m.log).concat(m.notices.filter(n => n.passing));      // such as: the map is flat now
    openTurn();
    if (m.ranOut === turn && m.phase === 'plan') say(RAN_OUT);
  }

  // Sleeping and fortified units that see an enemy who was not there before ask for orders again.
  function wokenBy(prev, next) {
    const before = visibleOf(prev), now = visibleOf(next), out = new Set();
    const fresh = Object.values(next.units).filter(e => e.owner !== M.me && now[e.at] && !(prev.units[e.id] && before[prev.units[e.id].at]));
    for (const u of FT.rules.unitsOf(next, M.me)) {
      if (fresh.some(e => HEX.dist(e.at, u.at) <= D.UNITS[u.type].sight + 1)) out.add(u.id);
    }
    return out;
  }

  function tick() {
    const now = Date.now(), gap = now - tick.last;
    tick.last = now;
    if (parting) checkDelivered(Math.min(gap, 1000));
    if (!M || M.phase !== 'plan') return;
    if (M.deadline !== null && gap > BREAK) { M.held = fullTime(); M.deadline = null; }     // asleep for long: as if the match was opened again
    if (M.held !== null && peerHere()) { M.deadline = now + M.held; M.held = null; }
    if (M.deadline === null) return;
    if (gap > 5000 && !M.extended) {     // the computer was asleep: give a moment to look, once per turn
      M.extended = true;
      M.deadline = Math.max(M.deadline, now + 15000);
    }
    const left = Math.ceil((M.deadline - now) / 1000);
    if (left <= 0) {
      M.ranOut = M.state.turn; M.techOpen = M.techByNext = false;
      endTurn(true);
      say(RAN_OUT);
    }
    else if (left !== tick.shown) { tick.shown = left; refresh(); }
  }
  // A dead connection still counts as online for 13 s. After 15 s together the other side has the last turn.
  function checkDelivered(ms) {
    const p = parting;
    p.ms = p.session.connected ? p.ms + ms : 0;
    if (p.ms < 15000) return;
    parting = null;
    const s = loadSave(p.id);
    if (s) write('save.' + p.id, { ...s, delivered: true });
    if (p.session !== session) return p.session.close();
    M.delivered = true;
    redrawScreen();
  }
  tick.last = Date.now();
  tick.shown = 0;

  // ---------- What happened, in words ----------
  function tell(events, prev, next) {
    const mine = M.me, foe = 1 - mine, foeName = next.players[foe].name, out = [];
    const long = FT.modeOf(next) === 'long', wild = 2;       // the third side of the long game: barbarians and city-states
    const unit = id => prev.units[id] || next.units[id], city = id => next.cities[id] || prev.cities[id], before = id => prev.cities[id] || next.cities[id];
    const typeName = id => { const u = unit(id); return u ? (u.owner === wild ? 'barbarian ' : '') + D.UNITS[u.type].name : 'unit'; };
    const itemName = id => (D.UNITS[id] || D.BUILDINGS[id] || D.WONDERS[id] || D.DISTRICTS[id] || D.PROJECTS[id] || { name: id }).name;
    const ownerOf = id => { const u = unit(id); return u ? u.owner : null; };
    const isMine = (kind, id) => kind === 'city' ? !!before(id) && before(id).owner === mine : ownerOf(id) === mine;
    const add = (tone, text, tile, minor) => out.push({ id: ++noticeId, tone, text, minor: !!minor, ...(isAt(tile) ? { tile } : {}) });
    // What decides the match comes before everything else and is never left out.
    const alarm = (good, text, tile) => { add(good ? 'good' : 'bad', text, tile); out[out.length - 1].first = true; };
    const witnessed = FT.render.witness(events, mine, prev, next), place = e => witnessed(e) ? e.at : undefined;       // far away in the fog: no place is given away
    const hits = new Map();       // what of mine was hit, all blows added up
    const hit = (key, name, tile, dmg, by) => {
      const h = hits.get(key) || { name, tile, dmg: 0, by: new Map() };
      h.dmg += dmg; h.by.set(by, (h.by.get(by) || 0) + 1);
      hits.set(key, h);
    };
    // "an Archer, 3× Artillery and Graypeak (twice)"
    const byWhom = by => names([...by].map(([who, n]) => n === 1 ? who : /^an? /.test(who) ? who.replace(/^an? /, n + '× ') : `${who} (${n === 2 ? 'twice' : n + ' times'})`));
    const names = list => list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];
    const tale = {
      shot(e) {
        const byMe = e.unit !== undefined ? ownerOf(e.unit) === mine : city(e.city).owner === mine;
        const name = e.target === 'city' ? city(e.id).name : typeName(e.id);
        if (!byMe && !isMine(e.target, e.id)) return;       // the other player and the neutrals among themselves
        if (!byMe) return hit(e.target[0] + e.id, e.target === 'city' ? name : 'Your ' + name, e.to, e.dmg, e.unit !== undefined ? a(typeName(e.unit)) : city(e.city).name);
        add('info', `${e.unit !== undefined ? 'Your ' + typeName(e.unit) : city(e.city).name} shot at ${e.target === 'city' ? name : a(name)}: ${e.dmg} damage.`, e.to, true);
      },
      melee(e) {
        // dmgA and dmgB are what a and b lose.
        const c = e.city === undefined ? null : city(e.city);
        if (ownerOf(e.a) === mine) add('info', `Your ${typeName(e.a)} attacked ${c ? c.name : a(typeName(e.b))}: dealt ${e.dmgB}, took ${e.dmgA}.`, e.at, true);
        else if (!isMine(c ? 'city' : 'unit', c ? c.id : e.b)) return;
        else if (c) hit('c' + c.id, c.name, e.at, e.dmgB, a(typeName(e.a)));
        else hit('u' + e.b, 'Your ' + typeName(e.b), e.at, e.dmgB, a(typeName(e.a)));
      },
      clash(e) {
        if (ownerOf(e.a) !== mine && ownerOf(e.b) !== mine) return;
        const [own, other, dealt, took] = ownerOf(e.a) === mine ? [e.a, e.b, e.dmgB, e.dmgA] : [e.b, e.a, e.dmgA, e.dmgB];
        add('info', `Your ${typeName(own)} ran into ${a(typeName(other))}: dealt ${dealt}, took ${took}.`, e.at);
      },
      die(e) {
        const h = hits.get('u' + e.unit);
        hits.delete('u' + e.unit);
        if (e.owner === mine) add('bad', `You lost ${a(D.UNITS[e.type].name)}${h ? ' to ' + byWhom(h.by) : ''}.`, e.at);
        else if (!witnessed(e)) return;
        else if (e.owner === wild) add('good', `A barbarian ${D.UNITS[e.type].name} was destroyed.`, e.at, true);
        else add('good', `An enemy ${D.UNITS[e.type].name} was destroyed.`, e.at);
      },
      capture(e) {
        hits.delete('c' + e.city);
        if (e.to === mine) add('good', `You captured ${city(e.city).name}.`, e.at); else add('bad', `${foeName} captured ${city(e.city).name}.`, place(e));
      },
      found(e) {
        if (e.owner === mine) add('good', `You founded ${city(e.city).name}.`, e.at); else add('info', `${foeName} founded ${city(e.city).name}.`, e.at);
      },
      grow(e) { if (city(e.city).owner === mine) add('info', `${city(e.city).name} grew to ${e.pop}.`, city(e.city).at, long); },
      starve(e) { if (city(e.city).owner === mine) add('bad', `${city(e.city).name} is starving and lost a citizen.`, city(e.city).at); },
      built(e) { if (city(e.city).owner === mine && !D.WONDERS[e.item] && !D.DISTRICTS[e.item] && !D.PROJECTS[e.item]) add('good', `${city(e.city).name} finished: ${itemName(e.item)}.`, city(e.city).at); },
      bought(e) { if (city(e.city).owner === mine) add('good', `${city(e.city).name} bought: ${itemName(e.item)}.`, city(e.city).at); },
      tech(e) { if (e.p === mine) add('good', `You learned ${D.TECHS[e.id].name}.`); },
      district(e) { if (city(e.city).owner === mine) add('good', `${city(e.city).name} finished its ${D.DISTRICTS[e.id].name}.`, isAt(e.at) ? e.at : city(e.city).at); },
      improve(e) { if (e.p === mine) add('info', `Your builder finished: ${D.IMPROVEMENTS[e.imp].name}.`, e.at, true); },
      pillage(e) {
        const owner = prev.tiles[e.at].owner;
        if (e.d) {
          const name = D.DISTRICTS[e.d].name.toLowerCase(), what = `${city(e.city).name}. Projects there lost ${D.DISTRICTS[e.d].damage.lose}% and stand still for ${e.turns} turns.`;
          alarm(e.p === mine, `${e.p === mine ? 'Your' : 'The enemy'} ${typeName(e.unit)} pillaged the ${name} of ${what}${e.p === mine && e.gold ? ` +${e.gold} gold.` : ''}`, e.at);
          return;
        }
        const was = D.IMPROVEMENTS[e.imp] ? D.IMPROVEMENTS[e.imp].name : 'improvement';
        if (e.p === mine) add('good', `Your ${typeName(e.unit)} pillaged the ${was}.${e.gold ? ` +${e.gold} gold.` : ''}`, e.at);
        else if (owner !== null && isMine('city', owner)) add('bad', `${cap(a(typeName(e.unit)))} pillaged your ${was}.`, e.at);
      },
      policy(e) {
        const tree = e.tree && D.POLICY_TREES[e.tree], name = D.POLICIES[e.id] && D.POLICIES[e.id].name;
        if (e.p === mine) {
          if (name) add('good', `You adopted ${name}.`);
          if (tree) add('good', `The ${tree.name} tree is finished. ${tree.text || ''}`.trim());
          if (FT.rules.cultured(next, mine) && !FT.rules.cultured(prev, mine) && e.id === next.players[mine].policies[next.players[mine].policies.length - 1]) add('good', 'You have all policies. From now on your culture counts as science.');
        } else if (tree) add('info', `${foeName} finished the policy tree ${tree.name}.`);
      },
      envoy(e) { if (e.p === mine && city(e.city)) add('info', `Your envoy reached ${city(e.city).name}. You have ${e.n} there.`, city(e.city).at, true); },
      suzerain(e) {
        const c = city(e.city);
        if (!c) return;
        if (e.p === mine) add('good', `You are now the suzerain of ${c.name}.`, c.at);
        else if (e.p === foe) add('bad', `${foeName} is now the suzerain of ${c.name}.`, c.at);
        else add('info', `${c.name} has no suzerain any more.`, c.at);
      },
      camp(e) {
        if (e.p === mine) add('good', 'You cleared a barbarian camp.' + (e.gold ? ` +${e.gold} gold${e.culture ? ` and +${e.culture} culture` : ''}.` : ''), e.at);
        else if (e.p === foe) add('info', `${foeName} cleared a barbarian camp.`, e.at, true);
        else add('info', 'A new barbarian camp was seen.', e.at);
      },
      raid(e) {
        const c = e.city !== undefined && city(e.city);
        if (c && isMine('city', c.id) && !hits.has('c' + c.id)) add('bad', `Barbarians are raiding ${c.name}.`, c.at);
      },
      project(e) {
        const name = D.PROJECTS[e.id].name, c = city(e.city);
        if (e.p === mine) { alarm(true, `You completed: ${name}.`, c && c.at); return; }
        const race = FT.rules.spaceRace(next, foe);
        alarm(false, `${foeName} completed: ${name}.` + (race.left.length ? ` Left until they win: ${race.left.map(id => D.PROJECTS[id].name).join(', ')}. ${race.stop}` : ''), race.at === null ? undefined : race.at);
      },
      // Told at the start and at every quarter, and each turn near the end. In the log it always is.
      projectProgress(e) {
        const p = D.PROJECTS[e.id], was = FT.rules.projectPct(prev, e.p, e.id), say = !was || Math.floor(e.pct / 25) > Math.floor(was / 25) || e.pct >= 75 && !!p.wins;
        let text = (e.p === mine ? 'Your project ' : foeName + ' is working on ') + `${p.name}${e.p === mine ? ' is' : ':'} ${e.pct}% done.`;
        if (e.p === mine) { if (say) alarm(true, text); else add('info', text, undefined, true); return; }
        const race = FT.rules.spaceRace(next, foe), steps = Object.keys(D.PROJECTS).filter(id => !FT.rules.endless(id));
        if (p.wins) text += ` It is the last step and wins the game. ${race.stop}`;
        else if (!was) text += ` Step ${steps.indexOf(e.id) + 1} of ${steps.length} to a colony on Mars, which wins the game.`;
        if (say) alarm(false, text, race.at === null ? undefined : race.at); else add('bad', text, undefined, true);
      },
      hold(e) {
        const n = D.VICTORY.holdTurns, other = next.players[1 - e.p], at = (FT.rules.originalCapital(next, 1 - e.p) || {}).at;
        if (e.p === mine) alarm(true, `You hold the capital of ${other.name}: ${e.turns} of ${n} turns.`, at);
        else alarm(false, `${foeName} holds your capital: ${e.turns} of ${n} turns. Take it back or you lose.`, at);
      },
      hut(e) {
        if (e.p !== mine) return;
        const r = D.HUTS[e.id];
        const what = r.gold ? `+${r.gold} gold` : r.culture ? `+${r.culture} culture` : r.science ? `+${r.science} science` : r.pop ? 'your nearest city grows' : `${a(D.UNITS[r.unit].name)} joins you`;
        add('good', `${r.name}: ${what}.`, e.at);
      },
      wonder(e) {
        const at = city(e.city) ? city(e.city).at : undefined;
        if (e.p === mine) add('good', `You completed the wonder ${D.WONDERS[e.id].name}.`, at); else add('bad', `${foeName} completed the wonder ${D.WONDERS[e.id].name}.`);
      },
      wonderLost(e) {
        if (e.p !== mine) return;
        const name = D.WONDERS[e.id].name, own = next.players[mine].wonders.includes(e.id);
        add(own ? 'info' : 'bad', own ? `Another city of yours finished ${name}. The work on it in ${city(e.city).name} became ${e.gold} gold.` : `Somebody else finished ${name} first. Your work on it became ${e.gold} gold.`, city(e.city).at);
      },
      noRoom(e) { if (city(e.city).owner === mine) add('bad', `No room for the ${itemName(e.item)} in ${city(e.city).name}. It waits until a tile is free.`, city(e.city).at); },
      fair(e) {
        if (e.p === mine) add('good', `Your World's Fair is ${e.pct}% done.`); else add('bad', `${foeName}'s World's Fair is ${e.pct}% done. It wins the game.`);
      },
      disband(e) {
        if (e.p !== mine) return;
        if (e.step < 0) add('info', `Your ${typeName(e.unit)} was disbanded.`, undefined, true);
        else add('bad', `No gold left for the army: your ${typeName(e.unit)} disbanded.`);
      },
      borders(e) { if (city(e.city).owner === mine) add('info', `The borders of ${city(e.city).name} grew.`, city(e.city).at, true); },
      met() { add('info', `You met ${foeName} of ${D.CIVS[next.players[foe].civ].name}.`); },
    };
    for (const e of events) if (e.see[mine] && tale[e.k]) tale[e.k](e);
    if (long && FT.rules.era(next, mine) > FT.rules.era(prev, mine)) add('good', `A new era: ${D.ERAS[FT.rules.era(next, mine)]}.`);
    for (const [, h] of hits) add('bad', `${h.name} was attacked by ${byWhom(h.by)}: ${h.dmg} damage.`, h.tile);
    const left = next.maxTurns ? next.maxTurns - next.turn + 1 : Infinity;
    if (next.winner === null && (left === 10 || left === 5)) add('info', `${left} turns left.`);
    if (next.winner === null && left === 1) add('info', 'This is the last turn.');
    // A huge war would fill the disk and the log: the small things go first.
    return out.length > LOG_MAX ? out.filter(n => !n.minor).slice(0, LOG_MAX) : out;
  }
  function pickNotices(log) {
    const rank = n => n.first ? -1 : { bad: 0, good: 1, info: 2 }[n.tone];
    const best = log.filter(n => !n.minor).sort((a, b) => rank(a) - rank(b) || a.id - b.id).slice(0, isLong() ? 5 : 6);
    // In the long game what decides the match stands on top: a small screen shows only the first few.
    return best.sort((a, b) => (isLong() ? !!b.first - !!a.first : 0) || a.id - b.id);
  }
  // A short word from the game itself, gone after a few seconds.
  function say(text, tone = 'info') {
    M.notices = M.notices.filter(n => !n.passing).concat({ id: ++noticeId, text, tone, passing: true });
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { if (M) { M.notices = M.notices.filter(n => !n.passing); refresh(); } }, 4000);
    refresh();
  }

  // ---------- Planning ----------
  // When the game goes on by itself (next unit, closed tech tree), something else lies under the finger.
  // A tap that comes too fast was meant for what was there before: any tap at first, a bit longer one on the same spot or a key.
  const pressed = { x: 0, y: 0 }, moved = { at: -1e9, x: 0, y: 0 };
  function movedOn() { moved.at = performance.now(); moved.x = pressed.x; moved.y = pressed.y; }
  function tooSoon(x, y) {
    const ms = performance.now() - moved.at;
    return ms < 250 || (ms < 500 && (x === undefined || Math.hypot(x - moved.x, y - moved.y) < 40));
  }
  const planning = () => !!M && M.phase === 'plan';
  const player = () => M.state.players[M.me];
  const research = () => M.orders.research || [player().research, ...player().queue].filter(Boolean);
  // What is left to make after this turn's purchase, which finishes the one already in work (as in the engine).
  const queueOf = c => {
    const o = M.orders.cities[c.id] || {}, q = o.queue || c.queue;
    return !o.buy ? q : D.BUILDINGS[o.buy] || D.DISTRICTS[o.buy] ? q.filter(x => x !== o.buy) : q[0] === o.buy && c.stored[o.buy] ? q.slice(1) : q;
  };
  function planned() { if (M.phase === 'plan') save(); refresh(); }

  // Answers about one state never change, and a mouse on its way over the map asks for them all the time.
  const answers = new WeakMap();
  function once(state, key, ask) {
    let known = answers.get(state);
    if (!known) answers.set(state, known = new Map());
    if (!known.has(key)) known.set(key, ask());
    return known.get(key);
  }

  function needyUnits() {
    return FT.rules.unitsOf(M.state, M.me).filter(u => !M.orders.units[u.id] && !M.skipped.has(u.id) && !u.auto
      && (u.dest !== null ? inDanger(u) || once(M.state, 'stuck' + u.id, () => !FT.rules.findPath(M.state, u, u.dest)) : M.woken.has(u.id) || !(u.sleep || u.fort > 0)));   // no path: water or an enemy turned up there
  }
  // A settler or builder on its way must not walk on into an enemy that has just come in sight.
  const inDanger = u => isLong() && u.dest !== null && !u.auto && M.woken.has(u.id) && D.UNITS[u.type].cls === 'civilian';
  // ----- Culture, envoys and districts: only in the long game -----
  const plannedPolicies = () => M.orders.policies || [], plannedEnvoys = () => M.orders.envoys || [];
  function policyOptions() {
    const ids = plannedPolicies();
    return once(M.state, 'policies' + ids.join(), () => FT.rules.policyOptions(M.state, M.me, ids).flatMap(t => t.items));
  }
  const canAdopt = id => policyOptions().some(o => (id === undefined || o.id === id) && o.ok && !o.have);
  const envoysLeft = () => (player().freeEnvoys || 0) - plannedEnvoys().length;
  const cityStates = () => once(M.state, 'envoys', () => FT.rules.envoyInfo(M.state, M.me));

  function nextStep() {
    const peer = M.state.players[1 - M.me].name;
    if (M.phase !== 'plan') {
      const label = M.kind === 'bot' ? 'The computer is planning…' : !lobby.relays ? 'No connection, trying again…' : peerHere() ? `Waiting for ${peer}…` : `${peer} is offline, waiting…`;
      return { kind: 'waiting', label };
    }
    if (M.placing) return { kind: 'placing', label: 'Cancel' };
    if (M.preview) return { kind: 'attack', label: M.preview.far ? 'Move closer' : M.preview.result.kind === 'ranged' ? 'Shoot' : 'Attack' };
    if (!research().length && Object.keys(D.TECHS).some(id => FT.rules.canResearch(M.state, M.me, id))) return { kind: 'research', label: 'Choose research' };
    if (isLong()) {
      if (!M.skipped.has('policy') && canAdopt()) return { kind: 'policy', label: 'Choose a policy' };
      if (!M.skipped.has('envoy') && envoysLeft() > 0 && cityStates().length) return { kind: 'envoy', label: 'Send an envoy' };
    }
    const idle = FT.rules.citiesOf(M.state, M.me).find(c => !queueOf(c).length && once(M.state, 'build' + c.id, () => FT.rules.buildOptions(M.state, c).some(o => o.ok)));
    if (idle) return { kind: 'production', label: 'Choose production', id: idle.id };
    const units = needyUnits();
    if (units.length) {
      // From the selected unit on, so that pressing again walks through all of them.
      const now = M.selected && M.selected.unit !== undefined ? M.selected.unit : -1;
      return { kind: 'unit', label: 'Unit needs orders', id: (units.find(u => u.id > now) || units[0]).id };
    }
    return { kind: 'end', label: 'End turn' };
  }

  function select(what, look) {
    M.selected = what; M.preview = M.placing = null; M.hover = null;
    const thing = !what ? null : what.unit !== undefined ? M.shown.units[what.unit] : M.shown.cities[what.city];
    if (!thing) M.selected = null;
    refresh();
    if (thing && look) lookAt(thing.at);
  }
  // Moves the map only when the tile is not comfortably in the free part of the screen.
  function lookAt(tile) {
    refreshNow();
    const p = renderer.camera.toScreen(tile), i = ui.insets(), edge = 50;
    const inside = p.x > i.left + edge && p.y > i.top + edge && p.x < innerWidth - i.right - edge && p.y < innerHeight - i.bottom - edge;
    if (!inside) renderer.camera.centerOn(tile, true);
  }
  function selectNextUnit() {
    const n = needyUnits(), now = M.selected && M.selected.unit !== undefined ? M.selected.unit : -1;
    if (n.length) select({ unit: (n.find(u => u.id > now) || n[0]).id }, true); else select(null);
    movedOn();
  }

  function spent(exceptCity, exceptUnit) {
    let sum = 0;
    for (const id in M.orders.cities) {
      const c = M.state.cities[id], buy = M.orders.cities[id].buy;
      if (c && buy && +id !== exceptCity) sum += FT.rules.buyCost(M.state, c, buy);
    }
    for (const id in M.orders.units) {
      if (M.orders.units[id].t === 'upgrade' && +id !== exceptUnit) sum += FT.rules.upgradeCost(M.state, M.state.units[id]).gold;
    }
    return sum;
  }

  const PANEL_OF = { policy: 'policies', envoy: 'states' };
  // A panel that the big button opened closes by itself when its question is answered, like the tech tree.
  function closeDone(kind, more) { if (M.panelByNext === kind && !more) { M.panel = M.panelByNext = null; movedOn(); refresh(); } }

  const uiOn = {
    next() {
      if (!M) return;
      if (M.phase === 'over') return showEnd();
      if (M.phase !== 'plan') return;
      if (M.preview) return uiOn.confirmAttack();
      if (M.placing) return uiOn.cancelPlacing();
      const n = nextStep();
      if (PANEL_OF[n.kind]) {
        // Pressed again with the panel open: not now, ask again next turn.
        if (M.panel === PANEL_OF[n.kind]) { M.skipped.add(n.kind); M.panel = M.panelByNext = null; movedOn(); planned(); return; }
        M.techOpen = false; M.panel = PANEL_OF[n.kind]; M.panelByNext = n.kind; refresh();
        return;
      }
      M.panel = M.panelByNext = null;
      if (n.kind === 'research') { M.techOpen = M.techByNext = true; refresh(); }
      else if (n.kind === 'production') { M.techOpen = false; select({ city: n.id }, true); }
      else if (n.kind === 'unit') { M.techOpen = false; select({ unit: n.id }, true); }
      else endTurn(false);
    },
    endTurn() { endTurn(false); },
    research(id, append) {
      if (!planning() || !D.TECHS[id] || player().techs.includes(id)) return;
      const path = FT.rules.techPath(M.state, M.me, id);
      const before = append ? research() : [];
      M.orders.research = before.concat(path.filter(t => !before.includes(t)));
      if (M.techByNext && !append) { M.techOpen = M.techByNext = false; movedOn(); }
      planned();
    },
    openTech(open) { M.techOpen = open; M.techByNext = false; if (open) M.panel = M.panelByNext = null; if (!open) movedOn(); refresh(); },
    openPanel(name) {
      if (!isLong()) return;
      if (!name && M.panelByNext && planning()) M.skipped.add(M.panelByNext);    // closed without a choice: not again this turn
      if (!name) movedOn(); else M.techOpen = M.techByNext = false;
      M.panel = name || null; M.panelByNext = null; M.placing = null;
      refresh();
    },
    policy(id) {
      if (!planning() || !isLong() || !D.POLICIES[id]) return;
      let ids = plannedPolicies();
      if (ids.includes(id)) {
        // What needs it goes too.
        ids = ids.filter(x => x !== id);
        for (let n = -1; n !== ids.length;) { n = ids.length; ids = ids.filter(x => D.POLICIES[x].needs.every(k => player().policies.includes(k) || ids.includes(k))); }
      } else if (canAdopt(id)) ids = ids.concat(id);
      else return;
      if (ids.length) M.orders.policies = ids; else delete M.orders.policies;
      planned();
      closeDone('policy', canAdopt());
    },
    envoy(cityId, step) {
      if (!planning() || !isLong()) return;
      const ids = plannedEnvoys().slice(), at = ids.lastIndexOf(cityId);
      if (step > 0 ? envoysLeft() <= 0 || !cityStates().some(s => s.city === cityId) : at < 0) return;
      if (step > 0) ids.push(cityId); else ids.splice(at, 1);
      if (ids.length) M.orders.envoys = ids; else delete M.orders.envoys;
      planned();
      closeDone('envoy', envoysLeft() > 0);
    },
    startPlacing(cityId, id) {
      const c = M.state.cities[cityId];
      if (!planning() || !c || c.owner !== M.me || !D.DISTRICTS[id]) return;
      const taken = new Set();
      for (const k in M.orders.cities) for (const d in M.orders.cities[k].place || {}) if (+k !== cityId || d !== id) taken.add(M.orders.cities[k].place[d]);
      const spots = FT.rules.districtSpots(M.state, c, id).filter(s => !taken.has(s.tile));
      if (!spots.length) return say(`There is no place for ${a(D.DISTRICTS[id].name)} near ${c.name}.`, 'bad');
      M.placing = { city: cityId, id, spots }; M.preview = null; M.hover = null; M.panel = null; M.techOpen = false;
      refresh();
      lookAt(spots[0].tile);
    },
    cancelPlacing() { M.placing = null; movedOn(); refresh(); },
    placeDistrict(cityId, id, tile) {
      const c = M.state.cities[cityId];
      if (!planning() || !c || c.owner !== M.me || !D.DISTRICTS[id]) return;
      const o = { ...(M.orders.cities[cityId] || {}) }, place = { ...(o.place || {}) };
      if (isAt(tile)) place[id] = tile;
      else if (c.place && id in c.place) place[id] = null;       // an older wish is taken back
      else delete place[id];
      if (Object.keys(place).length) o.place = place; else delete o.place;
      if (isAt(tile) && !queueOf(c).includes(id)) o.queue = (o.queue || c.queue).concat(id);
      if (Object.keys(o).length) M.orders.cities[cityId] = o; else delete M.orders.cities[cityId];
      M.placing = null;
      movedOn();
      planned();
    },
    resign() { if (isLong() && M.phase !== 'over') showPause(true); },
    openLog(open) { M.logOpen = open; refresh(); },
    toggleYields() { M.showYields = !M.showYields; refresh(); },
    menu() { if (M.phase === 'over') showEnd(); else showPause(); },
    selectUnit(id) { select({ unit: id }, true); },
    selectCity(id) { select({ city: id }, true); },
    deselect() { select(null); },
    goTo(tile) { renderer.camera.centerOn(tile, true); },
    unitOrder(id, order) {
      const u = M.state.units[id];
      if (!planning() || !u || u.owner !== M.me) return;
      if (order === null) {
        if (M.orders.units[id]) delete M.orders.units[id];
        else if (u.dest !== null) M.orders.units[id] = { t: 'stop' };
        return planned();
      }
      if (order.t === 'upgrade' && FT.rules.upgradeCost(M.state, u).gold > player().gold - spent(null, id)) return say('Not enough gold for that.', 'bad');
      M.orders.units[id] = order;
      M.preview = null; M.hover = null;
      planned();
      // Nothing more to decide for this one: on to the next.
      if (order.t !== 'stop' && !(order.t === 'automate' && u.auto)) selectNextUnit();
    },
    skipUnit(id) {
      if (!planning()) return;
      if (M.state.units[id].dest !== null) M.orders.units[id] = { t: 'stop' };    // or it would walk on
      M.skipped.add(id); M.woken.delete(id);
      planned();
      selectNextUnit();
    },
    goOn(id) {
      if (!planning()) return;
      M.skipped.add(id); M.woken.delete(id);
      planned();
      selectNextUnit();
    },
    confirmAttack() {
      const p = M.preview;
      if (!p || !planning()) return;
      M.preview = null;
      uiOn.unitOrder(p.unit, p.order);
    },
    cancelPreview() { M.preview = null; movedOn(); refresh(); },
    cityOrder(id, change) {
      const c = M.state.cities[id];
      if (!planning() || !c || c.owner !== M.me) return;
      const o = { ...(M.orders.cities[id] || {}) };
      if (change.queue) o.queue = change.queue.slice();
      if (change.focus) o.focus = change.focus;
      if (change.buy === null) delete o.buy;
      else if (change.buy) {
        if (FT.rules.buyCost(M.state, c, change.buy) > player().gold - spent(id, null)) return say('Not enough gold for that.', 'bad');
        o.buy = change.buy;
      }
      if (Object.keys(o).length) M.orders.cities[id] = o; else delete M.orders.cities[id];
      planned();
    },
    dismissNotice(id) { M.notices = M.notices.filter(n => n.id !== id); refresh(); },
  };

  // ---------- Taps on the map ----------
  const selectedUnit = () => { const s = M.selected, u = s && s.unit !== undefined ? M.shown.units[s.unit] : null; return u && u.owner === M.me ? u : null; };
  function whatIsAt(tile) {
    const state = M.shown, vis = visibleOf(state);
    const unit = FT.rules.unitAt(state, tile), all = M.phase === 'over' ? null : FT.render.known(state, M.me, vis).cities;
    let city = FT.rules.cityAt(state, tile);
    if (city && all && all[city.id].at !== tile) city = null;       // new in the fog: the map does not show it either
    return {
      unit: unit && (unit.owner === M.me || vis[tile] || M.phase === 'over') ? unit : null,
      city: city && (city.owner === M.me || FT.rules.exploredBy(state, M.me, tile) || M.phase === 'over') ? city : null,
      enemy: !!vis[tile] && !!((unit && unit.owner !== M.me) || (city && city.owner !== M.me)),
      // Aircraft share a tile: everything of mine that stands here, one after another.
      units: Object.values(state.units).filter(u => u.at === tile && (u.owner === M.me || vis[tile] || M.phase === 'over')).sort((x, y) => flying(x) - flying(y) || x.id - y.id),
    };
  }
  function tap(tile, asOrder) {
    if (!M || M.phase === 'playing') return;
    if (tile < 0) return select(null);
    if (M.placing) {
      const p = M.placing;
      if (p.spots.some(s => s.tile === tile)) uiOn.placeDistrict(p.city, p.id, tile); else uiOn.cancelPlacing();
      return;
    }
    const u = planning() ? selectedUnit() : null, here = whatIsAt(tile);
    if (M.preview) {
      if (M.preview.target === tile) return uiOn.confirmAttack();
      M.preview = null;
    }
    if (u && tile !== u.at) {
      // An enemy that this unit cannot fight is only looked at.
      if (here.enemy) { if (strike(u, tile, asOrder)) return; } else {
        const mine = here.unit || (here.city && here.city.owner === M.me ? here.city : null);
        // A tap on something of mine opens it. Right click, or the button in the unit panel, sends a unit into a city.
        // An aircraft can only go to such places, so there the tap is an order.
        if (!mine || asOrder || (flying(u) && FT.rules.findPath(M.state, u, tile))) return march(u, tile, asOrder);
      }
    }
    if (asOrder) return;
    const s = M.selected || {};
    const options = [];
    if (here.city) options.push({ city: here.city.id });
    for (const x of here.units) options.push({ unit: x.id });
    if (!options.length) return select(null);
    const now = options.findIndex(o => o.city !== undefined ? o.city === s.city : o.unit === s.unit);
    select(options[now + 1] || (options.length > 1 ? options[0] : now < 0 ? options[0] : null));
  }
  function march(u, tile, asOrder) {
    const way = FT.rules.findPath(M.state, u, tile);
    if (!way || !way.path.length) return asOrder ? say('There is no way to get there.') : select(null);
    const shared = heldByOther(u, tile);
    uiOn.unitOrder(u.id, { t: 'move', dest: tile });
    if (shared) say('Another unit of yours will be on that tile. Only one of them fits.');
  }
  // Will another unit of mine stand on this tile, as far as the orders go?
  function heldByOther(u, tile) {
    return !flying(u) && FT.rules.unitsOf(M.state, M.me).some(x => {
      const o = M.orders.units[x.id];
      if (x.id === u.id || flying(x) || (o && (o.t === 'found' || o.t === 'disband'))) return false;
      return tile === (o ? (o.t === 'move' ? o.dest : x.at) : x.dest !== null ? x.dest : x.at);
    });
  }
  // Shows the fight; a second tap or the button gives the order. False when there is nothing to order.
  function strike(u, tile, asOrder) {
    const rules = FT.rules, range = D.UNITS[u.type].rng;
    const no = text => { if (asOrder) say(text); return false; };
    if (!canStrike(u.type)) return no(`${D.UNITS[u.type].name}s cannot attack.`);
    const there = rules.unitAt(M.state, tile);
    if (there && rules.shielded(M.state, there)) return no('This settler is safe until its owner has a city.');
    let from, far = 0, order = { t: range ? 'shoot' : 'attack', target: tile };
    if (!rules.attackTargets(M.state, u).includes(tile)) {
      if (range && flying(u)) return no('Too far for this aircraft. Move it to a base that is closer.');
      if (range) {
        // The nearest free tile to shoot from, rather far from the enemy than close. Nobody shoots from a boat.
        let spots = HEX.within(tile, range).filter(i => i !== tile && i !== u.at && !(isLong() && rules.embarked(M.state, u, i)) && !heldByOther(u, i));
        if (isLong()) spots = spots.sort((a, b) => HEX.dist(a, u.at) - HEX.dist(b, u.at) || a - b).slice(0, 12);    // finding a way takes longer on the big map
        const spot = spots
          .map(i => ({ i, way: rules.findPath(M.state, u, i) })).filter(s => s.way)
          .sort((a, b) => a.way.turns - b.way.turns || a.way.path.length - b.way.path.length || HEX.dist(b.i, tile) - HEX.dist(a.i, tile) || a.i - b.i)[0];
        if (!spot) { say('There is no free tile to shoot from that this unit can get to.'); return false; }
        from = spot.i; far = spot.way.turns; order = { t: 'move', dest: from };
      } else {
        const way = rules.findPath(M.state, u, tile, { attack: true });
        if (!way) return no('There is no way to get there.');
        far = way.turns;
      }
    }
    M.preview = { unit: u.id, target: tile, result: rules.previewCombat(M.state, u, tile, from), far, order };   // far: turns to get there, 0 = in reach
    M.hover = null;
    if (far) say('Too far to strike this turn. Tap the enemy again to move closer.'); else refresh();
    return true;
  }

  // ---------- Drawing ----------
  const seenCache = new WeakMap();
  function visibleOf(state) {
    let v = seenCache.get(state);
    if (!v) seenCache.set(state, v = FT.rules.visible(state, M.me));
    return v;
  }
  const revealCache = new WeakMap();
  function revealed(state) {
    let s = revealCache.get(state);
    if (!s) revealCache.set(state, s = { ...state, players: state.players.map(p => ({ ...p, explored: p.explored.map(() => 1) })) });
    return s;
  }
  // onlyMap: the mouse is over another tile, nothing in the panels can have changed.
  function refresh(onlyMap) {
    if (!M) return;
    if (onlyMap !== true) stale = true;
    if (queued) return;
    queued = true;
    (document.hidden ? setTimeout : requestAnimationFrame)(() => { if (queued) { if (stale) refreshNow(); else if (M) { queued = false; drawMap(...onTable()); } } });
  }
  function onTable() {
    const over = M.phase === 'over', state = over ? revealed(M.shown) : M.shown;
    return [state, over ? once(state, 'all', () => state.tiles.map(() => 1)) : visibleOf(M.shown)];
  }
  function refreshNow() {
    queued = stale = false;
    if (!M) return;
    const [state, visible] = onTable();
    const bot = M.kind === 'bot', planOrWait = M.phase === 'plan' || M.phase === 'waiting';
    ui.update({
      state, me: M.me, orders: M.orders, visible, selected: M.selected, preview: M.preview,
      techOpen: M.techOpen, logOpen: M.logOpen, showYields: M.showYields, phase: M.phase,
      panel: M.panel, placing: M.placing, gfx, danger: isLong() && planning() && !!selectedUnit() && inDanger(selectedUnit()),
      secondsLeft: timeLeft() === null ? null : Math.ceil(timeLeft() / 1000),
      peer: { name: state.players[1 - M.me].name, online: bot || lobby.peerOnline, noLink: !bot && !lobby.relays, ready: M.phase === 'waiting' && bot || M.peerReady === M.state.turn && planOrWait, isBot: bot },
      next: nextStep(), notices: M.notices, log: M.log,
    });
    try {
      renderer.camera.setInsets(ui.insets());
      drawMap(state, visible);
      // The 3D world rests while the tech tree lies on top of it.
      if (renderer.pause) renderer.pause(M.techOpen && M.phase !== 'playing');
    } catch (e) { mapFailed(e); }
  }
  function drawMap(state, visible) {
    const u = planning() ? selectedUnit() : null, r = FT.rules;
    const hover = u && M.hover !== null && M.hover !== u.at ? M.hover : null;
    renderer.setView({
      state, me: M.me, visible, orders: M.phase === 'playing' || M.phase === 'over' ? null : M.orders, selected: M.selected,
      reach: u ? once(state, 'reach' + u.id, () => r.reachable(state, u)) : null, targets: u ? once(state, 'targets' + u.id, () => r.attackTargets(state, u)) : [],
      path: hover === null ? null : r.findPath(state, u, hover, { attack: canStrike(u.type) && !D.UNITS[u.type].rng }),
      hover: M.hover, showYields: M.showYields, citySpots: u && u.type === 'settler' ? once(state, 'spots' + [u.id, ...promised(u)], () => citySpots(state, u, promised(u))) : [], preview: M.preview,
      placing: M.placing,
    });
    renderer.draw();
  }
  // Where my other settlers will found a city, as far as the orders go.
  function promised(u) {
    return FT.rules.unitsOf(M.state, M.me).filter(x => x.type === 'settler' && x.id !== u.id).map(x => {
      const o = M.orders.units[x.id];
      return !o ? x.dest : o.t === 'found' ? x.at : o.t === 'move' ? o.dest : null;
    }).filter(isAt);
  }
  // The best few places for a new city that the player knows about and that are not far away.
  function citySpots(state, u, taken) {
    const r = FT.rules, worth = i => { const y = r.tileYield(state, M.me, i); return y.f * 1.2 + y.p * 1.2 + y.g * 0.7 + y.s + (y.c || 0); };
    const spots = HEX.within(u.at, 6).filter(i => r.exploredBy(state, M.me, i) && r.canFound(state, u, i).ok && taken.every(t => HEX.dist(t, i) >= D.CITY.minDistance))
      .map(i => ({ i, v: HEX.within(i, 2).reduce((sum, t) => sum + (r.exploredBy(state, M.me, t) ? worth(t) * (HEX.dist(i, t) < 2 ? 1 : 0.5) : 0), 0) - HEX.dist(u.at, i) * 1.5 }))
      .sort((a, b) => b.v - a.v || a.i - b.i);
    // Where the settler stands counts first when it is about as good as the best: no turn is lost.
    const here = spots.find(s => s.i === u.at), out = here && here.v >= spots[0].v - 3 ? [u.at] : [];
    for (const s of spots) if (out.length < 3 && out.every(o => HEX.dist(o, s.i) >= 2)) out.push(s.i);
    return out;
  }

  // ---------- 3D world or 2D map ----------
  function makeRenderer() {
    let made = null;
    if (!broken && FT.gfx.pick() === 'high') {
      try {
        made = FT.render3d.create(canvas, { onSlow: tooSlow, onLost: cardLost, software: FT.gfx.get() === 'high' });
      } catch (e) { console.warn('The 3D world does not start here: ' + (e.stack || e)); }
      if (!made) { broken = true; for (const old of document.querySelectorAll('canvas.map3d')) old.remove(); }
    }
    gfx = made ? 'high' : 'simple';
    renderer = made || FT.render.create(canvas);
  }
  // Another renderer on the same canvas, in the middle of anything: same place, same zoom, the match does not notice.
  function useRenderer() {
    if ((!broken && FT.gfx.pick() === 'high' ? 'high' : 'simple') === gfx && !useRenderer.again) return;
    const i = M ? ui.insets() : { top: 0, right: 0, bottom: 0, left: 0 };
    let tile = -1, size = 0;
    try {
      tile = renderer.camera.tileAt((innerWidth + i.left - i.right) / 2, (innerHeight + i.top - i.bottom) / 2); size = renderer.camera.zoom;
      renderer.skip();
      renderer.destroy();
    } catch (e) { console.warn('The old picture did not close cleanly: ' + (e.stack || e)); }
    makeRenderer();
    if (!M) return scenery.show(true);
    refreshNow();
    if (size) renderer.camera.zoomAt(innerWidth / 2, innerHeight / 2, size / renderer.camera.zoom);
    if (tile >= 0) renderer.camera.centerOn(tile, false); else lookHome();
  }
  function goSimple(text) {
    broken = true;
    useRenderer();
    redrawScreen();
    if (M) say(text + ' The map is flat now. You can change it in the menu.');
  }
  function tooSlow() {
    if (gfx !== 'high' || FT.gfx.get() === 'high') return;       // whoever asks for it gets it
    FT.gfx.tooSlow();
    goSimple('The 3D world is too slow on this computer.');
  }
  // The graphics card was taken away (driver update, sleep). Once it is worth another try.
  function cardLost() {
    if (gfx !== 'high') return;
    if (performance.now() - lostAt < 120000) return goSimple('The graphics card stopped the 3D world.');
    lostAt = performance.now();
    startAgain();
  }
  function startAgain() {
    useRenderer.again = true;
    try { useRenderer(); } finally { useRenderer.again = false; }
  }
  // A bug in the 3D code must not end the match. A rare one only costs the rest of a turn's film: the world is built anew.
  // When it comes back at once, or a fourth time, the flat map takes over.
  addEventListener('error', e => { if (/\/(render3d\.js|gl\/[\w-]+\.js)/.test(e.filename || '')) worldFailed(); });
  // The same for an error that reached the app itself: the turn loop must go on after it.
  function mapFailed(e) {
    console.error('The map could not be drawn: ' + (e && e.stack || e));
    worldFailed();
  }
  function worldFailed() {
    if (gfx !== 'high') return;
    const soon = performance.now() - errorAt < 8000;
    if (++errors > 3 || soon) return goSimple('The 3D world has stopped working.');
    errorAt = performance.now();
    startAgain();
  }

  // ---------- The picture behind the menu: two computers building a world ----------
  const scenery = {
    timer: 0, state: null, seed: 0,
    start() {
      if (this.state && FT.modeOf(this.state) !== D.MODE) { this.stop(); this.state = null; }
      if (this.timer) { this.show(true); return; }
      if (!this.state) this.renew();
      this.show(true);
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const step = () => {
        // A few quick years first, so there is something to look at; then slowly.
        const early = isLong() ? 36 : 16;
        this.timer = setTimeout(step, this.state.turn < early ? 60 : still ? 1e9 : 2500);
        if (document.hidden) return;
        if (this.state.winner !== null || this.state.turn > 120) this.renew();
        const s = this.state, plan = p => FT.ai.plan(s, p, { level: 'normal', seed: s.seed + p, style: p ? 'wide' : 'tall' });
        this.state = FT.engine.resolveTurn(s, [plan(0), plan(1)]).state;
        if (this.state.turn >= early || this.state.turn % (isLong() ? 12 : 5) === 0) this.show(false);
      };
      this.timer = setTimeout(step, 60);
    },
    renew() {
      this.seed = this.seed ? this.seed + 1 : newSeed() % 1000;
      this.state = FT.engine.createGame({ seed: this.seed, ...modeConfig(D.MODE, true), players: [{ name: ' ', civ: 'valoria', handicap: 0 }, { name: ' ', civ: 'stoneheim', handicap: 0 }] });
    },
    show(place) {
      const all = this.state.tiles.map(() => 1), state = { ...this.state, players: this.state.players.map(p => ({ ...p, explored: all })) };
      renderer.setView({ state, me: 0, visible: all, orders: null, selected: null, reach: null, targets: [], path: null, hover: null, showYields: false, citySpots: [], preview: null });
      if (place) this.place();
      renderer.draw();
    },
    // The land has to fill the part of the window that the sheet leaves free.
    place() {
      const sheet = document.querySelector('#screens .sheet');
      if (!sheet) return;
      const b = sheet.getBoundingClientRect(), beside = b.width < innerWidth;
      renderer.camera.setInsets(beside ? { top: 0, right: 0, bottom: 0, left: b.right } : { top: 0, right: 0, bottom: innerHeight - b.top, left: 0 });
      renderer.camera.fit();
      if (gfx === 'high') {       // the 3D world is best from near: one of the two capitals, in the middle of what is free
        const s = this.state, p = this.seed % 2, home = FT.rules.citiesOf(s, p)[0] || FT.rules.unitsOf(s, p)[0];
        renderer.camera.zoomAt(innerWidth / 2, innerHeight / 2, Math.max(46, Math.min(95, Math.min(innerWidth, innerHeight) / 13)) / renderer.camera.zoom);
        if (home) renderer.camera.centerOn(home.at, false);
        return;
      }
      const x = beside ? (b.right + innerWidth) / 2 : innerWidth / 2, y = beside ? innerHeight / 2 : b.top / 2;
      const a = renderer.camera.toScreen(0), z = renderer.camera.toScreen(HEX.N - 1);
      const width = beside ? innerWidth - b.right : innerWidth, height = beside ? innerHeight : b.top;
      renderer.camera.zoomAt(x, y, Math.max(width / (z.x - a.x), height / (z.y - a.y), 38 / a.r));
    },
    stop() { clearTimeout(this.timer); this.timer = 0; },
  };

  // ---------- Input ----------
  function bindInput() {
    const down = new Map();
    let drag = null, pinch = null;
    // Asked each time: another renderer can take over in the middle of a match.
    const cam = { pan: (...v) => renderer.camera.pan(...v), zoomAt: (...v) => renderer.camera.zoomAt(...v), tileAt: (x, y) => renderer.camera.tileAt(x, y) };
    const span = () => { const [a, b] = [...down.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
    document.addEventListener('pointerdown', e => { pressed.x = e.clientX; pressed.y = e.clientY; }, true);
    // detail 0: the click came from the keyboard and has no place.
    hud.addEventListener('click', e => { if (planning() && (e.detail ? tooSoon(e.clientX, e.clientY) : tooSoon())) { e.stopPropagation(); e.preventDefault(); } }, true);
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => {
      if (!M) return;
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* the pointer is already gone */ }
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 1) {
        drag = { x: e.clientX, y: e.clientY, moved: false, slack: e.pointerType === 'mouse' ? 5 : 11, order: e.button === 2 || (e.button === 0 && e.ctrlKey), tap: e.button !== 1 };
      } else if (down.size === 2) { drag = null; pinch = span(); }
    });
    canvas.addEventListener('pointermove', e => {
      if (!M) return;
      const p = down.get(e.pointerId);
      if (!p) { if (e.pointerType === 'mouse') hover(cam.tileAt(e.clientX, e.clientY)); return; }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pinch && down.size === 2) {
        const now = span();
        cam.pan(now.x - pinch.x, now.y - pinch.y);
        cam.zoomAt(now.x, now.y, now.d / pinch.d);
        pinch = now;
      } else if (drag) {
        if (drag.moved) cam.pan(dx, dy);
        else if (Math.hypot(p.x - drag.x, p.y - drag.y) > drag.slack) { drag.moved = true; cam.pan(p.x - drag.x, p.y - drag.y); }
      }
      renderer.draw();
    });
    const up = e => {
      if (!down.delete(e.pointerId) || !M) return;
      if (pinch) {
        if (down.size < 2) pinch = null;
        // The finger that stays goes on moving the map and is no tap any more.
        const rest = [...down.values()][0];
        drag = rest ? { x: rest.x, y: rest.y, moved: true } : null;
      } else if (drag && !down.size) {
        const d = drag;
        drag = null;
        if (!d.moved && d.tap && e.type === 'pointerup' && !tooSoon(d.x, d.y)) tap(cam.tileAt(d.x, d.y), d.order);
      }
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', () => { if (M && !down.size) hover(null); });
    function hover(tile) {
      if (tile !== null && tile < 0) tile = null;
      if (M.hover !== tile) { M.hover = tile; refresh(true); }
    }

    const mac = /Mac/.test(navigator.platform);
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      if (!M) return;
      // Two fingers on a Mac trackpad move the map, a pinch (ctrlKey) zooms. A mouse wheel looks the same there, so it zooms with Cmd or Option.
      if (mac && !e.ctrlKey && !e.metaKey && !e.altKey && e.deltaMode === 0) cam.pan(-e.deltaX, -e.deltaY);
      else {
        const lines = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
        cam.zoomAt(e.clientX, e.clientY, Math.pow(2, -Math.max(-150, Math.min(150, lines)) / (e.ctrlKey ? 100 : 400)));
      }
      renderer.draw();
    }, { passive: false });
    // Safari reports a trackpad pinch this way. On an iPad the pointers above already do it.
    let scale = 1;
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      document.addEventListener(type, e => {
        if (window.visualViewport && visualViewport.scale > 1.01) return;    // the page itself got zoomed in: let the player out again
        e.preventDefault();
        if (type === 'gesturechange' && M && !down.size && !navigator.maxTouchPoints) { cam.zoomAt(e.clientX, e.clientY, e.scale / scale); renderer.draw(); }
        scale = type === 'gesturechange' ? e.scale : 1;
      }, { passive: false });
    }

    const held = new Set(), PANEL_KEY = { KeyP: 'policies', KeyC: 'states', KeyV: 'victory' };
    const DIR = { ArrowLeft: [1, 0], KeyA: [1, 0], ArrowRight: [-1, 0], KeyD: [-1, 0], ArrowUp: [0, 1], KeyW: [0, 1], ArrowDown: [0, -1], KeyS: [0, -1] };
    let last = 0;
    function glide(now) {
      if (!held.size || !M) return;
      const ms = Math.min(50, last ? now - last : 16);
      last = now;
      let x = 0, y = 0;
      for (const k of held) { x += DIR[k][0]; y += DIR[k][1]; }
      cam.pan(x * ms * 0.9, y * ms * 0.9);
      renderer.draw();
      requestAnimationFrame(glide);
    }
    addEventListener('keyup', e => held.delete(e.code));
    addEventListener('blur', () => held.clear());
    addEventListener('keydown', e => {
      const t = e.target, typing = t.matches && t.matches('input, textarea, select');
      if (e.key === 'Escape') {
        if (M || screens.current === 'howto') e.preventDefault();    // Safari would leave full screen
        return escape();
      }
      if (typing || !M || screens.current || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' || e.key === 'Enter') {
        if (t.matches && t.matches('button, summary, a')) return;    // the focused button gets it
        e.preventDefault();
        if (!e.repeat && !tooSoon()) uiOn.next();
      } else if (DIR[e.code] && !M.techOpen && !M.panel) {
        e.preventDefault();
        if (!held.size) { last = 0; requestAnimationFrame(glide); }
        held.add(e.code);
      } else if (e.key === '+' || e.key === '=' || e.key === '-') {
        cam.zoomAt(innerWidth / 2, innerHeight / 2, e.key === '-' ? 0.8 : 1.25);
        renderer.draw();
      } else if (e.repeat) return;
      else if (e.code === 'KeyT') uiOn.openTech(!M.techOpen);
      else if (e.code === 'KeyY') uiOn.toggleYields();
      else if (isLong() && PANEL_KEY[e.code]) uiOn.openPanel(M.panel === PANEL_KEY[e.code] ? null : PANEL_KEY[e.code]);
    });
    function escape() {
      if (screens.current === 'howto') return screenOn.back();
      if (screens.current === 'pause') return closeScreen();
      if (!M || screens.current) return;
      if (M.preview) uiOn.cancelPreview();
      else if (M.placing) uiOn.cancelPlacing();
      else if (M.techOpen) uiOn.openTech(false);
      else if (M.panel) uiOn.openPanel(null);
      else if (M.logOpen) uiOn.openLog(false);
      else if (M.selected) uiOn.deselect();
      else uiOn.menu();
    }
  }

  // ---------- For tests: ?local ?seed= ?fast and FT.app.debug ----------
  function autoStep() {
    const m = M;
    setTimeout(() => {
      if (M !== m || m.phase !== 'plan' || m.auto <= 0) return;
      m.auto--;
      m.orders = FT.ai.plan(m.state, m.me, { level: 'normal', seed: m.state.seed + 7 });
      endTurn(true);
    }, 0);
  }
  const debug = {
    get state() { return M && M.state; },
    get orders() { return M && M.orders; },
    get me() { return M && M.me; },
    get phase() { return M && M.phase; },
    get gfx() { return gfx; },
    get renderer() { return renderer; },
    get placing() { return M && M.placing; },
    submit() { endTurn(true); },
    setOrders(o) { if (planning()) { M.orders = { ...EMPTY(), ...clone(o) }; planned(); } },
    autoplay(n) {
      return new Promise(done => {
        M.auto = n;
        M.autoDone = () => { M.auto = 0; M.autoDone = null; done(M.state.turn); };
        if (M.phase === 'plan') autoStep(); else if (M.phase === 'over') M.autoDone();
      });
    },
  };

  // ---------- Start ----------
  function boot() {
    hud = document.getElementById('hud'); canvas = document.getElementById('map');
    screens = FT.screens.mount(document.getElementById('screens'), screenOn);
    makeRenderer();
    bindInput();
    const known = read('me');
    if (known) me = { name: FT.screens.cleanName(known.name), civ: D.CIVS[known.civ] ? known.civ : me.civ };
    level = ['easy', 'normal', 'hard', 'extreme'].includes(read('level')) ? read('level') : level;
    mode = FT.modes().includes(read('mode')) ? read('mode') : mode;
    setInterval(tick, 250);
    addEventListener('resize', () => { if (M) refresh(); else scenery.show(true); });
    document.addEventListener('visibilitychange', () => { tick(); if (M) refresh(); });
    addEventListener('pagehide', save);
    // A link pasted into this tab: start again with it. The match that was open here stays saved.
    addEventListener('hashchange', () => {
      const at = FT.net.parseLink(location.hash), here = M || lobby || {};
      if (at ? at.room !== here.room : !M && here.role === 'guest') location.reload();
      else if (at && here.role === 'host') clearHash();
    });

    const at = FT.net.parseLink(location.hash), mine = loadSave(tab.get('tab')), waiting = tab.get('lobby');
    // Refreshing the page returns to where this tab was. A link counts more than an old match of the same tab.
    if (mine && (!at || mine.room === at.room)) resume(mine);
    else if (waiting && (!at || waiting.room === at.room)) openLobby(waiting);
    else if (at) openLink(at);
    else showMenu();
  }
  function openLink(at) {
    const old = loadSave(at.room + '.guest') || loadSave(at.room + '.host');   // the host may click the link they sent
    colour(me.civ);
    if (old) resume(old); else openJoin(at);
  }

  FT.app = { debug };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
