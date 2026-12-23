// ════════════════════════════════════════════════════════════════════
// engine.js — one WebGL canvas behind the whole site.
// Each frame:  nebula (1/3 res, offscreen) → sky + stars → orbit lines
//              → dawn limb → worlds.
// The engine knows nothing about pages. A "director" function hands it a
// scene description every frame; the engine only draws it.
// ════════════════════════════════════════════════════════════════════
import { QUAD_VS, NEBULA_FS, SKY_FS, WORLD_FS, LIMB_FS, ORBIT_VS, ORBIT_FS } from './shaders.js?v=b337eca554';

const ORBIT_SEGMENTS = 160;
const NEBULA_DIVISOR = 3;          // nebula is rendered at 1/3 resolution
const PIXEL_BUDGET = 5.2e6;        // never shade more device pixels than this per frame

export const hex = (h) => {
  const s = h.replace('#', '');
  const n = parseInt(s.length === 3 ? s.replace(/(.)/g, '$1$1') : s, 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || 'shader failed to compile';
    gl.deleteShader(s);
    throw new Error(log);
  }
  return s;
}

function link(gl, vs, fs, attribs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'program failed to link');
  const cache = Object.create(null);
  return { p, u: (n) => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(p, n))) };
}

export function createEngine(canvas) {
  const attrs = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'default' };
  let gl = null;
  try { gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs); } catch (e) { gl = null; }
  if (!gl) return null;

  let P = null;                       // programs
  let quad = null, strip = null;      // buffers
  let fbo = null, nebTex = null, nebW = 0, nebH = 0;

  function build() {
    P = {
      nebula: link(gl, QUAD_VS, NEBULA_FS, ['a_pos']),
      sky: link(gl, QUAD_VS, SKY_FS, ['a_pos']),
      world: link(gl, QUAD_VS, WORLD_FS, ['a_pos']),
      limb: link(gl, QUAD_VS, LIMB_FS, ['a_pos']),
      orbit: link(gl, ORBIT_VS, ORBIT_FS, ['a_pos']),
    };
    quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    const v = new Float32Array((ORBIT_SEGMENTS + 1) * 4);
    for (let i = 0; i <= ORBIT_SEGMENTS; i++) {
      const t = i / ORBIT_SEGMENTS;
      v[i * 4] = t; v[i * 4 + 1] = -1; v[i * 4 + 2] = t; v[i * 4 + 3] = 1;
    }
    strip = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, strip);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);

    nebTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, nebTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    fbo = gl.createFramebuffer();
    nebW = nebH = 0;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enableVertexAttribArray(0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  try { build(); } catch (err) {
    console.warn('[atlas] WebGL setup failed; falling back to the still sky.', err);
    return null;
  }

  // ── state ──
  const self = {
    time: 0, still: false, director: null, fade: 1,
    cssW: 1, cssH: 1, scale: 1, lastScene: null,
    stats: { fps: 0, scale: 1 },
  };
  const sky = {            // smoothed toward the director's target
    void: [0.02, 0.024, 0.04], c1: [0.5, 0.55, 0.7], c2: [0.6, 0.45, 0.5], c3: [0.8, 0.75, 0.6],
    density: 0.5, focus: [0.55, 0.05], seeded: false,
  };
  let W = 1, H = 1, dyn = 1, needResize = true;
  let raf = 0, running = false, lost = false;
  let last = 0, lastDraw = 0, lastActive = 0, ema = 16.7, slowFrames = 0, fastFrames = 0, lastRescale = 0;

  function resize() {
    needResize = false;
    const r = canvas.getBoundingClientRect();
    self.cssW = Math.max(1, r.width); self.cssH = Math.max(1, r.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const budget = Math.sqrt(PIXEL_BUDGET / (self.cssW * self.cssH));
    self.scale = Math.max(0.6, Math.min(dpr, budget) * dyn);
    W = Math.max(2, Math.round(self.cssW * self.scale));
    H = Math.max(2, Math.round(self.cssH * self.scale));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const nw = Math.max(2, Math.ceil(W / NEBULA_DIVISOR)), nh = Math.max(2, Math.ceil(H / NEBULA_DIVISOR));
    if (nw !== nebW || nh !== nebH) {
      nebW = nw; nebH = nh;
      gl.bindTexture(gl.TEXTURE_2D, nebTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, nebW, nebH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, nebTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    self.stats.scale = self.scale;
  }

  const useQuad = () => { gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); };
  const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  const u3 = (prog, name, c) => gl.uniform3f(prog.u(name), c[0], c[1], c[2]);

  function approach(cur, tgt, k) { for (let i = 0; i < cur.length; i++) cur[i] += (tgt[i] - cur[i]) * k; }

  function draw(scene, dt) {
    const s = scene.sky || {};
    const snap = !sky.seeded || s.snap;
    const k = snap ? 1 : 1 - Math.exp(-dt * 2.3);
    if (s.void) approach(sky.void, s.void, k);
    if (s.c1) approach(sky.c1, s.c1, k);
    if (s.c2) approach(sky.c2, s.c2, k);
    if (s.c3) approach(sky.c3, s.c3, k);
    if (s.focus) approach(sky.focus, s.focus, snap ? 1 : 1 - Math.exp(-dt * 1.4));
    if (typeof s.density === 'number') sky.density += (s.density - sky.density) * k;
    sky.seeded = true;
    const viewX = s.viewX || 0, viewY = s.viewY || 0;

    // 1 ─ nebula, low resolution
    gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, nebW, nebH);
    let p = P.nebula; gl.useProgram(p.p); useQuad();
    gl.uniform2f(p.u('u_res'), nebW, nebH);
    gl.uniform1f(p.u('u_time'), self.time);
    gl.uniform2f(p.u('u_view'), viewX, viewY);
    u3(p, 'u_c1', sky.c1); u3(p, 'u_c2', sky.c2); u3(p, 'u_c3', sky.c3);
    gl.uniform1f(p.u('u_density'), sky.density);
    gl.uniform2f(p.u('u_focus'), sky.focus[0], sky.focus[1]);
    gl.uniform1f(p.u('u_seed'), s.seed || 0);
    tri();

    // 2 ─ sky: void + nebula + stars + grain
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    p = P.sky; gl.useProgram(p.p); useQuad();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, nebTex);
    gl.uniform1i(p.u('u_neb'), 0);
    gl.uniform2f(p.u('u_res'), W, H);
    gl.uniform1f(p.u('u_time'), self.time);
    gl.uniform2f(p.u('u_view'), viewX, viewY);
    u3(p, 'u_void', sky.void);
    u3(p, 'u_c1', sky.c1); u3(p, 'u_c2', sky.c2); u3(p, 'u_c3', sky.c3);
    gl.uniform1f(p.u('u_density'), sky.density);
    gl.uniform1f(p.u('u_seed'), s.seed || 0);
    gl.uniform1f(p.u('u_px'), self.scale);
    gl.uniform1f(p.u('u_fade'), self.fade * (typeof s.fade === 'number' ? s.fade : 1));
    gl.uniform1f(p.u('u_meteor'), s.meteor || 0);
    tri();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // 3 ─ orbit lines
    const orbits = scene.orbits;
    if (orbits && orbits.length) {
      p = P.orbit; gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, strip); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(p.u('u_res'), W, H);
      gl.uniform1f(p.u('u_width'), Math.max(0.75, self.scale * 0.55));
      for (const o of orbits) {
        if (!(o.alpha > 0.003)) continue;
        gl.uniform2f(p.u('u_c'), o.cx * self.scale, H - o.cy * self.scale);
        gl.uniform2f(p.u('u_rad'), o.rx * self.scale, o.ry * self.scale);
        gl.uniform1f(p.u('u_rot'), o.rot || 0);
        gl.uniform1f(p.u('u_head'), o.head || 0);
        gl.uniform1f(p.u('u_alpha'), o.alpha * self.fade);
        gl.uniform1f(p.u('u_trail'), o.trail == null ? 1 : o.trail);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, (ORBIT_SEGMENTS + 1) * 2);
      }
    }

    gl.enable(gl.SCISSOR_TEST);

    // 4 ─ the dawn limb
    const L = scene.limb;
    if (L && L.alpha > 0.003) {
      const top = Math.min(H, Math.ceil(H - (L.cy - L.r) * self.scale + (L.glow || 0.6) * H));
      if (top > 0) {
        gl.scissor(0, 0, W, top);
        p = P.limb; gl.useProgram(p.p); useQuad();
        gl.uniform2f(p.u('u_res'), W, H);
        gl.uniform1f(p.u('u_time'), self.time);
        gl.uniform1f(p.u('u_progress'), L.progress);
        gl.uniform2f(p.u('u_center'), (L.cx - self.cssW / 2) / self.cssH, (self.cssH / 2 - L.cy) / self.cssH);
        gl.uniform1f(p.u('u_radius'), L.r / self.cssH);
        gl.uniform1f(p.u('u_sunX'), (L.sunX || 0) / self.cssH);
        u3(p, 'u_tintCool', L.cool || [0.36, 0.56, 1.0]);
        u3(p, 'u_tintWarm', L.warm || [1.0, 0.78, 0.55]);
        gl.uniform1f(p.u('u_alpha'), L.alpha * self.fade);
        gl.uniform1f(p.u('u_px'), self.scale);
        tri();
      }
    }

    // 5 ─ worlds
    const bodies = scene.bodies;
    if (bodies && bodies.length) {
      p = P.world; gl.useProgram(p.p); useQuad();
      gl.uniform2f(p.u('u_res'), W, H);
      gl.uniform1f(p.u('u_time'), self.time);
      for (const b of bodies) {
        const c = b.cfg, a = b.alpha * self.fade;
        const r = b.r * self.scale;
        if (!(a > 0.003) || r < 0.75) continue;
        const cx = b.x * self.scale, cy = H - b.y * self.scale;
        const ext = r * (c.extent || 1.6) + 2;
        const x0 = Math.max(0, Math.floor(cx - ext)), y0 = Math.max(0, Math.floor(cy - ext));
        const x1 = Math.min(W, Math.ceil(cx + ext)), y1 = Math.min(H, Math.ceil(cy + ext));
        if (x1 <= x0 || y1 <= y0) continue;
        gl.scissor(x0, y0, x1 - x0, y1 - y0);
        gl.uniform2f(p.u('u_center'), cx, cy);
        gl.uniform1f(p.u('u_rpx'), r);
        gl.uniform1f(p.u('u_alpha'), a);
        gl.uniform1f(p.u('u_type'), c.type);
        gl.uniform1f(p.u('u_seed'), c.seed);
        u3(p, 'u_colA', c.colA); u3(p, 'u_colB', c.colB); u3(p, 'u_colC', c.colC); u3(p, 'u_colD', c.colD);
        u3(p, 'u_atmo', c.atmo);
        gl.uniform1f(p.u('u_atmoAmt'), c.atmoAmt);
        const l = b.light || c.light;
        gl.uniform3f(p.u('u_light'), l[0], l[1], l[2]);
        gl.uniform1f(p.u('u_spin'), c.spin);
        gl.uniform1f(p.u('u_tilt'), c.tilt);
        gl.uniform4f(p.u('u_ring'), c.ring[0], c.ring[1], c.ring[2], c.ring[3]);
        gl.uniform1f(p.u('u_lod'), Math.max(0, Math.min(1, (r - 26) / 280)));
        gl.uniform1f(p.u('u_phase'), c.phase || 0);
        tri();
      }
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  const ctx = { now: 0, time: 0, dt: 0, w: 1, h: 1 };

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (lost || document.hidden) { last = now; return; }
    const idle = now - lastActive > 1500;
    if (self.still && idle) { last = now; return; }          // still mode: draw on demand only
    if (idle && now - lastDraw < 30) return;                 // nothing touched: about 30 fps is plenty
    const raw = now - last;
    const dt = Math.min(0.1, Math.max(0, raw) / 1000);
    last = now; lastDraw = now;

    // adaptive resolution: only judged while drawing every frame
    if (!idle && raw > 0 && raw < 250) {
      ema += (raw - ema) * 0.06;
      if (ema > 25) { slowFrames++; fastFrames = 0; } else if (ema < 14) { fastFrames++; slowFrames = 0; } else { slowFrames = fastFrames = 0; }
      if (slowFrames > 45 && dyn > 0.5 && now - lastRescale > 1500) { dyn = Math.max(0.5, dyn * 0.82); needResize = true; slowFrames = 0; lastRescale = now; ema = 18; }
      if (fastFrames > 360 && dyn < 1 && now - lastRescale > 6000) { dyn = Math.min(1, dyn * 1.1); needResize = true; fastFrames = 0; lastRescale = now; }
      self.stats.fps = 1000 / ema;
    }

    if (needResize) resize();
    if (!self.still) self.time += dt;
    ctx.now = now; ctx.time = self.time; ctx.dt = dt; ctx.w = self.cssW; ctx.h = self.cssH;
    const scene = self.director ? self.director(ctx) : null;
    if (!scene) return;
    self.lastScene = scene;
    draw(scene, dt);
  }

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  canvas.addEventListener('webglcontextrestored', () => {
    try { build(); needResize = true; sky.seeded = false; lost = false; }
    catch (err) { console.warn('[atlas] could not restore WebGL', err); }
  });

  if ('ResizeObserver' in window) new ResizeObserver(() => { needResize = true; self.poke(); }).observe(canvas);
  window.addEventListener('resize', () => { needResize = true; self.poke(); });

  self.poke = () => { lastActive = performance.now(); };
  self.start = () => { if (running) return; running = true; last = lastDraw = performance.now(); self.poke(); raf = requestAnimationFrame(frame); };
  self.stop = () => { running = false; cancelAnimationFrame(raf); };
  self.setStill = (v) => { self.still = !!v; self.poke(); };
  self.gl = gl;
  return self;
}
