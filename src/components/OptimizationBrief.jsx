import React, { useMemo, useState, useEffect } from "react";
import { Sparkles, CheckCircle2, AlertTriangle, Bot, RefreshCw } from "lucide-react";
import { buildOptimizationBrief } from "../utils/optimizationBriefUtils";
import { chatRag } from "../services/api";

const TONE_BADGE = {
  optimal: "bg-emerald-50 text-emerald-800 border-emerald-200",
  moderate: "bg-amber-50 text-amber-800 border-amber-200",
  stressed: "bg-orange-50 text-orange-800 border-orange-200",
  bare: "bg-slate-100 text-slate-700 border-slate-300",
};

export default function OptimizationBrief({
  timeseries = [],
  valueKey = "NDVI",
  selectedPoint = null,
  compact = false,
}) {
  const brief = useMemo(
    () => buildOptimizationBrief({ timeseries, valueKey, selectedPoint }),
    [timeseries, valueKey, selectedPoint]
  );

  const [aiBrief, setAiBrief] = useState(null);
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiError, setAiError] = useState(null);

  useEffect(() => {
    setAiBrief(null);
    setAiError(null);
  }, [timeseries, valueKey, selectedPoint?.lat, selectedPoint?.lng]);

  if (!brief) return null;

  const handleGenerateAiBrief = async () => {
    setLoadingAi(true);
    setAiError(null);
    try {
      const resp = await chatRag({
        question:
          "Based on these loaded NDVI/NDWI/NSMI values, give a concise brief on the area's current condition and specific steps to improve it and make the area optimal.",
        context: {
          curve: timeseries,
          location: selectedPoint || undefined,
        },
      });
      if (resp?.success && resp?.answer) {
        setAiBrief(resp.answer);
      } else {
        throw new Error(resp?.error || "Unable to generate AI optimization brief.");
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "AI brief request failed.");
    } finally {
      setLoadingAi(false);
    }
  };

  return (
    <div
      className={`rounded-lg border border-slate-200 bg-[#f4f8f7] ${
        compact ? "p-2.5 space-y-1.5" : "p-3.5 space-y-2.5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[#059669] shrink-0" />
          <span className="text-xs font-semibold text-[#061b32] truncate">
            Selected Point Brief &amp; Optimization
          </span>
        </div>

        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
            TONE_BADGE[brief.statusTone] || TONE_BADGE.moderate
          }`}
        >
          {brief.statusTone === "optimal" ? (
            <CheckCircle2 className="w-3 h-3 shrink-0" />
          ) : (
            <AlertTriangle className="w-3 h-3 shrink-0" />
          )}
          <span>{brief.statusLabel}</span>
        </span>
      </div>

      <p className="m-0 text-[11px] leading-relaxed text-[#334155]">
        {brief.summary}
      </p>

      <div className="space-y-1">
        <div className="text-[11px] font-semibold text-[#0b4d78]">
          How to improve &amp; optimize:
        </div>
        <ul className="m-0 pl-4 space-y-0.5 text-[11px] leading-snug text-[#061b32] list-disc">
          {brief.recommendations.map((rec, idx) => (
            <li key={idx}>{rec}</li>
          ))}
        </ul>
      </div>

      {!aiBrief && brief.metrics.validObs > 0 && (
        <div className="pt-0.5 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleGenerateAiBrief}
            disabled={loadingAi}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 rounded-md bg-[#061b32] hover:bg-[#0b4d78] text-white text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            {loadingAi ? (
              <RefreshCw className="w-3 h-3 animate-spin" />
            ) : (
              <Bot className="w-3 h-3 text-[#bdeec8]" />
            )}
            <span>{loadingAi ? "Generating AI Brief..." : "Deep AI Optimization Plan"}</span>
          </button>
          {aiError && <span className="text-[10px] text-red-600 break-words">{aiError}</span>}
        </div>
      )}

      {aiBrief && (
        <div className="mt-1.5 pt-2 border-t border-slate-200 text-[11px] leading-relaxed text-[#061b32] whitespace-pre-wrap">
          {aiBrief}
        </div>
      )}
    </div>
  );
}
