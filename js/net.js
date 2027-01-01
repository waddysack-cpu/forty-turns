// FT.net: two players, no server of ours. Encrypted messages through public MQTT relays, and the
// lock-step session on top. The session repairs everything from heartbeats: each one says where the
// sender is, and whoever sees that the other lacks something sends it again. All messages are idempotent.
//
// Use: const { room, key } = FT.net.newRoom();  link = FT.net.makeLink(pageUrl, room, key);
//      const s = FT.net.createSession({ role, room, key, me, onEvent });  if (saved) s.setLocalState(saved);
// On resume call setLocalState in the same task as createSession. onEvent gets ({ type, ...fields }).
// Extra events: submitted { turn, orders } = orders for this turn were already sent before a refresh.
// version { same } = whether the other page has the very same game, told when that is known or changes.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};

  const RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const BEAT = 4000, OFFLINE = 13000, SEAT_FREE = 60000, CHUNK = 60000, MAX_CHUNKS = 64, MAX_PACKET = 1 << 20;
  // The number in the address of this file, see index.html.
  const BUILD = (/[?&]v=([\w.-]+)/.exec(root.document && root.document.currentScript && root.document.currentScript.src) || [])[1] || '';
  const enc = new TextEncoder(), dec = new TextDecoder();

  const realClock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => root.setTimeout(fn, ms),
    clearTimeout: id => root.clearTimeout(id),
  };
  const realRandom = n => root.crypto.getRandomValues(new Uint8Array(n));

  // ---------- small helpers ----------
  const latin = bytes => String.fromCharCode.apply(null, bytes);
  const toB64 = bytes => root.btoa(latin(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64 = s => Uint8Array.from(root.atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  function join(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);

  // ---------- room link ----------
  const newRoom = () => ({ room: toB64(realRandom(9)).slice(0, 10), key: toB64(realRandom(16)) });
  const makeLink = (page, room, key) => String(page).split('#')[0] + '#' + room + '.' + key;
  function parseLink(text) {
    const m = /(?:^|#)([\w-]{10})\.([\w-]{22})$/.exec(String(text || '').trim());
    return m ? { room: m[1], key: m[2] } : null;
  }

  // ---------- MQTT 3.1.1 packets ----------
  const u16 = n => [n >> 8 & 255, n & 255];
  const str = s => { const b = enc.encode(s); return join(u16(b.length), b); };
  function packet(head, ...parts) {
    const body = join(...parts), len = [];
    let n = body.length;
    do { len.push(n % 128 + (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
    return join([head], len, body);
  }
  const mqtt = {
    connect: (clientId, keepAlive) => packet(0x10, str('MQTT'), [4, 2], u16(keepAlive), str(clientId)),
    subscribe: (id, topic) => packet(0x82, u16(id), str(topic), [0]),
    publish: (topic, payload) => packet(0x30, str(topic), payload),
    ping: () => packet(0xC0),
    disconnect: () => packet(0xE0),
    // Bytes in, whole packets out. Relays may split or merge packets over WebSocket frames.
    parser() {
      let buf = new Uint8Array(0);
      return function push(bytes) {
        buf = buf.length ? join(buf, bytes) : bytes;
        const out = [];
        let at = 0;
        for (;;) {
          let len = 0, mul = 1, p = at + 1, b = 128;
          while (p < buf.length && b & 128) {
            if (p - at > 4) throw new Error('bad MQTT length');
            b = buf[p++]; len += (b & 127) * mul; mul *= 128;
          }
          if (len > MAX_PACKET) throw new Error('MQTT packet too big');
          if (b & 128 || p + len > buf.length) break;
          out.push({ type: buf[at] >> 4, flags: buf[at] & 15, body: buf.slice(p, p + len) });
          at = p + len;
        }
        buf = buf.slice(at);
        return out;
      };
    },
    readPublish({ flags, body }) {
      const n = body[0] * 256 + body[1];
      return { topic: dec.decode(body.subarray(2, 2 + n)), payload: body.slice(2 + n + (flags & 6 ? 2 : 0)) };
    },
  };

  // One relay connection that keeps itself alive. on: { up(), down(), message(bytes) }
  function relayLink(url, topic, { WebSocket, clock, random }, on) {
    let ws = null, up = false, stopped = false, tries = 0, retry = null, watch = null;
    let since = 0, lastRx = 0, pingAt = 0;

    function dial() {
      retry = null;
      since = clock.now();
      let sock;
      try { sock = new WebSocket(url, 'mqtt'); } catch (e) { return drop(); }
      const push = mqtt.parser();
      ws = sock;
      sock.binaryType = 'arraybuffer';
      sock.onopen = () => { if (ws === sock) sock.send(mqtt.connect('ft' + toB64(random(12)), 90)); };
      sock.onerror = sock.onclose = () => { if (ws === sock) drop(); };
      sock.onmessage = e => {
        if (ws !== sock) return;
        lastRx = clock.now();
        try { for (const p of push(new Uint8Array(e.data))) if (ws === sock) handle(p); } catch (err) { drop(); }
      };
    }
    function handle(p) {
      if (p.type === 2) {
        if (p.body[1] !== 0) return drop();
        ws.send(mqtt.subscribe(1, topic));
      } else if (p.type === 9) {
        if (p.body[2] & 128) return drop();
        up = true; since = lastRx; pingAt = 0;
        on.up();
      } else if (p.type === 3) {
        const m = mqtt.readPublish(p);
        if (m.topic === topic) on.message(m.payload);
      }
    }
    function drop() {
      const old = ws, was = up;
      ws = null; up = false;
      if (was && clock.now() - since > 10000) tries = 0;
      if (old) try { old.close(); } catch (e) { /* already closed */ }
      if (!stopped && !retry) {
        const wait = Math.min(15000, 1000 * (1 << Math.min(tries++, 4)));
        retry = clock.setTimeout(dial, wait * (0.7 + random(1)[0] / 425));
      }
      if (was) on.down();
    }
    function ping() { pingAt = clock.now(); ws.send(mqtt.ping()); }
    // Dead only when a ping went unanswered: timers of hidden tabs run late, so silence alone proves nothing.
    function check() {
      watch = clock.setTimeout(check, 2000);
      const now = clock.now();
      if (!ws) return;
      if (!up) { if (now - since > 10000) drop(); return; }
      if (pingAt > lastRx) { if (now - pingAt > 5000) drop(); } else if (now - lastRx > 8000) ping();
    }
    dial();
    watch = clock.setTimeout(check, 2000);
    return {
      send(bytes) { if (up && ws.readyState === 1) ws.send(mqtt.publish(topic, bytes)); },
      wake() {
        if (up) return ping();
        tries = 0;
        if (retry) { clock.clearTimeout(retry); dial(); }
      },
      close() {
        stopped = true;
        clock.clearTimeout(watch);
        clock.clearTimeout(retry);
        if (up && ws.readyState === 1) ws.send(mqtt.disconnect());
        up = false;
        if (ws) { const s = ws; ws = null; try { s.close(); } catch (e) { /* already closed */ } }
      },
    };
  }

  // ---------- transports: open(room, on) -> { send(bytes), close() }; on: { message(bytes), status(relaysOpen), wake() } ----------
  function mqttTransport({ relays = RELAYS, WebSocket = root.WebSocket, clock = realClock, random = realRandom } = {}) {
    return {
      open(room, on) {
        let open = 0;
        const links = relays.map(url => relayLink(url, 'ft40/' + room + '/m', { WebSocket, clock, random }, {
          up() { on.status(++open); },
          down() { on.status(--open); },
          message: on.message,
        }));
        const wake = () => {
          if (root.document && root.document.visibilityState === 'hidden') return;
          links.forEach(l => l.wake());
          on.wake();
        };
        const spots = root.document ? [[root.document, 'visibilitychange'], [root, 'online'], [root, 'pageshow']] : [];
        spots.forEach(([el, name]) => el.addEventListener(name, wake));
        return {
          send(bytes) { links.forEach(l => l.send(bytes)); },
          close() {
            spots.forEach(([el, name]) => el.removeEventListener(name, wake));
            links.forEach(l => l.close());
          },
        };
      },
    };
  }

  const localTransport = () => ({
    open(room, on) {
      const ch = new root.BroadcastChannel('ft40-' + room);
      let open = true;      // a message may still be on its way through the encryption when the tab closes
      ch.onmessage = e => on.message(new Uint8Array(e.data));
      on.status(1);
      return { send(bytes) { if (open) ch.postMessage(bytes); }, close() { open = false; ch.close(); } };
    },
  });

  // Every transport opened from one hub hears the others. For tests: loses, repeats, delays and so reorders.
  function memoryHub({ clock = realClock, random = Math.random, loss = 0, repeat = 0, delay = [0, 0] } = {}) {
    const ends = new Set();
    const hub = {
      loss, repeat, delay, sent: 0,
      open(room, on) {
        const end = { room, on };
        ends.add(end);
        on.status(1);
        return {
          send(bytes) {
            hub.sent++;
            for (const other of ends) {
              if (other === end || other.room !== room) continue;
              for (let copies = random() < hub.repeat ? 2 : 1; copies > 0; copies--) {
                if (random() < hub.loss) continue;
                const wait = hub.delay[0] + random() * (hub.delay[1] - hub.delay[0]);
                clock.setTimeout(() => { if (ends.has(other)) other.on.message(bytes); }, wait);
              }
            }
          },
          close() { ends.delete(end); },
        };
      },
    };
    return hub;
  }

  // ---------- encryption: packet = 12 random bytes (also the message id) + AES-GCM ----------
  function aesCodec(room, key) {
    const subtle = root.crypto.subtle, aad = enc.encode(room);
    const ready = subtle.importKey('raw', fromB64(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const algo = iv => ({ name: 'AES-GCM', iv, additionalData: aad });
    return {
      seal(plain, done) {
        const iv = realRandom(12);
        ready.then(k => subtle.encrypt(algo(iv), k, plain)).then(ct => done(join(iv, new Uint8Array(ct))));
      },
      open(pkt, done) {
        ready.then(k => subtle.decrypt(algo(pkt.subarray(0, 12)), k, pkt.subarray(12)))
          .then(plain => new Uint8Array(plain), () => null).then(done);
      },
    };
  }

  function browserStorage() {
    try {
      if (root.document && root.localStorage) return root.localStorage;
    } catch (e) { /* blocked */ }
    const map = new Map();
    return { getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => { map.set(k, v); } };
  }

  // ---------- cleaning what comes from the other computer ----------
  const cleanMe = m => ({
    name: String(isObj(m) && m.name || '').slice(0, 24),
    civ: String(isObj(m) && m.civ || '').slice(0, 24),
  });
  function cleanSettings(s) {
    const step = x => Math.max(0, Math.min(5, Math.floor(Number(x)) || 0));
    const h = Array.isArray(s.handicaps) ? s.handicaps : [];
    // An older page sends no mode: that is the short game.
    return { timer: !!s.timer, handicaps: [step(h[0]), step(h[1])], mode: s.mode === 'long' ? 'long' : 'short', barbarians: s.barbarians !== false };
  }
  // The games this page can play. An older page says nothing about it and knows only the short one.
  const ownModes = () => FT.modes ? FT.modes() : ['short'];
  const cleanModes = m => Array.isArray(m) ? m.filter(x => typeof x === 'string').slice(0, 8).map(x => x.slice(0, 24)) : ['short'];
  // A short fingerprint of the game on this page: all numbers of every mode, and the build for the code.
  let print = null;
  function ownVersion() {
    if (print) return print;
    let h = 2166136261;
    const mode = FT.useMode && FT.DATA.MODE;
    for (const m of mode ? ownModes() : []) {
      FT.useMode(m);
      const text = JSON.stringify(FT.DATA);
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    }
    if (mode) FT.useMode(mode);
    return print = h.toString(36) + '.' + BUILD;
  }
  const cleanOrders = o => isObj(o) ? o : { units: {}, cities: {}, research: null };
  const goodState = s => isObj(s) && Number.isInteger(s.turn) && s.turn >= 1 && Array.isArray(s.players) &&
    s.players.length === 2 && Array.isArray(s.tiles);
  // A finished match keeps its last turn number, so it counts as one step further than that turn being planned.
  const stepOf = s => s.turn + (s.winner === null || s.winner === undefined ? 0 : 1);
  const configOf = s => ({
    seed: s.seed, timer: false,
    players: s.players.map(p => ({ name: p.name, civ: p.civ, handicap: p.handicap })),
    ...(s.mode ? { mode: s.mode, barbarians: !s.wild || s.wild.camps } : {}),
  });

  // ---------- session ----------
  function createSession(opts) {
    const { role, room, key, onEvent } = opts;
    const clock = opts.clock || realClock, random = opts.random || realRandom;
    const storage = opts.storage || browserStorage(), hashOf = opts.hash || (s => FT.rules.hash(s));
    const seat = role === 'host' ? 0 : 1, isHost = seat === 0;
    const slot = 'ft40.net.' + room + '.' + role;
    const readDisk = () => { try { return JSON.parse(storage.getItem(slot)); } catch (e) { return null; } };

    const old = readDisk() || {};
    // disk.match and disk.sent always belong to the state the app saved last.
    const disk = {
      tok: old.tok || toB64(random(12)), born: Math.max(clock.now(), (old.born || 0) + 1),
      peer: old.peer || null, match: old.match || null, sent: old.sent || {},
    };
    const sid = toB64(random(9)), version = opts.version || ownVersion();
    let me = cleanMe(opts.me), settings = null, link = null, codec = null, closed = false, relays = 0, online = false;
    let seq = 0, lastSend = 0, nextBeat = 0, lastTick = clock.now(), timer = null, poked = false, again = false;

    // The match: which one, how far, and both players' orders by turn.
    let cur = null, step = 0, state = null, hash = null, sent = {}, got = {};
    let emitted = 0, readyTurn = 0, announced = 0, wantRematch = false, sawRematch = false;

    // The other player. at = what their last heartbeat said.
    const peer = { tok: disk.peer, me: null, modes: ['short'], same: null, sid: null, born: 0, n: 0, at: null, seen: -Infinity, away: 0, bye: null };
    let toldFull = false;
    const last = {}, chunks = new Map();
    let seen = new Set(), seenBefore = new Set();

    function emit(type, data) {
      if (closed) return;
      // A crash in the app must not stop the protocol, but must still be reported.
      try { onEvent({ type, ...data }); } catch (e) { root.setTimeout(() => { throw e; }, 0); }
    }
    function due(kind, what, ms) {
      const now = clock.now(), l = last[kind];
      if (l && l.what === what && now - l.at < ms) return false;
      last[kind] = { what, at: now };
      return true;
    }
    const sameMatch = m => !!cur && m.m === cur.m && m.id === cur.id;
    // Two different matches with the same number: the host's counts.
    const beats = (a, b, aIsHost) => !b || a.m > b.m || (a.m === b.m && a.id !== b.id && aIsHost);

    function replaced() {
      emit('replaced');
      shut();
    }
    function shut() {
      closed = true;
      clock.clearTimeout(timer);
      if (link) link.close();
    }
    function save() {
      const d = readDisk();
      if (d && d.born > disk.born) { replaced(); return false; }
      try { storage.setItem(slot, JSON.stringify(disk)); } catch (e) { /* full or blocked: play on without */ }
      return true;
    }
    function keepMatch() {
      for (const t of Object.keys(sent)) if (t < step - 2) delete sent[t];
      for (const t of Object.keys(got)) if (t < step) delete got[t];
      if (state) cur.seed = state.seed;
      disk.match = cur; disk.sent = sent;
      return save();
    }

    // ----- sending -----
    function remember(id) {
      if (seen.size >= 1000) { seenBefore = seen; seen = new Set(); }
      seen.add(id);
    }
    const known = id => seen.has(id) || seenBefore.has(id);
    function ship(plain, done) {
      codec.seal(plain, pkt => {
        remember(latin(pkt.subarray(0, 12)));   // relays send our own messages back to us
        if (link) link.send(pkt);
        if (done) done();
      });
    }
    function send(t, body, done) {
      if (closed || !link) return;
      const msg = { v: 1, t, r: seat, k: disk.tok, s: sid, b: disk.born, n: ++seq, to: peer.tok, ...body };
      const bytes = enc.encode(JSON.stringify(msg));
      lastSend = clock.now();
      if (bytes.length <= CHUNK) return ship(join([0], bytes), done);
      const id = random(8), count = Math.ceil(bytes.length / CHUNK);
      for (let i = 0; i < count; i++) ship(join([1], id, [i, count], bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
    }
    function beat() {
      nextBeat = clock.now() + BEAT;
      send('hb', {
        me, modes: ownModes(), ver: version, set: isHost ? settings : null, m: cur ? cur.m : 0, id: cur ? cur.id : null,
        turn: step, sub: !!sent[step], have: !!got[step], hash, rm: wantRematch,
      });
    }
    function sendOrders(turn, wait) {
      if (due('orders', cur.id + turn, wait)) send('orders', { m: cur.m, id: cur.id, turn, orders: sent[turn] });
    }
    function sendGame(wait, force) {
      if (!due('game', cur.id + step + hash, wait)) return;
      send('game', { m: cur.m, id: cur.id, config: cur.config, state: step > 1 || force ? state : null, force });
    }
    // Gives the other side whatever its last heartbeat shows it lacks.
    function sync() {
      const at = peer.at;
      if (!cur || !at) return;
      if (!sameMatch(at)) {
        if (beats(cur, at.m ? at : null, isHost)) sendGame(3000, false);
      } else if (at.turn === step) {
        if (isHost && hash && at.hash && hash !== at.hash) sendGame(3000, true);
        if (sent[step] && !at.have) sendOrders(step, 1500);
      } else if (at.turn === step - 1 && at.sub && sent[at.turn]) {
        if (!at.have) sendOrders(at.turn, 1500);
      } else if (at.turn < step) sendGame(3000, true);
    }

    // ----- telling the app -----
    // Runs in its own task, so no event reaches the app in the middle of its call to the session.
    function poke() {
      again = true;
      if (poked || closed) return;
      poked = true;
      clock.setTimeout(() => {
        while (again && !closed) { again = false; settle(); }
        poked = false;
        if (!closed) beat();
      }, 0);
    }
    function settle() {
      if (!cur || emitted === step) return;
      if (sent[step] && announced !== step) {
        announced = step;
        emit('submitted', { turn: step, orders: sent[step] });
      }
      if (got[step] && readyTurn !== step) {
        readyTurn = step;
        emit('peerReady', { turn: step });
      }
      if (closed || !sent[step] || !got[step] || emitted === step) return;
      emitted = step;
      emit('turn', { turn: step, orders: isHost ? [sent[step], got[step]] : [got[step], sent[step]] });
    }
    function checkOnline() {
      const now = relays > 0 && peer.sid !== null && peer.bye !== peer.sid && clock.now() - peer.seen < OFFLINE;
      if (now === online) return;
      online = now;
      emit('status', { relays, peerOnline: online });
    }

    // ----- receiving -----
    function onPacket(pkt) {
      if (closed || pkt.length < 29) return;
      const id = latin(pkt.subarray(0, 12));
      if (known(id)) return;
      codec.open(pkt, plain => {
        if (!plain || closed || known(id)) return;
        remember(id);
        const bytes = plain[0] === 0 ? plain.subarray(1) : plain[0] === 1 ? addChunk(plain) : null;
        if (!bytes) return;
        let msg = null;
        try { msg = JSON.parse(dec.decode(bytes)); } catch (e) { return; }
        receive(msg);
      });
    }
    function addChunk(plain) {
      const id = latin(plain.subarray(1, 9)), i = plain[9], count = plain[10];
      if (!count || count > MAX_CHUNKS || i >= count) return null;
      let c = chunks.get(id);
      if (!c) chunks.set(id, c = { at: clock.now(), parts: [], left: count });
      if (!c.parts[i]) { c.parts[i] = plain.subarray(11); c.left--; }
      if (c.left) return null;
      chunks.delete(id);
      return join(...c.parts);
    }
    const newerTab = (born, id, born2, id2) => born > born2 || (born === born2 && id > id2);

    function receive(m) {
      if (!isObj(m) || m.v !== 1 || typeof m.k !== 'string' || typeof m.s !== 'string' ||
        !Number.isFinite(m.b) || !Number.isFinite(m.n)) return;
      if (m.r === seat) {
        if (m.k !== disk.tok || m.s === sid) return;
        if (newerTab(m.b, m.s, disk.born, sid)) replaced();
        else if (due('tab', m.s, 1000)) poke();
        return;
      }
      if (m.r !== 1 - seat || (m.to && m.to !== disk.tok)) return;
      if (m.t === 'full') {
        if (!isHost && !toldFull) { toldFull = true; emit('full'); }
        return;
      }
      if (m.k !== peer.tok) {
        const left = peer.sid !== null && peer.bye === peer.sid;   // said goodbye: the seat is free at once
        if (peer.tok && !left && peer.away < SEAT_FREE) {
          if (isHost && due('full', m.k, 2000)) send('full', { to: m.k });
          return;
        }
        Object.assign(peer, { tok: m.k, me: null, sid: null, born: 0, bye: null });
        disk.peer = m.k;
        if (!save()) return;
      }
      if (m.s !== peer.sid) {
        if (peer.sid && !newerTab(m.b, m.s, peer.born, peer.sid)) return;
        Object.assign(peer, { sid: m.s, born: m.b, n: 0, at: null });
        poke();
      }
      peer.seen = clock.now();
      peer.away = 0;
      if (m.t === 'bye') peer.bye = m.s;
      checkOnline();
      if (m.t === 'hb') onBeat(m);
      else if (m.t === 'orders') onOrders(m);
      else if (m.t === 'game') onGame(m);
    }
    function onBeat(m) {
      if (m.n <= peer.n) return;
      peer.n = m.n;
      if (toldFull) { toldFull = false; peer.me = null; }   // refused before, let in now: 'peer' tells the app
      const who = cleanMe(m.me);
      peer.modes = cleanModes(m.modes);
      if (!peer.me || who.name !== peer.me.name || who.civ !== peer.me.civ) { peer.me = who; emit('peer', { ...who }); }
      if (!isHost && isObj(m.set)) {
        const s = cleanSettings(m.set);
        if (JSON.stringify(s) !== JSON.stringify(settings)) { settings = s; emit('settings', { ...s }); }
      }
      if (closed) return;
      // A page from before there was a version says nothing. It knows only the short game, which is still the same.
      const same = m.ver === undefined || m.ver === version;
      if (same !== peer.same) { peer.same = same; emit('version', { same }); }
      if (closed) return;
      peer.at = { m: m.m, id: m.id, turn: m.turn, sub: m.sub, have: m.have, hash: m.hash };
      if (m.rm && sameMatch(m) && !sawRematch) { sawRematch = true; emit('rematch'); }
      if (closed) return;
      sync();
      // Timers of a hidden tab almost stop, incoming messages don't: answering keeps us visibly online.
      if (clock.now() - lastSend > BEAT - 500) beat();
    }
    function onOrders(m) {
      if (sameMatch(m) && Number.isInteger(m.turn)) {
        if ((m.turn === step || m.turn === step + 1) && !got[m.turn]) got[m.turn] = cleanOrders(m.orders);
        if (m.n > peer.n) {
          peer.n = m.n;
          if (peer.at && sameMatch(peer.at) && peer.at.turn <= m.turn) {
            if (peer.at.turn < m.turn) Object.assign(peer.at, { turn: m.turn, have: false, hash: null });
            peer.at.sub = true;
          }
        }
      }
      poke();
    }
    function onGame(m) {
      if (!Number.isInteger(m.m) || m.m < 1 || typeof m.id !== 'string' || !isObj(m.config)) return;
      if (beats(m, cur, m.r === 0)) {
        begin({ m: m.m, id: m.id, config: m.config });
        emit('start', { config: m.config });
        if (closed) return;
      }
      if (sameMatch(m) && goodState(m.state)) {
        const to = stepOf(m.state), h = hashOf(m.state);
        // With both orders in hand the app is already resolving this turn: it gets there by itself.
        const wanted = to === step ? m.r === 0 && h !== hash && emitted !== step
          : to > step && !(to === step + 1 && (emitted === step || (sent[step] && !m.force)));
        if (wanted) {
          step = to; state = m.state; hash = h; announced = 0;
          if (!keepMatch()) return;
          emit('state', { state });
        }
      }
      if (!closed) poke();
    }
    function begin(match) {
      cur = match;
      step = 1; state = null; hash = null; sent = {}; got = {};
      emitted = 0; readyTurn = 0; announced = 0; wantRematch = false; sawRematch = false;
    }

    // ----- life -----
    function tick() {
      timer = clock.setTimeout(tick, 1000);
      const now = clock.now();
      // Only time when we were awake and connected counts as the other one being away.
      if (relays > 0) peer.away += Math.min(Math.max(0, now - lastTick), 5000);
      lastTick = now;
      checkOnline();
      for (const [id, c] of chunks) if (now - c.at > 30000) chunks.delete(id);
      if (now >= nextBeat || nextBeat - now > BEAT) {
        const d = readDisk();
        if (d && d.born > disk.born) return replaced();
        beat();
      }
      if (online) sync();
    }
    function begun() {
      if (closed) return;
      if (!opts.codec && !(root.crypto && root.crypto.subtle)) {
        emit('error', { code: 'insecure', text: 'This page must be opened over https to play online.' });
        return;
      }
      codec = opts.codec || aesCodec(room, key);
      const kinds = { mqtt: () => mqttTransport({ relays: opts.relays, clock }), local: localTransport };
      const t = opts.transport || 'mqtt';
      const early = { relays: 0 };
      const on = {
        message: onPacket,
        status(n) {
          const more = n > relays;
          relays = n;
          online = relays > 0 && online;
          if (!link) { early.relays = n; return; }
          emit('status', { relays, peerOnline: online });
          if (more) poke();
        },
        wake: poke,
      };
      link = (typeof t === 'string' ? kinds[t]() : t).open(room, on);
      if (early.relays) on.status(early.relays);
      poke();
      tick();
    }
    save();
    timer = clock.setTimeout(begun, 0);

    return {
      role, room,
      get peer() { return peer.me ? { ...peer.me } : null; },
      get peerModes() { return peer.modes.slice(); },
      get connected() { return online; },
      get relays() { return relays; },
      get submitted() { return !!sent[step]; },
      setMe(m) { me = cleanMe(m); poke(); },
      setSettings(s) {
        if (!isHost || closed) return;
        settings = cleanSettings(s);
        poke();
      },
      // The host's app gets the start event too, so both sides begin in the same place.
      start(config) {
        if (!isHost || closed) return false;
        const m = Math.max(cur ? cur.m : 0, disk.match ? disk.match.m : 0, peer.at && peer.at.m || 0) + 1;
        begin({ m, id: toB64(random(6)), config: JSON.parse(JSON.stringify(config)) });
        sendGame(0, false);
        emit('start', { config: cur.config });
        poke();
        return true;
      },
      // The first orders for a turn are final: the other side may have resolved with them already.
      submit(turn, orders) {
        if (closed || !cur || turn !== step || sent[step] || (state && stepOf(state) !== state.turn)) return false;
        sent[step] = JSON.parse(JSON.stringify(cleanOrders(orders)));
        announced = step;
        if (!keepMatch()) return false;
        sendOrders(step, 0);
        poke();
        return true;
      },
      setLocalState(s) {
        if (closed || !goodState(s)) return;
        if (!cur) {
          const d = disk.match;
          if (d && d.seed === s.seed) { begin(d); sent = disk.sent; }
          // A save from before the match the session knows: any newer match replaces it.
          else begin({ m: d ? Math.max(1, d.m - 1) : 1, id: 'old', config: configOf(s) });
        }
        step = stepOf(s); state = s; hash = hashOf(s);
        if (step < emitted) emitted = 0;
        if (keepMatch()) poke();
      },
      rematch() { wantRematch = true; poke(); },
      close() {
        if (closed) return;
        if (!link) return shut();
        send('bye', {}, () => link.close());
        closed = true;
        clock.clearTimeout(timer);
      },
    };
  }

  FT.net = {
    RELAYS, createSession, newRoom, makeLink, parseLink, mqtt, mqttTransport, localTransport, memoryHub, aesCodec,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
