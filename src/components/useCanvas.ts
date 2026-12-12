import { useEffect, useRef } from "react";

export function useCanvas(size: number, animate: boolean, draw: (ctx: CanvasRenderingContext2D, seconds: number, light: boolean) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let visible = false;
    const start = performance.now();
    const paint = (now: number) => {
      const pixels = Math.round(size * Math.max(2, window.devicePixelRatio));
      if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
      const ratio = pixels / size;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, size, size);
      const light = document.documentElement.dataset.theme === "light";
      draw(ctx, motion.matches ? 0 : (now - start) / 1000, light);
      if (animate && visible && !motion.matches && !document.hidden) frame = requestAnimationFrame(paint);
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      paint(performance.now());
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    observer.observe(canvas);
    const theme = new MutationObserver(refresh);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    motion.addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      observer.disconnect();
      theme.disconnect();
      motion.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
      cancelAnimationFrame(frame);
    };
  }, [size, animate, draw]);
  return ref;
}
