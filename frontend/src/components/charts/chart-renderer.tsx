"use client";

import type { ReactNode } from "react";
import type { Chart } from "@/lib/api/types";
import { CartesianPlot } from "./cartesian-plot";
import { describeChart, seriesColor, shouldFacet, type ChartPoint } from "./chart-model";
import { Heatmap } from "./heatmap";
import { PiePlot } from "./pie-plot";
import { PlotArea } from "./plot-area";
import type { Series } from "./plot-style";
import { ScatterPlot } from "./scatter-plot";

interface LegendItem {
  label: string;
  color: string;
}

function Swatch({ color }: { color: string }) {
  return (
    <span aria-hidden="true" className="size-2.5 rounded-[2px]" style={{ background: color }} />
  );
}

function Legend({ items }: { items: readonly LegendItem[] }) {
  if (items.length < 2) return null;
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
      aria-label="Legend"
    >
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <Swatch color={item.color} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

function AxisCaption({ chart }: { chart: Chart }) {
  const parts = [
    chart.x_label ? `x: ${chart.x_label}` : null,
    chart.y_label ? `y: ${chart.y_label}` : null,
  ];
  const text = parts.filter(Boolean).join(", ");
  return text ? <p className="text-xs text-muted-foreground">{text}</p> : null;
}

/** One panel per series, for measures whose scales are too far apart to share an axis. */
function Facets({ chart, data, series }: { chart: Chart; data: ChartPoint[]; series: Series[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2" data-faceted="true">
      {series.map((entry) => {
        const panel: Chart = {
          ...chart,
          title: `${chart.title} — ${entry.item.label}`,
          series: [entry.item],
        };
        return (
          <div key={entry.item.key} className="min-w-0 space-y-1">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Swatch color={entry.color} />
              {entry.item.label}
            </p>
            <PlotArea chart={panel} height={200}>
              {(size) => <CartesianPlot chart={panel} data={data} series={[entry]} {...size} />}
            </PlotArea>
          </div>
        );
      })}
    </div>
  );
}

/** The plot for the type of the chart. */
function ChartBody({
  chart,
  data,
  series,
}: {
  chart: Chart;
  data: ChartPoint[];
  series: Series[];
}) {
  if (data.length === 0) {
    return (
      <p className="flex h-32 items-center justify-center rounded-md bg-muted text-sm text-muted-foreground">
        This chart has no data points.
      </p>
    );
  }
  if (chart.type === "heatmap") {
    return (
      <div role="img" aria-label={describeChart(chart)}>
        <Heatmap chart={chart} />
      </div>
    );
  }
  if (chart.type === "scatter") {
    return (
      <PlotArea chart={chart} height={300}>
        {(size) => <ScatterPlot chart={chart} data={data} {...size} />}
      </PlotArea>
    );
  }
  if (chart.type === "pie") {
    return (
      <PlotArea chart={chart} height={260}>
        {(size) => <PiePlot chart={chart} data={data} {...size} />}
      </PlotArea>
    );
  }
  if (shouldFacet(chart)) return <Facets chart={chart} data={data} series={series} />;
  return (
    <PlotArea chart={chart} height={280}>
      {(size) => <CartesianPlot chart={chart} data={data} series={series} {...size} />}
    </PlotArea>
  );
}

/** What the colours stand for. Facets and heatmaps carry their own labels. */
function legendItems(chart: Chart, data: ChartPoint[], series: Series[]): LegendItem[] {
  if (data.length === 0 || chart.type === "heatmap" || chart.type === "scatter") return [];
  if (chart.type === "pie") {
    return data.map((point, index) => ({
      label: String(point[chart.x_key] ?? ""),
      color: seriesColor(index),
    }));
  }
  if (shouldFacet(chart)) return [];
  return series.map(({ item, color }) => ({ label: item.label, color }));
}

interface ChartRendererProps {
  chart: Chart;
  /** Rendered next to the title, e.g. a link to the evidence the chart was built from. */
  source?: ReactNode;
}

/**
 * Draws a chart exactly as the API specified it. Values are never altered here; the only
 * decisions made are presentational (formatting, colours, and splitting measures of very
 * different scale into separate panels).
 */
export function ChartRenderer({ chart, source }: ChartRendererProps) {
  const data = (chart.data ?? []) as ChartPoint[];
  const series = (chart.series ?? []).map((item, index) => ({ item, color: seriesColor(index) }));

  return (
    <figure className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <figcaption className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm leading-5 font-medium wrap-break-word">{chart.title}</p>
          <AxisCaption chart={chart} />
        </div>
        {source}
      </figcaption>
      <Legend items={legendItems(chart, data, series)} />
      <ChartBody chart={chart} data={data} series={series} />
    </figure>
  );
}
