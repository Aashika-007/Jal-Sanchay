import { computeRawSeriesStats } from "./timeseriesUtils";

/**
 * Generates an instant, telemetry-grounded Area Condition & Optimization Brief
 * whenever Sentinel-2 NDVI/NDWI/NSMI time-series observations are loaded.
 */
export function buildOptimizationBrief({
  timeseries = [],
  valueKey = "NDVI",
  selectedPoint = null,
} = {}) {
  if (!Array.isArray(timeseries) || timeseries.length === 0) {
    return null;
  }

  const key = valueKey === "TRUE_COLOR" ? "NDVI" : valueKey;
  const rawStats = computeRawSeriesStats(timeseries, key);
  const ndviStats = key === "NDVI" ? rawStats : computeRawSeriesStats(timeseries, "NDVI");
  const ndwiStats = computeRawSeriesStats(timeseries, "NDWI");
  const nsmiStats = computeRawSeriesStats(timeseries, "NSMI");

  const validPoints = timeseries.filter(
    (p) => typeof p?.[key] === "number" && Number.isFinite(p[key]) && p?.[`${key}_interpolated`] !== true
  );

  if (validPoints.length === 0 || rawStats.mean == null) {
    return {
      statusLabel: "Insufficient Clear Observations",
      statusTone: "bare",
      summary: `All ${timeseries.length} acquisitions in this window were cloud- or SCL-masked. No valid ${key} values are available yet to assess vegetation or moisture health.`,
      recommendations: [
        "Increase Max Cloud % (e.g., 40–60%) or expand the Start/End Date window to capture clear Sentinel-2 passes.",
        "Enable multi-year comparison to check whether clear observations exist in neighboring years.",
      ],
      metrics: {
        mean: null,
        median: null,
        min: null,
        max: null,
        validObs: 0,
        totalObs: timeseries.length,
        validPct: 0,
      },
    };
  }

  const mean = rawStats.mean;
  const median = rawStats.median ?? mean;
  const minVal = rawStats.min ?? mean;
  const maxVal = rawStats.max ?? mean;
  const amplitude = Number((maxVal - minVal).toFixed(4));
  const totalObs = rawStats.total_observation_count || timeseries.length;
  const validObs = rawStats.observation_count;
  const maskedObs = rawStats.missing_count;
  const validPct = totalObs > 0 ? Math.round((validObs / totalObs) * 100) : 0;

  let peakPt = validPoints[0];
  let lowPt = validPoints[0];
  for (const pt of validPoints) {
    if (pt[key] > peakPt[key]) peakPt = pt;
    if (pt[key] < lowPt[key]) lowPt = pt;
  }

  const absLat = selectedPoint?.lat != null ? Math.abs(Number(selectedPoint.lat)) : null;
  const isHighLatitude = absLat != null && absLat >= 55;

  // Determine canopy/condition tier
  let statusLabel = "Moderate Canopy Cover";
  let statusTone = "moderate";

  if (key === "NDWI") {
    if (mean >= 0.1) {
      statusLabel = "Active Surface Water";
      statusTone = "optimal";
    } else if (mean >= -0.15) {
      statusLabel = "Moist / Transitional Zone";
      statusTone = "moderate";
    } else {
      statusLabel = "Dry Surface / Low Open Water";
      statusTone = "stressed";
    }
  } else if (key === "NSMI") {
    if (mean >= 0.45) {
      statusLabel = "High Surface/Canopy Moisture";
      statusTone = "optimal";
    } else if (mean >= 0.2) {
      statusLabel = "Moderate Moisture Signal";
      statusTone = "moderate";
    } else {
      statusLabel = "Moisture Deficit Signal";
      statusTone = "stressed";
    }
  } else {
    if (mean >= 0.6) {
      statusLabel = "Optimal / Dense Vegetation";
      statusTone = "optimal";
    } else if (mean >= 0.4) {
      statusLabel = "Moderate — Improvable to Optimal";
      statusTone = "moderate";
    } else if (mean >= 0.2) {
      statusLabel = "Sparse / Stressed Cover";
      statusTone = "stressed";
    } else {
      statusLabel = "Bare Soil / Open Water / Low Cover";
      statusTone = "bare";
    }
  }

  // Build early vs late trajectory
  let trendNote = "";
  if (validPoints.length >= 4) {
    const q = Math.max(1, Math.floor(validPoints.length / 4));
    const earlyAvg = validPoints.slice(0, q).reduce((s, p) => s + p[key], 0) / q;
    const lateAvg = validPoints.slice(-q).reduce((s, p) => s + p[key], 0) / q;
    const diff = lateAvg - earlyAvg;
    if (diff > 0.04) {
      trendNote = `Greenness shows an upward late-window trend (+${diff.toFixed(3)}).`;
    } else if (diff < -0.04) {
      trendNote = `Greenness declines by ${diff.toFixed(3)} from early to late observations, pointing to post-peak senescence or moisture draw-down.`;
    } else {
      trendNote = `Canopy stays relatively steady across the observed window (amplitude ${amplitude.toFixed(3)}).`;
    }
  }

  const moistureParts = [];
  if (ndwiStats.mean != null) moistureParts.push(`NDWI ${ndwiStats.mean.toFixed(3)}`);
  if (nsmiStats.mean != null) moistureParts.push(`NSMI ${nsmiStats.mean.toFixed(3)}`);
  const moistureStr = moistureParts.length ? ` Companion moisture signals: ${moistureParts.join(" · ")}.` : "";

  const coordLabel =
    selectedPoint?.lat != null && selectedPoint?.lng != null
      ? `At ${Number(selectedPoint.lat).toFixed(4)}°N, ${Number(selectedPoint.lng).toFixed(4)}°E: `
      : "";

  const summary =
    `${coordLabel}${validObs}/${totalObs} clear passes (${validPct}% unmasked, ${maskedObs} masked). ` +
    `${key} averages ${mean.toFixed(4)} (median ${median.toFixed(4)}), peaking at ${maxVal.toFixed(4)} (${peakPt.date}) and dipping to ${minVal.toFixed(4)} (${lowPt.date}). ` +
    `${trendNote}${moistureStr}`;

  const recommendations = [];

  if (key === "NDVI" || ndviStats.mean != null) {
    const refMean = key === "NDVI" ? mean : ndviStats.mean;
    const refMin = key === "NDVI" ? minVal : ndviStats.min ?? refMean;

    if (refMean >= 0.6) {
      recommendations.push(
        "Maintain current soil-moisture balance and mulching/residue cover so NDVI stays ≥ 0.60 across peak growth."
      );
      if (refMin < 0.45) {
        recommendations.push(
          `Target the trough around ${lowPt.date} (${refMin.toFixed(3)}) with off-season cover crops or supplemental moisture to extend canopy duration.`
        );
      }
    } else if (refMean >= 0.4) {
      recommendations.push(
        `Lift baseline canopy from ${refMean.toFixed(3)} toward the ≥ 0.65 optimal zone by adding organic soil amendments, balanced NPK/micronutrients, and contour/conservation tillage.`
      );
      recommendations.push(
        `Bridge the low-vigor trough (${refMin.toFixed(3)} around ${lowPt.date}) with supplemental irrigation or moisture-retaining mulch / cover vegetation.`
      );
    } else if (refMean >= 0.2) {
      recommendations.push(
        `Vegetation vigor is constrained (mean ${refMean.toFixed(3)}). Prioritize rainwater harvesting / farm-pond recharge buffers, drip or deficit irrigation, and drought-tolerant cover crops.`
      );
      recommendations.push(
        "Reduce bare-soil evaporation with surface mulching and vegetative bunds to stabilize root-zone moisture."
      );
    } else {
      recommendations.push(
        `Low NDVI (${refMean.toFixed(3)}) indicates open water, fallow, or bare soil. If agricultural restoration is intended, establish soil moisture retention structures and starter ground cover.`
      );
    }
  }

  if (nsmiStats.mean != null && nsmiStats.mean < 0.25) {
    recommendations.push(
      `Low SWIR moisture proxy (NSMI ${nsmiStats.mean.toFixed(3)}) suggests surface/canopy dryness — schedule micro-irrigation or rainwater retention near this zone.`
    );
  } else if (ndwiStats.mean != null && ndwiStats.mean < -0.35 && key !== "NDWI") {
    recommendations.push(
      `Surface water index is dry (NDWI ${ndwiStats.mean.toFixed(3)}); proximity to a recharge pond or check-dam buffer can improve surrounding crop persistence.`
    );
  }

  if (validPct < 20) {
    recommendations.push(
      isHighLatitude
        ? `Only ${validObs}/${totalObs} scenes passed cloud/SCL masking (common at ${absLat.toFixed(1)}° latitude due to snow, low sun angle, and cloud cover). Focus the date window on May–Sep and toggle Compare Years to build a multi-year baseline.`
        : `High cloud/SCL masking (${maskedObs}/${totalObs} masked) leaves sparse coverage. Raise Max Cloud % to 40–50% or use Compare Years to fill seasonal gaps.`
    );
  }

  if (recommendations.length < 3) {
    recommendations.push(
      "Use Compare Years above to benchmark against 2019–2024 and verify whether interventions raise peak NDVI and season length."
    );
  }

  return {
    statusLabel,
    statusTone,
    summary,
    recommendations: recommendations.slice(0, 3),
    metrics: {
      mean,
      median,
      min: minVal,
      max: maxVal,
      amplitude,
      validObs,
      totalObs,
      validPct,
      peakDate: peakPt.date,
      lowDate: lowPt.date,
      meanNdwi: ndwiStats.mean,
      meanNsmi: nsmiStats.mean,
    },
  };
}
