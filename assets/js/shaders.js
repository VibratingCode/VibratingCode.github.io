// ════════════════════════════════════════════════════════════════════
// shaders.js — GLSL ES 3.00 (WebGL 2).
//
// Every world is built once, on the visitor's own graphics card: terrain,
// normals, colour and light are baked into a cube map (BAKE_FS). After
// that a frame only has to light it, which leaves room for real
// atmosphere, rings, particles, bloom and a film-style finish.
//
// All light is linear and unbounded until COMPOSITE_FS turns it into a
// picture.
// ════════════════════════════════════════════════════════════════════

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
`;

export const QUAD_VS = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

const HASH = `
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
`;

// integer hash: no visible repeats, the same on every card
const GNOISE = `
uvec3 pcg(uvec3 v){ v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h33(ivec3 p){ return vec3(pcg(uvec3(p + 32768))) * (1. / 4294967295.); }
#ifdef PERIOD
int u_per = 8;
ivec3 wrapi(ivec3 p){ return ((p % u_per) + u_per) % u_per; }
#else
#define wrapi(p) (p)
#endif
float corner(ivec3 i, vec3 f){ return dot(h33(wrapi(i)) * 2. - 1., f); }
float gnoise(vec3 p){
  ivec3 i = ivec3(floor(p)); vec3 f = fract(p); vec3 u = f*f*f*(f*(f*6.-15.)+10.); const ivec2 e = ivec2(0, 1);
  return mix(mix(mix(corner(i, f), corner(i+e.yxx, f-vec3(1,0,0)), u.x), mix(corner(i+e.xyx, f-vec3(0,1,0)), corner(i+e.yyx, f-vec3(1,1,0)), u.x), u.y),
             mix(mix(corner(i+e.xxy, f-vec3(0,0,1)), corner(i+e.yxy, f-vec3(1,0,1)), u.x), mix(corner(i+e.xyy, f-vec3(0,1,1)), corner(i+e.yyy, f-vec3(1,1,1)), u.x), u.y), u.z);
}
`;

// The same noise with its random numbers read from a table. Working them out
// in place made some compilers think for a full minute.
const TNOISE = GNOISE.replace(/uvec3 pcg[^\n]*\n[^\n]*h33[^\n]*\n/, 'uniform sampler3D u_hash;\nvec3 h33(ivec3 p){ return texelFetch(u_hash, p & 63, 0).rgb; }\n');

// ── a small volume of noise, shared by nebula, stars and fine detail ──
export const VOLUME_FS = HEAD + `#define PERIOD
` + GNOISE + `
uniform float u_z, u_n; out vec4 o;
float worley(vec3 p){ ivec3 i = ivec3(floor(p)); vec3 f = fract(p); float d = 9.;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ ivec3 g = ivec3(x, y, z); vec3 r = vec3(g) + h33(wrapi(i + g)) - f; d = min(d, dot(r, r)); } return sqrt(d); }
void main(){
  vec3 p = vec3(gl_FragCoord.xy, u_z + .5) / u_n; vec4 s = vec4(0.);
  float a = .5; int f = 6;
  for (int k = 0; k < 4; k++){ u_per = f; vec3 q = p * float(f); s.r += a * gnoise(q); s.g += a * gnoise(q + vec3(0., 0., float(f) * .5) + .37); s.b += a * gnoise(q.yzx + .61); a *= .5; f *= 2; }
  u_per = 8; float w = worley(p * 8.); u_per = 16; w = w * .65 + .35 * worley(p * 16.);
  o = vec4(s.rgb * .95 + .5, 1. - w);
}`;

// ── building a world: one face of a cube at a time ──
// KIND  0 living  1 flesh  2 storm-ocean  3 night cities  4 dead moon  5 hive
//       6 blocks  7 magma  9 gas giant  10 ghost  11 clouds
export const BAKE_FS = (kind) => HEAD + `#define KIND ${kind}
` + TNOISE + `
uniform int u_face; uniform float u_size, u_seed; uniform vec3 u_colA, u_colB, u_colC, u_colD;
layout(location = 0) out vec4 o_h; layout(location = 1) out vec4 o_a;
float fbm(vec3 p, int n){ float s = 0., a = .5; for (int i = 0; i < n; i++){ s += a * gnoise(p); p = p * 2.03 + vec3(17.1, 3.7, 9.2); a *= .5; } return s; }
float ridged(vec3 p, int n){ float s = 0., a = .5, w = 1.; for (int i = 0; i < n; i++){ float r = 1. - abs(gnoise(p) * 1.7); r *= r; s += a * r * w; w = clamp(r * 1.6, 0., 1.); p = p * 2.07 + vec3(5.3, 11.7, 2.9); a *= .5; } return s; }
vec3 warp(vec3 p, float f, float a){ return p + a * vec3(fbm(p * f + 3.1, 4), fbm(p * f + 17.7, 4), fbm(p * f + 41.3, 4)); }
// x: distance to the nearest centre   y: distance to the nearest wall   z: that cell's number
vec3 cells(vec3 p, float jit){
  ivec3 i = ivec3(floor(p)); vec3 f = fract(p), br = vec3(0.); float d = 9.; ivec3 bi = i;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ ivec3 g = ivec3(x, y, z); vec3 r = vec3(g) + .5 + (h33(i + g) - .5) * jit - f; float q = dot(r, r); if (q < d){ d = q; br = r; bi = i + g; } }
  float e = 9.;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ ivec3 g = ivec3(x, y, z); vec3 r = vec3(g) + .5 + (h33(i + g) - .5) * jit - f; vec3 k = r - br; if (dot(k, k) > 1e-4) e = min(e, dot(.5 * (r + br), normalize(k))); }
  return vec3(sqrt(d), e, h33(bi).x);
}
vec3 faceDir(vec2 c){
  vec3 d = u_face == 0 ? vec3(1., -c.y, -c.x) : u_face == 1 ? vec3(-1., -c.y, c.x) : u_face == 2 ? vec3(c.x, 1., c.y)
         : u_face == 3 ? vec3(c.x, -1., -c.y) : u_face == 4 ? vec3(c.x, -c.y, 1.) : vec3(-c.x, -c.y, -1.);
  return normalize(d);
}
struct Surf { float h; vec3 alb; float emit; float gloss; };
vec3 S; // where in noise-space this world lives

float landmass(vec3 d){ vec3 w = warp(d + S, 1.2, .55); return fbm(w * 1.25, 9) * 1.25 + .06 * ridged(w * 3.1, 4); }
float mountains(vec3 d){ vec3 w = warp(d + S, 2.6, .22); return ridged(w * 2.7, 9); }
float towns(vec3 d, float land, float amount){
  float where = smoothstep(.02, .34, fbm((d + S) * 3.1, 4) + amount) * smoothstep(.0, .03, land);
  vec3 w = warp(d, 5., .035);
  vec3 a = cells(w * 13., .9), b = cells(w * 44., .85);
  float roads = smoothstep(.020, .0, a.y) * .55 + smoothstep(.06, .0, b.y) * .30 * where;
  float g1 = pow(max(0., gnoise(d * 170.) * 1.5 + .22), 2.2), g2 = pow(max(0., gnoise(d * 90. + 9.) * 1.6 + .15), 2.);
  float hub = exp(-a.x * a.x * 26.) * step(.35, a.z);
  return where * (roads * (.35 + 1.6 * g2) + 1.5 * g1 * (.12 + 1.6 * hub + .5 * where) + hub * .9);
}
vec3 crater(vec3 p, float chance){                        // height, brightness, heat
  ivec3 i = ivec3(floor(p)); vec3 f = fract(p); vec3 s = vec3(0.);
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    ivec3 g = ivec3(x, y, z); vec3 h = h33(i + g); if (h.z > chance) continue;
    vec3 r = vec3(g) + .25 + .5 * h - f; float R = .16 + .30 * fract(h.x * 7.3); float d = length(r) / R;
    float bowl = d < 1. ? (d * d - 1.) * .9 : 0.; float rim = exp(-pow((d - 1.) * 4.2, 2.)) * .42; float peak = exp(-d * d * 28.) * .3;
    s.x += (bowl + rim + peak) * R; s.y += exp(-max(d - 1., 0.) * 1.6) * .5 * step(.5, fract(h.y * 5.1)); s.z += exp(-d * d * 3.) * step(.86, fract(h.y * 13.7));
  } return s;
}

Surf surf(vec3 d){
  Surf s = Surf(0., u_colA, 0., 0.);
#if KIND == 0 || KIND == 3
  float c = landmass(d) + (KIND == 0 ? .02 : .10), m = mountains(d), lat = abs(d.y);
  float land = smoothstep(-.004, .006, c), up = smoothstep(.02, .3, c);
  s.h = land * (c * .16 + m * m * up * .22 + .006);
  float wet = fbm(warp(d + S, 3., .3) * 2.3 + 9., 6) + .10 - .25 * smoothstep(.15, .0, abs(lat - .38));
  float shelf = smoothstep(-.13, .0, c);
  vec3 sea = mix(u_colA * .55, mix(u_colA * 2.2, u_colB * 1.1, .45), shelf * shelf * shelf);
  vec3 ground = mix(u_colC, u_colB, smoothstep(-.12, .12, wet));
  ground = mix(ground, u_colB * .42, smoothstep(.10, .32, wet));
  ground *= .78 + .7 * fbm(d * 23. + S, 5) + .25;
  ground = mix(ground, u_colC * .55, smoothstep(.34, .62, m * up));
  float snow = smoothstep(.50, .60, m * up * .8 + lat * .30 + .1 * fbm(d * 14., 4)) ;
  float ice = smoothstep(.83, .90, lat + .11 * fbm(d * 5. + S, 6));
  ground = mix(ground, vec3(.86, .9, .95), max(snow * .8, ice));
  s.alb = mix(mix(sea, vec3(.8, .87, .93), ice * .85), ground, land);
  s.gloss = (1. - land) * (1. - ice);
  s.emit = towns(d, c, KIND == 0 ? -.06 : .13) * (1. - ice) * (1. - snow);
#elif KIND == 1
  vec3 w = warp(d * 1.0 + S, 1.7, .42);
  vec3 a = cells(w * 2.6, .95), b = cells(warp(d, 6., .05) * 8.5 + a.z * 3., .9);
  float fibre = ridged(warp(d + S, 2., .5) * vec3(3., 11., 3.), 5);
  float vein = smoothstep(.74, .98, 1. - abs(gnoise(warp(d + S, 2.4, .5) * 3.4)) * 2.6);
  float vein2 = smoothstep(.80, .99, 1. - abs(gnoise(warp(d + S, 5., .22) * 9.)) * 2.4);
  float wound = smoothstep(.10, .0, a.y) * smoothstep(-.05, .22, fbm(d * 2.2 + S * 1.7, 4) + .04);
  float bulge = smoothstep(.0, .32, a.y), pore = smoothstep(.0, .20, b.y);
  s.h = bulge * .070 + pore * .016 + fibre * .022 + vein * .016 + vein2 * .006 - wound * .05 + fbm(d * 40., 4) * .004;
  s.alb = mix(u_colA, u_colB, bulge * (.35 + .8 * fibre)) * (.55 + .7 * pore);
  s.alb = mix(s.alb, u_colC * .55, .5 * smoothstep(.55, .95, fibre) * bulge);
  s.alb = mix(s.alb, vec3(.62, .42, .34), .32 * smoothstep(.28, .5, fbm(d * 3.7 - S, 5) + .12));
  s.emit = wound * 1.0 + vein * .34 * smoothstep(-.1, .25, fbm(d * 1.7 - S, 3)) + vein2 * .10;
  s.gloss = .75;
#elif KIND == 2
  vec3 p = d;
  for (int k = 0; k < 4; k++){ float f = 1.7 * pow(1.9, float(k)); vec3 q = p * f + S; const vec2 e = vec2(.03, 0.); float n0 = gnoise(q); vec3 g = vec3(gnoise(q + e.xyy), gnoise(q + e.yxy), gnoise(q + e.yyx)) - n0; p = normalize(p + cross(d, g) * (5.2 / f)); }
  float c = fbm(p * 1.9 + S, 8), k2 = ridged(p * 3.2 + S, 6), lat = abs(d.y);
  s.h = c * .012 + k2 * .010;
  s.alb = mix(u_colA * .8, u_colB, smoothstep(-.22, .25, c)); s.alb = mix(s.alb, u_colC, smoothstep(.42, .86, k2) * .55);
  float isle = smoothstep(.30, .34, landmass(d)); s.alb = mix(s.alb, vec3(.10, .12, .09), isle); s.h += isle * .03 * (1. + mountains(d));
  s.alb = mix(s.alb, vec3(.75, .88, .9), smoothstep(.86, .93, lat + .08 * c));
  s.gloss = .9 * (1. - isle); s.emit = isle * towns(d, .2, .05) * .5;
#elif KIND == 4
  vec3 w = d * 1.0 + S; float mare = smoothstep(.02, .22, fbm(warp(w, 1.5, .5) * 1.3, 5));
  vec3 c = vec3(0.); float f = 2.1, a = .16;
  for (int k = 0; k < 6; k++){ vec3 q = crater(w * f + float(k) * 7.7, .62); c.x += q.x * a * (1. - .45 * mare); c.y += q.y * (k < 3 ? .5 : .2); c.z += k < 4 ? q.z * .8 : 0.; f *= 2.05; a *= .52; }
  s.h = c.x + fbm(w * 5., 8) * .035 - mare * .012;
  s.alb = mix(u_colB, u_colB * .42, mare) * (.72 + .8 * fbm(w * 9., 6) + .2) + u_colC * c.y * .14;
  float street = cells(warp(d, 6., .03) * 17., .9).y; s.emit = c.z * (.4 + .8 * smoothstep(-.1, .3, fbm(w * 17., 4))) + smoothstep(.03, .0, street) * .10 * smoothstep(.1, .3, fbm(w * 2.6 - 4., 4));
#elif KIND == 5
  vec3 w = warp(d + S, 1.8, .16); vec3 a = cells(w * 5.2, .62), b = cells(w * 17., .55);
  float dome = 1. - smoothstep(.0, .62, a.x), wall = smoothstep(.0, .075, a.y), cw = smoothstep(.0, .09, b.y);
  float nest = step(.78, a.z), spine = ridged(w * 6., 5);
  s.h = wall * .022 + dome * dome * .085 * (.4 + a.z) + cw * .008 + spine * .012 - nest * (1. - smoothstep(.1, .42, a.x)) * .08;
  s.alb = mix(u_colA, u_colB, wall * (.2 + .8 * spine)) * (.45 + .7 * cw); s.alb = mix(s.alb, u_colC * .5, .35 * dome * step(.4, a.z));
  s.emit = (1. - wall) * (.30 + .9 * smoothstep(-.1, .3, fbm(d * 2.4 + S, 4))) + nest * (1. - smoothstep(.0, .40, a.x)) * 1.1 + (1. - cw) * .16 * step(.55, b.z) + smoothstep(.10, .0, b.x) * step(.72, b.z) * 1.3;
  s.gloss = .55;
#elif KIND == 6
  const float N = 56.;                                   // blocks along each side of the cube
  float c = landmass(d) + .05, m = mountains(d), lat = abs(d.y);
  float id = h33(ivec3(floor(d * 400.))).x, id2 = h33(ivec3(floor(d * 400.) + 77.)).y;
  float land = step(0., c), lv = floor(c * 16. + m * m * 5. * smoothstep(.06, .3, c));
  float t = land * step(.80, id) * step(lv, 5.) * step(lat, .82) * step(1., lv);
  s.h = land * (1. + min(lv, 9.)) / 12. + t * 2. / 12.;
  float wet = fbm((d + S) * 2.1 + 5., 4);
  vec3 grass = mix(u_colB * .8, u_colA * 1.25, smoothstep(-.1, .15, wet)); vec3 fall = mix(u_colC, vec3(.70, .20, .06), step(.55, id2));
  float season = smoothstep(-.02, .10, fbm(d * 1.3 - S, 3) + .03);
  vec3 leaf = mix(mix(u_colA * .8, u_colB * .6, id2), fall, season);
  vec3 g = mix(grass, u_colC * .75, .45 * season); g = lv < 1. ? vec3(.80, .66, .38) : g; g = lv > 5. ? vec3(.30, .30, .31) : g; g = (lv > 7. || lat > .84) ? vec3(.70, .74, .80) : g;
  s.alb = mix(mix(vec3(.015, .10, .22), vec3(.03, .24, .34), smoothstep(-.14, 0., c)), g, land); s.alb = mix(s.alb, leaf, t);
  s.alb *= .84 + .32 * id2; s.gloss = 1. - land;
#elif KIND == 7
  vec3 w = warp(d + S, 1.6, .5); vec3 a = cells(w * 2.1, .95), b = cells(warp(d + S, 4., .16) * 6.3, .95);
  float low = smoothstep(.02, -.26, fbm(w * 1.3 + 5., 6));
  float r1 = smoothstep(.070, .0, a.y) * (.45 + .75 * smoothstep(-.15, .2, fbm(d * 2. - S, 3))), r2 = smoothstep(.045, .0, b.y) * smoothstep(-.25, .2, fbm(d * 2.6 + S, 4) + .05);
  float rock = ridged(warp(d, 4., .2) * 5. + S, 8);
  float lava = clamp(max(max(r1, r2 * .8), low * (.35 + .9 * smoothstep(.45, .1, ridged(w * 7., 5)))), 0., 1.);
  s.h = (1. - lava) * (.045 + rock * .055) + smoothstep(.0, .25, a.y) * .03;
  s.alb = mix(u_colA, u_colB, rock * .7) * (1. - .6 * lava); s.emit = pow(lava, 2.2) * 1.25 + .02 * smoothstep(.3, .0, a.y); s.gloss = .12;
#elif KIND == 9 || KIND == 10
  vec3 p = d; float amp = KIND == 9 ? 1.0 : .55;
  vec3 spot = normalize(vec3(.35, -.34, .85)); float sd = distance(d, spot) / .23; float ang = 3.4 * exp(-sd * sd * 1.1); p = mix(spot * dot(spot, p), p, cos(ang)) + cross(spot, p) * sin(ang);
  for (int k = 0; k < 7; k++){ float f = 1.6 * pow(1.62, float(k)); vec3 q = p * vec3(f, f * 1.8, f) + S; const vec2 e = vec2(.03, 0.); float n0 = gnoise(q); vec3 g = vec3(gnoise(q + e.xyy), gnoise(q + e.yxy), gnoise(q + e.yyx)) - n0; p = normalize(p + cross(d, g) * vec3(1., .42, 1.) * (3.6 * amp / f)); }
  float y = p.y * 1.0; float band = gnoise(vec3(y * 5.5, 1.7, u_seed)) + .6 * gnoise(vec3(y * 13., 4.1, u_seed)) + .3 * gnoise(vec3(y * 34., 9.3, u_seed));
  float fine = fbm(p * vec3(5., 26., 5.) + S, 7); float v = band * 1.1 + fine * .55;
  s.alb = mix(u_colA * 1.15, u_colB, smoothstep(-.55, -.05, v)); s.alb = mix(s.alb, u_colC, smoothstep(-.02, .35, v)); s.alb = mix(s.alb, u_colD, smoothstep(.40, .85, v));
  s.alb = mix(s.alb, KIND == 9 ? vec3(.62, .24, .15) : u_colD, .75 * exp(-sd * sd * 1.6)); s.alb = mix(s.alb, s.alb * .45, smoothstep(.72, 1., abs(d.y)));
  s.h = v * .006 + fine * .006; s.gloss = KIND == 10 ? .6 : 0.;
#elif KIND == 11
  vec3 p = d;
  for (int j = 0; j < 5; j++){ vec3 c = normalize(h33(ivec3(j * 7 + 3, 5, 11)) * 2. - 1.); c.y *= .6; c = normalize(c); float q = distance(d, c) / (.20 + .05 * float(j)); float an = 2.7 * exp(-q * q * 1.3) * (c.y > 0. ? 1. : -1.); p += cross(c, p) * sin(an) * .9 + (p - c * dot(c, p)) * (cos(an) - 1.); }
  vec3 w = warp(p * vec3(1., 1.5, 1.), 1.8, .55); float big = fbm(w * 1.5 + 3., 8), puff = fbm(warp(p, 5., .16) * 7., 7), wisp = ridged(w * 2.6, 7);
  float v = smoothstep(-.03, .34, big + .42 * puff + .16 * (wisp - .5)); s.h = v; s.alb = vec3(v); s.gloss = v;
#endif
  return s;
}
void main(){
  S = vec3(u_seed * 7.31, u_seed * 2.17 - 9., u_seed * 4.7);
  vec2 c = (gl_FragCoord.xy - 1.) / u_size * 2. - 1.;        // one spare pixel all round, for the slopes
#if KIND == 6
  c = (floor((c * .5 + .5) * 56.) + .5) / 56. * 2. - 1.;
#endif
  Surf s = surf(faceDir(c)); o_h = vec4(s.h, s.gloss, 0., 1.);
#if KIND == 6
  o_a = vec4(sqrt(clamp(s.alb, 0., 1.)), s.h);
#else
  o_a = vec4(sqrt(clamp(s.alb, 0., 1.)), clamp(s.emit * .5, 0., 1.));
#endif
}`;

// second pass: read the heights back and work out which way the ground faces
export const RELIEF_FS = HEAD + `
uniform sampler2D u_h, u_a; uniform int u_face, u_plain; uniform float u_size; layout(location = 0) out vec4 o_n; layout(location = 1) out vec4 o_a;
vec3 faceDir(vec2 c){
  vec3 d = u_face == 0 ? vec3(1., -c.y, -c.x) : u_face == 1 ? vec3(-1., -c.y, c.x) : u_face == 2 ? vec3(c.x, 1., c.y)
         : u_face == 3 ? vec3(c.x, -1., -c.y) : u_face == 4 ? vec3(c.x, -c.y, 1.) : vec3(-c.x, -c.y, -1.);
  return normalize(d);
}
vec3 at(ivec2 q){ return faceDir((vec2(q) - .5) / u_size * 2. - 1.) * (1. + texelFetch(u_h, q, 0).r * 1.35); }
void main(){
  ivec2 q = ivec2(gl_FragCoord.xy) + 1; vec2 h = texelFetch(u_h, q, 0).rg; o_a = texelFetch(u_a, q, 0);
  if (u_plain == 2){ o_n = vec4(h.r); return; }
  vec3 d = faceDir((vec2(q) - .5) / u_size * 2. - 1.), n = d;
  if (u_plain == 0){ n = normalize(cross(at(q + ivec2(1, 0)) - at(q - ivec2(1, 0)), at(q + ivec2(0, 1)) - at(q - ivec2(0, 1)))); n *= sign(dot(n, d)); }
  o_n = vec4(n * .5 + .5, h.g);
}`;

// ── nebula: a real volume of gas, marched at quarter resolution ──
export const NEBULA_FS = HEAD + HASH + `
uniform sampler3D u_vol; uniform vec2 u_res; uniform float u_time; uniform vec2 u_view;
uniform vec3 u_c1, u_c2, u_c3; uniform float u_density; uniform vec2 u_focus; uniform float u_seed; out vec4 o;
float dens(vec3 q, out float tone){
  vec4 a = textureLod(u_vol, q * .105, 0.); vec3 w = (a.gbr - .5) * .55;
  vec4 b = textureLod(u_vol, q * .23 + w * .42, 0.), c = textureLod(u_vol, q * .71 + w, 0.), e = textureLod(u_vol, q * 1.9 - w, 0.);
  tone = a.g + (b.b - .5) * .6;
  float wisps = 1. - abs(c.r - .5) * 3.2;
  return smoothstep(.50, .80, a.r * .62 + b.r * .46 + (wisps - .5) * .11 + (e.r - .5) * .10 + (e.a - .4) * .05);
}
void main(){
  vec2 p = (gl_FragCoord.xy - .5 * u_res) / u_res.y * 2.;
  vec3 rd = normalize(vec3(p, 2.1)), ro = vec3(u_seed * 3.1 + u_view.x * 2., -u_view.y * .55 + 1.7, u_time * .012);
  vec3 lp = vec3(u_focus * 1.1, 2.6);
  float dz = 4.6 / 34., j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  vec3 col = vec3(0.); float T = 1.;
  for (int i = 0; i < 34; i++){
    float z = .5 + (float(i) + j) * dz; vec3 x = rd * z, q = x + ro; float tone, t2;
    float d = dens(q, tone); if (d < .004) continue;
    vec3 tl = lp - x; float dl = length(tl); float sh = dens(q + tl / dl * .34, t2);
    vec3 c = mix(u_c1, u_c2, smoothstep(.36, .60, tone)); c = mix(c, u_c3, smoothstep(.62, 1., d) * .55);
    float lit = exp(-sh * 2.4) * (.28 + 2.3 / (1. + dl * dl * 1.5));
    float a = 1. - exp(-d * dz * 3.6); col += T * a * c * c * lit; T *= 1. - a * .9; if (T < .02) break;
  }
  o = vec4(col * u_density * 1.15, T);
}`;

// ── sky: void, nebula, stars, the sun if there is one ──
export const SKY_FS = HEAD + HASH + `
uniform sampler2D u_neb; uniform vec2 u_res; uniform float u_time; uniform vec2 u_view; uniform vec3 u_void; uniform float u_seed, u_px, u_fade, u_dim; uniform vec4 u_sun; uniform vec3 u_sunC; out vec4 o;
vec3 stars(vec2 fc, float cell, float chance, float seed, float gain){
  float k = cell * u_px; vec2 g = fc / k, id = floor(g), f = fract(g); float h = hash12(id + seed); if (h > chance) return vec3(0.);
  vec2 v = (f - (.25 + .5 * hash22(id + seed * 1.7 + 3.1))) * k; float m = hash12(id + seed + 9.7), mag = pow(m, 9.), d = length(v), rad = (.50 + .85 * mag) * max(u_px, 1.);
  float win = 1. - smoothstep(.12 * k, .25 * k, d);
  float core = exp(-d * d / (rad * rad)), halo = mag * exp(-d / (rad * 3.)) * .10;
  float spike = mag * mag * (exp(-abs(v.x) / (rad * .42)) * exp(-abs(v.y) / (rad * 9.)) + exp(-abs(v.y) / (rad * .42)) * exp(-abs(v.x) / (rad * 9.))) * .35;
  float tw = .80 + .20 * sin(u_time * (1.1 + 2.6 * h) + h * 61.), t = hash12(id + seed + 4.4);
  vec3 tint = mix(vec3(.55, .72, 1.), vec3(1., .96, .9), smoothstep(0., .5, t)); tint = mix(tint, vec3(1., .66, .38), smoothstep(.72, 1., t));
  return tint * (core + halo + spike) * win * (.05 + 5. * mag) * gain * tw;
}
void main(){
  vec2 fc = gl_FragCoord.xy, uv = fc / u_res; vec2 nt = .85 / vec2(textureSize(u_neb, 0)); vec4 n = (texture(u_neb, uv + nt) + texture(u_neb, uv - nt) + texture(u_neb, uv + vec2(nt.x, -nt.y)) + texture(u_neb, uv + vec2(-nt.x, nt.y)) + texture(u_neb, uv) * 2.) / 6.; float vh = u_res.y;
  vec3 st = stars(fc + u_view * vh * vec2(.020, .050), 17., .42, 11.3 + u_seed, .8) + stars(fc + u_view * vh * vec2(.035, .085), 47., .34, 27.9 + u_seed, .62) + stars(fc + u_view * vh * vec2(.055, .130), 170., .50, 5.1 + u_seed, 1.35);
  vec3 col = u_void * .5 + n.rgb + st * mix(.25, 1., n.a) * u_dim * u_dim;
  if (u_sun.z > 0.){ float d = length(fc - u_sun.xy) / vh; col += u_sunC * u_sun.z * (smoothstep(u_sun.w, u_sun.w * .86, d) * 26. + .10 * exp(-d / .035) + .020 * exp(-d / .20)); }
  o = vec4(col * u_fade * u_dim, 1.);
}`;

// ── one world, lit ──
export const WORLD_FS = (kind) => HEAD + `#define KIND ${kind}
` + HASH + `
uniform vec2 u_res, u_center; uniform float u_rpx, u_alpha, u_time, u_seed, u_lod;
uniform vec3 u_colA, u_colB, u_colC, u_colD, u_atmo, u_light, u_ringN; uniform float u_atmoAmt, u_air, u_cloud, u_glow; uniform vec4 u_ring;
uniform mat3 u_rot, u_rotC; uniform samplerCube u_tn, u_ta, u_tc; uniform sampler3D u_vol; out vec4 o;
const vec3 SUN = vec3(2.5, 2.4, 2.26);
float vol(vec3 p){ return textureLod(u_vol, p, 0.).r; }
vec3 sunThrough(float mu){                                // sunlight reddens on its way through the air
  float mass = mu > 0. ? 1. / (mu * 6. + .22) : 4.6 - mu * 34.; return exp(-vec3(.10, .27, .62) * mass * u_atmoAmt * .75);
}
vec4 air(vec2 p, float r2, bool hit, vec3 L){             // rgb: light scattered to the eye   a: how much it hides
  float top = 1. + 6. * u_air; if (r2 > top * top || u_atmoAmt < .01) return vec4(0.);
  float z0 = sqrt(top * top - r2), z1 = hit ? sqrt(max(1. - r2, 0.)) : -z0; const int N = 12; float dz = (z0 - z1) / float(N), tau = 0.; vec3 s = vec3(0.);
  for (int i = 0; i < N; i++){
    vec3 x = vec3(p, z0 - (float(i) + .5) * dz); float r = length(x), h = max(r - 1., 0.), den = exp(-h / u_air); float mu = dot(x, L) / r;
    float b = r * sqrt(max(1. - mu * mu, 0.)); float lit = mu > 0. ? 1. : smoothstep(.985, 1.012, b);
    tau += den * dz / u_air; s += den * dz / u_air * lit * sunThrough(mu) * exp(-tau * .035 * u_atmoAmt);
  }
  float m = max(L.z * -1., 0.); float ph = .85 + 1.6 * pow(m, 3.);
  return vec4(s * u_atmo * .052 * u_atmoAmt * SUN * ph, 1. - exp(-tau * .040 * u_atmoAmt));
}
float ringDust(float r){                                  // bands, gaps and fine grooves
  float t = (r - u_ring.x) / (u_ring.y - u_ring.x); if (t < 0. || t > 1.) return 0.;
  float a = textureLod(u_vol, vec3(t * .9, .13, .7), 0.).r, b = textureLod(u_vol, vec3(t * 4.3, .4, .2), 0.).g, c = textureLod(u_vol, vec3(t * 17., .8, .5), 0.).b;
  float v = smoothstep(.30, .62, a * .55 + b * .30 + c * .15) * (.55 + .9 * c); v *= 1. - .93 * smoothstep(.016, .006, abs(t - .64)); v *= 1. - .7 * smoothstep(.008, .003, abs(t - .86));
  return v * smoothstep(0., .05, t) * smoothstep(1., .965, t);
}
#if KIND == 6
const float BN = 56.; const float TALL = .115;
vec3 blockDir(vec3 d){ vec3 a = abs(d); float m = max(a.x, max(a.y, a.z)); vec3 q = d / m; vec3 k = (floor((q * .5 + .5) * BN) + .5) / BN * 2. - 1.; return a.x == m ? vec3(sign(d.x), k.yz) : a.y == m ? vec3(k.x, sign(d.y), k.z) : vec3(k.xy, sign(d.z)); }
float blockH(vec3 b){ return textureLod(u_ta, b, 0.).a * TALL; }
#endif
void main(){
  vec2 p = (gl_FragCoord.xy - u_center) / u_rpx; float r2 = dot(p, p), aa = 1.4 / u_rpx, r = sqrt(r2); vec3 L = normalize(u_light), col = vec3(0.), V = vec3(0., 0., 1.); float cov = 0.;
#if KIND == 8
  // ── a star ──
  float t = u_time * .05; vec2 dir = p / max(r, 1e-4);
  if (r < 1.){
    vec3 n = vec3(p, sqrt(1. - r2)), q = n * u_rot; vec3 w = (textureLod(u_vol, q * .42 + t * .10, 0.).gbr - .5);
    float g = textureLod(u_vol, q * 2.3 + w * .55 + t * .20, 0.).a, g2 = textureLod(u_vol, q * 5.1 - w * .8 - t * .3, 0.).a, big = vol(q * .55 + w * .3 + t * .05), fil = 1. - abs(vol(q * 1.2 + w * .9 + t * .12) - .5) * 5.;
    float spot = smoothstep(.60, .70, vol(q * .8 + 3.3 + w * .2)); float heat = .25 + .85 * g * g + .4 * g2 * g + .8 * smoothstep(.45, .75, big) + .5 * max(fil, 0.) * max(fil, 0.) - .75 * spot;
    float limb = .30 + .70 * pow(n.z, .55); vec3 c = mix(vec3(.16, .012, .002), vec3(.85, .13, .012), smoothstep(.05, .55, heat)); c = mix(c, vec3(1., .40, .06), smoothstep(.45, 1.05, heat)); c = mix(c, vec3(1., .80, .42), smoothstep(1.0, 1.85, heat));
    cov = smoothstep(1., 1. - aa * 2., r); col = c * (.25 + 1.75 * max(heat, 0.)) * limb * u_glow; col += vec3(1., .42, .10) * pow(1. - n.z, 3.) * 1.3; col *= cov;
  }
  float d = max(r - 1., 0.); vec3 a3 = vec3(dir * .55, t * .16);
  float ray = textureLod(u_vol, a3 + d * .05, 0.).r * .6 + textureLod(u_vol, a3 * 2.7 + d * .07, 0.).g * .4; ray = smoothstep(.30, .78, ray);
  vec3 sw = textureLod(u_vol, vec3(p * .34, t * .22), 0.).rgb - .5; float fl = 1. - abs(textureLod(u_vol, vec3(p * .52 + sw.xy * .35, t * .35 + 7.), 0.).r - .5) * 7.; float where = smoothstep(.52, .70, textureLod(u_vol, vec3(dir * .36, 2.2 + t * .05), 0.).b);
  float prom = max(fl, 0.) * exp(-d / (.05 + .16 * where)) * where * smoothstep(0., .015, d + aa);
  float corona = (exp(-d / .055) * .62 + exp(-d / (.18 + .34 * ray)) * .34 * (.25 + 1.2 * ray) + .018 / (d + .08) * ray * smoothstep(2.6, 1.2, r)); corona *= smoothstep(2.85, 1.9, r);
  col += (1. - cov) * (mix(u_atmo, vec3(1., .42, .10), .6) * corona * 1.15 + mix(u_colB, vec3(1., .22, .05), .6) * prom * 5.); o = vec4(col, cov) * u_alpha; return;
#else
  bool hit = r2 < 1.; float ringA = 0.; vec3 ringC = vec3(0.); float ringZ = -9.;
  float rough = 1.;
#if KIND == 6
  // ── a world made of blocks: walked, one block at a time ──
  float R1 = 1. + TALL; hit = false; vec3 X = vec3(0.), N = V, B = vec3(0.); 
  if (r2 < R1 * R1){
    float zt = sqrt(R1 * R1 - r2), zb = r2 < 1. ? sqrt(1. - r2) : -zt * .35; const int M = 90; float dz = (zt - zb) / float(M); vec3 pb = vec3(0.); float ph = 0.;
    for (int i = 0; i <= M; i++){
      vec3 x = vec3(p, zt - float(i) * dz); float R = length(x); vec3 ob = x * u_rot; vec3 b = blockDir(ob); float h = blockH(b);
      if (R <= 1. + h + 1e-4){ hit = true; X = x; B = b; bool side = i > 0 && any(greaterThan(abs(b - pb), vec3(1e-3))) && ph < h - .002 && R < 1. + h - dz * .75; vec3 up = normalize(x); N = side ? normalize(u_rot * (normalize(pb) - normalize(b))) : up; rough = side ? 0. : 1.; break; }
      pb = b; ph = h;
    }
  }
  if (hit){
    vec3 up = normalize(X); float mu = dot(up, L); vec4 A = textureLod(u_ta, B, 0.); vec4 G = textureLod(u_tn, B, 0.); vec3 alb = A.rgb * A.rgb; float h = A.a * TALL; vec3 ob = X * u_rot, ab = abs(ob); float mx = max(ab.x, max(ab.y, ab.z)); vec3 q = ob / mx; vec3 fr = abs(fract((q * .5 + .5) * BN) - .5); fr *= step(ab, vec3(mx - 1e-4)); float edge = max(fr.x, max(fr.y, fr.z));
    if (rough < .5 && G.a < .5) alb = mix(vec3(.20, .12, .065), alb, .35);                 // earth under the grass
    float pix = hash12(floor(q.xy * BN * 4.) + floor(q.yz * BN * 4.) * 1.7); alb *= .86 + .28 * pix * u_lod; alb *= 1. - .32 * smoothstep(.42, .5, edge) * u_lod * step(G.a, .5);
    float sh = 1.; if (mu > -.1) for (int i = 1; i <= 26; i++){ vec3 x = X + up * .003 + L * float(i) * .0075; float R = length(x); if (R > R1) break; if (R < 1. + blockH(blockDir(x * u_rot)) - .001){ sh = 0.; break; } }
    float ao = 1.; vec3 t1 = normalize(cross(up, vec3(.3, 1., .2))), t2 = cross(up, t1); for (int i = 0; i < 4; i++){ vec3 s = i == 0 ? t1 : i == 1 ? -t1 : i == 2 ? t2 : -t2; float hh = blockH(blockDir((up + s * .026) * u_rot)); ao -= clamp((hh - h) * 5., 0., .17); }
    float dl = max(dot(N, L), 0.) * sh; vec3 st = sunThrough(mu); col = alb * (SUN * dl * st * 1.05 + ao * (u_atmo * .30 * smoothstep(-.25, .5, mu) + .012) * (.6 + .4 * N.y));
    if (G.a > .5){ vec3 H = normalize(L + V); vec3 nn = normalize(up + (vec3(vol(ob * 9. + u_time * .02), vol(ob * 9. + 5. + u_time * .02), vol(ob * 9. + 9.)) - .5) * .12); col += SUN * st * sh * pow(max(dot(nn, H), 0.), 160.) * 1.3 + u_atmo * .22 * pow(1. - max(up.z, 0.), 4.) * smoothstep(-.1, .4, mu); }
    float win = step(.965, hash12(floor(q.xy * BN) + floor(q.yz * BN) * 2.3)) * step(A.a, .4) * step(G.a, .5) * smoothstep(.36, .30, edge); col += vec3(1., .55, .18) * win * 2.6 * smoothstep(.12, -.12, mu);
    cov = 1.;
  }
#else
  if (r2 < 1.){
    vec3 n = vec3(p, sqrt(1. - r2)), ob = n * u_rot; vec4 G = texture(u_tn, ob), A = texture(u_ta, ob); vec3 alb = A.rgb * A.rgb; float emit = A.a * 2., gloss = G.a;
    vec3 N = normalize(u_rot * (G.xyz * 2. - 1.));
    if (u_lod > .15){                                      // close up, the ground keeps its grain
      vec3 q = ob * 5.7; const vec2 e = vec2(.006, 0.); float a = vol(q) + .5 * vol(q * 3.1); vec3 g = vec3(vol(q + e.xyy) + .5 * vol((q + e.xyy) * 3.1), vol(q + e.yxy) + .5 * vol((q + e.yxy) * 3.1), vol(q + e.yyx) + .5 * vol((q + e.yyx) * 3.1)) - a; g = u_rot * g;
      float k = KIND == 9 || KIND == 10 ? .3 : (KIND == 0 || KIND == 3 ? 1. - gloss : .8); N = normalize(N - (g - n * dot(g, n)) * 5.5 * k * u_lod); alb *= 1. + (a - .75) * .55 * k * u_lod;
    }
    float mu = dot(n, L), dl = max(dot(N, L), 0.) * smoothstep(-.06, .10, mu), night = smoothstep(.10, -.14, mu); vec3 st = sunThrough(mu); float shade = 1.;
    if (u_ring.w > 0.){ float t = -dot(n, u_ringN) / dot(L, u_ringN); if (t > 0.) shade *= 1. - .82 * ringDust(length(n + L * t)); }
    float cl = 0., cs = 0.; vec3 obC = n * u_rotC;
    if (u_cloud > 0.){ float w = vol(obC * 3.3) - .5; cl = smoothstep(.06, .95, texture(u_tc, obC).r + w * .5 * u_lod) * u_cloud; cs = smoothstep(.06, .95, texture(u_tc, normalize(n + (L - n * mu) * .020) * u_rotC).r) * u_cloud; shade *= 1. - .62 * cs; }
    vec3 H = normalize(L + V); float fres = pow(1. - n.z, 4.);
#if KIND == 0 || KIND == 3
    if (gloss > .3) N = normalize(mix(N, n, gloss));
    vec3 spec = SUN * st * gloss * (pow(max(dot(N, H), 0.), 220.) * 2.0 + pow(max(dot(N, H), 0.), 28.) * .16) * shade * step(0., mu);
#elif KIND == 1 || KIND == 5
    vec3 spec = SUN * st * gloss * (pow(max(dot(N, H), 0.), 70.) * .85 + pow(max(dot(N, H), 0.), 14.) * .10) * smoothstep(-.05, .1, mu);
#else
    vec3 spec = SUN * st * gloss * (pow(max(dot(N, H), 0.), 90.) * .5) * smoothstep(-.05, .1, mu);
#endif
    col = alb * (SUN * dl * st * shade + u_atmo * .055 * u_atmoAmt * smoothstep(-.3, .6, mu) + .004) + spec;
#if KIND == 1
    float beat = fract(u_time * .42); float lub = exp(-pow((beat - .12) * 11., 2.)) + .65 * exp(-pow((beat - .34) * 10., 2.)); float flow = .55 + .9 * vol(ob * 1.3 - vec3(0., u_time * .02, 0.));
    col += mix(u_colC, u_colD, clamp(emit * .7, 0., 1.)) * emit * emit * (.9 + 2.4 * lub) * flow * u_glow; col += u_colC * alb * 2.2 * pow(1. - abs(dot(N, V)), 2.) * smoothstep(-.6, .4, mu);
#elif KIND == 7
    float fl = vol(ob * 1.7 + u_time * .015) + .5 * vol(ob * 6. - u_time * .03); float he = emit * (.35 + 1.1 * fl); vec3 hot = mix(vec3(.75, .035, .008), vec3(1., .22, .025), smoothstep(.1, .8, he)); hot = mix(hot, vec3(1., .66, .22), smoothstep(.8, 1.9, he)); col += hot * he * he * 2.6 * u_glow;
#elif KIND == 5
    float wv = sin(dot(ob, vec3(3., 7., 2.)) * 2.4 - u_time * .8); col += mix(u_colC, u_colD, .3) * u_colC * emit * (.55 + 1.1 * smoothstep(.2, 1., wv)) * u_glow * 1.7;
#elif KIND == 4
    float fk = .7 + .5 * vol(vec3(ob.xy * 9., u_time * .22)); col += mix(vec3(.55, .57, .62), vec3(1.), emit) * emit * fk * u_glow * (.5 + night); 
#elif KIND == 0 || KIND == 3 || KIND == 2
    float tw = .8 + .4 * vol(ob * 60. + u_time * .05); vec3 lamp = mix(u_colD, vec3(1., .47, .14), .62 + .3 * vol(ob * 4.)); col += lamp * emit * tw * u_glow * night * (1. - .8 * cl);
#endif
#if KIND == 10
    vec3 film = .5 + .5 * cos(6.2832 * (vec3(0., .33, .67) + n.z * 1.6 + .5 * vol(ob * .8 + u_time * .008) + u_time * .012)); float rim = pow(1. - n.z, 2.); col = col * .55 + film * (rim * .75 + .06) * (.35 + .65 * smoothstep(-.5, .5, mu)); col += u_colC * .28 * smoothstep(.45, .75, vol(ob * .9 + u_time * .01)) * n.z;
#endif
    if (u_cloud > 0.){ float self = clamp(.95 + (cl - cs) * 1.5, .25, 1.6); vec3 cc = vec3(.94, .96, 1.) * (SUN * max(mu + .04, 0.) * st * self * .80 + u_atmo * .07 * smoothstep(-.2, .6, mu)); cc += (night * .010) * u_atmo;
      vec2 fz = floor(vec2(u_time * 1.7, u_time * 1.1)); vec3 fc = normalize(vec3(hash22(fz + 3.) * 2. - 1., hash12(fz) * 2. - 1.)); float bolt = exp(-pow(distance(obC, fc) * 9., 2.)) * step(.55, hash12(fz + 8.)) * exp(-fract(u_time * 1.7) * 9.); cc += vec3(.6, .72, 1.) * bolt * 5. * night;
      col = mix(col, cc, cl * .94); }
#if KIND == 2
    float lat = ob.y, cur = vol(vec3(ob.xz * 2.2, u_time * .012)) + .4 * vol(vec3(ob.xz * 7., u_time * .03)); float oval = exp(-pow((abs(lat) - .80 - (cur - .7) * .20) * 15., 2.)); col += (vec3(.10, 1., .42) * oval + vec3(.5, .12, .8) * exp(-pow((abs(lat) - .87 - (cur - .7) * .20) * 12., 2.)) * .5) * (.25 + 1.6 * smoothstep(.55, .95, cur)) * (.25 + .75 * smoothstep(.25, -.2, mu)) * 1.1;
#endif
    cov = smoothstep(1., 1. - aa * 2., r);
  }
#endif
  vec4 sky = air(p, r2, hit, L); vec3 outc = col * cov * (1. - sky.a) + sky.rgb; float al = cov + (1. - cov) * sky.a;
#if KIND == 5
  // a shield, struck now and then
  { float Rs = 1.085; if (r < Rs){ vec3 n = vec3(p, sqrt(Rs * Rs - r2)) / Rs, q = n * u_rot, k = abs(q); vec2 h = (k.x > k.y && k.x > k.z ? q.yz / k.x : k.y > k.z ? q.xz / k.y : q.xy / k.z) * 11.; const vec2 s = vec2(1., 1.7320508); vec2 a = mod(h, s) - s * .5, b = mod(h - s * .5, s) - s * .5; vec2 g = dot(a, a) < dot(b, b) ? a : b; g = abs(g); float hx = .5 - max(dot(g, normalize(s)), g.x); float line = smoothstep(.055, .0, hx);
    float f = pow(1. - n.z, 2.6); float hitA = 0.; for (int i = 0; i < 3; i++){ float c = u_time * .23 + float(i) * .37, id = floor(c), ph = fract(c); vec3 sp = normalize(vec3(hash22(vec2(id, float(i))) * 1.7 - .85, .7)); float dd = distance(n, sp); hitA += (exp(-pow((dd - ph * 1.1) * 13., 2.)) + .5 * exp(-dd * 6.) * exp(-ph * 9.)) * (1. - ph) * (1. - ph); }
    float e = smoothstep(Rs, Rs - aa * 3., r); outc += u_atmo * (f * (.16 + .75 * line) + hitA * (.18 + 1.5 * line)) * e; } }
#elif KIND == 4
  // the sensor operator's reticle
  { float a = atan(p.y, p.x), w = 1.6 / u_rpx; float ring = smoothstep(w, 0., abs(r - 1.17)) * step(.32, abs(fract(a / 1.5707963 + .5) - .5)); float tk = smoothstep(w, 0., abs(fract(a * 72. / 6.2831853 + .5) - .5) * r * 6.2831853 / 72.) * step(1.19, r) * step(r, 1.215); float sweep = pow(fract(-a / 6.2831853 + u_time * .07), 7.) * smoothstep(1.02, 1.17, r) * step(r, 1.17);
    vec2 q = abs(p); float cross_ = (smoothstep(w, 0., q.y) * step(1.24, q.x) * step(q.x, 1.40) + smoothstep(w, 0., q.x) * step(1.24, q.y) * step(q.y, 1.40)); outc += vec3(.75, .8, .88) * (ring * .30 + tk * .30 + sweep * .10 + cross_ * .5) * u_lod; }
#endif
  if (u_ring.w > 0.){
    float z = -dot(p, u_ringN.xy) / u_ringN.z; vec3 x = vec3(p, z); float R = length(x), d = ringDust(R) * u_ring.w; bool behind = r2 < 1. && z < sqrt(1. - r2);
    if (d > .002 && !behind){ float al2 = dot(x, L); float dark = al2 < 0. ? smoothstep(.985, 1.03, length(x - L * al2)) : 1.; float t = (R - u_ring.x) / (u_ring.y - u_ring.x); vec3 c = mix(u_colB, u_colD, textureLod(u_vol, vec3(t * 2.1, .3, .9), 0.).g * 1.3); float spark = pow(hash12(floor(vec2(R * u_rpx * .5, atan(p.y, p.x) * R * u_rpx * .5))), 24.) * u_lod;
#if KIND == 10
      c = mix(c, .5 + .5 * cos(6.2832 * (vec3(0., .33, .67) + t * 1.7 + u_time * .02)), .55);
#endif
      vec3 rc = c * SUN * (.13 + .42 * abs(dot(L, u_ringN)) + 1.6 * spark) * (dark * .97 + .03) + c * .012; float f = clamp(d * 1.15, 0., .97); outc = outc * (1. - f) + rc * f; al = al + (1. - al) * f; }
  }
  o = vec4(outc, al) * u_alpha;
#endif
}`;

// ── the abandoned station (Last Orbit) ──
export const STATION_FS = HEAD + HASH + `
uniform vec2 u_center; uniform float u_rpx, u_alpha, u_time; uniform vec3 u_light, u_atmo; uniform mat3 u_rot; out vec4 o;
float box(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float cyl(vec3 p, float r, float h){ vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h); return min(max(d.x, d.y), 0.) + length(max(d, 0.)); }
float map(vec3 p, out float m){
  m = 0.; float an = atan(p.z, p.x), R = length(p.xz); vec2 q = vec2(R - 1., p.y); float seg = abs(fract(an * 24. / 6.2831853) - .5);
  float ring = max(abs(q.x) - .075, abs(q.y) - .10); ring = max(ring, (abs(q.x) + abs(q.y)) - .135) + smoothstep(.44, .5, seg) * .012;
  float gap = abs(an - 2.2) - .30 + .06 * sin(p.y * 60. + R * 40.); ring = max(ring, -gap * R);
  float d = ring; float rail = length(vec2(R - 1.15, abs(p.y) - .0)) - .010; rail = max(rail, -(abs(an - 2.2) - .42) * R); d = min(d, rail);
  float hub = min(cyl(p, .17, .30), cyl(p, .10, .62)); hub = min(hub, max(length(p - vec3(0., .34, 0.)) - .20, -p.y + .34)); hub = min(hub, cyl(p, .205, .05)); d = min(d, hub);
  vec3 s = p; float k = 1.5707963; float a2 = mod(an + k * .5, k) - k * .5; s.xz = vec2(cos(a2), sin(a2)) * R; float sp = box(s - vec3(.55, 0., 0.), vec3(.42, .022, .022)); sp = min(sp, box(s - vec3(.55, 0., 0.), vec3(.03, .05, .05))); d = min(d, sp);
  vec3 w = p; w.y = abs(w.y) - .72; float mast = cyl(p, .018, 1.15); d = min(d, mast); float pan = box(vec3(abs(w.x) - .36, w.y, w.z), vec3(.27, .11, .004)); if (pan < d){ d = pan; m = 1.; } return d;
}
void main(){
  vec2 p = (gl_FragCoord.xy - u_center) / u_rpx; vec3 rd = vec3(0., 0., -1.) * u_rot, ro = vec3(p, 1.7) * u_rot; float t = 0., m = 0., d = 1., mn = 9.; bool hit = false;
  for (int i = 0; i < 90; i++){ d = map(ro + rd * t, m); mn = min(mn, d); if (d < .0012){ hit = true; break; } t += d * .8; if (t > 3.6) break; }
  float bl = step(.86, fract(u_time * .55)); vec3 c = vec3(0.); float a = 0.;
  if (hit){
    vec3 x = ro + rd * t; const vec2 e = vec2(.0015, 0.); float q; vec3 n = normalize(vec3(map(x + e.xyy, q) - map(x - e.xyy, q), map(x + e.yxy, q) - map(x - e.yxy, q), map(x + e.yyx, q) - map(x - e.yyx, q))); map(x, m);
    vec3 L = u_light * u_rot; float sh = 1., s = .02; for (int i = 0; i < 26; i++){ float h = map(x + L * s, q); sh = min(sh, 12. * h / s); s += clamp(h, .01, .12); if (sh < .01 || s > 2.) break; } sh = clamp(sh, 0., 1.);
    float an = atan(x.z, x.x), R = length(x.xz); vec2 pl = floor(vec2(an * 60., x.y * 46.)); float pan = .55 + .5 * hash12(pl + 3.); vec3 alb = vec3(.30, .32, .34) * pan; float sp = 30.; if (m > .5){ vec2 g = abs(fract(x.xy * vec2(26., 26.)) - .5); alb = mix(vec3(.012, .03, .09), vec3(.3, .28, .2), smoothstep(.44, .49, max(g.x, g.y))); sp = 90.; }
    vec3 H = normalize(L - rd); c = alb * (vec3(3.6, 3.4, 3.2) * max(dot(n, L), 0.) * sh) + vec3(3.) * pow(max(dot(n, H), 0.), sp) * sh * .5; vec3 up = vec3(0., -1., 0.) ; c += alb * u_atmo * (.16 + .16 * dot(n, vec3(0., 0., -1.) * u_rot)); c += alb * u_atmo * .8 * pow(1. - abs(dot(n, rd)), 3.);
    if (m < .5){ vec2 wv = vec2(an * 84. / 6.2831853 * 1.5, x.y * 30.); vec2 id = floor(wv), f = abs(fract(wv) - .5); float on = step(.52, hash12(id)) * step(f.x, .30) * step(f.y, .26) * step(abs(x.y), .062) * step(.9, R); float flick = hash12(id + 5.) > .86 ? step(.35, hash12(id + floor(u_time * 9.))) : 1.; c += mix(vec3(1., .72, .38), vec3(.35, 1., .62), step(.8, hash12(id + 9.))) * on * flick * 2.6; float hb = step(.6, hash12(floor(vec2(an * 9., x.y * 24.)))) * step(R, .22) * step(abs(fract(x.y * 24.) - .5), .2); c += vec3(1., .7, .4) * hb * 1.6; c += vec3(1., .06, .03) * smoothstep(.55, .28, abs(an - 2.2)) * step(.85, R) * (.25 + 1.8 * bl); }
    a = 1.;
  } else { a = smoothstep(.004, 0., mn) * .0; }
  float tip = exp(-pow(length((u_rot * vec3(0., 1.17, 0.)).xy - p) * 55., 2.)) + exp(-pow(length((u_rot * vec3(0., -1.17, 0.)).xy - p) * 55., 2.)); c += vec3(1., .10, .05) * tip * bl * 16.;
  o = vec4(c, a) * u_alpha;
}`;

// ── nothing orbits here: light bent round a black hole (404) ──
export const HOLE_FS = HEAD + HASH + `
uniform vec2 u_center; uniform float u_rpx, u_alpha, u_time; uniform vec2 u_tiltv; uniform sampler3D u_vol; out vec4 o;
vec3 field(vec3 d){ vec3 c = vec3(0.); vec2 s = vec2(atan(d.z, d.x), asin(clamp(d.y, -1., 1.))) * 34.; vec2 id = floor(s); vec2 f = fract(s) - .5 - (hash22(id) - .5) * .5; float m = pow(hash12(id + 4.), 10.); return mix(vec3(.6, .75, 1.), vec3(1., .8, .6), hash12(id + 7.)) * exp(-dot(f, f) * 160.) * m * 1.6; }
void main(){
  vec2 p = (gl_FragCoord.xy - u_center) / u_rpx; float e = u_tiltv.x, ro_ = u_tiltv.y; p = vec2(cos(ro_) * p.x - sin(ro_) * p.y, sin(ro_) * p.x + cos(ro_) * p.y); float edge = length(p);
  vec3 f = vec3(0., -sin(e), -cos(e)), up = vec3(0., cos(e), -sin(e)), x = -f * 11. + vec3(1., 0., 0.) * p.x * 2.6 + up * p.y * 2.6, v = f; float h2 = dot(cross(x, v), cross(x, v)); vec3 col = vec3(0.); float T = 1.; bool fell = false;
  float jit = hash12(gl_FragCoord.xy); x += v * jit * .12;
  for (int i = 0; i < 190; i++){
    float r2 = dot(x, x), r = sqrt(r2); if (r < 1.){ fell = true; break; } if (r > 13.5 && dot(x, v) > 0.) break;
    float dt = clamp(.075 * r, .035, .9); dt = min(dt, max(abs(x.y) * .55, .05)); vec3 a = -1.5 * h2 * x / (r2 * r2 * r); v += a * dt; vec3 nx = x + v * dt;
    float R = length(nx.xz), th = .035 + .020 * R; if (R > 2.3 && R < 8.6 && abs(nx.y) < th * 3.){
      float om = 1.15 * pow(R, -1.5) * 3., ph = atan(nx.z, nx.x) + u_time * om * .32; float lane = textureLod(u_vol, vec3(R * .23, cos(ph) * .12 * R * .3, sin(ph) * .12 * R * .3), 0.).r, fine = textureLod(u_vol, vec3(R * 1.15, cos(ph) * .5, sin(ph) * .5), 0.).g;
      float den = smoothstep(.28, .72, lane * .55 + fine * .5) * exp(-pow(nx.y / th, 2.)) * smoothstep(2.3, 3.0, R) * smoothstep(8.6, 4.6, R); vec3 vd = normalize(vec3(nx.z, 0., -nx.x)); float beta = .62 * inversesqrt(R * .5); float dop = pow(1. / (1. + dot(vd, normalize(v)) * beta), 3.2);
      vec3 heat = mix(vec3(1., .20, .035), vec3(1., .62, .26), smoothstep(7., 3.4, R)); heat = mix(heat, vec3(1., .93, .86), smoothstep(3.8, 2.4, R)); float al = 1. - exp(-den * dt * 7.); col += T * al * heat * dop * 1.7 * pow(3. / R, 1.5); T *= 1. - al * .85; if (T < .02) break; }
    x = nx; }
  float body = fell ? 1. : 0.; float bend = smoothstep(2.6, 1.0, edge); if (!fell) col += T * field(normalize(v)) * bend; float win = smoothstep(3.45, 2.7, edge);
  o = vec4(col * win, max(1. - T, max(body, bend * .9)) * win) * u_alpha;
}`;

// ── thousands of small lights, each with somewhere to be ──
// MODE 1 swarm  2 embers  3 satellites  4 ring ice  5 night flights  6 solar wind
//      7 falling rounds  8 spores  9 wreckage  10 dust near the lens
export const POINTS_VS = (mode) => `#version 300 es
#define MODE ${mode}
precision highp float; uniform vec2 u_res, u_center; uniform float u_rpx, u_time, u_n, u_px, u_alpha; uniform vec3 u_light, u_ringN, u_colC, u_colD; uniform vec4 u_ring; out vec4 v_c; out float v_soft;
float h(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
vec3 h3(float i){ return vec3(h(i + .13), h(i * 1.37 + 71.7), h(i * 1.91 + 313.1)); }
vec3 axis(float i){ vec3 k = h3(i * 3.7 + 9.) * 2. - 1.; return normalize(k + vec3(0., 1e-3, 0.)); }
vec3 around(vec3 ax, float an){ vec3 t = normalize(cross(ax, abs(ax.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))); return t * cos(an) + cross(ax, t) * sin(an); }
void main(){
  float i = float(gl_VertexID); vec3 r = h3(i), x = vec3(0.); float s = 1., b = 1.; vec3 c = u_colD; v_soft = 0.;
#if MODE == 10
  float z = .35 + r.z; vec2 q = fract(r.xy + vec2(u_time * .004 * (r.z - .5), u_time * .006 * z) + u_center / u_res * z); q += .012 * vec2(sin(u_time * .3 + i), cos(u_time * .23 + i * 2.)); gl_Position = vec4((q * 1.1 - .05) * 2. - 1., 0., 1.); float big = pow(h(i + 5.), 7.); gl_PointSize = (1.6 + 34. * big) * u_px; v_c = vec4(mix(u_colC, u_colD, r.x) * mix(.30, .012, smoothstep(0., .25, big)), 1.) * (.5 + .5 * sin(u_time * .5 + i * 7.)) * u_alpha; v_soft = smoothstep(0., .2, big); return;
#else
#if MODE == 1
  float g = floor(r.x * 15.); vec3 ax = axis(g + 40.); float R = 1.22 + .95 * h(g + 3.), sp = (.34 + .3 * h(g + 8.)) / R, an = r.y * 6.2832 + u_time * sp; float wave = .10 * sin(an * 3. + g * 2. + u_time * .4) + .06 * sin(an * 7. - u_time * .9 + g); float clump = pow(.5 + .5 * sin(an * 4. - u_time * sp * 4. + g * 9.), 3.);
  vec3 j = (h3(i + 900.) - .5); x = around(ax, an) * (R + wave + j.x * .15) + ax * (wave * 1.1 + j.y * .20 * (1.2 - clump)); x += .018 * vec3(sin(u_time * 3. + i), cos(u_time * 3.7 + i * 1.3), sin(u_time * 2.9 + i * 2.1)); s = 1. + 2.1 * pow(r.z, 6.); b = (.30 + 2.6 * clump) * (.5 + .7 * r.z); c = mix(vec3(1., .10, .03), u_colD, r.z * .7);
#elif MODE == 2
  float life = fract(r.z + u_time * (.030 + .05 * r.x)); vec3 d = axis(floor(i / 9.) + 5.); d = normalize(d + (h3(i + 77.) - .5) * .20); float R = 1. + life * (.12 + .75 * r.y); float an = life * 1.5 * (r.x - .3); d.xz = mat2(cos(an), sin(an), -sin(an), cos(an)) * d.xz; x = d * R + .03 * vec3(sin(u_time + i), cos(u_time * .8 + i), sin(u_time * .7 + i * 3.)) * life; s = .8 + 2.2 * pow(r.y, 5.); b = smoothstep(0., .1, life) * pow(1. - life, 1.4) * 1.5; c = mix(u_colC, u_colD, pow(1. - life, 3.));
#elif MODE == 3
  float g = floor(i / 26.), k = mod(i, 26.); float shell = floor(h(g) * 3.); vec3 ax = normalize(vec3(sin(floor(h(g + 5.) * 9.) * .698), .75 + .5 * shell, cos(floor(h(g + 5.) * 9.) * .698))); float R = 1.10 + .10 * shell; x = around(ax, h(g + 2.) * 6.2832 + u_time * (.11 / R) - k * .010) * R; s = k < 1. ? 2.0 : .9; b = k < 1. ? 2.6 : .34 * pow(1. - k / 26., 2.); c = mix(vec3(.45, .72, 1.), vec3(1., .85, .6), step(.7, h(g + 11.)));
#elif MODE == 4
  float t = r.x, R = mix(u_ring.x, u_ring.y * 1.03, t); x = around(u_ringN, r.y * 6.2832 + u_time * .10 * pow(R, -1.5)) * R + u_ringN * (r.z - .5) * .020; s = .7 + 1.4 * pow(h(i + 3.), 8.); b = .22 + 2.4 * pow(.5 + .5 * sin(u_time * (1. + 2. * r.z) + i * 5.), 18.); float al = dot(x, u_light); if (al < 0. && length(x - u_light * al) < 1.) b *= .04; c = mix(vec3(1.), u_colD, .6);
#elif MODE == 5
  float g = floor(i / 40.), k = mod(i, 40.); vec3 ax = normalize(axis(g + 2.) + vec3(0., .4, 0.)); x = around(ax, h(g + 9.) * 6.2832 + u_time * .030 * (.7 + .6 * h(g)) - k * .0022) * (1.012 + .006 * h(g + 1.)); s = k < 1. ? 1.8 : .8; float bk = step(.82, fract(u_time * .8 + h(g + 4.))); b = k < 1. ? 1. + 4. * bk : .22 * pow(1. - k / 40., 1.5); c = k < 1. ? mix(vec3(1., .16, .08), vec3(1.), bk) : vec3(.75, .85, 1.);
#elif MODE == 6
  float life = fract(r.z + u_time * (.05 + .07 * r.x)); vec3 d = axis(i + 5.); x = d * (1.02 + life * life * 2.2 * (.4 + r.y)); s = .7 + 1.4 * r.y * r.y; b = smoothstep(0., .06, life) * pow(1. - life, 2.) * .75; c = mix(vec3(1., .35, .08), u_colD, 1. - life);
#elif MODE == 7
  float g = floor(i / 34.), k = mod(i, 34.); float cyc = u_time * .19 + h(g) * 7., id = floor(cyc), ph = fract(cyc) * 1.35 - k * .0036; vec3 t = normalize(vec3(h(g * 3. + id) * 1.3 - .65, h(g * 5. + id) * 1.3 - .65, .75)); vec3 from = vec3(-1.75, 1.15, 1.1); float f = clamp(ph, 0., 1.); x = mix(from, t, f) + vec3(.0, .16, 0.) * f * (1. - f) * (h(g + 6.) + .4); s = k < 1. ? 1.9 : 1.0; b = ph < 0. ? 0. : (1. - k / 34.) * 1.6; if (ph > 1.){ float q = (ph - 1.) / .35; x = t * (1. + .20 * q * r.x) + (h3(i + 4.) - .5) * .20 * sqrt(q); s = 2.4; b = exp(-q * 5.) * 2.4; } c = vec3(1., .97, .9);
#elif MODE == 8
  float life = fract(r.z + u_time * .025 * (.5 + r.x)); vec3 d = axis(floor(i / 14.) + 21.); d = normalize(d + (h3(i + 7.) - .5) * .16); float an = life * 2.4 + u_time * .05; d.xz = mat2(cos(an), sin(an), -sin(an), cos(an)) * d.xz; x = d * (1.02 + life * .55 * (.4 + r.y)); s = .9 + 1.8 * pow(r.y, 5.); b = sin(life * 3.1416) * (.3 + .9 * pow(.5 + .5 * sin(u_time * 1.6 + i), 3.)); c = mix(u_colC, u_colD, r.x);
#elif MODE == 9
  vec3 ax = normalize(vec3(.22, 1., .30)); float R = 1.16 + .30 * r.x * r.x; x = around(ax, r.y * 6.2832 + u_time * .035 / R) * R + ax * (r.z - .5) * .10; s = .7 + 1.7 * pow(h(i + 3.), 6.); b = .10 + 1.3 * pow(.5 + .5 * sin(u_time * (.6 + 1.6 * r.z) + i * 5.), 10.); float al = dot(x, u_light); if (al < 0. && length(x - u_light * al) < 1.) b *= .05; c = vec3(.86, .94, 1.);
#endif
  if (x.z < 0. && dot(x.xy, x.xy) < 1.){ gl_Position = vec4(9.); gl_PointSize = 0.; v_c = vec4(0.); return; }
  float per = 1. + x.z * .16; vec2 q = u_center + x.xy * u_rpx; gl_Position = vec4(q / u_res * 2. - 1., 0., 1.); float sz = s * per * u_px * clamp(u_rpx / u_px / 330., .55, 1.7) * 1.7; gl_PointSize = max(sz, 1.2) * 2.; v_c = vec4(c * c * b * u_alpha * (.7 + .5 * x.z), 1.);
#endif
}`;
export const POINTS_FS = `#version 300 es
precision mediump float; in vec4 v_c; in float v_soft; out vec4 o;
void main(){ vec2 q = gl_PointCoord * 2. - 1.; float d = dot(q, q); if (d > 1.) discard; float a = mix(exp(-d * 5.), smoothstep(1., .82, d) * (.55 + .45 * smoothstep(.35, .95, d)), v_soft); o = vec4(v_c.rgb * a, 0.); }`;

// ── orbit hairlines ──
export const ORBIT_VS = `#version 300 es
layout(location = 0) in vec2 a_pos; uniform vec2 u_res, u_c, u_rad; uniform float u_rot; uniform highp float u_width; out float v_t; out float v_side;
void main(){
  float th = -a_pos.x * 6.28318530718; vec2 e = vec2(cos(th), sin(th)), pt = e * u_rad, n = normalize(vec2(e.x * u_rad.y, e.y * u_rad.x) + 1e-5); float w = u_width + 1.; pt += n * a_pos.y * w;
  float c = cos(-u_rot), s = sin(-u_rot); pt = vec2(c * pt.x - s * pt.y, s * pt.x + c * pt.y) + u_c; v_t = a_pos.x; v_side = a_pos.y * w; gl_Position = vec4(pt / u_res * 2. - 1., 0., 1.);
}`;
export const ORBIT_FS = `#version 300 es
precision highp float; uniform float u_alpha, u_head, u_trail, u_width; in float v_t; in float v_side; out vec4 o;
void main(){ float edge = 1. - smoothstep(u_width - .5, u_width + .5, abs(v_side)), back = fract(u_head - v_t), trail = mix(1., .16 + 1.6 * pow(1. - back, 5.), u_trail); float a = u_alpha * edge * trail; o = vec4(vec3(.93, .88, .80) * a, a * .5); }`;

// ── the lens and the film ──
export const DOWN_FS = HEAD + `
uniform sampler2D u_src; uniform vec2 u_px; uniform float u_first; out vec4 o;
vec3 s(vec2 uv){ return min(textureLod(u_src, uv, 0.).rgb, vec3(40.)); }
float w(vec3 c){ return 1. / (1. + max(c.r, max(c.g, c.b))); }
void main(){
  vec2 uv = gl_FragCoord.xy * u_px * 2.; vec3 a = s(uv + u_px * vec2(-1., -1.)), b = s(uv + u_px * vec2(1., -1.)), c = s(uv + u_px * vec2(-1., 1.)), d = s(uv + u_px * vec2(1., 1.)), e = s(uv);
  vec3 f = s(uv + u_px * vec2(-2., 0.)), g = s(uv + u_px * vec2(2., 0.)), h = s(uv + u_px * vec2(0., -2.)), i = s(uv + u_px * vec2(0., 2.));
  vec3 r = (a + b + c + d) * .16 + e * .12 + (f + g + h + i) * .06;
  if (u_first > .5){ float wa = w(a), wb = w(b), wc = w(c), wd = w(d), we = w(e); r = (a * wa + b * wb + c * wc + d * wd + e * we) / (wa + wb + wc + wd + we); float l = max(r.r, max(r.g, r.b)); r *= smoothstep(.12, .95, l); }
  o = vec4(r, 1.);
}`;
export const UP_FS = HEAD + `
uniform sampler2D u_src; uniform vec2 u_px; uniform vec2 u_out; uniform float u_k; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy / u_out; vec3 r = vec3(0.); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ float w = (x == 0 ? 2. : 1.) * (y == 0 ? 2. : 1.); r += textureLod(u_src, uv + vec2(x, y) * u_px, 0.).rgb * w; } o = vec4(r / 16. * u_k, 1.); }`;
export const STREAK_FS = HEAD + `
uniform sampler2D u_src; uniform vec2 u_out; uniform float u_step; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy / u_out; vec3 r = vec3(0.); float t = 0.; for (int i = -7; i <= 7; i++){ float w = exp(-float(i * i) * .055); vec3 c = textureLod(u_src, uv + vec2(float(i) * u_step, 0.), 0.).rgb; r += (u_step < .012 ? max(c - .35, 0.) : c) * w; t += w; } o = vec4(r / t, 1.); }`;
export const COMPOSITE_FS = HEAD + HASH + `
uniform sampler2D u_src, u_bloom, u_streak; uniform vec2 u_res; uniform float u_time, u_warp, u_expo, u_grain; uniform vec4 u_sun; uniform vec2 u_vp; out vec4 o;
vec3 film(vec3 x){                                        // a filmic curve that keeps its colours
  const mat3 A = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777), B = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  x = A * x; x = (x * (x + .0245786) - .000090537) / (x * (.983729 * x + .4329510) + .238081); return clamp(B * x, 0., 1.);
}
vec3 look(vec2 uv, float k){ vec2 d = (uv - .5) * k; return vec3(textureLod(u_src, uv - d, 0.).r, textureLod(u_src, uv, 0.).g, textureLod(u_src, uv + d, 0.).b); }
void main(){
  vec2 uv = gl_FragCoord.xy / u_res, c = uv - .5; float asp = u_res.x / u_res.y, r2 = dot(c * vec2(asp, 1.), c * vec2(asp, 1.)); vec3 col;
  if (u_warp > .004){ col = vec3(0.); float t = 0., j = hash12(gl_FragCoord.xy + u_time); vec2 q = u_vp / u_res; for (int i = 0; i < 18; i++){ float f = (float(i) + j) / 18., k = 1. - f * u_warp * .55; float w = 1. - f * .7; col += look(q + (uv - q) * k, .010 * u_warp) * w; t += w; } col = col / t * (1. - u_warp * .30); col += vec3(.06, .10, .20) * u_warp * smoothstep(.1, 1.1, length((uv - q) * vec2(asp, 1.))) * .35; }
  else col = look(uv, .0016 * min(r2 * 2.2, 1.));
  vec3 bl = textureLod(u_bloom, uv, 0.).rgb; col += bl * (.135 + .02 * u_warp); col += textureLod(u_streak, uv, 0.).rgb * vec3(.35, .55, 1.) * .22;
  if (u_sun.z > .001){                                    // shafts, then reflections inside the lens
    vec2 s = u_sun.xy / u_res, d = (uv - s); vec3 g = vec3(0.); float j = hash12(gl_FragCoord.xy); for (int i = 0; i < 14; i++){ float f = (float(i) + j) / 14.; g += textureLod(u_bloom, uv - d * f * .75, 0.).rgb * (1. - f); } col += g * .016 * u_sun.z * vec3(1., .82, .62);
    vec2 v = (.5 - s) * vec2(asp, 1.), e = (uv - .5) * vec2(asp, 1.); vec3 fl = vec3(0.); for (int i = 0; i < 6; i++){ float k = -.35 + float(i) * .42, rr = .018 + .055 * hash11(float(i) + 2.); float q = length(e - v * k); fl += (.5 + .5 * cos(6.283 * (vec3(0., .33, .67) + float(i) * .21))) * smoothstep(rr, rr * .82, q) * (.35 + .65 * smoothstep(rr * .4, rr, q)); } col += fl * .012 * u_sun.z;
  }
  col *= u_expo * (1. - .42 * smoothstep(.12, 1.05, r2)); col = film(col); col = pow(col, vec3(1. / 2.2));
  col = mix(col, col * col * (3. - 2. * col), .22);
  float l = dot(col, vec3(.3, .6, .1)); col += (hash12(gl_FragCoord.xy + fract(u_time * .37) * 311.) - .5) * (u_grain * (1. - l * .6) + 1.6 / 255.); o = vec4(col, 1.);
}`;
