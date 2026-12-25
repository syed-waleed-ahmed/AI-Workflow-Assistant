import { Bar, BarChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, isNumeric } from "@/lib/format";
import { truncateLabel } from "./chart-model";
import { ChartTooltip } from "./chart-tooltip";
import { AXIS_TICK, MARGIN, Y_AXIS_WIDTH, type PlotProps, type Series } from "./plot-style";

interface CartesianPlotProps extends PlotProps {
  series: readonly Series[];
}

/** Bars, lines and histograms: one category axis, one value axis. */
export function CartesianPlot({ chart, data, series, width, height }: CartesianPlotProps) {
  const dense = data.length > 12;
  // Category labels are shortened to the room each one has; the tooltip shows them in full.
  const labelChars = Math.max(3, Math.floor((width - 72) / Math.max(1, data.length) / 6.5));
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
      <XAxis
        dataKey={chart.x_key}
        tick={AXIS_TICK}
        tickLine={false}
        axisLine={{ stroke: "var(--chart-grid)" }}
        tickFormatter={(value: unknown) => truncateLabel(value, dense ? 14 : labelChars)}
        minTickGap={dense ? 16 : 4}
        interval={dense ? "preserveStartEnd" : 0}
      />
      <YAxis
        tick={AXIS_TICK}
        tickLine={false}
        axisLine={false}
        width={Y_AXIS_WIDTH}
        tickFormatter={(value: unknown) =>
          isNumeric(value) ? formatCompact(value) : String(value)
        }
      />
      <Tooltip
        cursor={
          chart.type === "line"
            ? { stroke: "var(--chart-axis)", strokeDasharray: "3 3" }
            : { fill: "var(--muted)" }
        }
        content={(props) => (
          <ChartTooltip
            active={props.active}
            payload={props.payload}
            label={props.label}
            chartWidth={width}
          />
        )}
      />
    </>
  );

  if (chart.type === "line") {
    return (
      <LineChart
        width={width}
        height={height}
        data={data}
        margin={MARGIN}
        accessibilityLayer={false}
      >
        {axes}
        {series.map(({ item, color }) => (
          <Line
            key={item.key}
            type="linear"
            dataKey={item.key}
            name={item.label}
            stroke={color}
            strokeWidth={2}
            dot={data.length <= 24 ? { r: 2.5, fill: color, strokeWidth: 0 } : false}
            activeDot={{ r: 4 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    );
  }

  const histogram = chart.type === "histogram";
  return (
    <BarChart
      width={width}
      height={height}
      data={data}
      margin={MARGIN}
      barCategoryGap={histogram ? 1 : "20%"}
      barGap={2}
      accessibilityLayer={false}
    >
      {axes}
      {series.map(({ item, color }) => (
        <Bar
          key={item.key}
          dataKey={item.key}
          name={item.label}
          fill={color}
          radius={histogram ? [2, 2, 0, 0] : [4, 4, 0, 0]}
          maxBarSize={histogram ? undefined : 48}
          isAnimationActive={false}
        />
      ))}
    </BarChart>
  );
}
