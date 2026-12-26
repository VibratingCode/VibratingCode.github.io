// The shaders that build worlds. Only tools/bake.py uses them; visitors get the finished pictures.
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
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
uniform sampler2D u_h, u_a; uniform int u_face, u_plain, u_shiny; uniform float u_size; layout(location = 0) out vec4 o_n; layout(location = 1) out vec4 o_a;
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
  // as grey planes, so that picture compression cannot smear them: two slopes, and one plane holding shine (below half) or light (above)
  vec3 tx = normalize(cross(abs(d.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.), d)), ty = cross(d, tx); float e = o_a.a;
  o_n = vec4(dot(n, tx) * .5 + .5, dot(n, ty) * .5 + .5, u_shiny == 1 ? clamp(.5 - .5 * h.g + .5 * e, 0., 1.) : .5 + .5 * e, 1.);
}`;


export const PLAIN_VS = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

// build one face; returns [slopes+mask pixels, colour pixels], both RGBA
let gl, table, programs = {};
export function face({ kind, seed, cols, size, f }) {
  if (!gl) {
    gl = document.createElement('canvas').getContext('webgl2'); gl.getExtension('EXT_color_buffer_float');
    const d = new Uint8Array(64 * 64 * 64 * 4); for (let i = 0, x = 0x9e3779b9; i < d.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; d[i] = x >>> 11; }
    table = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, table); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 64, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
  }
  const prog = (k, fs) => { if (programs[k]) return programs[k]; const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, PLAIN_VS], [gl.FRAGMENT_SHADER, fs]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); gl.attachShader(p, h); } gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return (programs[k] = p); };
  const tex = (f2, n) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.texStorage2D(gl.TEXTURE_2D, 1, f2, n, n); return t; };
  const target = (a, b, n) => { const x = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, x); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a, 0); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b, 0); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.viewport(0, 0, n, n); return x; };
  const u = (p, n) => gl.getUniformLocation(p, n);
  const h = tex(gl.RG32F, size + 2), a = tex(gl.RGBA8, size + 2), A = tex(gl.RGBA8, size), B = tex(gl.RGBA8, size);
  target(h, a, size + 2); let p = prog(kind, BAKE_FS(kind)); gl.useProgram(p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, table); gl.uniform1i(u(p, 'u_hash'), 0);
  gl.uniform1i(u(p, 'u_face'), f); gl.uniform1f(u(p, 'u_size'), size); gl.uniform1f(u(p, 'u_seed'), seed);
  ['A', 'B', 'C', 'D'].forEach((k, i) => gl.uniform3fv(u(p, 'u_col' + k), cols[i].map((v) => Math.pow(v, 2.2)))); gl.drawArrays(gl.TRIANGLES, 0, 3);
  const fb = target(A, B, size); p = prog('relief', RELIEF_FS); gl.useProgram(p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, h); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, a);
  gl.uniform1i(u(p, 'u_h'), 0); gl.uniform1i(u(p, 'u_a'), 1); gl.uniform1i(u(p, 'u_face'), f); gl.uniform1f(u(p, 'u_size'), size); gl.uniform1i(u(p, 'u_plain'), kind === 11 ? 2 : kind === 6 ? 1 : 0); gl.uniform1i(u(p, 'u_shiny'), [0, 2, 3, 6].includes(kind) ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const out = [0, 1].map((i) => { const px = new Uint8Array(size * size * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.readBuffer(gl.COLOR_ATTACHMENT0 + i); gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; });
  [h, a, A, B].forEach((t) => gl.deleteTexture(t)); gl.activeTexture(gl.TEXTURE0); return out;
}
