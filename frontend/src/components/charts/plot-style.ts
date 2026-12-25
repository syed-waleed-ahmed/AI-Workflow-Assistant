import type { Chart, ChartSeries } from "@/lib/api/types";
import type { ChartPoint } from "./chart-model";

/** What every plot is given: the chart, its points and the pixels it may fill. */
export interface PlotProps {
  chart: Chart;
  data: ChartPoint[];
  width: number;
  height: number;
}

/** One measure of a chart with the colour it is drawn in. */
export interface Series {
  item: ChartSeries;
  color: string;
}

export const AXIS_TICK = { fill: "var(--chart-axis)", fontSize: 12 } as const;
export const MARGIN = { top: 8, right: 12, bottom: 4, left: 4 } as const;
export const Y_AXIS_WIDTH = 52;
