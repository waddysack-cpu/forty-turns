// Makes the 3D models beside the page, so that neither the start of a match nor a turn waits for them. Started by GL.shop (see core.js), never loaded as a script of the page.
// A message in: { id, kind: 'model' | 'unit' | 'info', name, opts }. A message out: { id, geo } (a packed model or the info of a unit) or { id, error }.
/* global importScripts */
'use strict';
importScripts('core.js', 'models.js', 'models-long.js', 'units3d.js', 'scene.js');
const GL = self.FT.gl;
self.onmessage = ({ data: { id, kind, name, opts } }) => {
  try {
    const raw = GL.shop.make(kind, name, opts), geo = raw && raw.pos ? GL.packGeo(raw) : raw;
    self.postMessage({ id, geo }, geo && geo.buf ? [geo.buf, geo.idx.buffer] : []);
  } catch (e) { self.postMessage({ id, error: String(e && e.stack || e) }); }
};
