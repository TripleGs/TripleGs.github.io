/* ==========================================================================
   Everworlds — the hero of everworlds.online, as a section of this page.

   Copied from Everworlds/website/script.js, parts 1 to 3, with only the
   selectors changed (the section is #everworlds, its classes start ew-):

   1. World: a night-time strip of the game's terrain drifts past. Click (or
      tap) the ground and a block breaks. A broken block drops gems one time
      in five (1 to 3), they bounce and settle, gems resting in one spot pile
      up into bigger gems (1, 3, 10, 25, 50, 100), and they're picked up by
      walking over them.
   2. The hero: a moment after the section comes into view, the game's
      character (the one in the logo) runs in, punches a few blocks, then
      goes wherever the mouse is, picking up gems on the way. Drawn by the
      game's own renderer: assets/ew/engine/character.js and figure.js
      (copied from the game's engine/) load before this file.
   3. Wordmark: each letter swells as the cursor passes and the block behind
      it shows through (ew.css reads --h).

   Everything only runs while the section is on screen.
   ========================================================================== */
(() => {
    "use strict";

    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const rand = (lo, hi) => lo + Math.random() * (hi - lo);
    const randInt = (lo, hi) => Math.floor(rand(lo, hi + 1));

    // Deterministic hash → [0, 1)
    function hash(x, y) {
        let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }

    // Smooth 1-D value noise
    function noise1(x, seed) {
        const i = Math.floor(x);
        const f = x - i;
        const t = f * f * (3 - 2 * f);
        const a = hash(i, seed);
        const b = hash(i + 1, seed);
        return a + (b - a) * t;
    }

    /* ============================================================ 1. WORLD */

    const hero = document.getElementById("everworlds");
    const canvas = hero && hero.querySelector(".ew-canvas");
    const haul = hero && hero.querySelector(".ew-haul");
    const haulCount = hero && hero.querySelector(".ew-haul-count");

    if (hero && canvas && canvas.getContext) {
        const ctx = canvas.getContext("2d");

        // Block colours, sampled from the game's textures
        const PAL = {
            grass: ["#4f9a35", "#5cad3c", "#438a2e", "#66b845"],
            dirt: ["#a8653a", "#b8713f", "#965932", "#8a4f2c", "#a05f37"],
            stone: ["#a29d97", "#b3aea8", "#8f8a84", "#7c7772", "#9a958f"],
            lava: ["#ff8a2a", "#ffa53a", "#f06b1a", "#ffbf4d"],
            rock: ["#5a2b26", "#6b332c", "#4a221f", "#c2412f"],
            cave: ["#22180f", "#2a1e13", "#1c140c", "#30231a"],
        };
        const VARIANTS = 5;
        const REGROW_MS = 9000;
        const POP_MS = 260;

        /* ------------------------------------------- gems, as in the game */

        // What a broken block drops: one of these, picked by weight
        // (blocks/*/material.json, "loot" → "break"). Only gems show here.
        const BREAK_LOOT = [
            { kind: "gems", weight: 0.2, min: 1, max: 3 },
            { kind: "block", weight: 0.55 },
            { kind: "seed", weight: 0.25 },
        ];
        // Drop physics, in tiles (engine/world-sim.js spawnDrop, updateDrops)
        const DROP = { gravity: 22, radius: 0.18, mergeX: 0.6, mergeY: 0.3, pickup: 0.9, pickupDelay: 280 };

        // A pile is shown as the fewest gems that add up to it
        // (engine/pixel-style.js GEM_TIERS)
        const GEM_TIERS = [
            {
                value: 100, glow: "235,250,255", twinkle: true,
                rows: ["....LLLLL....", "...LHHLLLL...", "..LHLLCLLLL..", ".LHLLCCCLLLL.", "LLLLLLLLLLLLL", "DDDDDDDDDDDDD",
                    ".DDDDDSDDDDD.", "..DDDDSDDDD..", "...DDDSDDD...", "....DDSDD....", ".....DDD.....", "......D......"],
                pal: { L: ["#e4f8ff", "#f2fcff"], H: ["#ffffff"], C: ["#ffd6f5", "#d2efff", "#fff1bf"], D: ["#9fd6ec", "#8fcbe3", "#b3e0f2"], S: ["#d4f2ff"] },
            },
            {
                value: 50, glow: "255,206,74", twinkle: true,
                rows: ["...LLLLL...", "..LHHLLLL..", ".LHLLLLLLL.", "LLLLLLLLLLL", "DDDDDDDDDDD", ".DDDDSDDDD.", "..DDDSDDD..",
                    "...DDSDD...", "....DDD....", ".....D....."],
                pal: { L: ["#ffd24a", "#ffdc66"], H: ["#fff7d6"], D: ["#d99a12", "#c98c0e"], S: ["#f0b52a"] },
            },
            {
                value: 25, glow: "255,90,110",
                rows: ["..LLLLLL..", ".LHHLLLLL.", "LLLLLLLLLL", "DDDDDDDDDD", ".DDDDSDDD.", "..DDDSDD..", "...DDDD...", "....DD...."],
                pal: { L: ["#ff5a6e", "#ff6b7d"], H: ["#ffe3e7"], D: ["#c42240", "#b31e3a"], S: ["#e83a55"] },
            },
            {
                value: 10, glow: "183,123,255",
                rows: ["..LLLLL..", ".LHHLLLL.", "LHLLLLLLL", "DDDDDDDDD", ".DDDSDDD.", "..DDSDD..", "...DDD...", "....D...."],
                pal: { L: ["#b77bff", "#c38cff"], H: ["#f3e8ff"], D: ["#7a3fd6", "#6f38c4"], S: ["#9a5cf0"] },
            },
            {
                value: 3, glow: "79,224,122",
                rows: [".LLLLL.", "LHHLLLL", "DDDDDDD", ".DDSDD.", "..DDD..", "...D..."],
                pal: { L: ["#4fe07a", "#5ceb86"], H: ["#e0ffe8"], D: ["#1f9e4a", "#1c9043"], S: ["#36c463"] },
            },
            {
                value: 1, glow: "74,141,255",
                rows: [".LLL.", "LHLLL", ".DDD.", "..D.."],
                pal: { L: ["#4a8dff", "#5a9cff"], H: ["#dbe9ff"], D: ["#2a5fd6", "#2556c4"] },
            },
        ];
        const GEM_PILE_MAX_DRAWN = 8;

        function tierSprite(tier) {
            if (tier.sprite) return tier.sprite;
            const c = document.createElement("canvas");
            c.width = tier.rows[0].length;
            c.height = tier.rows.length;
            const g = c.getContext("2d");
            tier.rows.forEach((row, y) => {
                [...row].forEach((ch, x) => {
                    const pal = tier.pal[ch];
                    if (!pal) return;
                    g.fillStyle = pal[Math.floor(hash(x + tier.value * 7, y + ch.charCodeAt(0)) * pal.length) % pal.length];
                    g.fillRect(x, y, 1, 1);
                });
            });
            tier.sprite = c;
            return c;
        }

        // [{ tier, count }] from the biggest gem down, e.g. 128 → 100, 25, 3
        function gemBreakdown(amount) {
            let left = Math.max(1, Math.floor(amount));
            const out = [];
            for (const tier of GEM_TIERS) {
                const count = Math.floor(left / tier.value);
                if (count > 0) {
                    out.push({ tier, count });
                    left -= count * tier.value;
                }
            }
            return out;
        }

        function gemPieceCount(amount) {
            return gemBreakdown(amount).reduce((n, part) => n + part.count, 0);
        }

        function gemPieces(amount) {
            const pieces = [];
            for (const part of gemBreakdown(amount)) {
                for (let i = 0; i < part.count && pieces.length < GEM_PILE_MAX_DRAWN; i++) pieces.push(part.tier);
            }
            return pieces;
        }

        /* ------------------------------------------------------- the hero */

        const Figure = window.PixelFigure;
        const Look = window.CharacterLook;
        // The logo's character: the game's starting look with a pompadour,
        // the cape, and the sword and shield
        const LOOK = Figure && Look ? Look.normalize(Object.assign({}, Look.DEFAULT, { hair: "pompadour" })) : null;
        const PUNCH_MS = 240;
        const RUN = 4.6; // figure tiles a second
        const GRAVITY = 30; // figure tiles a second, a second
        const ENTER_AFTER = 1.6; // seconds after the page opens

        const guy = {
            fig: LOOK ? Figure.createFigure() : null,
            mode: "waiting", // → coming → punching → following
            wait: ENTER_AFTER,
            x: 0, y: 0, vx: 0, vy: 0, onGround: true, facing: 1,
            punches: 0, nextPunchAt: 0, punchStart: -1e9, punchAt: null, punchCell: null, hit: true,
        };

        /* ------------------------------------------------------ the world */

        let W = 0;
        let H = 0;
        let dpr = 1;
        let T = 40; // tile size in CSS px (8 cells × cell size)
        let U = 3; // CSS px per cell of the character and the gems
        let FT = 48; // the character's tile, in CSS px (U × 16)
        let groundLine = 0; // y of row 0
        let camX = 0;
        let tiles = {}; // material → [canvas variants]
        let stars = [];
        let clouds = [];
        let running = false;
        let last = performance.now();

        const broken = new Map(); // "col,row" → time broken
        const particles = [];
        const drops = []; // gem piles: { x (world px), y, vx, vy, amount, pickupAt }
        const floaters = []; // "+3" over a gem picked up
        let gemsCollected = 0;
        let hover = null; // {col,row} under the pointer
        const pointer = { x: null, y: null }; // last pointer position over the page, in canvas px

        function makeTile(mat, variant) {
            const c = T / 8;
            const cv = document.createElement("canvas");
            cv.width = Math.round(T * dpr);
            cv.height = Math.round(T * dpr);
            const g = cv.getContext("2d");
            g.scale(dpr, dpr);
            const seed = variant * 97 + mat.length * 13;
            for (let j = 0; j < 8; j++) {
                for (let i = 0; i < 8; i++) {
                    let pal = PAL[mat];
                    if (mat === "grass") {
                        // grass on top, ragged edge, dirt below
                        const edge = 2 + (hash(i + seed, 3) > 0.55 ? 1 : 0);
                        pal = j < edge ? PAL.grass : PAL.dirt;
                    }
                    g.fillStyle = pal[Math.floor(hash(i + seed * 8, j + seed) * pal.length)];
                    g.fillRect(i * c, j * c, c + 0.5, c + 0.5);
                }
            }
            // bevel, like the game's block edges
            g.fillStyle = "rgba(255,255,255,.10)";
            g.fillRect(0, 0, T, c * 0.6);
            g.fillStyle = "rgba(0,0,0,.18)";
            g.fillRect(0, T - c * 0.6, T, c * 0.6);
            return cv;
        }

        function buildTiles() {
            tiles = {};
            for (const mat of Object.keys(PAL)) {
                tiles[mat] = [];
                for (let v = 0; v < VARIANTS; v++) tiles[mat].push(makeTile(mat, v));
            }
        }

        // Surface height per column: -1, 0 or +1 rows around groundLine
        function topOf(col) {
            const n = noise1(col * 0.13, 11);
            return n < 0.33 ? -1 : n > 0.72 ? 1 : 0;
        }

        function matAt(col, row) {
            const d = row - topOf(col);
            if (d === 0) return "grass";
            const n = hash(col, row);
            if (d <= 2) return n < 0.22 ? "stone" : "dirt";
            if (d > 3 && n < 0.05) return "lava";
            if (d > 3 && n < 0.08) return "rock";
            return n < 0.5 ? "stone" : "dirt";
        }

        function lastRow() {
            return Math.ceil((H - groundLine) / T);
        }

        function rowAt(y) {
            return Math.floor((y - groundLine) / T);
        }

        // The y of the top of the highest solid block in a column
        function surfaceY(col, now) {
            const end = lastRow();
            for (let row = topOf(col); row <= end; row++) {
                if (isSolid(col, row, now)) return groundLine + row * T;
            }
            return H + T * 6; // dug out all the way down
        }

        function makeSky() {
            const count = Math.round((W * H) / 9000);
            stars = Array.from({ length: count }, (_, i) => ({
                x: hash(i, 1) * W,
                y: hash(i, 2) * (groundLine - T * 2),
                s: hash(i, 3) < 0.85 ? 1 : 2,
                p: hash(i, 4) * Math.PI * 2,
                v: 0.6 + hash(i, 5) * 1.6,
            }));
            // voxel clouds: rows of blocks, widest in the middle
            clouds = Array.from({ length: 5 }, (_, i) => {
                const rows = 3 + Math.floor(hash(i, 21) * 2);
                const shape = [];
                for (let r = 0; r < rows; r++) {
                    const mid = 1 - Math.abs(r - (rows - 1) / 2) / rows;
                    const w = Math.round(4 + mid * (6 + hash(i, 30 + r) * 6));
                    const off = Math.round(hash(i, 40 + r) * 3);
                    shape.push([off, w]);
                }
                return {
                    x: hash(i, 22) * (W + 600) - 300,
                    y: (0.08 + hash(i, 23) * 0.32) * H,
                    k: Math.max(6, Math.round(T / 4)),
                    speed: 4 + hash(i, 24) * 8,
                    shape,
                };
            });
        }

        function resize() {
            const r = hero.getBoundingClientRect();
            const oldT = T;
            const oldGround = groundLine;
            W = Math.max(1, Math.round(r.width));
            H = Math.max(1, Math.round(r.height));
            dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.round(W * dpr);
            canvas.height = Math.round(H * dpr);
            const cell = clamp(Math.round(W / 34 / 8), 3, 6);
            T = cell * 8;
            U = Math.max(2, Math.round(T / 16));
            FT = U * 16;
            const rowsBelow = Math.ceil((H * 0.2) / T);
            groundLine = H - rowsBelow * T;
            // keep the character and the gems where they were in the world
            if (oldGround) {
                const k = T / oldT;
                const moveY = (y) => groundLine + (y - oldGround) * k;
                camX *= k;
                guy.x *= k;
                guy.y = moveY(guy.y);
                for (const d of drops) {
                    d.x *= k;
                    d.y = moveY(d.y);
                }
            }
            buildTiles();
            makeSky();
            draw(performance.now());
        }

        /* -------------------------------------------------- drawing */

        function drawSky(now) {
            const g = ctx.createLinearGradient(0, 0, 0, groundLine);
            g.addColorStop(0, "#04060d");
            g.addColorStop(0.6, "#0a1428");
            g.addColorStop(1, "#13233f");
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);

            const tw = reduceMotion ? 0 : now / 1000;
            for (const s of stars) {
                const a = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(tw * s.v + s.p));
                ctx.fillStyle = `rgba(230,240,255,${a.toFixed(3)})`;
                const x = (((s.x - camX * 0.02) % W) + W) % W;
                ctx.fillRect(Math.round(x), Math.round(s.y), s.s, s.s);
            }

            // pixel moon
            const mx = W * (W < 640 ? 0.84 : 0.82) - camX * 0.01;
            const my = H * (W < 640 ? 0.08 : 0.17);
            const mr = Math.max(18, T * 0.9);
            const glow = ctx.createRadialGradient(mx, my, mr * 0.5, mx, my, mr * 4);
            glow.addColorStop(0, "rgba(180,210,255,.16)");
            glow.addColorStop(1, "rgba(180,210,255,0)");
            ctx.fillStyle = glow;
            ctx.fillRect(mx - mr * 4, my - mr * 4, mr * 8, mr * 8);
            const px = Math.max(3, Math.round(mr / 6));
            for (let y = -mr; y <= mr; y += px) {
                for (let x = -mr; x <= mr; x += px) {
                    if (x * x + y * y > mr * mr) continue;
                    const crater = hash(Math.round(x / px) + 50, Math.round(y / px) + 50) < 0.12;
                    ctx.fillStyle = crater ? "#c9d3e6" : "#eef3ff";
                    ctx.fillRect(Math.round(mx + x), Math.round(my + y), px, px);
                }
            }

            // drifting voxel clouds
            for (const c of clouds) {
                ctx.fillStyle = "rgba(190,210,255,.07)";
                const span = W + 600;
                const cx = ((((c.x - camX * 0.08 + (reduceMotion ? 0 : now / 1000) * c.speed) % span) + span) % span) - 300;
                c.shape.forEach(([off, w], r) => {
                    ctx.fillRect(Math.round(cx + off * c.k), Math.round(c.y + r * c.k), w * c.k, c.k);
                });
            }

            // two layers of rounded hills, like the game's backdrop
            drawHills(0.12, groundLine - T * 1.2, T * 2.4, "#0c1c14", 5);
            drawHills(0.25, groundLine - T * 0.3, T * 1.6, "#10261a", 9);
        }

        function drawHills(parallax, base, amp, color, seed) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(0, H);
            const off = camX * parallax;
            for (let x = 0; x <= W + 8; x += 8) {
                const n = noise1((x + off) / (T * 9), seed);
                ctx.lineTo(x, base - n * amp);
            }
            ctx.lineTo(W, H);
            ctx.closePath();
            ctx.fill();
        }

        function drawGround(now) {
            const firstCol = Math.floor(camX / T);
            const lastCol = Math.ceil((camX + W) / T);
            const end = lastRow();
            for (let col = firstCol; col <= lastCol; col++) {
                const top = topOf(col);
                const x = Math.round(col * T - camX);
                for (let row = top; row <= end; row++) {
                    const y = groundLine + row * T;
                    const key = col + "," + row;
                    const brokeAt = broken.get(key);
                    const since = brokeAt === undefined ? Infinity : now - brokeAt;
                    if (since < REGROW_MS) {
                        // a hole: open sky at the surface, cave wall below
                        if (row > top) ctx.drawImage(tiles.cave[Math.abs(col * 7 + row) % VARIANTS], x, y, T, T);
                        continue;
                    }
                    const mat = matAt(col, row);
                    const img = tiles[mat][Math.abs(col * 31 + row * 17) % VARIANTS];
                    if (since < REGROW_MS + POP_MS) {
                        // grow back with a little pop
                        const k = 0.55 + 0.45 * ((since - REGROW_MS) / POP_MS);
                        const s = T * k;
                        ctx.drawImage(img, x + (T - s) / 2, y + (T - s) / 2, s, s);
                    } else {
                        if (brokeAt !== undefined) broken.delete(key);
                        ctx.drawImage(img, x, y, T, T);
                    }
                }
            }

            // the game darkens with depth
            const shade = ctx.createLinearGradient(0, groundLine + T, 0, H);
            shade.addColorStop(0, "rgba(3,4,8,0)");
            shade.addColorStop(1, "rgba(3,4,8,.72)");
            ctx.fillStyle = shade;
            ctx.fillRect(0, groundLine + T, W, H - groundLine);

            // the whole ground is a little dimmer at night
            ctx.fillStyle = "rgba(8,14,30,.28)";
            ctx.fillRect(0, groundLine - T, W, H - groundLine + T);

            if (hover && isSolid(hover.col, hover.row, now)) {
                const x = Math.round(hover.col * T - camX);
                const y = groundLine + hover.row * T;
                ctx.strokeStyle = "rgba(255,255,255,.85)";
                ctx.lineWidth = 2;
                ctx.strokeRect(x + 1, y + 1, T - 2, T - 2);
            }
        }

        // Each pile glows the colour of its biggest gem, then its gems stand
        // on the ground: the biggest in the middle, the rest leaning on it
        // left and right (engine/pixel-style.js drawGemPile)
        function drawGems(now) {
            const r = DROP.radius * T;
            for (const d of drops) {
                const x = d.x - camX;
                if (x < -T * 2 || x > W + T * 2) continue;
                const pieces = gemPieces(d.amount);
                const top = pieces[0];
                const rank = GEM_TIERS.length - 1 - GEM_TIERS.indexOf(top);
                const gr = T * (0.55 + rank * 0.09);
                const glow = ctx.createRadialGradient(x, d.y, 0, x, d.y, gr);
                glow.addColorStop(0, `rgba(${top.glow},.32)`);
                glow.addColorStop(1, `rgba(${top.glow},0)`);
                ctx.save();
                ctx.globalCompositeOperation = "lighter";
                ctx.fillStyle = glow;
                ctx.fillRect(x - gr, d.y - gr, gr * 2, gr * 2);
                ctx.restore();

                const placed = [];
                let left = 0;
                let right = 0;
                pieces.forEach((tier, i) => {
                    const icon = tierSprite(tier);
                    const w = icon.width * U;
                    let cx;
                    if (i === 0) {
                        cx = 0;
                        left = -w / 2;
                        right = w / 2;
                    } else if (i % 2 === 1) {
                        cx = right + w * 0.15;
                        right = cx + w / 2;
                    } else {
                        cx = left - w * 0.15;
                        left = cx - w / 2;
                    }
                    placed.push({ tier, icon, cx, w, h: icon.height * U });
                });
                const shift = -(left + right) / 2;
                const ground = d.y + r;
                placed.forEach((p, i) => {
                    const gx = Math.round(x + shift + p.cx - p.w / 2);
                    const gy = Math.round(ground - p.h);
                    ctx.drawImage(p.icon, gx, gy, p.w, p.h);
                    if (p.tier.twinkle) drawTwinkle(gx, gy, p.w, p.h, now, i);
                });
            }
        }

        // the big gems glint now and then
        function drawTwinkle(gx, gy, w, h, now, i) {
            const t = (now * 0.001 + i * 0.37) % 1.8;
            if (t > 0.3) return;
            const spot = Math.floor((now * 0.001 + i * 0.37) / 1.8) + i;
            const px = gx + Math.round((w * (0.25 + 0.5 * hash(spot, 11))) / U) * U;
            const py = gy + Math.round((h * (0.15 + 0.3 * hash(spot, 29))) / U) * U;
            const arm = t < 0.1 || t > 0.2 ? 1 : 2;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(px, py, U, U);
            for (let a = 1; a <= arm; a++) {
                ctx.fillRect(px - a * U, py, U, U);
                ctx.fillRect(px + a * U, py, U, U);
                ctx.fillRect(px, py - a * U, U, U);
                ctx.fillRect(px, py + a * U, U, U);
            }
        }

        function lookTarget() {
            if (pointer.x == null) return { x: (guy.x + guy.facing * 3 * FT) / FT, y: (guy.y - FT) / FT };
            return { x: (camX + pointer.x) / FT, y: pointer.y / FT };
        }

        function drawGuy(now) {
            if (!guy.fig || guy.mode === "waiting") return;
            const punching = now - guy.punchStart < PUNCH_MS;
            const out = Figure.renderFigure(guy.fig, LOOK, {
                footX: guy.x / FT,
                footY: guy.y / FT,
                vx: guy.vx / FT,
                vy: guy.onGround ? 0 : guy.vy / FT,
                onGround: guy.onGround,
                facing: guy.facing,
                turnFrom: guy.facing,
                turnProgress: 1,
                punching,
                swing: punching ? (now - guy.punchStart) / PUNCH_MS : 0,
                punchAt: punching ? guy.punchAt : null,
                lookAt: lookTarget(),
                tool: "sword",
                cape: true,
            }, now);
            Figure.blit(ctx, out, Math.round(guy.x - camX), Math.round(guy.y), U);
        }

        function drawFloaters() {
            ctx.save();
            ctx.textAlign = "center";
            ctx.font = `700 ${Math.max(14, Math.round(T * 0.42))}px "Bricolage Grotesque", system-ui, sans-serif`;
            for (const f of floaters) {
                ctx.globalAlpha = clamp(1.4 - f.t / 0.9, 0, 1);
                const x = Math.round(f.x - camX);
                const y = Math.round(f.y - f.t * T * 0.9);
                ctx.fillStyle = "rgba(0,0,0,.55)";
                ctx.fillText(f.text, x + 1, y + 2);
                ctx.fillStyle = "#e8fbff";
                ctx.fillText(f.text, x, y);
            }
            ctx.restore();
        }

        function draw(now) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.imageSmoothingEnabled = false;
            drawSky(now);
            drawGround(now);
            drawGems(now);
            drawGuy(now);

            for (const p of particles) {
                ctx.globalAlpha = clamp(p.life / 0.5, 0, 1);
                ctx.fillStyle = p.color;
                ctx.fillRect(Math.round(p.x - camX), Math.round(p.y), p.size, p.size);
            }
            ctx.globalAlpha = 1;
            drawFloaters();
        }

        /* -------------------------------------------------- simulation */

        function isSolid(col, row, now) {
            if (row < topOf(col)) return false;
            const t = broken.get(col + "," + row);
            return t === undefined || now - t >= REGROW_MS;
        }

        // Break a block (the visitor's click or the character's punch): bits
        // fly, and it may drop gems
        function breakTile(col, row) {
            const now = performance.now();
            if (!isSolid(col, row, now)) return false;
            broken.set(col + "," + row, now);

            const mat = matAt(col, row);
            const cx = col * T + T / 2;
            const cy = groundLine + row * T + T / 2;
            const pal = PAL[mat === "grass" ? "dirt" : mat];
            const size = Math.max(3, Math.round(T / 8));
            for (let i = 0; i < 16; i++) {
                particles.push({
                    x: cx + (Math.random() - 0.5) * T * 0.7,
                    y: cy + (Math.random() - 0.5) * T * 0.7,
                    vx: (Math.random() - 0.5) * 380,
                    vy: -160 - Math.random() * 380,
                    g: 1400,
                    life: 0.6 + Math.random() * 0.5,
                    size,
                    color: pal[Math.floor(Math.random() * pal.length)],
                });
            }
            rollLoot(col, row, now);
            if (!running) draw(now);
            return true;
        }

        // The game's roll: one entry by weight; gems come out 1 to 3 at a time
        function rollLoot(col, row, now) {
            const total = BREAK_LOOT.reduce((s, e) => s + e.weight, 0);
            let r = Math.random() * total;
            let entry = BREAK_LOOT[BREAK_LOOT.length - 1];
            for (const e of BREAK_LOOT) {
                r -= e.weight;
                if (r < 0) {
                    entry = e;
                    break;
                }
            }
            if (entry.kind !== "gems") return; // blocks and seeds aren't shown here
            drops.push({
                x: (col + 0.5 + rand(-0.08, 0.08)) * T,
                y: groundLine + (row + 0.35) * T,
                vx: rand(-2.2, 2.2) * T,
                vy: rand(-5.2, -2.4) * T,
                amount: randInt(entry.min, entry.max),
                pickupAt: now + DROP.pickupDelay,
            });
        }

        function updateDrops(dt, now) {
            const r = DROP.radius * T;
            const kept = [];
            const guyHere = guy.fig && guy.mode !== "waiting";
            const gx = guy.x;
            const gy = guy.y - 0.55 * FT; // the character's middle
            for (const d of drops) {
                // sideways, bouncing back off a wall
                const nx = d.x + d.vx * dt;
                if (isSolid(Math.floor((nx + Math.sign(d.vx || 1) * r) / T), rowAt(d.y), now)) d.vx *= -0.3;
                else d.x = nx;

                // down, bouncing on the ground until it settles
                d.vy += DROP.gravity * T * dt;
                const oldFoot = rowAt(d.y + r);
                d.y += d.vy * dt;
                const newFoot = rowAt(d.y + r);
                const col = Math.floor(d.x / T);
                if (d.vy >= 0) {
                    for (let row = Math.min(oldFoot + 1, newFoot); row <= newFoot; row++) {
                        if (!isSolid(col, row, now)) continue;
                        d.y = groundLine + row * T - r - 0.01;
                        d.vy *= -0.26;
                        d.vx *= 0.82;
                        if (Math.abs(d.vy) < 0.6 * T) d.vy = 0;
                        break;
                    }
                }
                // a block that grows back where a gem lies lifts it out on top
                while (isSolid(col, rowAt(d.y), now)) d.y = groundLine + rowAt(d.y) * T - r - 0.01;
                d.vx *= Math.pow(0.992, dt * 60);

                if (d.y > H + T * 2 || d.x - camX < -T * 3) continue; // gone

                // walked over: picked up
                if (guyHere && now >= d.pickupAt && Math.hypot(d.x - gx, d.y - gy) < DROP.pickup * FT) {
                    collect(d);
                    continue;
                }

                // gems that come to rest in one spot pile up into one drop,
                // so enough of them turn into the next bigger gem
                if (d.vy === 0) {
                    const pile = kept.find((o) => o.vy === 0 &&
                        Math.abs(o.x - d.x) < DROP.mergeX * T && Math.abs(o.y - d.y) < DROP.mergeY * T);
                    if (pile) {
                        const before = pile.amount;
                        pile.amount += d.amount;
                        pile.pickupAt = Math.min(pile.pickupAt, d.pickupAt);
                        onMerge(pile, before, d.amount);
                        continue;
                    }
                }
                kept.push(d);
            }
            drops.length = 0;
            drops.push(...kept);
        }

        // A pile that turned into a bigger gem flashes with sparkles
        function onMerge(pile, kept, added) {
            const total = kept + added;
            if (gemPieceCount(total) >= gemPieceCount(kept) + gemPieceCount(added)) return;
            const tier = gemBreakdown(total)[0].tier;
            const colors = tier.pal.L.concat(tier.pal.H);
            for (let i = 0; i < 14; i++) {
                particles.push({
                    x: pile.x + rand(-0.3, 0.3) * T,
                    y: pile.y - 0.1 * T + rand(-0.3, 0.3) * T,
                    vx: rand(-1.2, 1.2) * T,
                    vy: rand(-2.4, -0.6) * T,
                    g: 4 * T,
                    life: 0.5 + Math.random() * 0.4,
                    size: Math.max(2, U),
                    color: colors[i % colors.length],
                });
            }
        }

        function collect(d) {
            gemsCollected += d.amount;
            haulCount.textContent = gemsCollected.toLocaleString("en-US");
            if (haul.hidden) haul.hidden = false;
            haul.classList.remove("bump");
            void haul.offsetWidth; // restart the bump animation
            haul.classList.add("bump");
            floaters.push({ x: d.x, y: d.y - T * 0.35, text: "+" + d.amount, t: 0 });
        }

        // Half the character's footprint, for standing on edges (px)
        const halfWidth = () => 0.28 * FT;

        // The highest ground under either side of the feet
        function floorUnder(x, now) {
            const hw = halfWidth();
            return Math.min(surfaceY(Math.floor((x - hw) / T), now), surfaceY(Math.floor((x + hw) / T), now));
        }

        // The nearest gem pile that's settled within range of x
        function gemNear(x, range) {
            let best = null;
            for (const d of drops) {
                if (d.vy !== 0 || Math.abs(d.x - x) > range) continue;
                if (!best || Math.abs(d.x - x) < Math.abs(best.x - x)) best = d;
            }
            return best;
        }

        function updateGuy(dt, now) {
            if (!guy.fig) return;
            if (guy.mode === "waiting") {
                guy.wait -= dt;
                if (guy.wait > 0) return;
                // in from the left, just off screen (or already standing
                // there, with reduced motion)
                guy.x = reduceMotion ? camX + W * 0.3 : camX - FT;
                guy.y = floorUnder(guy.x, now);
                Object.assign(guy, { vx: 0, vy: 0, onGround: true, facing: 1, mode: reduceMotion ? "following" : "coming" });
                guy.fig = Figure.createFigure();
            }

            // where to go
            const pointerX = pointer.x == null ? null : camX + clamp(pointer.x, T, W - T);
            let targetX = guy.x;
            let stop = 4;
            if (guy.mode === "coming") {
                targetX = camX + W * 0.3;
            } else if (guy.mode === "following" && !reduceMotion) {
                const home = pointerX == null ? camX + W * 0.3 : pointerX;
                const gem = gemNear(home, T * 4) || gemNear(guy.x, T * 2.5);
                if (gem) {
                    targetX = gem.x;
                    stop = 2;
                } else {
                    targetX = home;
                    stop = pointerX == null ? 4 : 0.45 * FT; // stand beside the pointer, not on it
                }
            }

            // run there, easing in as it gets close
            const dx = targetX - guy.x;
            const want = Math.abs(dx) > stop ? Math.sign(dx) * Math.min(RUN * FT, (Math.abs(dx) - stop) * 5 + FT) : 0;
            guy.vx += (want - guy.vx) * Math.min(1, dt * 10);
            if (want === 0 && Math.abs(guy.vx) < 3) guy.vx = 0;

            if (guy.mode === "coming" && Math.abs(dx) <= stop + 2 && guy.onGround) {
                guy.mode = "punching";
                guy.punches = 3;
                guy.nextPunchAt = now + 250;
                guy.facing = 1;
            }

            // sideways, jumping up onto anything higher
            if (guy.vx !== 0) {
                const dir = Math.sign(guy.vx);
                const nx = guy.x + guy.vx * dt;
                const aheadTop = surfaceY(Math.floor((nx + dir * halfWidth()) / T), now);
                if (aheadTop < guy.y - 1) {
                    if (guy.onGround) {
                        const need = guy.y - aheadTop + 0.3 * T;
                        guy.vy = -Math.sqrt(2 * GRAVITY * FT * need);
                        guy.onGround = false;
                    }
                    if (guy.y <= aheadTop + 1) guy.x = nx; // cleared it
                } else {
                    guy.x = nx;
                }
                if (Math.abs(guy.vx) > 6) guy.facing = dir;
            } else if (pointerX != null && guy.mode === "following" && Math.abs(pointerX - guy.x) > T * 0.2) {
                guy.facing = Math.sign(pointerX - guy.x); // face the pointer
            }

            // up and down
            const floor = floorUnder(guy.x, now);
            if (guy.onGround) {
                if (floor > guy.y + 1) guy.onGround = false; // walked off an edge, or the block underneath broke
                else guy.y = floor; // (or grew back under the feet)
            }
            if (!guy.onGround) {
                guy.vy += GRAVITY * FT * dt;
                guy.y += guy.vy * dt;
                if (guy.vy >= 0 && guy.y >= floor) {
                    guy.y = floor;
                    guy.vy = 0;
                    guy.onGround = true;
                }
            }

            // fell out of the world, or drifted off the left edge: come back
            // in a moment
            if (guy.y > H + T * 3 || guy.x - camX < -FT * 3) {
                guy.mode = "waiting";
                guy.wait = 1.2;
                return;
            }

            // punch the block in front, then the one under it, and so on
            if (guy.mode === "punching" && guy.onGround && now >= guy.nextPunchAt) {
                if (guy.punches <= 0) {
                    guy.mode = "following";
                } else {
                    const col = Math.floor(guy.x / T) + guy.facing;
                    let row = topOf(col);
                    const end = lastRow();
                    while (row <= end && !isSolid(col, row, now)) row++;
                    const top = groundLine + row * T;
                    if (row > end || top > guy.y + 2.2 * T) {
                        guy.mode = "following";
                    } else {
                        guy.punchStart = now;
                        guy.punchCell = { col, row };
                        guy.punchAt = { x: ((col + 0.5) * T) / FT, y: (top + 0.5 * T) / FT };
                        guy.hit = false;
                        guy.punches--;
                        guy.nextPunchAt = now + 560;
                    }
                }
            }
            // the hit lands partway through the swing
            if (!guy.hit && now - guy.punchStart >= PUNCH_MS * 0.45) {
                guy.hit = true;
                breakTile(guy.punchCell.col, guy.punchCell.row);
            }
        }

        function step(dt, now) {
            if (!reduceMotion) camX += dt * 9;

            for (let i = particles.length - 1; i >= 0; i--) {
                const p = particles[i];
                p.vy += p.g * dt;
                p.x += p.vx * dt;
                p.y += p.vy * dt;
                p.life -= dt;
                if (p.life <= 0) particles.splice(i, 1);
            }
            for (let i = floaters.length - 1; i >= 0; i--) {
                floaters[i].t += dt;
                if (floaters[i].t > 1.3) floaters.splice(i, 1);
            }

            updateGuy(dt, now);
            updateDrops(dt, now);
        }

        function tileAt(clientX, clientY) {
            const r = canvas.getBoundingClientRect();
            const x = clientX - r.left;
            const y = clientY - r.top;
            if (y < groundLine - T) return null;
            return { col: Math.floor((x + camX) / T), row: Math.floor((y - groundLine) / T) };
        }

        function trackPointer(e) {
            const r = canvas.getBoundingClientRect();
            pointer.x = e.clientX - r.left;
            pointer.y = e.clientY - r.top;
        }

        canvas.addEventListener("pointerdown", (e) => {
            trackPointer(e); // on a touch screen, the character comes to the tap
            const t = tileAt(e.clientX, e.clientY);
            if (t) breakTile(t.col, t.row);
        });

        window.addEventListener("pointermove", (e) => {
            if (e.pointerType === "mouse") trackPointer(e);
        }, { passive: true });

        canvas.addEventListener("pointermove", (e) => {
            if (e.pointerType !== "mouse") return;
            const t = tileAt(e.clientX, e.clientY);
            hover = t;
            canvas.style.cursor = t && isSolid(t.col, t.row, performance.now()) ? "pointer" : "default";
        });
        canvas.addEventListener("pointerleave", () => { hover = null; });

        function frame(now) {
            if (!running) return;
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            step(dt, now);
            draw(now);
            requestAnimationFrame(frame);
        }

        function setRunning(on) {
            if (on === running) return;
            running = on;
            if (on) {
                last = performance.now();
                requestAnimationFrame(frame);
            }
        }

        // only animate while the section is on screen and the tab is visible
        // (it starts below the fold, so it waits to be scrolled to)
        let heroVisible = false;
        new IntersectionObserver(([entry]) => {
            heroVisible = entry.isIntersecting;
            setRunning(heroVisible && !document.hidden);
        }).observe(hero);
        document.addEventListener("visibilitychange", () => setRunning(heroVisible && !document.hidden));

        let resizeTimer = 0;
        new ResizeObserver(() => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(resize, 120);
        }).observe(hero);
        resize();
    }

    /* ========================================================= 3. WORDMARK */

    const section = document.getElementById("everworlds");
    const letters = section ? [...section.querySelectorAll(".ew-ch")] : [];
    if (letters.length && !reduceMotion) {
        const h = letters.map(() => 0);
        const target = letters.map(() => 0);
        let pointer = null;
        let lastMove = -1e9;
        let looping = false;
        let visible = false;

        if (finePointer) {
            window.addEventListener("pointermove", (e) => {
                pointer = { x: e.clientX, y: e.clientY };
                lastMove = performance.now();
            }, { passive: true });
            document.addEventListener("pointerleave", () => { pointer = null; });
        }

        function tick(now) {
            if (!visible) { looping = false; return; }
            const active = pointer && now - lastMove < 2500;
            if (active) {
                letters.forEach((el, i) => {
                    const r = el.getBoundingClientRect();
                    const d = Math.hypot(pointer.x - (r.left + r.width / 2), pointer.y - (r.top + r.height / 2));
                    target[i] = clamp(1 - d / (r.height * 0.95), 0, 1);
                });
            } else {
                // idle: a wave rolls through the letters every few seconds
                const cycle = (now / 1000) % 5.5;
                const pos = cycle / 1.6 * (letters.length + 2) - 1;
                letters.forEach((_, i) => { target[i] = clamp(1 - Math.abs(i - pos) / 1.3, 0, 1); });
            }
            letters.forEach((el, i) => {
                const next = h[i] + (target[i] - h[i]) * 0.16;
                if (Math.abs(next - h[i]) > 0.001) {
                    h[i] = next;
                    el.style.setProperty("--h", next.toFixed(3));
                }
            });
            requestAnimationFrame(tick);
        }

        new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (visible && !looping) {
                looping = true;
                requestAnimationFrame(tick);
            }
        }).observe(section);
    }
})();
