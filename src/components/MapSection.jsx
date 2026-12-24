import React, { useEffect, useMemo, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Polygon,
  useMapEvents,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { Line } from "react-chartjs-2";
import { GripVertical, MapPin, Maximize2, X, RefreshCw, AlertTriangle } from "lucide-react";
import { buildYearComparisonCharts, buildSeparateVisualSmoothedValues } from "../utils/timeseriesUtils";
import OptimizationBrief from "./OptimizationBrief";
import { HoverTooltip } from "./HoverTooltip";

import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

const customMarkerIcon = L.icon({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

const COMPARE_PALETTE = [
  "#0b4d78",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#dc2626",
  "#4f46e5",
];

function ClickHandler({ onClick }) {
  const map = useMapEvents({
    click(e) {
      map.flyTo(e.latlng, map.getZoom());
      onClick(e.latlng);
    },
  });
  return null;
}

function MapEvents({ setMapInstance }) {
  const map = useMapEvents({});
  useEffect(() => {
    setMapInstance(map);
  }, [map, setMapInstance]);
  return null;
}

function StatCard({ label, value, unit }) {
  return (
    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between">
      <div>
        <div className="text-xs font-medium text-[#536878]">{label}</div>
        <div className="text-[11px] text-[#536878] mt-0.5">{unit}</div>
      </div>
      <div className="text-2xl font-bold text-[#059669] font-mono tabular-nums">
        {value}
      </div>
    </div>
  );
}

function getSuggestedYears(form) {
  const fallbackYear = new Date().getUTCFullYear();
  const parsedStart = Number(form?.start_date?.slice(0, 4));
  const parsedEnd = Number(form?.end_date?.slice(0, 4));
  const startYr = Number.isFinite(parsedStart) && parsedStart >= 2015 ? parsedStart : fallbackYear;
  const endYr = Number.isFinite(parsedEnd) && parsedEnd >= 2015 ? parsedEnd : startYr;

  if (endYr > startYr) {
    const years = [];
    for (let y = startYr; y <= endYr; y++) years.push(y);
    return { years, baselineLabel: `${startYr}–${endYr}` };
  }

  const minY = Math.max(2015, Math.min(startYr - 2, 2018));
  const maxY = Math.max(startYr, fallbackYear);
  const years = [];
  for (let y = minY; y <= maxY; y++) {
    if (y !== startYr) years.push(y);
  }
  return { years, baselineLabel: String(startYr) };
}

function MiniChart({
  timeseries,
  compareYears = [],
  compareSeriesMap = {},
  baselineLabel = "Baseline",
  showSmoothed = true,
  valueKey = "NDVI",
}) {
  const aligned = useMemo(
    () =>
      buildYearComparisonCharts({
        baselineSeries: timeseries,
        compareYears,
        compareSeriesMap,
        baselineLabel,
        valueKey,
      }),
    [timeseries, compareYears, compareSeriesMap, baselineLabel, valueKey]
  );

  const smoothedVisual = useMemo(
    () => (showSmoothed && !aligned.isSeasonalProjection ? buildSeparateVisualSmoothedValues(timeseries, valueKey) : []),
    [showSmoothed, aligned.isSeasonalProjection, timeseries, valueKey]
  );

  if (!aligned.shortLabels.length) {
    return (
      <div className="flex items-center justify-center h-full text-slate-400 text-xs font-medium">
        No observations returned
      </div>
    );
  }

  const datasets = aligned.isSeasonalProjection
    ? [
        ...(showSmoothed
          ? [
              {
                label: `${aligned.baselineLegend} (Smooth)`,
                data: aligned.smoothedBaselineValues,
                borderColor: "#059669",
                borderWidth: 2.25,
                fill: false,
                tension: 0.42,
                cubicInterpolationMode: "monotone",
                spanGaps: true,
                pointRadius: 0,
              },
            ]
          : []),
        {
          label: `${aligned.baselineLegend} (Raw)`,
          data: aligned.baselineValues,
          borderColor: showSmoothed ? "rgba(5, 150, 105, 0.4)" : "#059669",
          borderWidth: showSmoothed ? 1 : 2,
          showLine: !showSmoothed,
          fill: false,
          tension: 0.3,
          cubicInterpolationMode: "monotone",
          spanGaps: false,
          pointRadius: 1.5,
        },
        ...aligned.compareCurves.flatMap((c, idx) => {
          const color = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
          return [
            ...(showSmoothed
              ? [
                  {
                    label: `${valueKey} (${c.year})`,
                    data: c.smoothedValues,
                    borderColor: color,
                    borderWidth: 2,
                    fill: false,
                    tension: 0.42,
                    cubicInterpolationMode: "monotone",
                    spanGaps: true,
                    pointRadius: 0,
                  },
                ]
              : [
                  {
                    label: `${valueKey} (${c.year})`,
                    data: c.values,
                    borderColor: color,
                    borderWidth: 1.75,
                    borderDash: [4, 3],
                    fill: false,
                    tension: 0.3,
                    cubicInterpolationMode: "monotone",
                    spanGaps: false,
                    pointRadius: 1.5,
                  },
                ]),
          ];
        }),
      ]
    : [
        {
          label: `${aligned.baselineLegend} (Raw)`,
          data: aligned.baselineValues,
          borderColor: showSmoothed ? "rgba(5, 150, 105, 0.45)" : "#059669",
          borderWidth: showSmoothed ? 1.25 : 2,
          fill: false,
          tension: 0.3,
          cubicInterpolationMode: "monotone",
          spanGaps: false,
          pointRadius: 1.5,
        },
        ...(showSmoothed && smoothedVisual.length > 0
          ? [
              {
                label: "SG Smoothed (Visual)",
                data: smoothedVisual,
                borderColor: "#0284c7",
                borderWidth: 2.25,
                fill: false,
                tension: 0.42,
                cubicInterpolationMode: "monotone",
                spanGaps: true,
                pointRadius: 0,
              },
            ]
          : []),
      ];

  return (
    <div className="relative w-full h-full flex flex-col">
      {aligned.axisNote && (
        <div className="text-[10px] text-[#0b4d78] font-medium mb-1 truncate">
          {aligned.axisNote}
        </div>
      )}
      <div className="relative flex-1 min-h-0">
        <Line
          data={{ labels: aligned.shortLabels, datasets }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
              legend: {
                display: true,
                position: "top",
                labels: { font: { size: 10 }, boxWidth: 8, padding: 6 },
              },
              tooltip: { mode: "index", intersect: false },
            },
            scales: {
              x: {
                ticks: {
                  font: { size: 9 },
                  autoSkip: true,
                  maxTicksLimit: 8,
                },
              },
              y: {
                ticks: { font: { size: 9 } },
                grace: "10%",
              },
            },
          }}
        />
      </div>
    </div>
  );
}

function DifferenceChart({
  timeseries,
  compareYears = [],
  compareSeriesMap = {},
  baselineLabel = "Baseline",
  showSmoothed = true,
  valueKey = "NDVI",
}) {
  const { labels, datasets, summary, perYearStats } = useMemo(() => {
    const aligned = buildYearComparisonCharts({
      baselineSeries: timeseries,
      compareYears,
      compareSeriesMap,
      baselineLabel,
      valueKey,
    });

    const lbls = aligned.shortLabels;
    const allDiffs = [];
    const ds = aligned.diffCurves.map((c, idx) => {
      c.values.forEach((v) => {
        if (v != null) allDiffs.push(v);
      });
      const color = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
      return {
        label: `Δ${valueKey} (${c.year} − ${baselineLabel})`,
        data: showSmoothed ? c.smoothedValues : c.values,
        borderColor: color,
        backgroundColor: idx === 0 ? "rgba(5, 150, 105, 0.12)" : "transparent",
        borderWidth: 2,
        fill: idx === 0,
        tension: showSmoothed ? 0.42 : 0.25,
        cubicInterpolationMode: "monotone",
        spanGaps: showSmoothed,
        pointRadius: showSmoothed ? 0 : 1.5,
      };
    });

    if (lbls.length > 0 && ds.length > 0) {
      ds.push({
        label: "Zero Baseline (0.00)",
        data: Array(lbls.length).fill(0),
        borderColor: "#94a3b8",
        borderWidth: 1,
        borderDash: [3, 3],
        fill: false,
        pointRadius: 0,
      });
    }

    const mean =
      allDiffs.length > 0
        ? (allDiffs.reduce((s, v) => s + v, 0) / allDiffs.length).toFixed(4)
        : null;
    const peak =
      allDiffs.length > 0
        ? Math.max(...allDiffs).toFixed(4)
        : null;

    return {
      labels: lbls,
      datasets: ds,
      summary: { mean, peak },
      perYearStats: aligned.perYearStats || [],
    };
  }, [timeseries, compareYears, compareSeriesMap, baselineLabel, showSmoothed, valueKey]);

  if (!datasets.length) return null;

  return (
    <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-200 animate-tabSwitch">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-semibold text-[#061b32]">
          Observed {valueKey} Difference (Δ{valueKey})
        </div>
        {summary.mean !== null && (
          <div className="text-[11px] font-mono tabular-nums font-semibold text-[#0b4d78]">
            Mean: {Number(summary.mean) >= 0 ? `+${summary.mean}` : summary.mean} · Peak:{" "}
            {Number(summary.peak) >= 0 ? `+${summary.peak}` : summary.peak}
          </div>
        )}
      </div>
      <div className="h-[155px] bg-white rounded-lg p-2.5 border border-slate-200">
        <Line
          data={{ labels, datasets }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
              legend: {
                display: true,
                position: "top",
                labels: { font: { size: 9 }, boxWidth: 8, padding: 5 },
              },
              tooltip: { mode: "index", intersect: false },
            },
            scales: {
              x: {
                ticks: { font: { size: 9 }, autoSkip: true, maxTicksLimit: 8 },
              },
              y: {
                ticks: { font: { size: 9 } },
                grace: "15%",
              },
            },
          }}
        />
      </div>

      {perYearStats.length > 1 && (
        <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums">
          {perYearStats.map((row) => (
            <div
              key={row.label}
              className="bg-[#f4f8f7] border border-slate-200 rounded px-2 py-1 flex items-center justify-between"
            >
              <span className="font-semibold text-[#061b32]">{row.label}</span>
              <span className="text-[#536878]">
                {row.mean != null ? row.mean.toFixed(3) : "--"} ({row.observation_count}/
                {row.total_observation_count})
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MapSection({
  tileUrl,
  compositeStatus,
  compositeVisParams,
  geometry,
  selectedPoint,
  analysisMode = "point",
  indexType = "",
  fetchTimeseries,
  setMapInstance,
  showModal,
  isFullscreen,
  popupPosition,
  popupRef,
  isDragging,
  handleMouseDown,
  customPopupPos,
  getPopupStyle,
  closeModal,
  toggleFullscreen,
  timeseries,
  loadingTimeseries = false,
  apiError = null,
  stats,
  form,
  compareYears = [],
  compareSeriesMap = {},
  toggleCompareYear,
  clearCompareYears,
  loadingCompare = false,
  isConfigured = false,
  hasAoi = false,
  fieldErrors = {},
}) {
  const [showSmoothed, setShowSmoothed] = useState(true);
  const hasData = Array.isArray(timeseries) && timeseries.length > 0;
  const activeValueKey = !indexType || indexType === "TRUE_COLOR" ? "NDVI" : indexType;

  const { years: suggestedYears, baselineLabel } = useMemo(
    () => getSuggestedYears(form),
    [form]
  );

  const polygonPositions = useMemo(() => {
    const ring = geometry?.coordinates?.[0];
    if (!Array.isArray(ring) || ring.length < 3) return null;
    return ring.map(([lng, lat]) => [lat, lng]);
  }, [geometry]);

  const showDifferenceChart = compareYears.some(
    (yr) => Array.isArray(compareSeriesMap[yr]) && compareSeriesMap[yr].length > 0
  );

  return (
    <div className="p-3 sm:p-5 relative bg-[#f4f8f7] h-[460px] sm:h-[max(620px,calc(100vh-120px))]">
      <div className="w-full h-full rounded-xl overflow-hidden border border-slate-200 shadow-xs relative">
        <MapContainer center={[17.0, 81.8]} zoom={11} style={{ height: "100%", width: "100%" }}>
          <TileLayer
            attribution="&copy; Esri — Imagery"
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          />
          {tileUrl && <TileLayer url={tileUrl} opacity={0.78} />}
          {polygonPositions && (
            <Polygon
              positions={polygonPositions}
              pathOptions={{
                color: "#0b4d78",
                weight: 2,
                fillColor: "#059669",
                fillOpacity: 0.08,
                dashArray: "5, 5",
              }}
            />
          )}
          {selectedPoint && (
            <Marker
              position={[selectedPoint.lat, selectedPoint.lng]}
              icon={customMarkerIcon}
            />
          )}
          <MapEvents setMapInstance={setMapInstance} />
          <ClickHandler onClick={(latlng) => fetchTimeseries(latlng)} />
        </MapContainer>

        {/* Honest GEE Backend Unavailable Notice */}
        {apiError && (
          <div
            className="bg-red-50/95 border border-red-300 text-red-900 rounded-lg px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-md text-xs max-w-[calc(100%-64px)] sm:max-w-sm"
            style={{
              position: "absolute",
              left: "52px",
              top: "12px",
              zIndex: 900,
            }}
          >
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
              <span>Google Earth Engine Backend Required</span>
            </div>
            <div className="text-[11px] mt-1 leading-snug text-red-800 break-words">{apiError}</div>
          </div>
        )}

        {/* On-Map Guidance Cue when user hasn't finished initializing inputs */}
        {!apiError && !showModal && !tileUrl && (
          <HoverTooltip
            title="How to Start"
            content="Fill in Start Date, End Date, Max Cloud %, and Index Type above, then click anywhere on this map (or import a .json/.geojson file) to inspect live Sentinel-2 observations."
            placement="bottom"
            className="max-w-[calc(100%-64px)] sm:max-w-sm"
            style={{
              position: "absolute",
              right: "10px",
              top: "10px",
              zIndex: 900,
            }}
          >
            <div className="bg-white/95 backdrop-blur-xs border border-slate-200 text-[#061b32] rounded-lg px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-md text-xs w-full">
              <div className="font-semibold flex items-center gap-1.5 text-[#061b32]">
                <MapPin className="w-3.5 h-3.5 text-[#059669] shrink-0" />
                <span>
                  {!hasAoi
                    ? "Click anywhere on the map to pick a location"
                    : !isConfigured
                      ? "Finish entering parameters above"
                      : "Ready — click Load Composite or AOI Series"}
                </span>
              </div>
              <div className="text-[11px] text-[#536878] mt-0.5 leading-snug">
                {Object.keys(fieldErrors).length > 0
                  ? "Check the highlighted fields above to continue."
                  : !hasAoi
                    ? "Clicking sets your point and creates a local AOI box. You can also upload a .json boundary."
                    : !isConfigured
                      ? "Enter Start Date, End Date, Max Cloud %, and Index Type in the panel above."
                      : "Or click another point on the map to run a fresh time-series query."}
              </div>
            </div>
          </HoverTooltip>
        )}

        {/* Spectral Colorbar Legend + Regional Stats / Empty Period Notice */}
        {compositeStatus?.emptyPeriod ? (
          <HoverTooltip
            title="Why is this period empty?"
            content="Either clouds covered your area above your Max Cloud % limit, or Sentinel-2's Scene Classification Layer masked all pixels in this window. Try widening the dates or raising Max Cloud %."
            placement="top"
            className="max-w-[calc(100%-20px)] sm:max-w-xs"
            style={{
              position: "absolute",
              left: "10px",
              bottom: "14px",
              zIndex: 900,
            }}
          >
            <div className="bg-amber-50/95 border border-amber-300 text-amber-900 rounded-lg px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-md text-xs w-full">
              <div className="font-semibold">Empty Period (0 Valid Observations)</div>
              <div className="text-[11px] mt-0.5 leading-snug">
                All Sentinel-2 scenes were masked by SCL (retaining Classes 4, 5, 6) or excluded by the{" "}
                {form?.max_cloud !== "" && form?.max_cloud != null ? `${form.max_cloud}%` : "--"} cloud threshold. No composite pixels were invented.
              </div>
            </div>
          </HoverTooltip>
        ) : (
          tileUrl &&
          compositeVisParams &&
          Array.isArray(compositeVisParams.palette) && (
            <HoverTooltip
              title="Composite Color Scale"
              content="Maps each pixel's median spectral index value across your selected date range. Darker/right-end colors indicate higher values for the selected index."
              placement="top"
              className="w-[calc(100%-20px)] max-w-[290px] sm:w-auto sm:min-w-[245px]"
              style={{
                position: "absolute",
                left: "10px",
                bottom: "14px",
                zIndex: 900,
              }}
            >
              <div className="bg-white/95 backdrop-blur-xs border border-slate-200 rounded-lg px-3 py-2 shadow-md pointer-events-auto w-full">
              <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-[#061b32] mb-1.5">
                <span>
                  {compositeStatus?.index || "NDVI"} Median Composite (
                  {compositeStatus?.nativeResolutionM || (compositeStatus?.index === "NSMI" ? 20 : 10)}
                  m)
                </span>
                <span className="font-mono tabular-nums text-[#536878]">
                  {compositeVisParams.min} to {compositeVisParams.max}
                </span>
              </div>
              <div
                className="h-2.5 w-full rounded-sm border border-slate-200"
                style={{
                  background: `linear-gradient(to right, ${compositeVisParams.palette.join(", ")})`,
                }}
              />
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#536878] mt-1">
                <span>{compositeVisParams.min}</span>
                <span>
                  {((Number(compositeVisParams.min) + Number(compositeVisParams.max)) / 2).toFixed(2)}
                </span>
                <span>{compositeVisParams.max}</span>
              </div>
              {compositeStatus?.stats && compositeStatus.stats.mean != null && (
                <div className="mt-1.5 pt-1.5 border-t border-slate-200 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] font-mono tabular-nums text-[#536878]">
                  <span>
                    AOI Mean: <strong className="text-[#061b32]">{compositeStatus.stats.mean}</strong>
                  </span>
                  <span>
                    Median: <strong className="text-[#061b32]">{compositeStatus.stats.median}</strong>
                  </span>
                  <span>
                    Min/Max: <strong className="text-[#061b32]">{compositeStatus.stats.min}..{compositeStatus.stats.max}</strong>
                  </span>
                  <span>
                    Pixels: <strong className="text-[#059669]">{compositeStatus.stats.valid_pixel_count}</strong>
                  </span>
                </div>
              )}
              </div>
            </HoverTooltip>
          )
        )}

        {showModal && !isFullscreen && popupPosition && (
          <>
            {!customPopupPos && (
              <svg
                className="hidden sm:block"
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: "100%",
                  height: "100%",
                  pointerEvents: "none",
                  zIndex: 999,
                }}
              >
                <defs>
                  <linearGradient id="lineGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" style={{ stopColor: "#0b4d78", stopOpacity: 0.85 }} />
                    <stop offset="100%" style={{ stopColor: "#0b4d78", stopOpacity: 0.25 }} />
                  </linearGradient>
                </defs>
                <line
                  x1={popupPosition.x}
                  y1={popupPosition.y}
                  x2={popupPosition.x > window.innerWidth / 2 ? popupPosition.x - 64 : popupPosition.x + 64}
                  y2={Math.max(60, Math.min(popupPosition.y, window.innerHeight - 200))}
                  stroke="url(#lineGradient)"
                  strokeWidth="2"
                  strokeDasharray="5,5"
                  style={{ animation: "dashAnimation 1s linear infinite" }}
                />
              </svg>
            )}

            <div
              ref={popupRef}
              onMouseDown={handleMouseDown}
              style={{
                position: "absolute",
                width: "480px",
                maxWidth: "calc(100% - 1rem)",
                maxHeight: showDifferenceChart ? "600px" : "480px",
                ...getPopupStyle(),
                zIndex: 1000,
                animation: customPopupPos ? "none" : "geniePopup 0.22s ease-out",
                pointerEvents: "auto",
              }}
              className={`bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden ${
                isDragging ? "shadow-2xl" : "shadow-xl"
              }`}
            >
              {/* Popup Header */}
              <div className="drag-handle px-3 py-2.5 sm:px-4 sm:py-3 border-b border-slate-200 bg-[#f4f8f7] flex items-center justify-between gap-2 shrink-0">
                <div className="pointer-events-none min-w-0">
                  <div className="flex items-center gap-1.5">
                    <GripVertical className="hidden sm:block w-4 h-4 text-slate-400 shrink-0" />
                    <h4
                      className="text-sm sm:text-base font-bold text-[#061b32] m-0 truncate"
                      style={{ fontFamily: "Georgia, serif" }}
                    >
                      Analytics ({analysisMode === "polygon" ? "Polygon" : "Point"})
                    </h4>
                  </div>
                  {selectedPoint && (
                    <div className="flex items-center gap-1 text-xs text-[#536878] font-mono tabular-nums mt-0.5 pl-5">
                      <MapPin className="w-3 h-3 text-[#0b4d78] shrink-0" />
                      <span>
                        {selectedPoint.lat.toFixed(4)}°N, {selectedPoint.lng.toFixed(4)}°E
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 pointer-events-auto shrink-0">
                  <HoverTooltip
                    title="Full Analytics View"
                    content="Expands this popup into a full-screen dashboard with larger interactive charts, seasonal statistics, and data export tools."
                    placement="bottom"
                  >
                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span className="sm:hidden">Full</span>
                      <span className="hidden sm:inline">Full Analytics</span>
                    </button>
                  </HoverTooltip>
                  <HoverTooltip
                    title="Close Panel"
                    content="Hides the analytics popup. Your pinned map location and composite layer remain active."
                    placement="bottom"
                  >
                    <button
                      type="button"
                      onClick={closeModal}
                      className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-300 transition-colors cursor-pointer"
                      aria-label="Close popup"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </HoverTooltip>
                </div>
              </div>

              {/* Popup Content */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {apiError ? (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800 space-y-1">
                    <div className="font-semibold">Real GEE Observation Unavailable</div>
                    <div>{apiError}</div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2">
                      {loadingTimeseries ? (
                        <div className="text-center text-slate-500 text-xs py-3 font-medium">
                          Querying Google Earth Engine Sentinel-2 scenes...
                        </div>
                      ) : stats ? (
                        <>
                          <HoverTooltip
                            title="Mean Index Value"
                            content="Average value computed strictly from real, unmasked Sentinel-2 observations during your selected period."
                            placement="top"
                            block
                          >
                            <StatCard
                              label={`Mean ${stats.indexKey || activeValueKey} (Raw Unmasked)`}
                              value={stats.avg_ndvi}
                              unit={
                                stats.median != null
                                  ? `Median ${stats.median} · Range ${stats.min}–${stats.max}`
                                  : "0 valid unmasked observations"
                              }
                            />
                          </HoverTooltip>
                          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono tabular-nums">
                            <HoverTooltip
                              title="Valid Observations"
                              content="How many satellite overpass dates had clear, usable data compared to total scenes captured."
                              placement="top"
                              block
                            >
                              <div className="bg-[#f4f8f7] border border-slate-200 rounded-md px-2 py-1.5">
                                <div className="text-[10px] font-sans text-[#536878]">Valid Obs</div>
                                <div className="font-bold text-[#061b32]">
                                  {stats.observation_count ?? 0} / {stats.total_observation_count ?? 0}
                                </div>
                              </div>
                            </HoverTooltip>
                            <HoverTooltip
                              title="Observed Min / Max"
                              content="The lowest and highest valid index readings recorded in your date range."
                              placement="top"
                              block
                            >
                              <div className="bg-[#f4f8f7] border border-slate-200 rounded-md px-2 py-1.5">
                                <div className="text-[10px] font-sans text-[#536878]">Min / Max</div>
                                <div className="font-bold text-[#061b32]">
                                  {stats.min != null ? `${stats.min} / ${stats.max}` : "--"}
                                </div>
                              </div>
                            </HoverTooltip>
                            <HoverTooltip
                              title="Masked Gaps"
                              content="Dates removed because of cloud cover, shadows, or invalid pixels. Raw gaps are never filled with fake values."
                              placement="top"
                              block
                            >
                              <div className="bg-[#f4f8f7] border border-slate-200 rounded-md px-2 py-1.5">
                                <div className="text-[10px] font-sans text-[#536878]">Masked Gaps</div>
                                <div className="font-bold text-amber-700">
                                  {stats.missing_count ?? 0} ({stats.valid_pixel_count ?? 0} px)
                                </div>
                              </div>
                            </HoverTooltip>
                          </div>

                          {timeseries.length > 0 && (
                            <OptimizationBrief
                              timeseries={timeseries}
                              valueKey={activeValueKey}
                              selectedPoint={selectedPoint}
                              compact
                            />
                          )}
                        </>
                      ) : (
                        <div className="text-center text-slate-400 text-xs py-3 font-medium">
                          Click the map to load Sentinel-2 observations.
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-[#536878]">
                          Time Series (Raw Gaps Preserved)
                        </div>
                        <div className="flex items-center gap-2">
                          {loadingCompare && (
                            <div className="inline-flex items-center gap-1 text-[11px] text-[#0b4d78] font-medium">
                              <RefreshCw className="w-3 h-3 animate-spin" />
                              <span>Loading...</span>
                            </div>
                          )}
                          <HoverTooltip
                            title="Savitzky-Golay Smoothed Curve"
                            content="Overlays a smooth trend line over the raw satellite points for easier reading. Raw observations stay completely unchanged."
                            placement="top"
                          >
                            <button
                              type="button"
                              onClick={() => setShowSmoothed((s) => !s)}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer transition-colors ${
                                showSmoothed
                                  ? "bg-[#0284c7] text-white border-[#0284c7]"
                                  : "bg-white text-[#536878] border-slate-200 hover:border-[#0284c7]"
                              }`}
                            >
                              {showSmoothed ? "SG Visual: On" : "+ SG Visual"}
                            </button>
                          </HoverTooltip>
                        </div>
                      </div>

                      {toggleCompareYear && (
                        <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-2.5 py-2 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[#536878]">
                              Compare years vs {baselineLabel}:
                            </span>
                            {compareYears.length > 0 && clearCompareYears && (
                              <button
                                type="button"
                                onClick={clearCompareYears}
                                className="text-[11px] font-semibold text-red-600 hover:underline cursor-pointer bg-transparent border-0 p-0"
                              >
                                Clear ({compareYears.length})
                              </button>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {suggestedYears.map((yr) => {
                              const active = compareYears.includes(yr);
                              return (
                                <HoverTooltip
                                  key={yr}
                                  title={`Compare with ${yr}`}
                                  content={`Fetches the same seasonal window for ${yr} and plots it alongside ${baselineLabel} to show year-over-year differences.`}
                                  placement="top"
                                >
                                  <button
                                    type="button"
                                    onClick={() => toggleCompareYear(yr)}
                                    className={`px-2 py-1 rounded-md text-[11px] font-mono tabular-nums font-semibold transition-colors cursor-pointer border ${
                                      active
                                        ? "bg-[#061b32] text-white border-[#061b32]"
                                        : "bg-white text-[#536878] border-slate-200 hover:border-[#0b4d78] hover:text-[#061b32]"
                                    }`}
                                  >
                                    {yr}
                                  </button>
                                </HoverTooltip>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="h-[195px] bg-white rounded-lg p-2.5 border border-slate-200">
                        {loadingTimeseries ? (
                          <div className="w-full h-full flex items-center justify-center text-slate-400 text-xs font-medium">
                            Loading Sentinel-2 acquisitions...
                          </div>
                        ) : hasData ? (
                          <MiniChart
                            timeseries={timeseries}
                            compareYears={compareYears}
                            compareSeriesMap={compareSeriesMap}
                            baselineLabel={baselineLabel}
                            showSmoothed={showSmoothed}
                            valueKey={activeValueKey}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-slate-400 text-xs font-medium">
                            No valid acquisitions in selected period
                          </div>
                        )}
                      </div>
                    </div>

                    {showDifferenceChart && (
                      <DifferenceChart
                        timeseries={timeseries}
                        compareYears={compareYears}
                        compareSeriesMap={compareSeriesMap}
                        baselineLabel={baselineLabel}
                        showSmoothed={showSmoothed}
                        valueKey={activeValueKey}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}