// ════════════════════════════════════════════════════════════════════
// engine.js — one WebGL 2 canvas behind the whole site.
//
//   once per world   terrain, normals and colour baked into a cube map
//   every frame      nebula (1/4 res) → stars and sun → orbits → worlds
//                    → particles → bloom → anamorphic streak → film
//
// The engine knows nothing about pages. A "director" function hands it a
// scene description every frame; the engine only draws it.
// ════════════════════════════════════════════════════════════════════
import { QUAD_VS, VOLUME_FS, BAKE_FS, RELIEF_FS, NEBULA_FS, SKY_FS, WORLD_FS, STATION_FS, HOLE_FS, POINTS_VS, POINTS_FS, ORBIT_VS, ORBIT_FS, DOWN_FS, UP_FS, STREAK_FS, COMPOSITE_FS } from './shaders.js?v=9932369dd9';

const ORBIT_SEGMENTS = 160;
const NEBULA_DIVISOR = 4;
const PIXEL_BUDGET = 4.2e6;        // never shade more device pixels than this per frame
const BLOOM_LEVELS = 6;
const VOLUME = 96;
const KEEP_LARGE = 3;              // how many worlds stay in memory at full detail
const HOLE = 20, STAR = 8;

export const hex = (h) => {
  const s = h.replace('#', '');
  const n = parseInt(s.length === 3 ? s.replace(/(.)/g, '$1$1') : s, 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
// object → view, column-major
function rotation(tilt, spin) {
  const cz = Math.cos(tilt), sz = Math.sin(tilt), cy = Math.cos(spin), sy = Math.sin(spin), cx = Math.cos(0.22), sx = Math.sin(0.22);
  const Y = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], X = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]], Z = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const M = mul(Z, mul(X, Y));
  return [M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]];
}

export function createEngine(canvas) {
  const attrs = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true };
  let gl = null;
  try { gl = canvas.getContext('webgl2', attrs); } catch (e) { gl = null; }
  if (!gl) return null;

  let hash, plate, KHR, HALF, programs, vao, strip, volume, clouds, targets, worlds, jobs;

  // ── programs: compiled in the background where the browser can ──
  function start(vs, fs) {
    const p = gl.createProgram(), made = [];
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); made.push(s); }
    gl.linkProgram(p);
    const loc = Object.create(null);
    return {
      p, state: 0,
      ready() {
        if (this.state) return this.state === 1;
        if (KHR && !gl.getProgramParameter(p, KHR.COMPLETION_STATUS_KHR)) return false;
        if (gl.getProgramParameter(p, gl.LINK_STATUS)) { this.state = 1; return true; }
        this.state = 2;
        if (!gl.isContextLost()) console.warn('[atlas] a shader did not build:', made.map((s) => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p));
        return false;
      },
      u: (n) => (n in loc ? loc[n] : (loc[n] = gl.getUniformLocation(p, n))),
    };
  }
  const program = (key, vs, fs) => programs[key] || (programs[key] = start(vs, fs));
  const must = (key, fs, vs = QUAD_VS) => { const P = program(key, vs, fs); if (!P.state) { const k = KHR; KHR = null; P.ready(); KHR = k; } if (P.state !== 1) throw new Error(`${key} did not build`); return P; };

  function texture(target, min, mag, wrap) {
    const t = gl.createTexture();
    gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap);
    return t;
  }
  function surface(w, h) {
    const tex = texture(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
    if (HALF) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h); else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }
  const drop = (s) => { if (s) { gl.deleteTexture(s.tex); gl.deleteFramebuffer(s.fbo); } };
  const into = (s) => { gl.bindFramebuffer(gl.FRAMEBUFFER, s ? s.fbo : null); gl.viewport(0, 0, s ? s.w : W, s ? s.h : H); };
  const bind = (unit, target, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); };
  const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  const u3 = (P, name, c) => gl.uniform3f(P.u(name), c[0], c[1], c[2]);
  const lin = (P, name, c) => gl.uniform3f(P.u(name), Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2));

  function build() {
    HALF = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    KHR = gl.getExtension('KHR_parallel_shader_compile');
    programs = Object.create(null); worlds = new Map(); jobs = []; targets = null; clouds = null;
    const base = [['volume', VOLUME_FS], ['sky', SKY_FS], ['nebula', NEBULA_FS], ['down', DOWN_FS], ['up', UP_FS], ['streak', STREAK_FS], ['composite', COMPOSITE_FS], ['relief', RELIEF_FS]];
    for (const [k, fs] of base) program(k, QUAD_VS, fs);           // start them all, then wait once
    program('orbit', ORBIT_VS, ORBIT_FS);
    for (const [k, fs] of base) must(k, fs);

    vao = gl.createVertexArray();                                  // empty: the big triangle needs no buffers
    const v = new Float32Array((ORBIT_SEGMENTS + 1) * 4);
    for (let i = 0; i <= ORBIT_SEGMENTS; i++) { const t = i / ORBIT_SEGMENTS; v[i * 4] = t; v[i * 4 + 1] = -1; v[i * 4 + 2] = t; v[i * 4 + 3] = 1; }
    strip = gl.createVertexArray(); gl.bindVertexArray(strip);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(vao);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);

    // a table of random numbers, always the same ones
    const table = new Uint8Array(64 * 64 * 64 * 4);
    for (let i = 0, x = 0x9e3779b9; i < table.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; table[i] = x >>> 11; }
    hash = texture(gl.TEXTURE_3D, gl.NEAREST, gl.NEAREST, gl.REPEAT);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, 64, 64, 64); gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, 64, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, table);
    plate = null;

    // the block of noise
    volume = texture(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.REPEAT);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, VOLUME, VOLUME, VOLUME);
    const f = gl.createFramebuffer(), P = programs.volume;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, VOLUME, VOLUME); gl.useProgram(P.p);
    gl.uniform1f(P.u('u_n'), VOLUME);
    for (let z = 0; z < VOLUME; z++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, volume, 0, z); gl.uniform1f(P.u('u_z'), z); tri(); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f);
  }

  let W = 1, H = 1;
  try { build(); } catch (err) {
    console.warn('[atlas] WebGL setup failed; falling back to the still sky.', err);
    return null;
  }

  // ── baking worlds, a face at a time, so nothing ever hitches ──
  function cube(size, single) {
    const mk = () => { const t = texture(gl.TEXTURE_CUBE_MAP, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.floor(Math.log2(size)) + 1, single ? gl.R8 : gl.RGBA8, size, size); return t; };
    const c = { size, n: mk(), a: single ? null : mk(), fbo: gl.createFramebuffer() };
    if (aniso) for (const t of [c.n, c.a]) if (t) { gl.bindTexture(gl.TEXTURE_CUBE_MAP, t); gl.texParameterf(gl.TEXTURE_CUBE_MAP, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4); }
    return c;
  }
  function makePlate(size) {
    if (plate) { gl.deleteTexture(plate.h); gl.deleteTexture(plate.a); gl.deleteFramebuffer(plate.fbo); }
    const mk = (f) => { const x = texture(gl.TEXTURE_2D, gl.NEAREST, gl.NEAREST, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, f, size + 2, size + 2); return x; };
    const full = gl.getExtension('EXT_color_buffer_float');
    const p = { size, h: mk(full ? gl.RG32F : HALF ? gl.RG16F : gl.RGBA8), a: mk(gl.RGBA8), fbo: gl.createFramebuffer() };
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p.h, 0); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, p.a, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    return p;
  }
  const freeCube = (c) => { if (c) { gl.deleteTexture(c.n); if (c.a) gl.deleteTexture(c.a); gl.deleteFramebuffer(c.fbo); } };
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const small = Math.min(window.innerWidth, window.innerHeight) < 600;
  function want(cfg, rpx) {
    const kind = cfg.look.kind;
    if (kind === STAR || kind === HOLE) return null;
    const size = kind === 6 ? 224 : rpx > 260 ? (small ? 512 : 1024) : rpx > 70 ? 512 : 128;
    let w = worlds.get(cfg.id);
    if (!w) { w = { map: null, busy: 0, born: 0, used: 0 }; worlds.set(cfg.id, w); }
    w.used = self.frame;
    if ((!w.map || w.map.size < size) && w.busy < size) { w.busy = size; jobs.push({ w, kind, cfg, size, face: 0, map: null }); }
    return w;
  }
  function wantClouds() {
    if (clouds) return clouds.map;
    clouds = { map: null, busy: 1, born: 0, used: Infinity };
    jobs.unshift({ w: clouds, kind: 11, cfg: null, size: small ? 512 : 1024, face: 0, map: null });
    return null;
  }
  function work() {
    let budget = 1024 * 1024 * 1.05;
    for (let n = 0; jobs.length && budget > 0 && n < 40; n++) {
      const at = jobs.findIndex((j) => program(`bake${j.kind}`, QUAD_VS, BAKE_FS(j.kind)).ready());
      if (at < 0) { jobs = jobs.filter((j) => programs[`bake${j.kind}`].state !== 2); return; }
      const j = jobs[at];
      if (j.size < j.w.busy) { freeCube(j.map); jobs.splice(at, 1); continue; }      // a sharper one is on its way
      const P = programs[`bake${j.kind}`];
      if (!j.map) j.map = cube(j.size, j.kind === 11);
      if (!plate || plate.size !== j.size) plate = makePlate(j.size);
      gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, plate.fbo); gl.viewport(0, 0, j.size + 2, j.size + 2);
      gl.useProgram(P.p); bind(0, gl.TEXTURE_3D, hash); gl.uniform1i(P.u('u_hash'), 0);
      gl.uniform1i(P.u('u_face'), j.face); gl.uniform1f(P.u('u_size'), j.size); gl.uniform1f(P.u('u_seed'), j.cfg ? j.cfg.seed : 1);
      if (j.cfg) { lin(P, 'u_colA', j.cfg.colA); lin(P, 'u_colB', j.cfg.colB); lin(P, 'u_colC', j.cfg.colC); lin(P, 'u_colD', j.cfg.colD); }
      tri();
      const R = programs.relief, side = gl.TEXTURE_CUBE_MAP_POSITIVE_X + j.face;
      gl.bindFramebuffer(gl.FRAMEBUFFER, j.map.fbo); gl.viewport(0, 0, j.size, j.size);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, side, j.map.n, 0);
      if (j.map.a) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, side, j.map.a, 0);
      gl.drawBuffers(j.map.a ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0]);
      gl.useProgram(R.p); bind(0, gl.TEXTURE_2D, plate.h); bind(1, gl.TEXTURE_2D, plate.a); gl.uniform1i(R.u('u_h'), 0); gl.uniform1i(R.u('u_a'), 1);
      gl.uniform1i(R.u('u_face'), j.face); gl.uniform1f(R.u('u_size'), j.size); gl.uniform1i(R.u('u_plain'), j.kind === 11 ? 2 : j.kind === 6 ? 1 : 0);
      tri(); budget -= j.size * j.size;
      if (++j.face < 6) continue;
      for (const t of [j.map.n, j.map.a]) if (t) { gl.bindTexture(gl.TEXTURE_CUBE_MAP, t); gl.generateMipmap(gl.TEXTURE_CUBE_MAP); if (j.kind === 6) { gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.NEAREST); } }
      if (!j.w.map) j.w.born = performance.now();
      freeCube(j.w.map); j.w.map = j.map; jobs.splice(at, 1);
      const large = [...worlds.values()].filter((w) => w.map && w.map.size >= 1024).sort((a, b) => b.used - a.used);
      for (const w of large.slice(KEEP_LARGE)) if (w.used < self.frame - 2) { freeCube(w.map); w.map = null; w.busy = 0; }
    }
  }

  // ── state ──
  const self = {
    time: 0, still: false, director: null, fade: 1, frame: 0,
    cssW: 1, cssH: 1, scale: 1, lastScene: null,
    stats: { fps: 0, scale: 1 },
  };
  const sky = {            // smoothed toward the director's target
    void: [0.02, 0.024, 0.04], c1: [0.5, 0.55, 0.7], c2: [0.6, 0.45, 0.5], c3: [0.8, 0.75, 0.6],
    density: 0.5, focus: [0.55, 0.05], dim: 1, seeded: false,
  };
  let dyn = 1, needResize = true;
  let raf = 0, running = false, lost = false;
  let last = 0, lastDraw = 0, lastActive = 0, ema = 16.7, slowFrames = 0, fastFrames = 0, lastRescale = 0;

  function resize() {
    needResize = false;
    const r = canvas.getBoundingClientRect();
    self.cssW = Math.max(1, r.width); self.cssH = Math.max(1, r.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const budget = Math.sqrt(PIXEL_BUDGET / (self.cssW * self.cssH));
    self.scale = Math.max(0.5, Math.min(dpr, budget) * dyn);
    W = Math.max(2, Math.round(self.cssW * self.scale));
    H = Math.max(2, Math.round(self.cssH * self.scale));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    if (!targets || targets.main.w !== W || targets.main.h !== H) {
      if (targets) { drop(targets.main); drop(targets.neb); targets.bloom.forEach(drop); targets.streak.forEach(drop); }
      const half = (n) => [Math.max(2, W >> n), Math.max(2, H >> n)];
      targets = {
        main: surface(W, H),
        neb: surface(Math.max(2, Math.ceil(W / NEBULA_DIVISOR)), Math.max(2, Math.ceil(H / NEBULA_DIVISOR))),
        bloom: Array.from({ length: BLOOM_LEVELS }, (_, i) => surface(...half(i + 1))),
        streak: [surface(...half(3)), surface(...half(3))],
      };
    }
    self.stats.scale = self.scale;
  }

  function approach(cur, tgt, k) { for (let i = 0; i < cur.length; i++) cur[i] += (tgt[i] - cur[i]) * k; }

  function drawPoints(b, mode, count, cx, cy, r, a) {
    const P = program(`points${mode}`, POINTS_VS(mode), POINTS_FS);
    if (!P.ready()) return;
    const c = b.cfg, k = c.look, l = b.light || k.light;
    gl.useProgram(P.p); gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform2f(P.u('u_res'), W, H); gl.uniform2f(P.u('u_center'), cx, cy); gl.uniform1f(P.u('u_rpx'), r);
    gl.uniform1f(P.u('u_time'), self.time + 40); gl.uniform1f(P.u('u_px'), self.scale); gl.uniform1f(P.u('u_alpha'), a);
    u3(P, 'u_light', l); u3(P, 'u_ringN', unit(k.ringN)); gl.uniform4f(P.u('u_ring'), ...k.ring); u3(P, 'u_colC', c.colC); u3(P, 'u_colD', c.colD);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };

  function drawBody(b, now) {
    const c = b.cfg, k = c.look, S = self.scale, r = b.r * S;
    let a = b.alpha * self.fade;
    if (!(a > 0.003) || r < 0.75) return;
    const cx = b.x * S, cy = H - b.y * S;
    const reach = k.kind === STAR ? 2.9 : k.kind === HOLE ? 3.5 : Math.max(1.02 + 6 * k.air, k.kind === 4 ? 1.42 : k.kind === 6 ? 1.2 : 1.1, k.ring[3] ? k.ring[1] * 1.02 : 0);
    const ext = r * reach + 2;
    const clip = b.clip;                                    // [x, y, w, h] in page pixels: a window on to a close-up
    const x0 = Math.max(0, Math.floor(Math.max(cx - ext, clip ? clip[0] * S : -1e9))), x1 = Math.min(W, Math.ceil(Math.min(cx + ext, clip ? (clip[0] + clip[2]) * S : 1e9)));
    const y0 = Math.max(0, Math.floor(Math.max(cy - ext, clip ? H - (clip[1] + clip[3]) * S : -1e9))), y1 = Math.min(H, Math.ceil(Math.min(cy + ext, clip ? H - clip[1] * S : 1e9)));
    const near = k.points || k.station ? 3 : reach;
    if (cx + r * near < 0 || cx - r * near > W || cy + r * near < 0 || cy - r * near > H) return;

    const w = want(c, r), cm = k.cloud > 0 && r > 6 ? wantClouds() : null;
    if (w && !w.map) return;
    if (w) { const age = (now - w.born) / 900; if (age < 1 && !self.instant) { a *= age * age * (3 - 2 * age); self.poke(); } }
    const P = k.kind === HOLE ? program('hole', QUAD_VS, HOLE_FS) : program(`world${k.kind}`, QUAD_VS, WORLD_FS(k.kind));
    if (!P.ready()) return;
    const l = unit(b.light || k.light), lod = clamp01((r - 40) / 260);
    if (x1 > x0 && y1 > y0) {
      gl.enable(gl.SCISSOR_TEST); gl.scissor(x0, y0, x1 - x0, y1 - y0);
      gl.useProgram(P.p);
      gl.uniform2f(P.u('u_center'), cx, cy); gl.uniform1f(P.u('u_rpx'), r); gl.uniform1f(P.u('u_alpha'), a); gl.uniform1f(P.u('u_time'), self.time);
      gl.uniform1i(P.u('u_vol'), 0); bind(0, gl.TEXTURE_3D, volume);
      if (k.kind === HOLE) gl.uniform2f(P.u('u_tiltv'), b.tilt ? b.tilt[0] : 0.16, b.tilt ? b.tilt[1] : 0.2);
      else {
        gl.uniform2f(P.u('u_res'), W, H); gl.uniform1f(P.u('u_seed'), c.seed); gl.uniform1f(P.u('u_lod'), lod);
        lin(P, 'u_colA', c.colA); lin(P, 'u_colB', c.colB); lin(P, 'u_colC', c.colC); lin(P, 'u_colD', c.colD); lin(P, 'u_atmo', c.atmo);
        gl.uniform1f(P.u('u_atmoAmt'), k.haze); gl.uniform1f(P.u('u_air'), k.air); gl.uniform1f(P.u('u_cloud'), cm ? k.cloud : 0); gl.uniform1f(P.u('u_glow'), k.glow);
        u3(P, 'u_light', l); u3(P, 'u_ringN', unit(k.ringN)); gl.uniform4f(P.u('u_ring'), ...k.ring);
        const spin = self.time * k.spin + k.phase + (b.turn || 0);
        gl.uniformMatrix3fv(P.u('u_rot'), false, rotation(k.tilt, spin)); gl.uniformMatrix3fv(P.u('u_rotC'), false, rotation(k.tilt, spin * 1.0 + self.time * 0.0035 + 1.7));
        gl.uniform1i(P.u('u_tn'), 1); gl.uniform1i(P.u('u_ta'), 2); gl.uniform1i(P.u('u_tc'), 3);
        if (w) { bind(1, gl.TEXTURE_CUBE_MAP, w.map.n); bind(2, gl.TEXTURE_CUBE_MAP, w.map.a); }
        bind(3, gl.TEXTURE_CUBE_MAP, cm ? cm.n : w ? w.map.n : null);
      }
      tri();
    }
    if (r < 70 * S || b.plain) { gl.disable(gl.SCISSOR_TEST); return; }
    if (!clip) gl.disable(gl.SCISSOR_TEST);
    if (k.points) drawPoints(b, k.points[0], Math.round(k.points[1] * (0.35 + 0.65 * lod)), cx, cy, r, a);
    if (k.station && !clip) {
      const Q = program('station', QUAD_VS, STATION_FS);
      if (Q.ready()) {
        const sr = r * 0.33, sx = cx - r * 0.66, sy = cy + r * 0.60, e = sr * 1.55, t = self.time * 0.05;
        gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.max(0, Math.floor(sx - e)), Math.max(0, Math.floor(sy - e)), Math.max(1, Math.ceil(e * 2)), Math.max(1, Math.ceil(e * 2)));
        gl.useProgram(Q.p); gl.uniform2f(Q.u('u_center'), sx, sy); gl.uniform1f(Q.u('u_rpx'), sr); gl.uniform1f(Q.u('u_alpha'), a); gl.uniform1f(Q.u('u_time'), self.time);
        u3(Q, 'u_light', unit([l[0] - 0.9, l[1], 0.55])); lin(Q, 'u_atmo', c.atmo);
        gl.uniformMatrix3fv(Q.u('u_rot'), false, rotation2(0.42, 0.62, t));
        tri();
      }
    }
    gl.disable(gl.SCISSOR_TEST);
  }
  function rotation2(roll, pitch, spin) {
    const cz = Math.cos(roll), sz = Math.sin(roll), cx = Math.cos(pitch), sx = Math.sin(pitch), cy = Math.cos(spin), sy = Math.sin(spin);
    const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
    const M = mul([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], mul([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]));
    return [M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]];
  }

  function draw(scene, dt, now) {
    const s = scene.sky || {}, S = self.scale;
    const snap = !sky.seeded || s.snap, k = snap ? 1 : 1 - Math.exp(-dt * 2.3);
    for (const n of ['void', 'c1', 'c2', 'c3']) if (s[n]) approach(sky[n], s[n], k);
    if (s.focus) approach(sky.focus, s.focus, snap ? 1 : 1 - Math.exp(-dt * 1.4));
    if (typeof s.density === 'number') sky.density += (s.density - sky.density) * k;
    sky.dim += ((s.dim == null ? 1 : s.dim) - sky.dim) * (snap ? 1 : 1 - Math.exp(-dt * 5));
    sky.seeded = true;
    const viewX = s.viewX || 0, viewY = s.viewY || 0, sun = scene.sun;
    const sunAt = sun ? [sun.x * S, H - sun.y * S, sun.amt * self.fade] : [0, 0, 0];
    gl.bindVertexArray(vao);
    work();

    // 1 ─ nebula
    gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    into(targets.neb);
    let P = programs.nebula; gl.useProgram(P.p); bind(0, gl.TEXTURE_3D, volume); gl.uniform1i(P.u('u_vol'), 0);
    gl.uniform2f(P.u('u_res'), targets.neb.w, targets.neb.h); gl.uniform1f(P.u('u_time'), self.time); gl.uniform2f(P.u('u_view'), viewX, viewY);
    u3(P, 'u_c1', sky.c1); u3(P, 'u_c2', sky.c2); u3(P, 'u_c3', sky.c3);
    gl.uniform1f(P.u('u_density'), sky.density); gl.uniform2f(P.u('u_focus'), sky.focus[0], sky.focus[1]); gl.uniform1f(P.u('u_seed'), s.seed || 0);
    tri();

    // 2 ─ stars and sun
    into(targets.main);
    P = programs.sky; gl.useProgram(P.p); bind(0, gl.TEXTURE_2D, targets.neb.tex); gl.uniform1i(P.u('u_neb'), 0);
    gl.uniform2f(P.u('u_res'), W, H); gl.uniform1f(P.u('u_time'), self.time); gl.uniform2f(P.u('u_view'), viewX, viewY); lin(P, 'u_void', sky.void);
    gl.uniform1f(P.u('u_seed'), 0); gl.uniform1f(P.u('u_px'), S); gl.uniform1f(P.u('u_dim'), sky.dim);
    gl.uniform1f(P.u('u_fade'), self.fade * (typeof s.fade === 'number' ? s.fade : 1));
    gl.uniform4f(P.u('u_sun'), sunAt[0], sunAt[1], sunAt[2], sun ? (sun.size || 0.016) : 0.01); u3(P, 'u_sunC', sun && sun.color ? sun.color : [1, 0.86, 0.68]);
    tri();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // 3 ─ orbit lines
    const orbits = scene.orbits;
    if (orbits && orbits.length && programs.orbit.ready()) {
      P = programs.orbit; gl.useProgram(P.p); gl.bindVertexArray(strip);
      gl.uniform2f(P.u('u_res'), W, H); gl.uniform1f(P.u('u_width'), Math.max(0.75, S * 0.55));
      for (const o of orbits) {
        if (!(o.alpha > 0.003)) continue;
        gl.uniform2f(P.u('u_c'), o.cx * S, H - o.cy * S); gl.uniform2f(P.u('u_rad'), o.rx * S, o.ry * S);
        gl.uniform1f(P.u('u_rot'), o.rot || 0); gl.uniform1f(P.u('u_head'), o.head || 0); gl.uniform1f(P.u('u_alpha'), o.alpha * self.fade); gl.uniform1f(P.u('u_trail'), o.trail == null ? 1 : o.trail);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, (ORBIT_SEGMENTS + 1) * 2);
      }
      gl.bindVertexArray(vao);
    }

    // 4 ─ worlds, then dust in front of the lens
    for (const b of scene.bodies || []) drawBody(b, now);
    if (scene.dust > 0.01) drawPoints({ cfg: { look: { ringN: [0, 1, 0], ring: [0, 0, 0, 0] }, colC: sky.c1, colD: sky.c3 }, light: [0, 0, 1] }, 10, 90, -viewX * W, viewY * H * 0.3, 1, scene.dust * self.fade);

    // 5 ─ lens and film
    gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    const B = targets.bloom, T = targets.streak;
    P = programs.down; gl.useProgram(P.p); gl.uniform1i(P.u('u_src'), 0);
    for (let i = 0, from = targets.main; i < B.length; from = B[i++]) { into(B[i]); bind(0, gl.TEXTURE_2D, from.tex); gl.uniform2f(P.u('u_px'), 1 / from.w, 1 / from.h); gl.uniform1f(P.u('u_first'), i ? 0 : 1); tri(); }
    P = programs.streak; gl.useProgram(P.p); gl.uniform1i(P.u('u_src'), 0); gl.uniform2f(P.u('u_out'), T[0].w, T[0].h);
    into(T[0]); bind(0, gl.TEXTURE_2D, B[2].tex); gl.uniform1f(P.u('u_step'), 0.0055); tri();
    into(T[1]); bind(0, gl.TEXTURE_2D, T[0].tex); gl.uniform1f(P.u('u_step'), 0.034); tri();
    P = programs.up; gl.useProgram(P.p); gl.uniform1i(P.u('u_src'), 0); gl.uniform1f(P.u('u_k'), 0.82);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = B.length - 1; i > 0; i--) { into(B[i - 1]); bind(0, gl.TEXTURE_2D, B[i].tex); gl.uniform2f(P.u('u_px'), 1 / B[i].w, 1 / B[i].h); gl.uniform2f(P.u('u_out'), B[i - 1].w, B[i - 1].h); tri(); }
    gl.disable(gl.BLEND);
    into(null);
    P = programs.composite; gl.useProgram(P.p);
    bind(0, gl.TEXTURE_2D, targets.main.tex); bind(1, gl.TEXTURE_2D, B[0].tex); bind(2, gl.TEXTURE_2D, T[1].tex);
    gl.uniform1i(P.u('u_src'), 0); gl.uniform1i(P.u('u_bloom'), 1); gl.uniform1i(P.u('u_streak'), 2);
    gl.uniform2f(P.u('u_res'), W, H); gl.uniform1f(P.u('u_time'), self.time); gl.uniform1f(P.u('u_warp'), scene.warp || 0); gl.uniform1f(P.u('u_expo'), 1.0); gl.uniform1f(P.u('u_grain'), self.still ? 0.012 : 0.028);
    gl.uniform4f(P.u('u_sun'), sunAt[0], sunAt[1], sunAt[2], 0);
    const vp = scene.vanish || [self.cssW / 2, self.cssH / 2]; gl.uniform2f(P.u('u_vp'), vp[0] * S, H - vp[1] * S);
    tri();
  }

  const ctx = { now: 0, time: 0, dt: 0, w: 1, h: 1 };

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (lost || document.hidden) { last = now; return; }
    const pendingWork = jobs.length > 0 || Object.values(programs).some((p) => !p.state && !p.ready());
    const idle = now - lastActive > (self.still ? 1500 : 12000) && !pendingWork;
    if (self.still && idle) { last = now; return; }          // still mode: draw on demand only
    if (idle && now - lastDraw < 30) return;                 // left alone for a while: about 30 fps is plenty
    if (now - lastDraw < 6.5) return;                        // no picture needs more than about 120 fps
    const raw = now - last;
    const dt = Math.min(0.1, Math.max(0, raw) / 1000);
    last = now; lastDraw = now; self.frame++;

    // adaptive resolution: only judged while drawing every frame, and never while worlds are being built
    if (!idle && !pendingWork && raw > 0 && raw < 1200) {
      ema += (raw - ema) * 0.06;
      if (ema > 23) { slowFrames++; fastFrames = 0; } else if (ema < 14) { fastFrames++; slowFrames = 0; } else { slowFrames = fastFrames = 0; }
      if (slowFrames > 30 && dyn > 0.4 && now - lastRescale > 1200) { dyn = Math.max(0.4, dyn * 0.8); needResize = true; slowFrames = 0; lastRescale = now; ema = 18; }
      if (fastFrames > 600 && dyn < 1 && now - lastRescale > 9000) { dyn = Math.min(1, dyn * 1.1); needResize = true; fastFrames = 0; lastRescale = now; }
      self.stats.fps = 1000 / ema;
    }

    if (needResize) resize();
    if (!self.still) self.time += dt;
    ctx.now = now; ctx.time = self.time; ctx.dt = dt; ctx.w = self.cssW; ctx.h = self.cssH;
    const scene = self.director ? self.director(ctx) : null;
    if (!scene) return;
    self.lastScene = scene;
    draw(scene, dt, now);
  }

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  canvas.addEventListener('webglcontextrestored', () => {
    try { build(); needResize = true; sky.seeded = false; lost = false; self.poke(); }
    catch (err) { console.warn('[atlas] could not restore WebGL', err); }
  });

  if ('ResizeObserver' in window) new ResizeObserver(() => { needResize = true; self.poke(); }).observe(canvas);
  window.addEventListener('resize', () => { needResize = true; self.poke(); });

  self.busy = () => jobs.length > 0 || Object.values(programs).some((p) => !p.state);
  self.poke = () => { lastActive = performance.now(); };
  self.start = () => { if (running) return; running = true; last = lastDraw = performance.now(); self.poke(); raf = requestAnimationFrame(frame); };
  self.stop = () => { running = false; cancelAnimationFrame(raf); };
  self.setStill = (v) => { self.still = !!v; self.poke(); };
  self.gl = gl;
  return self;
}
