/**
 * phenologyUtils.ts
 * Shared Savitzky-Golay smoothing, sub-acquisition threshold SOS/POS/EOS/LOS/AUC extraction,
 * cross-year Rabi YYYY–YY labeling, seasonal anomaly detection, and year-wise summary tables
 * strictly computed from real Sentinel-2 observations.
 */

export type SeasonType = "Kharif" | "Rabi" | "Zaid";
export type QualityTier = "High" | "Moderate" | "Low";
export type AnomalyStatus = "Normal" | "Surge" | "Stress" | "Timing Shift" | "Low Confidence";

export interface RawObservationInput {
  date: string;
  NDVI?: number | null;
  NDWI?: number | null;
  NSMI?: number | null;
  masked?: boolean;
  cloud_pct?: number | null;
  valid_pixel_count?: number;
  mask_reason?: string | null;
}

export interface ParsedPoint {
  date: Date;
  dateStr: string;
  ndvi: number | null;
  ndwi?: number | null;
  nsmi?: number | null;
  masked?: boolean;
}

export interface SeasonMetrics {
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

export interface SeasonProfile {
  seasonType: SeasonType;
  count: number;
  firstLabel: string;
  lastLabel: string;
  avgPeakNdvi: number;
  avgMeanNdvi: number | null;
  avgAmp: number;
  avgLos: number;
  avgAuc: number;
  avgExcessAuc: number;
  stdAuc: number;
  stdPeakNdvi: number;
  avgSosDoy: number;
  avgPosDoy: number;
  avgEosDoy: number;
  avgValidPct: number;
  highQualityCount: number;
  moderateQualityCount: number;
  lowQualityCount: number;
}

export interface SeasonDiagnostic {
  season: SeasonMetrics;
  baselineAuc: number;
  baselinePeak: number;
  aucDeltaPct: number | null;
  peakDelta: number | null;
  meanNdviDelta: number | null;
  losDeltaDays: number | null;
  sosShiftDays: number | null;
  zAuc: number | null;
  anomalyStatus: AnomalyStatus;
  anomalyNote: string;
}

export interface YearSummaryRow {
  year: number;
  validObs: number;
  maskedObs: number;
  totalObs: number;
  maskedPct: number;
  meanNdvi: number | null;
  medianNdvi: number | null;
  minNdvi: number | null;
  maxNdvi: number | null;
  stdDevNdvi: number | null;
  meanNdwi: number | null;
  meanNsmi: number | null;
  seasonsDetected: number;
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

const SG_COEFFS: Record<number, { c: number[]; norm: number }> = {
  5: { c: [-3, 12, 17, 12, -3], norm: 35 },
  7: { c: [-2, 3, 6, 7, 6, 3, -2], norm: 21 },
  9: { c: [-21, 14, 39, 54, 59, 54, 39, 14, -21], norm: 231 },
  11: { c: [-36, 9, 44, 69, 84, 89, 84, 69, 44, 9, -36], norm: 429 },
  13: { c: [-11, 0, 9, 16, 21, 24, 25, 24, 21, 16, 9, 0, -11], norm: 143 },
  15: { c: [-78, -13, 42, 87, 122, 147, 162, 167, 162, 147, 122, 87, 42, -13, -78], norm: 1105 },
};

export function getDayOfYear(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.max(1, Math.min(366, Math.floor((d.getTime() - start) / MS_PER_DAY)));
}

export function formatShortDate(ts: number): string {
  return new Date(ts).toISOString().split("T")[0];
}

export function applySavitzkyGolay(values: number[], windowSize = 9): number[] {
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
        if (i === iStart) return { x: dates[i].getTime(), y: sgValues[i] };
        const y0 = sgValues[i - 1];
        const y1 = sgValues[i];
        const t0 = dates[i - 1].getTime();
        const t1 = dates[i].getTime();
        const dy = y1 - y0;
        if (Math.abs(dy) < 1e-9) return { x: t1, y: threshold };
        const frac = Math.min(1, Math.max(0, (threshold - y0) / dy));
        return { x: t0 + frac * (t1 - t0), y: threshold };
      }
    }
    return { x: dates[iEnd].getTime(), y: sgValues[iEnd] };
  }

  for (let i = iStart; i <= iEnd; i++) {
    if (sgValues[i] <= threshold) {
      if (i === iStart) return { x: dates[i].getTime(), y: sgValues[i] };
      const y0 = sgValues[i - 1];
      const y1 = sgValues[i];
      const t0 = dates[i - 1].getTime();
      const t1 = dates[i].getTime();
      const dy = y1 - y0;
      if (Math.abs(dy) < 1e-9) return { x: t1, y: threshold };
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

export function extractMultiSeasonPhenology(
  dates: Date[],
  sgValues: number[],
  rawPoints?: Array<ParsedPoint & { ndvi: number }>,
  allParsedPoints?: ParsedPoint[]
): SeasonMetrics[] {
  const n = sgValues.length;
  const seasons: SeasonMetrics[] = [];
  const minPeakProminence = 0.08;
  const minDaysBetweenCycles = 50 * MS_PER_DAY;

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

    const greenupRate = ((matPt.y - sosPt.y) / greenupDays) * 10;
    const senescenceRate = ((senPt.y - eosPt.y) / senescenceDays) * 10;

    const totalAuc = computeTrapezoidalAuc(dates, sgValues, sosPt, eosPt, 0);
    const excessAuc = computeTrapezoidalAuc(dates, sgValues, sosPt, eosPt, baseline);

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

export function analyzeTimeseriesPhenology(
  series: RawObservationInput[],
  sgWindow = 9
) {
  if (!Array.isArray(series) || series.length === 0) {
    return null;
  }

  const parsedData: ParsedPoint[] = [];
  for (const row of series) {
    if (!row?.date) continue;
    const d = new Date(`${row.date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) continue;
    const ndvi =
      typeof row.NDVI === "number" && Number.isFinite(row.NDVI) ? row.NDVI : null;
    const ndwi =
      typeof row.NDWI === "number" && Number.isFinite(row.NDWI) ? row.NDWI : null;
    const nsmi =
      typeof row.NSMI === "number" && Number.isFinite(row.NSMI) ? row.NSMI : null;

    parsedData.push({
      date: d,
      dateStr: row.date,
      ndvi,
      ndwi,
      nsmi,
      masked: Boolean(row.masked) || ndvi === null,
    });
  }

  parsedData.sort((a, b) => a.date.getTime() - b.date.getTime());
  const validPoints = parsedData.filter(
    (p): p is ParsedPoint & { ndvi: number } =>
      typeof p.ndvi === "number" && Number.isFinite(p.ndvi)
  );
  if (validPoints.length === 0) return null;

  const validDates = validPoints.map((p) => p.date);
  const validRawNdvi = validPoints.map((p) => p.ndvi);

  const availableWindows = [15, 13, 11, 9, 7, 5];
  const effectiveSgWindow =
    validPoints.length < 5
      ? 0
      : validPoints.length >= sgWindow
        ? sgWindow
        : availableWindows.find((w) => w <= validPoints.length) || 5;

  const sgValues =
    effectiveSgWindow >= 5 ? applySavitzkyGolay(validRawNdvi, effectiveSgWindow) : validRawNdvi;

  const sgByDate = new Map<string, number>();
  validPoints.forEach((p, idx) => {
    sgByDate.set(p.dateStr, Number(sgValues[idx].toFixed(4)));
  });

  const seasons =
    effectiveSgWindow >= 5
      ? extractMultiSeasonPhenology(validDates, sgValues, validPoints, parsedData)
      : [];

  // Build seasonal baseline profiles & anomaly flags
  const seasonOrder: SeasonType[] = ["Kharif", "Rabi", "Zaid"];
  const bySeason: Record<SeasonType, SeasonMetrics[]> = {
    Kharif: [],
    Rabi: [],
    Zaid: [],
  };
  seasons.forEach((s) => bySeason[s.seasonType].push(s));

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

  const profiles: SeasonProfile[] = seasonOrder.map((sType) => {
    const items = bySeason[sType];
    const count = items.length;
    if (count === 0) {
      return {
        seasonType: sType,
        count: 0,
        firstLabel: "--",
        lastLabel: "--",
        avgPeakNdvi: 0,
        avgMeanNdvi: null,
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
      stdAuc: calcStd(items.map((i) => i.auc), avgAuc),
      stdPeakNdvi: calcStd(items.map((i) => i.pos.y), avgPeakNdvi),
      avgSosDoy: circularMeanDoy(items.map((i) => i.sosDoy)),
      avgPosDoy: circularMeanDoy(items.map((i) => i.posDoy)),
      avgEosDoy: circularMeanDoy(items.map((i) => i.eosDoy)),
      avgValidPct,
      highQualityCount: items.filter((i) => i.qualityTier === "High").length,
      moderateQualityCount: items.filter((i) => i.qualityTier === "Moderate").length,
      lowQualityCount: items.filter((i) => i.qualityTier === "Low").length,
    };
  });

  const profileMap: Record<SeasonType, SeasonProfile> = {
    Kharif: profiles[0],
    Rabi: profiles[1],
    Zaid: profiles[2],
  };

  const diagnostics: SeasonDiagnostic[] = seasons.map((s) => {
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
      : `Single ${s.seasonType} cycle in selected window; load ≥ 2 years for seasonal baseline.`;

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
      anomalyNote = `Sparse observations (${s.cloudGapPct}% masked, max ${s.maxGapDays}d gap).`;
    } else if (isLargeAucDrop) {
      anomalyStatus = "Stress";
      anomalyNote = `AUC ${aucDeltaPct !== null ? `${aucDeltaPct.toFixed(1)}%` : ""} & Peak ${
        peakDelta !== null ? peakDelta.toFixed(3) : ""
      } below ${s.seasonType} baseline.`;
    } else if (isLargeAucSurge) {
      anomalyStatus = "Surge";
      anomalyNote = `AUC +${aucDeltaPct !== null ? `${aucDeltaPct.toFixed(1)}%` : ""} & Peak +${
        peakDelta !== null ? peakDelta.toFixed(3) : ""
      } above ${s.seasonType} baseline.`;
    } else if (isTimingAnomaly) {
      anomalyStatus = "Timing Shift";
      const parts: string[] = [];
      if (sosShiftDays !== null && Math.abs(sosShiftDays) >= 20) {
        parts.push(
          `SOS ${sosShiftDays > 0 ? `+${sosShiftDays}d later` : `${Math.abs(sosShiftDays)}d earlier`}`
        );
      }
      if (losDeltaDays !== null && Math.abs(losDeltaDays) >= 25) {
        parts.push(`LOS ${losDeltaDays > 0 ? `+${losDeltaDays}d` : `${losDeltaDays}d`}`);
      }
      anomalyNote = `${parts.join(", ")} vs ${s.seasonType} baseline.`;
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

  // Year-wise raw table strictly computed from real observations per calendar year
  const byYear = new Map<number, ParsedPoint[]>();
  parsedData.forEach((p) => {
    const yr = p.date.getUTCFullYear();
    if (!byYear.has(yr)) byYear.set(yr, []);
    byYear.get(yr)!.push(p);
  });

  const yearWiseRows: YearSummaryRow[] = Array.from(byYear.keys())
    .sort((a, b) => a - b)
    .map((yr) => {
      const pts = byYear.get(yr)!;
      const valid = pts.filter((p): p is ParsedPoint & { ndvi: number } => p.ndvi !== null);
      const totalObs = pts.length;
      const validObs = valid.length;
      const maskedObs = totalObs - validObs;
      const maskedPct = totalObs > 0 ? Math.round((maskedObs / totalObs) * 100) : 0;
      const vals = valid.map((p) => p.ndvi).sort((a, b) => a - b);

      let meanNdvi: number | null = null;
      let medianNdvi: number | null = null;
      let minNdvi: number | null = null;
      let maxNdvi: number | null = null;
      let stdDevNdvi: number | null = null;

      if (vals.length > 0) {
        const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
        const mid = Math.floor(vals.length / 2);
        const median = vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
        const variance = vals.reduce((s, v) => s + (v - mean) * (v - mean), 0) / vals.length;
        meanNdvi = Number(mean.toFixed(4));
        medianNdvi = Number(median.toFixed(4));
        minNdvi = Number(vals[0].toFixed(4));
        maxNdvi = Number(vals[vals.length - 1].toFixed(4));
        stdDevNdvi = Number(Math.sqrt(variance).toFixed(4));
      }

      const ndwiVals = valid.map((p) => p.ndwi).filter((v): v is number => typeof v === "number");
      const nsmiVals = valid.map((p) => p.nsmi).filter((v): v is number => typeof v === "number");

      return {
        year: yr,
        validObs,
        maskedObs,
        totalObs,
        maskedPct,
        meanNdvi,
        medianNdvi,
        minNdvi,
        maxNdvi,
        stdDevNdvi,
        meanNdwi: ndwiVals.length
          ? Number((ndwiVals.reduce((s, v) => s + v, 0) / ndwiVals.length).toFixed(4))
          : null,
        meanNsmi: nsmiVals.length
          ? Number((nsmiVals.reduce((s, v) => s + v, 0) / nsmiVals.length).toFixed(4))
          : null,
        seasonsDetected: seasons.filter((s) => s.year === yr).length,
      };
    });

  return {
    parsedData,
    validPoints,
    sgByDate,
    effectiveSgWindow,
    seasons,
    profiles,
    diagnostics,
    yearWiseRows,
  };
}
