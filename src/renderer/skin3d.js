'use strict';
/*
 * Voxel3D: a tiny CSS-3D Minecraft player. Reads the standard 64x64 skin layout (base layer plus the
 * hat/jacket/sleeve/pants overlay), supports slim arms and a cape. No libraries, no WebGL.
 */
window.Voxel3D = (function () {
  const SHADE = { back: 0.3, left: 0.2, right: 0.2 }; // darkness of faces turned away from the light

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That image could not be read.'));
      img.src = src;
    });
  }

  /** UV rectangles [x, y, w, h] of the six faces of a box that starts at (u, v) in the skin texture. */
  function rects(u, v, w, h, d) {
    return {
      top: [u + d, v, w, d],
      bottom: [u + d + w, v, w, d],
      right: [u, v + d, d, h],
      front: [u + d, v + d, w, h],
      left: [u + d + w, v + d, d, h],
      back: [u + 2 * d + w, v + d, w, h],
    };
  }

  /* ---------------------------------------------------------------- default skin (original artwork) */
  let defaultCache = null;
  function defaultSkin() {
    if (defaultCache) return defaultCache;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const fill = (col, r) => {
      g.fillStyle = col;
      g.fillRect(r[0], r[1], r[2], r[3]);
    };
    const sub = (col, r, x, y, w, h) => {
      g.fillStyle = col;
      g.fillRect(r[0] + x, r[1] + y, w, h);
    };
    const SK = '#e0ac84', SK2 = '#c98f66', HAIR = '#4b2f20', SHIRT = '#2f9bb0', SHIRT_D = '#26808f';
    const PANTS = '#3b3f94', SHOE = '#4d4f57', WHITE = '#ffffff', EYE = '#2a3aa8', MOUTH = '#9a5646';

    let R = rects(0, 0, 8, 8, 8);
    fill(HAIR, R.top);
    fill(SK2, R.bottom);
    for (const f of ['right', 'left']) {
      fill(SK, R[f]);
      sub(HAIR, R[f], 0, 0, 8, 3);
    }
    fill(SK, R.front);
    sub(HAIR, R.front, 0, 0, 8, 2);
    sub(HAIR, R.front, 0, 2, 1, 1);
    sub(HAIR, R.front, 7, 2, 1, 1);
    sub(WHITE, R.front, 1, 4, 2, 1);
    sub(WHITE, R.front, 5, 4, 2, 1);
    sub(EYE, R.front, 2, 4, 1, 1);
    sub(EYE, R.front, 5, 4, 1, 1);
    sub(MOUTH, R.front, 3, 6, 2, 1);
    fill(HAIR, R.back);

    R = rects(16, 16, 8, 12, 4);
    for (const f of ['front', 'back', 'left', 'right', 'top']) fill(SHIRT, R[f]);
    fill(PANTS, R.bottom);
    sub(SHIRT_D, R.front, 3, 0, 2, 1);

    for (const [u, v] of [[40, 16], [32, 48]]) {
      R = rects(u, v, 4, 12, 4);
      for (const f of ['front', 'back', 'left', 'right']) {
        fill(SHIRT, R[f]);
        sub(SK, R[f], 0, 8, 4, 4);
      }
      fill(SHIRT, R.top);
      fill(SK, R.bottom);
    }
    for (const [u, v] of [[0, 16], [16, 48]]) {
      R = rects(u, v, 4, 12, 4);
      for (const f of ['front', 'back', 'left', 'right']) {
        fill(PANTS, R[f]);
        sub(SHOE, R[f], 0, 10, 4, 2);
      }
      fill(PANTS, R.top);
      fill(SHOE, R.bottom);
    }
    defaultCache = c.toDataURL('image/png');
    return defaultCache;
  }

  /* ---------------------------------------------------------------- importing images */
  /** Accept 64x64 or old 64x32 skins and return a 64x64 PNG data URL (same conversion the game uses). */
  async function normalizeSkin(dataUrl) {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!(w === 64 && (h === 64 || h === 32))) {
      throw new Error(`Skins must be 64 × 64 or 64 × 32 pixels (this one is ${w} × ${h}). Minecraft doesn't support HD skins.`);
    }
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    g.drawImage(img, 0, 0);
    if (h === 32) {
      const head = g.getImageData(0, 0, 32, 16);
      for (let i = 3; i < head.data.length; i += 4) head.data[i] = 255; // the base head layer is always solid
      g.putImageData(head, 0, 0);
      // Copy the right arm and leg, mirrored, onto the left ones.
      const copy = (x, y, xo, yo, cw, ch) => {
        const src = g.getImageData(x, y, cw, ch);
        const dst = g.createImageData(cw, ch);
        for (let yy = 0; yy < ch; yy++) {
          for (let xx = 0; xx < cw; xx++) {
            const si = (yy * cw + (cw - 1 - xx)) * 4;
            const di = (yy * cw + xx) * 4;
            for (let k = 0; k < 4; k++) dst.data[di + k] = src.data[si + k];
          }
        }
        g.putImageData(dst, x + xo, y + yo);
      };
      [
        [4, 16, 16, 32, 4, 4], [8, 16, 16, 32, 4, 4], [0, 20, 24, 32, 4, 12], [4, 20, 16, 32, 4, 12],
        [8, 20, 8, 32, 4, 12], [12, 20, 16, 32, 4, 12], [44, 16, -8, 32, 4, 4], [48, 16, -8, 32, 4, 4],
        [40, 20, 0, 32, 4, 12], [44, 20, -8, 32, 4, 12], [48, 20, -16, 32, 4, 12], [52, 20, -8, 32, 4, 12],
      ].forEach((r) => copy(...r));
    }
    return c.toDataURL('image/png');
  }

  async function checkCape(dataUrl) {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!((w === 64 && h === 32) || (w === 22 && h === 17))) {
      throw new Error(`Capes must be 64 × 32 (or 22 × 17) pixels (this one is ${w} × ${h}).`);
    }
    return dataUrl;
  }

  /* ---------------------------------------------------------------- thumbnails */
  function skinThumb(src, px) {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    c.className = 'thumb';
    c.style.width = c.style.height = px + 'px';
    loadImage(src).then((img) => {
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 8, 8, 8, 8, 0, 0, 8, 8); // face
      g.drawImage(img, 40, 8, 8, 8, 0, 0, 8, 8); // hat layer
    }).catch(() => {});
    return c;
  }

  function capeThumb(src, scale) {
    const c = document.createElement('canvas');
    c.width = 10;
    c.height = 16;
    c.className = 'thumb';
    c.style.width = 10 * scale + 'px';
    c.style.height = 16 * scale + 'px';
    loadImage(src).then((img) => {
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 1, 1, 10, 16, 0, 0, 10, 16);
    }).catch(() => {});
    return c;
  }

  /* ---------------------------------------------------------------- the 3D player */
  function faceCanvas(img, r, cssW, cssH, shade) {
    const c = document.createElement('canvas');
    c.width = r[2];
    c.height = r[3];
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(img, r[0], r[1], r[2], r[3], 0, 0, r[2], r[3]);
    if (shade) {
      g.globalCompositeOperation = 'source-atop'; // darken only the painted pixels
      g.fillStyle = `rgba(0,0,0,${shade})`;
      g.fillRect(0, 0, r[2], r[3]);
    }
    c.className = 'face';
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
    c.style.left = -cssW / 2 + 'px';
    c.style.top = -cssH / 2 + 'px';
    return c;
  }

  /** A box centred on (cx, cy, cz). o.ex grows it outward (overlay layers sit slightly outside the base). */
  function cuboid(img, o, k) {
    const ex = o.ex || 0;
    const W = o.w + 2 * ex;
    const H = o.h + 2 * ex;
    const D = o.d + 2 * ex;
    const box = document.createElement('div');
    box.className = 'part';
    box.style.transform = o.transform || `translate3d(${o.cx * k}px, ${o.cy * k}px, ${o.cz * k}px)`;
    const r = rects(o.u, o.v, o.w, o.h, o.d);
    const add = (rect, fw, fh, tf, shade) => {
      const c = faceCanvas(img, rect, fw * k, fh * k, shade);
      c.style.transform = tf;
      box.append(c);
    };
    add(r.front, W, H, `translateZ(${(D * k) / 2}px)`, 0);
    add(r.back, W, H, `rotateY(180deg) translateZ(${(D * k) / 2}px)`, SHADE.back);
    add(r.right, D, H, `rotateY(-90deg) translateZ(${(W * k) / 2}px)`, SHADE.right);
    add(r.left, D, H, `rotateY(90deg) translateZ(${(W * k) / 2}px)`, SHADE.left);
    add(r.top, W, D, `rotateX(90deg) translateZ(${(H * k) / 2}px)`, 0);
    return box;
  }

  function parts(slim) {
    const aw = slim ? 3 : 4;
    const ax = slim ? 5.5 : 6;
    const P = (n, u, v, w, h, d, cx, cy, ex) => ({ n, u, v, w, h, d, cx, cy, cz: 0, ex });
    return [
      P('legR', 0, 16, 4, 12, 4, -2, 10, 0),
      P('legL', 16, 48, 4, 12, 4, 2, 10, 0),
      P('body', 16, 16, 8, 12, 4, 0, -2, 0),
      P('armR', 40, 16, aw, 12, 4, -ax, -2, 0),
      P('armL', 32, 48, aw, 12, 4, ax, -2, 0),
      P('head', 0, 0, 8, 8, 8, 0, -12, 0),
      P('pantsR', 0, 32, 4, 12, 4, -2, 10, 0.25),
      P('pantsL', 0, 48, 4, 12, 4, 2, 10, 0.25),
      P('jacket', 16, 32, 8, 12, 4, 0, -2, 0.25),
      P('sleeveR', 40, 32, aw, 12, 4, -ax, -2, 0.25),
      P('sleeveL', 48, 48, aw, 12, 4, ax, -2, 0.25),
      P('hat', 32, 0, 8, 8, 8, 0, -12, 0.5),
    ];
  }

  const mountedPlayers = new WeakMap();

  /**
   * Build a player. opts: { skin: dataUrl, slim: bool, cape: dataUrl|null, k: pixels per skin pixel }.
   * Resolves to { el, setAngle(deg), angle }. Mount it with mount().
   */
  async function createPlayer(opts) {
    const k = opts.k || 10;
    const skin = await loadImage(opts.skin);
    const cape = opts.cape ? await loadImage(opts.cape).catch(() => null) : null;

    const root = document.createElement('div');
    root.className = 'p3d';
    root.style.width = 28 * k + 'px';
    root.style.height = 36 * k + 'px';
    root.style.perspective = 120 * k + 'px';
    const body = document.createElement('div');
    body.className = 'p3d-body';
    root.append(body);
    const head = document.createElement('div');
    head.className = 'p3d-head';
    head.style.transformStyle = 'preserve-3d';
    head.style.transform = `translate3d(0, ${-12 * k}px, 0)`;
    for (const p of parts(!!opts.slim)) {
      if (p.n === 'head' || p.n === 'hat') {
        head.append(cuboid(skin, { ...p, cy: 0 }, k));
      } else {
        body.append(cuboid(skin, p, k));
      }
    }
    body.append(head);
    if (cape) {
      // Outer face points backwards; the cape hangs from the shoulders and tilts out a little.
      const t = `translate3d(0, ${-8 * k}px, ${-2.7 * k}px) rotateX(-7deg) translate3d(0, ${8 * k}px, 0) rotateY(180deg)`;
      body.append(cuboid(cape, { u: 0, v: 0, w: 10, h: 16, d: 1, ex: 0, transform: t }, k));
    }
    const player = {
      el: root,
      angle: -24,
      head,
      setHeadLook(yaw, pitch) {
        head.style.transform = `translate3d(0, ${-12 * k}px, 0) rotateX(${pitch}deg) rotateY(${yaw}deg)`;
      },
      setAngle(a) {
        player.angle = a;
        body.style.transform = `rotateX(-9deg) rotateY(${a}deg)`;
      },
    };
    player.setAngle(-24);
    return player;
  }

  /** Put the player in a container, give it a slow idle sway, and let the user drag it around. */
  function mount(container, player, { sway = 16, lookAtPointer = false } = {}) {
    const previousMount = mountedPlayers.get(container);
    if (previousMount) previousMount();
    container.replaceChildren(player.el);
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let manual = 0;
    let dragging = false;
    let lastX = 0;
    let targetYaw = 0;
    let targetPitch = 0;
    let currentYaw = 0;
    let currentPitch = 0;
    let swayOn = !still && sway > 0;
    const t0 = performance.now();
    const base = player.angle;
    let previousFrame = 0;
    let frameId = 0;

    const resetLook = () => {
      targetYaw = 0;
      targetPitch = 0;
    };
    const followPointer = (e) => {
      if (e.pointerType === 'touch') return;
      const rect = player.el.getBoundingClientRect();
      const headX = rect.left + rect.width / 2;
      const headY = rect.top + rect.height * (5 / 36);
      targetYaw = Math.max(-34, Math.min(34, ((e.clientX - headX) / Math.max(window.innerWidth, 1)) * 78));
      targetPitch = Math.max(-20, Math.min(20, ((headY - e.clientY) / Math.max(window.innerHeight, 1)) * 52));
    };
    const cleanup = () => {
      cancelAnimationFrame(frameId);
      if (lookAtPointer) {
        window.removeEventListener('pointermove', followPointer);
        window.removeEventListener('pointerleave', resetLook);
        window.removeEventListener('blur', resetLook);
      }
      player.el.removeEventListener('pointerdown', onPointerDown);
      player.el.removeEventListener('pointermove', onPointerMove);
      player.el.removeEventListener('pointerup', end);
      player.el.removeEventListener('pointercancel', end);
      if (mountedPlayers.get(container) === cleanup) mountedPlayers.delete(container);
    };
    function tick(now) {
      if (!player.el.isConnected) {
        cleanup();
        return;
      }
      if (!dragging) player.setAngle(base + manual + (swayOn ? Math.sin((now - t0) / 1800) * sway : 0));
      if (lookAtPointer) {
        const alpha = still || !previousFrame ? 1 : 1 - Math.exp(-(now - previousFrame) / 90);
        currentYaw += (targetYaw - currentYaw) * alpha;
        currentPitch += (targetPitch - currentPitch) * alpha;
        player.setHeadLook(currentYaw, currentPitch);
      }
      previousFrame = now;
      frameId = requestAnimationFrame(tick);
    }
    function onPointerDown(e) {
      dragging = true;
      lastX = e.clientX;
      player.el.setPointerCapture(e.pointerId);
    }
    function onPointerMove(e) {
      if (!dragging) return;
      manual += (e.clientX - lastX) * 0.6;
      lastX = e.clientX;
      player.setAngle(base + manual);
    }
    const end = () => {
      dragging = false;
      if (manual !== 0) swayOn = false; // once the user has turned the player, keep their angle
    };
    player.el.addEventListener('pointerdown', onPointerDown);
    player.el.addEventListener('pointermove', onPointerMove);
    player.el.addEventListener('pointerup', end);
    player.el.addEventListener('pointercancel', end);
    if (lookAtPointer) {
      window.addEventListener('pointermove', followPointer, { passive: true });
      window.addEventListener('pointerleave', resetLook);
      window.addEventListener('blur', resetLook);
    }
    mountedPlayers.set(container, cleanup);
    frameId = requestAnimationFrame(tick);
  }

  return { defaultSkin, normalizeSkin, checkCape, skinThumb, capeThumb, createPlayer, mount };
})();
