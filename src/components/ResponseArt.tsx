import { memo, useCallback } from "react";
import { useStore } from "../store";
import { useCanvas } from "./useCanvas";

const clamp = (x: number) => Math.max(0, Math.min(1, x));

// A stack of isometric blocks. Each diagonal arrives just after the one below it.
function buildCube(ctx: CanvasRenderingContext2D, seconds: number, light: boolean) {
  const t = seconds % 2.9;
  const shade = light ? ["#9367d8", "#683ab7", "#452987"] : ["#dcc7ff", "#a479ee", "#7440c4"];
  ctx.translate(120, 133);
  for (let i = 0; i < 84; i++) {
    const a = i * Math.PI / 42 + t * 1.4;
    ctx.fillStyle = shade[i % 3];
    ctx.globalAlpha = .45 + .35 * Math.sin(i * .6 - t * 4);
    ctx.beginPath();
    ctx.arc(107 * Math.sin(a), 48 * Math.cos(a) + 25, i % 7 ? 1 : 2, 0, Math.PI * 2);
    ctx.fill();
  }
  const face = (color: string, x: number, y: number, dx: number, dy: number, ex: number, ey: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.lineTo(x + dx + ex, y + dy + ey);
    ctx.lineTo(x + ex, y + ey);
    ctx.fill();
  };
  for (let z = 0; z < 4; z++) for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const order = z * 16 + (i + j) * 2 + i * .45;
    const progress = clamp((t - order * .024) / .48);
    const lift = clamp((t - 2.35 - (3 - z) * .06) / .35);
    ctx.globalAlpha = clamp(progress * 4) * (1 - lift);
    if (!ctx.globalAlpha) continue;
    const x = (i - j) * 21;
    const y = (i + j) * 10 - z * 22 - 8 - 120 * (1 - progress) ** 3 - 52 * lift ** 2;
    face(shade[1], x - 20, y, 20, 10, 0, 20);
    face(shade[2], x, y + 10, 20, -10, 0, 20);
    face(progress < .95 ? "#fff3c4" : shade[0], x, y - 10, 20, 10, -20, 10);
    if (progress < 1) {
      ctx.fillStyle = shade[0];
      for (let n = 1; n < 9; n++) ctx.fillRect(x, y - 10 - n * 5, 1.6, 1.6);
    }
  }
}

const Assembly = memo(function Assembly() {
  const draw = useCallback((ctx: CanvasRenderingContext2D, time: number, light: boolean) => {
    // Start with a partial base, including for very fast responses and reduced motion.
    buildCube(ctx, time + .67, light);
  }, []);
  const ref = useCanvas(240, true, draw);
  return <canvas className="cube-build" ref={ref} aria-hidden="true" />;
});

// The orbit is a dial: each HTTP code lights a different set of satellites.
function glyph(code: number) {
  if (code === 0) return "M8 4 3 11h5l-1 6 6-8H9l2-5";
  if (code < 100) return "M4 4 14 14M14 4 4 14";
  if (code < 200) return "M3 9H6L8 5 11 13 13 9H16";
  if (code === 201) return "M9 3V15M3 9H15";
  if (code === 202) return "M4 3H14L5 15H14L4 3";
  if (code === 204) return "M4 9H14";
  if (code < 300) return "M3 9 7 13 15 5";
  if (code === 304) return "M4 10A5 5 0 1 0 9 4H5M8 1 5 4 8 7";
  if (code < 400) return "M3 14V10Q3 6 7 6H15M11 2 15 6 11 10";
  if (code === 401 || code === 403) return "M5 8V6A4 4 0 0 1 13 6V8M4 8H14V15H4Z";
  if (code === 404) return "M5 6C5 1 14 1 13 6Q13 8 9 10V11M9 15v.1";
  if (code === 429) return "M3 13A7 7 0 1 1 15 13M9 11 13 6";
  if (code < 500) return "M9 3V10M9 14v.1";
  return "M5 3 12 15M13 3 6 15";
}

export const ResponseArt = memo(function ResponseArt({ status }: { status: number | "sending" }) {
  const show = useStore((s) => s.settings?.showMascot ?? true);
  if (!show) return null;
  if (status === "sending") return <Assembly />;
  const family = Math.floor(status / 100);
  const color = status === 0 || status >= 500 ? "--s5" : status < 200 ? "--accent" : status < 300 ? "--s2" : status < 400 ? "--s3" : "--s4";
  return (
    <svg className="response-art" data-code={status} data-family={family} viewBox="-20 -17 58 54" aria-hidden="true"
      style={{ color: `var(${color})` }}>
      <g className="status-base" fill="currentColor">
        {Array.from({ length: 3 }, (_, i) => (
          <g key={i} transform={`translate(0 ${i * 3})`} opacity={.78 - i * .24}>
            <path d="M-9 21 9 13 27 21 9 29Z" fillOpacity=".24" />
            <path d="M-9 21 9 29 27 21" stroke="currentColor" strokeWidth="1.6" strokeDasharray=".15 3" strokeLinecap="round" fill="none" />
          </g>
        ))}
      </g>
      <g className="status-sparks" fill="currentColor">
        {Array.from({ length: 10 }, (_, i) => {
          const x = (i % 2 ? 1 : -1) * (18 + (status + i * 5) % 9);
          return <rect key={i} x={9 + x} y={-9 + (status * (i + 3) + i * 17) % 29} width={i % 3 ? 1.5 : 3} height={i % 3 ? 1.5 : 3}
            style={{ animationDelay: `-${i * .38}s` }} />;
        })}
      </g>
      <g className="status-core">
        <g className="status-ring" fill="currentColor">
          {Array.from({ length: 30 }, (_, i) => {
            const lit = i % 3 === 0 && (status & (1 << (i / 3))) !== 0;
            return <circle key={i} transform={`rotate(${i * 12} 9 9)`} cx="9" cy="-5" r={lit ? 1.55 : .9} opacity={lit ? 1 : .42} />;
          })}
        </g>
        <path className="status-glyph" d={glyph(status)} stroke="currentColor" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
});
