// ════════════════════════════════════════════════════════════════════
// looks.js — how each world is filmed.
//
// kind    which surface to build (tools/bake.js; run tools/bake.py after changing it)
// air     thickness of the atmosphere     haze  how strong it is
// cloud   cloud cover 0–1                 glow  strength of its own light
// points  [mode, how many] small lights around it (see POINTS_VS)
// light   direction of the sun            sun   show the sun itself, at
//                                               [x, y] radii from the centre
// shot    the opening frame of its page: x, y of the window, r of its
//         shorter side; shotM is the same for tall screens
// Colours come from content/atlas.json. A world without an entry here
// still gets a sensible look from its `type`.
// ════════════════════════════════════════════════════════════════════
const BASE = { air: 0.016, haze: 1, cloud: 0, glow: 1, points: null, station: false, sun: null, tilt: 0.3, spin: 0.012, phase: 0, shot: { x: 0.76, y: 0.5, r: 0.42 }, shotM: { x: 0.72, y: 0.27, r: 0.42 } };

const LOOKS = {
  'carrion-shift': { kind: 1, air: 0.02, haze: 0.9, glow: 1.25, points: [2, 2600], light: [-0.72, 0.5, 0.34], spin: 0.02, shot: { x: 0.775, y: 0.49, r: 0.45 } },
  'last-orbit': { kind: 2, air: 0.017, haze: 1.15, cloud: 0.8, glow: 1.2, points: [9, 2400], station: true, light: [-0.2, 0.74, -0.42], sun: [-0.26, 0.968], spin: 0.008, shot: { x: 0.72, y: 0.78, r: 0.6 }, shotM: { x: 0.62, y: 0.36, r: 0.6 } },
  'night-cessna': { kind: 3, air: 0.012, haze: 1.1, cloud: 0.28, glow: 2.6, points: [5, 2400], light: [0.3, 0.74, -0.68], sun: [0.33, 0.946], spin: 0.006, phase: 2.2, shot: { x: 0.66, y: 1.06, r: 0.92 }, shotM: { x: 0.5, y: 0.8, r: 1.05 } },
  gunshipgame: { kind: 4, haze: 0, glow: 1.6, points: [7, 34 * 14], light: [-0.86, 0.3, 0.2], spin: 0.014, shot: { x: 0.75, y: 0.5, r: 0.36 }, shotM: { x: 0.7, y: 0.27, r: 0.33 } },
  xenohold: { kind: 5, air: 0.02, haze: 0.8, glow: 1.1, points: [8, 2800], light: [-0.7, 0.52, 0.12], spin: 0.02, shot: { x: 0.755, y: 0.5, r: 0.42 } },
  marchcraft: { kind: 6, air: 0.034, haze: 0.75, light: [-0.62, 0.55, 0.55], spin: 0.03, tilt: 0.38, shot: { x: 0.755, y: 0.51, r: 0.41 } },
  hellswarm: { kind: 7, air: 0.024, haze: 1, glow: 1.0, points: [1, 16000], light: [-0.8, 0.4, -0.1], spin: 0.03, shot: { x: 0.74, y: 0.5, r: 0.31 }, shotM: { x: 0.66, y: 0.27, r: 0.28 } },
  'sunarc-weather': { kind: 8, haze: 0, glow: 1.0, points: [6, 3000], light: [0, 0, 1], spin: 0.02, shot: { x: 0.76, y: 0.5, r: 0.33 }, shotM: { x: 0.7, y: 0.26, r: 0.3 } },
  fictionforge: { kind: 9, air: 0.014, haze: 0.8, points: [4, 5000], light: [-0.72, 0.42, 0.42], ring: [1.32, 2.3, 0, 1], ringN: [0.36, 0.88, 0.27], tilt: -0.38, spin: 0.03, shot: { x: 0.735, y: 0.46, r: 0.285 }, shotM: { x: 0.62, y: 0.27, r: 0.24 } },
  'world-manager': { kind: 0, air: 0.015, haze: 1.1, cloud: 0.95, glow: 2.2, points: [3, 26 * 60], light: [-0.8, 0.38, 0.3], spin: 0.012, phase: 1.1, shot: { x: 0.76, y: 0.52, r: 0.46 } },
  ghostpip: { kind: 10, air: 0.03, haze: 1, points: [4, 2600], light: [-0.6, 0.5, 0.2], ring: [1.5, 1.95, 0, 0.55], ringN: [-0.34, 0.86, 0.36], tilt: 0.34, spin: 0.025, shot: { x: 0.74, y: 0.5, r: 0.31 }, shotM: { x: 0.64, y: 0.27, r: 0.26 } },
  '~star': { kind: 8, haze: 0, glow: 1.3, light: [0, 0, 1] },
  '~dawn': { kind: 3, air: 0.0055, haze: 1.0, cloud: 0.6, glow: 2.9, spin: 0.004, tilt: 1.42, phase: 6.2 },
  '~hole': { kind: 20, haze: 0 },
};
const BY_TYPE = { 1: 0, 3: 9, 4: 10, 5: 7, 6: 8, 7: 5, 8: 4 };

export function lookFor(id, render) {
  const own = LOOKS[id] || { kind: BY_TYPE[render && render.type] ?? 0, points: null };
  return { ...BASE, light: (render && render.light) || [-0.6, 0.4, 0.55], ring: [0, 0, 0, 0], ringN: [0, 1, 0.3], ...own };
}
