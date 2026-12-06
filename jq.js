/* ==========================================================================
   Joe Questing — the hero of joequesting.com, as a section of this page.

   Copied from JoeQuesting/site.js (hero), with only the selectors and asset
   paths changed (the section is #joequesting, its classes start jq-, its
   images are in assets/jq/):

   A pixel-art mountain scene, drawn at a low resolution and scaled up with
   hard edges. Snow falls (and blows away from the cursor), and the logo's
   sword is stuck in a stone. Click it ("click me!"): it comes free, hangs in
   the air, then dives down past the stone and the page follows it to
   Everworlds. A new sword appears in the stone a moment later.

   Only runs while the section is on screen.
   ========================================================================== */
(() => {
    'use strict';

    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finePointer = matchMedia('(pointer: fine)').matches;
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => [...r.querySelectorAll(s)];
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;

    function hash(x, y) {
        let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }
    function noise1(x, seed) {
        const i = Math.floor(x), f = x - i, t = f * f * (3 - 2 * f);
        return lerp(hash(i, seed), hash(i + 1, seed), t);
    }
    const hex = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };

    function hero() {
        const root = document.getElementById('joequesting');
        const canvas = $('.jq-canvas', root);
        const ctx = canvas.getContext('2d');
        const logo = $('.jq-logo', root);

        // the logo's sword, used as the sprite in the stone
        const sword = new Image();
        sword.src = 'assets/jq/sword.png';

        // palettes, from the logo (sky, snow, mountain greys) and the game's dirt
        const SKY = ['#2a6c90', '#3179a0', '#3886ad', '#3f92b6', '#469dbe', '#55a9c8', '#68b6d2', '#7fc4dc', '#97d1e5'];
        const SNOW = '#f4f9fc', SNOW_SH = '#cfe3ee';
        const LAYERS = [
            // far → near: rock light, rock dark, snow, snow shade, how much is snow
            { par: 0.15, base: 0.70, amp: 0.30, rough: 46, lit: '#a9c7d6', dark: '#8fb0c2', snow: '#eaf4f9', sh: '#cde2ec', snowK: 0.5, seed: 3 },
            { par: 0.35, base: 0.78, amp: 0.24, rough: 62, lit: '#8f96a0', dark: '#727985', snow: SNOW, sh: SNOW_SH, snowK: 0.4, seed: 7 },
            { par: 0.6, base: 0.86, amp: 0.14, rough: 80, lit: '#737985', dark: '#575d68', snow: SNOW, sh: SNOW_SH, snowK: 0.3, seed: 13 },
        ];
        const GROUND = ['#f4f9fc', '#dbeaf2', '#7a7f87', '#5f646c', '#4a4e56', '#383b42', '#26282e', '#17181c', '#0b0c10', '#05060a'];
        const ROCK = { lit: '#9a9da3', mid: '#7d8188', dark: '#5c5f66', edge: '#2c2e33' };

        let P = 5, lw = 0, lh = 0, W = 0, H = 0;
        let skyImg = null, layerCv = [], groundTop = [], groundY = 0;
        let flakes = [], parts = [];
        let stone = null; // { x, y, w, h, cv }
        // the sword: rest → pulling → out (hovers) → dive (down past the stone and away) → gone → rest
        const S = { mode: 'rest', t: 0, lift: 0, vy: 0, shake: 0, trail: [] };
        let mx = 0.5, my = 0.5, mInside = false, wind = 0, quake = 0;
        let lastSnowburst = 0;

        /* ------------------------------------------------ building blocks */
        function makeSky() {
            const img = ctx.createImageData(lw, lh);
            const d = img.data;
            const top = groundY;
            for (let y = 0; y < lh; y++) {
                const t = clamp(y / top, 0, 1) * (SKY.length - 1);
                const i = Math.floor(t), f = t - i;
                for (let x = 0; x < lw; x++) {
                    // ordered dither between bands
                    const b = ((x & 1) + ((y & 1) << 1)) / 4 + 0.125;
                    const c = hex(SKY[Math.min(SKY.length - 1, f > b ? i + 1 : i)]);
                    const k = (y * lw + x) * 4;
                    d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = 255;
                }
            }
            skyImg = img;
        }

        // one mountain range
        function makeLayer(L) {
            const margin = Math.ceil(lw * L.par * 0.25) + 4;
            const w = lw + margin * 2;
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = lh;
            const g = cv.getContext('2d');
            const hts = new Float32Array(w + 1);
            for (let x = 0; x <= w; x++) {
                const u = x / L.rough;
                // ridged noise: sharp peaks
                let n = 1 - Math.abs(noise1(u, L.seed) * 2 - 1);
                n = 0.65 * n * n + 0.35 * noise1(u * 2.7, L.seed + 1);
                hts[x] = Math.round(lh * L.base - n * lh * L.amp);
            }
            let minH = Infinity;
            for (let x = 0; x < w; x++) minH = Math.min(minH, hts[x]);
            const snowLine = (y, x) => minH + (lh * L.base - minH) * L.snowK + (hash(x, L.seed) - 0.5) * 3;
            for (let x = 0; x < w; x++) {
                const top = hts[x];
                // which way the slope faces, over a few pixels so faces are solid
                const lit = hts[Math.min(w, x + 3)] <= hts[Math.max(0, x - 3)];
                for (let y = top; y < lh; y++) {
                    const snowy = y < snowLine(y, x) + ((x * 7 + y * 3) % 5 === 0 ? 2 : 0);
                    let col = snowy ? (lit ? L.snow : L.sh) : (lit ? L.lit : L.dark);
                    // a speckle of texture
                    if (!snowy && hash(x * 3, y * 5 + L.seed) < 0.06) col = lit ? L.dark : L.lit;
                    g.fillStyle = col;
                    g.fillRect(x, y, 1, 1);
                }
            }
            return { cv, margin, par: L.par };
        }

        function makeGround() {
            groundTop = new Int16Array(lw + 2);
            for (let x = 0; x < lw + 2; x++) {
                groundTop[x] = Math.round(groundY + (noise1(x / 18, 21) - 0.5) * 6);
            }
        }

        // a boulder for the sword, made of chunky pixels
        function makeStone() {
            const w = clamp(Math.round(lw * 0.09), 20, 30), h = Math.round(w * 0.62);
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            const g = cv.getContext('2d');
            const cx = w / 2, cy = h * 0.95;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const dx = (x + 0.5 - cx) / (w / 2), dy = (y + 0.5 - cy) / h;
                    const r = dx * dx + dy * dy * 1.05 + (hash(x, y + 90) - 0.5) * 0.08;
                    if (r > 1) continue;
                    let col = ROCK.mid;
                    if (r > 0.86) col = ROCK.edge;
                    else if (dx < -0.15 && dy < -0.45) col = ROCK.lit;
                    else if (dx > 0.35 || dy > -0.15) col = ROCK.dark;
                    if (col !== ROCK.edge && hash(x * 5, y * 3) < 0.08) col = ROCK.edge;
                    // snow on top
                    if (dy < -0.72 && r < 0.8) col = (x + y) % 3 ? SNOW : SNOW_SH;
                    g.fillStyle = col;
                    g.fillRect(x, y, 1, 1);
                }
            }
            return { cv, w, h };
        }

        function makeSnow() {
            const n = Math.round((lw * lh) / 85);
            flakes = Array.from({ length: n }, () => ({
                x: Math.random() * lw, y: Math.random() * lh,
                vy: 6 + Math.random() * 10, ph: Math.random() * 6.28, big: Math.random() < 0.12,
                near: Math.random(),
            }));
        }

        function resize() {
            W = root.clientWidth;
            H = root.clientHeight;
            P = clamp(Math.round(W / 300), 3, 6);
            lw = Math.ceil(W / P);
            lh = Math.ceil(H / P);
            canvas.width = lw;
            canvas.height = lh;
            canvas.style.width = lw * P + 'px';
            canvas.style.height = lh * P + 'px';
            groundY = Math.round(lh * 0.88);
            makeSky();
            layerCv = LAYERS.map(makeLayer);
            makeGround();
            makeSnow();
            const st = makeStone();
            const sx = Math.round(lw * (lw < 160 ? 0.82 : 0.8));
            stone = { ...st, x: Math.round(sx - st.w / 2), y: groundTop[sx] - st.h + 3 };
            placeTip();
        }

        /* --------------------------------------------------------- sword */
        // the sword's rest position (sprite's top-left, in low-res px)
        function swordRest() {
            const sw = sword.width || 13, sh = sword.height || 27;
            return { x: Math.round(stone.x + stone.w / 2 - sw / 2), y: stone.y - sh + 9, w: sw, h: sh };
        }
        function toLow(e) {
            const r = canvas.getBoundingClientRect();
            return { x: (e.clientX - r.left) / P, y: (e.clientY - r.top) / P };
        }
        // the sword and the top of the stone, with a little room to spare
        function overSword(p) {
            if (!stone || S.mode !== 'rest') return false;
            const r = swordRest();
            return p.x >= r.x - 4 && p.x <= r.x + r.w + 4 && p.y >= r.y - 4 && p.y <= stone.y + 4;
        }

        function burst(x, y, colors, n, speed = 40, up = 30) {
            for (let i = 0; i < n; i++) {
                parts.push({
                    x, y, vx: (Math.random() - 0.5) * speed, vy: -Math.random() * up - 5,
                    g: 60, life: 0.6 + Math.random() * 0.6, c: colors[i % colors.length],
                });
            }
        }

        // "click me!" next to the sword, while it's in the stone
        const tip = document.createElement('button');
        tip.className = 'jq-sword-tip';
        tip.type = 'button';
        tip.textContent = 'click me!';
        tip.setAttribute('aria-label', 'Pull the sword from the stone');
        root.appendChild(tip);
        tip.addEventListener('click', () => startPull());
        function placeTip() {
            if (!stone) return;
            const r = swordRest();
            tip.style.left = (r.x - 2) * P + 'px';
            tip.style.top = (r.y + 4) * P + 'px';
        }
        function setMode(mode, now) {
            S.mode = mode;
            S.t = now;
            tip.classList.toggle('hide', mode !== 'rest');
        }

        function startPull() {
            if (S.mode !== 'rest') return;
            setMode('pulling', performance.now());
            canvas.style.cursor = 'default';
        }

        function pullFree(now) {
            setMode('out', now);
            const r = swordRest();
            burst(r.x + r.w / 2, stone.y + 2, [ROCK.mid, ROCK.dark, SNOW], 22, 70, 40);
            burst(r.x + r.w / 2, r.y - S.lift + 6, ['#fff6a0', '#f5d90a', '#ffffff', '#3fd0e8'], 28, 90, 60);
            logo.classList.remove('worthy');
            void logo.offsetWidth;
            logo.classList.add('worthy');
            const pop = document.createElement('div');
            pop.className = 'jq-pop';
            pop.textContent = 'WORTHY!';
            pop.style.left = (r.x + r.w / 2) * P + 'px';
            pop.style.top = (r.y - 30) * P + 'px';
            root.appendChild(pop);
            setTimeout(() => pop.remove(), 1900);
        }

        // down it goes, in front of the stone and off the bottom, and the
        // page follows it down to the next section (Everworlds), as long as
        // this section is still the one on screen
        function dive(now) {
            setMode('dive', now);
            S.vy = -40; // a little hop first
            S.trail.length = 0;
            setTimeout(() => {
                const top = root.getBoundingClientRect().top;
                if (Math.abs(top) < innerHeight * 0.5) document.getElementById('everworlds').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
            }, 260);
        }

        canvas.addEventListener('pointerdown', e => {
            const p = toLow(e);
            if (overSword(p)) {
                e.preventDefault();
                startPull();
                return;
            }
            // anywhere else: a puff of snow
            const now = performance.now();
            if (now - lastSnowburst > 120) {
                lastSnowburst = now;
                burst(p.x, p.y, [SNOW, SNOW_SH, '#ffffff'], 14, 50, 25);
            }
        });
        canvas.addEventListener('pointermove', e => {
            if (e.pointerType === 'mouse') canvas.style.cursor = overSword(toLow(e)) ? 'pointer' : 'default';
        });

        addEventListener('pointermove', e => {
            const r = root.getBoundingClientRect();
            mInside = e.clientY >= r.top && e.clientY <= r.bottom;
            if (mInside) {
                mx = clamp((e.clientX - r.left) / r.width, 0, 1);
                my = clamp((e.clientY - r.top) / r.height, 0, 1);
            }
        }, { passive: true });

        /* ---------------------------------------------------------- frame */
        function tick(now, dt) {
            if (!lw || root.clientWidth !== W || root.clientHeight !== H) resize();
            const s = dt / 60; // seconds

            // sky
            ctx.putImageData(skyImg, 0, 0);

            // mountains
            for (const L of layerCv) ctx.drawImage(L.cv, -L.margin, 0);

            // ground: snow on top, then rock darkening down to the night below
            const q = quake > 0 ? Math.round((Math.random() - 0.5) * 2) : 0;
            for (let x = 0; x < lw; x++) {
                const top = groundTop[x] + q * 0;
                for (let y = top; y < lh; y++) {
                    const d = y - top;
                    let i = d < 2 ? 0 : d < 3 ? 1 : 2 + Math.floor((d - 3) / Math.max(2, (lh - groundY) / 9));
                    // dither the band edges
                    if (d >= 3 && ((x + y) & 1) && hash(x, y) < 0.35) i++;
                    if (d === 2 && hash(x, 7) < 0.5) i = 1;
                    ctx.fillStyle = GROUND[Math.min(GROUND.length - 1, i)];
                    ctx.fillRect(x, y, 1, 1);
                }
            }

            // the sword
            const since = (now - S.t) / 1000;
            S.shake = 0;
            if (S.mode === 'pulling') {
                // it works loose, shaking, then comes free
                S.lift += 20 * s;
                S.shake = 1;
                if (Math.random() < 0.3 * dt) burst(stone.x + stone.w / 2, stone.y + 2, [ROCK.mid, ROCK.dark], 1, 30, 10);
                if (S.lift >= 12 || reduce) pullFree(now);
            } else if (S.mode === 'out') {
                // hangs glowing in the air for a moment
                const hover = 30 + (reduce ? 0 : Math.sin(since * 3) * 1.5);
                S.lift = lerp(S.lift, hover, 1 - Math.exp(-s * 6));
                if (since > 1.2) dive(now);
            } else if (S.mode === 'dive') {
                S.vy += 700 * s;
                S.lift -= S.vy * s;
                S.trail.unshift(S.lift);
                if (S.trail.length > 5) S.trail.pop();
                if (swordRest().y - S.lift > lh + 4) setMode('gone', now);
            } else if (S.mode === 'gone' && since > 2.5) {
                // a new one in the stone
                S.lift = 0;
                setMode('rest', now);
                const r = swordRest();
                burst(r.x + r.w / 2, r.y + 6, ['#fff6a0', '#f5d90a', '#ffffff'], 18, 50, 30);
            }

            // the stone, then the sword in front of it. While it's in the
            // stone it's cut off where it goes into the top.
            const rockJx = S.shake && !reduce ? Math.round((Math.random() - 0.5) * 1.4) : 0;
            if (stone) ctx.drawImage(stone.cv, stone.x + rockJx, stone.y);
            const slot = stone.y + 3;
            if (sword.complete && sword.width && S.mode !== 'gone') {
                const r = swordRest();
                const jx = S.shake && !reduce ? Math.round((Math.random() - 0.5) * 2) : 0;
                const sy = Math.round(r.y - S.lift);
                if (S.mode === 'out') {
                    // light rays
                    const t = now / 1000;
                    ctx.fillStyle = 'rgba(255,246,160,.35)';
                    const cx = r.x + r.w / 2, cy = sy + 9;
                    for (let a = 0; a < 8; a++) {
                        const ang = a * Math.PI / 4 + t * 0.8;
                        for (let k = 6; k < 18; k += 2) {
                            ctx.fillRect(Math.round(cx + Math.cos(ang) * k), Math.round(cy + Math.sin(ang) * k), 1, 1);
                        }
                    }
                }
                if (S.mode === 'dive') {
                    // a streak behind it
                    S.trail.forEach((l, i) => {
                        ctx.globalAlpha = 0.35 - i * 0.06;
                        ctx.drawImage(sword, r.x, Math.round(r.y - l) - (i + 1) * 3);
                    });
                    ctx.globalAlpha = 1;
                    ctx.drawImage(sword, r.x, sy);
                } else {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(0, 0, lw, slot);
                    ctx.clip();
                    ctx.drawImage(sword, r.x + jx, sy);
                    ctx.restore();
                }
            }
            if (S.mode === 'rest' || S.mode === 'pulling') {
                // the slot it sits in
                const r = swordRest();
                const mid = Math.round(r.x + r.w / 2);
                ctx.fillStyle = ROCK.edge;
                ctx.fillRect(mid - 3 + rockJx, slot, 6, 1);
            }

            // snow: falls, sways, and blows away from the cursor
            wind = lerp(wind, mInside ? (mx - 0.5) * 14 : 3, 0.02 * dt);
            const cx = mx * lw, cy = my * lh;
            ctx.fillStyle = '#ffffff';
            for (const f of flakes) {
                if (!reduce) {
                    f.ph += s * 2;
                    f.x += (wind * (0.5 + f.near) + Math.sin(f.ph) * 4) * s;
                    f.y += f.vy * (0.6 + f.near * 0.6) * s;
                    if (mInside && finePointer) {
                        const dx = f.x - cx, dy = f.y - cy, d2 = dx * dx + dy * dy;
                        if (d2 < 140) { const k = (140 - d2) / 140 * 40 * s; f.x += dx * k / 6; f.y += dy * k / 6; }
                    }
                    if (f.y > lh) { f.y = -2; f.x = Math.random() * lw; }
                    if (f.x > lw + 2) f.x = -2; else if (f.x < -2) f.x = lw + 2;
                }
                ctx.globalAlpha = 0.55 + f.near * 0.45;
                const sz = f.big ? 2 : 1;
                ctx.fillRect(Math.round(f.x), Math.round(f.y), sz, sz);
            }
            ctx.globalAlpha = 1;

            // bits: pebbles, snow puffs, sparkles
            for (let i = parts.length - 1; i >= 0; i--) {
                const p = parts[i];
                p.vy += p.g * s; p.x += p.vx * s; p.y += p.vy * s; p.life -= s;
                if (p.life <= 0) { parts.splice(i, 1); continue; }
                ctx.globalAlpha = clamp(p.life / 0.4, 0, 1);
                ctx.fillStyle = p.c;
                ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
            }
            ctx.globalAlpha = 1;
            if (quake > 0) quake -= s;
        }

        return { root, tick, resize };
    }

    if (!document.getElementById('joequesting')) return;
    const h = hero();
    let on = false;
    new IntersectionObserver(([e]) => { on = e.isIntersecting; }, { rootMargin: '80px' }).observe(h.root);
    let rt = 0;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(h.resize, 80); }).observe(h.root);
    h.resize();

    let last = performance.now();
    function frame(now) {
        const dt = clamp((now - last) / 16.667, 0.25, 3);
        last = now;
        if (on && !document.hidden) h.tick(now, dt);
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
})();
