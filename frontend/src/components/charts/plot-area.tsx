import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Chart } from "@/lib/api/types";
import { describeChart } from "./chart-model";

/**
 * Measures the available width so charts can be given explicit pixel sizes. Nothing is drawn
 * until the browser has measured.
 */
function useChartWidth(): [RefObject<HTMLDivElement | null>, number | null] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

/** The space a plot is drawn in, described for assistive technology. */
export function PlotArea({
  chart,
  height,
  children,
}: {
  chart: Chart;
  height: number;
  children: (size: { width: number; height: number }) => ReactNode;
}) {
  const [ref, width] = useChartWidth();
  return (
    <div
      ref={ref}
      role="img"
      aria-label={describeChart(chart)}
      className="w-full overflow-hidden"
      style={{ height }}
    >
      {width === null ? null : children({ width, height })}
    </div>
  );
}
