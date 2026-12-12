import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ResponseArt } from "./ResponseArt";

const settings = vi.hoisted(() => ({ showMascot: true }));
vi.mock("../store", () => ({
  useStore: (select: (state: { settings: typeof settings }) => boolean) => select({ settings }),
}));

beforeEach(() => { settings.showMascot = true; });

it("gives each HTTP status a distinct arrangement of dots, including uncommon codes", () => {
  const drawings = new Set<string>();
  for (let status = 100; status < 600; status++) {
    const svg = renderToStaticMarkup(<ResponseArt status={status} />);
    // Compare just the painted primitives, excluding the status metadata.
    drawings.add(svg.slice(svg.indexOf("<g")));
  }
  expect(drawings.size).toBe(500);
});

it("uses the assembly canvas in flight and separate symbols for failures and cancellations", () => {
  expect(renderToStaticMarkup(<ResponseArt status="sending" />)).toContain("<canvas");
  const failure = renderToStaticMarkup(<ResponseArt status={0} />);
  const cancelled = renderToStaticMarkup(<ResponseArt status={-1} />);
  expect(failure).toContain("status-glyph");
  expect(failure.split("status-glyph")[1]).not.toEqual(cancelled.split("status-glyph")[1]);
});

it("hides the sending and response illustrations when disabled", () => {
  settings.showMascot = false;
  expect(renderToStaticMarkup(<ResponseArt status="sending" />)).toBe("");
  expect(renderToStaticMarkup(<ResponseArt status={200} />)).toBe("");
});
