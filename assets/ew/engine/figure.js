// engine/figure.js
// ---------------------------------------------------------------------------
// The player character: drawn fresh every frame from a small skeleton (hips,
// knees, ankles, shoulders, elbows, hands, head) on a pixel grid 16 cells per
// tile, in side profile facing right (the sprite is flipped to face left).
//
// What they look like comes from CharacterLook (engine/character.js): body
// type (bone lengths and thickness), skin, a hair style drawn as a full head,
// face details, clothes, shoes, a hat and an extra.
//
// The motion is a light "active ragdoll":
//   - Every joint follows its target pose through a spring instead of
//     snapping, so limbs overshoot and settle.
//   - On top of that, a wobble layer is kicked by the body's own motion:
//     starting, stopping, jumping and landing swing the arms and head by
//     inertia, hard landings buckle the knees, getting hurt jolts the body.
//   - Long hair, ponytails, headband tails, scarves and capes are chains of
//     points with gravity, so they trail, swing and bounce.
//   - When the player dies the body becomes a real ragdoll (points and
//     sticks) that falls onto the blocks, lies there and fades.
//   - The head turns to look at the mouse.
//
// What the player holds and wears (the pickaxe, the sword and shield, the
// cape, ...) isn't drawn here: each item draws itself from its own folder,
// items/<id>/figure.js, through PixelFigure.gear(id, { ... }) (see "Gear"
// below, and ADDING-CONTENT.md).
//
// Globals READ at runtime: TILE_SIZE, FIST_SWING_MS (script.js),
// tileToScreen (render.js), isTileSolid (world-sim.js), heldTool,
// wornItems (ui-dom.js), CharacterLook, PixelStyle.daylight.
// ---------------------------------------------------------------------------

window.PixelFigure = (() => {
  const PU = 16; // cells per tile
  const PW = 32; // player canvas, cells across
  const PH = 30; // and down
  const OX = PW / 2; // the hip's column
  const GY = PH - 1; // ground line
  const RAG = 60; // the dead ragdoll's canvas (square, hip in the middle)
  const RAG_LIFE = 3800;
  const FAR = 0.76; // the far arm and leg are this much darker
  const RESTING = { sitAfter: 6000, sleepAfter: 14000 };
  // Ground covered by one full walk cycle (two steps), in tiles
  const STRIDE_TILES = 2.3;

  /* ----------------------------------------------------------- helpers */

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }

  function clamp01(v) {
    return clamp(v, 0, 1);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function easeOut(t) {
    return 1 - (1 - t) * (1 - t);
  }

  function rad(d) {
    return (d * Math.PI) / 180;
  }

  function deg(r) {
    return (r * 180) / Math.PI;
  }

  function rgbOf(hex) {
    const s = hex.replace("#", "");
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }

  function byte(v) {
    return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  }

  function pack(r, g, b) {
    return ((255 << 24) | (byte(b) << 16) | (byte(g) << 8) | byte(r)) >>> 0;
  }

  function packHex(hex, k) {
    const c = rgbOf(hex);
    k = k == null ? 1 : k;
    return pack(c[0] * k, c[1] * k, c[2] * k);
  }

  function mixHex(a, b, t) {
    const x = rgbOf(a);
    const y = rgbOf(b);
    const h = (v) => byte(v).toString(16).padStart(2, "0");
    return "#" + h(lerp(x[0], y[0], t)) + h(lerp(x[1], y[1], t)) + h(lerp(x[2], y[2], t));
  }

  function luma(hex) {
    const c = rgbOf(hex);
    return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
  }

  function shadePacked(c, k) {
    return pack((c & 255) * k, ((c >>> 8) & 255) * k, ((c >>> 16) & 255) * k);
  }

  function mixPacked(c, r2, g2, b2, k) {
    return pack(
      (c & 255) * (1 - k) + r2 * k,
      ((c >>> 8) & 255) * (1 - k) + g2 * k,
      ((c >>> 16) & 255) * (1 - k) + b2 * k
    );
  }

  // A unit vector at an angle measured from straight down, + toward the front
  function down(d) {
    const a = rad(d);
    return [Math.sin(a), Math.cos(a)];
  }

  // Rotate an offset given in the upright torso's frame by the torso's lean
  // (+ tips forward, i.e. clockwise on screen while facing right)
  function lean(v, d) {
    const a = rad(d);
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
  }

  function add(a, b, k) {
    k = k == null ? 1 : k;
    return [a[0] + b[0] * k, a[1] + b[1] * k];
  }

  function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  function look() {
    return window.CharacterLook ? window.CharacterLook.current() : null;
  }

  /* ---------------------------------------------------- raster targets */

  // Small pixel buffers: one per figure (you, each other player) and per
  // ragdoll, plus scratch ones for icons. The drawing functions below paint
  // into whichever one is current (R), in skeleton cells:
  // canvas cell = (R.ox + x, R.gy + y).
  //
  // Anything drawn onto the screen needs a canvas of its own (`owner`), never
  // a shared one: Safari, and every browser on an iPhone, can wait until the
  // end of the frame to copy a canvas onto the screen, so with one shared
  // canvas every player showed up looking (and moving) like whoever was
  // painted last.
  const targets = {};
  let R = null;

  function useTarget(name, w, h, ox, gy, owner) {
    const store = owner || targets;
    let t = store[name];
    if (!t) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      const img = ctx.createImageData(w, h);
      t = store[name] = { w, h, ox, gy, canvas, ctx, img, buf: new Uint32Array(img.data.buffer) };
    }
    t.buf.fill(0);
    R = t;
    return t;
  }

  function flush() {
    R.ctx.putImageData(R.img, 0, 0);
    return R.canvas;
  }

  function pset(i, j, col) {
    if (i >= 0 && j >= 0 && i < R.w && j < R.h) R.buf[j * R.w + i] = col;
  }

  // Every cell whose centre is within r of the segment a → b (canvas cells).
  // With onlyOver set, it only paints cells that already hold that colour;
  // given a function, it recolours what's there (colour → new colour or 0).
  function capsule(ax, ay, bx, by, r, col, onlyOver) {
    const W = R.w;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
    const x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(R.h - 1, Math.ceil(Math.max(ay, by) + r));
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-6;
    const r2 = r * r;
    const buf = R.buf;
    for (let j = y0; j <= y1; j += 1) {
      for (let i = x0; i <= x1; i += 1) {
        const px = i + 0.5;
        const py = j + 0.5;
        let t = ((px - ax) * dx + (py - ay) * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + dx * t - px;
        const qy = ay + dy * t - py;
        if (qx * qx + qy * qy > r2) continue;
        const here = buf[j * W + i];
        if (typeof onlyOver === "function") {
          const swap = here ? onlyOver(here) : 0;
          if (swap) buf[j * W + i] = swap;
          continue;
        }
        if (onlyOver != null && here !== onlyOver) continue;
        buf[j * W + i] = col;
      }
    }
  }

  function limb(a, b, r, col, onlyOver) {
    capsule(R.ox + a[0], R.gy + a[1], R.ox + b[0], R.gy + b[1], r, col, onlyOver);
  }

  // Fill the convex hull of some points (skeleton cells)
  function fillHull(points, col) {
    const p = points.map((q) => [R.ox + q[0], R.gy + q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const q of p) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    const upper = [];
    for (let i = p.length - 1; i >= 0; i -= 1) {
      const q = p[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    upper.pop();
    lower.pop();
    const h = lower.concat(upper);
    if (h.length < 3) return;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const q of h) {
      x0 = Math.min(x0, q[0]);
      x1 = Math.max(x1, q[0]);
      y0 = Math.min(y0, q[1]);
      y1 = Math.max(y1, q[1]);
    }
    for (let j = Math.max(0, Math.floor(y0)); j <= Math.min(R.h - 1, Math.ceil(y1)); j += 1) {
      for (let i = Math.max(0, Math.floor(x0)); i <= Math.min(R.w - 1, Math.ceil(x1)); i += 1) {
        const c = [i + 0.5, j + 0.5];
        let pos = false;
        let neg = false;
        for (let k = 0; k < h.length; k += 1) {
          const v = cross(h[k], h[(k + 1) % h.length], c);
          if (v > 0) pos = true;
          else if (v < 0) neg = true;
        }
        if (!(pos && neg)) R.buf[j * R.w + i] = col;
      }
    }
  }

  // Outline every empty cell next to the body in a dark shade of its neighbour
  function outlineAndTint(hurt) {
    const W = R.w;
    const H = R.h;
    const buf = R.buf;
    const src = buf.slice();
    for (let j = 0; j < H; j += 1) {
      for (let i = 0; i < W; i += 1) {
        const idx = j * W + i;
        if (src[idx]) continue;
        const n = (j > 0 && src[idx - W]) || (j < H - 1 && src[idx + W]) ||
          (i > 0 && src[idx - 1]) || (i < W - 1 && src[idx + 1]);
        if (n) buf[idx] = shadePacked(n, 0.42);
      }
    }
    if (hurt) {
      for (let k = 0; k < buf.length; k += 1) {
        if (buf[k]) buf[k] = mixPacked(buf[k], 255, 70, 60, 0.55);
      }
    }
  }

  /* -------------------------------------------------------- body types */

  // Everyone has the same short, sturdy body. leg/torso/arm scale bone
  // lengths; limb, chest and hips scale thickness; belly pushes the front of
  // the tummy out.
  const BUILD = { leg: 0.8, torso: 0.88, arm: 0.84, limb: 1.36, chest: 1.46, hips: 1.36, belly: 0.1, shoulder: 0 };
  let bodyCache = null;

  function bodyFor() {
    if (bodyCache) return bodyCache;
    const b = BUILD;
    const thigh = 3.85 * b.leg;
    const shin = 3.45 * b.leg;
    const B = {
      thigh,
      shin,
      ankleH: 0.75,
      hipH: thigh + shin + 0.75,
      torso: 4.4 * b.torso,
      neck: 0.8,
      upperArm: 3.2 * b.arm,
      forearm: 2.9 * b.arm,
      rThigh: 1.25 * b.limb,
      rShin: 1.04 * b.limb,
      rUpper: 0.86 * b.limb,
      rFore: 0.8 * b.limb,
      rSleeve: 1.05 * b.limb + 0.05,
      rHips: 1.75 * b.hips,
      rChest: 1.9 * b.chest,
      rShoe: 1.12,
      rNeck: 0.62 + 0.2 * (b.limb - 1),
      shoulder: b.shoulder,
      belly: b.belly,
    };
    B.rHand = Math.max(0.95 + 0.2 * (b.limb - 1), B.rFore + 0.14);
    // in tiles above the feet: the shoulder (for aiming punches) and the eyes
    B.shoulderTiles = (B.hipH + B.torso - 0.6) / PU;
    B.eyeTiles = (B.hipH + B.torso + B.neck + 2.6) / PU;
    B.shadow = Math.round(6.4 + 2.4 * b.hips);
    bodyCache = B;
    return B;
  }

  /* --------------------------------------------------------- palettes */

  const palCache = new Map();

  function paletteFor(lk) {
    const L = window.CharacterLook;
    const key = L.key(lk);
    const hit = palCache.get(key);
    if (hit) return hit;
    // dragging a colour bar makes a new palette per step; keep the cache small
    if (palCache.size > 120) palCache.clear();
    const c = L.colors(lk);
    const near = {};
    const far = {};
    const def = (name, hex, k) => {
      near[name] = packHex(hex, k);
      far[name] = packHex(hex, (k == null ? 1 : k) * FAR);
    };
    def("skin", c.skin);
    def("skinShade", c.skinShade);
    def("hair", c.hair);
    def("hairHi", mixHex(c.hair, "#ffffff", 0.22));
    def("hairDark", c.hair, 0.74);
    def("eye", c.eye);
    def("top", c.top);
    def("topShade", c.top, 0.82);
    def("cuff", c.top, 0.7);
    def("inner", luma(c.top) > 0.72 ? "#3a3d46" : "#ece8e0");
    def("bottom", c.bottom);
    def("bottomShade", c.bottom, 0.78);
    def("shoe", lk.shoes === "barefoot" ? c.skin : c.shoe);
    def("sole", lk.shoes === "barefoot" ? c.skinShade : lk.shoes === "boots" ? "#2a1d14" : luma(c.shoe) > 0.7 ? "#8d8a84" : "#ebe7de");
    def("freckle", mixHex(c.skinShade, "#7a3e22", 0.42));
    def("blush", mixHex(c.skin, "#ff6b78", 0.42));
    def("stubble", mixHex(c.skinShade, c.hair, 0.5));
    def("brass", "#e1b24c");
    const pal = { near, far };
    palCache.set(key, pal);
    return pal;
  }

  /* ------------------------------------------------------------- heads */

  // Each hair style is a whole head in side profile facing right, on a 12×12
  // frame. The face's own top-left is at frame (3, 3): the ear at (5, 5), the
  // eye at (7, 5), the nose at (9, 6). The neck meets the head at (5.5, 8),
  // which is also where the head turns.
  // S skin, k skin shade, E eye, H hair, h hair highlight, d dark hair.
  const HF = 12;
  const PIV_X = 5.5;
  const PIV_Y = 8;
  const EYE = [7, 5];

  const HEADS = {
    bald: [3,
      "....SSSS....",
      "...kSSSSS...",
      "...kSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    short: [3,
      "....HhhH....",
      "...HHHHHH...",
      "...HHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    fade: [1,
      "....hHHh....",
      "...HHhhHH...",
      "...HHHHHHH..",
      "...dHHSSS...",
      "...kdkSES...",
      "...kSSSSSS..",
      "....SSSSS..."],
    pompadour: [0,
      "......HHH...",
      "....HHhhHH..",
      "...HHhHHHHH.",
      "...dHHHHHH..",
      "...dHSSSS...",
      "...dSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    flow: [2,
      "....HHHH....",
      "..HHhhhHH...",
      ".HHHHHHSS...",
      ".HHHHkSES...",
      "..HHHSSSSS..",
      "..dHHSSSS...",
      ".hd.d......."],
    manbun: [0,
      "..dHd.......",
      "..HhHH......",
      "...HHHHH....",
      "...HHhhhH...",
      "...dHHSSS...",
      "...dkkSES...",
      "...kSSSSSS..",
      "....SSSSS..."],
    twists: [0,
      "...H.H.H....",
      "...HdHdHd...",
      "...HhHhHH...",
      "...HHHHHH...",
      "...dHHSSS...",
      "...dSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    messy: [1,
      "...H.H.H....",
      "..HHhHHhH...",
      "..HhHHhHHH..",
      "...HHHHHHH..",
      "..HHHkSES...",
      "...HHSSSSS..",
      "...dHSSSS..."],
    sideswept: [2,
      "....HHHH....",
      "...HhhhHH...",
      "...HHHHHHH..",
      "...HHkSEH...",
      "...HHSSSSS..",
      "....HSSSS..."],
    slick: [2,
      "....dHHH....",
      "..dHHhhhH...",
      ".dHHHHHSS...",
      "..dHHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    buzz: [3,
      "....dHHd....",
      "...dHSSSS...",
      "...dSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    flattop: [0,
      "...HHHHHH...",
      "...HhhhhH...",
      "...HHHHHH...",
      "...HHHHHH...",
      "...kSSSSS...",
      "...kSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    spiky: [0,
      "....H..H....",
      "...HH.HH.H..",
      "...HHhHHhH..",
      "..HHHhhHHHH.",
      "...HHHHHHH..",
      "...HHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    quiff: [2,
      "....HHHH....",
      "...HhhhhHH..",
      "...HHHHHHHH.",
      "...HHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    undercut: [1,
      ".....HHH....",
      "...HHhhhHH..",
      "..HHHHHHHHH.",
      "...kSSSSSHH.",
      "...kSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    mohawk: [0,
      "......HH....",
      ".....HhH....",
      "....HhhHH...",
      "....HhhH....",
      "...kSSSSS...",
      "...kSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    curly: [1,
      "....H.HH....",
      "...HhHhHH...",
      "..HhHHHhHH..",
      "..HHhHHHHH..",
      "..HhHkSES...",
      "..HHHSSSSS..",
      "...HhSSSS...",
      "...H.H......"],
    shaggy: [2,
      "...HHHHH....",
      "..HHhhhhHH..",
      "..HHHHHHHH..",
      "..HHHHSES...",
      "..HhHHSSSS..",
      "..HHdHSSS...",
      "..H.Hd......"],
    bob: [2,
      "....HHHH....",
      "...HhhhHH...",
      "..HHHHHHHH..",
      "..HHHHSES...",
      "..HHHSSSSS..",
      "..HHHSSSS...",
      "..dHHd......"],
    long: [2,
      "....HHHH....",
      "...HhhhHH...",
      "..HHHHHHH...",
      "..HHHHSES...",
      "..HHHSSSSS..",
      "..HHHSSSS...",
      "..HHH......."],
    ponytail: [3,
      "....HhhH....",
      "..HHHHHHH...",
      "..dHHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    braid: [2,
      "....HHHH....",
      "...HhhhHH...",
      "..HHHHHHH...",
      "..HHHkSES...",
      "..dHHSSSSS..",
      "...dHSSSS..."],
    pigtails: [2,
      "....HHHH....",
      "...HhhhHH...",
      "..HHHHHHHH..",
      "..HHHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    bun: [0,
      "..dHHd......",
      "..HhhH......",
      "..dHHHH.....",
      "...HHhhH....",
      "...HHHHHH...",
      "...HHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    spacebuns: [0,
      "..dHd.dHd...",
      "..HhH.HhH...",
      "..dHHHHHd...",
      "...HHhhHH...",
      "...HHHHHH...",
      "...HHkSES...",
      "...HHSSSSS..",
      "....HSSSS..."],
    topknot: [0,
      "....dHd.....",
      "....HhH.....",
      "....dHHd....",
      "...dHhhHd...",
      "...dHSSSS...",
      "...dSkSES...",
      "...SSSSSSS..",
      "....SSSSS..."],
    locs: [2,
      "....HHHH....",
      "...HhHhHH...",
      "..HHHHHHH...",
      "..HHHkSES...",
      "..HHHSSSSS..",
      "...HHSSSS..."],
    afro: [0,
      "...dHHHHd...",
      "..HHhhHHHH..",
      ".HHhhHHHHHH.",
      ".HHHHHHHhHH.",
      ".HhHHHHHHH..",
      ".HHHHkSES...",
      "..HHHSSSSS..",
      "..dHHSSSS...",
      "...dd......."],
  };

  const FACE_CELLS = {
    freckles: [[6, 6, "freckle"], [8, 6, "freckle"]],
    blush: [[7, 6, "blush"]],
    stubble: [[5, 6, "stubble"], [5, 7, "stubble"], [6, 7, "stubble"], [7, 7, "stubble"], [8, 7, "stubble"]],
    mustache: [[8, 7, "hair"], [9, 7, "hair"]],
    beard: [
      [5, 6, "hair"], [5, 7, "hair"], [6, 7, "hair"], [7, 7, "hair"], [8, 7, "hair"], [9, 7, "hair"],
      [5, 8, "hair"], [6, 8, "hair"], [7, 8, "hair"], [8, 8, "hairDark"], [6, 9, "hairDark"], [7, 9, "hairDark"],
    ],
  };

  // palette → (look → head); a WeakMap so dropped palettes take their heads
  const headCache = new WeakMap();

  function headFor(lk, pal, eyesShut) {
    const key = `${lk.hair}|${lk.face}|${eyesShut ? 1 : 0}`;
    let byPal = headCache.get(pal);
    if (!byPal) {
      byPal = new Map();
      headCache.set(pal, byPal);
    }
    const hit = byPal.get(key);
    if (hit) return hit;
    const C = pal.near;
    const buf = new Uint32Array(HF * HF);
    const style = HEADS[lk.hair] || HEADS.short;
    const top = style[0];
    for (let r = 1; r < style.length; r += 1) {
      const row = style[r];
      const j = top + r - 1;
      for (let i = 0; i < HF && i < row.length; i += 1) {
        const ch = row[i];
        let col = 0;
        if (ch === "S") col = C.skin;
        else if (ch === "k") col = C.skinShade;
        else if (ch === "E") col = eyesShut ? C.skinShade : C.eye;
        else if (ch === "H") col = C.hair;
        else if (ch === "h") col = C.hairHi;
        else if (ch === "d") col = C.hairDark;
        if (col) buf[j * HF + i] = col;
      }
    }
    const isSkin = (c) => c === C.skin || c === C.skinShade;
    for (const [i, j, name] of FACE_CELLS[lk.face] || []) {
      const at = j * HF + i;
      // freckles, blush and stubble only go on bare skin; whiskers go anywhere
      if (name !== "hair" && name !== "hairDark" && !isSkin(buf[at])) continue;
      if (at === EYE[1] * HF + EYE[0]) continue;
      buf[at] = C[name];
    }
    const head = { buf };
    byPal.set(key, head);
    return head;
  }

  // A point given in head-frame coordinates, in skeleton cells
  function headPoint(S, fx, fy) {
    const a = rad(S.headRot);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const u = fx - PIV_X;
    const v = fy - PIV_Y;
    return [S.head[0] + u * c - v * s, S.head[1] + u * s + v * c];
  }

  // The head is turned as a whole (nearest cell), then the eye is put back
  // where it belongs so it never drops out at an odd angle
  function drawHead(S, H) {
    const px = R.ox + S.head[0];
    const py = R.gy + S.head[1];
    const a = rad(S.headRot);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const reach = 10;
    for (let j = Math.floor(py - reach); j <= Math.ceil(py + reach); j += 1) {
      if (j < 0 || j >= R.h) continue;
      for (let i = Math.floor(px - reach); i <= Math.ceil(px + reach); i += 1) {
        if (i < 0 || i >= R.w) continue;
        const u = i + 0.5 - px;
        const v = j + 0.5 - py;
        const fx = Math.floor(u * c + v * s + PIV_X);
        const fy = Math.floor(-u * s + v * c + PIV_Y);
        if (fx < 0 || fy < 0 || fx >= HF || fy >= HF) continue;
        const col = H.buf[fy * HF + fx];
        if (col) R.buf[j * R.w + i] = col;
      }
    }
    const e = headPoint(S, EYE[0] + 0.5, EYE[1] + 0.5);
    pset(Math.floor(R.ox + e[0]), Math.floor(R.gy + e[1]), H.buf[EYE[1] * HF + EYE[0]]);
  }

  /* --------------------------------------------------------- skeleton */

  // Joint angles, in degrees from straight down (+ toward the front).
  // Thigh/shin: the knee bends the shin back. Arm/elbow: the elbow bends the
  // forearm forward. nR stretches the near forearm a little at the end of a
  // punch. look turns the head (+ down), nod drops it forward (dozing).
  const IDLE_POSE = {
    lean: 0, nod: 0, look: 0,
    nT: 3, nB: 5, fT: -4, fB: 5,
    nA: 7, nE: 12, fA: -6, fE: 10, nR: 0,
  };
  const POSE_KEYS = Object.keys(IDLE_POSE);
  const LIMB_KEYS = ["nT", "nB", "fT", "fB", "nA", "nE", "fA", "fE", "nR"];
  const ARM_KEYS = ["nA", "nE", "nR"];
  const GROUP = {
    lean: "body", nod: "head", look: "head",
    nT: "leg", nB: "leg", fT: "leg", fB: "leg",
    nA: "arm", nE: "arm", fA: "arm", fE: "arm", nR: "arm",
  };
  // How each joint follows its target: [stiffness ω (rad/s), damping ζ].
  // Arms and the head are loose, so they overshoot and wobble a little.
  const POSTURE = { body: [15, 0.8], head: [13, 0.5], leg: [24, 0.9], arm: [14, 0.42] };
  // The wobble layer, kicked by the body's motion
  const WOBBLE = {
    lean: [11, 0.38], nod: [10, 0.3], look: [12, 0.24],
    nT: [15, 0.5], nB: [15, 0.48], fT: [15, 0.5], fB: [15, 0.48],
    nA: [11, 0.26], nE: [14, 0.26], fA: [11, 0.26], fE: [14, 0.26], nR: [20, 0.7],
  };

  // Where every joint is, in cells, with the ground at y = 0 under the hip
  function solveSkeleton(p, grounded, B) {
    const hip = [0, -B.hipH];
    const nKnee = add(hip, down(p.nT), B.thigh);
    const nAnkle = add(nKnee, down(p.nT - p.nB), B.shin);
    const fKnee = add(hip, down(p.fT), B.thigh);
    const fAnkle = add(fKnee, down(p.fT - p.fB), B.shin);
    // On the ground the body drops until the lower foot touches it, so bent
    // knees crouch and a walk bobs on its own
    const drop = grounded ? -B.ankleH - Math.max(nAnkle[1], fAnkle[1]) : 0;
    const S = { hip, nKnee, nAnkle, fKnee, fAnkle };
    for (const k of Object.keys(S)) S[k] = [S[k][0], S[k][1] + drop];
    S.lean = p.lean;
    S.up = lean([0, -1], p.lean);
    S.neck = add(S.hip, S.up, B.torso);
    const joint = add(S.neck, lean([0, 0.6 + 0.25 * B.shoulder], p.lean));
    S.nShoulder = add(joint, lean([0.3, 0], p.lean));
    S.fShoulder = add(joint, lean([0.2, 0], p.lean));
    S.nElbow = add(S.nShoulder, down(p.nA), B.upperArm);
    S.nHand = add(S.nElbow, down(p.nA + p.nE), B.forearm + p.nR);
    S.fElbow = add(S.fShoulder, down(p.fA), B.upperArm);
    S.fHand = add(S.fElbow, down(p.fA + p.fE), B.forearm);
    S.head = add(S.neck, lean([0.35 + p.nod * 0.9, -B.neck + p.nod * 0.8], p.lean));
    // the head turns on the neck to look at the mouse (+ down)
    S.headRot = p.look || 0;
    S.nShin = p.nT - p.nB;
    S.fShin = p.fT - p.fB;
    S.nA = p.nA;
    return S;
  }

  // An offset along the torso (along) and across it (side, + toward the front)
  function at(S, base, along, side) {
    return add(add(base, S.up, along), lean([side, 0], S.lean));
  }

  /* ------------------------------------------------------- body parts */

  // The shoe sits under the ankle and points along the foot
  function drawShoe(ankle, shinDeg, shoe, sole, B, bare) {
    const fd = down(shinDeg + 90);
    const sd = down(shinDeg);
    const ax = R.ox + ankle[0] - sd[0] * 0.3;
    const ay = R.gy + ankle[1] - sd[1] * 0.3;
    const r = bare ? B.rShoe * 0.8 : B.rShoe;
    const toe = 1.5;
    capsule(ax - fd[0] * 0.2, ay - fd[1] * 0.2, ax + fd[0] * toe, ay + fd[1] * toe, r, shoe);
    // the sole: the shoe's cells along its underside
    capsule(ax + sd[0] * (r * 0.95) - fd[0] * 0.4, ay + sd[1] * (r * 0.95) - fd[1] * 0.4,
      ax + sd[0] * (r * 0.95) + fd[0] * (toe + 0.4), ay + sd[1] * (r * 0.95) + fd[1] * (toe + 0.4), 0.5, sole, shoe);
  }

  // What the near arm's rim turns each colour it crosses into, so the arm
  // doesn't melt into the body
  function armRim(c) {
    return shadePacked(c, 0.6);
  }

  function drawArm(S, side, C, lk, B, far) {
    const sh = S[side + "Shoulder"];
    const el = S[side + "Elbow"];
    const ha = S[side + "Hand"];
    const top = lk.top;
    const longSleeve = top === "long" || top === "hoodie" || top === "jacket";
    if (!far) {
      const from = mix(sh, el, 0.3);
      limb(from, el, B.rSleeve + 0.55, 0, armRim);
      limb(el, ha, (longSleeve ? B.rSleeve : B.rFore) + 0.55, 0, armRim);
    }
    limb(sh, el, B.rUpper, C.skin);
    limb(el, ha, B.rFore, C.skin);
    limb(ha, ha, B.rHand, C.skin);
    const sleeve = far ? B.rSleeve - 0.15 : B.rSleeve;
    if (top === "tee") {
      limb(sh, mix(sh, el, 0.62), sleeve, C.top);
    } else if (longSleeve) {
      const cuff = mix(el, ha, 0.74);
      limb(sh, el, sleeve, C.top);
      limb(el, cuff, sleeve - 0.1, C.top);
      limb(mix(el, ha, 0.62), cuff, sleeve - 0.04, C.cuff);
    }
  }

  function drawLeg(S, side, C, lk, B) {
    const knee = S[side + "Knee"];
    const ankle = S[side + "Ankle"];
    const shinDeg = S[side + "Shin"];
    const covered = lk.bottom === "pants" || lk.bottom === "overalls";
    // the lower leg stops short of the ankle, so the hem sits inside the shoe
    // instead of hanging past it
    const sd = down(shinDeg);
    const hem = [ankle[0] - sd[0] * 0.9, ankle[1] - sd[1] * 0.9];
    if (covered) {
      limb(S.hip, knee, B.rThigh, C.bottom);
      limb(knee, hem, B.rShin * 0.9, C.bottom);
    } else {
      limb(S.hip, knee, B.rThigh * 0.94, C.skin);
      limb(knee, hem, B.rShin * 0.8, C.skin);
      if (lk.bottom === "shorts") limb(S.hip, mix(S.hip, knee, 0.8), B.rThigh * 1.04, C.bottom);
    }
    if (lk.shoes === "boots") {
      limb(ankle, [ankle[0] - sd[0] * 1.9, ankle[1] - sd[1] * 1.9], B.rShin * 0.9 + 0.12, C.shoe);
    }
    drawShoe(ankle, shinDeg, C.shoe, C.sole, B, lk.shoes === "barefoot");
  }

  // A skirt: the hull of the waist and points partway down both thighs
  function drawSkirt(S, C, B) {
    const pts = [at(S, S.hip, 1.3, -B.rHips), at(S, S.hip, 1.3, B.rHips),
      at(S, S.hip, -2.6, -B.rHips - 0.4), at(S, S.hip, -2.6, B.rHips + 0.4)];
    for (const k of [S.nKnee, S.fKnee]) {
      const c = mix(S.hip, k, 0.62);
      const dx = k[0] - S.hip[0];
      const dy = k[1] - S.hip[1];
      const d = Math.hypot(dx, dy) || 1;
      const w = B.rThigh + 1.0;
      pts.push([c[0] - (dy / d) * w, c[1] + (dx / d) * w]);
      pts.push([c[0] + (dy / d) * w, c[1] - (dx / d) * w]);
    }
    fillHull(pts, C.bottom);
  }

  function drawTorso(S, C, lk, B) {
    const top = lk.top;
    // hips and seat in the bottoms, then the top over them down to the belt
    limb(at(S, S.hip, -0.3, -0.2), at(S, S.hip, 0.9, -0.1), B.rHips, C.bottom);
    // The top in profile: a fairly straight back, the chest (and any belly)
    // out at the front, narrowing to the collar
    const rc = B.rChest;
    const belly = B.belly;
    const belt = top === "hoodie" || top === "jacket" ? -0.4 : 0.25;
    fillHull([
      at(S, S.hip, belt, -B.rHips),
      at(S, S.hip, belt, B.rHips * 0.9 + belly * 0.7),
      at(S, S.hip, 2.0, -rc * 0.92),
      at(S, S.hip, 2.0, rc * 0.92 + belly * 1.25),
      at(S, S.neck, -1.5, -rc - B.shoulder * 0.2),
      at(S, S.neck, -1.9, rc * 1.04 + B.shoulder * 0.45),
      at(S, S.neck, -0.2, -rc * 0.66),
      at(S, S.neck, -0.3, rc * 0.55),
    ], C.top);
    // Each top gets shapes that show where the arm doesn't cover the body:
    // along the back, along the front, and at the neck
    if (top === "jacket") {
      // open down the front over a light shirt, with a turned-up collar and
      // a darker hem
      limb(at(S, S.hip, belt + 0.5, rc * 0.92 - 0.6), at(S, S.neck, -0.7, rc - 0.65), 0.62, C.inner, C.top);
      limb(at(S, S.hip, belt, -B.rHips), at(S, S.hip, belt, B.rHips * 0.6), 0.55, C.cuff, C.top);
      limb(at(S, S.neck, -0.6, -rc * 0.62), at(S, S.neck, 0.55, -rc * 0.4), 0.85, C.cuff);
      limb(at(S, S.neck, -0.5, rc * 0.4), at(S, S.neck, 0.2, rc * 0.28), 0.6, C.cuff);
    } else if (top === "hoodie") {
      // the hood: a big fold of cloth behind the head
      limb(at(S, S.neck, -0.6, -rc * 0.6), at(S, S.neck, 1.9, -rc * 0.62), 1.55, C.topShade);
      limb(at(S, S.neck, 0.2, -rc * 0.75), at(S, S.neck, 1.6, -rc * 0.78), 0.7, C.cuff);
      // a ribbed band at the bottom, the front pocket, the drawstrings
      limb(at(S, S.hip, belt, -B.rHips), at(S, S.hip, belt, B.rHips), 0.55, C.cuff, C.top);
      limb(at(S, S.hip, belt + 0.9, rc * 0.45), at(S, S.hip, belt + 1.6, rc * 0.5), 0.75, C.topShade, C.top);
      const d1 = at(S, S.neck, -0.9, rc * 0.82);
      const d2 = at(S, S.neck, -1.9, rc * 0.86);
      pset(Math.floor(R.ox + d1[0]), Math.floor(R.gy + d1[1]), C.inner);
      pset(Math.floor(R.ox + d2[0]), Math.floor(R.gy + d2[1]), C.inner);
    } else if (top === "long") {
      // a crew neck
      limb(at(S, S.neck, -0.35, -rc * 0.55), at(S, S.neck, -0.35, rc * 0.45), 0.5, C.cuff, C.top);
    } else if (top === "tank") {
      // a low neck at the front
      limb(at(S, S.neck, -0.3, rc * 0.2), at(S, S.neck, -0.6, rc * 0.65), 0.7, C.skin, C.top);
    }
    if (lk.bottom === "overalls") {
      limb(at(S, S.hip, 1.4, rc * 0.4), at(S, S.neck, -2.1, rc * 0.42), rc * 0.6, C.bottom, C.top);
      const b = at(S, S.neck, -2.1, rc * 0.7);
      pset(Math.floor(R.ox + b[0]), Math.floor(R.gy + b[1]), C.brass);
    }
    // the neck, up to the chin
    limb(at(S, S.neck, -0.4, -0.1), [S.head[0] - 0.3, S.head[1] - 0.3], B.rNeck, C.skinShade);
  }

  /* ----------------------------------------------------------- strands */

  // Long hair, ponytails, braids, pigtails and locs: chains of points with
  // gravity, simulated in world tiles so they trail behind as the body moves.
  // at: where it hangs from, in head-frame cells. front: drawn in front of
  // the body (the near pigtail). alt: a second colour, every other link
  // (braids, locs). tie / tieEnd: a band at the top / bottom, in the top's
  // colour.
  const HAIR_STRANDS = {
    long: [{ id: "long", at: [3.4, 7.6], n: 4, seg: 1.5, r0: 1.7, r1: 1.1, color: "hair", stiff: 0.3, rest: [-0.25, 1], maxFwd: 1.2 }],
    ponytail: [{ id: "pony", at: [2.0, 4.6], n: 4, seg: 1.35, r0: 1.25, r1: 0.7, color: "hair", stiff: 0.32, rest: [-0.7, 1], maxFwd: 0.6, tie: "top" }],
    braid: [{ id: "braid", at: [3.0, 7.4], n: 5, seg: 1.3, r0: 1.0, r1: 0.75, color: "hair", alt: "hairDark", stiff: 0.3, rest: [-0.2, 1], maxFwd: 0.8, tieEnd: "top" }],
    pigtails: [
      { id: "pigFar", at: [2.6, 6.0], n: 3, seg: 1.4, r0: 1.1, r1: 0.8, color: "hairDark", stiff: 0.35, rest: [-0.35, 1], maxFwd: 0.8, tie: "top" },
      { id: "pigNear", at: [4.3, 6.9], n: 3, seg: 1.4, r0: 1.1, r1: 0.8, color: "hair", stiff: 0.35, rest: [-0.15, 1], maxFwd: 2.2, tie: "top", front: true },
    ],
    locs: [
      { id: "loc1", at: [2.5, 5.0], n: 3, seg: 1.4, r0: 0.62, r1: 0.55, color: "hairDark", stiff: 0.25, rest: [-0.5, 1], maxFwd: 0.6 },
      { id: "loc2", at: [3.1, 6.6], n: 3, seg: 1.45, r0: 0.62, r1: 0.55, color: "hair", alt: "hairDark", stiff: 0.25, rest: [-0.3, 1], maxFwd: 0.8 },
      { id: "loc3", at: [3.9, 7.6], n: 2, seg: 1.4, r0: 0.62, r1: 0.55, color: "hairHi", stiff: 0.25, rest: [-0.15, 1], maxFwd: 1.2 },
    ],
  };

  // Gear can hang a strand too (the cape: a wide one from the back of the
  // shoulders, so it trails behind and swings like the hair). Its strands
  // come first, then the hair's.
  function strandSpecs(lk, wear) {
    const hair = HAIR_STRANDS[lk.hair] || [];
    const gear = [];
    for (const id of wear || []) {
      const def = GEAR[id];
      if (def && def.strandSpec) gear.push(def.strandSpec);
    }
    return gear.length ? gear.concat(hair) : hair;
  }

  function strandAnchor(spec, S) {
    if (spec.body) return at(S, S.neck, spec.body[0], spec.body[1]);
    return headPoint(S, spec.at[0], spec.at[1]);
  }

  // turn: how far the body is turned, in radians clockwise on screen (a
  // flip; 0 or left out when upright). The "stay behind the back"
  // limit then turns with the body, so the cape stays on its back instead
  // of being pushed through it. Its hang still follows gravity.
  function stepStrand(st, spec, anchor, dt, fs, floor, now, turn) {
    const seg = spec.seg / PU;
    const n = spec.n;
    const rl = Math.hypot(spec.rest[0], spec.rest[1]) || 1;
    const rx = (spec.rest[0] / rl) * fs;
    const ry = spec.rest[1] / rl;
    // the way the body faces, on screen
    const fwdX = turn ? fs * Math.cos(turn) : fs;
    const fwdY = turn ? fs * Math.sin(turn) : 0;
    const jump = st.last ? Math.hypot(anchor[0] - st.last[0], anchor[1] - st.last[1]) : Infinity;
    if (!st.pts || jump > 1.5) {
      st.pts = [];
      st.prev = [];
      for (let i = 0; i <= n; i += 1) {
        const p = [anchor[0] + rx * seg * i, anchor[1] + ry * seg * i];
        st.pts.push(p);
        st.prev.push(p.slice());
      }
      st.last = anchor.slice();
      return;
    }
    if (dt <= 0) return;
    const from = st.last;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    const pts = st.pts;
    const prev = st.prev;
    const damp = spec.damp || 0.992;
    const pull = (spec.stiff || 0.2) * h * 12;
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      const ax = from[0] + (anchor[0] - from[0]) * t;
      const ay = from[1] + (anchor[1] - from[1]) * t;
      for (let i = 1; i <= n; i += 1) {
        const p = pts[i];
        const q = prev[i];
        const vx = (p[0] - q[0]) * damp;
        const vy = (p[1] - q[1]) * damp;
        q[0] = p[0];
        q[1] = p[1];
        const breeze = Math.sin(now / 1300 + i * 0.9) * 1.1;
        p[0] += vx + breeze * h * h;
        p[1] += vy + 28 * h * h;
      }
      pts[0][0] = ax;
      pts[0][1] = ay;
      prev[0][0] = ax;
      prev[0][1] = ay;
      const lim = ax + (fs * (spec.maxFwd || 0)) / PU;
      for (let i = 1; i <= n; i += 1) {
        const a = pts[i - 1];
        const p = pts[i];
        // keep a little of its shape, then keep each link its length
        p[0] += (a[0] + rx * seg - p[0]) * pull;
        p[1] += (a[1] + ry * seg - p[1]) * pull;
        const dx = p[0] - a[0];
        const dy = p[1] - a[1];
        const d = Math.hypot(dx, dy) || 1e-6;
        p[0] = a[0] + (dx / d) * seg;
        p[1] = a[1] + (dy / d) * seg;
        // stay out of the face / behind the back, and above the ground
        if (spec.maxFwd != null) {
          if (turn) {
            const over = (p[0] - ax) * fwdX + (p[1] - ay) * fwdY - (spec.maxFwd || 0) / PU;
            if (over > 0) {
              p[0] -= fwdX * over;
              p[1] -= fwdY * over;
            }
          } else if ((p[0] - lim) * fs > 0) {
            p[0] = lim;
          }
        }
        if (floor) floor(p);
      }
    }
    st.last = anchor.slice();
  }

  // Step every strand for this look (and any worn gear's) and return them
  // in skeleton cells
  function updateStrands(owner, lk, S, B, dt, now, fs, toWorld, toCell, floor, wear, turn) {
    const specs = strandSpecs(lk, wear);
    const key = specs.map((s) => s.id).join(",");
    if (key !== owner.strandKey) {
      owner.strands = {};
      owner.strandKey = key;
    }
    const out = [];
    for (const spec of specs) {
      const st = owner.strands[spec.id] || (owner.strands[spec.id] = {});
      stepStrand(st, spec, toWorld(strandAnchor(spec, S)), dt, fs, floor, now, turn);
      out.push({ spec, cells: st.pts.map(toCell) });
    }
    return out;
  }

  function drawStrand(sd, C) {
    const cells = sd.cells;
    const sp = sd.spec;
    for (let i = 0; i < cells.length - 1; i += 1) {
      const r = lerp(sp.r0, sp.r1, cells.length > 2 ? i / (cells.length - 2) : 0);
      limb(cells[i], cells[i + 1], r, C[sp.alt && i % 2 ? sp.alt : sp.color]);
    }
    if (sp.tie) limb(cells[0], cells[0], 0.8, C[sp.tie]);
    if (sp.tieEnd) limb(cells[cells.length - 1], cells[cells.length - 1], 0.75, C[sp.tieEnd]);
  }

  /* ---------------------------------------------------------- painting */

  // Joints land on cell centres before painting, so a limb keeps the same
  // shape from frame to frame instead of shimmering as it moves
  function snapPoint(p) {
    return [Math.round(R.ox + p[0] - 0.5) + 0.5 - R.ox, Math.round(R.gy + p[1] - 0.5) + 0.5 - R.gy];
  }

  function snapSkeleton(S) {
    const out = {};
    for (const k of Object.keys(S)) {
      const v = S[k];
      out[k] = Array.isArray(v) && k !== "up" ? snapPoint(v) : v;
    }
    return out;
  }

  // wall: where the wall is while sliding down one (see gearContext), or null
  function paintFigure(S0, lk, pal, B, strands0, H, hurt, tool, wear, wall) {
    const S = snapSkeleton(S0);
    const strands = strands0.map((sd) => ({ spec: sd.spec, cells: sd.cells.map(snapPoint) }));
    const N = pal.near;
    const F = pal.far;
    const gear = gearList(tool, wear);
    const layer = (name) => drawGearLayer(gear, name === "hand" && wall && digs(tool) ? "dig" : name, S, B, N, F, strands, wall);
    layer("back");
    drawArm(S, "f", F, lk, B, true);
    drawLeg(S, "f", F, lk, B);
    for (const sd of strands) if (!sd.spec.front && !sd.spec.gear) drawStrand(sd, N);
    drawLeg(S, "n", N, lk, B);
    if (lk.bottom === "skirt") drawSkirt(S, N, B);
    drawTorso(S, N, lk, B);
    layer("chest");
    // An arm raised high goes up past the head rather than across the face,
    // except sliding down a wall: that arm stays in front, as it is when
    // walking
    if (S.nA > 135 && !wall) {
      drawArm(S, "n", N, lk, B, false);
      layer("hand");
      drawHead(S, H);
      layer("head");
      for (const sd of strands) if (sd.spec.front) drawStrand(sd, N);
    } else {
      drawHead(S, H);
      layer("head");
      for (const sd of strands) if (sd.spec.front) drawStrand(sd, N);
      drawArm(S, "n", N, lk, B, false);
      layer("hand");
    }
    outlineAndTint(hurt);
  }

  /* -------------------------------------------------------------- gear */

  // Things the player holds or wears draw themselves. Each item registers
  // from its own folder, items/<id>/figure.js:
  //
  //   PixelFigure.gear("cape", {
  //     strand: { body: [-0.9, -2.3], n: 4, seg: 2, r0: 1.35, r1: 2.05, ... },
  //                       // optional: a chain that swings, like long hair
  //                       // (fields as in HAIR_STRANDS; body: where it hangs
  //                       // from, as at() takes it from the neck)
  //     pose(T, body, info) { ... },  // optional: change the pose the body
  //                                   // heads for (T: joint angles, see targetPose)
  //     back(g) { ... },   // drawn behind the whole body
  //     chest(g) { ... },  // over the torso, under the near arm and the head
  //     hand(g) { ... },   // in the near (punching) hand, over that arm
  //     dig(g) { ... },    // optional, for a held tool: drawn instead of
  //                        // hand() while sliding down a wall, dug into it
  //                        // (g.wall says where the wall is)
  //     offHand: true,     // optional: it uses the other (far) hand too, so
  //                        // sliding down a wall leaves that hand where
  //                        // pose() puts it instead of on the wall
  //     head(g) { ... },   // over the head
  //   });
  //
  // A held tool and everything worn are drawn, worn things first. `g` has the
  // skeleton and the drawing helpers, all in skeleton cells (16 per tile):
  // x is toward the way the body faces (it's drawn facing right and flipped
  // to face left), y is down, (0, 0) is the hip's column on the ground line.
  const GEAR = {};
  const gearColors = new Map();

  function gear(id, def) {
    const entry = Object.assign({}, def);
    if (def.strand) entry.strandSpec = Object.assign({ id: "gear:" + id }, def.strand, { gear: id });
    GEAR[id] = entry;
  }

  // Where the wall is while the body slides down one, in skeleton cells (the
  // body's side touches it), or null: for gear that digs in
  function wallFor(body, facing) {
    if (!body.wallSlide || body.onGround) return null;
    const dir = body.wallSlide * facing > 0 ? 1 : -1;
    const x = (dir * ((body.width || 0.82) / 2)) * PU;
    return {
      dir,
      x,
      reach(p, d) {
        const along = d[0] * dir;
        return along > 1e-6 ? (x - p[0]) / d[0] : Infinity;
      },
    };
  }

  // Sliding down a wall: the player's box is wider than the body drawn in
  // it, so slide the drawn body over until its nearest part (back or chest,
  // head, knees, feet; not the arms) touches the wall's face, then put the
  // free hand flat on the wall, just below the other hand (or as high as the
  // arm reaches); barehanded, the front hand goes on the wall too. The elbow
  // follows from where the hand is. handOnWall is false when held gear uses
  // that hand itself (offHand, like the sword's shield).
  function pressToWall(S, B, wall, handOnWall, bare) {
    const dir = wall.dir;
    const sole = B.rShoe + 0.5;
    const parts = [
      [S.hip, B.rHips], [S.neck, B.rChest], [mix(S.hip, S.neck, 0.5), B.rChest],
      // the head as it sits untilted, so looking up or down at the mouse
      // doesn't push the body off the wall
      [headPoint(Object.assign({}, S, { headRot: 0 }), HF / 2, HF / 2), 5],
      [S.nKnee, B.rThigh], [S.fKnee, B.rThigh],
      [S.nAnkle, sole], [S.fAnkle, sole],
      [add(S.nAnkle, down(S.nShin + 90), 1.5), sole], [add(S.fAnkle, down(S.fShin + 90), 1.5), sole],
    ];
    let reach = -Infinity;
    for (const [p, r] of parts) reach = Math.max(reach, p[0] * dir + r);
    const dx = (wall.x * dir - reach) * dir;
    for (const key of Object.keys(S)) {
      const v = S[key];
      if (Array.isArray(v) && key !== "up") S[key] = [v[0] + dx, v[1]];
    }
    // facing the wall, both feet touch it too
    if (dir > 0) {
      footToWall(S, "n", B, wall.x, sole);
      footToWall(S, "f", B, wall.x, sole);
    }
    // barehanded, the front hand is on the wall too, as high as it reaches
    if (bare) reachWall(S, "n", B.upperArm, B.forearm, wall.x - dir * B.rHand, -Infinity, dir);
    // the free (far) hand on the wall's face, just below the front hand
    if (handOnWall) reachWall(S, "f", B.upperArm, B.forearm, wall.x - dir * B.rHand, S.nHand[1] + 2.5, dir);
  }

  // Swing one foot (side "n" or "f") at the knee until the toe of its shoe
  // touches a wall in front at x, keeping the knee where it is. The shoe's
  // toe is where drawShoe paints it: out from the ankle, square to the shin.
  function footToWall(S, side, B, x, sole) {
    const knee = S[side + "Knee"];
    const toeAt = (deg) => {
      const r = rad(deg);
      return knee[0] + B.shin * Math.sin(r) + 1.5 * Math.cos(r) + sole;
    };
    // the toe moves steadily toward the wall as the shin swings forward,
    // up to about 66°, so find the angle that touches it
    let lo = -80;
    let hi = 66;
    if (toeAt(hi) <= x) {
      lo = hi;
    } else if (toeAt(lo) < x) {
      for (let i = 0; i < 24; i += 1) {
        const mid = (lo + hi) / 2;
        if (toeAt(mid) < x) lo = mid;
        else hi = mid;
      }
    }
    S[side + "Shin"] = lo;
    S[side + "Ankle"] = add(knee, down(lo), B.shin);
  }

  // Put one hand (side "n" or "f") on the wall at x, at height y, or as high
  // as the arm reaches if y is higher than that, with the elbow bent down,
  // away from the wall
  function reachWall(S, side, l1, l2, x, y, dir) {
    const sh = S[side + "Shoulder"];
    const across = Math.abs(x - sh[0]);
    const highest = sh[1] - Math.sqrt(Math.max(0, ((l1 + l2) * 0.97) ** 2 - across * across));
    let tx = x - sh[0];
    let ty = Math.max(y, highest) - sh[1];
    let d = Math.hypot(tx, ty) || 1e-6;
    const max = (l1 + l2) * 0.999;
    if (d > max) {
      tx *= max / d;
      ty *= max / d;
      d = max;
    }
    const a = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
    const base = Math.atan2(ty, tx);
    const turn = dir > 0 ? a : -a;
    S[side + "Elbow"] = [sh[0] + Math.cos(base + turn) * l1, sh[1] + Math.sin(base + turn) * l1];
    S[side + "Hand"] = [sh[0] + tx, sh[1] + ty];
  }

  // Whether a held tool digs into walls while sliding down them
  function digs(tool) {
    return Boolean(tool && GEAR[tool] && GEAR[tool].dig);
  }

  // The held tool and the worn things that draw themselves, worn first
  function gearList(tool, wear) {
    const list = [];
    for (const id of wear || []) if (GEAR[id]) list.push(GEAR[id]);
    if (tool && GEAR[tool] && !list.includes(GEAR[tool])) list.push(GEAR[tool]);
    return list;
  }

  // "#rrggbb", optionally shaded by k, as a colour the painter takes
  function gearColor(hex, k) {
    const key = hex + "|" + (k == null ? 1 : k);
    let c = gearColors.get(key);
    if (c == null) {
      c = packHex(hex, k);
      gearColors.set(key, c);
    }
    return c;
  }

  function drawGearLayer(list, name, S, B, N, F, strands, wall) {
    for (const def of list) {
      if (!def[name]) continue;
      const sd = def.strandSpec ? strands.find((s) => s.spec === def.strandSpec) : null;
      def[name](gearContext(S, B, N, F, sd, wall));
    }
  }

  function gearContext(S, B, N, F, sd, wall) {
    return {
      // sliding down a wall: dir is +1 if the wall is in front of the body,
      // -1 behind; x is its face, in cells. reach(p, d) is how far from p
      // along direction d you can go before going into the wall (Infinity
      // if d points away), so a tool can stop where it goes in.
      wall: wall || null,
      // the skeleton: hip, neck, head, nElbow, nHand (the punching arm),
      // fElbow, fHand (the far arm), lean (degrees), up (along the torso)...
      S,
      // body sizes: rHand, rChest, rNeck, ...
      B,
      // the look's colours (skin, hair, top, brass, ...), near and far side
      near: N,
      far: F,
      // this gear's strand, if it has one: its points, and its spec
      strand: sd ? sd.cells : null,
      strandSpec: sd ? sd.spec : null,
      color: gearColor,
      // a thick line from a to b, radius r (a == b paints a dot of radius r);
      // with onlyOver, it only paints over cells that are that colour
      limb,
      // fill the convex hull of some points
      hull: fillHull,
      // one cell
      dot(p, col) {
        pset(Math.floor(R.ox + p[0]), Math.floor(R.gy + p[1]), col);
      },
      // a point along the torso (along) and across it (side, + toward the front)
      at: (base, along, side) => at(S, base, along, side),
      // a point given in the head's own 12 × 12 frame
      headPoint: (fx, fy) => headPoint(S, fx, fy),
      add,
      lean,
      lerp,
      // the near forearm: the hand, and unit vectors along the forearm and
      // square to it (where a held handle points)
      forearm() {
        const el = S.nElbow;
        const ha = S.nHand;
        const fx = ha[0] - el[0];
        const fy = ha[1] - el[1];
        const fl = Math.hypot(fx, fy) || 1;
        const along = [fx / fl, fy / fl];
        return { hand: ha, elbow: el, along, across: [along[1], -along[0]] };
      },
    };
  }

  /* ------------------------------------------------------------ motion */

  // The poses a flip goes through (joint angles as in IDLE_POSE). A front
  // flip tucks: knees to the chest, hands at the shins. A back flip is laid
  // out: the back arched, shoulders tipped back and legs swept behind the
  // hips, toes pointed and together, arms reaching back past the head.
  const FLIP_TUCK = { lean: 18, nT: 118, nB: 132, fT: 106, fB: 126, nA: 42, nE: 72, fA: 30, fE: 78 };
  const FLIP_LAYOUT = { lean: -28, nT: -24, nB: 10, fT: -28, fB: 12, nA: 172, nE: 6, fA: 162, fE: 10 };
  // Both arms up, holding something over the head
  const CARRY_ARMS = { nA: 176, nE: 0, nR: 2.7, fA: 172, fE: 4 };
  // how far back behind the head the arms go on a full charge
  const THROW_WINDUP_DEG = 62;

  // Sliding down a wall, with the wall in front of the body or behind it.
  // The near (holding) arm is the same whatever's in the hand: facing the
  // wall it goes straight up in front of the head (reaching as a punch
  // straight up does); with the wall behind, it reaches back over the
  // shoulder. A held tool with dig() draws itself dug into the wall from
  // there (items/<id>/figure.js). The other hand is on the wall.
  const WALL_SLIDE_FRONT = { lean: 6, nT: 46, nB: 78, fT: 14, fB: 40, nA: 174, nE: 0, nR: 2.7, fA: 78, fE: 24 };
  const WALL_SLIDE_BACK = { lean: 4, nT: 34, nB: 56, fT: -22, fB: 44, nA: -160, nE: -4, fA: -72, fE: 16 };
  // A roll (Left Shift, world-sim.js) curls up tighter than a front flip:
  // chin down, knees right up, arms wrapped round the shins
  const ROLL_TUCK = { lean: 30, nod: 0.7, nT: 126, nB: 142, fT: 116, fB: 136, nA: 52, nE: 84, fA: 42, fE: 88 };

  // Where a flip is at (flip: { kind, spin, startedAt, ms } from
  // world-sim.js), or null when there isn't one:
  //   turn: degrees clockwise on screen; it eases in and out
  //   pose: FLIP_TUCK or FLIP_LAYOUT, and amount: how far into it (0-1),
  //         reached on the way round and let go of to land
  //   strandTurn: the turn in radians, for the cape and hair (stepStrand)
  function flipPose(flip, now) {
    if (!flip || !(flip.ms > 0)) return null;
    const t = (now - flip.startedAt) / flip.ms;
    if (t <= 0 || t >= 1) return null;
    if (flip.kind === "roll") {
      // a roll turns at a steadier speed than a flip, curls up quickly, and
      // stays down on the ground as it goes round (ground: see renderFigure)
      const turn = (flip.spin < 0 ? -1 : 1) * (0.7 * t + 0.3 * (0.5 - 0.5 * Math.cos(Math.PI * t))) * 360;
      return {
        turn,
        pose: ROLL_TUCK,
        amount: clamp01(Math.sin(Math.PI * t) * 3),
        strandTurn: rad(turn),
        ground: true,
      };
    }
    const back = flip.kind === "back";
    // the back flip eases on a sine, so its speed changes gently and it
    // floats through the top; the front flip snaps round faster
    const eased = back
      ? 0.5 - 0.5 * Math.cos(Math.PI * t)
      : t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    const turn = (flip.spin < 0 ? -1 : 1) * eased * 360;
    return {
      turn,
      pose: back ? FLIP_LAYOUT : FLIP_TUCK,
      // the back flip reaches its arch early and holds it longer
      amount: clamp01(Math.sin(Math.PI * t) * (back ? 2.4 : 1.6)),
      strandTurn: rad(turn),
    };
  }

  // Move a turned skeleton up or down so the lowest part of the body rests
  // where the feet stand, as a ball rolling along the ground would. k (0-1)
  // eases it in and out with the roll's curl, so nothing jumps at the start
  // or the end.
  function settleOnGround(S, B, k) {
    // each part as a point and how far its pixels reach past it (the shoe
    // from its ankle to its toe, the way drawShoe paints it)
    const sole = B.rShoe + 0.5;
    const parts = [
      [S.nAnkle, sole], [S.fAnkle, sole],
      [add(S.nAnkle, down(S.nShin + 90), 1.5), sole], [add(S.fAnkle, down(S.fShin + 90), 1.5), sole],
      [S.nKnee, B.rThigh], [S.fKnee, B.rThigh],
      [S.nHand, B.rHand], [S.fHand, B.rHand],
      [S.hip, B.rHips], [S.neck, B.rChest],
      [headPoint(S, HF / 2, HF / 2), 4.2],
    ];
    let bottom = -Infinity;
    for (const [p, r] of parts) bottom = Math.max(bottom, p[1] + r);
    const dy = (sole - B.ankleH - bottom) * clamp01(k);
    for (const key of Object.keys(S)) {
      const v = S[key];
      if (Array.isArray(v) && key !== "up") S[key] = [v[0], v[1] + dy];
    }
  }

  // Turn a solved skeleton by a degrees (+ clockwise while facing right)
  // round the middle of the torso. Every joint moves, and the angles the
  // painters read (lean, head, shins) turn with it, the same way lean()
  // and down() measure them.
  function turnSkeleton(S, a, B) {
    const pivot = at(S, S.hip, B.torso * 0.35, 0);
    for (const k of Object.keys(S)) {
      const v = S[k];
      if (!Array.isArray(v) || k === "up") continue;
      S[k] = add(pivot, lean([v[0] - pivot[0], v[1] - pivot[1]], a));
    }
    S.up = lean(S.up, a);
    S.lean += a;
    S.headRot += a;
    S.nShin -= a;
    S.fShin -= a;
  }

  // The pose the body is heading for this frame. limbSnap: the walk cycle
  // sets the legs and arms outright; armSnap: so does a punch for its arm.
  function targetPose(body, B, info) {
    const T = Object.assign({}, IDLE_POSE);
    const speed = Math.abs(body.vx || 0);
    const vy = body.vy || 0;
    const now = info.now;
    let limbSnap = false;

    if (body.climbing) {
      // climbing a wall: arms reach overhead in turn and knees step up
      const c = Math.sin(now / 120);
      Object.assign(T, {
        lean: -3,
        nT: 42 - 24 * c, nB: 56 - 20 * c,
        fT: 42 + 24 * c, fB: 56 + 20 * c,
        nA: 146 + 24 * c, nE: 26 - 12 * c,
        fA: 146 - 24 * c, fE: 26 + 12 * c,
      });
      limbSnap = true;
    } else if (!body.onGround && body.inWater) {
      // treading water: a slow flutter kick and sweeping arms
      const k = Math.sin(now / 140);
      const s = Math.sin(now / 320);
      Object.assign(T, {
        lean: 14, nT: 22 + 16 * k, nB: 25, fT: 22 - 16 * k, fB: 25,
        nA: 105 + 35 * s, nE: 25, fA: 95 - 35 * s, fE: 25,
      });
    } else if (!body.onGround) {
      // rising: knees tucked and arms up; falling: legs apart, arms out
      const k = clamp01((vy + 2) / 8);
      Object.assign(T, {
        lean: lerp(5, -2, k),
        nT: lerp(52, 24, k), nB: lerp(88, 32, k), fT: lerp(-6, -16, k), fB: lerp(42, 22, k),
        nA: lerp(-25, 92, k), nE: lerp(35, 22, k), fA: lerp(55, 140, k), fE: lerp(45, 30, k),
      });
    } else if (info.walking) {
      // a walk that turns into a run as the speed builds; backing away from
      // the mouse is a shorter, upright backpedal
      const run = clamp01((speed - 1.5) / 4.2) * (info.back ? 0.5 : 1);
      const A = 24 + 16 * run;
      const bend = 44 + 22 * run;
      const s = Math.sin(info.gait);
      const c = Math.cos(info.gait);
      const swing = 18 + 24 * run;
      Object.assign(T, {
        lean: info.back ? -3 - 4 * run : 3 + 9 * run,
        nT: A * s, nB: 6 + bend * Math.max(0, c),
        fT: -A * s, fB: 6 + bend * Math.max(0, -c),
        nA: -swing * s, nE: 14 + 62 * run + 16 * Math.max(0, -s),
        fA: swing * s, fE: 14 + 62 * run + 16 * Math.max(0, s),
      });
      limbSnap = true;
    } else if (info.sitting) {
      // sitting on the ground, knees up, hands on them
      Object.assign(T, {
        lean: info.sleeping ? 8 : -6, nod: info.sleeping ? 1 : 0,
        nT: 128, nB: 100, fT: 120, fB: 94,
        nA: 48, nE: 34, fA: 38, fE: 40,
      });
    } else {
      // standing: a slow sway, like breathing
      const b = Math.sin(now / 1150);
      T.nA += 2.5 * b;
      T.fA -= 2 * b;
      T.nE += 3 * b;
      T.lean += 0.8 * Math.sin(now / 1700);
    }

    // Carrying a creature overhead (world-sim.js, E): both arms straight up
    // under it, reaching as a punch straight up does. Charging a throw
    // swings them back behind the head, further the longer it's charged
    // (throwCharge 0-1), and the creature goes with them.
    if (body.carrying && !body.punching) {
      Object.assign(T, CARRY_ARMS);
      const back = THROW_WINDUP_DEG * clamp01(body.throwCharge || 0);
      T.nA += back;
      T.fA += back;
      T.lean -= back * 0.15;
    }

    // Crouching bends the knees and hips on top of whatever the legs are
    // doing, so standing still crouches low and walking becomes a crouched
    // shuffle. The body drops with the knees (solveSkeleton keeps the feet
    // on the ground).
    if (body.crouching) {
      T.lean += 26;
      T.nT += 70;
      T.nB += 124;
      T.fT += 62;
      T.fB += 116;
      T.nA += 18;
      T.nE += 22;
      T.fA += 14;
      T.fE += 22;
    }

    // Sliding down a wall: a hand drags on it, reaching forward if you face
    // the wall or back if it's behind you, knees bent and one foot braced
    // (wallSlide: the wall's side on screen, -1 or 1)
    if (body.wallSlide && !body.onGround) {
      const ahead = body.wallSlide * (body.facing < 0 ? -1 : 1) > 0;
      Object.assign(T, ahead ? WALL_SLIDE_FRONT : WALL_SLIDE_BACK);
    }

    // Mid-flip the body tucks (front flip) or lays out (back flip)
    const flip = body.flip;
    if (flip && flip.pose && flip.amount > 0) {
      for (const key of Object.keys(flip.pose)) T[key] = lerp(T[key], flip.pose[key], flip.amount);
    }

    // The punch: guard → pull back → straight out at the target → guard
    let armSnap = false;
    if (body.punching) {
      const aim = info.aim;
      const sw = body.swing || 0;
      let a;
      let e;
      if (sw < 0.3) {
        const t = sw / 0.3;
        a = lerp(aim - 60, aim - 82, t);
        e = lerp(105, 128, t);
      } else if (sw < 0.55) {
        const t = easeOut((sw - 0.3) / 0.25);
        a = lerp(aim - 82, aim, t);
        e = lerp(128, 0, t);
      } else {
        const t = (sw - 0.55) / 0.45;
        a = lerp(aim, aim - 60, t * t);
        e = lerp(0, 105, t * t);
      }
      const ext = 1 - e / 128;
      T.nA = a;
      T.nE = e;
      // a steep punch reaches further, so the fist clears the head
      T.nR = ext * ext * (1.3 + 1.4 * clamp01((aim - 130) / 40));
      if (!info.walking) {
        // the other hand stays up by the chest
        T.fA = 10;
        T.fE = 115;
      }
      // lean into it, and crouch for anything low
      T.lean += ext * Math.max(-6, Math.min(17, 8 + (90 - aim) * 0.1));
      if (body.onGround) {
        const crouch = clamp01((55 - aim) / 55) * ext;
        T.nT += 32 * crouch;
        T.nB += 66 * crouch;
        T.fT += 24 * crouch;
        T.fB += 60 * crouch;
      }
      armSnap = true;
    }

    // what's held or worn can hold the body its own way (the shield arm up)
    for (const def of gearList(body.tool, body.wear)) {
      if (def.pose) def.pose(T, body, info);
    }

    // look at the mouse (or at whatever is being punched)
    T.look = info.sleeping ? 0 : info.look;
    // sliding down a wall you face, the head only tips down a little, so it
    // doesn't nod into the wall
    if (body.wallSlide && !body.onGround && body.wallSlide * (body.facing < 0 ? -1 : 1) > 0) {
      T.look = Math.min(T.look, 6);
    }
    return { T, limbSnap, armSnap };
  }

  function kick(fig, key, dv) {
    fig.JV[key] += dv;
  }

  // The body's own motion swings the loose parts. Arms are pendulums: speeding
  // up swings them back, stopping swings them forward, a sudden stop going
  // down (landing) flings raised arms down. The head and torso lag the same
  // way, and a hard landing buckles the knees.
  function applyInertia(fig, body, facing, dt) {
    const last = fig.last;
    const now = { vx: body.vx || 0, vy: body.vy || 0, onGround: !!body.onGround, hurt: !!body.hurt, punching: !!body.punching };
    fig.last = now;
    if (!last || dt <= 0) return;
    const dvx = (now.vx - last.vx) * facing;
    const dvy = now.vy - last.vy;
    const P = fig.P;
    const J = fig.J;
    for (const s of ["n", "f"]) {
      const A = P[s + "A"] + J[s + "A"];
      const th = rad(A);
      const dA = 34 * (-dvx * Math.cos(th) + dvy * Math.sin(th));
      kick(fig, s + "A", dA);
      const thF = rad(A + P[s + "E"] + J[s + "E"]);
      kick(fig, s + "E", 22 * (-dvx * Math.cos(thF) + dvy * Math.sin(thF)) - 0.45 * dA);
    }
    kick(fig, "look", -dvy * 12 - dvx * 16);
    kick(fig, "lean", -dvy * 7 - dvx * 11);
    if (now.onGround && !last.onGround) {
      const hit = clamp(last.vy, 0, 24);
      kick(fig, "nB", hit * 58);
      kick(fig, "fB", hit * 52);
      kick(fig, "nT", hit * 26);
      kick(fig, "fT", hit * 20);
    }
    if (now.hurt && !last.hurt) {
      kick(fig, "lean", -240);
      kick(fig, "look", -300);
      kick(fig, "nA", 360);
      kick(fig, "fA", 280);
      kick(fig, "nE", 160);
      kick(fig, "nB", 140);
      kick(fig, "fB", 110);
    }
    if (now.punching && !last.punching) {
      kick(fig, "look", 50);
      kick(fig, "lean", 40);
    }
  }

  function integrate(fig, T, limbSnap, armSnap, slow, dt) {
    if (dt <= 0) return;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    const P = fig.P;
    const V = fig.V;
    const J = fig.J;
    const JV = fig.JV;
    for (const key of POSE_KEYS) {
      const snapped = (limbSnap && LIMB_KEYS.includes(key)) || (armSnap && ARM_KEYS.includes(key));
      if (snapped) {
        // set outright, but remember how fast it was going so it carries on
        // swinging when the snapping stops
        V[key] = clamp((T[key] - P[key]) / dt, -700, 700);
        P[key] = T[key];
      } else {
        const sp = slow ? [6, 1] : POSTURE[GROUP[key]];
        const w = sp[0];
        const z = sp[1];
        for (let s = 0; s < steps; s += 1) {
          V[key] += (w * w * (T[key] - P[key]) - 2 * z * w * V[key]) * h;
          P[key] += V[key] * h;
        }
      }
      const wb = WOBBLE[key];
      for (let s = 0; s < steps; s += 1) {
        JV[key] += (-wb[0] * wb[0] * J[key] - 2 * wb[1] * wb[0] * JV[key]) * h;
        J[key] += JV[key] * h;
      }
      JV[key] = clamp(JV[key], -1600, 1600);
      J[key] = clamp(J[key], -75, 75);
    }
  }

  function finalPose(fig) {
    const F = {};
    for (const key of POSE_KEYS) F[key] = fig.P[key] + fig.J[key];
    // joints that only bend one way
    F.nB = Math.max(0, F.nB);
    F.fB = Math.max(0, F.fB);
    F.nE = Math.max(-4, F.nE);
    F.fE = Math.max(-4, F.fE);
    F.nR = Math.max(0, F.nR);
    F.look = clamp(F.look, -60, 60);
    return F;
  }

  function createFigure() {
    const zero = () => Object.fromEntries(POSE_KEYS.map((k) => [k, 0]));
    return {
      P: null, V: zero(), J: zero(), JV: zero(),
      gait: 0, lastNow: 0, last: null,
      strands: {}, strandKey: "",
      S: null, foot: null, fs: 1, look: null,
    };
  }

  // Pose, simulate and paint one figure. body describes it this frame:
  //   footX, footY (tiles), vx, vy, onGround, inWater, facing, turnFrom,
  //   turnProgress, punching, swing, punchAt {x,y}, lookAt {x,y} | null,
  //   sitting, sleeping, eyesShut, hurt, tool (the item id held, e.g.
  //   "pickaxe"), wear (the item ids worn, e.g. ["cape"]), climbing,
  //   crouching, carrying (something over the head), wallSlide (-1 or 1:
  //   sliding down a wall on that side),
  //   flip (a roll or flip in progress, from flipPose)
  // Returns the canvas and how to place it (see blit).
  function renderFigure(fig, lkIn, body, now) {
    const lk = lkIn || look();
    const B = bodyFor();
    const pal = paletteFor(lk);
    const dt = fig.lastNow ? clamp((now - fig.lastNow) / 1000, 0, 0.05) : 0;
    fig.lastNow = now;
    const facing = body.facing < 0 ? -1 : 1;
    const speed = Math.abs(body.vx || 0);
    const walking = !!body.onGround && speed > 0.25;
    const back = walking && (body.vx || 0) * facing < -0.25;
    if (walking) fig.gait += (back ? -1 : 1) * dt * Math.PI * 2 * (speed / STRIDE_TILES);

    // the punch's angle, measured at the shoulder from straight down toward
    // the way the body faces
    let aim = 90;
    if (body.punching) {
      const tx = body.punchAt ? body.punchAt.x : body.footX + facing;
      const ty = body.punchAt ? body.punchAt.y : body.footY - B.shoulderTiles;
      aim = deg(Math.atan2((tx - body.footX) * facing, ty - (body.footY - B.shoulderTiles)));
      if (aim < -30) aim += 360; // straight up and a little behind stays "up"
    }
    // and where the head looks
    let lookDeg = 0;
    const target = body.punching && body.punchAt ? body.punchAt : body.lookAt;
    if (target) {
      const dx = (target.x - body.footX) * facing;
      const dy = target.y - (body.footY - B.eyeTiles);
      if (dx * dx + dy * dy > 0.05) lookDeg = clamp(deg(Math.atan2(dy, Math.max(0.2, dx))), -40, 34);
    }

    const info = { walking, back, sitting: !!body.sitting, sleeping: !!body.sleeping, gait: fig.gait, now, aim, look: lookDeg };
    const { T, limbSnap, armSnap } = targetPose(body, B, info);
    if (!fig.P) {
      fig.P = Object.assign({}, T);
      fig.last = null;
    }
    applyInertia(fig, body, facing, dt);
    integrate(fig, T, limbSnap, armSnap, info.sitting && !body.punching, dt);
    const pose = finalPose(fig);
    const S = solveSkeleton(pose, !!body.onGround, B);
    // A front or back flip turns the skeleton itself, so the body is still
    // painted cell by cell on the grid (never a rotated picture) and the
    // cape and hair hang from where the turned body really is. flip.turn is
    // clockwise on screen; the skeleton is drawn facing right, so facing
    // left turns it the other way.
    const flipping = !!(body.flip && body.flip.turn);
    if (flipping) turnSkeleton(S, body.flip.turn * facing, B);
    if (flipping && body.flip.ground) settleOnGround(S, B, body.flip.amount);
    // sliding down a wall: the body pressed right up against it, the free
    // hand flat on it
    const wall = wallFor(body, facing);
    if (wall) {
      const offHand = gearList(body.tool, body.wear).some((def) => def.offHand);
      pressToWall(S, B, wall, !offHand, !body.tool);
    }

    // Turning is an instant flip: squashing pixel art mid-turn smears it
    const sx = facing;
    const fs = facing;

    const fx = body.footX;
    const fy = body.footY;
    const toWorld = (p) => [fx + (p[0] * fs) / PU, fy + (p[1] - 1) / PU];
    const toCell = (w) => [(w[0] - fx) * PU * fs, (w[1] - fy) * PU + 1];
    // the cape and hair stay above the ground; mid-roll they drag along it,
    // so they're kept a cloth's width up, or the cloth would sink into it
    const floorY = fy - (flipping && body.flip.ground ? 2.2 / PU : 0.03);
    // and out of the wall the body is sliding down, by a cloth's width
    const wallFaceX = wall ? fx + (wall.x * fs) / PU : 0;
    const wallSide = wall ? wall.dir * fs : 0;
    const offWall = wall ? (p) => {
      const m = 2 / PU;
      if ((p[0] - wallFaceX) * wallSide > -m) p[0] = wallFaceX - wallSide * m;
    } : null;
    const onFloor = body.onGround ? (p) => { if (p[1] > floorY) p[1] = floorY; } : null;
    const floor = onFloor && offWall ? (p) => { onFloor(p); offWall(p); } : onFloor || offWall;
    const H = headFor(lk, pal, !!body.eyesShut);
    const wear = Array.isArray(body.wear) ? body.wear : [];
    const strands = updateStrands(fig, lk, S, B, dt, now, fs, toWorld, toCell, floor, wear, flipping ? body.flip.strandTurn : 0);

    // Mid-flip the head can swing below the feet, so it paints into a
    // square canvas round the hips instead, like the ragdoll's
    const T0 = flipping
      ? useTarget("flipTarget", RAG, RAG, RAG / 2, Math.round(RAG / 2 + B.hipH), fig)
      : useTarget("paintTarget", PW, PH, OX, GY, fig);
    paintFigure(S, lk, pal, B, strands, H, !!body.hurt, body.tool || null, wear, wall);
    const canvas = flush();
    fig.tool = body.tool || null;
    fig.wear = wear;
    fig.S = S;
    fig.foot = [fx, fy];
    fig.fs = fs;
    fig.look = lk;
    fig.B = B;
    fig.pal = pal;
    // oy: the canvas row the feet stand on, counted so blit lines the
    // ground line up with the feet (the upright canvas's GY row is PH - 1,
    // and its cells sit one row lower; see toCell)
    const oy = flipping ? T0.gy + 1 : PH;
    return { canvas, ox: T0.ox, oy, w: T0.w, h: T0.h, sx, shadow: B.shadow, B };
  }

  // Draw a rendered figure with its feet at (x, y) on screen, `unit` pixels
  // per cell
  function blit(ctx, out, x, y, unit) {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(Math.round(x), Math.round(y));
    ctx.scale(out.sx, 1);
    ctx.drawImage(out.canvas, -out.ox * unit, -out.oy * unit, out.w * unit, out.h * unit);
    ctx.restore();
  }

  /* ------------------------------------------------------- the player */

  const playerFigure = createFigure();

  function daylight() {
    return window.PixelStyle && window.PixelStyle.daylight ? window.PixelStyle.daylight() : 1;
  }

  // Little pixel z's rising while the player dozes at night
  function drawZs(ctx, x, y, now) {
    const cell = Math.max(2, Math.round(TILE_SIZE / 16));
    for (let k = 0; k < 3; k += 1) {
      const phase = ((now / 1700) + k / 3) % 1;
      const zx = Math.round(x + cell * 3 + phase * TILE_SIZE * 0.5 + Math.sin(phase * 6 + k) * cell);
      const zy = Math.round(y - phase * TILE_SIZE * 0.9);
      ctx.fillStyle = `rgba(230,240,255,${(1 - phase).toFixed(3)})`;
      const zc = Math.round(cell * (0.8 + phase * 0.6));
      ctx.fillRect(zx, zy, zc * 3, zc);
      ctx.fillRect(zx + zc, zy + zc, zc, zc);
      ctx.fillRect(zx, zy + zc * 2, zc * 3, zc);
    }
  }

  function drawShadow(ctx, footX, footY, width, cell) {
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.fillRect(Math.round(footX - width / 2), Math.round(footY - cell * 0.8), Math.round(width), Math.round(cell * 1.1));
  }

  function drawPlayer(ctx, player, now, motion) {
    const visual = player.visual;
    const lk = look();
    const B = bodyFor();
    const idleFor = visual.animationName === "idle" ? now - visual.animationStartedAt : 0;
    const sitting = idleFor > RESTING.sitAfter;
    const sleeping = sitting && idleFor > RESTING.sleepAfter && daylight() < 0.35;
    const blinking = (now + 1300) % 3700 < 130;
    const facing = player.facing < 0 ? -1 : 1;
    const punching = now < player.punchUntil;
    // how long this punch takes: a quick tool swings faster (world-sim.js)
    const swingMs = player.punchMs || (typeof FIST_SWING_MS === "number" ? FIST_SWING_MS : 180);
    const footX = player.x + player.width / 2;
    const footY = player.y + player.height;
    let punchAt = null;
    if (punching) {
      punchAt = {
        x: Number.isFinite(player.punchAtX) ? player.punchAtX : footX + (player.punchDirX || facing),
        y: Number.isFinite(player.punchAtY) ? player.punchAtY : footY - B.shoulderTiles + (player.punchDirY || 0),
      };
    }
    // a roll (Left Shift), or a front or back flip on an air jump (world-sim.js)
    const flip = flipPose(player.roll, now) || flipPose(player.flip, now);
    const out = renderFigure(playerFigure, lk, {
      footX,
      footY,
      vx: player.vx,
      vy: player.vy,
      onGround: player.onGround,
      inWater: player.inWater,
      climbing: !!player.climbing,
      crouching: !!player.crouching,
      wallSlide: player.wallSlide || 0,
      carrying: Boolean(player.carrying),
      throwCharge: player.throwCharge || 0,
      width: player.width,
      facing,
      turnFrom: visual.turnFromFacing,
      turnProgress: motion.turnProgress,
      punching,
      swing: punching ? clamp01(1 - (player.punchUntil - now) / swingMs) : 0,
      punchAt,
      lookAt: motion.lookAt || null,
      sitting,
      sleeping,
      eyesShut: sleeping || blinking,
      hurt: motion.hurt,
      tool: typeof heldTool === "function" ? heldTool() : null,
      wear: typeof wornItems === "function" ? wornItems() : [],
      flip,
    }, now);

    const foot = tileToScreen(footX, footY);
    const unit = TILE_SIZE / PU;
    if (player.onGround) drawShadow(ctx, foot.x, foot.y, unit * (sitting ? B.shadow + 4 : B.shadow), unit);
    blit(ctx, out, foot.x, foot.y, unit);
    if (sleeping) drawZs(ctx, foot.x, foot.y - unit * (B.hipH + 4), now);
  }

  /* ---------------------------------------------------- dead ragdolls */

  // When the player dies their body keeps falling as a ragdoll: points at
  // the joints joined by sticks, with gravity, lying where it lands on the
  // blocks, then fading out.
  const RAG_POINTS = ["hip", "neck", "head", "nKnee", "nAnkle", "fKnee", "fAnkle", "nElbow", "nHand", "fElbow", "fHand"];
  const RAG_STICKS = [
    ["hip", "neck"], ["neck", "head"],
    ["hip", "nKnee"], ["nKnee", "nAnkle"], ["hip", "fKnee"], ["fKnee", "fAnkle"],
    ["neck", "nElbow"], ["nElbow", "nHand"], ["neck", "fElbow"], ["fElbow", "fHand"],
  ];
  // Loose limits that stop it folding into a ball
  const RAG_SPREAD = [
    ["head", "hip", 0.85], ["hip", "nAnkle", 0.55], ["hip", "fAnkle", 0.55],
    ["neck", "nHand", 0.4], ["neck", "fHand", 0.4], ["nKnee", "fKnee", 0.15],
  ];
  const ragdolls = [];

  function solidAt(x, y) {
    if (typeof isTileSolid !== "function") return y > 0;
    return isTileSolid(Math.floor(x), Math.floor(y));
  }

  // options.fig: whose figure falls, for another player's death (engine/net.js);
  // the local player's by default. player gives the speed it falls with.
  function spawnRagdoll(player, options) {
    const opts = options || {};
    const fig = opts.fig || playerFigure;
    if (!fig.S || !fig.foot) return;
    const now = performance.now();
    const fs = fig.fs;
    const fx = fig.foot[0];
    const fy = fig.foot[1];
    const height = (fig.B.hipH + fig.B.torso + fig.B.neck + 5) / PU;
    const pts = {};
    const prev = {};
    const step = 1 / 60;
    const vx = Number.isFinite(player.vx) ? player.vx : 0;
    const vy = Number.isFinite(player.vy) ? player.vy : 0;
    const throwDir = opts.fromX != null ? (fx >= opts.fromX ? 1 : -1) : -fs;
    for (const name of RAG_POINTS) {
      const p = fig.S[name];
      const w = [fx + (p[0] * fs) / PU, fy + (p[1] - 1) / PU];
      pts[name] = w;
      // the hit throws the top half away and the legs the other way, so it
      // topples instead of just dropping
      const t = clamp01((fy - w[1]) / height);
      const kx = vx * 0.6 + throwDir * (3.4 * t - 0.9);
      const ky = Math.min(vy, 2) * 0.5 - 4 - 2.4 * t;
      prev[name] = [w[0] - kx * step, w[1] - ky * step];
    }
    const sticks = [];
    const dist = (a, b) => Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]);
    for (const [a, b] of RAG_STICKS) sticks.push([a, b, dist(a, b), false]);
    const B = fig.B;
    const rest = {
      "head|hip": B.torso + B.neck,
      "hip|nAnkle": B.thigh + B.shin,
      "hip|fAnkle": B.thigh + B.shin,
      "neck|nHand": B.upperArm + B.forearm,
      "neck|fHand": B.upperArm + B.forearm,
      "nKnee|fKnee": B.thigh,
    };
    for (const [a, b, k] of RAG_SPREAD) sticks.push([a, b, (rest[`${a}|${b}`] / PU) * k, true]);
    const strands = {};
    for (const id of Object.keys(fig.strands)) {
      const st = fig.strands[id];
      if (!st.pts) continue;
      strands[id] = { pts: st.pts.map((p) => p.slice()), prev: st.prev.map((p) => p.slice()), last: st.last.slice() };
    }
    const rd = {
      pts, prev, sticks, born: now, lastNow: now, fs,
      look: fig.look, pal: fig.pal, B: fig.B, tool: fig.tool, wear: fig.wear,
      strands, strandKey: fig.strandKey,
    };
    ragdolls.push(rd);
    while (ragdolls.length > 3) ragdolls.shift();
    // the living figure starts fresh at the spawn point
    fig.P = null;
    fig.last = null;
    fig.strands = {};
    for (const k of POSE_KEYS) {
      fig.V[k] = 0;
      fig.J[k] = 0;
      fig.JV[k] = 0;
    }
    return rd;
  }

  function collideRag(p, q) {
    const r = 0.06;
    if (!solidAt(p[0], p[1] + r)) return;
    const top = Math.floor(p[1] + r);
    if (q[1] + r <= top + 0.02) {
      // landed on a block: sit on it, slide a little, bounce a little
      const vy = p[1] - q[1];
      p[1] = top - r - 0.001;
      q[1] = p[1] + vy * 0.18;
      q[0] = p[0] - (p[0] - q[0]) * 0.45;
      return;
    }
    if (!solidAt(q[0], p[1] + r)) {
      p[0] = q[0];
      return;
    }
    p[0] = q[0];
    p[1] = q[1];
  }

  function stepRagdoll(rd, dt) {
    if (dt <= 0) return;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let s = 0; s < steps; s += 1) {
      for (const name of RAG_POINTS) {
        const p = rd.pts[name];
        const q = rd.prev[name];
        const vx = (p[0] - q[0]) * 0.996;
        const vy = (p[1] - q[1]) * 0.996;
        q[0] = p[0];
        q[1] = p[1];
        p[0] += vx;
        p[1] += vy + 28 * h * h;
      }
      for (let it = 0; it < 5; it += 1) {
        for (const [a, b, len, spread] of rd.sticks) {
          const p = rd.pts[a];
          const q = rd.pts[b];
          const dx = q[0] - p[0];
          const dy = q[1] - p[1];
          const d = Math.hypot(dx, dy) || 1e-6;
          if (spread && d >= len) continue;
          const k = ((d - len) / d) * 0.5;
          p[0] += dx * k;
          p[1] += dy * k;
          q[0] -= dx * k;
          q[1] -= dy * k;
        }
      }
      for (const name of RAG_POINTS) collideRag(rd.pts[name], rd.prev[name]);
    }
  }

  // The skeleton the painters want, from the ragdoll's points (cells around
  // the hip, facing right)
  function ragdollSkeleton(rd) {
    const hip = rd.pts.hip;
    const S = {};
    for (const name of RAG_POINTS) {
      const w = rd.pts[name];
      S[name] = [(w[0] - hip[0]) * PU * rd.fs, (w[1] - hip[1]) * PU];
    }
    const ux = S.neck[0] - S.hip[0];
    const uy = S.neck[1] - S.hip[1];
    const ul = Math.hypot(ux, uy) || 1;
    S.up = [ux / ul, uy / ul];
    S.lean = deg(Math.atan2(S.up[0], -S.up[1]));
    const joint = add(S.neck, lean([0, 0.6], S.lean));
    S.nShoulder = add(joint, lean([0.3, 0], S.lean));
    S.fShoulder = add(joint, lean([0.2, 0], S.lean));
    const hx = S.head[0] - S.neck[0];
    const hy = S.head[1] - S.neck[1];
    // the living neck leans the head ~24° forward of the torso line
    S.headRot = Math.round((deg(Math.atan2(hx, -hy)) - 24) / 90) * 90;
    S.nShin = deg(Math.atan2(S.nAnkle[0] - S.nKnee[0], S.nAnkle[1] - S.nKnee[1]));
    S.fShin = deg(Math.atan2(S.fAnkle[0] - S.fKnee[0], S.fAnkle[1] - S.fKnee[1]));
    S.nA = 0;
    return S;
  }

  function drawRagdolls(ctx, now) {
    if (!ragdolls.length) return;
    const unit = TILE_SIZE / PU;
    for (let i = ragdolls.length - 1; i >= 0; i -= 1) {
      const rd = ragdolls[i];
      const age = now - rd.born;
      if (age > RAG_LIFE) {
        ragdolls.splice(i, 1);
        continue;
      }
      const dt = clamp((now - rd.lastNow) / 1000, 0, 0.05);
      rd.lastNow = now;
      stepRagdoll(rd, dt);
      const S = ragdollSkeleton(rd);
      const hip = rd.pts.hip;
      const fs = rd.fs;
      const toWorld = (p) => [hip[0] + (p[0] * fs) / PU, hip[1] + p[1] / PU];
      const toCell = (w) => [(w[0] - hip[0]) * PU * fs, (w[1] - hip[1]) * PU];
      const floor = (p) => {
        if (solidAt(p[0], p[1])) p[1] = Math.floor(p[1]) - 0.01;
      };
      const strands = updateStrands(rd, rd.look, S, rd.B, dt, now, fs, toWorld, toCell, floor, rd.wear);
      useTarget("paintTarget", RAG, RAG, RAG / 2, RAG / 2, rd);
      paintFigure(S, rd.look, rd.pal, rd.B, strands, headFor(rd.look, rd.pal, age > 350), age < 220, rd.tool, rd.wear);
      const canvas = flush();
      // a stepped pixel fade at the end
      const left = RAG_LIFE - age;
      const alpha = left > 900 ? 1 : Math.ceil((left / 900) * 4) / 4;
      const s = tileToScreen(hip[0], hip[1]);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round(s.x), Math.round(s.y));
      ctx.scale(fs, 1);
      ctx.drawImage(canvas, (-RAG / 2) * unit, (-RAG / 2) * unit, RAG * unit, RAG * unit);
      ctx.restore();
    }
  }

  // Where the player's raised hands hold something, in tiles: between the
  // two fists, at their tops (world-sim.js puts a carried creature there),
  // or null before the player has been drawn
  function heldPoint() {
    const fig = playerFigure;
    if (!fig.S || !fig.foot || !fig.B) return null;
    const toWorld = (p) => [fig.foot[0] + (p[0] * fig.fs) / PU, fig.foot[1] + (p[1] - 1) / PU];
    const n = toWorld(fig.S.nHand);
    const f = toWorld(fig.S.fHand);
    return { x: (n[0] + f[0]) / 2, y: Math.min(n[1], f[1]) - fig.B.rHand / PU };
  }

  // Where a ragdoll's hips are now, in tiles (for the camera to follow it
  // after a death), or null once it's gone
  function ragdollCenter(rd) {
    if (!rd || !ragdolls.includes(rd) || !rd.pts.hip) return null;
    return [rd.pts.hip[0], rd.pts.hip[1]];
  }

  function clearRagdolls() {
    ragdolls.length = 0;
  }

  /* --------------------------------------------------- stills & icons */

  // A still copy of one pose, for icons and the debug sheet
  function poseCanvas(p, grounded, lk) {
    lk = lk || look() || (window.CharacterLook && window.CharacterLook.DEFAULT);
    const B = bodyFor();
    const pal = paletteFor(lk);
    const S = solveSkeleton(Object.assign({}, IDLE_POSE, p), grounded !== false, B);
    useTarget("still", PW, PH, OX, GY);
    paintFigure(S, lk, pal, B, [], headFor(lk, pal, false), false);
    // its own copy of the pixels (see useTarget)
    const c = document.createElement("canvas");
    c.width = PW;
    c.height = PH;
    c.getContext("2d").putImageData(R.img, 0, 0);
    return c;
  }

  // The head on its own, scaled up, for the character button
  function headIcon(lk, scale) {
    lk = lk || look();
    const pal = paletteFor(lk);
    const H = headFor(lk, pal, false);
    useTarget("icon", HF + 2, HF + 2, 0, 0);
    for (let j = 0; j < HF; j += 1) {
      for (let i = 0; i < HF; i += 1) {
        const col = H.buf[j * HF + i];
        if (col) pset(i + 1, j + 1, col);
      }
    }
    // a bit of neck and shoulder under the chin
    capsule(6, 10, 6, 13.5, 0.9, pal.near.skinShade);
    capsule(3, 13.6, 10, 13.6, 1.2, pal.near.top);
    outlineAndTint(false);
    // scaled up from a copy of its own (see useTarget)
    const small = document.createElement("canvas");
    small.width = HF + 2;
    small.height = HF + 2;
    small.getContext("2d").putImageData(R.img, 0, 0);
    const k = scale || 3;
    const c = document.createElement("canvas");
    c.width = (HF + 2) * k;
    c.height = (HF + 2) * k;
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.drawImage(small, 0, 0, c.width, c.height);
    return c;
  }

  // A row of poses, for checking the art: PixelFigure.playerSheet().canvas
  const SHEET_POSES = {
    idle: {},
    walkA: { lean: 3, nT: 20, nB: 6, fT: -20, fB: 34, nA: -18, nE: 18, fA: 18, fE: 14 },
    walkB: { lean: 3, nT: 0, nB: 48, fT: 0, fB: 6, nA: 0, nE: 22, fA: 0, fE: 14 },
    run: { lean: 12, nT: 36, nB: 10, fT: -36, fB: 64, nA: -42, nE: 92, fA: 42, fE: 76 },
    jump: { lean: 5, nT: 52, nB: 88, fT: -6, fB: 42, nA: -25, nE: 35, fA: 55, fE: 45 },
    fall: { lean: -2, nT: 24, nB: 32, fT: -16, fB: 22, nA: 92, nE: 22, fA: 140, fE: 30 },
    punch: { lean: 8, nA: 90, nE: 0, nR: 1.3, fA: 10, fE: 115 },
    punchUp: { lean: 0, nA: 175, nE: 0, nR: 2.7, fA: 10, fE: 115, look: -30 },
    punchDown: { lean: 16, nT: 30, nB: 64, fT: 22, fB: 58, nA: 25, nE: 0, nR: 1.3, fA: 10, fE: 115, look: 25 },
    sit: { lean: -6, nT: 128, nB: 100, fT: 120, fB: 94, nA: 48, nE: 34, fA: 38, fE: 40 },
  };

  function playerSheet(scale, lk) {
    const k = scale || 6;
    const names = Object.keys(SHEET_POSES);
    const c = document.createElement("canvas");
    c.width = names.length * PW * k;
    c.height = PH * k;
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#6fb3ee";
    g.fillRect(0, 0, c.width, c.height);
    names.forEach((name, i) => {
      const air = name === "jump" || name === "fall";
      g.drawImage(poseCanvas(SHEET_POSES[name], !air, lk), i * PW * k, 0, PW * k, PH * k);
    });
    return { canvas: c, names };
  }

  // Several looks side by side, standing: PixelFigure.lookSheet([look, ...])
  function lookSheet(looks, scale, pose) {
    const k = scale || 6;
    const c = document.createElement("canvas");
    c.width = looks.length * PW * k;
    c.height = PH * k;
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#6fb3ee";
    g.fillRect(0, 0, c.width, c.height);
    looks.forEach((lk, i) => {
      const full = window.CharacterLook.normalize(lk);
      g.drawImage(poseCanvas(pose || {}, true, full), i * PW * k, 0, PW * k, PH * k);
    });
    return c;
  }

  return {
    PU,
    createFigure,
    renderFigure,
    flipPose,
    digs,
    blit,
    drawPlayer,
    spawnRagdoll,
    ragdollCenter,
    heldPoint,
    drawRagdolls,
    clearRagdolls,
    poseCanvas,
    headIcon,
    playerSheet,
    lookSheet,
    bodyFor,
    gear,
  };
})();
