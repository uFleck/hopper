import { useCallback } from "react";
import type { MascotKind } from "../store/state";
import { useCanvas } from "./useCanvas";
import { paintHopper } from "./prism";

export function HopperMark({ size, state = "sleeping", illustration = false }: { size: number; state?: MascotKind; illustration?: boolean }) {
  const draw = useCallback((ctx: CanvasRenderingContext2D, time: number, light: boolean) => {
    paintHopper(ctx, size, time, state, light && !illustration, illustration);
  }, [size, state, illustration]);
  const ref = useCanvas(size, illustration, draw);
  return <canvas ref={ref} aria-hidden="true" style={{ display: "block", width: size, height: size, flex: "none" }} />;
}
