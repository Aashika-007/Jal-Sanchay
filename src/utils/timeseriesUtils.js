/**
 * timeseriesUtils.js
 * Scientific raw statistics, separate visual smoothing overlays, and gap-preserving multi-year alignment.
 */

/**
 * Computes scientific statistics strictly from raw valid (non-null, non-interpolated) observations.
 * Preserves full physically valid [-1, +1] spectral index range.
 */
export function computeRawSeriesStats(data, key = "NDVI") {
  if (!Array.isArray(data) || data.length === 0) {
    return {
      mean: null,
      median: null,
      min: null,
      max: null,
      valid_pixel_count: 0,
      observation_count: 0,
      total_observation_count: 0,
      missing_count: 0,
      missing_observation_count: 0,
    };
  }

  const validVals = [];
  let summedValidPixels = 0;
  let hasPerObsPixelCounts = false;

  for (const d of data) {
    if (d?.[`${key}_interpolated`]) continue;
    const v = d?.[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      validVals.push(v);
      const px =
        key === "NSMI"
          ? d?.valid_pixel_count_20m ?? d?.valid_pixel_count
          : d?.valid_pixel_count_10m ?? d?.valid_pixel_count;
      if (typeof px === "number" && Number.isFinite(px)) {
        hasPerObsPixelCounts = true;
        summedValidPixels += px;
      }
    }
  }

  const totalCount = data.length;
  const validCount = validVals.length;
  const missingCount = totalCount - validCount;

  if (validCount === 0) {
    return {
      mean: null,
      median: null,
      min: null,
      max: null,
      valid_pixel_count: hasPerObsPixelCounts ? summedValidPixels : 0,
      observation_count: 0,
      total_observation_count: totalCount,
      missing_count: missingCount,
      missing_observation_count: missingCount,
    };
  }

  const sorted = [...validVals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const sum = validVals.reduce((acc, v) => acc + v, 0);

  return {
    mean: Number((sum / validCount).toFixed(4)),
    median: Number(median.toFixed(4)),
    min: Number(sorted[0].toFixed(4)),
    max: Number(sorted[sorted.length - 1].toFixed(4)),
    valid_pixel_count: hasPerObsPixelCounts ? summedValidPixels : validCount,
    observation_count: validCount,
    total_observation_count: totalCount,
    missing_count: missingCount,
    missing_observation_count: missingCount,
  };
}

/**
 * Linearly interpolates internal nulls on a numeric array ONLY for visual curve smoothing,
 * then applies a 7-point Savitzky-Golay smoothing filter (falling back to 5-pt/3-pt at edges).
 * Raw observation arrays and statistics are never modified.
 */
export function smoothNumericArray(values) {
  if (!Array.isArray(values) || values.length === 0) return [];

  const nums = values.map((v) =>
    v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null
  );

  const knownIndices = [];
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] !== null) knownIndices.push(i);
  }
  if (knownIndices.length < 2) {
    return nums.map((v) => (v === null ? null : Number(v.toFixed(4))));
  }

  // Fill internal nulls strictly for continuous visual spline rendering (no edge extrapolation)
  const filled = [...nums];
  for (let i = 0; i < filled.length; i++) {
    if (filled[i] !== null) continue;
    let before;
    for (let k = i - 1; k >= 0; k--) {
      if (filled[k] !== null) {
        before = k;
        break;
      }
    }
    let after;
    for (let k = i + 1; k < filled.length; k++) {
      if (nums[k] !== null) {
        after = k;
        break;
      }
    }
    if (before === undefined || after === undefined) continue;
    const t = (i - before) / (after - before);
    filled[i] = filled[before] + t * (nums[after] - filled[before]);
  }

  const sg7 = [-2, 3, 6, 7, 6, 3, -2];
  const sg5 = [-3, 12, 17, 12, -3];

  return filled.map((v, i) => {
    if (v === null) return null;

    if (i >= 3 && i < filled.length - 3) {
      const w7 = [
        filled[i - 3],
        filled[i - 2],
        filled[i - 1],
        filled[i],
        filled[i + 1],
        filled[i + 2],
        filled[i + 3],
      ];
      if (!w7.some((x) => x === null)) {
        const s = w7.reduce((acc, x, idx) => acc + x * sg7[idx], 0) / 21;
        return Number(s.toFixed(4));
      }
    }

    if (i >= 2 && i < filled.length - 2) {
      const w5 = [filled[i - 2], filled[i - 1], filled[i], filled[i + 1], filled[i + 2]];
      if (!w5.some((x) => x === null)) {
        const s = w5.reduce((acc, x, idx) => acc + x * sg5[idx], 0) / 35;
        return Number(s.toFixed(4));
      }
    }

    if (i >= 1 && i < filled.length - 1 && filled[i - 1] !== null && filled[i + 1] !== null) {
      return Number(((filled[i - 1] + 2 * filled[i] + filled[i + 1]) / 4).toFixed(4));
    }

    return Number(v.toFixed(4));
  });
}

/**
 * Generates a separate visual smoothing array (interpolating over gaps + 7-pt Savitzky-Golay filter)
 * WITHOUT altering raw observations or scientific statistics.
 */
export function buildSeparateVisualSmoothedValues(data, key = "NDVI") {
  if (!Array.isArray(data) || data.length === 0) return [];
  const gapFilled = interpolateNulls(data, [key]);
  const vals = gapFilled.map((d) =>
    typeof d?.[key] === "number" && Number.isFinite(d[key]) ? d[key] : null
  );
  return smoothNumericArray(vals);
}

/**
 * Fills null values per index using linear interpolation ONLY for visual/derivative overlays.
 * Nulls at the start/end of a series are left as null (no extrapolation).
 */
export function interpolateNulls(data, keys = ["NDVI", "NDWI", "NSMI"]) {
  if (!Array.isArray(data) || data.length === 0) return data;

  const result = data.map((d) => ({ ...d }));

  keys.forEach((key) => {
    const knownIndices = [];
    result.forEach((d, i) => {
      if (d[key] !== null && d[key] !== undefined && Number.isFinite(Number(d[key]))) {
        knownIndices.push(i);
      }
    });

    if (knownIndices.length < 2) return;

    for (let i = 0; i < result.length; i++) {
      if (result[i][key] !== null && result[i][key] !== undefined) continue;

      const before = knownIndices.filter((ki) => ki < i).at(-1);
      const after = knownIndices.find((ki) => ki > i);

      if (before === undefined || after === undefined) continue;

      const t = (i - before) / (after - before);
      result[i][key] = Number(
        (
          Number(result[before][key]) +
          t * (Number(result[after][key]) - Number(result[before][key]))
        ).toFixed(4)
      );
      result[i][`${key}_interpolated`] = true;
    }
  });

  return result;
}

/**
 * Computes first and second discrete derivatives per index for visual inspection.
 */
export function computeDerivatives(data, keys = ["NDVI", "NDWI", "NSMI"]) {
  if (!Array.isArray(data) || data.length < 2) return data;

  const result = data.map((d) => ({ ...d }));
  const n = result.length;

  keys.forEach((key) => {
    const vals = result.map((d) => d[key] ?? null);

    const d1 = vals.map((v, i) => {
      if (v === null) return null;
      if (i === 0) return vals[1] !== null ? vals[1] - vals[0] : null;
      if (i === n - 1) return vals[n - 2] !== null ? vals[n - 1] - vals[n - 2] : null;
      if (vals[i - 1] === null || vals[i + 1] === null) return null;
      return (vals[i + 1] - vals[i - 1]) / 2;
    });

    const d2 = d1.map((v, i) => {
      if (v === null) return null;
      if (i === 0 || i === n - 1) return null;
      if (d1[i - 1] === null || d1[i + 1] === null) return null;
      return (d1[i + 1] - d1[i - 1]) / 2;
    });

    result.forEach((r, i) => {
      r[`${key}_d1`] = d1[i];
      r[`${key}_d2`] = d2[i];
    });
  });

  return result;
}

function toDayOfYear(dateObj) {
  const start = Date.UTC(dateObj.getUTCFullYear(), 0, 1);
  const current = Date.UTC(
    dateObj.getUTCFullYear(),
    dateObj.getUTCMonth(),
    dateObj.getUTCDate()
  );
  return Math.max(0, Math.min(365, Math.round((current - start) / 86400000)));
}

function formatMonthDayFromDoy(doy) {
  const ref = new Date(Date.UTC(2021, 0, 1 + Math.max(0, Math.min(364, Math.round(doy)))));
  const mm = String(ref.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(ref.getUTCDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

/**
 * Computes raw independent statistics per year for multi-year comparisons.
 * Never interpolates or normalizes away cloud-masked observations.
 */
export function computePerYearRawStats({
  baselineSeries = [],
  compareYears = [],
  compareSeriesMap = {},
  baselineLabel = "Baseline",
  valueKey = "NDVI",
}) {
  const rows = [];
  const baseStats = computeRawSeriesStats(baselineSeries, valueKey);
  rows.push({
    label: String(baselineLabel),
    isBaseline: true,
    ...baseStats,
  });

  for (const yr of compareYears || []) {
    const yrSeries = compareSeriesMap?.[yr] || [];
    const yrStats = computeRawSeriesStats(yrSeries, valueKey);
    rows.push({
      label: String(yr),
      isBaseline: false,
      ...yrStats,
    });
  }
  return rows;
}

/**
 * Aligns baseline and comparison years across 5-day Sentinel-2 seasonal bins WITHOUT
 * interpolating across missing/cloud-masked periods and WITHOUT forcing curve shapes to match.
 *
 * When no comparison years are active, returns the exact raw acquisition timeline untouched.
 */
export function buildYearComparisonCharts({
  baselineSeries = [],
  compareYears = [],
  compareSeriesMap = {},
  baselineLabel = "Baseline",
  valueKey = "NDVI",
}) {
  const validBaseline = Array.isArray(baselineSeries)
    ? baselineSeries
        .map((d) => ({
          ...d,
          ms: new Date(d.date).getTime(),
          val:
            d?.[valueKey] != null && Number.isFinite(Number(d[valueKey]))
              ? Number(d[valueKey])
              : null,
        }))
        .filter((d) => Number.isFinite(d.ms))
    : [];

  if (validBaseline.length === 0) {
    return {
      fullLabels: [],
      shortLabels: [],
      baselineValues: [],
      compareCurves: [],
      diffCurves: [],
      perYearStats: [],
      isSeasonalProjection: false,
      baselineLegend: `Baseline (${baselineLabel})`,
      axisNote: "",
    };
  }

  const activeYears = (compareYears || []).filter(
    (yr) => Array.isArray(compareSeriesMap?.[yr]) && compareSeriesMap[yr].length > 0
  );

  const perYearStats = computePerYearRawStats({
    baselineSeries: validBaseline,
    compareYears: activeYears,
    compareSeriesMap,
    baselineLabel,
    valueKey,
  });

  // Single series view (no active year comparison): return exact real acquisition dates & null gaps untouched
  if (activeYears.length === 0) {
    const fullLabels = validBaseline.map((d) => d.date);
    const firstMs = validBaseline[0].ms;
    const lastMs = validBaseline[validBaseline.length - 1].ms;
    const spanDays = (lastMs - firstMs) / 86400000;
    const shortLabels = validBaseline.map((d) =>
      spanDays > 375 ? String(d.date).slice(2, 10) : String(d.date).slice(5)
    );
    const baselineValues = validBaseline.map((d) => d.val);

    return {
      fullLabels,
      shortLabels,
      baselineValues,
      smoothedBaselineValues: smoothNumericArray(baselineValues),
      compareCurves: [],
      diffCurves: [],
      perYearStats,
      isSeasonalProjection: false,
      baselineLegend: `${valueKey} (${baselineLabel})`,
      axisNote: "",
    };
  }

  // Multi-year comparison: group ONLY real unmasked observations into 5-day DOY bins.
  // Any 5-day bin lacking valid clear observations stays null (cloud gaps are NEVER interpolated in raw stats).
  const BIN_DAYS = 5;
  const binIndexOfDoy = (doy) => Math.floor(doy / BIN_DAYS);

  const firstBaseMs = validBaseline[0].ms;
  const lastBaseMs = validBaseline[validBaseline.length - 1].ms;
  const baseSpanDays = (lastBaseMs - firstBaseMs) / 86400000;
  const isMultiYearBase = baseSpanDays > 375;

  const baseDoyList = validBaseline.map((d) => toDayOfYear(new Date(d.ms)));
  const minDoy = isMultiYearBase ? 0 : Math.min(...baseDoyList);
  const maxDoy = isMultiYearBase ? 364 : Math.max(...baseDoyList);

  const startBin = binIndexOfDoy(minDoy);
  const endBin = binIndexOfDoy(maxDoy);

  const binNumbers = [];
  if (endBin >= startBin) {
    for (let b = startBin; b <= endBin; b++) binNumbers.push(b);
  } else {
    // Cross-year seasonal window (e.g. Oct -> Mar): wrap cleanly around Dec/Jan
    for (let b = startBin; b <= binIndexOfDoy(364); b++) binNumbers.push(b);
    for (let b = 0; b <= endBin; b++) binNumbers.push(b);
  }

  const binToSlot = new Map();
  binNumbers.forEach((b, idx) => binToSlot.set(b, idx));

  const shortLabels = binNumbers.map((b) => formatMonthDayFromDoy(b * BIN_DAYS));
  const fullLabels = shortLabels;

  // Baseline bin averages (over valid unmasked acquisitions only; null when missing)
  const baseSums = new Array(binNumbers.length).fill(0);
  const baseCounts = new Array(binNumbers.length).fill(0);
  validBaseline.forEach((pt) => {
    if (pt.val === null) return;
    const bin = binIndexOfDoy(toDayOfYear(new Date(pt.ms)));
    const slot = binToSlot.get(bin);
    if (slot === undefined) return;
    baseSums[slot] += pt.val;
    baseCounts[slot] += 1;
  });
  const baselineValues = baseSums.map((s, idx) =>
    baseCounts[idx] > 0 ? Number((s / baseCounts[idx]).toFixed(4)) : null
  );
  const smoothedBaselineValues = smoothNumericArray(baselineValues);

  // Comparison years binned onto exact same 5-day DOY slots (cloud gaps remain null)
  const compareCurves = activeYears.map((yr) => {
    const yrSums = new Array(binNumbers.length).fill(0);
    const yrCounts = new Array(binNumbers.length).fill(0);
    for (const p of compareSeriesMap[yr] || []) {
      const dt = new Date(p.date);
      if (Number.isNaN(dt.getTime())) continue;
      if (p?.[valueKey] == null || !Number.isFinite(Number(p[valueKey]))) continue;
      const bin = binIndexOfDoy(toDayOfYear(dt));
      const slot = binToSlot.get(bin);
      if (slot === undefined) continue;
      yrSums[slot] += Number(p[valueKey]);
      yrCounts[slot] += 1;
    }
    const values = yrSums.map((s, idx) =>
      yrCounts[idx] > 0 ? Number((s / yrCounts[idx]).toFixed(4)) : null
    );
    return {
      year: yr,
      values,
      smoothedValues: smoothNumericArray(values),
    };
  });

  // Only compute difference where BOTH years have actual unmasked observations
  const diffCurves = compareCurves.map((c) => {
    const values = binNumbers.map((_, i) => {
      const b = baselineValues[i];
      const v = c.values[i];
      return b != null && v != null ? Number((v - b).toFixed(4)) : null;
    });
    return {
      year: c.year,
      values,
      smoothedValues: smoothNumericArray(values),
    };
  });

  return {
    fullLabels,
    shortLabels,
    baselineValues,
    smoothedBaselineValues,
    compareCurves,
    diffCurves,
    perYearStats,
    isSeasonalProjection: true,
    baselineLegend: isMultiYearBase
      ? `Baseline Multi-Year Mean (${baselineLabel})`
      : `${baselineLabel} (Raw Bins)`,
    axisNote:
      "5-day seasonal bins from real unmasked observations (cloud gaps preserved as null)",
  };
}