import { Cell, Pie, PieChart, Tooltip } from "recharts";
import { seriesColor } from "./chart-model";
import { ChartTooltip } from "./chart-tooltip";
import type { PlotProps } from "./plot-style";

export function PiePlot({ chart, data, width, height }: PlotProps) {
  const valueKey = chart.series?.[0]?.key ?? "value";
  const valueLabel = chart.series?.[0]?.label ?? valueKey;
  const radius = Math.max(40, Math.min(width, height) / 2 - 12);
  return (
    <PieChart width={width} height={height} accessibilityLayer={false}>
      <Pie
        data={data}
        dataKey={valueKey}
        nameKey={chart.x_key}
        innerRadius={0}
        outerRadius={radius}
        stroke="var(--card)"
        strokeWidth={2}
        isAnimationActive={false}
      >
        {data.map((point, index) => (
          <Cell key={`${String(point[chart.x_key])}-${index}`} fill={seriesColor(index)} />
        ))}
      </Pie>
      <Tooltip
        content={(props) => (
          <ChartTooltip
            active={props.active}
            payload={props.payload}
            label={valueLabel}
            chartWidth={width}
          />
        )}
      />
    </PieChart>
  );
}
