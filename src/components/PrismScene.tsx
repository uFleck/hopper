import { memo, useState, type CSSProperties } from "react";
import { HopperMark } from "./HopperMark";
import "../styles/prism.css";

// A fixed seed keeps the ore and terraces still across selections and resizes.
function cavern() {
  let seed = 361;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const stone = ["#120f1b", "#201a33", "#302745", "#42345e", "#554277"];
  const blocks = [];
  for (const step of [7, 10, 13]) {
    for (let x = 0; x < 260; x += step) {
      const edge = Math.max(0, (Math.abs(x + step / 2 - 130) - 36 - step * 2) / (94 - step * 2));
      for (const floor of [true, false]) {
        const height = edge * (floor ? 40 : 18) * (1 + random()) + random() * 8 - (step - 7);
        for (let depth = 0; depth < height; depth += step) {
          const y = floor ? 100 - depth - step : depth;
          const tone = random() > .5 ? 1 : 2;
          const ore = edge > .14 && random() > .78;
          blocks.push(
            <g key={blocks.length} transform={`translate(${x} ${y})`} opacity={step === 7 ? .52 : .94}>
              <rect width={step} height={step} fill={stone[tone]} />
              <rect width={step} height="1" fill={stone[tone + 1]} />
              <rect x={step - 1} width="1" height={step} fill={stone[tone - 1]} />
              {Array.from({ length: 6 }, (_, j) => (
                <g key={j} transform={`translate(${Math.floor(random() * (step - 3))} ${Math.floor(random() * (step - 2))})`}>
                  <rect width="3" height={ore ? 2 : 1} fill={ore ? "#9065da" : stone[tone + (j % 2 ? -1 : 1)]} />
                  {ore && <rect width="2" height="1" fill="#e8c6ff" />}
                </g>
              ))}
            </g>,
          );
        }
      }
    }
  }
  return blocks;
}

const rocks = cavern();
export const PrismScene = memo(function PrismScene() {
  const [burst, setBurst] = useState(0);
  return (
    <div className="prism-scene" aria-hidden="true" onClick={() => setBurst((n) => n + 1)}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--drift", `${((e.clientX - box.left) / box.width - .5) * 16}px`);
      }}
      onPointerLeave={(e) => e.currentTarget.style.removeProperty("--drift")}>
      <svg viewBox="0 0 260 100" preserveAspectRatio="none" shapeRendering="crispEdges">{rocks}</svg>
      <i className="lantern" /><i className="lantern" />
      {Array.from({ length: 34 }, (_, i) => <i className="ember" key={i} style={{
        left: `${(i * 73) % 98}%`, top: `${(i * 43) % 99}%`, animationDelay: `-${i * .53}s`,
      }} />)}
      <div className="prism-center"><HopperMark size={260} illustration /></div>
      {burst > 0 && <div className="prism-burst" key={burst}>
        {Array.from({ length: 20 }, (_, i) => <i key={i} style={{ "--a": `${i * 18}deg`, "--d": `${55 + i % 4 * 22}px` } as CSSProperties} />)}
      </div>}
    </div>
  );
});
