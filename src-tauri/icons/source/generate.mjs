// Run pnpm icons from the project root. Only the desktop bundle is shipped.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hopperMark } from "../../../src/components/prism.ts";

const icons = join(import.meta.dirname, "..");
const temp = mkdtempSync(join(tmpdir(), "hopper-icons-"));
const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));

function render(source, ...sizes) {
  const args = sizes.flatMap((size) => ["-p", String(size)]);
  execFileSync(process.execPath, [cli, "icon", source, "-o", temp, ...args], { windowsHide: true, stdio: "pipe" });
}

function artwork(size) {
  const paths = [];
  hopperMark(size, 0, "sleeping", false, {
    dot(x, y, d, color) {
      paths.push(`<circle cx="${x.toFixed(3)}" cy="${y.toFixed(3)}" r="${(d / 2).toFixed(3)}" fill="${color}"/>`);
    },
    face() { throw new Error("The native mark must only contain the dot mesh."); },
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">`,
    `<radialGradient id="tile"><stop stop-color="#30204b"/><stop offset="1" stop-color="#141125"/></radialGradient>`,
    `<rect width="${size}" height="${size}" rx="${size * .22}" fill="url(#tile)"/>`,
    ...paths,
    "</svg>\n",
  ].join("\n");
}

// Give Explorer a purpose-drawn small mark instead of downsampling the dense mesh.
function windowsIcon(sizes) {
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const images = sizes.map((size, i) => {
    const data = readFileSync(join(temp, `${size}x${size}.png`));
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = size % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
    return data;
  });
  writeFileSync(join(icons, "icon.ico"), Buffer.concat([header, ...images]));
}

try {
  const source = join(import.meta.dirname, "hopper.svg");
  const tray = join(import.meta.dirname, "hopper-tray.svg");
  writeFileSync(source, artwork(512));
  writeFileSync(tray, artwork(16));
  render(source);
  render(tray, 16, 24);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const assets = new Map([
    [16, "tray.png"], [32, "32x32.png"], [50, "StoreLogo.png"], [64, "64x64.png"],
    [128, "128x128.png"], [256, "128x128@2x.png"],
  ]);
  for (const size of [30, 44, 71, 89, 107, 142, 150, 284, 310]) assets.set(size, `Square${size}x${size}Logo.png`);
  for (const size of [48, ...assets.keys()]) {
    if (size === 16) continue;
    const svg = join(temp, "size.svg");
    writeFileSync(svg, artwork(size));
    render(svg, size);
  }
  for (const [size, name] of assets) copyFileSync(join(temp, `${size}x${size}.png`), join(icons, name));
  for (const name of ["icon.icns", "icon.png"]) copyFileSync(join(temp, name), join(icons, name));
  windowsIcon(sizes);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
