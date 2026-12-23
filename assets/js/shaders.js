// ════════════════════════════════════════════════════════════════════
// shaders.js — GLSL ES 1.00 (WebGL 1), baseline set.
// ════════════════════════════════════════════════════════════════════

export const QUAD_VS = `attribute vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const COMMON = `
precision highp float;
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float hash13(vec3 p3){ p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(hash12(i), hash12(i+vec2(1.,0.)), u.x), mix(hash12(i+vec2(0.,1.)), hash12(i+vec2(1.,1.)), u.x), u.y);
}
float vnoise3(vec3 p){
  vec3 i = floor(p), f = fract(p); vec3 u = f*f*(3.-2.*f);
  return mix(mix(mix(hash13(i), hash13(i+vec3(1.,0.,0.)), u.x), mix(hash13(i+vec3(0.,1.,0.)), hash13(i+vec3(1.,1.,0.)), u.x), u.y),
             mix(mix(hash13(i+vec3(0.,0.,1.)), hash13(i+vec3(1.,0.,1.)), u.x), mix(hash13(i+vec3(0.,1.,1.)), hash13(i+vec3(1.,1.,1.)), u.x), u.y), u.z);
}
float fbm(vec2 p){ float s = 0., a = .5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 5; i++){ s += a * vnoise(p); p = m * p; a *= .5; } return s; }
float fbm3(vec3 p, float oct){ float s = 0., a = .5; for (int i = 0; i < 6; i++){ if (float(i) >= oct) break; s += a * vnoise3(p); p = p * 2.03 + vec3(17.1, 3.7, 9.2); a *= .5; } return s; }
`;

// ── nebula: low frequency, rendered at 1/3 resolution, stored sqrt-encoded ──
export const NEBULA_FS = COMMON + `
uniform vec2 u_res; uniform float u_time; uniform vec2 u_view;
uniform vec3 u_c1, u_c2, u_c3; uniform float u_density; uniform vec2 u_focus; uniform float u_seed;
void main(){
  vec2 p = (gl_FragCoord.xy - .5 * u_res) / u_res.y * 2.;
  vec2 q = p * .62 + vec2(u_seed * 3.1, -u_seed * 1.7) + vec2(u_view.x * .35, u_view.y * .22);
  float t = u_time * .006;
  vec2 w = vec2(fbm(q + vec2(0., t)), fbm(q + vec2(5.2, 1.3) - vec2(t, 0.)));
  float n = fbm(q + 1.9 * w);
  float n2 = fbm(q * 1.9 - 1.3 * w + 7.7);
  vec2 d = (p - u_focus) * vec2(.52, .78);
  float m = exp(-dot(d, d) * 1.05);
  float cloud = smoothstep(.40, .92, n + .30 * m - .10) * (.22 + .78 * m);
  vec3 col = mix(u_c1, u_c2, smoothstep(.32, .68, n2));
  col = mix(col, u_c3, smoothstep(.60, .86, w.x) * .55);
  float dust = smoothstep(.46, .78, fbm(q * 2.7 + w * 2.2 + 11.));
  col *= cloud * (1. - .72 * dust) * u_density * .42;
  gl_FragColor = vec4(sqrt(max(col, 0.)), 1.);
}`;

// ── sky: void + nebula + stars + grain, full resolution ──
export const SKY_FS = COMMON + `
uniform sampler2D u_neb; uniform vec2 u_res; uniform float u_time; uniform vec2 u_view;
uniform vec3 u_void, u_c1, u_c2, u_c3; uniform float u_density, u_seed, u_px, u_fade, u_meteor;
vec3 starLayer(vec2 fc, float cell, float chance, float seed, float gain){
  vec2 g = fc / (cell * u_px); vec2 id = floor(g); vec2 f = fract(g);
  float h = hash12(id + seed);
  if (h > chance) return vec3(0.);
  vec2 pos = .2 + .6 * hash22(id + seed * 1.7 + 3.1);
  float m = hash12(id + seed + 9.7); float mag = m * m; mag *= mag; mag *= mag;       // very many faint, very few bright
  float d = length((f - pos) * cell * u_px);
  float rad = (.46 + 1.25 * mag) * max(u_px, 1.);
  float core = exp(-d * d / (rad * rad));
  float win = 1. - smoothstep(0., .2 * cell * u_px, d); win *= win;                  // a round window, so no glow is cut by its cell
  float halo = mag * mag * exp(-d / (rad * 3.2)) * .35 * win;
  core *= step(d, .2 * cell * u_px);
  float tw = .82 + .18 * sin(u_time * (1.1 + 2.6 * h) + h * 61.);
  vec3 tint = mix(vec3(.78, .86, 1.), vec3(1., .88, .76), smoothstep(.55, 1., hash12(id + seed + 4.4)));
  return tint * (core + halo) * (.10 + 1.9 * mag) * gain * tw;
}
void main(){
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = (gl_FragCoord.xy - .5 * u_res) / u_res.y * 2.;
  vec3 neb = texture2D(u_neb, uv).rgb; neb *= neb;
  vec3 col = u_void * (.75 + .35 * uv.y) + neb;
  vec2 fc = gl_FragCoord.xy;
  float vh = u_res.y;
  col += starLayer(fc + u_view * vh * vec2(.020, .050), 26., .30, 11.3 + u_seed, .55);
  col += starLayer(fc + u_view * vh * vec2(.035, .085), 58., .34, 27.9 + u_seed, .95);
  col += starLayer(fc + u_view * vh * vec2(.055, .130), 150., .42, 5.1 + u_seed, 1.7);
  col *= 1. - .30 * smoothstep(.6, 2.2, length(p * vec2(.8, 1.)));
  col = 1. - exp(-col * 1.35);
  col += (hash12(fc + fract(u_time * .37) * 311.) - .5) * (1.6 / 255.);
  gl_FragColor = vec4(col * u_fade, 1.);
}`;

// ── one world ──
export const WORLD_FS = COMMON + `
uniform vec2 u_res, u_center; uniform float u_rpx, u_alpha, u_time, u_type, u_seed;
uniform vec3 u_colA, u_colB, u_colC, u_colD, u_atmo, u_light;
uniform float u_atmoAmt, u_spin, u_tilt, u_lod, u_phase; uniform vec4 u_ring;
mat3 rotY(float a){ float c = cos(a), s = sin(a); return mat3(c, 0., -s, 0., 1., 0., s, 0., c); }
mat3 rotZ(float a){ float c = cos(a), s = sin(a); return mat3(c, s, 0., -s, c, 0., 0., 0., 1.); }
void main(){
  vec2 p = (gl_FragCoord.xy - u_center) / u_rpx;
  float r2 = dot(p, p), aa = 1.5 / u_rpx;
  vec3 L = normalize(u_light);
  vec3 col = vec3(0.); float a = 0.;
  float oct = 2. + 4. * u_lod;
  if (r2 < 1.){
    vec3 n = vec3(p, sqrt(1. - r2));
    vec3 s = rotY(u_time * u_spin + u_phase) * (rotZ(u_tilt) * n) + u_seed * 7.31;
    float band = sin((s.y - u_seed * 7.31) * 9. + 3. * fbm3(s * 1.6, oct));
    float land = fbm3(s * 1.7, oct);
    float v = u_type > 2.5 && u_type < 4.5 ? band * .5 + .5 : land;
    vec3 alb = mix(u_colA, u_colB, smoothstep(.3, .62, v));
    alb = mix(alb, u_colC, smoothstep(.6, .82, v));
    float emit = 0.;
    if (u_type > 4.5 && u_type < 5.5){ float cr = abs(fbm3(s * 2.6, oct) - .5); emit = smoothstep(.05, 0., cr); alb = u_colA; }
    if (u_type > 5.5 && u_type < 6.5){ emit = .55 + .5 * land; }
    float nl = dot(n, L);
    float lit = smoothstep(-.12, .55, nl);
    col = alb * (lit * .95 + .012) + u_colD * emit * (u_type > 5.5 ? (.5 + .5 * n.z) : 1.);
    float fres = pow(1. - n.z, 3.);
    col += u_atmo * u_atmoAmt * fres * (.25 + .9 * smoothstep(-.3, .6, nl));
    a = smoothstep(1., 1. - aa * 2., sqrt(r2));
    col *= a;
  }
  float d = sqrt(r2) - 1.;
  if (d > -aa){
    float side = .25 + .75 * smoothstep(-.6, .7, dot(normalize(p), L.xy));
    float halo = exp(-max(d, 0.) / (.05 + .07 * u_atmoAmt)) * u_atmoAmt * .55 * side;
    if (u_type > 5.5 && u_type < 6.5) halo = exp(-max(d, 0.) / .22) * .7;
    col += u_atmo * halo * (1. - a);
    a = max(a, halo * .35 * (1. - a) + a);
  }
  col += (hash12(gl_FragCoord.xy) - .5) * (1.4 / 255.) * step(.001, a);
  gl_FragColor = vec4(col, a) * u_alpha;
}`;

// ── the dawn limb ──
export const LIMB_FS = COMMON + `
uniform vec2 u_res, u_center; uniform float u_time, u_progress, u_radius, u_sunX, u_alpha, u_px;
uniform vec3 u_tintCool, u_tintWarm;
void main(){
  vec2 p = (gl_FragCoord.xy - .5 * u_res) / u_res.y;
  vec2 d = p - u_center; float h = length(d) - u_radius;
  float pr = u_progress;
  float sx = u_center.x + u_sunX;
  float sy = u_center.y + sqrt(max(u_radius * u_radius - u_sunX * u_sunX, 0.)) + mix(-.07, .028, smoothstep(.35, 1., pr));
  float along = abs(p.x - sx);
  float reach = mix(.04, 1.25, smoothstep(0., 1., pr));
  float near = exp(-along * along / (reach * reach));
  float on = smoothstep(.02, .45, pr);
  float up = max(h, 0.);
  vec3 col = vec3(0.);
  col += u_tintCool * exp(-up / .030) * near * on * .55;
  col += mix(u_tintCool, vec3(.7, .95, 1.), .6) * exp(-up / .010) * near * on * .9;
  col += u_tintWarm * exp(-up / .0035) * exp(-along * along / (reach * reach * .16)) * on * 1.3;
  float sd = length(p - vec2(sx, sy));
  float sun = smoothstep(.55, .8, pr);
  col += u_tintWarm * sun * (exp(-sd * sd / .00012) * 3. + exp(-sd / .035) * .55 + exp(-sd / .16) * .16);
  float body = smoothstep(.0012, -.0012, h);
  col *= 1. - body;
  col = 1. - exp(-col * 1.4);
  col += (hash12(gl_FragCoord.xy + 17.) - .5) * (1.6 / 255.);
  float a = body;
  gl_FragColor = vec4(col, a) * u_alpha;
}`;

// ── orbit hairlines ──
export const ORBIT_VS = `
attribute vec2 a_pos;
uniform vec2 u_res, u_c, u_rad; uniform float u_rot; uniform mediump float u_width;
varying float v_t; varying float v_side;
void main(){
  float th = -a_pos.x * 6.28318530718;
  vec2 e = vec2(cos(th), sin(th));
  vec2 pt = e * u_rad;
  vec2 n = normalize(vec2(e.x * u_rad.y, e.y * u_rad.x) + 1e-5);
  float w = u_width + 1.;
  pt += n * a_pos.y * w;
  float c = cos(-u_rot), s = sin(-u_rot);
  pt = vec2(c * pt.x - s * pt.y, s * pt.x + c * pt.y) + u_c;
  v_t = a_pos.x; v_side = a_pos.y * w;
  gl_Position = vec4(pt / u_res * 2. - 1., 0., 1.);
}`;

export const ORBIT_FS = `
precision mediump float;
uniform float u_alpha, u_head, u_trail; uniform mediump float u_width;
varying float v_t; varying float v_side;
void main(){
  float edge = 1. - smoothstep(u_width - .5, u_width + .5, abs(v_side));
  float back = fract(u_head - v_t);
  float trail = mix(1., .22 + .78 * pow(1. - back, 3.), u_trail);
  float a = u_alpha * edge * trail;
  gl_FragColor = vec4(vec3(.93, .91, .88) * a, a);
}`;
