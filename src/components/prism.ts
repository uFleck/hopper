import type { MascotKind } from "../store/state";

type Ink = {
  dot: (x: number, y: number, diameter: number, color: string) => void;
  face: (points: number[], color: string) => void;
};

/** Orthographic projection in a 100-unit square, shared by Canvas and the native icons. */
export function hopperMark(size: number, seconds: number, state: MascotKind, light: boolean, ink: Ink, illustration = false) {
  const small = size <= 52;
  const tiny = size <= 24;
  const palette = light
    ? ["#b092d7", "#946bc7", "#7045be", "#59249d", "#341061"]
    : ["#604593", "#9163d7", "#bd90f6", "#e0bdff", "#fff2ff"];
  const accent = state === "error" ? (light ? "#b81242" : "#ff7399")
    : state === "approval" ? (light ? "#975006" : "#ffc46f") : palette[3];
  const glow = light ? "#6d16b4" : "#ffd3fa";
  const tau = 2 * Math.PI;
  const unit = size / 100;
  const cycle = 5.6;
  const speed = state === "sending" ? 2.2 : state === "agent" ? 1.45 : 1;
  const t = illustration ? seconds * speed % cycle : 0;
  const phase = tau * t / cycle;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
  function dot(x: number, y: number, d: number, color: string) {
    if (illustration) ink.dot((50 + x) * unit, y * unit, d * unit, color);
    else ink.dot((50 + x * 1.14) * unit, (50 + (y - 70.5) * 1.48) * unit, d * 1.23 * unit, color);
  }

  // Project the top and the two visible sides of a solid satellite.
  function satellite(x: number, y: number, width: number, spin: number) {
    if (width < .04) return;
    const angle = Math.PI / 4 + .33 * Math.sin(spin);
    const dx = width * Math.cos(angle), dz = width * Math.sin(angle);
    const h = width * .89;
    const a = (dx + dz) / 2, b = (dx - dz) / 2;
    const left = [-a, -.43 * b], far = [b, -.43 * a], right = [a, .43 * b], near = [-b, .43 * a];
    const down = ([u, v]: number[]) => [u, v + h];
    const face = (color: string, ...points: number[][]) => {
      ink.face(points.flatMap(([u, v]) => [(50 + x + u) * unit, (y - h / 2 + v) * unit]), color);
    };
    face(palette[2], left, near, down(near), down(left));
    face(palette[1], near, right, down(right), down(near));
    face(palette[4], left, far, right, near);
  }

  // One orbit advances by two thirds of a turn per cycle. The three positions
  // match across the seam, but a different satellite reaches the inlet each time.
  const center = 24.5 + 1.1 * Math.sin(phase);
  function path(i: number, at: number) {
    const a = tau * (i + 2 * at / cycle) / 3;
    const pull = i === 0 ? smooth((at - 1) / 1.35) : 0;
    const x = 41 * Math.cos(a) * (1 - pull);
    const y = center + (10 * Math.sin(a) + 5 * Math.cos(a)) * (1 - pull);
    return { x, y: y + (58 - center) * pull, front: Math.sin(a) >= 0 || pull > 0 };
  }
  function orbit(front: boolean) {
    for (let i = 0; i < 3; i++) {
      const slot = i === 0 && t > 3.5 ? 3 : i;
      const pos = path(slot, t);
      if (pos.front !== front) continue;
      const shrink = slot === 0 ? 1 - smooth((t - 1.63) / .72) : 1;
      const grow = i === 0 && t > 3.5 ? smooth((t - 3.5) / .62) : 1;
      if (!tiny) {
        const steps = small ? 9 : 36;
        for (let j = steps; j > 0; j--) {
          const age = j / steps;
          const trail = path(slot, t - age * 1.15);
          const gain = slot === 0 ? 1 - smooth((t - 1.63 - age * 1.15) / .72) : 1;
          if (age >= grow || gain === 0) continue;
          dot(trail.x, trail.y, (small ? 2.9 : 1.12) * (1 - age / grow) * gain, age < .32 ? accent : palette[1]);
        }
      }
      satellite(pos.x, pos.y, (tiny ? 9 : small ? 7.7 : 6.6) * shrink * grow, phase * 2);
    }
  }

  if (illustration) {
    orbit(false);
    const rotation = Math.PI / 4 + phase / 2;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    const tilt = .45 + .085 * Math.sin(phase);
    const up = Math.sin(tilt), forward = Math.cos(tilt);
    const half = tiny ? 10.5 : small ? 12 : 12.8;
    const count = tiny ? 4 : small ? 6 : size < 110 ? 8 : size < 220 ? 11 : 15;
    const last = count - 1;
    const diameter = 2 * half / last * (tiny ? .94 : small ? .78 : .53);
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) {
        for (let k = 0; k < count; k++) {
          const edges = Number(i === 0 || i === last) + Number(j === 0 || j === last) + Number(k === 0 || k === last);
          if (!edges) continue;
          const x = (2 * i / last - 1) * half, y = (2 * j / last - 1) * half, z = (2 * k / last - 1) * half;
          const depth = x * sin + z * cos;
          const near = depth * forward + y * up > 0;
          if (small && !near && edges === 1) continue;
          const color = edges > 1 ? (near ? palette[4] : palette[2]) : near ? palette[2] : palette[0];
          dot(x * cos - z * sin, center + y * forward - depth * up, diameter * (edges > 1 ? 1.24 : 1), color);
        }
      }
    }
  }
  const layers = [[56, 66, 37], [66, 73, 27], [73, 78, 18], [78, 85, 9]];
  const pitch = !illustration ? (tiny ? 8 : small ? 5.1 : size < 110 ? 3.9 : 2.65) : tiny ? 7 : small ? 4.7 : size < 100 ? 3.2 : size < 220 ? 2.45 : 1.85;
  const slope = .22 + .018 * Math.sin(phase);
  const scan = (t - 2.08) / 1.08;
  // Draw the incoming satellite between the back and front walls of the mouth.
  for (const [top, bottom, radius] of layers) {
    const columns = Math.max(2, Math.round(radius / pitch));
    const rows = Math.max(1, Math.round((bottom - top) / pitch));
    const diameter = pitch * (illustration ? (small ? .84 : .59) : tiny ? 1 : small ? .88 : .74);
    if (top === 56) {
      for (let i = -columns; i <= columns; i++) {
        const x = radius * i / columns;
        const z = (radius - Math.abs(x)) * slope;
        for (let j = 0; j <= rows; j++) {
          const offset = j * (bottom - top) / rows;
          const d = diameter * (j === 0 ? 1.15 : 1);
          if (z * 2 > offset + d) dot(x, top + offset - z, d * .91, j === 0 ? accent : palette[0]);
        }
      }
      if (illustration) orbit(true);
    }
    // Start below the previous tier's shared edge to avoid gaps or doubled rows.
    for (let row = top === 56 ? 0 : 1; row <= rows; row++) {
      const y = top + row * (bottom - top) / rows + (37 - radius) * slope;
      const hit = clamp(1 - Math.abs(y - 56 - 35 * scan) / 6);
      for (let i = -columns; i <= columns; i++) {
        const x = radius * i / columns;
        const z = (radius - Math.abs(x)) * slope;
        const edge = row === 0 || row === rows || Math.abs(i) === columns;
        const d = diameter * (edge ? 1.15 : 1);
        const color = row === 0 ? accent : row === rows ? palette[3] : edge ? palette[2] : palette[1];
        dot(x, y + z, d * (1 + hit * .54), hit > .62 ? palette[4] : hit > .1 ? glow : color);
      }
    }
  }
  if (scan >= 0 && scan <= 1) {
    dot(0, 56 + 35 * scan, small ? 5 : 3, palette[4]);
  }
  if (t > 3.16 && t < 3.76) {
    const out = (t - 3.16) / .6;
    satellite(0, 93 + 6 * out, 4 * (1 - out), phase * 3);
  }
}

export function paintHopper(ctx: CanvasRenderingContext2D, size: number, time: number, state: MascotKind, light: boolean, illustration = false) {
  hopperMark(size, time, state, light, {
    dot(x, y, diameter, color) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, diameter / 2, 0, 2 * Math.PI);
      ctx.fill();
    },
    face(points, color) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      ctx.closePath();
      ctx.fill();
    },
  }, illustration);
}
