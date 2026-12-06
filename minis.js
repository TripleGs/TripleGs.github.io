/* ==========================================================================
   3D Models — Joe Questing's clickers, and the motes of magic drifting over
   the table. Copied from JoeQuesting/models.js; only the image path differs
   (assets/jq/models).

   - Each clicker is one sprite sheet (assets/jq/models/<name>.webp): 72 turns
     of the real 3MF, then the same 72 turns with the topper pressed down and
     the LED lit. It turns slowly on its own. Drag it and it
     follows your finger, then coasts and settles back into the slow turn.
     Press and hold to push it down; let go and it clicks back up (Enter /
     Space do the same, the arrow keys turn it).
   - The table: warm motes of light drift up through the dark, gather round
     the cursor like it's a candle, and each click throws up a puff of them
     in that model's colour.
   Only runs while the section is on screen.
   ========================================================================== */
(() => {
    'use strict';

    const section = document.getElementById('models');
    if (!section) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const rand = (a, b) => a + Math.random() * (b - a);

    // One sheet per model: FRAMES turns unpressed, then the same FRAMES turns
    // pressed, COLS across and ROWS down. Pressing only moves to another part
    // of the same picture, so the model never blinks out while a new image loads.
    const FRAMES = 72, COLS = 12, ROWS = 12;
    const IDLE = FRAMES / 11;  // the slow turn: once every 11 seconds (frames a second)
    const PX_PER_FRAME = 6;    // drag distance for one frame (5°)
    const DRAG_START = 6;      // px of movement before a press becomes a drag

    /* ---------------------------------------------------------- sound */
    // Browsers keep audio asleep until the visitor touches the page, so it's
    // woken on the first tap or key anywhere; then the first click is heard.
    let ac = null, master = null;
    function audio() {
        try {
            if (!ac) {
                const AC = window.AudioContext || window.webkitAudioContext;
                if (!AC) return null;
                ac = new AC();
                master = ac.createGain();
                master.gain.value = 0.9;
                master.connect(ac.destination);
            }
            if (ac.state !== 'running') ac.resume();
            return ac;
        } catch (e) { return null; }
    }
    ['pointerdown', 'keydown', 'touchend'].forEach(ev =>
        addEventListener(ev, audio, { once: true, passive: true, capture: true }));

    // A clicker's click, made of two parts: a sharp snap of bright noise, and
    // a tiny plastic "tock" that drops in pitch. Down is lower, up is higher.
    function playClick(out, t, up) {
        const a = out.context;
        const n = Math.floor(a.sampleRate * 0.015);
        const buf = a.createBuffer(1, n, a.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n * 0.16));
        const src = a.createBufferSource();
        src.buffer = buf;
        const hp = a.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = up ? 2400 : 1500;
        const g1 = a.createGain();
        g1.gain.value = up ? 0.75 : 1;
        src.connect(hp).connect(g1).connect(out);
        src.start(t);

        const o = a.createOscillator();
        o.type = 'triangle';
        const f0 = (up ? 2300 : 1400) * (0.95 + Math.random() * 0.1);
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f0 * 0.5, t + 0.04);
        const g2 = a.createGain();
        g2.gain.setValueAtTime(0.0001, t);
        g2.gain.exponentialRampToValueAtTime(up ? 0.45 : 0.7, t + 0.002);
        g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
        o.connect(g2).connect(out);
        o.start(t);
        o.stop(t + 0.07);
    }
    function click(up) {
        const a = audio();
        if (!a) return;
        try { playClick(master, a.currentTime + 0.005, up); } catch (e) { /* no audio: fine */ }
    }
    const clickDown = () => click(false);
    const clickUp = () => click(true);

    /* ------------------------------------------------------- the motes */
    const canvas = section.querySelector('.motes');
    const ctx = canvas.getContext('2d');
    const WARM = ['255,196,90', '255,214,130', '255,236,200', '255,170,70'];
    let W = 0, H = 0, dpr = 1;
    let motes = [];
    const puffs = [];
    let cx = -1e4, cy = -1e4, light = 0;

    function makeMote(anywhere) {
        return {
            x: rand(0, W), y: anywhere ? rand(0, H) : H + rand(0, 40),
            vx: 0, vy: 0, rise: rand(6, 20), r: rand(0.7, 2.2),
            ph: rand(0, 6.28), sway: rand(0.3, 1.1),
            c: Math.random() < 0.85 ? WARM[(Math.random() * WARM.length) | 0] : (Math.random() < 0.5 ? '176,128,255' : '110,230,150'),
        };
    }

    function resizeMotes() {
        W = section.clientWidth;
        H = section.clientHeight;
        dpr = Math.min(devicePixelRatio || 1, 2);
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        const n = clamp(Math.round((W * H) / 9000), 50, 200);
        motes = Array.from({ length: n }, () => makeMote(true));
    }

    section.addEventListener('pointermove', e => {
        const r = section.getBoundingClientRect();
        cx = e.clientX - r.left;
        cy = e.clientY - r.top;
    }, { passive: true });
    section.addEventListener('pointerleave', () => { cx = cy = -1e4; });

    function puff(x, y, rgb) {
        for (let i = 0; i < 26; i++) {
            const a = rand(-Math.PI, 0), sp = rand(40, 170);
            puffs.push({ x: x + rand(-20, 20), y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30, r: rand(1, 2.6), life: rand(0.9, 1.7), age: 0, c: rgb });
        }
    }

    function drawMotes(dt, t) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const near = cx > -1e3;
        light += ((near ? 1 : 0) - light) * Math.min(1, dt * 4);

        // the cursor is a candle
        if (light > 0.01) {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 280);
            g.addColorStop(0, `rgba(255,190,100,${(0.10 * light).toFixed(3)})`);
            g.addColorStop(1, 'rgba(255,190,100,0)');
            ctx.fillStyle = g;
            ctx.fillRect(cx - 280, cy - 280, 560, 560);
        }

        ctx.globalCompositeOperation = 'lighter';
        const dot = (x, y, r, rgb, a) => {
            ctx.fillStyle = `rgba(${rgb},${(a * 0.16).toFixed(3)})`;
            ctx.beginPath(); ctx.arc(x, y, r * 4, 0, 6.283); ctx.fill();
            ctx.fillStyle = `rgba(${rgb},${a.toFixed(3)})`;
            ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
        };
        for (const m of motes) {
            let a = 0.35 + 0.35 * Math.sin(t * 1.7 + m.ph);
            if (!reduce) {
                // drift up and sway
                m.vx += (Math.sin(t * m.sway + m.ph) * 8 - m.vx) * Math.min(1, dt * 1.5);
                m.vy += (-m.rise - m.vy) * Math.min(1, dt * 1.5);
                // circle round the candle, drawn in a little
                if (near) {
                    const dx = m.x - cx, dy = m.y - cy, d = Math.hypot(dx, dy);
                    if (d < 190 && d > 1) {
                        const k = (1 - d / 190);
                        m.vx += (-dy / d * 70 - dx / d * 25) * k * dt * 3;
                        m.vy += (dx / d * 70 - dy / d * 25) * k * dt * 3;
                        a += k * 0.5;
                    }
                }
                m.x += m.vx * dt;
                m.y += m.vy * dt;
                if (m.y < -10) Object.assign(m, makeMote(false));
                if (m.x < -10) m.x = W + 10; else if (m.x > W + 10) m.x = -10;
            }
            dot(m.x, m.y, m.r, m.c, clamp(a, 0, 1));
        }
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i];
            p.age += dt;
            if (p.age > p.life) { puffs.splice(i, 1); continue; }
            p.vx *= Math.pow(0.12, dt);
            p.vy = p.vy * Math.pow(0.12, dt) - 26 * dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            dot(p.x, p.y, p.r, p.c, 1 - p.age / p.life);
        }
        ctx.globalCompositeOperation = 'source-over';
    }

    /* -------------------------------------------------------- clickers */
    const minis = [...section.querySelectorAll('.mini')].map((el, i) => {
        const c = getComputedStyle(el).getPropertyValue('--c').trim();
        const n = parseInt(c.slice(1), 16);
        const f = (i * 9) % FRAMES;
        // a second layer with the next turn, faded in over the first, so the
        // spin is smooth between the 72 rendered turns at any speed
        const sprite = el.querySelector('.mini-sprite');
        const next = sprite.cloneNode();
        next.classList.add('mini-sprite--next');
        sprite.after(next);
        return {
            el, name: el.dataset.model,
            stage: el.querySelector('.mini-stage'),
            sprite, next, at: [-1, -1], fade: -1,
            rgb: `${n >> 16},${(n >> 8) & 255},${n & 255}`,
            f, vel: IDLE, shown: -1,
            down: false, drag: null, hover: false, idle: IDLE,
        };
    });

    let loaded = false;
    function load() {
        if (loaded) return;
        loaded = true;
        minis.forEach(m => {
            // shown only once it's downloaded and decoded, so it never flashes in half-drawn
            const url = `assets/jq/models/${m.name}.webp`;
            const im = new Image();
            im.src = url;
            m.img = im; // kept, so the browser keeps it
            const put = () => {
                [m.sprite, m.next].forEach(el => {
                    el.style.backgroundSize = `${COLS * 100}% ${ROWS * 100}%`;
                    el.style.backgroundImage = `url(${url})`;
                });
            };
            (im.decode ? im.decode() : Promise.resolve()).then(put, put);
        });
    }

    const wrap = i => ((i % FRAMES) + FRAMES) % FRAMES;
    // where turn i sits on the sheet (pressed turns follow the unpressed ones)
    const cell = (i, down) => {
        const k = i + (down ? FRAMES : 0);
        return `${((k % COLS) / (COLS - 1)) * 100}% ${(Math.floor(k / COLS) / (ROWS - 1)) * 100}%`;
    };

    // The turn at m.f. On its own it ticks round one rendered turn at a time,
    // a step and a pause. Dragged, or coasting after a flick, it's smooth: the
    // rendered turn below m.f with the one above faded in by how far between
    // the two it is.
    function show(m) {
        const smooth = !!m.drag || Math.abs(m.vel - m.idle) > 0.6;
        const base = smooth ? Math.floor(m.f) : Math.round(m.f);
        const a = wrap(base), b = wrap(base + 1);
        const fade = smooth ? Math.round((m.f - base) * 50) / 50 : 0;
        const down = m.down ? 1 : 0;
        if (a !== m.at[0] || down !== m.shown) { m.at[0] = a; m.sprite.style.backgroundPosition = cell(a, down); }
        if (b !== m.at[1] || down !== m.shown) { m.at[1] = b; m.next.style.backgroundPosition = cell(b, down); }
        m.shown = down;
        if (fade !== m.fade) { m.fade = fade; m.next.style.opacity = fade; }
    }

    function pressDown(m) {
        if (m.down) return;
        m.down = true;
        m.el.classList.add('pressed');
        clickDown();
        if (navigator.vibrate) navigator.vibrate(6);
        show(m);
    }

    // sound: false when the press turned into a drag
    function release(m, sound) {
        if (!m.down) return;
        m.down = false;
        m.el.classList.remove('pressed');
        if (!sound) { show(m); return; }
        clickUp();
        const sr = section.getBoundingClientRect(), r = m.stage.getBoundingClientRect();
        puff(r.left + r.width / 2 - sr.left, r.top + r.height * 0.62 - sr.top, m.rgb);
        show(m);
    }

    minis.forEach(m => {
        const st = m.stage;
        st.addEventListener('pointerdown', e => {
            if (e.button > 0) return;
            st.setPointerCapture(e.pointerId);
            m.drag = { x0: e.clientX, f0: m.f, lastX: e.clientX, lastT: performance.now(), v: 0, dragging: false };
            m.vel = 0;
            pressDown(m);
        });
        st.addEventListener('pointermove', e => {
            const d = m.drag;
            if (!d) return;
            const dx = e.clientX - d.x0;
            if (!d.dragging && Math.abs(dx) > DRAG_START) {
                d.dragging = true;
                st.classList.add('dragging');
                release(m, false);
            }
            if (d.dragging) {
                // dragging right turns the front of the model to the right
                m.f = d.f0 + dx / PX_PER_FRAME;
                const now = performance.now(), dt = Math.max(1, now - d.lastT) / 1000;
                const v = (e.clientX - d.lastX) / PX_PER_FRAME / dt;
                d.v = d.v * 0.6 + v * 0.4;
                d.lastX = e.clientX;
                d.lastT = now;
            }
        });
        const end = e => {
            const d = m.drag;
            if (!d) return;
            m.drag = null;
            st.classList.remove('dragging');
            if (d.dragging) {
                // let go mid-swipe: it keeps turning, then coasts back to the slow turn
                const still = performance.now() - d.lastT > 80;
                m.vel = still ? 0 : clamp(d.v, -FRAMES * 1.5, FRAMES * 1.5);
            } else {
                release(m, e.type === 'pointerup');
            }
        };
        st.addEventListener('pointerup', end);
        st.addEventListener('pointercancel', end);
        st.addEventListener('keydown', e => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); pressDown(m); }
            else if (e.key === 'ArrowLeft') { m.f -= 2; m.vel = 0; }
            else if (e.key === 'ArrowRight') { m.f += 2; m.vel = 0; }
        });
        st.addEventListener('keyup', e => {
            if (e.key === 'Enter' || e.key === ' ') release(m, true);
        });
        st.addEventListener('blur', () => release(m, false));
        // resting the mouse on one slows it to a stop, so it's easy to look at
        st.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') m.hover = true; });
        st.addEventListener('pointerleave', () => { m.hover = false; });
    });

    /* ---------------------------------------------------------- loop */
    let running = false, last = 0;
    function frame(now) {
        if (!running) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        drawMotes(dt, now / 1000);
        for (const m of minis) {
            if (!m.drag) {
                const idle = m.idle = reduce || m.hover || m.down ? 0 : IDLE;
                // spin eases toward the idle speed, like friction on a turntable
                m.vel = idle + (m.vel - idle) * Math.exp(-dt * 1.4);
                m.f += m.vel * dt;
            }
            show(m);
        }
        requestAnimationFrame(frame);
    }

    function setRunning(on) {
        if (on && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
        if (!on) running = false;
    }
    let visible = false;
    new IntersectionObserver(([e]) => {
        visible = e.isIntersecting;
        if (visible) load();
        setRunning(visible && !document.hidden);
    }, { rootMargin: '400px 0px' }).observe(section);
    document.addEventListener('visibilitychange', () => setRunning(visible && !document.hidden));

    let rt = 0;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(resizeMotes, 80); }).observe(section);
    resizeMotes();
})();
