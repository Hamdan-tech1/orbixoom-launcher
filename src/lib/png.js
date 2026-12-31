'use strict';
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Validate a "data:image/png;base64,..." string and return its bytes and pixel size. */
function decodePng(dataUrl, maxBytes) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('That file is not a PNG image.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > maxBytes) throw new Error('That image is too large.');
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('That file is not a valid PNG.');
  return { buf, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

module.exports = { decodePng };
