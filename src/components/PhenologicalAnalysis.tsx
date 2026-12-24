import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import { readSheet } from "read-excel-file/browser";
import writeXlsxFile from "write-excel-file/browser";
import {
  Chart as ChartJS,
  LineElement,
  LineController,
  BarElement,
  BarController,
  PointElement,
  ScatterController,
  CategoryScale,
  LinearScale,
  TimeScale,
  Legend,
  Tooltip,
  Filler,
  type ChartData,
  type ChartOptions,
} from "chart.js";
import "chartjs-adapter-date-fns";
import { Chart } from "react-chartjs-2";
import {
  ArrowLeft,
  Upload,
  FileSpreadsheet,
  FileText,
  Database,
  RotateCcw,
  TrendingUp,
  TrendingDown,
  Minus,
  Droplets,
  Sprout,
  CloudSun,
  Trees,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Send,
  CalendarRange,
  ArrowRight,
  Bot,
  Download,
  Filter,
  ShieldCheck,
  ShieldAlert,
  BarChart3,
  Globe2,
} from "lucide-react";
import { getTimeseries, getPhenologyImpactSummary } from "../services/api";
import { escapeCsvCell } from "../utils/csvUtils";

ChartJS.register(
  LineElement,
  LineController,
  BarElement,
  BarController,
  PointElement,
  ScatterController,
  CategoryScale,
  LinearScale,
  TimeScale,
  Legend,
  Tooltip,
  Filler
);

interface ParsedPoint {
  date: Date;
  ndvi: number | null;
  ndwi?: number | null;
  nsmi?: number | null;
  masked?: boolean;
}

interface ExportMeta {
  point?: { lat: number; lng: number };
  geometry?: any;
  mode?: string;
  start_date?: string;
  end_date?: string;
  indexType?: string;
  compareYears?: Array<string | number>;
  compareSeriesMap?: Record<string, Array<Record<string, unknown>>>;
}

type SeasonType = "Kharif" | "Rabi" | "Zaid";
type QualityTier = "High" | "Moderate" | "Low";
type ComparisonMetricKey = "auc" | "peakNdvi" | "meanNdvi" | "amp" | "los" | "posAgriDay";
type AnomalyStatus = "Normal" | "Surge" | "Stress" | "Timing Shift" | "Low Confidence";

interface SeasonMetrics {
  pos: { x: number; y: number };
  sos: { x: number; y: number };
  eos: { x: number; y: number };
  mat: { x: number; y: number };
  sen: { x: number; y: number };
  sosDate: string;
  posDate: string;
  eosDate: string;
  sosDoy: number;
  posDoy: number;
  eosDoy: number;
  year: number;
  agriStartYear: number;
  agriYearLabel: string;
  posAgriDay: number;
  seasonType: SeasonType;
  baseline: number;
  meanNdvi: number | null;
  amp: number;
  los: number;
  auc: number;
  aucAboveBaseline: number;
  greenupDays: number;
  plateauDays: number;
  senescenceDays: number;
  greenupRate: number;
  senescenceRate: number;
  meanNdwi: number | null;
  meanNsmi: number | null;
  validObsInSeason: number;
  maskedObsInSeason: number;
  totalObsInSeason: number;
  cloudGapPct: number;
  maxGapDays: number;
  qualityTier: QualityTier;
  qualitySummary: string;
  label: string;
}

const SENTINEL2_MIN_ISO = "2015-06-23";
const MAX_GEE_SPAN_DAYS = 3650; // Stay safely under backend 3655-day validation cap
const MS_PER_DAY = 1000 * 60 * 60 * 24;

function buildClampedGeeRange(startYr: number, endYr: number): { start_date: string; end_date: string } {
  const todayIso = new Date().toISOString().slice(0, 10);
  const currentYear = new Date().getUTCFullYear();
  const sYr = Math.max(2015, Math.min(startYr, endYr, currentYear));
  const eYr = Math.max(sYr, Math.min(endYr, currentYear));

  let startIso = `${sYr}-01-01`;
  if (startIso < SENTINEL2_MIN_ISO) startIso = SENTINEL2_MIN_ISO;
  let endIso = `${eYr}-12-31`;
  if (endIso > todayIso) endIso = todayIso;
  if (startIso > endIso) startIso = endIso;

  const startMs = new Date(`${startIso}T00:00:00Z`).getTime();
  const endMs = new Date(`${endIso}T00:00:00Z`).getTime();
  if ((endMs - startMs) / MS_PER_DAY > MAX_GEE_SPAN_DAYS) {
    const clampedStart = new Date(endMs - MAX_GEE_SPAN_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
    startIso = clampedStart < SENTINEL2_MIN_ISO ? SENTINEL2_MIN_ISO : clampedStart;
  }

  return { start_date: startIso, end_date: endIso };
}

function getDayOfYear(d: Date): number {
  const start = new Date(d.getFullYear(), 0, 0);
  const diff = d.getTime() - start.getTime();
  return Math.floor(diff / MS_PER_DAY);
}

function formatShortDate(ts: number): string {
  return new Date(ts).toISOString().split("T")[0];
}

function FormattedNarrative({ text }: { text: string }) {
  const lines = String(text || "").split("\n");
  return (
    <div className="space-y-2">
      {lines.map((line, lIdx) => {
        if (!line.trim()) return <div key={lIdx} className="h-1" />;
        const parts = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <p key={lIdx} className="m-0 text-sm leading-relaxed text-[#1e293b]">
            {parts.map((part, pIdx) =>
              part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
                <strong key={pIdx} className="font-semibold text-[#061b32]">
                  {part.slice(2, -2)}
                </strong>
              ) : (
                <React.Fragment key={pIdx}>{part}</React.Fragment>
              )
            )}
          </p>
        );
      })}
    </div>
  );
}

// --- Savitzky-Golay Algorithm ---
const SG_COEFFS: Record<number, { c: number[]; norm: number }> = {
  5: { c: [-3, 12, 17, 12, -3], norm: 35 },
  7: { c: [-2, 3, 6, 7, 6, 3, -2], norm: 21 },
  9: { c: [-21, 14, 39, 54, 59, 54, 39, 14, -21], norm: 231 },
  11: { c: [-36, 9, 44, 69, 84, 89, 84, 69, 44, 9, -36], norm: 429 },
  13: { c: [-11, 0, 9, 16, 21, 24, 25, 24, 21, 16, 9, 0, -11], norm: 143 },
  15: { c: [-78, -13, 42, 87, 122, 147, 162, 167, 162, 147, 122, 87, 42, -13, -78], norm: 1105 },
};

function applySavitzkyGolay(values: number[], windowSize: number): number[] {
  const cfg = SG_COEFFS[windowSize];
  if (!cfg || values.length < windowSize) return values;
  const { c, norm } = cfg;
  const half = Math.floor(windowSize / 2);
  const result = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    if (i < half || i >= values.length - half) {
      result[i] = values[i];
      continue;
    }
    let sum = 0;
    for (let j = 0; j < windowSize; j++) {
      sum += c[j] * values[i - half + j];
    }
    result[i] = sum / norm;
  }
  return result;
}

// --- Sub-Acquisition Threshold Interpolation & Trapezoidal Integration ---
function interpolateThresholdCrossing(
  dates: Date[],
  sgValues: number[],
  iStart: number,
  iEnd: number,
  threshold: number,
  direction: "up" | "down"
): { x: number; y: number } {
  if (direction === "up") {
    for (let i = iStart; i <= iEnd; i++) {
      if (sgValues[i] >= threshold) {
        if (i === iStart) {
          return { x: dates[i].getTime(), y: sgValues[i] };
        }
        const y0 = sgValues[i - 1];
        const y1 = sgValues[i];
        const t0 = dates[i - 1].getTime();
        const t1 = dates[i].getTime();
        const dy = y1 - y0;
        if (Math.abs(dy) < 1e-9) {
          return { x: t1, y: threshold };
        }
        const frac = Math.min(1, Math.max(0, (threshold - y0) / dy));
        return { x: t0 + frac * (t1 - t0), y: threshold };
      }
    }
    return { x: dates[iEnd].getTime(), y: sgValues[iEnd] };
  }

  for (let i = iStart; i <= iEnd; i++) {
    if (sgValues[i] <= threshold) {
      if (i === iStart) {
        return { x: dates[i].getTime(), y: sgValues[i] };
      }
      const y0 = sgValues[i - 1];
      const y1 = sgValues[i];
      const t0 = dates[i - 1].getTime();
      const t1 = dates[i].getTime();
      const dy = y1 - y0;
      if (Math.abs(dy) < 1e-9) {
        return { x: t1, y: threshold };
      }
      const frac = Math.min(1, Math.max(0, (threshold - y0) / dy));
      return { x: t0 + frac * (t1 - t0), y: threshold };
    }
  }
  return { x: dates[iEnd].getTime(), y: sgValues[iEnd] };
}

function computeTrapezoidalAuc(
  dates: Date[],
  sgValues: number[],
  startPt: { x: number; y: number },
  endPt: { x: number; y: number },
  baseline = 0
): number {
  if (endPt.x <= startPt.x) return 0;
  const poly: Array<{ x: number; y: number }> = [startPt];
  for (let i = 0; i < dates.length; i++) {
    const t = dates[i].getTime();
    if (t > startPt.x && t < endPt.x) {
      poly.push({ x: t, y: sgValues[i] });
    }
  }
  poly.push(endPt);

  let area = 0;
  for (let i = 1; i < poly.length; i++) {
    const dtDays = (poly[i].x - poly[i - 1].x) / MS_PER_DAY;
    if (dtDays <= 0) continue;
    const h0 = Math.max(0, poly[i - 1].y - baseline);
    const h1 = Math.max(0, poly[i].y - baseline);
    area += 0.5 * (h0 + h1) * dtDays;
  }
  return area;
}

// --- Multi-Season Phenology Extraction ---
function extractMultiSeasonPhenology(
  dates: Date[],
  sgValues: number[],
  rawPoints?: Array<ParsedPoint & { ndvi: number }>,
  allParsedPoints?: ParsedPoint[]
): SeasonMetrics[] {
  const n = sgValues.length;
  const seasons: SeasonMetrics[] = [];
  const minPeakProminence = 0.08;
  const minDaysBetweenCycles = 50 * MS_PER_DAY;

  // 1. Find local maxima (Peaks)
  const peaks: number[] = [];
  for (let i = 2; i < n - 2; i++) {
    if (
      sgValues[i] >= sgValues[i - 1] &&
      sgValues[i] > sgValues[i + 1] &&
      sgValues[i] >= sgValues[i - 2] &&
      sgValues[i] > sgValues[i + 2]
    ) {
      peaks.push(i);
    }
  }

  // 2. Filter peaks by time distance (keeping strongest peak if two are closer than threshold)
  const validPeaks: number[] = [];
  for (const p of peaks) {
    if (
      validPeaks.length === 0 ||
      dates[p].getTime() - dates[validPeaks[validPeaks.length - 1]].getTime() > minDaysBetweenCycles
    ) {
      validPeaks.push(p);
    } else if (sgValues[p] > sgValues[validPeaks[validPeaks.length - 1]]) {
      validPeaks[validPeaks.length - 1] = p;
    }
  }

  // 3. Extract metrics per valid peak with sub-acquisition interpolation, true NDVI·days AUC, Mean NDVI & Data Quality
  validPeaks.forEach((posIdx, idx) => {
    const startSearch = idx === 0 ? 0 : validPeaks[idx - 1];
    const endSearch = idx === validPeaks.length - 1 ? n - 1 : validPeaks[idx + 1];

    let baseLeftIdx = posIdx;
    for (let i = posIdx; i >= startSearch; i--) {
      if (sgValues[i] < sgValues[baseLeftIdx]) baseLeftIdx = i;
    }

    let baseRightIdx = posIdx;
    for (let i = posIdx; i <= endSearch; i++) {
      if (sgValues[i] < sgValues[baseRightIdx]) baseRightIdx = i;
    }

    const ampLeft = sgValues[posIdx] - sgValues[baseLeftIdx];
    const ampRight = sgValues[posIdx] - sgValues[baseRightIdx];

    if (ampLeft < minPeakProminence && ampRight < minPeakProminence) return;
    if (Math.min(ampLeft, ampRight) < 0.04) return;

    const amplitude = (ampLeft + ampRight) / 2;
    const baseline = (sgValues[baseLeftIdx] + sgValues[baseRightIdx]) / 2;
    const tGreenup = sgValues[baseLeftIdx] + ampLeft * 0.2;
    const tMaturity = sgValues[baseLeftIdx] + ampLeft * 0.8;
    const tSenescence = sgValues[baseRightIdx] + ampRight * 0.8;
    const tDormancy = sgValues[baseRightIdx] + ampRight * 0.2;

    const sosPt = interpolateThresholdCrossing(dates, sgValues, baseLeftIdx, posIdx, tGreenup, "up");
    const matPt = interpolateThresholdCrossing(dates, sgValues, baseLeftIdx, posIdx, tMaturity, "up");
    const senPt = interpolateThresholdCrossing(dates, sgValues, posIdx, baseRightIdx, tSenescence, "down");
    const eosPt = interpolateThresholdCrossing(dates, sgValues, posIdx, baseRightIdx, tDormancy, "down");

    const losExact = Math.max(1, (eosPt.x - sosPt.x) / MS_PER_DAY);
    const greenupDays = Math.max(1, (matPt.x - sosPt.x) / MS_PER_DAY);
    const plateauDays = Math.max(0, (senPt.x - matPt.x) / MS_PER_DAY);
    const senescenceDays = Math.max(1, (eosPt.x - senPt.x) / MS_PER_DAY);

    const greenupRate = ((matPt.y - sosPt.y) / greenupDays) * 10; // ΔNDVI per 10 days
    const senescenceRate = ((senPt.y - eosPt.y) / senescenceDays) * 10; // ΔNDVI drop per 10 days

    const totalAuc = computeTrapezoidalAuc(dates, sgValues, sosPt, eosPt, 0);
    const excessAuc = computeTrapezoidalAuc(dates, sgValues, sosPt, eosPt, baseline);

    // Raw seasonal Mean NDVI, moisture co-variables, and data-quality indicators within [sos, eos]
    const allInSeason = (allParsedPoints ?? rawPoints ?? []).filter((p) => {
      const t = p.date.getTime();
      return t >= sosPt.x && t <= eosPt.x;
    });
    const validInSeason = allInSeason.filter(
      (p): p is ParsedPoint & { ndvi: number } =>
        typeof p.ndvi === "number" && Number.isFinite(p.ndvi)
    );
    const totalObsInSeason = allInSeason.length;
    const validObsInSeason = validInSeason.length;
    const maskedObsInSeason = Math.max(0, totalObsInSeason - validObsInSeason);
    const cloudGapPct =
      totalObsInSeason > 0 ? Math.round((maskedObsInSeason / totalObsInSeason) * 100) : 0;

    const gapTimeline = [sosPt.x, ...validInSeason.map((p) => p.date.getTime()), eosPt.x];
    let maxGap = 0;
    for (let g = 1; g < gapTimeline.length; g++) {
      const gapDays = (gapTimeline[g] - gapTimeline[g - 1]) / MS_PER_DAY;
      if (gapDays > maxGap) maxGap = gapDays;
    }
    const maxGapDays = Math.round(maxGap);

    const qualityTier: QualityTier =
      validObsInSeason >= 8 && cloudGapPct <= 20 && maxGapDays <= 24
        ? "High"
        : validObsInSeason >= 5 && cloudGapPct <= 45 && maxGapDays <= 40
          ? "Moderate"
          : "Low";
    const qualitySummary = `${validObsInSeason} valid · ${cloudGapPct}% masked · max ${maxGapDays}d gap`;

    const meanNdvi =
      validObsInSeason > 0
        ? parseFloat(
            (validInSeason.reduce((sum, p) => sum + p.ndvi, 0) / validObsInSeason).toFixed(3)
          )
        : null;

    let meanNdwi: number | null = null;
    let meanNsmi: number | null = null;
    if (validInSeason.length > 0) {
      const ndwiList = validInSeason
        .map((p) => p.ndwi)
        .filter((v): v is number => typeof v === "number");
      const nsmiList = validInSeason
        .map((p) => p.nsmi)
        .filter((v): v is number => typeof v === "number");
      if (ndwiList.length > 0) {
        meanNdwi = parseFloat((ndwiList.reduce((a, b) => a + b, 0) / ndwiList.length).toFixed(3));
      }
      if (nsmiList.length > 0) {
        meanNsmi = parseFloat((nsmiList.reduce((a, b) => a + b, 0) / nsmiList.length).toFixed(3));
      }
    }

    const posDateObj = dates[posIdx];
    const m = posDateObj.getUTCMonth();
    const seasonType: SeasonType = m >= 6 && m <= 10 ? "Kharif" : m >= 11 || m <= 2 ? "Rabi" : "Zaid";
    const year = posDateObj.getUTCFullYear();

    // Cross-year Rabi season & agricultural year (Jul-Jun) mapping
    let agriStartYear = year;
    let cropYear = `${seasonType} ${year}`;
    if (seasonType === "Rabi") {
      agriStartYear = m === 11 ? year : year - 1;
      const rabiEndSuffix = String(agriStartYear + 1).slice(-2);
      cropYear = `Rabi ${agriStartYear}–${rabiEndSuffix}`;
    } else if (seasonType === "Zaid") {
      agriStartYear = year - 1;
    }
    const agriYearLabel = `${agriStartYear}–${String(agriStartYear + 1).slice(-2)}`;
    const agriOriginMs = Date.UTC(agriStartYear, 6, 1, 0, 0, 0, 0);
    const posAgriDay = Math.max(0, Math.round((posDateObj.getTime() - agriOriginMs) / MS_PER_DAY));

    const sosDateObj = new Date(sosPt.x);
    const eosDateObj = new Date(eosPt.x);

    seasons.push({
      pos: { x: posDateObj.getTime(), y: sgValues[posIdx] },
      sos: sosPt,
      eos: eosPt,
      mat: matPt,
      sen: senPt,
      sosDate: formatShortDate(sosPt.x),
      posDate: formatShortDate(posDateObj.getTime()),
      eosDate: formatShortDate(eosPt.x),
      sosDoy: getDayOfYear(sosDateObj),
      posDoy: getDayOfYear(posDateObj),
      eosDoy: getDayOfYear(eosDateObj),
      year,
      agriStartYear,
      agriYearLabel,
      posAgriDay,
      seasonType,
      baseline: parseFloat(baseline.toFixed(3)),
      meanNdvi,
      amp: parseFloat(amplitude.toFixed(3)),
      los: Math.round(losExact),
      auc: parseFloat(totalAuc.toFixed(1)),
      aucAboveBaseline: parseFloat(excessAuc.toFixed(1)),
      greenupDays: Math.round(greenupDays),
      plateauDays: Math.round(plateauDays),
      senescenceDays: Math.round(senescenceDays),
      greenupRate: parseFloat(greenupRate.toFixed(4)),
      senescenceRate: parseFloat(senescenceRate.toFixed(4)),
      meanNdwi,
      meanNsmi,
      validObsInSeason,
      maskedObsInSeason,
      totalObsInSeason,
      cloudGapPct,
      maxGapDays,
      qualityTier,
      qualitySummary,
      label: cropYear,
    });
  });

  return seasons;
}

// --- Sample Data Generator (Multi-Season Kharif, Cross-Year Rabi & Zaid 2018-2025) ---
function generateNoisySample(): Array<Record<string, string | number | null>> {
  const data: Array<Record<string, string | number | null>> = [];
  const startDate = new Date(Date.UTC(2018, 5, 1)); // June 2018
  const endDate = new Date(Date.UTC(2025, 4, 25)); // May 2025
  const gaussian = (doy: number, center: number, width: number) => {
    let diff = Math.abs(doy - center);
    if (diff > 182.5) diff = 365 - diff;
    return Math.exp(-0.5 * (diff / width) * (diff / width));
  };

  for (let ts = startDate.getTime(); ts <= endDate.getTime(); ts += 8 * MS_PER_DAY) {
    const dt = new Date(ts);
    const yr = dt.getUTCFullYear();
    const doy = getDayOfYear(dt);

    // Multi-year improvement trend + deliberate drought anomaly in 2020-21 & surge in 2023-24
    const yrFactor = Math.max(0, Math.min(1, (yr - 2018) / 7));
    const kharifFactor = yr === 2020 ? 0.62 : yr === 2023 ? 1.18 : 1.0;
    const rabiFactor = yr === 2021 ? 0.68 : yr >= 2024 ? 1.14 : 1.0;

    // Kharif peak ~Sep 20 (DOY 263), Rabi peak ~Feb 5 (DOY 36), Zaid peak ~May 10 (DOY 130)
    const kharif = (0.36 + 0.1 * yrFactor) * kharifFactor * gaussian(doy, 263, 30);
    const rabi = (0.42 + 0.11 * yrFactor) * rabiFactor * gaussian(doy, 36, 32);
    const zaid = (0.2 + 0.04 * yrFactor) * gaussian(doy, 130, 22);

    const base = 0.16 + 0.02 * yrFactor;
    const noise = (Math.random() - 0.5) * 0.05;
    const rawNdvi = Math.max(0.08, Math.min(0.88, base + kharif + rabi + zaid + noise));

    // Simulate realistic monsoon cloud masking in Kharif 2022 & occasional random clouds
    const isSimulatedCloudGap =
      (yr === 2022 && doy >= 205 && doy <= 255) || (Math.random() > 0.94 && doy >= 180 && doy <= 275);

    data.push({
      "system:time_start": dt.toISOString().split("T")[0],
      NDVI: isSimulatedCloudGap ? null : Number(rawNdvi.toFixed(4)),
    });
  }
  return data;
}

function LayerToggleButton({
  active,
  color,
  label,
  onClick,
}: {
  active: boolean;
  color: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b4d78] ${
        active
          ? "bg-white text-[#061b32] border-slate-300 shadow-xs"
          : "bg-slate-100/70 text-slate-500 border-transparent hover:text-slate-700 hover:bg-slate-100"
      }`}
    >
      <span
        aria-hidden="true"
        className="w-2.5 h-2.5 rounded-full shrink-0"
        style={{
          backgroundColor: active ? color : "#94a3b8",
        }}
      />
      <span>{label}</span>
    </button>
  );
}

export function PhenologicalAnalysis() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [parsedData, setParsedData] = useState<ParsedPoint[]>([]);
  const [ndviKey, setNdviKey] = useState("NDVI");
  const [sgWindow, setSgWindow] = useState(9);
  const [isDragging, setIsDragging] = useState(false);
  const [status, setStatus] = useState<{ msg: string; tone: "idle" | "ok" | "err" }>({
    msg: "Ready for data.",
    tone: "idle",
  });
  const [exportMeta, setExportMeta] = useState<ExportMeta | null>(null);

  // Layer visibility toggles matching HTML tasks
  const [smoothingLayers, setSmoothingLayers] = useState({ sg: true, raw: true });
  const [basicLayers, setBasicLayers] = useState({
    curve: true,
    pos: true,
    sos: true,
    eos: true,
  });
  const [advLayers, setAdvLayers] = useState({
    curve: true,
    greenup: true,
    maturity: true,
    senescence: true,
    dormancy: true,
  });
  const [aucAmpLayers, setAucAmpLayers] = useState({ auc: true, excessAuc: true, amp: true });
  const [metricsViewMode, setMetricsViewMode] = useState<"phases" | "rates">("phases");
  const [seasonFilter, setSeasonFilter] = useState<"ALL" | SeasonType>("ALL");

  // Multi-Year Seasonal Comparison & Anomaly Detection state
  const [comparisonMetric, setComparisonMetric] = useState<ComparisonMetricKey>("auc");
  const [comparisonSeasons, setComparisonSeasons] = useState<Record<SeasonType, boolean>>({
    Kharif: true,
    Rabi: true,
    Zaid: true,
  });

  // Year-range filtering for Multi-Cycle Identification & Seasonal Metrics
  const currentYear = new Date().getUTCFullYear();
  const [cycleStartYear, setCycleStartYear] = useState<number | null>(null);
  const [cycleEndYear, setCycleEndYear] = useState<number | null>(null);
  const [geeFetchStartYear, setGeeFetchStartYear] = useState<number>(() => Math.max(2016, currentYear - 7));
  const [geeFetchEndYear, setGeeFetchEndYear] = useState<number>(() => currentYear);

  // Interactive AI Impact Summary & Multi-year Expansion state
  const [focusLens, setFocusLens] = useState<
    "overview" | "phenology_shifts" | "water_sdg" | "data_gaps"
  >("overview");
  const [aiNarrative, setAiNarrative] = useState<string>("");
  const [aiSource, setAiSource] = useState<string>("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiQuestion, setAiQuestion] = useState("");
  const [expandingYears, setExpandingYears] = useState(false);
  const [isSimulatedDemo, setIsSimulatedDemo] = useState(false);
  const [viewMode, setViewMode] = useState<"standard" | "seasonal_demo">("standard");

  const processData = useCallback(
    (rows: Array<Record<string, unknown>>, meta?: ExportMeta | null) => {
      if (!rows || rows.length === 0) {
        setStatus({ msg: "File is empty.", tone: "err" });
        return;
      }

      const keys = Object.keys(rows[0]);
      if (keys.length < 2) {
        setStatus({ msg: "Data must contain at least 2 columns.", tone: "err" });
        return;
      }

      const detectedNdviKey =
        keys.find((k) => k.toLowerCase() === "ndvi") ||
        keys.find((k) => k.toLowerCase().includes("ndvi")) ||
        keys[1];
      const detectedDateKey =
        keys.find((k) => k.toLowerCase().includes("date") || k.toLowerCase().includes("time")) ||
        keys.find((k) => k !== detectedNdviKey) ||
        keys[0];
      const detectedNdwiKey = keys.find((k) => k.toLowerCase() === "ndwi");
      const detectedNsmiKey = keys.find((k) => k.toLowerCase() === "nsmi");

      const validPoints: ParsedPoint[] = [];
      let nonNullCount = 0;
      rows.forEach((row) => {
        const rawDate = row[detectedDateKey];
        const parsedDate =
          rawDate instanceof Date ? rawDate : new Date(String(rawDate ?? ""));
        if (Number.isNaN(parsedDate.getTime())) return;

        const rawNdviVal = row[detectedNdviKey];
        const parsedNdvi =
          rawNdviVal === null || rawNdviVal === undefined || rawNdviVal === ""
            ? NaN
            : parseFloat(String(rawNdviVal));
        const parsedNdwi = detectedNdwiKey ? parseFloat(String(row[detectedNdwiKey] ?? "")) : NaN;
        const parsedNsmi = detectedNsmiKey ? parseFloat(String(row[detectedNsmiKey] ?? "")) : NaN;

        if (!Number.isNaN(parsedNdvi)) {
          nonNullCount++;
          validPoints.push({
            date: parsedDate,
            ndvi: parsedNdvi,
            ndwi: Number.isNaN(parsedNdwi) ? null : parsedNdwi,
            nsmi: Number.isNaN(parsedNsmi) ? null : parsedNsmi,
            masked: false,
          });
        } else {
          // Preserve missing / cloud-masked observation dates in raw series without inventing fill values
          validPoints.push({
            date: parsedDate,
            ndvi: null,
            ndwi: null,
            nsmi: null,
            masked: true,
          });
        }
      });

      if (nonNullCount === 0) {
        setStatus({ msg: "No valid Date & NDVI rows found in dataset.", tone: "err" });
        return;
      }

      validPoints.sort((a, b) => a.date.getTime() - b.date.getTime());
      const yrList = Array.from(new Set(validPoints.map((p) => p.date.getUTCFullYear()))).sort((a, b) => a - b);
      const minYr = yrList[0];
      const maxYr = yrList[yrList.length - 1];
      setCycleStartYear(minYr);
      setCycleEndYear(maxYr);
      setSeasonFilter("ALL");
      if (maxYr - minYr >= 1) {
        setGeeFetchStartYear(Math.max(2015, minYr));
        setGeeFetchEndYear(maxYr);
      }
      setNdviKey(detectedNdviKey);
      setParsedData(validPoints);
      setExportMeta(meta ?? null);
      setIsSimulatedDemo(Boolean((meta as ExportMeta & { isSimulatedDemo?: boolean })?.isSimulatedDemo));
      setStatus({
        msg: (meta as ExportMeta & { isSimulatedDemo?: boolean })?.isSimulatedDemo
          ? `Loaded ${nonNullCount} SIMULATED DEMO observations (not real Sentinel-2 data).`
          : `Loaded ${nonNullCount} valid / ${validPoints.length} total records${meta?.point ? " from Indices dashboard" : ""}.`,
        tone: "ok",
      });
    },
    []
  );

  // Auto-load exported dataset from Indices tab if available (never auto-load simulated sample data)
  useEffect(() => {
    try {
      const rawExport = localStorage.getItem("exported_phenology_data");
      if (rawExport) {
        const parsed = JSON.parse(rawExport);
        if (Array.isArray(parsed?.data) && parsed.data.length > 0) {
          processData(parsed.data, {
            point: parsed.point,
            geometry: parsed.geometry,
            mode: parsed.mode,
            start_date: parsed.start_date,
            end_date: parsed.end_date,
            indexType: parsed.indexType,
            compareYears: parsed.compareYears,
            compareSeriesMap: parsed.compareSeriesMap,
          });
        }
      }
    } catch {
      // ignore invalid storage payload
    }
  }, [processData]);

  const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
  const MAX_UPLOAD_ROWS = 25000;

  const parseCsvToRecords = (text: string): Array<Record<string, unknown>> => {
    const cleanText = text.replace(/^\uFEFF/, "");
    const matrix: string[][] = [];
    let row: string[] = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText[i];
      if (inQuotes) {
        if (ch === '"') {
          if (cleanText[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && cleanText[i + 1] === "\n") i++;
        row.push(field.trim());
        field = "";
        if (row.some((c) => c !== "")) {
          matrix.push(row);
          if (matrix.length > MAX_UPLOAD_ROWS + 1) {
            throw new Error(`Dataset exceeds ${MAX_UPLOAD_ROWS.toLocaleString()} row limit.`);
          }
        }
        row = [];
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field.trim());
      if (row.some((c) => c !== "")) matrix.push(row);
    }

    if (matrix.length < 2) return [];
    const headers = matrix[0].map((h, idx) => (h ? String(h).trim() : `col_${idx}`));
    return matrix.slice(1, MAX_UPLOAD_ROWS + 1).map((cells) => {
      const record: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        record[h] = cells[idx] ?? "";
      });
      return record;
    });
  };

  const handleFile = async (file: File) => {
    const lowerName = (file.name || "").toLowerCase();
    if (file.size > MAX_UPLOAD_BYTES) {
      setStatus({ msg: "File exceeds 5 MB limit.", tone: "err" });
      return;
    }
    if (lowerName.endsWith(".xls")) {
      setStatus({
        msg: "Legacy .xls files are unsupported. Please re-save as .xlsx or .csv.",
        tone: "err",
      });
      return;
    }
    if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".csv")) {
      setStatus({ msg: "Unsupported file format. Please upload .xlsx or .csv.", tone: "err" });
      return;
    }

    setStatus({ msg: `Reading ${file.name}...`, tone: "idle" });
    try {
      if (lowerName.endsWith(".csv")) {
        const text = await file.text();
        const rows = parseCsvToRecords(text);
        processData(rows, null);
        return;
      }

      const sheetMatrix = await readSheet(file);
      if (!sheetMatrix || sheetMatrix.length < 2) {
        setStatus({ msg: "Spreadsheet contains no data rows.", tone: "err" });
        return;
      }
      if (sheetMatrix.length - 1 > MAX_UPLOAD_ROWS) {
        setStatus({
          msg: `Spreadsheet exceeds ${MAX_UPLOAD_ROWS.toLocaleString()} row limit.`,
          tone: "err",
        });
        return;
      }

      const headers = sheetMatrix[0].map((h, idx) =>
        h !== null && h !== undefined && String(h).trim() !== ""
          ? String(h).trim()
          : `col_${idx}`
      );
      const rows = sheetMatrix.slice(1).map((cells) => {
        const record: Record<string, unknown> = {};
        headers.forEach((h, idx) => {
          record[h] = cells[idx] ?? "";
        });
        return record;
      });
      processData(rows, null);
    } catch (err) {
      setStatus({
        msg: err instanceof Error ? err.message : "Error reading file format.",
        tone: "err",
      });
    }
  };

  const handleDownloadExcelTemplate = async () => {
    try {
      const sheetData = [
        [
          { value: "system:time_start", type: String },
          { value: "ndvi", type: String },
        ],
        [
          { value: "Jan 01, 2021", type: String },
          { value: 0.251, type: Number },
        ],
      ];
      await writeXlsxFile(sheetData, { sheet: "Data" }).toFile("ndvi_template.xlsx");
    } catch {
      setStatus({ msg: "Failed to generate Excel template.", tone: "err" });
    }
  };

  const handleDownloadCsvTemplate = () => {
    const csv = 'system:time_start,ndvi\n"Jan 01, 2021",0.251\n';
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ndvi_template.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleLoadSample = () => {
    processData(generateNoisySample(), { isSimulatedDemo: true } as ExportMeta);
  };

  const handleFetchGeeYearRange = async (startYr: number, endYr: number) => {
    const pt = exportMeta?.point || { lat: 17.025, lng: 81.85 };
    const { start_date, end_date } = buildClampedGeeRange(startYr, endYr);
    setExpandingYears(true);
    try {
      const json = await getTimeseries({
        point: pt,
        start_date,
        end_date,
        index_type: exportMeta?.indexType || "NDVI",
      });
      if (!json.success || !Array.isArray(json.data) || json.data.length === 0) {
        throw new Error(json.error || `No Sentinel-2 observations returned for ${start_date} to ${end_date}.`);
      }
      processData(json.data, {
        ...exportMeta,
        point: pt,
        start_date,
        end_date,
        indexType: exportMeta?.indexType || "NDVI",
      });
    } catch (err) {
      setStatus({
        msg: err instanceof Error ? err.message : "Failed to fetch Sentinel-2 year range via GEE backend.",
        tone: "err",
      });
    } finally {
      setExpandingYears(false);
    }
  };

  const handleExpandExportedToMultiYear = () => {
    const endYr = new Date().getUTCFullYear();
    const startYr = Math.max(2015, endYr - 9);
    setGeeFetchStartYear(startYr);
    setGeeFetchEndYear(endYr);
    handleFetchGeeYearRange(startYr, endYr);
  };

  const handleReset = () => {
    localStorage.removeItem("exported_phenology_data");
    setParsedData([]);
    setExportMeta(null);
    setIsSimulatedDemo(false);
    setCycleStartYear(null);
    setCycleEndYear(null);
    setSeasonFilter("ALL");
    setAiNarrative("");
    setStatus({ msg: "Ready for data.", tone: "idle" });
  };

  // Helper to compute start-to-end shift across >= 2 cycles
  const buildStartToEndDiff = (list: SeasonMetrics[]) => {
    if (list.length < 2) return null;
    const first = list[0];
    const last = list[list.length - 1];
    const cyclicDoyDelta = (d2: number, d1: number) => {
      let diff = d2 - d1;
      if (diff > 182) diff -= 365;
      if (diff < -182) diff += 365;
      return diff;
    };
    const aucPct = first.auc !== 0 ? ((last.auc - first.auc) / first.auc) * 100 : 0;

    return {
      firstLabel: first.label,
      lastLabel: last.label,
      firstSosDate: first.sosDate,
      lastSosDate: last.sosDate,
      sosDoyDeltaDays: cyclicDoyDelta(last.sosDoy, first.sosDoy),
      sosNdviDelta: (last.sos.y - first.sos.y).toFixed(3),
      firstPosDate: first.posDate,
      lastPosDate: last.posDate,
      posDoyDeltaDays: cyclicDoyDelta(last.posDoy, first.posDoy),
      posNdviDelta: (last.pos.y - first.pos.y).toFixed(3),
      firstEosDate: first.eosDate,
      lastEosDate: last.eosDate,
      eosDoyDeltaDays: cyclicDoyDelta(last.eosDoy, first.eosDoy),
      eosNdviDelta: (last.eos.y - first.eos.y).toFixed(3),
      losDeltaDays: last.los - first.los,
      ampDelta: (last.amp - first.amp).toFixed(3),
      aucDelta: (last.auc - first.auc).toFixed(1),
      aucPctChange: aucPct.toFixed(1),
    };
  };

  // --- Computed Series, Start-to-End Shifts, Moisture & Readiness (always smoothed on full series) ---
  const computed = useMemo(() => {
    if (parsedData.length === 0) return null;
    const validPoints = parsedData.filter(
      (d): d is ParsedPoint & { ndvi: number } => typeof d.ndvi === "number" && Number.isFinite(d.ndvi)
    );
    if (validPoints.length === 0) return null;

    const validDates = validPoints.map((d) => d.date);
    const validRawValues = validPoints.map((d) => d.ndvi);

    const availableYears = Array.from(
      new Set(parsedData.map((d) => d.date.getUTCFullYear()))
    ).sort((a, b) => a - b);

    // Guard Savitzky-Golay smoothing & cycle extraction when valid unmasked observations are insufficient
    const availableWindows = [15, 13, 11, 9, 7, 5];
    const effectiveSgWindow =
      validPoints.length < 5
        ? 0
        : validPoints.length >= sgWindow
          ? sgWindow
          : availableWindows.find((w) => w <= validPoints.length) || 5;
    const insufficientObservations = validPoints.length < 5;

    const sgValues =
      effectiveSgWindow >= 5 ? applySavitzkyGolay(validRawValues, effectiveSgWindow) : validRawValues;

    // Raw trace keeps all dates including null masked periods (spanGaps: false)
    const rawData = parsedData.map((d) => ({ x: d.date.getTime(), y: d.ndvi }));
    const sgData =
      effectiveSgWindow >= 5
        ? validPoints.map((d, i) => ({ x: d.date.getTime(), y: sgValues[i] }))
        : [];
    const seasons = insufficientObservations
      ? []
      : extractMultiSeasonPhenology(validDates, sgValues, validPoints, parsedData);

    // Strict scientific raw statistics from unsmoothed valid observations ONLY
    const sortedRaw = [...validRawValues].sort((a, b) => a - b);
    const mid = Math.floor(sortedRaw.length / 2);
    const rawMedianNum =
      sortedRaw.length % 2 === 1 ? sortedRaw[mid] : (sortedRaw[mid - 1] + sortedRaw[mid]) / 2;
    const rawMeanNum = validRawValues.reduce((s, v) => s + v, 0) / validRawValues.length;
    const rawMinNum = sortedRaw[0];
    const rawMaxNum = sortedRaw[sortedRaw.length - 1];
    const maskedObsCount = parsedData.length - validPoints.length;

    const peakNdvi = Math.max(...sgValues).toFixed(3);
    const avgAmp = seasons.length
      ? (seasons.reduce((s, c) => s + c.amp, 0) / seasons.length).toFixed(3)
      : "--";
    const avgLos = seasons.length
      ? Math.round(seasons.reduce((s, c) => s + c.los, 0) / seasons.length)
      : "--";
    const avgAuc = seasons.length
      ? (seasons.reduce((s, c) => s + c.auc, 0) / seasons.length).toFixed(1)
      : "--";

    // Moisture co-variables from Indices export
    const ndwiVals = validPoints.map((p) => p.ndwi).filter((v): v is number => typeof v === "number");
    const nsmiVals = validPoints.map((p) => p.nsmi).filter((v): v is number => typeof v === "number");
    const moistureSummary = {
      meanNdwi: ndwiVals.length
        ? (ndwiVals.reduce((a, b) => a + b, 0) / ndwiVals.length).toFixed(3)
        : null,
      meanNsmi: nsmiVals.length
        ? (nsmiVals.reduce((a, b) => a + b, 0) / nsmiVals.length).toFixed(3)
        : null,
    };

    const startToEndDiff = buildStartToEndDiff(seasons);

    const spanDays =
      (parsedData[parsedData.length - 1].date.getTime() - parsedData[0].date.getTime()) / MS_PER_DAY;
    const readiness = {
      hasMultiYear: seasons.length >= 3,
      hasStartEndPair: seasons.length >= 2,
      hasHighCadence: validPoints.length >= 24 && spanDays / validPoints.length <= 24,
      hasMoisture: nsmiVals.length > 0 || ndwiVals.length > 0,
      cyclesCount: seasons.length,
      spanYears: (spanDays / 365).toFixed(1),
    };

    const dateRangeLabel = `${formatShortDate(parsedData[0].date.getTime())} to ${formatShortDate(
      parsedData[parsedData.length - 1].date.getTime()
    )}`;

    return {
      rawData,
      sgData,
      seasons,
      availableYears,
      insufficientObservations,
      effectiveSgWindow,
      summaryStats: {
        peakNdvi,
        avgAmp,
        avgLos,
        avgAuc,
        rawMean: rawMeanNum.toFixed(4),
        rawMedian: rawMedianNum.toFixed(4),
        rawMin: rawMinNum.toFixed(4),
        rawMax: rawMaxNum.toFixed(4),
        validObsCount: validPoints.length,
        maskedObsCount,
      },
      startToEndDiff,
      moistureSummary,
      readiness,
      dateRangeLabel,
    };
  }, [parsedData, sgWindow]);

  // --- Year-Range & Season-Type Scoped View (no Savitzky-Golay boundary distortion) ---
  const scoped = useMemo(() => {
    if (!computed) return null;
    const years = computed.availableYears;
    const minYr = years[0] ?? currentYear;
    const maxYr = years[years.length - 1] ?? currentYear;
    const rawStart = cycleStartYear ?? minYr;
    const rawEnd = cycleEndYear ?? maxYr;
    const startYr = Math.max(minYr, Math.min(rawStart, rawEnd, maxYr));
    const endYr = Math.min(maxYr, Math.max(rawStart, rawEnd, minYr));
    const isYearFiltered = startYr > minYr || endYr < maxYr;

    const rangeStartMs = Date.UTC(startYr, 0, 1, 0, 0, 0, 0);
    const rangeEndMs = Date.UTC(endYr, 11, 31, 23, 59, 59, 999);

    const rawData = computed.rawData.filter((pt) => pt.x >= rangeStartMs && pt.x <= rangeEndMs);
    const sgData = computed.sgData.filter((pt) => pt.x >= rangeStartMs && pt.x <= rangeEndMs);
    const seasons = computed.seasons.filter((s) => s.year >= startYr && s.year <= endYr);
    const startToEndDiff = buildStartToEndDiff(seasons);

    const seasonCounts = {
      ALL: seasons.length,
      Kharif: seasons.filter((s) => s.seasonType === "Kharif").length,
      Rabi: seasons.filter((s) => s.seasonType === "Rabi").length,
      Zaid: seasons.filter((s) => s.seasonType === "Zaid").length,
    };

    const metricsSeasons =
      seasonFilter === "ALL" ? seasons : seasons.filter((s) => s.seasonType === seasonFilter);

    const mCount = metricsSeasons.length;
    const avg = (fn: (s: SeasonMetrics) => number) =>
      mCount ? metricsSeasons.reduce((acc, s) => acc + fn(s), 0) / mCount : 0;

    const peakSeason = mCount
      ? metricsSeasons.reduce((best, s) => (s.pos.y > best.pos.y ? s : best), metricsSeasons[0])
      : null;

    const ndwiSeasons = metricsSeasons.filter((s) => s.meanNdwi !== null);
    const nsmiSeasons = metricsSeasons.filter((s) => s.meanNsmi !== null);

    const metricsSummary = {
      count: mCount,
      avgTotalAuc: mCount ? avg((s) => s.auc).toFixed(1) : "--",
      avgExcessAuc: mCount ? avg((s) => s.aucAboveBaseline).toFixed(1) : "--",
      avgAmp: mCount ? avg((s) => s.amp).toFixed(3) : "--",
      avgBaseline: mCount ? avg((s) => s.baseline).toFixed(3) : "--",
      avgLos: mCount ? Math.round(avg((s) => s.los)) : "--",
      avgGreenupDays: mCount ? Math.round(avg((s) => s.greenupDays)) : 0,
      avgPlateauDays: mCount ? Math.round(avg((s) => s.plateauDays)) : 0,
      avgSenescenceDays: mCount ? Math.round(avg((s) => s.senescenceDays)) : 0,
      avgGreenupRate: mCount ? avg((s) => s.greenupRate).toFixed(3) : "--",
      avgSenescenceRate: mCount ? avg((s) => s.senescenceRate).toFixed(3) : "--",
      peakLabel: peakSeason ? peakSeason.label : "--",
      peakNdvi: peakSeason ? peakSeason.pos.y.toFixed(3) : "--",
      avgNdwi: ndwiSeasons.length
        ? (ndwiSeasons.reduce((acc, s) => acc + (s.meanNdwi ?? 0), 0) / ndwiSeasons.length).toFixed(3)
        : null,
      avgNsmi: nsmiSeasons.length
        ? (nsmiSeasons.reduce((acc, s) => acc + (s.meanNsmi ?? 0), 0) / nsmiSeasons.length).toFixed(3)
        : null,
    };

    const yearRangeLabel = startYr === endYr ? `${startYr}` : `${startYr}–${endYr}`;

    return {
      minYr,
      maxYr,
      startYr,
      endYr,
      isYearFiltered,
      yearRangeLabel,
      rawData,
      sgData,
      seasons,
      startToEndDiff,
      seasonCounts,
      metricsSeasons,
      metricsSummary,
    };
  }, [computed, cycleStartYear, cycleEndYear, currentYear, seasonFilter]);

  // --- Multi-Year Seasonal Comparison, Cross-Season Baselines & Anomaly Detection ---
  const seasonalComparison = useMemo(() => {
    if (!scoped) return null;
    const list = scoped.seasons;

    const seasonOrder: SeasonType[] = ["Kharif", "Rabi", "Zaid"];
    const bySeason: Record<SeasonType, SeasonMetrics[]> = {
      Kharif: [],
      Rabi: [],
      Zaid: [],
    };
    list.forEach((s) => bySeason[s.seasonType].push(s));

    const calcStd = (vals: number[], mean: number) => {
      if (vals.length < 2) return 0;
      const sumSq = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0);
      return Math.sqrt(sumSq / (vals.length - 1));
    };

    const circularMeanDoy = (doys: number[]) => {
      if (doys.length === 0) return 0;
      let sinSum = 0;
      let cosSum = 0;
      for (const d of doys) {
        const rad = (d / 365) * 2 * Math.PI;
        sinSum += Math.sin(rad);
        cosSum += Math.cos(rad);
      }
      let angle = Math.atan2(sinSum / doys.length, cosSum / doys.length);
      if (angle < 0) angle += 2 * Math.PI;
      return Math.round((angle / (2 * Math.PI)) * 365);
    };

    const cyclicDoyShift = (d: number, ref: number) => {
      let diff = d - ref;
      if (diff > 182) diff -= 365;
      if (diff < -182) diff += 365;
      return Math.round(diff);
    };

    const profiles = seasonOrder.map((sType) => {
      const items = bySeason[sType];
      const count = items.length;
      if (count === 0) {
        return {
          seasonType: sType,
          count: 0,
          firstLabel: "--",
          lastLabel: "--",
          avgPeakNdvi: 0,
          avgMeanNdvi: null as number | null,
          avgAmp: 0,
          avgLos: 0,
          avgAuc: 0,
          avgExcessAuc: 0,
          stdAuc: 0,
          stdPeakNdvi: 0,
          avgSosDoy: 0,
          avgPosDoy: 0,
          avgEosDoy: 0,
          avgValidPct: 0,
          highQualityCount: 0,
          moderateQualityCount: 0,
          lowQualityCount: 0,
        };
      }
      const avgPeakNdvi = items.reduce((a, b) => a + b.pos.y, 0) / count;
      const meanNdviVals = items.map((i) => i.meanNdvi).filter((v): v is number => v !== null);
      const avgMeanNdvi =
        meanNdviVals.length > 0
          ? meanNdviVals.reduce((a, b) => a + b, 0) / meanNdviVals.length
          : null;
      const avgAmp = items.reduce((a, b) => a + b.amp, 0) / count;
      const avgLos = items.reduce((a, b) => a + b.los, 0) / count;
      const avgAuc = items.reduce((a, b) => a + b.auc, 0) / count;
      const avgExcessAuc = items.reduce((a, b) => a + b.aucAboveBaseline, 0) / count;
      const avgValidPct = Math.round(items.reduce((a, b) => a + (100 - b.cloudGapPct), 0) / count);

      return {
        seasonType: sType,
        count,
        firstLabel: items[0].label,
        lastLabel: items[count - 1].label,
        avgPeakNdvi,
        avgMeanNdvi,
        avgAmp,
        avgLos,
        avgAuc,
        avgExcessAuc,
        stdAuc: calcStd(
          items.map((i) => i.auc),
          avgAuc
        ),
        stdPeakNdvi: calcStd(
          items.map((i) => i.pos.y),
          avgPeakNdvi
        ),
        avgSosDoy: circularMeanDoy(items.map((i) => i.sosDoy)),
        avgPosDoy: circularMeanDoy(items.map((i) => i.posDoy)),
        avgEosDoy: circularMeanDoy(items.map((i) => i.eosDoy)),
        avgValidPct,
        highQualityCount: items.filter((i) => i.qualityTier === "High").length,
        moderateQualityCount: items.filter((i) => i.qualityTier === "Moderate").length,
        lowQualityCount: items.filter((i) => i.qualityTier === "Low").length,
      };
    });

    const profileMap: Record<SeasonType, (typeof profiles)[number]> = {
      Kharif: profiles[0],
      Rabi: profiles[1],
      Zaid: profiles[2],
    };

    // Per-cycle anomaly evaluation relative to its own season-type multi-year baseline
    const diagnostics = list.map((s) => {
      const prof = profileMap[s.seasonType];
      const hasBaseline = prof.count >= 2;
      const aucDeltaPct =
        hasBaseline && prof.avgAuc > 1e-6 ? ((s.auc - prof.avgAuc) / prof.avgAuc) * 100 : null;
      const peakDelta = hasBaseline ? s.pos.y - prof.avgPeakNdvi : null;
      const meanNdviDelta =
        hasBaseline && s.meanNdvi !== null && prof.avgMeanNdvi !== null
          ? s.meanNdvi - prof.avgMeanNdvi
          : null;
      const losDeltaDays = hasBaseline ? Math.round(s.los - prof.avgLos) : null;
      const sosShiftDays = hasBaseline ? cyclicDoyShift(s.sosDoy, prof.avgSosDoy) : null;
      const zAuc =
        prof.count >= 3 && prof.stdAuc > 1e-4 ? (s.auc - prof.avgAuc) / prof.stdAuc : null;

      let anomalyStatus: AnomalyStatus = "Normal";
      let anomalyNote = hasBaseline
        ? "Within expected multi-year seasonal variability."
        : `Single ${s.seasonType} cycle in window; load >=2 years for seasonal baseline.`;

      const isLargeAucDrop =
        (aucDeltaPct !== null && aucDeltaPct <= -15) ||
        (zAuc !== null && zAuc <= -1.5) ||
        (peakDelta !== null && peakDelta <= -0.1);
      const isLargeAucSurge =
        (aucDeltaPct !== null && aucDeltaPct >= 15) ||
        (zAuc !== null && zAuc >= 1.5) ||
        (peakDelta !== null && peakDelta >= 0.1);
      const isTimingAnomaly =
        (sosShiftDays !== null && Math.abs(sosShiftDays) >= 20) ||
        (losDeltaDays !== null && Math.abs(losDeltaDays) >= 25);

      if (s.qualityTier === "Low" && (isLargeAucDrop || isLargeAucSurge || !hasBaseline)) {
        anomalyStatus = "Low Confidence";
        anomalyNote = `Sparse observations (${s.cloudGapPct}% masked, max ${s.maxGapDays}d gap); apparent change may reflect cloud gaps.`;
      } else if (isLargeAucDrop) {
        anomalyStatus = "Stress";
        anomalyNote = `AUC ${aucDeltaPct !== null ? `${aucDeltaPct.toFixed(1)}%` : ""} & Peak ${
          peakDelta !== null ? peakDelta.toFixed(3) : ""
        } below ${s.seasonType} baseline (${prof.avgAuc.toFixed(1)} NDVI·d).`;
      } else if (isLargeAucSurge) {
        anomalyStatus = "Surge";
        anomalyNote = `AUC +${aucDeltaPct !== null ? `${aucDeltaPct.toFixed(1)}%` : ""} & Peak +${
          peakDelta !== null ? peakDelta.toFixed(3) : ""
        } above ${s.seasonType} baseline (${prof.avgAuc.toFixed(1)} NDVI·d).`;
      } else if (isTimingAnomaly) {
        anomalyStatus = "Timing Shift";
        const parts: string[] = [];
        if (sosShiftDays !== null && Math.abs(sosShiftDays) >= 20) {
          parts.push(`SOS ${sosShiftDays > 0 ? `+${sosShiftDays}d later` : `${Math.abs(sosShiftDays)}d earlier`}`);
        }
        if (losDeltaDays !== null && Math.abs(losDeltaDays) >= 25) {
          parts.push(`LOS ${losDeltaDays > 0 ? `+${losDeltaDays}d` : `${losDeltaDays}d`}`);
        }
        anomalyNote = `${parts.join(", ")} relative to ${s.seasonType} norm.`;
      }

      return {
        season: s,
        baselineAuc: prof.avgAuc,
        baselinePeak: prof.avgPeakNdvi,
        aucDeltaPct,
        peakDelta,
        meanNdviDelta,
        losDeltaDays,
        sosShiftDays,
        zAuc,
        anomalyStatus,
        anomalyNote,
      };
    });

    // Agricultural Year matrix: align Kharif Y, Rabi Y-(Y+1), Zaid Y+1 into YYYY-YY columns
    const agriMap = new Map<
      number,
      {
        agriStartYear: number;
        agriYearLabel: string;
        Kharif?: SeasonMetrics;
        Rabi?: SeasonMetrics;
        Zaid?: SeasonMetrics;
      }
    >();
    list.forEach((s) => {
      if (!agriMap.has(s.agriStartYear)) {
        agriMap.set(s.agriStartYear, {
          agriStartYear: s.agriStartYear,
          agriYearLabel: s.agriYearLabel,
        });
      }
      const bucket = agriMap.get(s.agriStartYear)!;
      const existing = bucket[s.seasonType];
      if (!existing || s.auc > existing.auc) {
        bucket[s.seasonType] = s;
      }
    });
    const agriMatrix = Array.from(agriMap.values()).sort(
      (a, b) => a.agriStartYear - b.agriStartYear
    );

    const flaggedAnomalies = diagnostics.filter((d) => d.anomalyStatus !== "Normal");
    const activeProfiles = profiles.filter((p) => p.count > 0);
    const strongestSeasonType = activeProfiles.length
      ? activeProfiles.reduce((best, p) => (p.avgPeakNdvi > best.avgPeakNdvi ? p : best), activeProfiles[0])
      : null;
    const weakestSeasonType =
      activeProfiles.length >= 2
        ? activeProfiles.reduce((low, p) => (p.avgPeakNdvi < low.avgPeakNdvi ? p : low), activeProfiles[0])
        : null;

    const bestCycle = list.length
      ? list.reduce((best, s) => (s.auc > best.auc ? s : best), list[0])
      : null;
    const weakestCycle = list.length
      ? list.reduce((low, s) => (s.auc < low.auc ? s : low), list[0])
      : null;

    const qualityCounts = {
      High: list.filter((s) => s.qualityTier === "High").length,
      Moderate: list.filter((s) => s.qualityTier === "Moderate").length,
      Low: list.filter((s) => s.qualityTier === "Low").length,
    };

    return {
      profiles,
      profileMap,
      diagnostics,
      flaggedAnomalies,
      agriMatrix,
      strongestSeasonType,
      weakestSeasonType,
      bestCycle,
      weakestCycle,
      qualityCounts,
    };
  }, [scoped]);

  const handleExportSeasonalCsv = () => {
    if (!scoped || scoped.metricsSeasons.length === 0) return;
    const diagByLabel = new Map(
      (seasonalComparison?.diagnostics ?? []).map((d) => [d.season.label, d])
    );
    const headers = [
      "Cycle",
      "Agricultural Year",
      "Season Type",
      "Peak Year",
      "SOS Date",
      "SOS NDVI",
      "POS Date",
      "POS NDVI (Peak)",
      "EOS Date",
      "EOS NDVI",
      "Mean NDVI (Raw Valid)",
      "Baseline NDVI",
      "Amplitude (dNDVI)",
      "LOS (days)",
      "Green-Up (days)",
      "Plateau (days)",
      "Senescence (days)",
      "Total AUC (NDVI*days)",
      "Excess AUC Above Baseline (NDVI*days)",
      "AUC vs Season Baseline (%)",
      "Anomaly Status",
      "Anomaly Note",
      "Data Quality Tier",
      "Valid Obs In Season",
      "Cloud Masked (%)",
      "Max Gap (days)",
      "Green-Up Rate (dNDVI/10d)",
      "Senescence Drop Rate (dNDVI/10d)",
      "Mean NDWI",
      "Mean NSMI",
    ];
    const rows = scoped.metricsSeasons.map((s) => {
      const diag = diagByLabel.get(s.label);
      return [
        s.label,
        s.agriYearLabel,
        s.seasonType,
        s.year,
        s.sosDate,
        s.sos.y.toFixed(4),
        s.posDate,
        s.pos.y.toFixed(4),
        s.eosDate,
        s.eos.y.toFixed(4),
        s.meanNdvi !== null ? s.meanNdvi.toFixed(4) : "",
        s.baseline.toFixed(4),
        s.amp.toFixed(4),
        s.los,
        s.greenupDays,
        s.plateauDays,
        s.senescenceDays,
        s.auc.toFixed(1),
        s.aucAboveBaseline.toFixed(1),
        diag?.aucDeltaPct !== null && diag?.aucDeltaPct !== undefined
          ? diag.aucDeltaPct.toFixed(1)
          : "",
        diag?.anomalyStatus ?? "Normal",
        diag?.anomalyNote ?? "",
        s.qualityTier,
        s.validObsInSeason,
        s.cloudGapPct,
        s.maxGapDays,
        s.greenupRate.toFixed(4),
        s.senescenceRate.toFixed(4),
        s.meanNdwi !== null ? s.meanNdwi.toFixed(4) : "",
        s.meanNsmi !== null ? s.meanNsmi.toFixed(4) : "",
      ]
        .map(escapeCsvCell)
        .join(",");
    });
    const csvContent = [headers.map(escapeCsvCell).join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `seasonal_phenology_metrics_${scoped.yearRangeLabel}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // --- AI Impact Narrative Evaluation (local quantitative status for SDG metrics) ---
  const impactAnalysis = useMemo(() => {
    if (!computed) return null;
    const seasons = computed.seasons;
    if (seasons.length < 3) {
      return { status: "insufficient" as const, seasonsCount: seasons.length };
    }
    const half = Math.floor(seasons.length / 2);
    const earlySeasons = seasons.slice(0, half);
    const recentSeasons = seasons.slice(half);
    const avgAucEarly =
      earlySeasons.reduce((sum, s) => sum + s.auc, 0) / earlySeasons.length;
    const avgAucRecent =
      recentSeasons.reduce((sum, s) => sum + s.auc, 0) / recentSeasons.length;
    const percentChange = ((avgAucRecent - avgAucEarly) / avgAucEarly) * 100;

    return {
      status:
        percentChange > 3
          ? ("improvement" as const)
          : percentChange >= -3
          ? ("stable" as const)
          : ("decline" as const),
      percentChange,
      earlyRange: `${earlySeasons[0].label}–${earlySeasons[earlySeasons.length - 1].label}`,
      recentRange: `${recentSeasons[0].label}–${recentSeasons[recentSeasons.length - 1].label}`,
    };
  }, [computed]);

  const fetchAiImpactSummary = useCallback(
    async (lensOverride?: typeof focusLens, questionOverride?: string) => {
      if (!computed) return;
      const activeLens = lensOverride || focusLens;
      const activeSeasons = scoped?.isYearFiltered ? scoped.seasons : computed.seasons;
      const activeDiff = scoped?.isYearFiltered ? scoped.startToEndDiff : computed.startToEndDiff;
      const activeDateLabel = scoped?.isYearFiltered
        ? `${scoped.startYr}-01-01 to ${scoped.endYr}-12-31 (filtered from ${computed.dateRangeLabel})`
        : computed.dateRangeLabel;

      setAiLoading(true);
      try {
        const json = await getPhenologyImpactSummary({
          exportMeta: exportMeta
            ? {
                point: exportMeta.point,
                start_date: exportMeta.start_date,
                end_date: exportMeta.end_date,
                indexType: exportMeta.indexType,
              }
            : null,
          summaryStats: computed.summaryStats,
          seasons: activeSeasons.map((s) => ({
            label: s.label,
            sosDate: s.sosDate,
            posDate: s.posDate,
            eosDate: s.eosDate,
            sosNdvi: s.sos.y.toFixed(3),
            posNdvi: s.pos.y.toFixed(3),
            eosNdvi: s.eos.y.toFixed(3),
            los: s.los,
            amp: s.amp,
            auc: s.auc,
          })),
          startToEndDiff: activeDiff,
          readiness: computed.readiness,
          focusLens: activeLens,
          customQuestion: questionOverride || "",
          rawCount: parsedData.length,
          dateRangeLabel: activeDateLabel,
          moistureSummary: computed.moistureSummary,
        });
        if (json.success && json.narrative) {
          setAiNarrative(json.narrative);
          setAiSource(json.source || "telemetry-synthesizer");
        }
      } catch {
        setAiNarrative("Unable to reach AI impact evaluation service.");
      } finally {
        setAiLoading(false);
      }
    },
    [computed, scoped, exportMeta, focusLens, parsedData.length]
  );

  // Automatically generate AI narrative when dataset or smoothing changes
  useEffect(() => {
    if (computed) {
      fetchAiImpactSummary(focusLens, "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedData, sgWindow]);

  // --- Chart.js Shared Options (Jal Sanchay Light Institutional Theme) ---
  const sharedTimeOptions: ChartOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { mode: "index", intersect: false },
      },
      interaction: { mode: "index", intersect: false },
      scales: {
        x: {
          type: "time",
          time: { displayFormats: { month: "MMM yyyy" } },
          grid: { color: "#e2e8f0" },
          ticks: {
            color: "#475569",
            font: { family: "'JetBrains Mono', monospace", size: 11 },
          },
          title: {
            display: true,
            text: "Date",
            color: "#64748b",
            font: { size: 11, weight: 600 },
          },
        },
        y: {
          grid: { color: "#e2e8f0" },
          ticks: {
            color: "#475569",
            font: { family: "'JetBrains Mono', monospace", size: 11 },
          },
          title: {
            display: true,
            text: "NDVI (Unitless)",
            color: "#64748b",
            font: { size: 11, weight: 600 },
          },
        },
      },
    }),
    []
  );

  const scatterHoverOptions: ChartOptions = useMemo(
    () => ({
      ...sharedTimeOptions,
      plugins: {
        legend: { display: false },
        tooltip: { mode: "nearest", intersect: true },
      },
    }),
    [sharedTimeOptions]
  );

  return (
    <div
      className="min-h-[calc(100vh-62px)] sm:min-h-[calc(100vh-70px)] bg-[#f4f8f7] text-[#061b32] pb-12 sm:pb-16"
      style={{ fontFamily: "'Plus Jakarta Sans', Arial, sans-serif" }}
    >
      <div className="max-w-[1240px] mx-auto px-3.5 sm:px-8 pt-4 sm:pt-8">
        {/* Mode Switcher Bar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 mb-4 sm:mb-5 bg-white border border-slate-200 rounded-xl px-3 py-2 sm:px-4 sm:py-2.5 shadow-xs">
          <div className="hidden sm:flex items-center gap-2 text-xs text-[#536878]">
            <Globe2 className="w-4 h-4 text-[#059669]" />
            <span>
              Switch between core phenology analysis and the standalone seasonal comparison demo:
            </span>
          </div>
          <div className="flex items-center overflow-x-auto max-w-full w-full sm:w-auto bg-[#f4f8f7] border border-slate-200 rounded-lg p-1 gap-1">
            <button
              type="button"
              onClick={() => setViewMode("standard")}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                viewMode === "standard"
                  ? "bg-white text-[#061b32] shadow-xs border border-slate-200"
                  : "text-[#536878] hover:text-[#061b32]"
              }`}
            >
              Standard Phenology
            </button>
            <button
              type="button"
              onClick={() => setViewMode("seasonal_demo")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                viewMode === "seasonal_demo"
                  ? "bg-[#0b4d78] text-white shadow-xs"
                  : "text-[#0b4d78] hover:bg-white"
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Seasonal Comparison Demo</span>
            </button>
          </div>
        </div>

        {/* Shared hidden file input for .xlsx / .csv uploads */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
            e.target.value = "";
          }}
        />

        {viewMode === "standard" && (
          <>
        {/* Top Header */}
        <header className="flex flex-col xl:flex-row xl:items-end justify-between gap-6 border-b border-slate-200 pb-6 mb-7">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5 mb-2.5 text-xs">
              <Link
                to="/dashboard"
                className="inline-flex items-center gap-1.5 font-semibold text-[#0b4d78] hover:text-[#061b32] transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Indices Dashboard</span>
              </Link>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="font-medium text-[#536878]">
                Agri-Intelligence &amp; Phenology Workspace
              </span>
            </div>

            <h1
              className="text-2xl sm:text-[2rem] font-bold text-[#061b32] m-0 leading-tight tracking-tight"
              style={{ fontFamily: "Georgia, serif", textWrap: "balance" }}
            >
              Universal NDVI Multi-Cycle Phenology
            </h1>
            <p className="text-sm text-[#536878] mt-2 leading-relaxed m-0">
              Upload a 2-column dataset or inspect exported Indices series. Applies Savitzky-Golay
              filtering and extracts multi-season PhenoFit stages, AUC, Amplitude, LOS, and SDG
              impact narratives.
            </p>

            {exportMeta && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[#0b4d78] font-medium tabular-nums">
                <span>Active Export: {exportMeta.indexType || "NDVI"}</span>
                {exportMeta.point && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {exportMeta.point.lat.toFixed(4)}°N, {exportMeta.point.lng.toFixed(4)}°E
                    </span>
                  </>
                )}
                {exportMeta.start_date && exportMeta.end_date && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {exportMeta.start_date} to {exportMeta.end_date}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Upload & Sample Action Cluster */}
          <div className="flex flex-col items-start xl:items-end gap-2.5 shrink-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragEnter={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.[0]) {
                    handleFile(e.dataTransfer.files[0]);
                  }
                }}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-dashed text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  isDragging
                    ? "border-[#0b4d78] bg-[#e6f2f8] text-[#061b32]"
                    : "border-slate-300 bg-white text-[#536878] hover:border-[#0b4d78] hover:text-[#061b32]"
                }`}
              >
                <Upload className="w-4 h-4 text-[#0b4d78]" />
                <span>Drop .xlsx / .csv</span>
              </div>

              <button
                type="button"
                onClick={handleLoadSample}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer shadow-xs"
                title="Load mathematically generated demonstration series (NOT real satellite data)"
              >
                <Database className="w-3.5 h-3.5" />
                <span>Load Simulated Demo Data</span>
              </button>

              {parsedData.length > 0 && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                  title="Clear current dataset"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-[#536878]">
              <span>Format Templates:</span>
              <button
                type="button"
                onClick={handleDownloadExcelTemplate}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:border-[#0b4d78] hover:text-[#061b32] text-xs font-medium transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#2d9b6f]" />
                <span>Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadCsvTemplate}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:border-[#0b4d78] hover:text-[#061b32] text-xs font-medium transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[#0b4d78]" />
                <span>CSV (.csv)</span>
              </button>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  status.tone === "ok"
                    ? "text-[#059669] font-semibold"
                    : status.tone === "err"
                    ? "text-red-600 font-semibold"
                    : "text-[#536878]"
                }`}
              >
                {status.msg}
              </span>
            </div>
          </div>
        </header>

        {/* Empty State / Format Requirements Panel */}
        {!computed && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs">
            <h2 className="text-lg font-semibold text-[#061b32] m-0">
              Format Requirements (2 Columns)
            </h2>
            <p className="text-xs text-[#536878] mt-1 mb-4">
              Headers do not have to match verbatim. The parser auto-detects the Date and NDVI
              columns, or you can click Load Sample Multi-Year Data above.
            </p>
            <div className="overflow-x-auto max-w-md">
              <table className="w-full border-collapse text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2 px-3 font-semibold uppercase tracking-wide">
                      system:time_start
                    </th>
                    <th className="text-left py-2 px-3 font-semibold uppercase tracking-wide text-[#059669]">
                      NDVI
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-slate-100">
                    <td className="py-2 px-3 text-[#061b32]">Jan 15, 2021</td>
                    <td className="py-2 px-3 text-[#059669] font-medium">0.151</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 text-[#061b32]">Feb 02, 2021</td>
                    <td className="py-2 px-3 text-[#059669] font-medium">0.182</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        )}
          </>
        )}

        {/* Standalone Multi-Year Seasonal Comparison & Anomaly Detection Demo Header & Empty State */}
        {viewMode === "seasonal_demo" && (
          <>
            <header className="flex flex-col xl:flex-row xl:items-end justify-between gap-6 border-b border-slate-200 pb-6 mb-7">
              <div className="max-w-2xl">
                <div className="flex flex-wrap items-center gap-2.5 mb-2.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode("standard")}
                    className="inline-flex items-center gap-1.5 font-semibold text-[#0b4d78] hover:text-[#061b32] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Standard Phenology</span>
                  </button>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="font-medium text-[#536878]">Standalone Demo Module</span>
                </div>

                <h1
                  className="text-2xl sm:text-[2rem] font-bold text-[#061b32] m-0 leading-tight tracking-tight"
                  style={{ fontFamily: "Georgia, serif", textWrap: "balance" }}
                >
                  Multi-Year Seasonal Comparison &amp; Anomaly Detection
                </h1>
                <p className="text-sm text-[#536878] mt-2 leading-relaxed m-0">
                  Compare Kharif, cross-year Rabi (e.g. Rabi 2024–25), and Zaid seasons across
                  multiple years using SOS, POS, EOS, LOS, Peak NDVI, Mean NDVI, Amplitude, AUC,
                  anomaly flags, and data-quality indicators.
                </p>

                {exportMeta && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[#0b4d78] font-medium tabular-nums">
                    <span>Active Export: {exportMeta.indexType || "NDVI"}</span>
                    {exportMeta.point && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {exportMeta.point.lat.toFixed(4)}°N, {exportMeta.point.lng.toFixed(4)}°E
                        </span>
                      </>
                    )}
                    {exportMeta.start_date && exportMeta.end_date && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {exportMeta.start_date} to {exportMeta.end_date}
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col items-stretch sm:items-start xl:items-end gap-2.5 w-full xl:w-auto shrink-0">
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-dashed border-slate-300 bg-white hover:border-[#0b4d78] text-[#536878] hover:text-[#061b32] text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#0b4d78]" />
                    <span>Upload .xlsx / .csv</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleExpandExportedToMultiYear}
                    disabled={expandingYears}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors shadow-xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${expandingYears ? "animate-spin" : ""}`} />
                    <span>{expandingYears ? "Fetching Sentinel-2..." : "Fetch Real Multi-Year"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleLoadSample}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors shadow-xs"
                    title="Load mathematically generated demonstration series (NOT real satellite data)"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>Load Simulated Demo Data</span>
                  </button>

                  {parsedData.length > 0 && (
                    <button
                      type="button"
                      onClick={handleReset}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>

                {computed && computed.availableYears.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#536878]">
                    <CalendarRange className="w-3.5 h-3.5 text-[#0b4d78]" />
                    <span>Comparison Window:</span>
                    <select
                      value={cycleStartYear ?? computed.availableYears[0]}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setCycleStartYear(val);
                        if (cycleEndYear !== null && val > cycleEndYear) setCycleEndYear(val);
                      }}
                      className="px-2 py-1 rounded border border-slate-300 bg-white font-mono text-[#061b32] cursor-pointer"
                    >
                      {computed.availableYears.map((yr) => (
                        <option key={`demo-start-${yr}`} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                    <span>to</span>
                    <select
                      value={cycleEndYear ?? computed.availableYears[computed.availableYears.length - 1]}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setCycleEndYear(val);
                        if (cycleStartYear !== null && val < cycleStartYear) setCycleStartYear(val);
                      }}
                      className="px-2 py-1 rounded border border-slate-300 bg-white font-mono text-[#061b32] cursor-pointer"
                    >
                      {computed.availableYears.map((yr) => (
                        <option key={`demo-end-${yr}`} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <span
                  className={`font-mono text-xs tabular-nums ${
                    status.tone === "ok"
                      ? "text-[#059669] font-semibold"
                      : status.tone === "err"
                        ? "text-red-600 font-semibold"
                        : "text-[#536878]"
                  }`}
                >
                  {status.msg}
                </span>
              </div>
            </header>

            {(!computed || !seasonalComparison) && (
              <section className="bg-white border border-slate-200 rounded-xl p-8 text-center shadow-xs mb-6">
                <BarChart3 className="w-8 h-8 text-[#0b4d78] mx-auto mb-3" />
                <h2 className="text-lg font-semibold text-[#061b32] m-0">
                  No Multi-Year Phenology Dataset Loaded Yet
                </h2>
                <p className="text-xs text-[#536878] mt-1.5 mb-5 max-w-lg mx-auto leading-relaxed">
                  Fetch real Sentinel-2 multi-year observations, upload a CSV/XLSX time series, or
                  load simulated demo data above to inspect cross-year Kharif, Rabi (e.g. Rabi
                  2024–25), and Zaid comparisons with anomaly detection.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleExpandExportedToMultiYear}
                    disabled={expandingYears}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${expandingYears ? "animate-spin" : ""}`} />
                    <span>{expandingYears ? "Fetching..." : "Fetch Real Multi-Year Series"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadSample}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] text-white text-xs font-semibold cursor-pointer"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>Load Simulated Demo Data</span>
                  </button>
                </div>
              </section>
            )}
          </>
        )}

        {/* Explicit Banner when Simulated Demo Data is Loaded */}
        {isSimulatedDemo && (
          <div className="mb-6 bg-amber-50 border-2 border-amber-400 rounded-xl p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 leading-relaxed">
              <strong className="text-sm font-bold block">
                SIMULATED DEMO DATA — NOT REAL SENTINEL-2 OBSERVATIONS
              </strong>
              <span>
                You are inspecting mathematically generated sample values for algorithm demonstration.
                Export real Google Earth Engine observations from the Indices dashboard or upload a
                Sentinel-2 CSV/XLSX dataset for genuine analysis.
              </span>
            </div>
          </div>
        )}

        {/* Analysis Tasks 1 - 5 */}
        {computed && (
          <div className="space-y-6">
            {viewMode === "standard" && (
              <>
            {computed.insufficientObservations && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-2.5 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Insufficient unmasked observations ({computed.summaryStats.validObsCount} valid,{" "}
                  {computed.summaryStats.maskedObsCount} cloud-masked) to run Savitzky-Golay smoothing
                  or extract SOS/POS/EOS phenological cycles (minimum 5 valid observations required).
                  Raw statistics below remain strictly accurate.
                </span>
              </div>
            )}
            {/* Summary Metrics Strip (Scientific Raw Statistics vs. SG Smoothed Phenology) */}
            <section className="space-y-3">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
                  <div className="text-xs font-medium text-[#536878]">Crop Cycles Detected</div>
                  <div className="text-2xl font-bold text-[#061b32] mt-1.5 font-mono tabular-nums">
                    {computed.seasons.length}
                  </div>
                  <div className="text-xs text-[#536878] mt-1 tabular-nums">
                    {computed.summaryStats.validObsCount} valid / {parsedData.length} dates (
                    {computed.summaryStats.maskedObsCount} masked)
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
                  <div className="text-xs font-medium text-[#536878]">Peak Smoothed NDVI</div>
                  <div className="text-2xl font-bold text-[#059669] mt-1.5 font-mono tabular-nums">
                    {computed.summaryStats.peakNdvi}
                  </div>
                  <div className="text-xs text-[#536878] mt-1">Savitzky-Golay filtered</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
                  <div className="text-xs font-medium text-[#536878]">Mean Amplitude &amp; LOS</div>
                  <div className="text-2xl font-bold text-[#0b4d78] mt-1.5 font-mono tabular-nums">
                    {computed.summaryStats.avgAmp}
                  </div>
                  <div className="text-xs text-[#536878] mt-1 tabular-nums">
                    Avg LOS: {computed.summaryStats.avgLos} days
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
                  <div className="text-xs font-medium text-[#536878]">Mean Seasonal AUC</div>
                  <div className="text-2xl font-bold text-[#061b32] mt-1.5 font-mono tabular-nums">
                    {computed.summaryStats.avgAuc}
                  </div>
                  <div className="text-xs text-[#536878] mt-1">NDVI·days biomass integral</div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
                <div>
                  <span className="font-sans text-[#536878] block text-[11px]">Raw Mean NDVI</span>
                  <strong className="text-[#061b32] text-sm">{computed.summaryStats.rawMean}</strong>
                </div>
                <div>
                  <span className="font-sans text-[#536878] block text-[11px]">Raw Median NDVI</span>
                  <strong className="text-[#0b4d78] text-sm">{computed.summaryStats.rawMedian}</strong>
                </div>
                <div>
                  <span className="font-sans text-[#536878] block text-[11px]">Raw Min / Max</span>
                  <strong className="text-[#061b32] text-sm">
                    {computed.summaryStats.rawMin} / {computed.summaryStats.rawMax}
                  </strong>
                </div>
                <div>
                  <span className="font-sans text-[#536878] block text-[11px]">Valid Observations</span>
                  <strong className="text-[#059669] text-sm">{computed.summaryStats.validObsCount}</strong>
                </div>
                <div>
                  <span className="font-sans text-[#536878] block text-[11px]">Missing / Cloud Masked</span>
                  <strong className="text-amber-700 text-sm">{computed.summaryStats.maskedObsCount}</strong>
                </div>
              </div>
            </section>

            {/* Interactive AI-Based Auto-Generated Impact Summary & SDG Alignment */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                    Auto-Generated Impact Summary &amp; SDG Alignment
                  </h2>
                  <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                    Interactive AI evaluation tailored to the{" "}
                    {exportMeta?.point
                      ? `exported point (${exportMeta.point.lat.toFixed(4)}°N, ${exportMeta.point.lng.toFixed(4)}°E)`
                      : "loaded dataset"}
                    , inspecting seasonal SOS/POS/EOS progression, readiness prerequisites, and SDG alignment.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {exportMeta?.point && !computed.readiness.hasMultiYear && (
                    <button
                      type="button"
                      onClick={handleExpandExportedToMultiYear}
                      disabled={expandingYears}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {expandingYears ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CalendarRange className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {expandingYears
                          ? "Fetching Sentinel-2 Series..."
                          : "Expand Exported Point (Up to 10 Yrs)"}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => fetchAiImpactSummary(focusLens, "")}
                    disabled={aiLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:border-[#0b4d78] text-[#061b32] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${aiLoading ? "animate-spin" : ""}`} />
                    <span>Regenerate Summary</span>
                  </button>
                </div>
              </div>

              {/* Data Readiness & Prerequisite Detector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 mb-4">
                <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                  {computed.readiness.hasMultiYear ? (
                    <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs leading-snug">
                    <div className="font-semibold text-[#061b32]">Multi-Year Span</div>
                    <div className="text-[#536878] tabular-nums mt-0.5">
                      {computed.readiness.cyclesCount} cycles ({computed.readiness.spanYears} yrs ·
                      need ≥3)
                    </div>
                  </div>
                </div>

                <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                  {computed.readiness.hasHighCadence ? (
                    <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs leading-snug">
                    <div className="font-semibold text-[#061b32]">Observation Cadence</div>
                    <div className="text-[#536878] tabular-nums mt-0.5">
                      {parsedData.length} scenes loaded (need ≥24)
                    </div>
                  </div>
                </div>

                <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                  {computed.readiness.hasStartEndPair ? (
                    <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs leading-snug">
                    <div className="font-semibold text-[#061b32]">SOS / POS / EOS Pairs</div>
                    <div className="text-[#536878] tabular-nums mt-0.5">
                      {computed.readiness.hasStartEndPair
                        ? "Start-to-End shift ready"
                        : "Need ≥2 cycles for diff"}
                    </div>
                  </div>
                </div>

                <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                  {computed.readiness.hasMoisture ? (
                    <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs leading-snug">
                    <div className="font-semibold text-[#061b32]">Moisture Co-Variables</div>
                    <div className="text-[#536878] tabular-nums mt-0.5">
                      {computed.readiness.hasMoisture
                        ? `NSMI ${computed.moistureSummary.meanNsmi ?? "--"} · NDWI ${computed.moistureSummary.meanNdwi ?? "--"}`
                        : "Export from Indices for NSMI"}
                    </div>
                  </div>
                </div>
              </div>

              {/* Interactive Focus Lens Tabs */}
              <div className="flex flex-wrap items-center gap-1.5 mb-3">
                {[
                  { id: "overview", label: "Executive Summary" },
                  { id: "phenology_shifts", label: "SOS · POS · EOS Shifts" },
                  { id: "water_sdg", label: "Water & SDG Evidence" },
                  { id: "data_gaps", label: "Requirements & Gaps" },
                ].map((tab) => {
                  const active = focusLens === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setFocusLens(tab.id as typeof focusLens);
                        fetchAiImpactSummary(tab.id as typeof focusLens, "");
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200 cursor-pointer border whitespace-nowrap ${
                        active
                          ? "bg-[#061b32] text-white border-[#061b32] shadow-xs"
                          : "bg-white text-[#536878] border-slate-200 hover:border-[#0b4d78] hover:text-[#061b32]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {/* AI Narrative Output + Interactive Follow-Up Bar */}
              <div className="bg-[#f4f8f7] border border-slate-200 rounded-xl p-5 space-y-4">
                {aiLoading ? (
                  <div className="flex items-center gap-2.5 text-sm text-[#536878] py-2">
                    <RefreshCw className="w-4 h-4 animate-spin text-[#0b4d78]" />
                    <span>Analyzing exported phenological shifts and SDG evidence...</span>
                  </div>
                ) : aiNarrative ? (
                  <div key={focusLens} className="animate-tabSwitch">
                    <FormattedNarrative text={aiNarrative} />
                  </div>
                ) : (
                  <div className="text-xs text-[#536878]">Generating impact evaluation...</div>
                )}

                {/* Ask AI about exported phenology */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!aiQuestion.trim() || aiLoading) return;
                    fetchAiImpactSummary(focusLens, aiQuestion.trim());
                  }}
                  className="flex flex-wrap sm:flex-nowrap items-center gap-2 pt-3 border-t border-slate-200"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#0b4d78] shrink-0">
                    <Bot className="w-4 h-4" />
                    <span>Ask AI:</span>
                  </div>
                  <input
                    type="text"
                    value={aiQuestion}
                    onChange={(e) => setAiQuestion(e.target.value)}
                    placeholder="Ask about SOS/POS/EOS changes, farm pond impact, or missing data..."
                    className="flex-1 w-full min-w-0 px-3 py-2 rounded-lg border border-slate-300 bg-white text-base sm:text-xs text-[#061b32] focus:outline-none focus:border-[#0b4d78]"
                  />
                  <button
                    type="submit"
                    disabled={aiLoading || !aiQuestion.trim()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Analyze</span>
                  </button>
                </form>

                {/* Dynamic Telemetry-Grounded SDG Alignment Grid */}
                <div className="pt-4 border-t border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h3 className="text-sm font-semibold text-[#061b32] m-0">
                      Sustainable Development Goals (SDGs) Alignment
                    </h3>
                    <span className="text-xs font-mono tabular-nums text-[#536878]">
                      {aiSource === "gemini-4-hydrogen" ? "Gemini AI Grounded" : "Telemetry Grounded"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex items-start gap-2.5">
                      <Sprout className="w-4 h-4 text-[#dc2626] shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed text-[#1e293b]">
                        <strong className="text-[#061b32]">SDG 2 · Zero Hunger:</strong> Mean
                        seasonal AUC is{" "}
                        <strong className="font-mono tabular-nums">
                          {computed.summaryStats.avgAuc}
                        </strong>{" "}
                        {computed.startToEndDiff
                          ? `(${Number(computed.startToEndDiff.aucPctChange) >= 0 ? "+" : ""}${computed.startToEndDiff.aucPctChange}% from ${computed.startToEndDiff.firstLabel} to ${computed.startToEndDiff.lastLabel}), quantifying crop biomass output.`
                          : "representing seasonal standing biomass productivity."}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex items-start gap-2.5">
                      <Droplets className="w-4 h-4 text-[#0284c7] shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed text-[#1e293b]">
                        <strong className="text-[#061b32]">
                          SDG 6 · Clean Water &amp; Sanitation:
                        </strong>{" "}
                        {computed.moistureSummary.meanNsmi
                          ? `Mean 20m SWIR moisture index NSMI ${computed.moistureSummary.meanNsmi} (proxy, not direct root-zone soil moisture) and 10m surface water NDWI ${computed.moistureSummary.meanNdwi} indicate observed surface spectral wetness.`
                          : "Export companion NDWI (10m) & NSMI (20m) from the Indices tab to inspect surface water & SWIR moisture proxies."}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex items-start gap-2.5">
                      <CloudSun className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed text-[#1e293b]">
                        <strong className="text-[#061b32]">SDG 13 · Climate Action:</strong>{" "}
                        Average Length of Season is{" "}
                        <strong className="font-mono tabular-nums">
                          {computed.summaryStats.avgLos} days
                        </strong>{" "}
                        {computed.startToEndDiff
                          ? `(shifted ${computed.startToEndDiff.losDeltaDays >= 0 ? "+" : ""}${computed.startToEndDiff.losDeltaDays} days start-to-end). Observed multi-season shifts should be paired with rainfall & control plots before attributing pond impact.`
                          : "measuring growing-season duration across detected cycles."}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex items-start gap-2.5">
                      <Trees className="w-4 h-4 text-[#16a34a] shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed text-[#1e293b]">
                        <strong className="text-[#061b32]">SDG 15 · Life on Land:</strong> Peak
                        smoothed NDVI reaches{" "}
                        <strong className="font-mono tabular-nums">
                          {computed.summaryStats.peakNdvi}
                        </strong>{" "}
                        {impactAnalysis && impactAnalysis.status !== "insufficient"
                          ? `with ${impactAnalysis.percentChange >= 0 ? "+" : ""}${impactAnalysis.percentChange.toFixed(1)}% early-vs-recent biomass change across ${impactAnalysis.earlyRange} vs ${impactAnalysis.recentRange}.`
                          : "reflecting vegetative land-cover canopy density."}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Noise Reduction (Savitzky-Golay Filter) */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs">
              <div className="mb-4">
                <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                  Noise Reduction (Savitzky-Golay Filter)
                </h2>
                <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                  Isolates true vegetative signal from atmospheric and cloud noise over the full time
                  series.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-2.5 mb-5">
                <div className="flex flex-wrap items-center gap-2">
                  <LayerToggleButton
                    active={smoothingLayers.sg}
                    color="#0284c7"
                    label="SG Filtered"
                    onClick={() => setSmoothingLayers((s) => ({ ...s, sg: !s.sg }))}
                  />
                  <LayerToggleButton
                    active={smoothingLayers.raw}
                    color="#10b981"
                    label="Raw Data"
                    onClick={() => setSmoothingLayers((s) => ({ ...s, raw: !s.raw }))}
                  />
                </div>

                <div className="hidden sm:block w-px h-5 bg-slate-300" />

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-3 flex-1 w-full sm:min-w-[220px] sm:max-w-sm">
                  <label
                    htmlFor="sgWindowSlider"
                    className="text-xs font-semibold text-[#061b32] whitespace-nowrap"
                  >
                    SG Window Size:
                  </label>
                  <input
                    id="sgWindowSlider"
                    type="range"
                    min={5}
                    max={15}
                    step={2}
                    value={sgWindow}
                    onChange={(e) => setSgWindow(Number(e.target.value))}
                    className="flex-1 min-w-[100px] accent-[#0b4d78] cursor-pointer"
                  />
                  <span className="font-mono text-xs tabular-nums bg-white border border-slate-200 px-2.5 py-1 rounded text-[#061b32] whitespace-nowrap">
                    {sgWindow} points
                  </span>
                </div>
              </div>

              <div className="relative h-[260px] sm:h-[340px] w-full">
                <Chart
                  type="line"
                  data={
                    {
                      datasets: [
                        {
                          label: "SG Filtered",
                          data: computed.sgData,
                          borderColor: "#0284c7",
                          borderWidth: 2.8,
                          pointRadius: 0,
                          fill: false,
                          tension: 0.4,
                          hidden: !smoothingLayers.sg,
                        },
                        {
                          label: `Raw ${ndviKey} (Gaps Preserved)`,
                          data: computed.rawData,
                          borderColor: "rgba(16, 185, 129, 0.55)",
                          backgroundColor: "rgba(16, 185, 129, 0.08)",
                          borderWidth: 1.5,
                          borderDash: [5, 5],
                          pointBackgroundColor: "rgba(16, 185, 129, 0.85)",
                          pointRadius: 2.5,
                          spanGaps: false,
                          fill: false,
                          tension: 0.1,
                          hidden: !smoothingLayers.raw,
                        },
                      ],
                    } as ChartData<"line">
                  }
                  options={sharedTimeOptions as ChartOptions<"line">}
                />
              </div>
            </section>

            {/* Multi-Cycle Identification (SOS, POS, EOS) */}
            {scoped && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                      Multi-Cycle Identification (SOS, POS, EOS)
                    </h2>
                    <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                      Identifies independent crop cycles smoothed over the full series, scoped to your
                      selected year window. POS = Peak, SOS = Start (20% amp), EOS = End (20% amp).
                    </p>
                  </div>
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#f4f8f7] border border-slate-200 text-xs font-mono tabular-nums text-[#061b32]">
                    <span className="font-sans font-semibold text-[#0b4d78]">
                      Showing {scoped.seasons.length} of {computed.seasons.length} cycles
                    </span>
                    <span className="text-slate-300">|</span>
                    <span>{scoped.yearRangeLabel}</span>
                  </div>
                </div>

                {/* Specific Analysis Year Range Controls (+ GEE Custom Year Fetch if point loaded) */}
                <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-3 mb-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#061b32]">
                        <CalendarRange className="w-3.5 h-3.5 text-[#0b4d78]" />
                        <span>Analysis Year Range:</span>
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-xs text-[#536878]">
                        <span>From</span>
                        <select
                          aria-label="Multi-cycle start year"
                          value={scoped.startYr}
                          onChange={(e) => {
                            const nextStart = Number(e.target.value);
                            setCycleStartYear(nextStart);
                            if (nextStart > scoped.endYr) setCycleEndYear(nextStart);
                          }}
                          className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-mono font-semibold text-[#061b32] focus:outline-none focus:border-[#0b4d78] cursor-pointer"
                        >
                          {computed.availableYears.map((yr) => (
                            <option key={yr} value={yr}>
                              {yr}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-xs text-[#536878]">
                        <span>To</span>
                        <select
                          aria-label="Multi-cycle end year"
                          value={scoped.endYr}
                          onChange={(e) => {
                            const nextEnd = Number(e.target.value);
                            setCycleEndYear(nextEnd);
                            if (nextEnd < scoped.startYr) setCycleStartYear(nextEnd);
                          }}
                          className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-mono font-semibold text-[#061b32] focus:outline-none focus:border-[#0b4d78] cursor-pointer"
                        >
                          {computed.availableYears.map((yr) => (
                            <option key={yr} value={yr}>
                              {yr}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCycleStartYear(scoped.minYr);
                          setCycleEndYear(scoped.maxYr);
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                          !scoped.isYearFiltered
                            ? "bg-[#061b32] text-white border-[#061b32]"
                            : "bg-white text-[#536878] border-slate-300 hover:border-[#0b4d78] hover:text-[#061b32]"
                        }`}
                      >
                        All ({scoped.minYr}–{scoped.maxYr})
                      </button>
                      {scoped.maxYr - scoped.minYr >= 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            setCycleStartYear(Math.max(scoped.minYr, scoped.maxYr - 2));
                            setCycleEndYear(scoped.maxYr);
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                            scoped.startYr === Math.max(scoped.minYr, scoped.maxYr - 2) &&
                            scoped.endYr === scoped.maxYr
                              ? "bg-[#061b32] text-white border-[#061b32]"
                              : "bg-white text-[#536878] border-slate-300 hover:border-[#0b4d78] hover:text-[#061b32]"
                          }`}
                        >
                          Last 3 Yrs
                        </button>
                      )}
                      {scoped.maxYr - scoped.minYr >= 4 && (
                        <button
                          type="button"
                          onClick={() => {
                            setCycleStartYear(Math.max(scoped.minYr, scoped.maxYr - 4));
                            setCycleEndYear(scoped.maxYr);
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                            scoped.startYr === Math.max(scoped.minYr, scoped.maxYr - 4) &&
                            scoped.endYr === scoped.maxYr
                              ? "bg-[#061b32] text-white border-[#061b32]"
                              : "bg-white text-[#536878] border-slate-300 hover:border-[#0b4d78] hover:text-[#061b32]"
                          }`}
                        >
                          Last 5 Yrs
                        </button>
                      )}
                    </div>
                  </div>

                  {exportMeta?.point && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 text-xs">
                      <span className="text-[#536878]">
                        Query another Sentinel-2 window from Google Earth Engine (max 10 years, from
                        2015 onward):
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="GEE fetch start year"
                          value={geeFetchStartYear}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGeeFetchStartYear(val);
                            if (val > geeFetchEndYear) setGeeFetchEndYear(val);
                          }}
                          className="px-2 py-1 rounded-md border border-slate-300 bg-white font-mono text-xs text-[#061b32] cursor-pointer"
                        >
                          {Array.from({ length: currentYear - 2015 + 1 }, (_, i) => 2015 + i).map(
                            (yr) => (
                              <option key={yr} value={yr}>
                                {yr}
                              </option>
                            )
                          )}
                        </select>
                        <span className="text-[#536878]">to</span>
                        <select
                          aria-label="GEE fetch end year"
                          value={geeFetchEndYear}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGeeFetchEndYear(val);
                            if (val < geeFetchStartYear) setGeeFetchStartYear(val);
                          }}
                          className="px-2 py-1 rounded-md border border-slate-300 bg-white font-mono text-xs text-[#061b32] cursor-pointer"
                        >
                          {Array.from({ length: currentYear - 2015 + 1 }, (_, i) => 2015 + i).map(
                            (yr) => (
                              <option key={yr} value={yr}>
                                {yr}
                              </option>
                            )
                          )}
                        </select>
                        <button
                          type="button"
                          onClick={() => handleFetchGeeYearRange(geeFetchStartYear, geeFetchEndYear)}
                          disabled={expandingYears}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#0b4d78] hover:bg-[#061b32] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                        >
                          {expandingYears && <RefreshCw className="w-3 h-3 animate-spin" />}
                          <span>{expandingYears ? "Fetching GEE..." : "Fetch GEE Range"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-2.5 mb-5">
                  <LayerToggleButton
                    active={basicLayers.curve}
                    color="#0284c7"
                    label="Smoothed Curve"
                    onClick={() => setBasicLayers((s) => ({ ...s, curve: !s.curve }))}
                  />
                  <LayerToggleButton
                    active={basicLayers.pos}
                    color="#dc2626"
                    label="POS (Peak)"
                    onClick={() => setBasicLayers((s) => ({ ...s, pos: !s.pos }))}
                  />
                  <LayerToggleButton
                    active={basicLayers.sos}
                    color="#d97706"
                    label="SOS (Start)"
                    onClick={() => setBasicLayers((s) => ({ ...s, sos: !s.sos }))}
                  />
                  <LayerToggleButton
                    active={basicLayers.eos}
                    color="#7c3aed"
                    label="EOS (End)"
                    onClick={() => setBasicLayers((s) => ({ ...s, eos: !s.eos }))}
                  />
                </div>

                <div className="relative h-[260px] sm:h-[340px] w-full">
                  <Chart
                    type="line"
                    data={
                      {
                        datasets: [
                          {
                            type: "line",
                            label: "Smoothed Curve",
                            data: scoped.sgData,
                            borderColor: "#0284c7",
                            borderWidth: 2,
                            pointRadius: 0,
                            tension: 0.4,
                            hidden: !basicLayers.curve,
                          },
                          {
                            type: "scatter",
                            label: "POS (Peak)",
                            data: scoped.seasons.map((s) => s.pos),
                            backgroundColor: "#dc2626",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "circle",
                            hidden: !basicLayers.pos,
                          },
                          {
                            type: "scatter",
                            label: "SOS (Start)",
                            data: scoped.seasons.map((s) => s.sos),
                            backgroundColor: "#d97706",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "triangle",
                            hidden: !basicLayers.sos,
                          },
                          {
                            type: "scatter",
                            label: "EOS (End)",
                            data: scoped.seasons.map((s) => s.eos),
                            backgroundColor: "#7c3aed",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "rect",
                            hidden: !basicLayers.eos,
                          },
                        ],
                      } as ChartData<"line" | "scatter">
                    }
                    options={scatterHoverOptions}
                  />
                </div>

                {scoped.seasons.length === 0 && (
                  <div className="mt-4 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-xs text-amber-900">
                    No complete crop cycles peaked within {scoped.yearRangeLabel}. Widen the year
                    range above or switch back to All Years ({scoped.minYr}–{scoped.maxYr}).
                  </div>
                )}

                {/* Visible Start-to-End Differences of SOS, POS, EOS */}
                {scoped.seasons.length > 0 && (
                  <div className="mt-6 pt-5 border-t border-slate-200 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[#061b32] m-0">
                        Start-to-End Cycle Progression ({scoped.yearRangeLabel} · SOS · POS · EOS)
                      </h3>
                      {scoped.startToEndDiff && (
                        <span className="text-xs font-mono tabular-nums text-[#0b4d78] font-medium">
                          {scoped.startToEndDiff.firstLabel}{" "}
                          <ArrowRight className="inline w-3.5 h-3.5 mx-1" />{" "}
                          {scoped.startToEndDiff.lastLabel}
                        </span>
                      )}
                    </div>

                    {scoped.startToEndDiff ? (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                          <div className="text-xs font-semibold text-[#d97706]">
                            SOS (Start of Season) Shift
                          </div>
                          <div className="text-lg font-bold text-[#061b32] font-mono tabular-nums mt-1">
                            {scoped.startToEndDiff.sosDoyDeltaDays > 0
                              ? `+${scoped.startToEndDiff.sosDoyDeltaDays} days later`
                              : scoped.startToEndDiff.sosDoyDeltaDays < 0
                                ? `${Math.abs(scoped.startToEndDiff.sosDoyDeltaDays)} days earlier`
                                : "0 days shift"}
                          </div>
                          <div className="text-xs text-[#536878] font-mono tabular-nums mt-1">
                            {scoped.startToEndDiff.firstSosDate} → {scoped.startToEndDiff.lastSosDate}{" "}
                            · ΔNDVI{" "}
                            {Number(scoped.startToEndDiff.sosNdviDelta) >= 0 ? "+" : ""}
                            {scoped.startToEndDiff.sosNdviDelta}
                          </div>
                        </div>

                        <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                          <div className="text-xs font-semibold text-[#dc2626]">
                            POS (Peak of Season) Shift
                          </div>
                          <div className="text-lg font-bold text-[#061b32] font-mono tabular-nums mt-1">
                            Peak{" "}
                            {Number(scoped.startToEndDiff.posNdviDelta) >= 0 ? "+" : ""}
                            {scoped.startToEndDiff.posNdviDelta} NDVI
                          </div>
                          <div className="text-xs text-[#536878] font-mono tabular-nums mt-1">
                            {scoped.startToEndDiff.firstPosDate} → {scoped.startToEndDiff.lastPosDate}{" "}
                            · {scoped.startToEndDiff.posDoyDeltaDays >= 0 ? "+" : ""}
                            {scoped.startToEndDiff.posDoyDeltaDays}d DOY
                          </div>
                        </div>

                        <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                          <div className="text-xs font-semibold text-[#7c3aed]">
                            EOS (End of Season) &amp; LOS Shift
                          </div>
                          <div className="text-lg font-bold text-[#061b32] font-mono tabular-nums mt-1">
                            LOS{" "}
                            {scoped.startToEndDiff.losDeltaDays >= 0 ? "+" : ""}
                            {scoped.startToEndDiff.losDeltaDays} days
                          </div>
                          <div className="text-xs text-[#536878] font-mono tabular-nums mt-1">
                            EOS: {scoped.startToEndDiff.firstEosDate} →{" "}
                            {scoped.startToEndDiff.lastEosDate} (
                            {scoped.startToEndDiff.eosDoyDeltaDays >= 0 ? "+" : ""}
                            {scoped.startToEndDiff.eosDoyDeltaDays}d)
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#536878]">
                        <span>
                          Only 1 cycle detected in {scoped.yearRangeLabel}. Widen the year range or
                          fetch additional Sentinel-2 years to compare Start-to-End shifts.
                        </span>
                        {exportMeta?.point && (
                          <button
                            type="button"
                            onClick={handleExpandExportedToMultiYear}
                            disabled={expandingYears}
                            className="px-3 py-1.5 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] text-white text-xs font-semibold cursor-pointer"
                          >
                            {expandingYears ? "Loading..." : "Fetch Multi-Year Series"}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Cycle-by-Cycle Table */}
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full border-collapse text-xs font-mono tabular-nums">
                        <thead>
                          <tr className="bg-[#f4f8f7] border-b border-slate-200 text-[#536878]">
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">Cycle</th>
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">
                              SOS (Date / NDVI)
                            </th>
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">
                              POS (Date / Peak)
                            </th>
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">
                              EOS (Date / NDVI)
                            </th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Mean NDVI
                            </th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">LOS</th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">Amp</th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Total AUC
                            </th>
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">
                              Quality
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {scoped.seasons.map((s, idx) => {
                            const isStart = idx === 0;
                            const isEnd = idx === scoped.seasons.length - 1 && idx > 0;
                            return (
                              <tr
                                key={`${s.label}-${idx}`}
                                className={`border-b border-slate-100 last:border-b-0 ${
                                  isStart
                                    ? "bg-amber-50/40"
                                    : isEnd
                                      ? "bg-emerald-50/40"
                                      : "bg-white hover:bg-slate-50/60"
                                }`}
                              >
                                <td className="py-2 px-3 font-sans font-semibold text-[#061b32] whitespace-nowrap">
                                  {s.label}
                                  {isStart && (
                                    <span className="ml-2 text-[11px] font-medium text-amber-700">
                                      (Start)
                                    </span>
                                  )}
                                  {isEnd && (
                                    <span className="ml-2 text-[11px] font-medium text-[#059669]">
                                      (End)
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                                  {s.sosDate}{" "}
                                  <span className="text-[#d97706]">({s.sos.y.toFixed(3)})</span>
                                </td>
                                <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                                  {s.posDate}{" "}
                                  <span className="text-[#dc2626] font-semibold">
                                    ({s.pos.y.toFixed(3)})
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                                  {s.eosDate}{" "}
                                  <span className="text-[#7c3aed]">({s.eos.y.toFixed(3)})</span>
                                </td>
                                <td className="py-2 px-3 text-right text-[#0b4d78]">
                                  {s.meanNdvi !== null ? s.meanNdvi.toFixed(3) : "--"}
                                </td>
                                <td className="py-2 px-3 text-right text-[#061b32]">{s.los}d</td>
                                <td className="py-2 px-3 text-right text-[#061b32]">
                                  {s.amp.toFixed(3)}
                                </td>
                                <td className="py-2 px-3 text-right font-semibold text-[#059669]">
                                  {s.auc.toFixed(1)}
                                </td>
                                <td className="py-2 px-3 font-sans whitespace-nowrap">
                                  <span
                                    title={s.qualitySummary}
                                    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                                      s.qualityTier === "High"
                                        ? "text-[#059669]"
                                        : s.qualityTier === "Moderate"
                                          ? "text-amber-700"
                                          : "text-[#dc2626]"
                                    }`}
                                  >
                                    {s.qualityTier === "High" ? (
                                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                    ) : (
                                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                    )}
                                    <span>{s.qualityTier}</span>
                                    <span className="font-mono text-[#536878] font-normal">
                                      ({s.validObsInSeason} obs)
                                    </span>
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Detailed Phenological Stages */}
            {scoped && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                      Detailed Phenological Stages
                    </h2>
                    <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                      Maps the 4 sub-acquisition interpolated thresholds: Greenup (20%), Maturity
                      (80%), Senescence (80% descending), Dormancy (20% descending).
                    </p>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[#536878] bg-[#f4f8f7] border border-slate-200 px-2.5 py-1 rounded-md">
                    Scope: {scoped.yearRangeLabel}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-2.5 mb-5">
                  <LayerToggleButton
                    active={advLayers.curve}
                    color="#0284c7"
                    label="Smoothed Curve"
                    onClick={() => setAdvLayers((s) => ({ ...s, curve: !s.curve }))}
                  />
                  <LayerToggleButton
                    active={advLayers.greenup}
                    color="#d97706"
                    label="Greenup"
                    onClick={() => setAdvLayers((s) => ({ ...s, greenup: !s.greenup }))}
                  />
                  <LayerToggleButton
                    active={advLayers.maturity}
                    color="#059669"
                    label="Maturity"
                    onClick={() => setAdvLayers((s) => ({ ...s, maturity: !s.maturity }))}
                  />
                  <LayerToggleButton
                    active={advLayers.senescence}
                    color="#ea580c"
                    label="Senescence"
                    onClick={() => setAdvLayers((s) => ({ ...s, senescence: !s.senescence }))}
                  />
                  <LayerToggleButton
                    active={advLayers.dormancy}
                    color="#7c3aed"
                    label="Dormancy"
                    onClick={() => setAdvLayers((s) => ({ ...s, dormancy: !s.dormancy }))}
                  />
                </div>

                <div className="relative h-[260px] sm:h-[340px] w-full">
                  <Chart
                    type="line"
                    data={
                      {
                        datasets: [
                          {
                            type: "line",
                            label: "Smoothed Curve",
                            data: scoped.sgData,
                            borderColor: "#0284c7",
                            borderWidth: 2,
                            pointRadius: 0,
                            tension: 0.4,
                            hidden: !advLayers.curve,
                          },
                          {
                            type: "scatter",
                            label: "Greenup",
                            data: scoped.seasons.map((s) => s.sos),
                            backgroundColor: "#d97706",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "triangle",
                            hidden: !advLayers.greenup,
                          },
                          {
                            type: "scatter",
                            label: "Maturity",
                            data: scoped.seasons.map((s) => s.mat),
                            backgroundColor: "#059669",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "circle",
                            hidden: !advLayers.maturity,
                          },
                          {
                            type: "scatter",
                            label: "Senescence",
                            data: scoped.seasons.map((s) => s.sen),
                            backgroundColor: "#ea580c",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "circle",
                            hidden: !advLayers.senescence,
                          },
                          {
                            type: "scatter",
                            label: "Dormancy",
                            data: scoped.seasons.map((s) => s.eos),
                            backgroundColor: "#7c3aed",
                            borderColor: "#ffffff",
                            borderWidth: 1.5,
                            pointRadius: 6,
                            pointStyle: "rect",
                            hidden: !advLayers.dormancy,
                          },
                        ],
                      } as ChartData<"line" | "scatter">
                    }
                    options={scatterHoverOptions}
                  />
                </div>
              </section>
            )}

            {/* Seasonal Metrics (True NDVI·Days AUC, Excess AUC, Phase Splits & Phenological Rates) */}
            {scoped && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                        Seasonal Metrics (AUC, Amplitude, LOS &amp; Rates)
                      </h2>
                      <span className="text-xs font-mono tabular-nums text-[#0b4d78] bg-[#f4f8f7] border border-slate-200 px-2 py-0.5 rounded">
                        {scoped.yearRangeLabel}
                      </span>
                    </div>
                    <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                      Time-integrated trapezoidal AUC (NDVI × days), excess seasonal biomass above
                      baseline, phase durations (Green-Up / Plateau / Senescence), and canopy
                      velocity rates.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Season Type Filter */}
                    <div className="inline-flex items-center gap-1 bg-[#f4f8f7] border border-slate-200 rounded-lg p-1">
                      <Filter className="w-3.5 h-3.5 text-[#536878] ml-1.5 mr-0.5" />
                      {(["ALL", "Kharif", "Rabi", "Zaid"] as const).map((sType) => {
                        const active = seasonFilter === sType;
                        const count = scoped.seasonCounts[sType];
                        return (
                          <button
                            key={sType}
                            type="button"
                            disabled={sType !== "ALL" && count === 0}
                            onClick={() => setSeasonFilter(sType)}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                              active
                                ? "bg-[#061b32] text-white"
                                : "text-[#536878] hover:text-[#061b32] hover:bg-white"
                            }`}
                          >
                            {sType === "ALL" ? "All" : sType} ({count})
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={handleExportSeasonalCsv}
                      disabled={scoped.metricsSeasons.length === 0}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:border-[#0b4d78] disabled:opacity-50 text-[#061b32] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-[#059669]" />
                      <span>Export Seasonal CSV</span>
                    </button>
                  </div>
                </div>

                {/* Seasonal Metrics KPI Summary Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                    <div className="text-xs font-medium text-[#536878]">
                      Mean Total / Excess AUC
                    </div>
                    <div className="flex items-baseline gap-2 mt-1 font-mono tabular-nums">
                      <span className="text-xl font-bold text-[#061b32]">
                        {scoped.metricsSummary.avgTotalAuc}
                      </span>
                      <span className="text-xs font-semibold text-[#059669]">
                        ({scoped.metricsSummary.avgExcessAuc} above base)
                      </span>
                    </div>
                    <div className="text-[11px] text-[#536878] mt-1">
                      NDVI × days trapezoidal integral
                    </div>
                  </div>

                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                    <div className="text-xs font-medium text-[#536878]">
                      Mean Amplitude &amp; Best Cycle
                    </div>
                    <div className="flex items-baseline gap-2 mt-1 font-mono tabular-nums">
                      <span className="text-xl font-bold text-[#0b4d78]">
                        {scoped.metricsSummary.avgAmp}
                      </span>
                      <span className="text-xs text-[#536878]">
                        base {scoped.metricsSummary.avgBaseline}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#536878] mt-1 tabular-nums">
                      Peak: {scoped.metricsSummary.peakLabel} ({scoped.metricsSummary.peakNdvi})
                    </div>
                  </div>

                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                    <div className="text-xs font-medium text-[#536878]">
                      Mean LOS &amp; Phase Split
                    </div>
                    <div className="text-xl font-bold text-[#7c3aed] mt-1 font-mono tabular-nums">
                      {scoped.metricsSummary.avgLos} days
                    </div>
                    <div className="text-[11px] text-[#536878] mt-1 font-mono tabular-nums">
                      {scoped.metricsSummary.count > 0
                        ? `Up ${scoped.metricsSummary.avgGreenupDays}d · Peak ${scoped.metricsSummary.avgPlateauDays}d · Sen ${scoped.metricsSummary.avgSenescenceDays}d`
                        : "No cycles in filter"}
                    </div>
                  </div>

                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                    <div className="text-xs font-medium text-[#536878]">
                      Green-Up vs. Senescence Rate
                    </div>
                    <div className="flex items-baseline gap-2 mt-1 font-mono tabular-nums">
                      <span className="text-lg font-bold text-[#059669]">
                        +{scoped.metricsSummary.avgGreenupRate}
                      </span>
                      <span className="text-slate-300">/</span>
                      <span className="text-lg font-bold text-[#ea580c]">
                        -{scoped.metricsSummary.avgSenescenceRate}
                      </span>
                      <span className="text-[11px] text-[#536878]">/10d</span>
                    </div>
                    <div className="text-[11px] text-[#536878] mt-1 font-mono tabular-nums">
                      {scoped.metricsSummary.avgNsmi || scoped.metricsSummary.avgNdwi
                        ? `NDWI ${scoped.metricsSummary.avgNdwi ?? "--"} · NSMI ${scoped.metricsSummary.avgNsmi ?? "--"}`
                        : "ΔNDVI per 10-day period"}
                    </div>
                  </div>
                </div>

                {scoped.metricsSeasons.length === 0 ? (
                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-6 text-center text-xs text-[#536878]">
                    No crop cycles match the selected year range ({scoped.yearRangeLabel}) and season
                    filter ({seasonFilter}).
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                      {/* Left Chart: Total AUC, Excess AUC & Amplitude */}
                      <div>
                        <div className="flex flex-wrap items-center gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2 mb-3">
                          <LayerToggleButton
                            active={aucAmpLayers.auc}
                            color="#059669"
                            label="Total AUC"
                            onClick={() => setAucAmpLayers((s) => ({ ...s, auc: !s.auc }))}
                          />
                          <LayerToggleButton
                            active={aucAmpLayers.excessAuc}
                            color="#0b4d78"
                            label="Excess AUC (Above Base)"
                            onClick={() =>
                              setAucAmpLayers((s) => ({ ...s, excessAuc: !s.excessAuc }))
                            }
                          />
                          <LayerToggleButton
                            active={aucAmpLayers.amp}
                            color="#dc2626"
                            label="Amplitude"
                            onClick={() => setAucAmpLayers((s) => ({ ...s, amp: !s.amp }))}
                          />
                        </div>
                        <div className="relative h-[240px] sm:h-[290px] w-full">
                          <Chart
                            type="bar"
                            data={
                              {
                                labels: scoped.metricsSeasons.map((s) => s.label),
                                datasets: [
                                  {
                                    type: "bar",
                                    label: "Total AUC (NDVI·d)",
                                    data: scoped.metricsSeasons.map((s) => s.auc),
                                    backgroundColor: "rgba(5, 150, 105, 0.8)",
                                    borderRadius: 4,
                                    yAxisID: "y",
                                    hidden: !aucAmpLayers.auc,
                                  },
                                  {
                                    type: "bar",
                                    label: "Excess AUC (NDVI·d)",
                                    data: scoped.metricsSeasons.map((s) => s.aucAboveBaseline),
                                    backgroundColor: "rgba(11, 77, 120, 0.85)",
                                    borderRadius: 4,
                                    yAxisID: "y",
                                    hidden: !aucAmpLayers.excessAuc,
                                  },
                                  {
                                    type: "line",
                                    label: "Amplitude (ΔNDVI)",
                                    data: scoped.metricsSeasons.map((s) => s.amp),
                                    borderColor: "#dc2626",
                                    borderWidth: 2,
                                    pointBackgroundColor: "#dc2626",
                                    pointRadius: 3.5,
                                    yAxisID: "y1",
                                    hidden: !aucAmpLayers.amp,
                                  },
                                ],
                              } as ChartData<"bar" | "line">
                            }
                            options={{
                              responsive: true,
                              maintainAspectRatio: false,
                              interaction: { mode: "index", intersect: false },
                              plugins: {
                                legend: { display: false },
                                tooltip: {
                                  callbacks: {
                                    afterBody: (items) => {
                                      const idx = items[0]?.dataIndex ?? -1;
                                      const s = scoped.metricsSeasons[idx];
                                      if (!s) return [];
                                      return [
                                        `Peak: ${s.pos.y.toFixed(3)} · Baseline: ${s.baseline.toFixed(3)}`,
                                        `Window: ${s.sosDate} → ${s.eosDate}`,
                                      ];
                                    },
                                  },
                                },
                              },
                              scales: {
                                x: {
                                  grid: { display: false },
                                  ticks: { color: "#475569", font: { size: 11 } },
                                  title: { display: true, text: "Crop Cycle", color: "#64748b" },
                                },
                                y: {
                                  type: "linear",
                                  display: true,
                                  position: "left",
                                  title: {
                                    display: true,
                                    text: "Area Under Curve (NDVI × Days)",
                                    color: "#059669",
                                  },
                                  grid: { color: "#e2e8f0" },
                                  ticks: { color: "#475569" },
                                },
                                y1: {
                                  type: "linear",
                                  display: true,
                                  position: "right",
                                  title: {
                                    display: true,
                                    text: "Amplitude (Δ NDVI)",
                                    color: "#dc2626",
                                  },
                                  grid: { drawOnChartArea: false },
                                  ticks: { color: "#475569" },
                                },
                              },
                            }}
                          />
                        </div>
                      </div>

                      {/* Right Chart: LOS Phase Split OR Green-Up/Senescence Velocity */}
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2 mb-3">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setMetricsViewMode("phases")}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                                metricsViewMode === "phases"
                                  ? "bg-[#061b32] text-white"
                                  : "text-[#536878] hover:text-[#061b32]"
                              }`}
                            >
                              LOS Phase Split (Days)
                            </button>
                            <button
                              type="button"
                              onClick={() => setMetricsViewMode("rates")}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                                metricsViewMode === "rates"
                                  ? "bg-[#061b32] text-white"
                                  : "text-[#536878] hover:text-[#061b32]"
                              }`}
                            >
                              Growth vs. Senescence Rate
                            </button>
                          </div>
                          {metricsViewMode === "phases" ? (
                            <div className="flex items-center gap-2.5 text-[11px] text-[#536878]">
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#d97706]" />
                                Up
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#059669]" />
                                Plateau
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#7c3aed]" />
                                Senesc.
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2.5 text-[11px] text-[#536878]">
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#059669]" />
                                Green-Up
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#ea580c]" />
                                Senesc. Drop
                              </span>
                            </div>
                          )}
                        </div>
                        <div className="relative h-[240px] sm:h-[290px] w-full">
                          {metricsViewMode === "phases" ? (
                            <Chart
                              key="los-phases-chart"
                              type="bar"
                              data={{
                                labels: scoped.metricsSeasons.map((s) => s.label),
                                datasets: [
                                  {
                                    label: "Green-Up (SOS→Mat)",
                                    data: scoped.metricsSeasons.map((s) => s.greenupDays),
                                    backgroundColor: "#d97706",
                                    stack: "los",
                                  },
                                  {
                                    label: "Canopy Plateau (Mat→Sen)",
                                    data: scoped.metricsSeasons.map((s) => s.plateauDays),
                                    backgroundColor: "#059669",
                                    stack: "los",
                                  },
                                  {
                                    label: "Senescence (Sen→EOS)",
                                    data: scoped.metricsSeasons.map((s) => s.senescenceDays),
                                    backgroundColor: "#7c3aed",
                                    borderRadius: 4,
                                    stack: "los",
                                  },
                                ],
                              }}
                              options={{
                                responsive: true,
                                maintainAspectRatio: false,
                                interaction: { mode: "index", intersect: false },
                                plugins: {
                                  legend: { display: false },
                                  tooltip: {
                                    callbacks: {
                                      footer: (items) => {
                                        const idx = items[0]?.dataIndex ?? -1;
                                        const s = scoped.metricsSeasons[idx];
                                        return s ? `Total LOS: ${s.los} days` : "";
                                      },
                                    },
                                  },
                                },
                                scales: {
                                  x: {
                                    stacked: true,
                                    grid: { display: false },
                                    ticks: { color: "#475569", font: { size: 11 } },
                                    title: { display: true, text: "Crop Cycle", color: "#64748b" },
                                  },
                                  y: {
                                    stacked: true,
                                    grid: { color: "#e2e8f0" },
                                    ticks: { color: "#475569" },
                                    title: {
                                      display: true,
                                      text: "Phase Duration (Days)",
                                      color: "#64748b",
                                    },
                                  },
                                },
                              }}
                            />
                          ) : (
                            <Chart
                              key="pheno-rates-chart"
                              type="bar"
                              data={{
                                labels: scoped.metricsSeasons.map((s) => s.label),
                                datasets: [
                                  {
                                    label: "Green-Up Rate (+ΔNDVI / 10d)",
                                    data: scoped.metricsSeasons.map((s) => s.greenupRate),
                                    backgroundColor: "#059669",
                                    borderRadius: 4,
                                  },
                                  {
                                    label: "Senescence Drop Rate (|ΔNDVI| / 10d)",
                                    data: scoped.metricsSeasons.map((s) => s.senescenceRate),
                                    backgroundColor: "#ea580c",
                                    borderRadius: 4,
                                  },
                                ],
                              }}
                              options={{
                                responsive: true,
                                maintainAspectRatio: false,
                                interaction: { mode: "index", intersect: false },
                                plugins: { legend: { display: false } },
                                scales: {
                                  x: {
                                    grid: { display: false },
                                    ticks: { color: "#475569", font: { size: 11 } },
                                    title: { display: true, text: "Crop Cycle", color: "#64748b" },
                                  },
                                  y: {
                                    grid: { color: "#e2e8f0" },
                                    ticks: { color: "#475569" },
                                    title: {
                                      display: true,
                                      text: "Rate (Δ NDVI per 10 Days)",
                                      color: "#64748b",
                                    },
                                  },
                                },
                              }}
                            />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Comprehensive Seasonal Metrics Breakdown Table */}
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full border-collapse text-xs font-mono tabular-nums">
                        <thead>
                          <tr className="bg-[#f4f8f7] border-b border-slate-200 text-[#536878]">
                            <th className="text-left py-2.5 px-3 font-sans font-semibold">Cycle</th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Base → Peak
                            </th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">Mean</th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">Amp</th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Up / Peak / Sen (LOS)
                            </th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Total / Excess AUC
                            </th>
                            <th className="text-right py-2.5 px-3 font-sans font-semibold">
                              Up / Sen Rate (10d)
                            </th>
                            {(scoped.metricsSummary.avgNdwi || scoped.metricsSummary.avgNsmi) && (
                              <th className="text-right py-2.5 px-3 font-sans font-semibold">
                                NDWI / NSMI
                              </th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {scoped.metricsSeasons.map((s, idx) => (
                            <tr
                              key={`metrics-${s.label}-${idx}`}
                              className="border-b border-slate-100 last:border-b-0 bg-white hover:bg-slate-50/60"
                            >
                              <td className="py-2 px-3 font-sans font-semibold text-[#061b32] whitespace-nowrap">
                                {s.label}
                              </td>
                              <td className="py-2 px-3 text-right text-[#1e293b] whitespace-nowrap">
                                {s.baseline.toFixed(3)} →{" "}
                                <strong className="text-[#059669]">{s.pos.y.toFixed(3)}</strong>
                              </td>
                              <td className="py-2 px-3 text-right text-[#1e293b]">
                                {s.meanNdvi !== null ? s.meanNdvi.toFixed(3) : "--"}
                              </td>
                              <td className="py-2 px-3 text-right text-[#0b4d78] font-semibold">
                                {s.amp.toFixed(3)}
                              </td>
                              <td className="py-2 px-3 text-right text-[#1e293b] whitespace-nowrap">
                                {s.greenupDays} / {s.plateauDays} / {s.senescenceDays}d (
                                <strong className="text-[#7c3aed]">{s.los}d</strong>)
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <strong className="text-[#059669]">{s.auc.toFixed(1)}</strong>
                                <span className="text-[#536878]">
                                  {" "}
                                  / {s.aucAboveBaseline.toFixed(1)}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <span className="text-[#059669]">
                                  +{s.greenupRate.toFixed(3)}
                                </span>
                                <span className="text-slate-300"> / </span>
                                <span className="text-[#ea580c]">
                                  -{s.senescenceRate.toFixed(3)}
                                </span>
                              </td>
                              {(scoped.metricsSummary.avgNdwi || scoped.metricsSummary.avgNsmi) && (
                                <td className="py-2 px-3 text-right text-[#0b4d78] whitespace-nowrap">
                                  {s.meanNdwi !== null ? s.meanNdwi.toFixed(3) : "--"} /{" "}
                                  {s.meanNsmi !== null ? s.meanNsmi.toFixed(3) : "--"}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            )}
              </>
            )}

            {/* Multi-Year Seasonal Comparison & Anomaly Detection (Kharif, Rabi YYYY–YY, Zaid) — Standalone Demo Only */}
            {viewMode === "seasonal_demo" && scoped && seasonalComparison && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-xs space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <BarChart3 className="w-5 h-5 text-[#0b4d78] shrink-0" />
                      <h2 className="text-lg font-semibold text-[#061b32] m-0 leading-snug">
                        Multi-Year Seasonal Comparison &amp; Anomaly Detection
                      </h2>
                    </div>
                    <p className="text-xs text-[#536878] mt-1 mb-0 leading-relaxed">
                      Cross-year agricultural alignment ({scoped.yearRangeLabel} · Kharif, cross-year
                      Rabi YYYY–YY, Zaid) comparing SOS, POS, EOS, LOS, Peak NDVI, Mean NDVI,
                      Amplitude, AUC, and cloud-gap confidence across years.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleExportSeasonalCsv}
                    disabled={scoped.metricsSeasons.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:border-[#0b4d78] disabled:opacity-50 text-[#061b32] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-[#059669]" />
                    <span>Export Matrix &amp; Diagnostics CSV</span>
                  </button>
                </div>

                {/* 3-Column Season Type Multi-Year Baseline Profiles */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {seasonalComparison.profiles.map((prof) => {
                    const accentColor =
                      prof.seasonType === "Kharif"
                        ? "#059669"
                        : prof.seasonType === "Rabi"
                          ? "#0b4d78"
                          : "#d97706";
                    const seasonSub =
                      prof.seasonType === "Kharif"
                        ? "Monsoon · Jul–Nov Peak"
                        : prof.seasonType === "Rabi"
                          ? "Winter Cross-Year · Dec–Mar Peak"
                          : "Summer · Apr–Jun Peak";
                    return (
                      <div
                        key={prof.seasonType}
                        className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-200">
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                className="w-2.5 h-2.5 rounded-xs shrink-0"
                                style={{ backgroundColor: accentColor }}
                              />
                              <span className="text-sm font-semibold text-[#061b32]">
                                {prof.seasonType}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#536878] mt-0.5">{seasonSub}</div>
                          </div>
                          <div className="text-right font-mono tabular-nums">
                            <div className="text-xs font-semibold text-[#061b32]">
                              {prof.count} {prof.count === 1 ? "cycle" : "cycles"}
                            </div>
                            <div className="text-[11px] text-[#536878]">
                              {prof.count > 0 ? `${prof.firstLabel} → ${prof.lastLabel}` : "No data"}
                            </div>
                          </div>
                        </div>

                        {prof.count === 0 ? (
                          <div className="py-4 text-center text-xs text-[#536878]">
                            No {prof.seasonType} cycles detected in {scoped.yearRangeLabel}.
                          </div>
                        ) : (
                          <>
                            <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                              <div>
                                <div className="text-[11px] text-[#536878]">Avg Peak / Mean NDVI</div>
                                <div className="font-mono tabular-nums font-semibold text-[#061b32]">
                                  {prof.avgPeakNdvi.toFixed(3)}
                                  <span className="text-[#536878] font-normal">
                                    {" "}
                                    / {prof.avgMeanNdvi !== null ? prof.avgMeanNdvi.toFixed(3) : "--"}
                                  </span>
                                </div>
                              </div>
                              <div>
                                <div className="text-[11px] text-[#536878]">Avg Amp / LOS</div>
                                <div className="font-mono tabular-nums font-semibold text-[#0b4d78]">
                                  {prof.avgAmp.toFixed(3)}
                                  <span className="text-[#536878] font-normal">
                                    {" "}
                                    · {Math.round(prof.avgLos)}d
                                  </span>
                                </div>
                              </div>
                              <div>
                                <div className="text-[11px] text-[#536878]">Avg Total AUC</div>
                                <div className="font-mono tabular-nums font-semibold text-[#059669]">
                                  {prof.avgAuc.toFixed(1)}{" "}
                                  <span className="text-[11px] text-[#536878] font-normal">
                                    NDVI·d
                                  </span>
                                </div>
                              </div>
                              <div>
                                <div className="text-[11px] text-[#536878]">Avg Excess AUC</div>
                                <div className="font-mono tabular-nums font-semibold text-[#061b32]">
                                  {prof.avgExcessAuc.toFixed(1)}{" "}
                                  <span className="text-[11px] text-[#536878] font-normal">
                                    above base
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[11px] text-[#536878]">
                              <span className="inline-flex items-center gap-1">
                                {prof.lowQualityCount === 0 ? (
                                  <ShieldCheck className="w-3.5 h-3.5 text-[#059669]" />
                                ) : (
                                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                                )}
                                <span>
                                  {prof.highQualityCount} High · {prof.moderateQualityCount} Mod ·{" "}
                                  {prof.lowQualityCount} Low
                                </span>
                              </span>
                              <span className="font-mono tabular-nums font-semibold text-[#061b32]">
                                {prof.avgValidPct}% valid
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Multi-Year Grouped Comparison Chart Across Agricultural Years */}
                {seasonalComparison.agriMatrix.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2 sm:px-3.5 sm:py-2.5">
                      <div className="flex items-center overflow-x-auto max-w-full gap-1 pb-0.5 sm:pb-0 sm:flex-wrap">
                        {(
                          [
                            { key: "auc", label: "Total AUC" },
                            { key: "peakNdvi", label: "Peak NDVI" },
                            { key: "meanNdvi", label: "Mean NDVI" },
                            { key: "amp", label: "Amplitude" },
                            { key: "los", label: "LOS (Days)" },
                            { key: "posAgriDay", label: "Peak Timing" },
                          ] as Array<{ key: ComparisonMetricKey; label: string }>
                        ).map((opt) => {
                          const active = comparisonMetric === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setComparisonMetric(opt.key)}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                                active
                                  ? "bg-[#061b32] text-white"
                                  : "text-[#536878] hover:text-[#061b32] hover:bg-white"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <LayerToggleButton
                          active={comparisonSeasons.Kharif}
                          color="#059669"
                          label="Kharif"
                          onClick={() =>
                            setComparisonSeasons((s) => ({ ...s, Kharif: !s.Kharif }))
                          }
                        />
                        <LayerToggleButton
                          active={comparisonSeasons.Rabi}
                          color="#0b4d78"
                          label="Rabi (YYYY–YY)"
                          onClick={() => setComparisonSeasons((s) => ({ ...s, Rabi: !s.Rabi }))}
                        />
                        <LayerToggleButton
                          active={comparisonSeasons.Zaid}
                          color="#d97706"
                          label="Zaid"
                          onClick={() => setComparisonSeasons((s) => ({ ...s, Zaid: !s.Zaid }))}
                        />
                      </div>
                    </div>

                    <div className="relative h-[250px] sm:h-[320px] w-full">
                      {(() => {
                        const diagMap = new Map(
                          seasonalComparison.diagnostics.map((d) => [d.season.label, d])
                        );
                        const getMetricVal = (s: SeasonMetrics | undefined): number | null => {
                          if (!s) return null;
                          if (comparisonMetric === "auc") return Number(s.auc.toFixed(1));
                          if (comparisonMetric === "peakNdvi") return Number(s.pos.y.toFixed(3));
                          if (comparisonMetric === "meanNdvi")
                            return s.meanNdvi !== null ? Number(s.meanNdvi.toFixed(3)) : null;
                          if (comparisonMetric === "amp") return Number(s.amp.toFixed(3));
                          if (comparisonMetric === "los") return s.los;
                          return s.posAgriDay;
                        };
                        const yAxisLabel =
                          comparisonMetric === "auc"
                            ? "Total AUC (NDVI × Days)"
                            : comparisonMetric === "peakNdvi"
                              ? "Peak NDVI (POS)"
                              : comparisonMetric === "meanNdvi"
                                ? "Mean Seasonal NDVI (Raw)"
                                : comparisonMetric === "amp"
                                  ? "Seasonal Amplitude (Δ NDVI)"
                                  : comparisonMetric === "los"
                                    ? "Length of Season (Days)"
                                    : "Days Since July 1 (Agri-Year POS)";

                        const seasonMeta: Array<{
                          type: SeasonType;
                          label: string;
                          color: string;
                        }> = [
                          { type: "Kharif", label: "Kharif", color: "rgba(5, 150, 105, 0.85)" },
                          { type: "Rabi", label: "Rabi (YYYY–YY)", color: "rgba(11, 77, 120, 0.85)" },
                          { type: "Zaid", label: "Zaid", color: "rgba(217, 119, 6, 0.85)" },
                        ];

                        return (
                          <Chart
                            key={`multi-season-cmp-${comparisonMetric}`}
                            type="bar"
                            data={{
                              labels: seasonalComparison.agriMatrix.map((r) => r.agriYearLabel),
                              datasets: seasonMeta.map((meta) => ({
                                label: meta.label,
                                data: seasonalComparison.agriMatrix.map((r) =>
                                  getMetricVal(r[meta.type])
                                ),
                                backgroundColor: meta.color,
                                borderRadius: 4,
                                hidden: !comparisonSeasons[meta.type],
                              })),
                            }}
                            options={{
                              responsive: true,
                              maintainAspectRatio: false,
                              interaction: { mode: "index", intersect: false },
                              plugins: {
                                legend: { display: false },
                                tooltip: {
                                  callbacks: {
                                    title: (items) => {
                                      const idx = items[0]?.dataIndex ?? -1;
                                      const row = seasonalComparison.agriMatrix[idx];
                                      return row
                                        ? `Agricultural Year ${row.agriYearLabel}`
                                        : "";
                                    },
                                    label: (ctx) => {
                                      const idx = ctx.dataIndex;
                                      const row = seasonalComparison.agriMatrix[idx];
                                      const sType = seasonMeta[ctx.datasetIndex]?.type;
                                      const season = row && sType ? row[sType] : undefined;
                                      if (!season) return `${ctx.dataset.label}: No cycle`;
                                      const val = ctx.parsed.y;
                                      const valStr =
                                        val === null || val === undefined
                                          ? "--"
                                          : comparisonMetric === "auc"
                                            ? `${val.toFixed(1)} NDVI·d`
                                            : comparisonMetric === "los"
                                              ? `${val} days`
                                              : comparisonMetric === "posAgriDay"
                                                ? `Day ${val} (${season.posDate})`
                                                : val.toFixed(3);
                                      return `${season.label}: ${valStr}`;
                                    },
                                    afterLabel: (ctx) => {
                                      const idx = ctx.dataIndex;
                                      const row = seasonalComparison.agriMatrix[idx];
                                      const sType = seasonMeta[ctx.datasetIndex]?.type;
                                      const season = row && sType ? row[sType] : undefined;
                                      if (!season) return "";
                                      const diag = diagMap.get(season.label);
                                      const deltaStr =
                                        diag?.aucDeltaPct !== null &&
                                        diag?.aucDeltaPct !== undefined
                                          ? `${diag.aucDeltaPct >= 0 ? "+" : ""}${diag.aucDeltaPct.toFixed(1)}% AUC vs norm`
                                          : "single-cycle";
                                      return `  SOS ${season.sosDate} · POS ${season.posDate} (${season.pos.y.toFixed(2)}) · EOS ${season.eosDate} | ${diag?.anomalyStatus ?? "Normal"} (${deltaStr}) | ${season.qualityTier} quality`;
                                    },
                                  },
                                },
                              },
                              scales: {
                                x: {
                                  grid: { display: false },
                                  ticks: { color: "#475569", font: { size: 11 } },
                                  title: {
                                    display: true,
                                    text: "Agricultural Year (Jul–Jun · Kharif, Rabi YYYY–YY, Zaid)",
                                    color: "#64748b",
                                  },
                                },
                                y: {
                                  grid: { color: "#e2e8f0" },
                                  ticks: { color: "#475569" },
                                  title: {
                                    display: true,
                                    text: yAxisLabel,
                                    color: "#64748b",
                                  },
                                },
                              },
                            }}
                          />
                        );
                      })()}
                    </div>
                  </div>
                )}

                {/* Performance Summary Strip & Anomaly Callout List */}
                <div className="space-y-4 pt-2 border-t border-slate-200">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs font-medium text-[#536878]">
                        Seasonal Anomalies Flagged
                      </div>
                      <div className="text-xl font-bold text-[#061b32] font-mono tabular-nums mt-1">
                        {seasonalComparison.flaggedAnomalies.length}{" "}
                        <span className="text-xs font-normal text-[#536878]">
                          / {seasonalComparison.diagnostics.length} cycles
                        </span>
                      </div>
                      <div className="text-[11px] text-[#536878] mt-1">
                        ≥15% AUC, ≥0.10 NDVI, ≥20d shift, or low-confidence gaps
                      </div>
                    </div>

                    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs font-medium text-[#536878]">
                        Cross-Season Contrast
                      </div>
                      <div className="text-sm font-bold text-[#061b32] mt-1.5 leading-snug">
                        {seasonalComparison.strongestSeasonType &&
                        seasonalComparison.weakestSeasonType ? (
                          <>
                            <span className="text-[#059669]">
                              {seasonalComparison.strongestSeasonType.seasonType}
                            </span>{" "}
                            <span className="font-mono tabular-nums text-xs font-normal text-[#536878]">
                              ({seasonalComparison.strongestSeasonType.avgPeakNdvi.toFixed(3)})
                            </span>{" "}
                            vs{" "}
                            <span className="text-amber-700">
                              {seasonalComparison.weakestSeasonType.seasonType}
                            </span>{" "}
                            <span className="font-mono tabular-nums text-xs font-normal text-[#536878]">
                              ({seasonalComparison.weakestSeasonType.avgPeakNdvi.toFixed(3)})
                            </span>
                          </>
                        ) : seasonalComparison.strongestSeasonType ? (
                          `${seasonalComparison.strongestSeasonType.seasonType} only`
                        ) : (
                          "--"
                        )}
                      </div>
                      <div className="text-[11px] text-[#536878] mt-1 font-mono tabular-nums">
                        {seasonalComparison.strongestSeasonType &&
                        seasonalComparison.weakestSeasonType
                          ? `Δ ${(
                              seasonalComparison.strongestSeasonType.avgPeakNdvi -
                              seasonalComparison.weakestSeasonType.avgPeakNdvi
                            ).toFixed(3)} avg Peak NDVI`
                          : "Need >=2 season types to compare"}
                      </div>
                    </div>

                    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs font-medium text-[#536878]">
                        Strongest vs. Weakest Cycle
                      </div>
                      <div className="text-xs font-semibold text-[#061b32] mt-1.5 space-y-0.5 font-mono tabular-nums">
                        <div className="text-[#059669] truncate">
                          High: {seasonalComparison.bestCycle?.label ?? "--"} (
                          {seasonalComparison.bestCycle
                            ? `${seasonalComparison.bestCycle.auc.toFixed(1)} AUC`
                            : "--"}
                          )
                        </div>
                        <div className="text-[#dc2626] truncate">
                          Low: {seasonalComparison.weakestCycle?.label ?? "--"} (
                          {seasonalComparison.weakestCycle
                            ? `${seasonalComparison.weakestCycle.auc.toFixed(1)} AUC`
                            : "--"}
                          )
                        </div>
                      </div>
                    </div>

                    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs font-medium text-[#536878]">
                        Telemetry Quality Confidence
                      </div>
                      <div className="text-sm font-bold text-[#061b32] font-mono tabular-nums mt-1.5">
                        <span className="text-[#059669]">
                          {seasonalComparison.qualityCounts.High} High
                        </span>{" "}
                        ·{" "}
                        <span className="text-amber-700">
                          {seasonalComparison.qualityCounts.Moderate} Mod
                        </span>{" "}
                        ·{" "}
                        <span className="text-[#dc2626]">
                          {seasonalComparison.qualityCounts.Low} Low
                        </span>
                      </div>
                      <div className="text-[11px] text-[#536878] mt-1">
                        Scored on valid obs, cloud masking %, &amp; max gap
                      </div>
                    </div>
                  </div>

                  {/* Flagged Anomaly Callouts */}
                  {seasonalComparison.flaggedAnomalies.length > 0 ? (
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {seasonalComparison.flaggedAnomalies.map((item) => {
                        const s = item.season;
                        const statusColor =
                          item.anomalyStatus === "Stress"
                            ? "text-[#dc2626]"
                            : item.anomalyStatus === "Surge"
                              ? "text-[#059669]"
                              : item.anomalyStatus === "Timing Shift"
                                ? "text-[#0b4d78]"
                                : "text-amber-700";
                        return (
                          <div
                            key={`anom-${s.label}`}
                            className="p-3.5 bg-white flex flex-wrap items-start justify-between gap-3"
                          >
                            <div className="space-y-1 max-w-2xl">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span
                                  className={`inline-flex items-center gap-1 font-semibold ${statusColor}`}
                                >
                                  {item.anomalyStatus === "Surge" ? (
                                    <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                                  ) : item.anomalyStatus === "Stress" ? (
                                    <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                                  ) : item.anomalyStatus === "Low Confidence" ? (
                                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                  ) : (
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  )}
                                  <span>{item.anomalyStatus}</span>
                                </span>
                                <span className="text-slate-300">·</span>
                                <strong className="text-[#061b32]">{s.label}</strong>
                                <span className="text-[#536878] font-mono tabular-nums">
                                  Agri-Yr {s.agriYearLabel}
                                </span>
                              </div>
                              <p className="text-xs text-[#1e293b] m-0 leading-relaxed">
                                {item.anomalyNote}
                              </p>
                              <div className="text-[11px] text-[#536878] font-mono tabular-nums">
                                Quality: {s.qualityTier} ({s.qualitySummary})
                              </div>
                            </div>

                            <div className="text-right text-xs font-mono tabular-nums space-y-0.5 shrink-0">
                              <div className="font-semibold text-[#061b32]">
                                AUC {s.auc.toFixed(1)}
                                {item.aucDeltaPct !== null && (
                                  <span
                                    className={`ml-1.5 ${
                                      item.aucDeltaPct >= 0 ? "text-[#059669]" : "text-[#dc2626]"
                                    }`}
                                  >
                                    ({item.aucDeltaPct >= 0 ? "+" : ""}
                                    {item.aucDeltaPct.toFixed(1)}%)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#536878]">
                                Peak {s.pos.y.toFixed(3)} · Mean{" "}
                                {s.meanNdvi !== null ? s.meanNdvi.toFixed(3) : "--"} · LOS {s.los}d
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="bg-[#f4f8f7] border border-slate-200 rounded-lg px-4 py-3 text-xs text-[#536878] flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                      <span>
                        No vegetation stress, surge, timing shift, or low-confidence anomalies
                        flagged across {seasonalComparison.diagnostics.length} cycles in{" "}
                        {scoped.yearRangeLabel}.
                      </span>
                    </div>
                  )}
                </div>

                {/* Full Multi-Year Seasonal Matrix & Diagnostics Table */}
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full border-collapse text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="bg-[#f4f8f7] border-b border-slate-200 text-[#536878]">
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">Cycle</th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">Agri Yr</th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">SOS</th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">
                          POS (Peak)
                        </th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">EOS</th>
                        <th className="text-right py-2.5 px-3 font-sans font-semibold">Mean NDVI</th>
                        <th className="text-right py-2.5 px-3 font-sans font-semibold">Amp</th>
                        <th className="text-right py-2.5 px-3 font-sans font-semibold">LOS</th>
                        <th className="text-right py-2.5 px-3 font-sans font-semibold">
                          AUC (Δ% vs Norm)
                        </th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">
                          Performance
                        </th>
                        <th className="text-left py-2.5 px-3 font-sans font-semibold">
                          Data Quality
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {seasonalComparison.diagnostics.map((d, idx) => {
                        const s = d.season;
                        const statusClass =
                          d.anomalyStatus === "Stress"
                            ? "text-[#dc2626]"
                            : d.anomalyStatus === "Surge"
                              ? "text-[#059669]"
                              : d.anomalyStatus === "Timing Shift"
                                ? "text-[#0b4d78]"
                                : d.anomalyStatus === "Low Confidence"
                                  ? "text-amber-700"
                                  : "text-[#536878]";
                        return (
                          <tr
                            key={`diag-${s.label}-${idx}`}
                            className="border-b border-slate-100 last:border-b-0 bg-white hover:bg-slate-50/60"
                          >
                            <td className="py-2 px-3 font-sans font-semibold text-[#061b32] whitespace-nowrap">
                              {s.label}
                            </td>
                            <td className="py-2 px-3 text-[#536878] whitespace-nowrap">
                              {s.agriYearLabel}
                            </td>
                            <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                              {s.sosDate}
                            </td>
                            <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                              {s.posDate}{" "}
                              <strong className="text-[#dc2626]">({s.pos.y.toFixed(3)})</strong>
                            </td>
                            <td className="py-2 px-3 text-[#1e293b] whitespace-nowrap">
                              {s.eosDate}
                            </td>
                            <td className="py-2 px-3 text-right text-[#0b4d78]">
                              {s.meanNdvi !== null ? s.meanNdvi.toFixed(3) : "--"}
                            </td>
                            <td className="py-2 px-3 text-right text-[#061b32]">
                              {s.amp.toFixed(3)}
                            </td>
                            <td className="py-2 px-3 text-right text-[#061b32]">{s.los}d</td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              <strong className="text-[#059669]">{s.auc.toFixed(1)}</strong>
                              {d.aucDeltaPct !== null ? (
                                <span
                                  className={`ml-1 ${
                                    d.aucDeltaPct >= 0 ? "text-[#059669]" : "text-[#dc2626]"
                                  }`}
                                >
                                  ({d.aucDeltaPct >= 0 ? "+" : ""}
                                  {d.aucDeltaPct.toFixed(1)}%)
                                </span>
                              ) : (
                                <span className="ml-1 text-[#536878]">(--)</span>
                              )}
                            </td>
                            <td
                              title={d.anomalyNote}
                              className={`py-2 px-3 font-sans font-semibold whitespace-nowrap ${statusClass}`}
                            >
                              <span className="inline-flex items-center gap-1">
                                {d.anomalyStatus === "Surge" ? (
                                  <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                                ) : d.anomalyStatus === "Stress" ? (
                                  <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                                ) : d.anomalyStatus === "Timing Shift" ? (
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                ) : d.anomalyStatus === "Low Confidence" ? (
                                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <Minus className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>{d.anomalyStatus}</span>
                              </span>
                            </td>
                            <td
                              title={s.qualitySummary}
                              className="py-2 px-3 font-sans whitespace-nowrap"
                            >
                              <span
                                className={`inline-flex items-center gap-1 font-semibold ${
                                  s.qualityTier === "High"
                                    ? "text-[#059669]"
                                    : s.qualityTier === "Moderate"
                                      ? "text-amber-700"
                                      : "text-[#dc2626]"
                                }`}
                              >
                                {s.qualityTier === "High" ? (
                                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>{s.qualityTier}</span>
                                <span className="font-mono font-normal text-[#536878]">
                                  · {s.validObsInSeason} obs · {s.cloudGapPct}% mask
                                </span>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default PhenologicalAnalysis;
