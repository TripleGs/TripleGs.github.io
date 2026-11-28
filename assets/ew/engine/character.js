// engine/character.js
// ---------------------------------------------------------------------------
// What the player looks like, and the screen where they choose it.
//
// CharacterLook holds the options and the saved look. Everyone has the same
// short body; the choices are skin, hair, eyes, face, top, bottom and shoes
// (hats and the like are left for armour and equipment later). Colours are
// positions along a bar (0..1) plus a shade (0 dark .. 0.5 as is .. 1 light),
// so a look is a small object such as
//   { hair: "braid", hairColor: 0.31, hairShade: 0.5, top: "hoodie", ... }
// that can be saved, and later sent to other players, as it is.
//
// CharacterCreator is the "make your character" screen. It opens on the first
// start (before anything is saved) and from the button in the top-left. Its
// live preview faces and looks at the mouse, punches when clicked and hops
// when the style changes, so the ragdoll motion shows.
//
// Drawing the character is engine/figure.js (PixelFigure).
// Globals READ at runtime: state, keys (script.js), equippedTool,
// wornItems, showWorldMenu (ui-dom.js), PixelFigure (figure.js).
// ---------------------------------------------------------------------------

window.CharacterLook = (() => {
  const STORAGE_KEY = "worlds-character-v1";

  // Colour bars: evenly spaced stops, blended between
  const GRADIENTS = {
    skin: ["#f8dcc6", "#f2c79b", "#e3ad7f", "#cf9767", "#b68252", "#93603c", "#6f452b", "#4d301f"],
    // natural colours first, then dyes
    hair: [
      "#1d181b", "#3d2719", "#5a3a22", "#7c3424", "#c4632b", "#d8b062", "#ebe1c4", "#9b9ba1",
      "#d9453f", "#e56fae", "#7a4fc9", "#3f6fd8", "#3fb3a6", "#4fae5a",
    ],
    eyes: ["#151821", "#5b3a1e", "#c48a1a", "#3a8a36", "#2f6fd0", "#6c7884", "#7d4fc9"],
    // black, grey and white, then round the rainbow
    cloth: [
      "#2c2e35", "#7b808b", "#e8e5de", "#e0574f", "#ec8a3c", "#efc64a", "#58b257",
      "#3fb3a6", "#5ab6e6", "#4a6fd6", "#8a5ad6", "#e57bb3", "#e0574f",
    ],
  };
  // Where the natural hair colours end on the hair bar
  const NATURAL_HAIR = 7 / 13;

  const STYLES = {
    hair: [
      { id: "fade", name: "Fade" },
      { id: "pompadour", name: "Pompadour" },
      { id: "flow", name: "Flow" },
      { id: "manbun", name: "Man bun" },
      { id: "twists", name: "Twists" },
      { id: "short", name: "Short" },
      { id: "messy", name: "Messy" },
      { id: "sideswept", name: "Side swept" },
      { id: "slick", name: "Slicked back" },
      { id: "buzz", name: "Buzz cut" },
      { id: "flattop", name: "Flat top" },
      { id: "spiky", name: "Spiky" },
      { id: "quiff", name: "Quiff" },
      { id: "undercut", name: "Undercut" },
      { id: "mohawk", name: "Mohawk" },
      { id: "curly", name: "Curly" },
      { id: "shaggy", name: "Shaggy" },
      { id: "bob", name: "Bob" },
      { id: "long", name: "Long" },
      { id: "ponytail", name: "Ponytail" },
      { id: "braid", name: "Braid" },
      { id: "pigtails", name: "Pigtails" },
      { id: "bun", name: "Bun" },
      { id: "spacebuns", name: "Space buns" },
      { id: "topknot", name: "Top knot" },
      { id: "locs", name: "Locs" },
      { id: "afro", name: "Afro" },
      { id: "bald", name: "Bald" },
    ],
    face: [
      { id: "none", name: "Plain" },
      { id: "freckles", name: "Freckles" },
      { id: "blush", name: "Rosy cheeks" },
      { id: "stubble", name: "Stubble" },
      { id: "mustache", name: "Mustache" },
      { id: "beard", name: "Beard" },
    ],
    top: [
      { id: "tee", name: "T-shirt" },
      { id: "long", name: "Long sleeves" },
      { id: "tank", name: "Tank top" },
      { id: "hoodie", name: "Hoodie" },
      { id: "jacket", name: "Jacket" },
    ],
    bottom: [
      { id: "pants", name: "Pants" },
      { id: "shorts", name: "Shorts" },
      { id: "skirt", name: "Skirt" },
      { id: "overalls", name: "Overalls" },
    ],
    shoes: [
      { id: "sneakers", name: "Sneakers" },
      { id: "boots", name: "Boots" },
      { id: "barefoot", name: "Barefoot" },
    ],
  };

  // The kid the game started with
  const DEFAULT = Object.freeze({
    skin: 1 / 7,
    hair: "fade",
    hairColor: 2 / 13,
    hairShade: 0.5,
    eyes: 0,
    face: "none",
    top: "tee",
    topColor: 3 / 12,
    topShade: 0.5,
    bottom: "pants",
    bottomColor: 9 / 12,
    bottomShade: 0.2,
    shoes: "sneakers",
    shoeColor: 4 / 12,
    shoeShade: 0.05,
  });

  const KEYS = Object.keys(DEFAULT);
  const STYLE_KEYS = KEYS.filter((k) => typeof DEFAULT[k] === "string");
  const NUMBER_KEYS = KEYS.filter((k) => typeof DEFAULT[k] === "number");

  /* ------------------------------------------------------------ colour */

  function rgbOf(hex) {
    const s = hex.replace("#", "");
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }

  function hexOf(rgb) {
    return "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  }

  function mixRgb(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  // The colour at t along a bar
  function sample(name, t) {
    const stops = GRADIENTS[name];
    const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    return mixRgb(rgbOf(stops[i]), rgbOf(stops[i + 1]), x - i);
  }

  // 0 → much darker, 0.5 → unchanged, 1 → much lighter
  function shade(rgb, s) {
    if (s < 0.5) return mixRgb(rgb, [8, 8, 12], (0.5 - s) * 1.3);
    return mixRgb(rgb, [255, 255, 255], (s - 0.5) * 1.15);
  }

  // Every colour the figure needs, as hex
  function colors(look) {
    const skin = sample("skin", look.skin);
    return {
      skin: hexOf(skin),
      skinShade: hexOf([skin[0] * 0.89, skin[1] * 0.83, skin[2] * 0.8]),
      hair: hexOf(shade(sample("hair", look.hairColor), look.hairShade)),
      eye: hexOf(sample("eyes", look.eyes)),
      top: hexOf(shade(sample("cloth", look.topColor), look.topShade)),
      bottom: hexOf(shade(sample("cloth", look.bottomColor), look.bottomShade)),
      shoe: hexOf(shade(sample("cloth", look.shoeColor), look.shoeShade)),
    };
  }

  // CSS for a bar's track
  function gradientCss(name) {
    const stops = GRADIENTS[name];
    return `linear-gradient(90deg, ${stops.map((c, i) => `${c} ${((i / (stops.length - 1)) * 100).toFixed(1)}%`).join(", ")})`;
  }

  // CSS for a shade bar: this colour from dark, through itself, to light
  function shadeCss(name, t) {
    const base = sample(name, t);
    return `linear-gradient(90deg, ${hexOf(shade(base, 0))}, ${hexOf(base)} 50%, ${hexOf(shade(base, 1))})`;
  }

  /* ------------------------------------------------------------- looks */

  function listFor(key) {
    return STYLES[key] || null;
  }

  function entry(key, id) {
    const list = listFor(key);
    if (!list) return null;
    return list.find((e) => e.id === id) || list.find((e) => e.id === DEFAULT[key]) || list[0];
  }

  function normalize(raw) {
    const out = {};
    for (const key of STYLE_KEYS) {
      const value = raw && typeof raw[key] === "string" ? raw[key] : null;
      out[key] = STYLES[key].some((e) => e.id === value) ? value : DEFAULT[key];
    }
    for (const key of NUMBER_KEYS) {
      const value = raw ? Number(raw[key]) : NaN;
      out[key] = Number.isFinite(value) && raw[key] !== null && raw[key] !== ""
        ? Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000
        : DEFAULT[key];
    }
    return out;
  }

  // A short string that's the same for looks that draw the same
  function key(look) {
    return KEYS.map((k) => (typeof look[k] === "number" ? look[k].toFixed(3) : look[k])).join("|");
  }

  function pick(list) {
    return list[Math.floor(Math.random() * list.length)].id;
  }

  function between(a, b) {
    return a + Math.random() * (b - a);
  }

  // Mostly natural hair, mostly middling shades
  function random() {
    const look = {};
    for (const k of STYLE_KEYS) look[k] = pick(STYLES[k]);
    if (Math.random() < 0.4) look.face = "none";
    look.skin = Math.random();
    look.hairColor = Math.random() < 0.75 ? between(0, NATURAL_HAIR) : between(NATURAL_HAIR, 1);
    look.hairShade = between(0.35, 0.65);
    look.eyes = Math.random();
    for (const part of ["top", "bottom", "shoe"]) {
      look[part + "Color"] = Math.random();
      look[part + "Shade"] = between(0.2, 0.7);
    }
    return normalize(look);
  }

  function readSaved() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? normalize(JSON.parse(raw)) : null;
    } catch (error) {
      return null;
    }
  }

  let saved = readSaved();
  let current = saved || normalize(DEFAULT);
  const listeners = new Set();

  function set(look, options = {}) {
    current = normalize(look);
    if (options.save !== false) {
      saved = current;
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
      } catch (error) {
        // Ignore storage failures in restricted browser contexts.
      }
    }
    for (const fn of listeners) fn(current);
  }

  return {
    STYLES,
    GRADIENTS,
    DEFAULT,
    KEYS,
    listFor,
    entry,
    normalize,
    key,
    colors,
    sample,
    gradientCss,
    shadeCss,
    random,
    set,
    current: () => current,
    hasSaved: () => !!saved,
    saved: () => saved,
    onChange: (fn) => listeners.add(fn),
  };
})();

window.CharacterCreator = (() => {
  const L = window.CharacterLook;

  // One row per part: a style picker and/or colour bars. A bar with grad
  // picks the colour along that gradient; one with shadeOf darkens or
  // lightens the colour picked on the bar it names.
  const ROWS = [
    { label: "Skin", bars: [{ key: "skin", grad: "skin", name: "Skin tone" }] },
    {
      label: "Hair", style: "hair",
      bars: [{ key: "hairColor", grad: "hair", name: "Hair colour" }, { key: "hairShade", shadeOf: "hairColor", name: "Hair shade" }],
    },
    { label: "Eyes", bars: [{ key: "eyes", grad: "eyes", name: "Eye colour" }] },
    { label: "Face", style: "face" },
    {
      label: "Top", style: "top",
      bars: [{ key: "topColor", grad: "cloth", name: "Top colour" }, { key: "topShade", shadeOf: "topColor", name: "Top shade" }],
    },
    {
      label: "Bottom", style: "bottom",
      bars: [{ key: "bottomColor", grad: "cloth", name: "Bottom colour" }, { key: "bottomShade", shadeOf: "bottomColor", name: "Bottom shade" }],
    },
    {
      label: "Shoes", style: "shoes",
      bars: [{ key: "shoeColor", grad: "cloth", name: "Shoe colour" }, { key: "shoeShade", shadeOf: "shoeColor", name: "Shoe shade" }],
    },
  ];
  const GRAD_OF = {};
  for (const row of ROWS) {
    for (const bar of row.bars || []) if (bar.grad) GRAD_OF[bar.key] = bar.grad;
  }

  let root = null;
  let previewCanvas = null;
  let previewCtx = null;
  let playButton = null;
  let cancelButton = null;
  let rowEls = {};
  let isOpenNow = false;
  let firstTime = false;
  let draft = null;
  let before = null;
  let figure = null;
  let raf = 0;
  let lastFrame = 0;
  let returnScreen = "world";
  const mouse = { x: null, y: null };
  // The preview's own little body: standing on a ground line, hopping on changes
  const body = {
    y: 0, vy: 0, onGround: true, facing: 1,
    turnFrom: 1, turnAt: 0, punchUntil: 0, punchAt: null,
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function build() {
    if (root) return;
    root = el("div");
    root.id = "character-menu";
    root.setAttribute("aria-hidden", "true");

    const shell = el("div");
    shell.id = "character-shell";
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-label", "Make your character");

    const previewWrap = el("div", "cc-preview-wrap");
    previewCanvas = el("canvas");
    previewCanvas.id = "character-preview";
    previewCanvas.setAttribute("aria-label", "Character preview");
    previewWrap.appendChild(previewCanvas);
    previewWrap.appendChild(el("div", "cc-preview-hint", "They look at your mouse. Click them to punch."));

    const side = el("div", "cc-side");
    const heading = el("div", "cc-heading");
    heading.appendChild(el("div", "world-menu-title", "Your character"));
    heading.appendChild(el("div", "world-menu-subtitle", "Pick hair and clothes. Change it any time."));
    side.appendChild(heading);

    const rows = el("div", "cc-rows");
    rowEls = {};
    for (const row of ROWS) {
      const rowEl = el("div", "cc-row");
      rowEl.appendChild(el("div", "cc-label", row.label));
      const controls = el("div", "cc-controls");
      const refs = { row: rowEl, bars: [] };
      if (row.style) {
        const stepper = el("div", "cc-stepper");
        const prev = el("button", "cc-step", "‹");
        prev.type = "button";
        prev.setAttribute("aria-label", `Previous ${row.label.toLowerCase()} style`);
        prev.addEventListener("click", () => step(row.style, -1));
        const value = el("span", "cc-value");
        const next = el("button", "cc-step", "›");
        next.type = "button";
        next.setAttribute("aria-label", `Next ${row.label.toLowerCase()} style`);
        next.addEventListener("click", () => step(row.style, 1));
        stepper.appendChild(prev);
        stepper.appendChild(value);
        stepper.appendChild(next);
        controls.appendChild(stepper);
        refs.value = value;
      }
      if (row.bars) {
        const bars = el("div", "cc-bars");
        for (const bar of row.bars) {
          const input = el("input", bar.shadeOf ? "cc-bar cc-shade" : "cc-bar");
          input.type = "range";
          input.min = "0";
          input.max = "1000";
          input.step = "1";
          input.title = bar.name;
          input.setAttribute("aria-label", bar.name);
          if (bar.grad) input.style.setProperty("--track", L.gradientCss(bar.grad));
          input.addEventListener("input", () => {
            draft[bar.key] = Number(input.value) / 1000;
            changed(0);
          });
          bars.appendChild(input);
          refs.bars.push({ bar, input });
        }
        controls.appendChild(bars);
      }
      rowEl.appendChild(controls);
      rows.appendChild(rowEl);
      rowEls[row.label] = refs;
    }
    side.appendChild(rows);

    const actions = el("div", "cc-actions");
    const randomButton = el("button", "cc-button", "Randomize");
    randomButton.type = "button";
    randomButton.addEventListener("click", () => {
      draft = L.random();
      changed(1.3);
    });
    cancelButton = el("button", "cc-button", "Cancel");
    cancelButton.type = "button";
    cancelButton.addEventListener("click", () => close(false));
    playButton = el("button", "cc-button cc-play", "Play");
    playButton.type = "button";
    playButton.addEventListener("click", () => close(true));
    actions.appendChild(randomButton);
    actions.appendChild(cancelButton);
    actions.appendChild(playButton);
    side.appendChild(actions);

    shell.appendChild(previewWrap);
    shell.appendChild(side);
    root.appendChild(shell);
    document.body.appendChild(root);

    previewCanvas.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      trackMouse(event);
      punch();
    });
    window.addEventListener("pointermove", trackMouse);
    window.addEventListener("keydown", (event) => {
      if (!isOpenNow) return;
      if (event.code === "Escape" && !firstTime) {
        event.preventDefault();
        close(false);
      } else if (event.code === "Enter" || event.code === "NumpadEnter") {
        const tag = document.activeElement && document.activeElement.tagName;
        if (tag === "BUTTON" || tag === "INPUT") return;
        event.preventDefault();
        close(true);
      }
    });
  }

  function trackMouse(event) {
    mouse.x = event.clientX;
    mouse.y = event.clientY;
  }

  function step(key, dir) {
    const list = L.listFor(key);
    const at = Math.max(0, list.findIndex((e) => e.id === draft[key]));
    draft[key] = list[(at + dir + list.length) % list.length].id;
    changed(1);
  }

  // Show the change on the preview and on the player in the world behind
  function changed(hop) {
    draft = L.normalize(draft);
    L.set(draft, { save: false });
    refresh();
    if (hop > 0 && body.onGround) {
      body.vy = -5.5 * hop;
      body.onGround = false;
    }
  }

  function refresh() {
    for (const row of ROWS) {
      const refs = rowEls[row.label];
      if (row.style) refs.value.textContent = L.entry(row.style, draft[row.style]).name;
      for (const { bar, input } of refs.bars) {
        const v = String(Math.round(draft[bar.key] * 1000));
        if (input.value !== v) input.value = v;
        if (bar.shadeOf) input.style.setProperty("--track", L.shadeCss(GRAD_OF[bar.shadeOf], draft[bar.shadeOf]));
      }
    }
    // shoe colours only matter with shoes on
    rowEls.Shoes.row.classList.toggle("muted", draft.shoes === "barefoot");
  }

  function punch() {
    const now = performance.now();
    if (now < body.punchUntil) return;
    body.punchUntil = now + 220;
    body.punchAt = mouseInPreview();
  }

  function setScreenState(screen) {
    if (typeof state !== "undefined") state.screen = screen;
    if (typeof keys !== "undefined") keys.clear();
  }

  function open(options = {}) {
    build();
    firstTime = !!options.first;
    before = L.current();
    draft = Object.assign({}, before);
    returnScreen = typeof state !== "undefined" && state.screen !== "character" ? state.screen : "world";
    if (typeof state !== "undefined" && state.profileOpen && typeof setProfilePanelOpen === "function") {
      setProfilePanelOpen(false);
    }
    if (typeof state !== "undefined" && state.pointer) {
      state.pointer.down = false;
      state.pointer.clicked = false;
    }
    setScreenState("character");
    isOpenNow = true;
    document.body.classList.add("character-select");
    root.setAttribute("aria-hidden", "false");
    cancelButton.hidden = firstTime;
    playButton.textContent = firstTime ? "Play" : "Done";
    figure = window.PixelFigure ? window.PixelFigure.createFigure() : null;
    Object.assign(body, { y: 0, vy: 0, onGround: true, punchUntil: 0, punchAt: null });
    refresh();
    resizePreview();
    lastFrame = performance.now();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
    requestAnimationFrame(() => playButton.focus({ preventScroll: true }));
  }

  function close(keep) {
    if (!isOpenNow) return;
    if (keep) L.set(draft);
    else L.set(before, { save: !!L.hasSaved() });
    isOpenNow = false;
    cancelAnimationFrame(raf);
    document.body.classList.remove("character-select");
    root.setAttribute("aria-hidden", "true");
    if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
    if (returnScreen === "world-select" && typeof showWorldMenu === "function") {
      setScreenState("world");
      showWorldMenu();
    } else {
      setScreenState(returnScreen || "world");
    }
    if (typeof state !== "undefined") state.lastFrame = performance.now();
  }

  // Where closing the screen goes, when that changed while it was open (the
  // world you were visiting went offline: the world menu)
  function returnTo(screen) {
    if (isOpenNow) returnScreen = screen;
  }

  function resizePreview() {
    const rect = previewCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (previewCanvas.width !== w || previewCanvas.height !== h) {
      previewCanvas.width = w;
      previewCanvas.height = h;
    }
    previewCtx = previewCanvas.getContext("2d");
  }

  // Preview layout: whole device pixels per cell, the figure standing on a
  // strip of ground near the bottom
  function layout() {
    const W = previewCanvas.width;
    const H = previewCanvas.height;
    const F = window.PixelFigure;
    const cell = Math.max(2, Math.floor(Math.min(W / 22, (H * 0.8) / 22)));
    const groundY = Math.round(H - cell * 5);
    return { W, H, cell, footX: Math.round(W / 2), groundY, tile: cell * (F ? F.PU : 16) };
  }

  // The mouse in the preview's world units (tiles), measured from the feet
  function mouseInPreview() {
    if (mouse.x == null) return null;
    const rect = previewCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const lay = layout();
    const px = (mouse.x - rect.left) * dpr;
    const py = (mouse.y - rect.top) * dpr;
    return { x: (px - lay.footX) / lay.tile, y: (py - lay.groundY) / lay.tile };
  }

  function loop(now) {
    if (!isOpenNow) return;
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    resizePreview();
    const lay = layout();
    const g = previewCtx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, lay.W, lay.H);
    drawGround(g, lay);

    // the hop
    if (!body.onGround) {
      body.vy += 28 * dt;
      body.y += body.vy * dt;
      if (body.y >= 0) {
        body.y = 0;
        body.vy = 0;
        body.onGround = true;
      }
    }

    // turn to face the mouse, only once it's clearly on the other side
    const m = mouseInPreview();
    if (m && m.x * body.facing < -0.5) {
      body.turnFrom = body.facing;
      body.turnAt = now;
      body.facing = -body.facing;
    }

    const F = window.PixelFigure;
    if (!F || !figure) return;
    const punching = now < body.punchUntil;
    const out = F.renderFigure(figure, L.current(), {
      footX: 0,
      footY: body.y,
      vx: 0,
      vy: body.onGround ? 0 : body.vy,
      onGround: body.onGround,
      facing: body.facing,
      turnFrom: body.turnFrom,
      turnProgress: Math.min(1, (now - body.turnAt) / 180),
      punching,
      swing: punching ? 1 - (body.punchUntil - now) / 220 : 0,
      punchAt: body.punchAt,
      lookAt: m,
      tool: typeof equippedTool === "function" ? equippedTool() : null,
      wear: typeof wornItems === "function" ? wornItems() : [],
    }, now);
    if (body.onGround || body.y > -0.6) {
      g.fillStyle = "rgba(0,0,0,0.32)";
      const sw = lay.cell * (out.shadow || 9);
      g.fillRect(Math.round(lay.footX - sw / 2), lay.groundY - Math.round(lay.cell * 0.4), Math.round(sw), Math.round(lay.cell * 0.7));
    }
    F.blit(g, out, lay.footX, lay.groundY + Math.round(body.y * lay.tile), lay.cell);
  }

  // A strip of grass and dirt in the website's pixel style
  function drawGround(g, lay) {
    const c = lay.cell;
    const cols = Math.ceil(lay.W / c);
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < 6; j += 1) {
        const n = Math.abs(Math.sin(i * 12.9898 + j * 78.233) * 43758.5453) % 1;
        let col;
        if (j === 0) col = n < 0.5 ? "#5fae45" : "#56a23e";
        else if (j === 1) col = n < 0.3 ? "#5fae45" : n < 0.65 ? "#7a5233" : "#6f4a2e";
        else col = n < 0.5 ? "#6a4630" : n < 0.8 ? "#5f3f2b" : "#734d34";
        g.fillStyle = col;
        g.fillRect(i * c, lay.groundY + j * c, c, c);
      }
    }
    g.fillStyle = "rgba(255,255,255,0.08)";
    g.fillRect(0, lay.groundY, lay.W, Math.max(1, Math.round(c / 3)));
  }

  return {
    open,
    close,
    returnTo,
    isOpen: () => isOpenNow,
  };
})();
