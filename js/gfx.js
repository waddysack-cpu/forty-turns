// Which picture this device gets: 'high' = the 3D world (render3d.js and gl/), 'simple' = the 2D map (render.js).
// The setting is 'auto', 'high' or 'simple', kept in localStorage as ft40.gfx. ?gfx=high or ?gfx=simple in the address
// counts more, until somebody chooses in the menu.
//   FT.gfx.pick(setting) → 'high' | 'simple'      get() / set(setting)      supported() → what this device can do
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const SETTINGS = ['auto', 'high', 'simple'];
  let forced = null, probe = null;
  try { const q = new URLSearchParams(root.location.search).get('gfx'); if (SETTINGS.includes(q)) forced = q; } catch (e) { /* no address, in tests */ }

  function read(key) { try { return JSON.parse(root.localStorage.getItem('ft40.' + key)); } catch (e) { return null; } }
  function write(key, value) {
    try { if (value === null) root.localStorage.removeItem('ft40.' + key); else root.localStorage.setItem('ft40.' + key, JSON.stringify(value)); } catch (e) { /* blocked or full */ }
  }

  // A mouse or trackpad, and neither a phone nor a tablet. An iPad calls itself a Mac, but no Mac has a touch screen.
  function isComputer() {
    const n = root.navigator || {}, mouse = root.matchMedia && root.matchMedia('(hover: hover) and (pointer: fine)').matches;
    return !!mouse && !/Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent || '') && !(/Mac/.test(n.platform || '') && n.maxTouchPoints > 1);
  }
  // { ok: auto would choose 3D, can: 3D works at all, computer, webgl, software, gpu }. Asked once: a context is not free.
  function supported() {
    if (probe) return probe;
    let gpu = '', webgl = false;
    try {
      const gl = root.document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
      if (gl) {
        webgl = true;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
        const end = gl.getExtension('WEBGL_lose_context');
        if (end) end.loseContext();
      }
    } catch (e) { webgl = false; }
    const software = /SwiftShader|llvmpipe|softpipe|Basic Render|Software/i.test(gpu), computer = isComputer();
    return probe = { ok: webgl && !software && computer, can: webgl, computer, webgl, software, gpu };
  }

  const clean = s => SETTINGS.includes(s) ? s : 'auto';
  const get = () => forced || clean(read('gfx'));
  function pick(setting = get()) {
    setting = clean(setting);
    if (setting === 'simple' || !FT.render3d || !FT.gl) return 'simple';
    const s = supported();
    if (setting === 'high') return s.can ? 'high' : 'simple';
    return s.ok && read('gfx.slow') !== s.gpu ? 'high' : 'simple';
  }

  FT.gfx = {
    SETTINGS, supported, pick, get,
    // Choosing again, also "auto" again, forgets that this graphics card was too slow once.
    set(setting) { forced = null; write('gfx', clean(setting)); write('gfx.slow', null); },
    tooSlow() { write('gfx.slow', supported().gpu); },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
