import { expect, it } from "vitest";
import { hopperMark } from "./prism";

function sample(time: number, size = 256, sending = false, illustration = true) {
  let margin = Infinity;
  const faces: number[][] = [];
  const dots: [number, number, number, string][] = [];
  const visit = (x: number, y: number, r = 0) => {
    margin = Math.min(margin, x - r, y - r, size - x - r, size - y - r);
  };
  hopperMark(size, time, sending ? "sending" : "sleeping", false, {
    dot(x, y, d, color) {
      visit(x, y, d / 2);
      dots.push([x, y, d, color]);
    },
    face(points) {
      for (let i = 0; i < points.length; i += 2) visit(points[i], points[i + 1]);
      faces.push(points);
    },
  }, illustration);
  return { margin, faces, dots };
}

it("keeps the prism, satellites and filtered cube inside the icon", () => {
  for (const size of [16, 22, 30, 36, 40, 52, 128, 512]) {
    let margin = Infinity;
    for (let i = 0; i < 100; i++) margin = Math.min(margin, sample(i * .057, size, true).margin);
    expect(margin).toBeGreaterThanOrEqual(0);
  }
});

it("keeps both sides of the inlet and spout mirrored around the centre", () => {
  for (const size of [16, 32, 52, 512]) {
    // Check the rim while the satellite trail is clear of the opening.
    for (const time of [0, 1, 3.6, 4.5]) {
      const base = sample(time, size).dots.filter(([, y]) => y > size * .5);
      const keys = (mirror: boolean) => base.map(([x, y, d, color]) =>
        [(mirror ? size - x : x).toFixed(4), y, d, color].join(",")).sort();
      expect(base.length).toBeGreaterThan(0);
      expect(keys(false)).toEqual(keys(true));
    }
  }
});

it("takes one cube out of orbit, filters it and replenishes the orbit", () => {
  const cubes = (t: number) => sample(t, 100).faces.filter((_, i) => i % 3 === 0);
  expect(cubes(0)).toHaveLength(3);
  expect(cubes(2.15).some((face) => Math.abs(face[0] - 50) < 3 && face[1] > 53)).toBe(true);
  expect(cubes(2.7)).toHaveLength(2);
  expect(cubes(3.4).some((face) => Math.abs(face[0] - 50) < 2 && face[1] > 91)).toBe(true);
  expect(cubes(4.5)).toHaveLength(3);
  expect(sample(5.6)).toEqual(sample(0));
});

it("only draws the centred hopper on app icons, even at tray size", () => {
  for (const size of [16, 24, 32, 52, 128, 512]) {
    const icon = sample(0, size, false, false);
    expect(icon.margin).toBeGreaterThan(0);
    expect(icon.faces).toHaveLength(0);
    expect(icon).toEqual(sample(2.5, size, false, false));
    const xs = icon.dots.map(([x]) => x);
    expect(Math.min(...xs) + Math.max(...xs)).toBeCloseTo(size);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(size * .8);
  }
});
