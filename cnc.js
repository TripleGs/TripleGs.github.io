/* ==========================================================================
   Adam Goss CNC Woodcraft — the top of adamgosscncwoodcraft.web.app, as a
   section of this page. Ported from AdamGossCNCWoodcraft/js/main.js:

   - board:  live wood grain behind the section — long lines running the width
             of the board, with cathedral arches and knots in it. The grain
             parts around the cursor, and a click sends a ripple through it.
   - name:   the letters swell as the cursor passes and fill with photos of
             his work (assets/cnc/work).
   - laser:  when the section comes into view, a red laser engraves the line
             under the name, letter by letter, then switches off for good.

   On his site the board sits behind the whole page; here it's laid out in the
   section's own coordinates. It runs only while the section is on screen,
   and drops to 30 frames a second when the grain is just drifting.
   ========================================================================== */
(() => {
    'use strict';

    const root = document.getElementById('cnc');
    if (!root) return;

    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const $ = (s, r = root) => r.querySelector(s);
    const $$ = (s, r = root) => [...r.querySelectorAll(s)];
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;

    // the photos that show through the letters
    const PHOTOS = [
        '01-ford-galaxie-500-flag', '02-felix-chevrolet-sign', '03-brick-dice-tower',
        '04-we-the-people-flag', '05-dont-tread-on-me', '06-1776-flag',
        '07-dungeons-and-dragons-sign', '08-harley-davidson-plaque', '09-castle-dice-tower',
        '10-art-supply-caddy',
    ].map(f => `assets/cnc/work/${f}.webp`);

    /* ------------------------------------------------------------ pointer */
    const OFF = -99999;
    const pointer = { x: OFF, y: OFF, moved: 0 };
    const track = e => {
        pointer.x = e.clientX;
        pointer.y = e.clientY;
        pointer.moved = performance.now();
    };
    addEventListener('pointermove', track, { passive: true });
    addEventListener('pointerdown', track, { passive: true });
    const release = e => {
        if (e.pointerType !== 'mouse') { pointer.x = OFF; pointer.y = OFF; }
    };
    addEventListener('pointerup', release, { passive: true });
    addEventListener('pointercancel', release, { passive: true });
    document.documentElement.addEventListener('mouseleave', () => { pointer.x = OFF; pointer.y = OFF; });

    /* ------------------------------------------------- Perlin noise (3D) */
    const perm = new Uint8Array(512);
    {
        const p = Array.from({ length: 256 }, (_, i) => i);
        for (let i = 255; i > 0; i--) {
            const j = (Math.random() * (i + 1)) | 0;
            [p[i], p[j]] = [p[j], p[i]];
        }
        for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
    }
    const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
    const grad = (h, x, y, z) => {
        h &= 15;
        const u = h < 8 ? x : y;
        const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
        return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
    };
    function noise3(x, y, z) {
        const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
        const X = fx & 255, Y = fy & 255, Z = fz & 255;
        x -= fx; y -= fy; z -= fz;
        const u = fade(x), v = fade(y), w = fade(z);
        const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z;
        const B = perm[X + 1] + Y, BA = perm[B] + Z, BB = perm[B + 1] + Z;
        return lerp(
            lerp(lerp(grad(perm[AA], x, y, z), grad(perm[BA], x - 1, y, z), u),
                lerp(grad(perm[AB], x, y - 1, z), grad(perm[BB], x - 1, y - 1, z), u), v),
            lerp(lerp(grad(perm[AA + 1], x, y, z - 1), grad(perm[BA + 1], x - 1, y, z - 1), u),
                lerp(grad(perm[AB + 1], x, y - 1, z - 1), grad(perm[BB + 1], x - 1, y - 1, z - 1), u), v),
            w);
    }

    const canvas = $('.cnc-board');
    const ctx = canvas.getContext('2d');
    const name = $('.cnc-name');
    const engrave = $('.cnc-engrave');

    // Photos for the letters, loaded once the page has. A letter only takes a
    // photo that has finished loading, so it never fades to nothing.
    const ready = [];
    let photoI = 0;
    const preload = () => PHOTOS.forEach(src => {
        const abs = new URL(src, document.baseURI).href;
        const im = new Image();
        im.onload = () => ready.push(`url("${abs}")`);
        im.src = abs;
    });
    if (document.readyState === 'complete') setTimeout(preload, 250);
    else addEventListener('load', () => setTimeout(preload, 250), { once: true });

    // Split the name into letters (the h2 keeps its aria-label).
    const chars = [];
    let n = 0;
    $$('.cnc-word', name).forEach(word => {
        const text = word.textContent;
        word.textContent = '';
        for (const c of text) {
            const s = document.createElement('span');
            s.className = 'cnc-ch';
            s.textContent = c;
            s.setAttribute('aria-hidden', 'true');
            s.style.setProperty('--n', n++);
            word.appendChild(s);
            chars.push({ el: s, cx: 0, cy: 0, h: 0, shown: -1, hot: false, photo: false });
        }
    });

    // Everything is placed in the section's own coordinates.
    let W = 0, H = 0, dpr = 1, cell = 14, cols = 0, rows = 0;
    let field = new Float32Array(0);
    let fontSize = 100;
    let amp = 0, zt = Math.random() * 50, dirty = true, lastTop = 1e9, lastDraw = 0;
    const engraved = { l: 0, t: 0 };   // where the engraving canvas sits in the section

    function measure() {
        const rr = root.getBoundingClientRect();
        fontSize = parseFloat(getComputedStyle(name).fontSize) || 100;
        chars.forEach(c => {
            const r = c.el.getBoundingClientRect();
            c.cx = r.left - rr.left + r.width / 2;
            c.cy = r.top - rr.top + r.height / 2;
        });
        const r = engrave.getBoundingClientRect();
        engraved.l = r.left - rr.left - PAD;
        engraved.t = r.top - rr.top - PAD;
        buildEngraving(r);
    }

    // ---------------------------------------------------------- the board
    // The grain is the set of contour lines of u(x, y) = y + D(x, y): the
    // height in the section plus a gentle displacement. Because y dominates,
    // each line runs the width of the board and no two lines cross, like the
    // growth rings in a sawn plank. Where D rises steeply the lines fold into
    // closed loops: the cathedral arches and the knots.
    let SP = 11;
    let cathedrals = [], knots = [];
    let laidW = -1, laidH = -1;
    function layout() {
        if (W === laidW && H === laidH) return;
        laidW = W;
        laidH = H;
        const rnd = (a, b) => a + Math.random() * (b - a);
        const narrow = W < 700;
        SP = narrow ? 9 : 11;
        const arch = cy => {
            const h = rnd(34, 50) * (narrow ? 0.8 : 1);
            const dir = Math.random() < 0.5 ? 1 : -1;
            return {
                cy, dir, h, a: h * rnd(2, 2.6), len: W * rnd(0.3, 0.5), bend: rnd(-28, 28),
                tip: W * (dir > 0 ? rnd(0.55, 0.85) : rnd(0.15, 0.45)),
            };
        };
        const knot = (x, y) => {
            const ry = rnd(12, 19);
            return { x, y, rx: ry * rnd(2, 2.5), ry, a: ry * rnd(2.5, 3.2) };
        };
        const knotY = () => H * (Math.random() < 0.5 ? rnd(0.3, 0.42) : rnd(0.58, 0.7));
        // one arch above the name and one below, so they frame it, and a
        // knot out toward each side
        cathedrals = narrow
            ? [arch(H * rnd(0.7, 0.84))]
            : [arch(H * rnd(0.12, 0.26)), arch(H * rnd(0.72, 0.86))];
        knots = [knot(W * rnd(0.05, 0.2), knotY())];
        if (!narrow) knots.push(knot(W * rnd(0.8, 0.95), knotY()));
    }

    function resize() {
        const w = root.clientWidth, h = root.clientHeight;
        const d = Math.min(devicePixelRatio || 1, 2);
        if (w !== W || h !== H || d !== dpr) {
            W = w; H = h; dpr = d;
            canvas.width = Math.round(W * dpr);
            canvas.height = Math.round(H * dpr);
            if (fx) { fx.width = canvas.width; fx.height = canvas.height; }
            cell = clamp(Math.round(Math.sqrt((W * H) / 12000)), 8, 12);
            cols = Math.ceil(W / cell) + 1;
            rows = Math.ceil(H / cell) + 2;
            field = new Float32Array(cols * rows);
        }
        layout();
        measure();
        dirty = true;
    }

    // Click the board and a ripple runs out through the grain.
    const ripples = [];
    const RIPPLE_MS = 2600;
    root.addEventListener('click', e => {
        if (e.target.closest('a, button')) return;
        const r = root.getBoundingClientRect();
        ripples.push({ x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() });
        if (ripples.length > 4) ripples.shift();
    });

    // Each grain line keeps a weight: mostly fine, some heavier, a few bold.
    const weights = new Int8Array(4096).fill(-1);
    function weightOf(k) {
        const i = ((k % 4096) + 4096) % 4096;
        if (weights[i] < 0) {
            const f = Math.sin(i * 127.1 + 311.7) * 43758.5453;
            const r = f - Math.floor(f);
            weights[i] = r < 0.6 ? 0 : r < 0.88 ? 1 : 2;
        }
        return weights[i];
    }

    // ------------------------------------------------------------ the laser
    // It traces the outline of each letter in turn, and as it closes a letter
    // that letter burns in (glowing hot, then cooling to brown). Between
    // outlines it hops across with the beam off. When the last letter is
    // done it fades out where it stopped, for good. Each letter is drawn on
    // its own small canvas, and its outlines are found from those pixels with
    // marching squares: that is the path the laser follows.
    const PAD = 14;
    const RS = 3;
    const ENGRAVE_DELAY = 700, TRACE_MS = 3600, COOL_MS = 800, FADE_MS = 300, TRAIL_MS = 120;
    const INK = '#4a230c', HOT = '#ff3b14';
    const ecv = reduce ? null : document.createElement('canvas');
    const ectx = ecv && ecv.getContext('2d');
    if (ectx) {
        ecv.className = 'cnc-engrave-canvas';
        ecv.setAttribute('aria-hidden', 'true');
        engrave.appendChild(ecv);
        engrave.classList.add('has-canvas');
    }
    let glyphs = [], route = [], routeEnd = 0, built = '', eW = 0, eH = 0;

    function traceOutlines(data, w, h) {
        const T = 128;
        const at = (x, y) => data[(y * w + x) * 4 + 3];
        const pts = new Map(), adj = new Map();
        const hEdge = (x, y) => {
            const id = 2 * (y * w + x);
            if (!pts.has(id)) { const a = at(x, y), b = at(x + 1, y); pts.set(id, [x + (T - a) / (b - a), y]); }
            return id;
        };
        const vEdge = (x, y) => {
            const id = 2 * (y * w + x) + 1;
            if (!pts.has(id)) { const a = at(x, y), b = at(x, y + 1); pts.set(id, [x, y + (T - a) / (b - a)]); }
            return id;
        };
        const join = (p, q) => {
            if (!adj.has(p)) adj.set(p, []);
            if (!adj.has(q)) adj.set(q, []);
            adj.get(p).push(q);
            adj.get(q).push(p);
        };
        for (let y = 0; y < h - 1; y++) {
            for (let x = 0; x < w - 1; x++) {
                const c = (at(x, y) >= T ? 8 : 0) | (at(x + 1, y) >= T ? 4 : 0) |
                    (at(x + 1, y + 1) >= T ? 2 : 0) | (at(x, y + 1) >= T ? 1 : 0);
                if (c === 0 || c === 15) continue;
                const top = () => hEdge(x, y), bottom = () => hEdge(x, y + 1);
                const left = () => vEdge(x, y), right = () => vEdge(x + 1, y);
                switch (c) {
                    case 1: case 14: join(left(), bottom()); break;
                    case 2: case 13: join(bottom(), right()); break;
                    case 3: case 12: join(left(), right()); break;
                    case 4: case 11: join(top(), right()); break;
                    case 6: case 9: join(top(), bottom()); break;
                    case 7: case 8: join(top(), left()); break;
                    case 5: join(top(), left()); join(bottom(), right()); break;
                    case 10: join(top(), right()); join(left(), bottom()); break;
                }
            }
        }
        const seen = new Set(), out = [];
        for (const start of adj.keys()) {
            if (seen.has(start)) continue;
            const poly = [];
            let prev = -1, cur = start;
            while (cur !== undefined && !seen.has(cur)) {
                seen.add(cur);
                const p = pts.get(cur), last = poly[poly.length - 1];
                if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1.5) poly.push(p);
                const nb = adj.get(cur);
                const next = nb[0] !== prev ? nb[0] : nb[1];
                prev = cur;
                cur = next;
            }
            if (poly.length > 6) out.push(poly);
        }
        return out;
    }

    function buildEngraving(r) {
        if (!ectx) return;
        const cs = getComputedStyle(engrave);
        const size = parseFloat(cs.fontSize);
        const key = `${size}|${r.width}|${r.height}|${dpr}`;
        if (key === built) return;
        built = key;
        eW = r.width + PAD * 2;
        eH = r.height + PAD * 2;
        ecv.width = Math.round(eW * dpr);
        ecv.height = Math.round(eH * dpr);

        const font = `${cs.fontWeight} ${size}px ${cs.fontFamily}`;
        const ls = parseFloat(cs.letterSpacing) || 0;
        const text = $('.cnc-engrave-text').textContent;
        ectx.font = font;
        const m = ectx.measureText(text);
        const asc = m.fontBoundingBoxAscent || size * 0.95;
        const desc = m.fontBoundingBoxDescent || size * 0.3;
        const textW = m.width + ls * (text.length - 1);
        const x0 = PAD + (r.width - textW) / 2;
        const base = PAD + r.height / 2 + (asc - desc) / 2;
        const side = size * 0.25, top = asc + size * 0.1, gh = asc + desc + size * 0.2;

        glyphs = [];
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (!ch.trim()) continue;
            const gx = x0 + ectx.measureText(text.slice(0, i)).width + ls * i - side;
            const gy = base - top;
            const gw = ectx.measureText(ch).width + side * 2;
            const img = document.createElement('canvas');
            img.width = Math.ceil(gw * RS);
            img.height = Math.ceil(gh * RS);
            const g = img.getContext('2d');
            g.scale(RS, RS);
            g.font = font;
            g.fillStyle = INK;
            g.fillText(ch, side, top);
            const outlines = traceOutlines(g.getImageData(0, 0, img.width, img.height).data, img.width, img.height)
                .map(o => o.map(([px, py]) => [gx + px / RS, gy + py / RS]));
            const tint = colour => {
                const c = document.createElement('canvas');
                c.width = img.width;
                c.height = img.height;
                const t = c.getContext('2d');
                t.drawImage(img, 0, 0);
                t.globalCompositeOperation = 'source-in';
                t.fillStyle = colour;
                t.fillRect(0, 0, c.width, c.height);
                return c;
            };
            glyphs.push({
                img, hot: tint(HOT), light: tint('rgba(255,255,255,.9)'),
                x: gx, y: gy, w: img.width / RS, h: img.height / RS, outlines, done: 0,
            });
        }

        // The route: each letter's outlines in turn (outside first, then any
        // holes), each started at the point nearest the laser, with a quick
        // hop between them. Tracing takes TRACE_MS in all; hops go 4x as fast.
        let traceLen = 0;
        const length = o => {
            let s = 0;
            for (let k = 1; k < o.length; k++) s += Math.hypot(o[k][0] - o[k - 1][0], o[k][1] - o[k - 1][1]);
            return s + Math.hypot(o[0][0] - o[o.length - 1][0], o[0][1] - o[o.length - 1][1]);
        };
        glyphs.forEach(gl => gl.outlines.forEach(o => { traceLen += length(o); }));
        const speed = traceLen / TRACE_MS, hopSpeed = speed * 4;
        const area = o => {
            let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
            for (const [x, y] of o) { a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y); }
            return (b - a) * (d - c);
        };
        let px = x0 - size * 0.4, py = base - asc * 0.4, t = 0;
        route = [];
        for (const gl of glyphs) {
            gl.outlines.sort((a, b) => area(b) - area(a));
            for (const o of gl.outlines) {
                let best = 0, bd = Infinity;
                o.forEach(([x, y], k) => {
                    const d = (x - px) ** 2 + (y - py) ** 2;
                    if (d < bd) { bd = d; best = k; }
                });
                const pts = o.slice(best).concat(o.slice(0, best + 1));
                const cum = [0];
                for (let k = 1; k < pts.length; k++) {
                    cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
                }
                const hopT = Math.sqrt(bd) / hopSpeed;
                route.push({ hop: true, x0: px, y0: py, x1: pts[0][0], y1: pts[0][1], t0: t, t1: t + hopT });
                t += hopT;
                const traceT = cum[cum.length - 1] / speed;
                route.push({ hop: false, pts, cum, len: cum[cum.length - 1], glyph: gl, t0: t, t1: t + traceT });
                t += traceT;
                [px, py] = pts[pts.length - 1];
            }
            gl.done = t;
        }
        routeEnd = t;
        if (eDone) drawEngraving(Infinity);
    }

    function along(step, d) {
        const { pts, cum } = step;
        let k = 1;
        while (k < pts.length - 1 && cum[k] < d) k++;
        const s = (d - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
        return [lerp(pts[k - 1][0], pts[k][0], s), lerp(pts[k - 1][1], pts[k][1], s)];
    }

    function laserAt(t) {
        let step = route[route.length - 1];
        for (const s of route) if (t < s.t1) { step = s; break; }
        const f = clamp((t - step.t0) / (step.t1 - step.t0 || 1), 0, 1);
        if (step.hop) return { x: lerp(step.x0, step.x1, f), y: lerp(step.y0, step.y1, f), step };
        const [x, y] = along(step, f * step.len);
        return { x, y, step };
    }

    function drawEngraving(t) {
        ectx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ectx.clearRect(0, 0, eW, eH);
        for (const gl of glyphs) {
            const age = t - gl.done;
            if (age < 0) continue;
            const fill = clamp(age / 160, 0, 1), heat = 1 - clamp(age / COOL_MS, 0, 1);
            ectx.globalAlpha = fill;
            ectx.drawImage(gl.light, gl.x, gl.y + 1, gl.w, gl.h);
            ectx.drawImage(gl.img, gl.x, gl.y, gl.w, gl.h);
            if (heat > 0) {
                ectx.globalAlpha = fill * heat;
                ectx.drawImage(gl.hot, gl.x, gl.y, gl.w, gl.h);
            }
        }
        ectx.lineWidth = 1.3;
        ectx.lineJoin = ectx.lineCap = 'round';
        ectx.strokeStyle = HOT;
        ectx.shadowColor = 'rgba(255,40,10,.8)';
        ectx.shadowBlur = 6;
        for (const s of route) {
            if (s.hop || t < s.t0) continue;
            const age = t - s.glyph.done;
            if (age > 300) continue;
            ectx.globalAlpha = age > 0 ? 1 - age / 300 : 1;
            const upto = t >= s.t1 ? s.len : ((t - s.t0) / (s.t1 - s.t0)) * s.len;
            ectx.beginPath();
            ectx.moveTo(s.pts[0][0], s.pts[0][1]);
            let k = 1;
            for (; k < s.pts.length && s.cum[k] <= upto; k++) ectx.lineTo(s.pts[k][0], s.pts[k][1]);
            if (k < s.pts.length) { const [x, y] = along(s, upto); ectx.lineTo(x, y); }
            ectx.stroke();
        }
        ectx.shadowBlur = 0;
        ectx.globalAlpha = 1;
    }

    // The laser draws on its own canvas over the section, removed once done.
    const laser = { x: OFF, y: OFF, a: 0, beam: false };   // section coordinates
    const trail = [];
    const sparks = [];
    let fx = null, fctx = null;
    let eArmed = false, eStart = 0, eMeasured = false, eDone = !ectx;
    if (!eDone) {
        fx = document.createElement('canvas');
        fx.className = 'cnc-laser';
        fx.setAttribute('aria-hidden', 'true');
        root.appendChild(fx);
        fctx = fx.getContext('2d');
        // start once the type has loaded and the line is well on screen
        const arm = () => {
            const io = new IntersectionObserver(([e]) => {
                if (!e.isIntersecting) return;
                io.disconnect();
                eArmed = true;
            }, { threshold: 1 });
            io.observe(engrave);
        };
        if (document.fonts) document.fonts.ready.then(arm); else arm();
    }

    const pts = new Float32Array(8);
    const lines = [[], [], []];
    const probe = { x: OFF, y: OFF };

    function tick(now) {
        const rr = root.getBoundingClientRect();
        const live = pointer.x !== OFF && now - pointer.moved < 2500 &&
            pointer.y >= rr.top && pointer.y <= rr.bottom;
        if (eArmed && !eStart) eStart = now + ENGRAVE_DELAY;
        const engraving = eStart > 0 && !eDone && now >= eStart;

        const busy = dirty || rr.top !== lastTop || live || engraving || ripples.length > 0 ||
            amp > 0.01 || trail.length > 0 || sparks.length > 0;
        if (!busy && (reduce || now - lastDraw < 33)) return;
        const dt = clamp((now - lastDraw) / 16.667, 0.25, 3);
        lastDraw = now;
        lastTop = rr.top;
        dirty = false;

        // --- the laser's run along the line
        if (engraving) {
            if (!eMeasured) { measure(); eMeasured = true; }
            const t = now - eStart;
            drawEngraving(t);
            if (route.length && t < routeEnd) {
                const at = laserAt(t);
                laser.x = engraved.l + at.x;
                laser.y = engraved.t + at.y;
                laser.beam = !at.step.hop;
                laser.a = clamp(t / 150, 0, 1);
                if (laser.beam) {
                    trail.push({ x: laser.x, y: laser.y, t: now, step: at.step });
                    if (sparks.length < 60 && Math.random() < 0.8) {
                        const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.6;
                        const v = 40 + Math.random() * 110;
                        sparks.push({ x: laser.x, y: laser.y, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v, t: now, life: 150 + Math.random() * 280 });
                    }
                }
            } else {
                laser.beam = false;
                laser.a = clamp(1 - (t - routeEnd) / FADE_MS, 0, 1);
            }
            if (t >= routeEnd + COOL_MS) {
                eDone = true;
                laser.a = 0;
                drawEngraving(Infinity);
            }
        }

        // --- what parts the grain: the cursor, or the laser while it works
        let qx = OFF, qy = OFF;
        if (live) { qx = pointer.x - rr.left; qy = pointer.y - rr.top; }
        else if (engraving && laser.a > 0.05) { qx = laser.x; qy = laser.y; }
        const on = qx !== OFF;
        if (on) {
            if (probe.x === OFF) { probe.x = qx; probe.y = qy; }
            const k = clamp(0.16 * dt, 0, 1);
            probe.x = lerp(probe.x, qx, k);
            probe.y = lerp(probe.y, qy, k);
        }
        amp = lerp(amp, on ? 1 : 0, clamp(0.06 * dt, 0, 1));
        if (!reduce) zt += 0.0006 * dt;

        while (ripples.length && now - ripples[0].t > RIPPLE_MS) ripples.shift();

        // --- u(x, y) = y + displacement, over the whole section
        const PART = 30, PART_S = 40, PART_W = 2 * 95 * 95, PART_V = 2 * 120 * 120;
        const parting = amp > 0.01 && probe.x !== OFF;
        for (let j = 0; j < rows; j++) {
            const y = j * cell;
            for (let i = 0; i < cols; i++) {
                const x = i * cell;
                let D = 60 * noise3(x / 1100, y / 520, zt) + 11 * noise3(x / 240, y / 80, zt * 1.3 + 5);
                for (let q = 0; q < cathedrals.length; q++) {
                    const c = cathedrals[q];
                    const t = c.dir > 0 ? (c.tip - x) / c.len : (x - c.tip) / c.len;
                    if (t <= 0) continue;
                    const dy = y - (c.cy + c.bend * Math.sin(x / 280));
                    if (dy > c.h * 3 || dy < -c.h * 3) continue;
                    D += c.a * Math.sqrt(t < 1 ? t : 1) * Math.exp(-(dy * dy) / (c.h * c.h));
                }
                for (let q = 0; q < knots.length; q++) {
                    const kn = knots[q];
                    const dx = (x - kn.x) / kn.rx, dy = (y - kn.y) / kn.ry;
                    const d2 = dx * dx + dy * dy;
                    if (d2 < 12) D += kn.a * Math.exp(-d2 / 2);
                }
                if (parting) {
                    const dx = x - probe.x, dy = y - probe.y;
                    if (dx * dx < PART_W * 3 && dy * dy < PART_V * 3) {
                        D -= amp * PART * Math.tanh(dy / PART_S) * Math.exp(-(dx * dx) / PART_W - (dy * dy) / PART_V);
                    }
                }
                for (let q = 0; q < ripples.length; q++) {
                    const rp = ripples[q];
                    const age = (now - rp.t) / RIPPLE_MS;
                    const d = Math.hypot(x - rp.x, y - rp.y) - age * 700;
                    if (d > -120 && d < 120) D += (1 - age) * 14 * Math.exp(-(d * d) / 1800);
                }
                field[j * cols + i] = y + D;
            }
        }

        // --- marching squares: one grain line every SP px of u
        lines[0].length = lines[1].length = lines[2].length = 0;
        for (let j = 0; j < rows - 1; j++) {
            const y0 = j * cell, y1 = y0 + cell;
            for (let i = 0; i < cols - 1; i++) {
                const x0 = i * cell, x1 = x0 + cell;
                const a = field[j * cols + i], b = field[j * cols + i + 1];
                const c = field[(j + 1) * cols + i + 1], d = field[(j + 1) * cols + i];
                const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
                const k0 = Math.ceil(lo / SP), k1 = Math.floor(hi / SP);
                for (let k = k0; k <= k1; k++) {
                    const L = k * SP;
                    let m = 0;
                    if ((a < L) !== (b < L)) { pts[m++] = x0 + ((L - a) / (b - a)) * cell; pts[m++] = y0; }
                    if ((b < L) !== (c < L)) { pts[m++] = x1; pts[m++] = y0 + ((L - b) / (c - b)) * cell; }
                    if ((d < L) !== (c < L)) { pts[m++] = x0 + ((L - d) / (c - d)) * cell; pts[m++] = y1; }
                    if ((a < L) !== (d < L)) { pts[m++] = x0; pts[m++] = y0 + ((L - a) / (d - a)) * cell; }
                    const out = lines[weightOf(k)];
                    if (m >= 4) out.push(pts[0], pts[1], pts[2], pts[3]);
                    if (m === 8) out.push(pts[4], pts[5], pts[6], pts[7]);
                }
            }
        }

        // --- draw the grain in brown wood tones, deeper around the cursor
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const gx = probe.x === OFF ? W / 2 : probe.x, gy = probe.x === OFF ? H / 2 : probe.y;
        const tone = (hot, cold) => {
            const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, 300);
            g.addColorStop(0, `rgba(96,50,18,${(cold + hot * amp).toFixed(3)})`);
            g.addColorStop(1, `rgba(128,74,34,${cold.toFixed(3)})`);
            return g;
        };
        const stroke = (arr, style, width) => {
            if (!arr.length) return;
            ctx.beginPath();
            for (let q = 0; q < arr.length; q += 4) {
                ctx.moveTo(arr[q], arr[q + 1]);
                ctx.lineTo(arr[q + 2], arr[q + 3]);
            }
            ctx.strokeStyle = style;
            ctx.lineWidth = width;
            ctx.stroke();
        };
        ctx.lineCap = 'round';
        stroke(lines[0], tone(0.25, 0.3), 0.8);
        stroke(lines[1], tone(0.28, 0.44), 1.15);
        stroke(lines[2], tone(0.28, 0.62), 1.7);

        for (const kn of knots) {
            ctx.save();
            ctx.translate(kn.x, kn.y);
            ctx.scale(kn.rx / kn.ry, 1);
            const g = ctx.createRadialGradient(0, 0, 0, 0, 0, kn.ry * 1.1);
            g.addColorStop(0, 'rgba(70,36,14,0.6)');
            g.addColorStop(0.6, 'rgba(110,62,28,0.25)');
            g.addColorStop(1, 'rgba(110,62,28,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, kn.ry * 1.1, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // --- the laser
        if (fx) {
            fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            fctx.clearRect(0, 0, W, H);

            while (trail.length && now - trail[0].t > TRAIL_MS) trail.shift();
            fctx.lineCap = fctx.lineJoin = 'round';
            for (let q = 1; q < trail.length; q++) {
                if (trail[q].step !== trail[q - 1].step) continue;
                const life = 1 - (now - trail[q].t) / TRAIL_MS;
                if (life <= 0) continue;
                fctx.beginPath();
                fctx.moveTo(trail[q - 1].x, trail[q - 1].y);
                fctx.lineTo(trail[q].x, trail[q].y);
                fctx.strokeStyle = `rgba(255,40,30,${(0.25 * life).toFixed(3)})`;
                fctx.lineWidth = 5 * life + 1.5;
                fctx.stroke();
                fctx.strokeStyle = `rgba(${(200 + 40 * life) | 0},0,0,${(0.9 * life).toFixed(3)})`;
                fctx.lineWidth = 1.3;
                fctx.stroke();
            }

            const secs = dt / 60;
            for (let q = sparks.length - 1; q >= 0; q--) {
                const s = sparks[q];
                const life = 1 - (now - s.t) / s.life;
                if (life <= 0) { sparks.splice(q, 1); continue; }
                s.vy += 700 * secs;
                s.x += s.vx * secs;
                s.y += s.vy * secs;
                fctx.beginPath();
                fctx.moveTo(s.x, s.y);
                fctx.lineTo(s.x - s.vx * 0.025, s.y - s.vy * 0.025);
                fctx.strokeStyle = `rgba(255,${(50 + 110 * life) | 0},20,${life.toFixed(3)})`;
                fctx.lineWidth = 1.1;
                fctx.stroke();
            }

            if (laser.a > 0.02) {
                const lx = laser.x, ly = laser.y, a = laser.a;
                if (laser.beam) {
                    const glow = fctx.createRadialGradient(lx, ly, 0, lx, ly, 34);
                    glow.addColorStop(0, `rgba(255,30,20,${(0.45 * a).toFixed(3)})`);
                    glow.addColorStop(1, 'rgba(255,30,20,0)');
                    fctx.fillStyle = glow;
                    fctx.fillRect(lx - 34, ly - 34, 68, 68);
                }
                fctx.beginPath();
                fctx.arc(lx, ly, 6, 0, Math.PI * 2);
                fctx.strokeStyle = `rgba(200,0,0,${((laser.beam ? 0.8 : 0.35) * a).toFixed(3)})`;
                fctx.lineWidth = 1.2;
                fctx.stroke();
                if (laser.beam) {
                    fctx.beginPath();
                    fctx.arc(lx, ly, 2.6, 0, Math.PI * 2);
                    fctx.fillStyle = `rgba(240,0,0,${a.toFixed(3)})`;
                    fctx.fill();
                }
            }

            if (eDone && !trail.length && !sparks.length) {
                fx.remove();
                fx = fctx = null;
            }
        }

        // --- letters swell as the cursor passes, and show the work through them
        const R = fontSize * 1.15;
        for (const c of chars) {
            let target = 0;
            if (live && probe.x !== OFF) {
                const d = Math.hypot(c.cx - probe.x, (c.cy - probe.y) * 1.2);
                target = clamp(1 - d / R, 0, 1);
                target = target * target * (3 - 2 * target);
            }
            if (!c.hot && target > 0.12) {
                c.hot = true;
                if (c.h < 0.02) c.photo = false;
            } else if (c.hot && target < 0.02 && c.h < 0.02) {
                c.hot = false;
            }
            if (c.hot && !c.photo && ready.length) {
                c.el.style.setProperty('--img', ready[photoI++ % ready.length]);
                c.photo = true;
                c.shown = -1;
            }
            c.h = lerp(c.h, target, clamp(0.2 * dt, 0, 1));
            if (Math.abs(c.h - c.shown) > 0.003) {
                c.shown = c.h;
                c.el.style.fontVariationSettings = `"wght" ${Math.round(500 + 230 * c.h)}, "wdth" ${(100 - 10 * c.h).toFixed(1)}`;
                c.el.style.setProperty('--h', c.h.toFixed(3));
                c.el.style.setProperty('--f', c.photo ? c.h.toFixed(3) : '0');
            }
        }
    }

    // run only while the section is on screen
    let active = false, looping = false;
    function frame(now) {
        if (!active) { looping = false; return; }
        tick(now);
        requestAnimationFrame(frame);
    }
    new IntersectionObserver(([e]) => {
        active = e.isIntersecting;
        if (active && !looping) {
            looping = true;
            dirty = true;
            requestAnimationFrame(frame);
        }
    }, { rootMargin: '80px' }).observe(root);
    new ResizeObserver(() => resize()).observe(root);
    if (document.fonts) document.fonts.ready.then(() => { built = ''; measure(); });
})();
