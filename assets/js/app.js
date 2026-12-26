// ════════════════════════════════════════════════════════════════════
// app.js — pages, scenes and travel between them.
//
// The sky canvas never reloads. Following a link fetches the next page,
// swaps the document's content, and lets the camera glide from wherever
// a world was to wherever it needs to be next.
// ════════════════════════════════════════════════════════════════════
import { createEngine, hex } from './engine.js?v=f26ad0d1a3';
import { lookFor } from './looks.js?v=f26ad0d1a3';
import { SITE, HOME, ORDER, WORLDS } from './worlds.data.js?v=f26ad0d1a3';

const root = document.documentElement;
const app = document.getElementById('app');
const canvas = document.getElementById('sky');
const announcer = document.getElementById('announcer');
const qs = new URLSearchParams(location.search);

// ───────────────────────── small maths ─────────────────────────
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const TAU = Math.PI * 2;

// ───────────────────────── data ─────────────────────────
const VOID = hex('#05060a');
const prepRender = (r, id) => ({
  ...r, id,
  colA: hex(r.colA), colB: hex(r.colB), colC: hex(r.colC), colD: hex(r.colD), atmo: hex(r.atmo),
  look: lookFor(id, r), light: norm3(lookFor(id, r).light),
});
const prepSky = (s) => ({ void: s.void ? hex(s.void) : VOID, c1: hex(s.c1), c2: hex(s.c2), c3: hex(s.c3), density: s.density });
const mixSky = (a, b, t) => ({ void: mix3(a.void, b.void, t), c1: mix3(a.c1, b.c1, t), c2: mix3(a.c2, b.c2, t), c3: mix3(a.c3, b.c3, t), density: lerp(a.density, b.density, t) });

for (const id of ORDER) {
  const w = WORLDS[id];
  w.cfg = prepRender(w.render, id);
  w.skyc = prepSky(w.sky);
}
const home = {
  sky: prepSky(HOME.sky),
  star: prepRender(HOME.star, '~star'),
  dawn: prepRender({ ...(WORLDS['night-cessna'] || WORLDS[ORDER[0]]).render, atmo: HOME.limb.cool }, '~dawn'),
  hole: prepRender({ ...HOME.star }, '~hole'),
};

// ───────────────────────── settings ─────────────────────────
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};
const prefersLess = matchMedia('(prefers-reduced-motion: reduce)');
let still = qs.has('still') ? qs.get('still') !== '0'
  : (store.get('atlas-motion') ? store.get('atlas-motion') === 'off' : prefersLess.matches);
root.classList.toggle('still', still);
if (qs.has('t')) root.classList.add('instant');               // for taking pictures of the page

const engine = canvas ? createEngine(canvas) : null;
root.classList.toggle('no-gl', !engine);
if (engine) {
  engine.onfail = () => root.classList.add('no-gl');
  engine.setStill(still);
  if (qs.has('t')) { engine.time = parseFloat(qs.get('t')) || 0; engine.instant = true; engine.setStill(true); }
}
const poke = () => { if (engine) engine.poke(); };

// ───────────────────────── input ─────────────────────────
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
window.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || still) return;
  pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
  poke();
}, { passive: true });

let scrollSave = 0;
window.addEventListener('scroll', () => {
  poke(); checkReveals();
  clearTimeout(scrollSave);
  scrollSave = setTimeout(() => {
    try { history.replaceState({ ...(history.state || {}), atlas: true, scroll: window.scrollY }, ''); } catch (e) { /* ignore */ }
  }, 160);
}, { passive: true });

// ───────────────────────── the director ─────────────────────────
let page = null;            // { director(ctx), unmount(), measure() }
let flight = null;          // a camera move between two scenes
let skyBase = 0;            // keeps the sky continuous when the scroll position jumps
const SKY_PER_SCREEN = 1;   // sky units per viewport-height of scroll

const skyY = () => (still ? skyBase : skyBase + (window.scrollY / Math.max(1, window.innerHeight)) * SKY_PER_SCREEN);

function tweenBody(a, b, k) {
  const out = { ...b };
  out.x = lerp(a.x, b.x, k); out.y = lerp(a.y, b.y, k);
  out.r = Math.exp(lerp(Math.log(Math.max(a.r, 0.5)), Math.log(Math.max(b.r, 0.5)), k));
  out.alpha = lerp(a.alpha, b.alpha, k);
  const la = a.light || a.cfg.light, lb = b.light || b.cfg.light;
  out.light = norm3([lerp(la[0], lb[0], k), lerp(la[1], lb[1], k), lerp(la[2], lb[2], k)]);
  return out;
}

function blend(a, b, k) {
  const out = { sky: b.sky, orbits: [], bodies: [], dust: lerp(a.dust || 0, b.dust || 0, k) };
  if (a.sun && k < 0.5) out.sun = { ...a.sun, amt: a.sun.amt * (1 - smooth(0, 0.45, k)) };
  else if (b.sun) out.sun = { ...b.sun, amt: b.sun.amt * smooth(0.6, 1, k) };
  // through hyperspace, toward wherever we are going
  out.warp = Math.pow(Math.sin(Math.PI * clamp(k, 0, 1)), 1.4);
  const to = (b.bodies || [])[0];
  out.vanish = to && to.r > 60 ? [clamp(to.x, 0, window.innerWidth), clamp(to.y, 0, window.innerHeight)] : null;

  for (const o of a.orbits || []) out.orbits.push({ ...o, alpha: o.alpha * (1 - smooth(0, 0.5, k)) });
  for (const o of b.orbits || []) out.orbits.push({ ...o, alpha: o.alpha * smooth(0.5, 1, k) });

  const next = new Map((b.bodies || []).map((x) => [x.key, x]));
  const used = new Set();
  for (const x of a.bodies || []) {
    const y = next.get(x.key);
    if (y) { used.add(x.key); out.bodies.push(tweenBody(x, y, k)); }
    else out.bodies.push({ ...x, alpha: x.alpha * (1 - smooth(0, 0.5, k)) });
  }
  for (const y of b.bodies || []) if (!used.has(y.key)) out.bodies.push({ ...y, alpha: y.alpha * smooth(0.45, 1, k) });
  return out;
}

function direct(ctx) {
  const k = 1 - Math.exp(-ctx.dt * 3.2);
  pointer.x += (pointer.tx - pointer.x) * k;
  pointer.y += (pointer.ty - pointer.y) * k;
  if (Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.002) poke();

  const scene = page ? page.director(ctx) : { sky: { ...home.sky, viewY: skyY() }, bodies: [] };
  if (scene.dust == null) scene.dust = 0.55;
  scene.sky.viewX = still ? 0 : pointer.x * 0.03;
  if (flight) {
    const t = (ctx.now - flight.t0) / flight.dur;
    if (t >= 1) flight = null;
    else { poke(); return blend(flight.from, scene, easeIO(clamp(t, 0, 1))); }
  }
  return scene;
}

const withLight = (cfg, amt = 1) => (still ? cfg.light : norm3([cfg.light[0] + pointer.x * 0.24 * amt, cfg.light[1] - pointer.y * 0.18 * amt, cfg.light[2]]));
const isPortrait = (vw, vh) => vw < 760 || vw < vh * 0.82;

// ───────────────────────── planets pinned to the page ─────────────────────────
// A small emblem beside every card, and a large one wherever a page asks for it.
const pagePos = (el) => { let x = 0, y = 0, e = el; while (e) { x += e.offsetLeft; y += e.offsetTop; e = e.offsetParent; } return { x, y, w: el.offsetWidth, h: el.offsetHeight }; };
const k_ = (s, all) => all.indexOf(s);
function planetSlots() {
  const slots = [...app.querySelectorAll('[data-emblem],[data-planet]')]
    .map((el) => ({ el, id: el.dataset.emblem || el.dataset.planet, big: !!el.dataset.planet, x: 0, y: 0, w: 0, h: 0, size: 0 }))
    .filter((s) => WORLDS[s.id] && !s.el.closest('.store-head'));     // the heading's planet is the page's opening shot
  return {
    measure() { for (const s of slots) { const r = pagePos(s.el); s.x = r.x + r.w / 2; s.y = r.y + r.h / 2; s.w = r.w; s.h = r.h; s.size = Math.min(r.w, r.h); } },
    bodies(sy, vh, taken) {
      const out = [];
      slots.forEach((s, k) => {
        const y = s.y - sy;
        if (s.size < 2 || y < -s.size || y > vh + s.size) return;
        const w = WORLDS[s.id];
        if (s.el.dataset.view === 'close') {               // no screenshots: a window on to the world itself, flown past up close
          const k = w.cfg.look, R = s.w * (k.ring[3] ? 0.42 : k.kind === 8 ? 0.4 : 0.86), key = `${s.id}~w${k_(s, slots)}`;
          out.push({ key, cfg: w.cfg, x: s.x + s.w * 0.16 - pointer.x * 8, y: y + (k.ring[3] ? 0 : R * 0.62), r: R, alpha: s.big ? 1 : smooth(vh * 1.04, vh * 0.88, y), turn: 2.4, clip: [s.x - s.w / 2, y - s.h / 2, s.w, s.h], light: withLight(w.cfg, 0.7) });
          return;
        }
        const r = (s.size / 2 / Math.max(1, w.cfg.extent || 1)) * (s.big ? 0.92 : 1);
        const key = taken.has(s.id) ? `${s.id}~${k}` : s.id;
        taken.add(s.id);
        out.push({ key, cfg: w.cfg, x: s.x - pointer.x * (s.big ? 5 : 1.5), y, r, alpha: s.big ? 1 : smooth(vh * 1.04, vh * 0.88, y), light: withLight(w.cfg, 0.7) });
      });
      return out;
    },
  };
}

// ───────────────────────── scene: the atlas (landing) ─────────────────────────
function mountAtlas({ first }) {
  const hero = app.querySelector('.first-light');
  const chapters = [...app.querySelectorAll('.chapter')].map((el) => ({ el, w: WORLDS[el.dataset.world], top: 0, h: 1, mid: 0 })).filter((c) => c.w);
  const orreryEl = app.querySelector('.orrery');
  const rail = app.querySelector('.rail');
  const railLinks = rail ? [...rail.querySelectorAll('a')] : [];
  const n = chapters.length;
  const m = { orrery: { top: 1e9, left: 0, w: 1, h: 1 } };
  let active = -2, railOn = null;
  const slots = planetSlots();
  let tintId = null, tintTo = 0, tint = 0;
  const onCard = (e) => { const a = e.target.closest && e.target.closest('[data-card]'); if (a) { tintId = a.dataset.card; tintTo = 1; } else tintTo = 0; poke(); };
  app.addEventListener('pointerover', onCard); app.addEventListener('focusin', onCard);
  const autoStage = app.querySelector('[data-stage][data-auto]');
  let autoHold = false;
  const hold = () => { autoHold = true; }, release = () => { autoHold = false; };
  if (autoStage) { autoStage.addEventListener('pointerenter', hold); autoStage.addEventListener('pointerleave', release); autoStage.addEventListener('focusin', hold); autoStage.addEventListener('focusout', release); }
  const autoTimer = autoStage ? setInterval(() => {
    if (still || autoHold || document.hidden) return;
    const r = autoStage.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    stepShot(autoStage, 1);
  }, 5200) : 0;

  const measure = () => {
    const sy = window.scrollY;
    for (const c of chapters) { const r = c.el.getBoundingClientRect(); c.top = r.top + sy; c.h = Math.max(1, r.height); c.mid = c.top + c.h / 2; }
    slots.measure();
    if (orreryEl) { const r = orreryEl.getBoundingClientRect(); m.orrery = { top: r.top + sy, left: r.left, w: r.width, h: r.height }; }
  };

  // ── first light: the dawn sequence ──
  const forced = qs.has('p') ? clamp(parseFloat(qs.get('p')) || 0, 0, 1) : null;
  const timed = hero ? [...hero.querySelectorAll('[data-at]')] : [];
  const runIntro = !!engine && first && !still && forced === null && qs.get('intro') !== '0' && window.scrollY < 40;
  let introP = runIntro ? 0 : 1, introT = runIntro ? 0 : 99, introRate = 1 / 5.4;
  const timers = [];
  const showTimed = () => timed.forEach((el, i) => { el.style.setProperty('--i', i); el.classList.add('is-in'); });
  const hurryEvents = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
  const hurry = () => {
    hurryEvents.forEach((ev) => window.removeEventListener(ev, hurry));
    if (introP >= 1) return;
    introRate = 1.6; timers.forEach(clearTimeout); showTimed();
  };
  if (runIntro) {
    for (const el of timed) timers.push(setTimeout(() => el.classList.add('is-in'), +el.dataset.at));
    hurryEvents.forEach((ev) => window.addEventListener(ev, hurry, { passive: true }));
  } else showTimed();

  // ── orrery hover ──
  const hot = Object.fromEntries(ORDER.map((id) => [id, 0]));
  let hotId = null;
  const onHot = (e) => { const a = e.target.closest && e.target.closest('[data-world-link]'); hotId = a ? a.dataset.worldLink : null; poke(); };
  const onCold = () => { hotId = null; poke(); };
  const cat = app.querySelector('.catalogue');
  if (cat) { cat.addEventListener('pointerover', onHot); cat.addEventListener('focusin', onHot); cat.addEventListener('pointerleave', onCold); cat.addEventListener('focusout', onCold); }

  const director = (ctx) => {
    const vw = window.innerWidth, vh = window.innerHeight, sy = window.scrollY, unit = Math.min(vw, vh);
    const portrait = isPortrait(vw, vh);
    const bodies = [], orbits = [];

    // dawn
    if (introP < 1) { introP = Math.min(1, introP + ctx.dt * introRate); poke(); }
    introT += ctx.dt;
    const progress = forced !== null ? forced : introP;
    const R = clamp(1.3 * vw, 0.62 * vh, 2.3 * vh);
    const apex = vh * (portrait ? 0.8 : 0.755);
    const sink = still ? -sy : sy * 0.5;
    const dawn = 1 - smooth(0.75, 1.3, sy / vh);
    let sun = null;
    if (dawn > 0.004) {
      // the sun climbs from behind the world; scrolling lets it climb a little further
      const pr = smooth(0, 1, progress), climb = still ? 0 : clamp(sy / vh, 0, 1);
      const lift = lerp(-0.16, 0.17, pr) + climb * 0.35, cx = vw / 2, cy = apex + R + sink;
      const sx = cx + vw * (portrait ? 0.16 : 0.2) + pointer.x * vw * 0.02;
      const dx = (sx - cx) / R, top = Math.sqrt(Math.max(0, 1 - dx * dx));
      bodies.push({ key: '~dawn', cfg: home.dawn, x: cx, y: cy, r: R, alpha: dawn, light: norm3([dx * 1.1 + 0.05, lift + 0.02, -0.92 + climb * 0.7]) });
      sun = { x: sx, y: cy - top * R + lerp(0.05, -0.012, pr) * vh, amt: dawn * smooth(0.3, 0.85, pr), size: 0.015 };
    }

    // which chapter is the camera on?  s is continuous: 2.5 = half way from world 2 to world 3
    const c = sy + vh / 2;
    let s = -9;
    if (n) {
      if (c <= chapters[0].mid) s = (c - chapters[0].mid) / chapters[0].h;
      else if (c >= chapters[n - 1].mid) s = n - 1 + (c - chapters[n - 1].mid) / chapters[n - 1].h;
      else { let i = 0; while (i < n - 2 && c > chapters[i + 1].mid) i++; s = i + (c - chapters[i].mid) / (chapters[i + 1].mid - chapters[i].mid); }
    }
    const travel = still ? 1 : 0.78;
    let focus = [0.35, 0.45], nearest = 9;
    const i0 = Math.floor(s);
    for (let k = i0 - 1; k <= i0 + 2; k++) {
      if (k < 0 || k >= n) continue;
      const d = s - k, ad = Math.abs(d);
      if (ad > 1.12) continue;
      const w = chapters[k].w, shot = portrait ? w.shotM : w.shot;
      const x = shot.x * vw - pointer.x * vw * 0.006 * (0.6 + shot.r * 2);
      const y = (shot.y - d * travel) * vh - pointer.y * vh * 0.004;
      const r = shot.r * unit * (still ? 1 : 1 - 0.07 * ad);
      bodies.push({ key: w.id, cfg: w.cfg, x, y, r, alpha: 1 - smooth(0.45, 1.02, ad), light: withLight(w.cfg) });
      if (ad < nearest) { nearest = ad; focus = [(x - vw / 2) / (vh / 2), (vh / 2 - y) / (vh / 2)]; }
    }

    // sky colour follows the worlds
    const ia = clamp(Math.floor(s), 0, n - 1), ib = clamp(ia + 1, 0, n - 1);
    const f = s <= 0 || s >= n - 1 ? 0 : smooth(0.28, 0.72, s - ia);
    const inVoyage = smooth(-1.3, -0.3, s) * (1 - smooth(n - 1 + 0.3, n - 1 + 1.05, s));
    let pal = n ? mixSky(home.sky, mixSky(chapters[ia].w.skyc, chapters[ib].w.skyc, f), inVoyage) : home.sky;
    tint += (tintTo - tint) * (1 - Math.exp(-ctx.dt * 1.6));
    if (Math.abs(tintTo - tint) > 0.004) poke();
    if (tint > 0.004 && WORLDS[tintId]) pal = mixSky(pal, WORLDS[tintId].skyc, tint * 0.85);
    bodies.push(...slots.bodies(sy, vh, new Set()));
    if (inVoyage < 0.5) focus = [lerp(0.2, focus[0], inVoyage * 2), lerp(0.5, focus[1], inVoyage * 2)];

    // rail
    if (rail) {
      const on = s > -0.5 && s < n - 0.5;
      if (on !== railOn) { railOn = on; rail.classList.toggle('is-on', on); }
      const idx = on ? clamp(Math.round(s), 0, n - 1) : -1;
      if (idx !== active) {
        railLinks.forEach((a, i) => { a.classList.toggle('is-active', i === idx); if (i === idx) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
        active = idx;
      }
    }

    // the system, entire
    const o = m.orrery, oy = o.top - sy;
    if (orreryEl && oy < vh * 1.1 && oy + o.h > -vh * 0.2) {
      const cx = o.left + o.w / 2, cy = oy + o.h / 2;
      const vis = smooth(vh * 1.05, vh * 0.5, oy) * (1 - smooth(-o.h * 0.55, -o.h * 1.1, oy));
      const tiltK = 0.37, rot = -0.14;
      const A = Math.min(o.w * 0.48, (o.h * 0.5) / (tiltK + 0.06));
      const a0 = A * 0.19, step = (A - a0) / Math.max(1, ORDER.length - 1);
      const cr = Math.cos(rot), sr = Math.sin(rot);
      bodies.push({ key: '~star', cfg: home.star, x: cx, y: cy, r: clamp(unit * 0.034, 11, 34), alpha: vis });
      const back = [], front = [];
      ORDER.forEach((id, k) => {
        const w = WORLDS[id];
        const a = a0 + step * k;
        const th = 0.7 + k * 2.39996 + ctx.time * 0.1 * Math.pow(a0 / a, 1.5);
        const ex = Math.cos(th) * a, ey = Math.sin(th) * a * tiltK;
        const x = cx + ex * cr - ey * sr, y = cy + ex * sr + ey * cr;
        hot[id] += ((hotId === id ? 1 : 0) - hot[id]) * (1 - Math.exp(-ctx.dt * 6));
        if (hot[id] > 0.004 && hot[id] < 0.996) poke();
        const base = clamp(unit * 0.021, 7, 21) * (w.orbit.size || 1) * (1 + 0.16 * Math.sin(th));
        const body = {
          key: bodies.some((b) => b.key === id) ? id + '~o' : id, cfg: w.cfg, x, y,
          r: base * (1 + 1.1 * hot[id]), alpha: vis,
          light: norm3([cx - x, y - cy, -Math.sin(th) * a * 0.85 + a * 0.12]),
        };
        (Math.sin(th) < 0 ? back : front).push(body);
        orbits.push({ cx, cy, rx: a, ry: a * tiltK, rot, head: (th / TAU) % 1, alpha: vis * (0.13 + 0.4 * hot[id]), trail: 1 });
      });
      bodies.unshift(...back); bodies.push(...front);
    }

    const skyFade = runIntro ? smooth(0, 2.2, introT) : 1;
    return { sky: { ...pal, focus, viewY: skyY(), fade: skyFade, dim: lerp(1, 0.62, smooth(0.5, 1.1, sy / vh)) }, sun, bodies, orbits, dust: 0.7 };
  };

  return {
    director, measure,
    unmount() { timers.forEach(clearTimeout); clearInterval(autoTimer); app.removeEventListener('pointerover', onCard); app.removeEventListener('focusin', onCard); hurryEvents.forEach((ev) => window.removeEventListener(ev, hurry)); },
  };
}

// ───────────────────────── scene: one world ─────────────────────────
function mountWorld() {
  const w = WORLDS[app.dataset.world];
  const next = WORLDS[app.dataset.next];
  const onward = app.querySelector('.onward');
  const m = { onwardTop: 1e9 };
  const slots = planetSlots();
  const measure = () => { if (onward) m.onwardTop = onward.offsetTop; slots.measure(); };

  const director = () => {
    const vw = window.innerWidth, vh = window.innerHeight, sy = window.scrollY, unit = Math.min(vw, vh);
    const portrait = isPortrait(vw, vh);
    const taken = new Set(next ? [next.id] : []);
    const bodies = [];
    let sky = w ? w.skyc : home.sky, focus = [0.55, 0.35], sun = null;
    // the opening shot: this world, as large as the lens allows, sinking away slower than the page
    let own = null;
    const gone = smooth(0.7, 1.5, sy / vh);
    if (w && gone < 0.997) {
      const k = w.cfg.look, shot = portrait ? k.shotM : k.shot, on = still ? 1 : 0.62, s = clamp(sy / vh, 0, 1.6);
      const squarer = portrait ? 0 : clamp(1.78 - vw / vh, 0, 0.7);      // less room beside the title: step back a little
      const r = shot.r * unit * (1 - squarer * 0.35) * (still ? 1 : 1 + 0.16 * s);
      own = { key: w.id, cfg: w.cfg, x: (shot.x + squarer * 0.05) * vw - pointer.x * vw * 0.010, y: (shot.y - squarer * 0.12) * vh - sy * on - pointer.y * vh * 0.008, r, alpha: 1 - gone, light: withLight(w.cfg), turn: still ? 0 : s * 0.5 };
      bodies.push(own); taken.add(w.id);
      if (k.sun) sun = { x: own.x + (k.sun[0] + pointer.x * 0.04) * r, y: own.y - (k.sun[1] - pointer.y * 0.03) * r, amt: 0.8 * (1 - gone), size: 0.012 };
    }
    bodies.push(...slots.bodies(sy, vh, taken));
    if (own) focus = [(own.x - vw / 2) / (vh / 2), (vh / 2 - own.y) / (vh / 2)];

    // the next world rises at the foot of the page
    if (next && onward) {
      const top = m.onwardTop - sy;
      const near = clamp(1 - top / vh, 0, 1);            // 0: section just entering, 1: section fills the view
      if (near > 0.001) {
        const R = (portrait ? 1.25 : 1.75) * unit;
        const rise = easeIO(near);
        const apex = vh * (1.06 - 0.36 * rise);
        const y = still ? top + vh * 0.7 + R : apex + R;
        bodies.push({ key: next.id, cfg: next.cfg, x: vw / 2 - pointer.x * vw * 0.004, y, r: R, alpha: smooth(0, 0.3, near), light: norm3([-0.42, 0.8, -0.42]) });
        sky = mixSky(sky, next.skyc, smooth(0.15, 0.95, near));
        focus = [lerp(focus[0], 0, near), lerp(focus[1], -0.5, near)];
      }
    }
    return { sky: { ...sky, focus, viewY: skyY(), dim: lerp(1, 0.55, smooth(0.35, 1, sy / vh) * (1 - smooth(0.1, 0.8, clamp(1 - (m.onwardTop - sy) / vh, 0, 1)))) }, sun, bodies, orbits: [], dust: 0.8 };
  };
  return { director, measure, unmount() {} };
}

function mountLost() {
  const director = () => {
    const vw = window.innerWidth, vh = window.innerHeight, portrait = isPortrait(vw, vh);
    return {
      sky: { ...home.sky, density: 0.3, focus: [0.3, 0.2], viewY: skyY() }, orbits: [], dust: 0.6,
      bodies: [{ key: '~hole', cfg: home.hole, x: vw * 0.5 - pointer.x * vw * 0.008, y: vh * (portrait ? 0.30 : 0.31) - window.scrollY * 0.7, r: Math.min(vw * 0.15, vh * 0.135), alpha: 1, tilt: [0.15 + pointer.y * 0.06, -0.16 + pointer.x * 0.03] }],
    };
  };
  return { director, measure() {}, unmount() {} };
}

// ───────────────────────── reveals ─────────────────────────
// Checked by position, not by an observer, so text can never be left hidden.
let pending = [];
function checkReveals() {
  if (!pending.length) return;
  const limit = window.innerHeight * 0.95;
  pending = pending.filter((el) => { if (el.getBoundingClientRect().top < limit) { el.classList.add('is-in'); return false; } return true; });
}
function watchReveals() {
  pending = [...app.querySelectorAll('[data-reveal]:not([data-at])')];
  checkReveals();
}

// ───────────────────────── the stage: screenshots and play ─────────────────────────
let playing = null;
// the picture lights the wall behind it, from its own thumbnail
function glow(stage, thumb) {
  if (!thumb) return;
  let g = stage.querySelector('.stage__glow');
  if (!g) { g = document.createElement('span'); g.className = 'stage__glow'; g.setAttribute('aria-hidden', 'true'); stage.prepend(g); }
  g.style.backgroundImage = `url("${thumb.src}")`;
}
app.addEventListener('pointermove', (e) => {
  if (still || e.pointerType === 'touch') return;
  const card = e.target.closest && e.target.closest('.card');
  if (!card) return;
  const r = card.querySelector('.card__cover').getBoundingClientRect();
  card.classList.add('is-lit');
  card.style.setProperty('--mx', clamp((e.clientX - r.left) / r.width, 0, 1).toFixed(3));
  card.style.setProperty('--my', clamp((e.clientY - r.top) / r.height, 0, 1).toFixed(3));
}, { passive: true });
app.addEventListener('pointerout', (e) => { const card = e.target.closest && e.target.closest('.card'); if (card && !card.contains(e.relatedTarget)) card.classList.remove('is-lit'); });
function showShot(stage, k) {
  const thumbs = [...stage.querySelectorAll('.thumb')];
  const img = stage.querySelector('[data-main]');
  if (!thumbs.length || !img) return;
  k = ((k % thumbs.length) + thumbs.length) % thumbs.length;
  const t = thumbs[k];
  thumbs.forEach((b, i) => { b.classList.toggle('is-on', i === k); b.setAttribute('aria-pressed', String(i === k)); });
  stage.dataset.at = k;
  const cap = stage.querySelector('[data-cap]'), count = stage.querySelector('[data-count]');
  if (cap) cap.textContent = t.dataset.cap;
  if (count) count.textContent = `${k + 1} / ${thumbs.length}`;
  glow(stage, t.querySelector('img'));
  if (img.getAttribute('src') !== t.dataset.src) {
    const next = new Image();
    img.classList.add('is-swapping');
    const done = () => { img.src = t.dataset.src; img.alt = t.dataset.cap; img.classList.remove('is-swapping'); };
    next.onload = done; next.onerror = done; next.src = t.dataset.src;
  }
  const strip = t.parentElement;
  if (strip && strip.scrollWidth > strip.clientWidth) strip.scrollTo({ left: t.offsetLeft - strip.clientWidth / 2 + t.offsetWidth / 2, behavior: still ? 'instant' : 'smooth' });
}
function stepShot(stage, d) { showShot(stage, (+stage.dataset.at || 0) + d); }
function stopGame() {
  if (!playing) return;
  const { stage, frame } = playing;
  playing = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  frame.remove();
  stage.classList.remove('is-playing');
  stage.querySelectorAll('[data-full],[data-stop]').forEach((b) => { b.hidden = true; });
  const count = stage.querySelector('[data-count]'); if (count) count.hidden = false;
  const cap = stage.querySelector('[data-cap]'), on = stage.querySelector('.thumb.is-on');
  if (cap && on) cap.textContent = on.dataset.cap;
  if (engine) engine.setStill(still);
}
function playGame(stage) {
  const btn = stage.querySelector('[data-play]'), screen = stage.querySelector('[data-screen]');
  if (!btn || !screen || playing) return;
  const frame = document.createElement('iframe');
  frame.src = btn.dataset.play;
  frame.title = btn.dataset.title;
  frame.allow = 'fullscreen; gamepad; autoplay';
  frame.addEventListener('load', () => { try { frame.focus(); } catch (e) { /* ignore */ } });
  screen.append(frame);
  stage.classList.add('is-playing');
  stage.querySelectorAll('[data-full],[data-stop]').forEach((b) => { b.hidden = false; });
  const count = stage.querySelector('[data-count]'); if (count) count.hidden = true;
  const cap = stage.querySelector('[data-cap]'); if (cap) cap.textContent = `${btn.dataset.title} is running here. Click inside it to take control.`;
  playing = { stage, frame };
  if (engine) engine.setStill(true);          // leave the graphics card to the game
}
app.addEventListener('click', (e) => {
  const at = (sel) => e.target.closest && e.target.closest(sel);
  const stage = at('[data-stage]');
  if (at('[data-play-go]')) {
    const st = app.querySelector('[data-stage]');
    if (st) { st.scrollIntoView({ block: 'center', behavior: still ? 'instant' : 'smooth' }); playGame(st); }
    return;
  }
  if (!stage) return;
  const thumb = at('.thumb');
  if (thumb) { if (playing) stopGame(); showShot(stage, +thumb.dataset.shot); }
  else if (at('[data-play]')) playGame(stage);
  else if (at('[data-stop]')) stopGame();
  else if (at('[data-full]')) { const sc = stage.querySelector('[data-screen]'); if (sc && sc.requestFullscreen) sc.requestFullscreen().catch(() => {}); }
  else if (at('[data-main]')) stepShot(stage, 1);
});
app.addEventListener('keydown', (e) => {
  const stage = e.target.closest && e.target.closest('[data-stage]');
  if (!stage || playing || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
  e.preventDefault();
  stepShot(stage, e.key === 'ArrowRight' ? 1 : -1);
  const on = stage.querySelector('.thumb.is-on'); if (on) on.focus({ preventScroll: true });
});

// ───────────────────────── live signals from GitHub ─────────────────────────
const LIVE_KEY = 'atlas-live-v2';
let livePromise = null;
try { sessionStorage.removeItem('atlas-live-v1'); } catch (e) { /* ignore */ }
function live() {
  if (livePromise) return livePromise;
  livePromise = (async () => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(LIVE_KEY) || 'null');
      if (cached && Date.now() - cached.t < 30 * 60e3) return cached.d;
    } catch (e) { /* ignore */ }
    try {
      const res = await fetch(`https://api.github.com/users/${encodeURIComponent(SITE.owner)}/repos?per_page=100&sort=pushed`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return null;
      const list = (await res.json()).filter((r) => !r.fork && !r.private && !r.archived)
        .map((r) => ({ n: r.name, p: r.pushed_at }));
      try { sessionStorage.setItem(LIVE_KEY, JSON.stringify({ t: Date.now(), d: list })); } catch (e) { /* ignore */ }
      return list;
    } catch (e) { return null; }
  })();
  return livePromise;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(iso, format) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return format === 'short' ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function applyLive(list) {
  if (!list) return;
  const by = new Map(list.map((r) => [r.n.toLowerCase(), r]));
  app.querySelectorAll('time[data-live="pushed"]').forEach((el) => {
    const r = by.get((el.dataset.repo || '').toLowerCase());
    if (!r || !r.p) return;
    if (new Date(r.p) <= new Date(el.getAttribute('datetime'))) return;       // the page already knows something newer
    const text = fmtDate(r.p, el.dataset.format);
    if (text) { el.setAttribute('datetime', r.p); el.textContent = text; }
  });
}

// ───────────────────────── motion switch ─────────────────────────
function syncMotion() {
  const b = app.querySelector('[data-motion]');
  if (!b) return;
  b.setAttribute('aria-pressed', String(still));
  b.setAttribute('aria-label', 'Pause motion');
  b.textContent = still ? 'Motion · paused' : 'Motion · on';
}
function setStill(v) {
  still = v;
  store.set('atlas-motion', v ? 'off' : 'on');
  root.classList.toggle('still', v);
  if (playing) stopGame();
  if (v) { pointer.tx = pointer.ty = pointer.x = pointer.y = 0; }
  if (engine) engine.setStill(v);
  syncMotion();
}

// ───────────────────────── mounting a page ─────────────────────────
let resizeWatch = null;
function mount({ first = false } = {}) {
  const kind = app.dataset.page;
  page = kind === 'atlas' ? mountAtlas({ first }) : kind === 'world' ? mountWorld() : mountLost();
  app.querySelectorAll('[data-stage]').forEach((st) => glow(st, st.querySelector('.thumb img')));
  page.measure();
  watchReveals();
  syncMotion();
  if (resizeWatch) resizeWatch.disconnect();
  if ('ResizeObserver' in window) { resizeWatch = new ResizeObserver(() => { if (page) page.measure(); poke(); }); resizeWatch.observe(app); }
  if (engine) {                                     // what will scroll into view here, readied while the visitor reads
    const near = kind === 'world' ? [app.dataset.next, ...[...app.querySelectorAll('[data-planet]')].map((e) => e.dataset.planet)] : kind === 'lost' ? [] : ORDER;
    engine.prime([...new Set(near)].filter((id) => WORLDS[id]).map((id) => WORLDS[id].cfg));
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (page) page.measure(); });
  live().then(applyLive);
  poke();
}

function unmount() {
  stopGame();
  if (page) page.unmount();
  page = null;
}

window.addEventListener('resize', () => { if (page) page.measure(); checkReveals(); poke(); });

app.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-motion]');
  if (b) setStill(!still);
});

// ───────────────────────── travel ─────────────────────────
const siteRoot = new URL(app.dataset.root || './', location.href);
const pages = new Map();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fetchPage(href) {
  if (!pages.has(href)) {
    pages.set(href, fetch(href, { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    }).catch((err) => { pages.delete(href); throw err; }));
  }
  return pages.get(href);
}

const pageKey = (u) => u.origin + u.pathname.replace(/index\.html$/, '') + u.search;

function internal(a) {
  if (!a || !a.href || (a.target && a.target !== '_self') || a.hasAttribute('download')) return null;
  let u;
  try { u = new URL(a.href, location.href); } catch (e) { return null; }
  if (u.origin !== location.origin || !u.pathname.startsWith(siteRoot.pathname)) return null;
  if (!/(\/|\.html)$/.test(u.pathname)) return null;
  return u;
}

let travelling = false, queued = null;

async function travel(url, { push = true, scroll = null } = {}) {
  if (travelling) { queued = { url, push, scroll }; return; }
  travelling = true;
  const target = pageKey(url);
  try {
    const loading = fetchPage(target);
    app.classList.add('is-leaving');
    const [text] = await Promise.all([loading, wait(still ? 90 : 400)]);
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const incoming = doc.getElementById('app');
    if (!incoming) throw new Error('not an atlas page');

    const from = engine && engine.lastScene ? engine.lastScene : null;
    const oldSky = skyY();
    unmount();
    if (push) history.pushState({ atlas: true, scroll: 0 }, '', url.href);
    document.title = doc.title;
    for (const sel of ['meta[name="description"]', 'link[rel="canonical"]']) {
      const a = document.head.querySelector(sel), b = doc.head.querySelector(sel);
      if (a && b) a.setAttribute(a.tagName === 'LINK' ? 'href' : 'content', b.getAttribute(b.tagName === 'LINK' ? 'href' : 'content'));
    }
    for (const name of [...app.getAttributeNames()]) if (name.startsWith('data-')) app.removeAttribute(name);
    for (const name of incoming.getAttributeNames()) if (name.startsWith('data-')) app.setAttribute(name, incoming.getAttribute(name));
    app.replaceChildren(...[...incoming.childNodes].map((nd) => document.importNode(nd, true)));

    // where to land
    let y = scroll;
    if (y == null) {
      y = 0;
      if (url.hash.length > 1) { const el = document.getElementById(decodeURIComponent(url.hash.slice(1))); if (el) y = el.getBoundingClientRect().top + window.scrollY; }
    }
    window.scrollTo({ top: y, left: 0, behavior: 'instant' });
    skyBase += oldSky - skyY();                    // the stars do not jump

    app.style.setProperty('--wait', still ? '0ms' : '420ms');
    setTimeout(() => app.style.removeProperty('--wait'), 1600);
    mount();
    if (from && !still) flight = { from, t0: performance.now(), dur: 2300 };
    app.classList.remove('is-leaving');

    const main = document.getElementById('main');
    if (main) main.focus({ preventScroll: true });
    if (announcer) announcer.textContent = document.title;
  } catch (err) {
    location.href = url.href;                      // anything unexpected: a plain page load still works
    return;
  } finally {
    travelling = false;
  }
  if (queued) { const q = queued; queued = null; travel(q.url, q); }
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  const url = internal(a);
  if (!url) return;
  const here = new URL(location.href);
  if (pageKey(url) === pageKey(here)) {
    if (url.hash) return;                          // an in-page jump: the browser does it
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: still ? 'instant' : 'smooth' });
    return;
  }
  e.preventDefault();
  travel(url);
});

// warm the next page as soon as intent is visible
const warm = (e) => { const url = internal(e.target.closest && e.target.closest('a[href]')); if (url && pageKey(url) !== pageKey(new URL(location.href))) fetchPage(pageKey(url)).catch(() => {}); };
document.addEventListener('pointerover', warm, { passive: true });
document.addEventListener('focusin', warm);
document.addEventListener('touchstart', warm, { passive: true });

window.addEventListener('popstate', (e) => {
  const url = new URL(location.href);
  travel(url, { push: false, scroll: e.state && typeof e.state.scroll === 'number' ? e.state.scroll : null });
});

// ───────────────────────── begin ─────────────────────────
try { history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
{
  const st = history.state;
  if (qs.has('y')) window.scrollTo({ top: parseFloat(qs.get('y')) || 0, behavior: 'instant' });
  else if (st && typeof st.scroll === 'number') window.scrollTo({ top: st.scroll, behavior: 'instant' });
  else if (location.hash.length > 1) { const el = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (el) el.scrollIntoView({ behavior: 'instant', block: 'start' }); }
}
mount({ first: true });
if (engine) { engine.director = direct; engine.start(); }
window.__atlas = { engine, get page() { return page; } };
