import { CartesianGrid, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, isNumeric } from "@/lib/format";
import { ChartTooltip } from "./chart-tooltip";
import { AXIS_TICK, MARGIN, Y_AXIS_WIDTH, type PlotProps } from "./plot-style";

const AXIS = {
  type: "number",
  tick: AXIS_TICK,
  tickLine: false,
  domain: ["auto", "auto"] as [string, string],
  tickFormatter: (value: unknown) => (isNumeric(value) ? formatCompact(value) : String(value)),
} as const;

export function ScatterPlot({ chart, data, width, height }: PlotProps) {
  const xKey = chart.x_key;
  const yKey = chart.y_label ?? "";
  return (
    <ScatterChart width={width} height={height} margin={MARGIN} accessibilityLayer={false}>
      <CartesianGrid stroke="var(--chart-grid)" />
      <XAxis
        {...AXIS}
        dataKey={xKey}
        name={chart.x_label || xKey}
        axisLine={{ stroke: "var(--chart-grid)" }}
      />
      <YAxis {...AXIS} dataKey={yKey} name={yKey} axisLine={false} width={Y_AXIS_WIDTH} />
      <Tooltip
        cursor={{ stroke: "var(--chart-axis)", strokeDasharray: "3 3" }}
        content={(props) => (
          <ChartTooltip active={props.active} payload={props.payload} chartWidth={width} />
        )}
      />
      <Scatter data={data} fill="var(--chart-1)" fillOpacity={0.7} isAnimationActive={false} />
    </ScatterChart>
  );
}
