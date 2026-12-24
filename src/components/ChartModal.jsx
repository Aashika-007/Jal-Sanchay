import React, { useState, useRef, useEffect } from "react";
import { Line } from "react-chartjs-2";
import {
  Chart as ChartJS,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Legend,
  Tooltip,
} from "chart.js";
import {
  Download,
  Sprout,
  Bot,
  Minimize2,
  X,
  MapPin,
  RotateCcw,
  Send,
  AlertTriangle,
} from "lucide-react";
import {
  interpolateNulls,
  computeDerivatives,
  buildYearComparisonCharts,
  computeRawSeriesStats,
  buildSeparateVisualSmoothedValues,
} from "../utils/timeseriesUtils";
import { analyzeRag, chatRag } from "../services/api";
import { escapeCsvCell } from "../utils/csvUtils";
import { HoverTooltip } from "./HoverTooltip";

ChartJS.register(
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Legend,
  Tooltip
);

function StatCard({ label, value, unit }) {
  return (
    <div className="bg-[#f4f8f7] border border-slate-200 rounded-xl p-3.5 sm:p-5">
      <div className="text-xs font-medium text-[#536878]">{label}</div>
      <div className="text-2xl sm:text-3xl font-bold text-[#059669] mt-1.5 font-mono tabular-nums leading-none">
        {value}
      </div>
      <div className="text-xs text-[#536878] mt-1.5">{unit}</div>
    </div>
  );
}

function FilterButton({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer border ${
        active
          ? "bg-[#061b32] text-white border-[#061b32] shadow-xs"
          : "bg-white text-[#536878] border-slate-200 hover:text-[#061b32] hover:border-slate-300"
      }`}
    >
      {children}
    </button>
  );
}

function FormattedText({ text }) {
  const parts = String(text || "").split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </>
  );
}

// ─── Chatbot Panel ──────────────────────────────────────────────────────────
function ChatbotPanel({
  timeseries,
  stats,
  selectedPoint,
  form,
  compareYears = [],
  compareSeriesMap = {},
  onClose,
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isAnalyzed, setIsAnalyzed] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [analyzeError, setAnalyzeError] = useState(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  const rawData = Array.isArray(timeseries) ? timeseries : [];

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isSending]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape" && onClose) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const analyzeData = async () => {
    setIsAnalyzing(true);
    setAnalyzeError(null);

    try {
      const responseJson = await analyzeRag({
        data: rawData,
        location: selectedPoint,
        dateRange: form ? `${form.start_date} to ${form.end_date}` : undefined,
        compareYears,
      });

      if (!responseJson.success) {
        throw new Error(responseJson.error || "Analysis failed");
      }

      const analysis = responseJson.analysis || {};
      const greeting =
        analysis.summary ||
        `Indexed ${rawData.length} Sentinel-2 observations. Ask about peak/low dates, seasonal cycles, decline windows, anomalies, or pond moisture proxies.`;

      setIsAnalyzed(true);
      setMessages([{ role: "assistant", text: greeting }]);
      setTimeout(() => inputRef.current?.focus(), 60);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Analysis connection error";
      setAnalyzeError(msg);
      setMessages([
        {
          role: "assistant",
          text: `Could not connect to the analysis service. Please ensure the backend is running.\n\nError: ${msg}`,
          isError: true,
        },
      ]);
    } finally {
      setIsAnalyzing(false);
    }
  };

  useEffect(() => {
    if (rawData.length > 0) {
      setIsAnalyzed(false);
      analyzeData();
    }
  }, [rawData.length, selectedPoint?.lat, selectedPoint?.lng]);

  const sendMessage = async (overrideText) => {
    const trimmed = (typeof overrideText === "string" ? overrideText : input).trim();
    if (!trimmed || isSending) return;

    const userMsg = { role: "user", text: trimmed };
    setMessages((prev) => [...prev, userMsg]);
    if (typeof overrideText !== "string") setInput("");
    setIsSending(true);

    try {
      const compareSeriesPayload = {};
      compareYears.forEach((yr) => {
        if (Array.isArray(compareSeriesMap[yr])) {
          compareSeriesPayload[yr] = compareSeriesMap[yr];
        }
      });

      const responseJson = await chatRag({
        question: trimmed,
        context: {
          curve: rawData,
          stats,
          location: selectedPoint,
          dateRange: form ? `${form.start_date} to ${form.end_date}` : undefined,
          compareYears,
          compareSeries: compareSeriesPayload,
          analysis: messages?.[0]?.text || "",
          history: messages.slice(-6).map((m) => ({ role: m.role, text: m.text })),
        },
      });

      if (!responseJson.success) {
        throw new Error(responseJson.error || "Chat failed");
      }

      let reply = responseJson.answer;
      if (typeof reply === "object") {
        reply = reply.answer || JSON.stringify(reply);
      }

      setMessages((prev) => [...prev, { role: "assistant", text: reply }]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Chat error";
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Error: ${msg}`,
          isError: true,
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const quickPrompts = [
    "Peak & lowest NDVI dates?",
    "Seasonal behavior (Kharif vs Rabi)?",
    "Vegetation decline & anomalies?",
    "NDWI & NSMI water proxy trends?",
    ...(compareYears.length > 0 ? ["Compare selected years ΔNDVI?"] : []),
  ];

  return (
    <div
      className="absolute inset-2 sm:inset-auto sm:bottom-5 sm:right-5 sm:w-[410px] sm:max-w-[calc(100%-2.5rem)] sm:h-[540px] sm:max-h-[calc(100%-5.5rem)] bg-white rounded-[14px] border border-slate-300 flex flex-col overflow-hidden z-[1010]"
      style={{
        boxShadow: "0 20px 50px rgba(6, 27, 50, 0.24)",
        animation: "chatSlideUp 0.2s ease-out",
      }}
    >
      <style>{`
        @keyframes chatSlideUp {
          from { opacity: 0; transform: translateY(12px) scale(0.98); }
          to   { opacity: 1; transform: translateY(0)   scale(1);    }
        }
        @keyframes dotPulse {
          0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
          40%            { transform: scale(1);   opacity: 1;   }
        }
      `}</style>

      {/* Header */}
      <div className="px-4 py-3 bg-[#061b32] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center text-[#bdeec8] shrink-0">
            <Bot className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div
              className="text-white font-bold text-sm leading-tight truncate"
              style={{ fontFamily: "Georgia, serif" }}
            >
              Curve Analyst AI
            </div>
            <div className="text-[#bce5e5] text-[11px] font-mono tabular-nums truncate">
              {isAnalyzing
                ? "Analyzing curve…"
                : isAnalyzed
                ? `${rawData.length} pts${selectedPoint ? ` · ${selectedPoint.lat.toFixed(3)}°N` : ""}`
                : analyzeError
                ? "Connection error"
                : "Initializing…"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={analyzeData}
            disabled={isAnalyzing || rawData.length === 0}
            className="p-1.5 rounded-lg bg-white/12 hover:bg-white/25 text-white border border-white/20 cursor-pointer disabled:opacity-40 transition-colors"
            title="Reset & re-analyze curve"
            aria-label="Reset conversation"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${isAnalyzing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (onClose) onClose();
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/18 hover:bg-red-500/90 text-white border border-white/25 text-xs font-semibold cursor-pointer transition-colors"
            aria-label="Close AI chat"
            title="Close AI chat (Esc)"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-[#f4f8f7]">
        {isAnalyzing && messages.length === 0 && (
          <div className="flex items-start gap-2">
            <div className="w-7 h-7 rounded-lg bg-[#061b32] text-[#bdeec8] flex items-center justify-center shrink-0">
              <Bot className="w-3.5 h-3.5" />
            </div>
            <div className="bg-white rounded-r-xl rounded-bl-xl px-3.5 py-2.5 border border-slate-200 flex items-center gap-1.5">
              <span className="text-xs text-[#0b4d78] font-semibold">Analyzing curve metrics</span>
              {[0, 0.15, 0.3].map((delay, i) => (
                <span
                  key={i}
                  style={{
                    width: "5px",
                    height: "5px",
                    borderRadius: "50%",
                    background: "#0b4d78",
                    display: "inline-block",
                    animation: `dotPulse 1.2s ease-in-out ${delay}s infinite`,
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`flex items-start gap-2 ${msg.role === "user" ? "flex-row-reverse" : "flex-row"}`}
          >
            {msg.role === "assistant" && (
              <div className="w-7 h-7 rounded-lg bg-[#061b32] text-[#bdeec8] flex items-center justify-center shrink-0 mt-0.5">
                <Bot className="w-3.5 h-3.5" />
              </div>
            )}
            <div
              className={`max-w-[85%] px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                msg.role === "user"
                  ? "bg-[#061b32] text-white rounded-l-xl rounded-br-xl"
                  : msg.isError
                  ? "bg-red-50 text-red-700 border border-red-200 rounded-r-xl rounded-bl-xl"
                  : "bg-white text-[#061b32] border border-slate-200 rounded-r-xl rounded-bl-xl"
              }`}
            >
              <FormattedText text={msg.text} />
            </div>
          </div>
        ))}

        {isSending && (
          <div className="flex items-start gap-2">
            <div className="w-7 h-7 rounded-lg bg-[#061b32] text-[#bdeec8] flex items-center justify-center shrink-0">
              <Bot className="w-3.5 h-3.5" />
            </div>
            <div className="bg-white rounded-r-xl rounded-bl-xl px-3.5 py-2.5 border border-slate-200 flex gap-1.5 items-center">
              {[0, 0.15, 0.3].map((delay, i) => (
                <span
                  key={i}
                  style={{
                    width: "6px",
                    height: "6px",
                    borderRadius: "50%",
                    background: "#0b4d78",
                    display: "inline-block",
                    animation: `dotPulse 1.2s ease-in-out ${delay}s infinite`,
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {analyzeError && !isAnalyzing && (
          <div className="text-center pt-1">
            <button
              type="button"
              onClick={analyzeData}
              className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs text-[#0b4d78] font-semibold cursor-pointer hover:border-[#0b4d78]"
            >
              Retry Connection
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Quick Prompt Suggestions */}
      {isAnalyzed && (
        <div className="px-3 py-2 bg-white border-t border-slate-200 flex gap-1.5 overflow-x-auto shrink-0">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isSending}
              onClick={() => sendMessage(prompt)}
              className="px-2.5 py-1 rounded-md bg-[#f4f8f7] hover:bg-[#e6f2f8] border border-slate-200 hover:border-[#0b4d78] text-[#061b32] text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 transition-colors"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {/* Input Row */}
      <div className="px-3 py-2.5 border-t border-slate-200 bg-white flex gap-2 items-end shrink-0">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isAnalyzed ? "Ask about peaks, trends, seasons, or ponds…" : "Analyzing curve…"}
          disabled={!isAnalyzed || isSending}
          rows={1}
          className="flex-1 resize-none border border-slate-300 focus:border-[#0b4d78] focus:outline-none rounded-lg px-3 py-2 text-base sm:text-xs text-[#061b32] bg-white disabled:bg-slate-50 leading-snug max-h-20 overflow-y-auto"
        />
        <button
          type="button"
          onClick={() => sendMessage()}
          disabled={!isAnalyzed || !input.trim() || isSending}
          className="w-9 h-9 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] disabled:opacity-45 disabled:cursor-not-allowed text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          aria-label="Send message"
        >
          <Send className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

// ─── Main ChartModal ────────────────────────────────────────────────────────
export function ChartModal({
  showModal,
  isFullscreen,
  selectedPoint,
  analysisMode = "point",
  timeseries,
  stats,
  apiError = null,
  toggleFullscreen,
  closeModal,
  exportToPhenology,
  form,
  compareYears = [],
  compareSeriesMap = {},
  toggleCompareYear,
  clearCompareYears,
  loadingCompare = false,
}) {
  const [activeIndices, setActiveIndices] = useState({
    NDVI: true,
    NDWI: false,
    NSMI: false,
  });
  const [selectedDerivatives, setSelectedDerivatives] = useState({
    raw: true,
    smoothed: true,
    d1: false,
    d2: false,
  });
  const [showChatbot, setShowChatbot] = useState(false);

  const toggleIndex = (index) =>
    setActiveIndices((prev) => ({ ...prev, [index]: !prev[index] }));

  const toggleDerivative = (derivative) =>
    setSelectedDerivatives((prev) => ({ ...prev, [derivative]: !prev[derivative] }));

  const primaryIndex = activeIndices.NDVI
    ? "NDVI"
    : activeIndices.NDWI
      ? "NDWI"
      : activeIndices.NSMI
        ? "NSMI"
        : "NDVI";

  const rawTimeseries = React.useMemo(
    () => (Array.isArray(timeseries) ? timeseries : []),
    [timeseries]
  );

  const visualSmoothedValues = React.useMemo(
    () => buildSeparateVisualSmoothedValues(rawTimeseries, primaryIndex),
    [rawTimeseries, primaryIndex]
  );

  const visualSmoothedByIndex = React.useMemo(
    () => ({
      NDVI: buildSeparateVisualSmoothedValues(rawTimeseries, "NDVI"),
      NDWI: buildSeparateVisualSmoothedValues(rawTimeseries, "NDWI"),
      NSMI: buildSeparateVisualSmoothedValues(rawTimeseries, "NSMI"),
    }),
    [rawTimeseries]
  );

  const derivativeTimeseries = React.useMemo(() => {
    if (rawTimeseries.length === 0) return [];
    const filledForDiffOnly = interpolateNulls(rawTimeseries);
    return computeDerivatives(filledForDiffOnly);
  }, [rawTimeseries]);

  // Strict scientific statistics from raw unmasked observations ONLY
  const rawStats = React.useMemo(() => {
    const computed = computeRawSeriesStats(rawTimeseries, primaryIndex);
    if (!stats || primaryIndex !== (stats.indexKey || "NDVI")) return computed;
    return {
      ...computed,
      mean: stats.mean ?? computed.mean,
      median: stats.median ?? computed.median,
      min: stats.min ?? computed.min,
      max: stats.max ?? computed.max,
      valid_pixel_count: stats.valid_pixel_count ?? computed.valid_pixel_count,
      observation_count: stats.observation_count ?? computed.observation_count,
      total_observation_count: stats.total_observation_count ?? computed.total_observation_count,
      missing_count: stats.missing_count ?? computed.missing_count,
    };
  }, [rawTimeseries, stats, primaryIndex]);

  const baseLabel = React.useMemo(() => {
    const sYr = form?.start_date?.slice(0, 4);
    const eYr = form?.end_date?.slice(0, 4);
    if (sYr && eYr && eYr !== sYr) return `${sYr}–${eYr}`;
    return sYr || "Baseline";
  }, [form]);

  const alignedComparison = React.useMemo(
    () =>
      buildYearComparisonCharts({
        baselineSeries: rawTimeseries,
        compareYears,
        compareSeriesMap,
        baselineLabel: baseLabel,
        valueKey: primaryIndex,
      }),
    [rawTimeseries, compareYears, compareSeriesMap, baseLabel, primaryIndex]
  );

  const buildDatasets = () => {
    const datasets = [];
    if (rawTimeseries.length === 0) return datasets;

    if (!alignedComparison.isSeasonalProjection && selectedDerivatives.d2) {
      datasets.push({
        label: `${primaryIndex} (d2 visual)`,
        data: derivativeTimeseries.map((d) => d[`${primaryIndex}_d2`] ?? null),
        borderColor: "#15803d",
        borderWidth: 2,
        fill: false,
        tension: 0.42,
        cubicInterpolationMode: "monotone",
        spanGaps: true,
        pointRadius: 0,
        pointHoverRadius: 3,
        order: 4,
        segment: { borderDash: () => [2, 3] },
      });
    }

    if (!alignedComparison.isSeasonalProjection && selectedDerivatives.d1) {
      datasets.push({
        label: `${primaryIndex} (d1 visual)`,
        data: derivativeTimeseries.map((d) => d[`${primaryIndex}_d1`] ?? null),
        borderColor: "#16a34a",
        borderWidth: 2,
        fill: false,
        tension: 0.42,
        cubicInterpolationMode: "monotone",
        spanGaps: true,
        pointRadius: 0,
        pointHoverRadius: 3,
        order: 3,
        segment: { borderDash: () => [6, 4] },
      });
    }

    // Multi-year comparison mode: support smooth SG curves for baseline AND every comparison year
    if (alignedComparison.isSeasonalProjection) {
      if (selectedDerivatives.smoothed) {
        datasets.push({
          label: `${alignedComparison.baselineLegend} (Smooth)`,
          data: alignedComparison.smoothedBaselineValues,
          borderColor: "#059669",
          backgroundColor: "rgba(5, 150, 105, 0.08)",
          borderWidth: 2.5,
          fill: false,
          tension: 0.42,
          cubicInterpolationMode: "monotone",
          spanGaps: true,
          pointRadius: 0,
          pointHoverRadius: 4,
          order: 1,
        });
      }

      if (selectedDerivatives.raw) {
        datasets.push({
          label: alignedComparison.baselineLegend,
          data: alignedComparison.baselineValues,
          borderColor: selectedDerivatives.smoothed ? "rgba(5, 150, 105, 0.45)" : "#10b981",
          backgroundColor: "rgba(16, 185, 129, 0.08)",
          borderWidth: selectedDerivatives.smoothed ? 1.25 : 2,
          showLine: !selectedDerivatives.smoothed,
          fill: false,
          tension: 0.3,
          cubicInterpolationMode: "monotone",
          spanGaps: false,
          pointRadius: selectedDerivatives.smoothed ? 2 : 2.5,
          pointHoverRadius: 4,
          order: 3,
        });
      }

      const comparePalette = ["#0b4d78", "#d97706", "#7c3aed", "#0891b2", "#dc2626"];
      alignedComparison.compareCurves.forEach((c, idx) => {
        const color = comparePalette[idx % comparePalette.length];
        if (selectedDerivatives.smoothed) {
          datasets.push({
            label: `${primaryIndex} (${c.year} Smooth)`,
            data: c.smoothedValues,
            borderColor: color,
            borderWidth: 2.25,
            fill: false,
            tension: 0.42,
            cubicInterpolationMode: "monotone",
            spanGaps: true,
            pointRadius: 0,
            pointHoverRadius: 4,
            order: 2,
          });
        }
        if (selectedDerivatives.raw) {
          datasets.push({
            label: `${primaryIndex} (${c.year} Raw)`,
            data: c.values,
            borderColor: color,
            backgroundColor: color,
            borderWidth: selectedDerivatives.smoothed ? 1.25 : 2,
            borderDash: selectedDerivatives.smoothed ? undefined : [5, 3],
            showLine: !selectedDerivatives.smoothed,
            fill: false,
            tension: 0.3,
            cubicInterpolationMode: "monotone",
            spanGaps: false,
            pointRadius: 2,
            pointHoverRadius: 3.5,
            order: 4,
          });
        }
      });

      return datasets;
    }

    // Single-series mode: smooth SG curves + raw observations
    if (selectedDerivatives.smoothed) {
      if (activeIndices.NDVI) {
        datasets.push({
          label: "NDVI (SG Smoothed Visual)",
          data: visualSmoothedByIndex.NDVI,
          borderColor: "#0284c7",
          borderWidth: 2.5,
          fill: false,
          tension: 0.42,
          cubicInterpolationMode: "monotone",
          spanGaps: true,
          pointRadius: 0,
          pointHoverRadius: 4,
          order: 1,
        });
      }
      if (activeIndices.NDWI) {
        datasets.push({
          label: "NDWI (SG Smoothed Visual)",
          data: visualSmoothedByIndex.NDWI,
          borderColor: "#0369a1",
          borderWidth: 2.25,
          borderDash: [4, 2],
          fill: false,
          tension: 0.42,
          cubicInterpolationMode: "monotone",
          spanGaps: true,
          pointRadius: 0,
          pointHoverRadius: 4,
          order: 1,
        });
      }
      if (activeIndices.NSMI) {
        datasets.push({
          label: "NSMI (SG Smoothed Visual)",
          data: visualSmoothedByIndex.NSMI,
          borderColor: "#b45309",
          borderWidth: 2.25,
          borderDash: [4, 2],
          fill: false,
          tension: 0.42,
          cubicInterpolationMode: "monotone",
          spanGaps: true,
          pointRadius: 0,
          pointHoverRadius: 4,
          order: 1,
        });
      }
    }

    if (activeIndices.NDVI && selectedDerivatives.raw) {
      datasets.push({
        label: `NDVI ${baseLabel} (Raw 10m)`,
        data: rawTimeseries.map((d) => d.NDVI),
        borderColor: selectedDerivatives.smoothed ? "rgba(16, 185, 129, 0.55)" : "#10b981",
        backgroundColor: "rgba(16, 185, 129, 0.1)",
        borderWidth: selectedDerivatives.smoothed ? 1.5 : 2,
        fill: !selectedDerivatives.smoothed && !activeIndices.NDWI && !activeIndices.NSMI,
        tension: 0.3,
        cubicInterpolationMode: "monotone",
        spanGaps: false,
        pointRadius: 2.5,
        pointHoverRadius: 4,
        order: 2,
      });
    }

    if (activeIndices.NDWI && selectedDerivatives.raw) {
      datasets.push({
        label: `NDWI ${baseLabel} (Raw 10m)`,
        data: rawTimeseries.map((d) => d.NDWI),
        borderColor: selectedDerivatives.smoothed ? "rgba(2, 132, 199, 0.5)" : "#0284c7",
        borderWidth: selectedDerivatives.smoothed ? 1.5 : 2,
        fill: false,
        tension: 0.3,
        cubicInterpolationMode: "monotone",
        spanGaps: false,
        pointRadius: 2,
        pointHoverRadius: 4,
        order: 2,
      });
    }

    if (activeIndices.NSMI && selectedDerivatives.raw) {
      datasets.push({
        label: `NSMI ${baseLabel} (Raw 20m SWIR)`,
        data: rawTimeseries.map((d) => d.NSMI),
        borderColor: selectedDerivatives.smoothed ? "rgba(217, 119, 6, 0.5)" : "#d97706",
        borderWidth: selectedDerivatives.smoothed ? 1.5 : 2,
        fill: false,
        tension: 0.3,
        cubicInterpolationMode: "monotone",
        spanGaps: false,
        pointRadius: 2,
        pointHoverRadius: 4,
        order: 2,
      });
    }

    return datasets;
  };

  const diffChartData = React.useMemo(() => {
    const comparePalette = ["#0b4d78", "#d97706", "#7c3aed", "#0891b2", "#dc2626"];
    if (alignedComparison.diffCurves.length > 0 && alignedComparison.shortLabels.length > 0) {
      const labels = alignedComparison.shortLabels;
      const useSmooth = selectedDerivatives.smoothed;
      const datasets = alignedComparison.diffCurves.map((c, idx) => ({
        label: `Δ${primaryIndex} (${c.year} − ${baseLabel})${useSmooth ? " Smooth" : ""}`,
        data: useSmooth ? c.smoothedValues : c.values,
        borderColor: comparePalette[idx % comparePalette.length],
        backgroundColor: idx === 0 ? "rgba(5, 150, 105, 0.12)" : "transparent",
        borderWidth: 2.25,
        fill: idx === 0,
        tension: useSmooth ? 0.42 : 0.25,
        cubicInterpolationMode: "monotone",
        spanGaps: useSmooth,
        pointRadius: useSmooth ? 0 : 1.5,
        pointHoverRadius: 3.5,
      }));
      datasets.push({
        label: "Zero Baseline (0.00)",
        data: Array(labels.length).fill(0),
        borderColor: "#94a3b8",
        borderWidth: 1,
        borderDash: [4, 4],
        pointRadius: 0,
      });
      return { labels, datasets };
    }
    return null;
  }, [alignedComparison, baseLabel, primaryIndex, selectedDerivatives.smoothed]);

  const chartData = {
    labels: alignedComparison.fullLabels,
    datasets: buildDatasets(),
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    animation: { duration: 150 },
    plugins: {
      legend: {
        position: "top",
        labels: {
          usePointStyle: true,
          padding: 12,
          font: {
            size: 11,
            family: "'Plus Jakarta Sans', sans-serif",
            weight: "500",
          },
          boxWidth: 8,
          boxHeight: 8,
        },
      },
      tooltip: {
        backgroundColor: "rgba(255, 255, 255, 0.96)",
        titleColor: "#061b32",
        bodyColor: "#475569",
        borderColor: "#e2e8f0",
        borderWidth: 1,
        padding: 12,
        displayColors: true,
        boxPadding: 6,
        usePointStyle: true,
        callbacks: {
          label: (ctx) => {
            const val = ctx.parsed.y;
            const rawPt = rawTimeseries?.[ctx.dataIndex];
            const isRaw = ctx.dataset.label?.includes("(Raw");
            const suffix =
              isRaw && rawPt?.masked
                ? ` (${rawPt.mask_reason || "Cloud Masked / Missing"})`
                : "";
            return ` ${ctx.dataset.label}: ${val != null ? val.toFixed(4) : "null (masked)"}${suffix}`;
          },
        },
      },
    },
    scales: {
      y: {
        beginAtZero: false,
        grace: "10%",
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: {
          font: { size: 11, family: "'JetBrains Mono', monospace" },
          color: "#64748b",
          maxTicksLimit: 8,
        },
      },
      x: {
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: {
          font: { size: 10, family: "'JetBrains Mono', monospace" },
          color: "#64748b",
          maxRotation: 45,
          minRotation: 45,
          autoSkip: true,
          maxTicksLimit: 24,
        },
      },
    },
  };

  const hasChartData = rawTimeseries.length > 0;

  if (!showModal || !isFullscreen) return null;

  return (
    <div
      className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center z-[1001] p-2 sm:p-6"
      style={{ fontFamily: "'Plus Jakarta Sans', Arial, sans-serif" }}
    >
      <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xl w-full h-full max-w-[1400px] max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100vh-2.5rem)] flex flex-col overflow-hidden relative animate-sheetUp">
        {/* Header */}
        <div className="px-3.5 py-3 sm:px-6 sm:py-4 border-b border-slate-200 bg-[#f4f8f7] flex flex-wrap justify-between items-center gap-3 shrink-0">
          <div>
            <h3
              className="text-xl sm:text-2xl font-bold text-[#061b32] m-0 leading-tight"
              style={{ fontFamily: "Georgia, serif" }}
            >
              Analytics Dashboard ({analysisMode === "polygon" ? "Polygon AOI" : "Point"})
            </h3>
            {selectedPoint && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#536878] font-mono tabular-nums mt-1">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#0b4d78]" />
                  {selectedPoint.lat.toFixed(4)}°N, {selectedPoint.lng.toFixed(4)}°E
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Download CSV button */}
            <HoverTooltip
              title="Download CSV"
              content="Saves the raw Sentinel-2 observations, smoothed curve, derivatives, and cloud-mask metadata as a spreadsheet-ready CSV file."
              placement="bottom"
            >
              <button
                type="button"
                onClick={() => {
                  const lat = selectedPoint?.lat?.toFixed(5) ?? "";
                  const lng = selectedPoint?.lng?.toFixed(5) ?? "";
                  if (!rawTimeseries.length) return;
                  const headers = [
                    "date",
                    "lat",
                    "lng",
                    "NDVI",
                    "NDWI",
                    "NSMI",
                    "NDVI_sg_visual",
                    "NDVI_d1",
                    "NDVI_d2",
                    "cloud_pct",
                    "valid_pixel_count_10m",
                    "valid_pixel_count_20m",
                    "masked",
                    "mask_reason",
                  ];
                  const rows = rawTimeseries.map((d, i) => [
                    d.date ?? "",
                    lat,
                    lng,
                    d.NDVI ?? "",
                    d.NDWI ?? "",
                    d.NSMI ?? "",
                    visualSmoothedValues[i] ?? "",
                    derivativeTimeseries[i]?.NDVI_d1 ?? "",
                    derivativeTimeseries[i]?.NDVI_d2 ?? "",
                    d.cloud_pct ?? "",
                    d.valid_pixel_count_10m ?? "",
                    d.valid_pixel_count_20m ?? "",
                    d.masked ? "true" : "false",
                    d.mask_reason ?? "",
                  ]);
                  const csv = [headers.map(escapeCsvCell).join(","), ...rows.map((r) => r.map(escapeCsvCell).join(","))].join("\n");
                  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `sentinel2_timeseries_${lat || "aoi"}_${lng || "data"}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#0b4d78] bg-white hover:bg-[#0b4d78] text-[#0b4d78] hover:text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download CSV</span>
              </button>
            </HoverTooltip>

            {exportToPhenology && (
              <HoverTooltip
                title="Send to Phenological Analysis"
                content="Opens this time series in the Phenological Analysis tab to inspect SOS, POS, EOS, LOS, and seasonal comparisons."
                placement="bottom"
              >
                <button
                  type="button"
                  onClick={exportToPhenology}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer shadow-xs"
                >
                  <Sprout className="w-3.5 h-3.5" />
                  <span>Export to Phenological Analysis</span>
                </button>
              </HoverTooltip>
            )}

            <HoverTooltip
              title="Curve Analyst Chat"
              content="Opens a side panel to ask questions about peaks, declines, seasonal trends, and water proxies in this chart."
              placement="bottom"
            >
              <button
                type="button"
                onClick={() => setShowChatbot((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer border ${
                  showChatbot
                    ? "bg-[#061b32] text-white border-[#061b32]"
                    : "bg-white text-[#061b32] border-slate-300 hover:border-[#0b4d78]"
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                <span>AI Chat</span>
              </button>
            </HoverTooltip>

            <HoverTooltip
              title="Exit Fullscreen"
              content="Returns to the satellite map view while keeping the compact analytics popup open."
              placement="bottom"
            >
              <button
                type="button"
                onClick={toggleFullscreen}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#061b32] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>Exit Fullscreen</span>
              </button>
            </HoverTooltip>

            <HoverTooltip
              title="Close Dashboard"
              content="Closes the analytics overlay and returns to the map."
              placement="bottom"
            >
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close Analytics Dashboard"
                className="p-2 rounded-lg border border-slate-300 bg-white text-slate-500 hover:text-red-600 hover:border-red-300 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </HoverTooltip>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 p-3.5 sm:p-6 grid grid-cols-1 lg:grid-cols-[290px_1fr] gap-4 sm:gap-6 overflow-y-auto lg:overflow-hidden">
          {/* Stats panel (strictly computed from raw unmasked observations) */}
          <div className="flex flex-col gap-3 lg:overflow-y-auto">
            <div>
              <h4 className="text-base font-semibold text-[#061b32] m-0">
                Raw Statistics ({primaryIndex})
              </h4>
              <p className="text-[11px] text-[#536878] mt-0.5 mb-0">
                Calculated from unmasked Sentinel-2 observations (before visual smoothing).
              </p>
            </div>

            {apiError ? (
              <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>GEE Unavailable</span>
                </div>
                <p className="m-0">{apiError}</p>
              </div>
            ) : rawTimeseries.length > 0 ? (
              <div className="flex flex-col gap-2.5">
                <StatCard
                  label={`Mean ${primaryIndex}`}
                  value={rawStats.mean != null ? rawStats.mean.toFixed(4) : "--"}
                  unit={
                    rawStats.median != null
                      ? `Median: ${rawStats.median.toFixed(4)}`
                      : "0 valid observations"
                  }
                />
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-xl p-3">
                    <div className="text-[11px] font-medium text-[#536878]">Min {primaryIndex}</div>
                    <div className="text-lg font-bold text-[#061b32] font-mono tabular-nums mt-0.5">
                      {rawStats.min != null ? rawStats.min.toFixed(4) : "--"}
                    </div>
                  </div>
                  <div className="bg-[#f4f8f7] border border-slate-200 rounded-xl p-3">
                    <div className="text-[11px] font-medium text-[#536878]">Max {primaryIndex}</div>
                    <div className="text-lg font-bold text-[#061b32] font-mono tabular-nums mt-0.5">
                      {rawStats.max != null ? rawStats.max.toFixed(4) : "--"}
                    </div>
                  </div>
                </div>
                <div className="bg-[#f4f8f7] border border-slate-200 rounded-xl p-3 space-y-1 text-xs font-mono tabular-nums">
                  <div className="flex justify-between">
                    <span className="font-sans text-[#536878]">Valid Observations:</span>
                    <strong className="text-[#059669]">{rawStats.observation_count}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-[#536878]">Valid Pixel Samples:</span>
                    <strong className="text-[#061b32]">{rawStats.valid_pixel_count}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-[#536878]">Cloud Masked / Missing:</span>
                    <strong className="text-amber-700">
                      {rawStats.missing_count} / {rawStats.total_observation_count}
                    </strong>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-5 text-center text-slate-400 text-xs bg-[#f4f8f7] border border-slate-200 rounded-xl font-medium">
                No observations loaded
              </div>
            )}
          </div>

          {/* Chart panel */}
          <div className="flex flex-col gap-4 min-h-0">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <div className="flex flex-wrap items-center gap-1.5 bg-[#f4f8f7] p-1.5 rounded-lg border border-slate-200">
                <FilterButton active={activeIndices.NDVI} onClick={() => toggleIndex("NDVI")}>
                  NDVI (B8, B4 · 10m)
                </FilterButton>
                <FilterButton active={activeIndices.NDWI} onClick={() => toggleIndex("NDWI")}>
                  NDWI (B3, B8 · 10m)
                </FilterButton>
                <FilterButton active={activeIndices.NSMI} onClick={() => toggleIndex("NSMI")}>
                  NSMI (B11, B12 · 20m)
                </FilterButton>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 bg-[#f4f8f7] p-1.5 rounded-lg border border-slate-200">
                <FilterButton active={selectedDerivatives.raw} onClick={() => toggleDerivative("raw")}>
                  Raw Observations
                </FilterButton>
                <FilterButton
                  active={selectedDerivatives.smoothed}
                  onClick={() => toggleDerivative("smoothed")}
                >
                  Smoothed (SG Visual)
                </FilterButton>
                <FilterButton active={selectedDerivatives.d1} onClick={() => toggleDerivative("d1")}>
                  1st Derivative (d1)
                </FilterButton>
                <FilterButton active={selectedDerivatives.d2} onClick={() => toggleDerivative("d2")}>
                  2nd Derivative (d2)
                </FilterButton>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex flex-col gap-3 lg:overflow-y-auto">
              {toggleCompareYear && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-3.5 py-2 shrink-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-[#536878] mr-1">
                      Compare Years:
                    </span>
                    {(() => {
                      const fallbackYr = new Date().getUTCFullYear();
                      const parsedS = Number(form?.start_date?.slice(0, 4));
                      const parsedE = Number(form?.end_date?.slice(0, 4));
                      const sYr = Number.isFinite(parsedS) && parsedS >= 2015 ? parsedS : fallbackYr;
                      const eYr = Number.isFinite(parsedE) && parsedE >= 2015 ? parsedE : sYr;
                      const yrs = [];
                      if (eYr > sYr) {
                        for (let y = sYr; y <= eYr; y++) yrs.push(y);
                      } else {
                        const lo = Math.max(2015, Math.min(sYr - 2, 2018));
                        const hi = Math.max(sYr, fallbackYr);
                        for (let y = lo; y <= hi; y++) {
                          if (y !== sYr) yrs.push(y);
                        }
                      }
                      return yrs.map((yr) => (
                        <button
                          key={yr}
                          type="button"
                          onClick={() => toggleCompareYear(yr)}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-semibold transition-colors cursor-pointer border ${
                            compareYears.includes(yr)
                              ? "bg-[#061b32] text-white border-[#061b32]"
                              : "bg-white text-[#536878] border-slate-200 hover:border-[#0b4d78] hover:text-[#061b32]"
                          }`}
                        >
                          {yr}
                        </button>
                      ));
                    })()}
                  </div>
                  <div className="flex items-center gap-2">
                    {loadingCompare && (
                      <span className="text-xs text-[#0b4d78] font-medium">Loading year…</span>
                    )}
                    {compareYears.length > 0 && clearCompareYears && (
                      <button
                        type="button"
                        onClick={clearCompareYears}
                        className="text-xs font-semibold text-red-600 hover:underline cursor-pointer bg-transparent border-0"
                      >
                        Clear Years
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex-1 bg-white rounded-xl p-3 sm:p-5 border border-slate-200 min-h-[260px] sm:min-h-[280px] flex flex-col">
                {alignedComparison.axisNote && (
                  <div className="text-[11px] font-medium text-[#0b4d78] mb-1.5">
                    {alignedComparison.axisNote}
                  </div>
                )}
                {hasChartData ? (
                  <div className="relative flex-1 min-h-0 w-full">
                    <Line data={chartData} options={chartOptions} />
                  </div>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-slate-400 text-sm font-medium">
                    {apiError || "No Sentinel-2 observations available"}
                  </div>
                )}
              </div>

              {alignedComparison.perYearStats && alignedComparison.perYearStats.length > 1 && (
                <div className="bg-white rounded-xl p-3 border border-slate-200 shrink-0 overflow-x-auto">
                  <div className="text-xs font-semibold text-[#061b32] mb-2">
                    Independent Per-Year Raw Statistics ({primaryIndex})
                  </div>
                  <table className="w-full text-xs font-mono tabular-nums border-collapse">
                    <thead>
                      <tr className="bg-[#f4f8f7] text-[#536878] border-b border-slate-200">
                        <th className="text-left py-1.5 px-2 font-sans">Year</th>
                        <th className="text-right py-1.5 px-2 font-sans">Mean</th>
                        <th className="text-right py-1.5 px-2 font-sans">Median</th>
                        <th className="text-right py-1.5 px-2 font-sans">Min</th>
                        <th className="text-right py-1.5 px-2 font-sans">Max</th>
                        <th className="text-right py-1.5 px-2 font-sans">Valid / Total</th>
                        <th className="text-right py-1.5 px-2 font-sans">Cloud Gaps</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alignedComparison.perYearStats.map((row) => (
                        <tr key={row.label} className="border-b border-slate-100 last:border-b-0">
                          <td className="py-1.5 px-2 font-semibold text-[#061b32]">
                            {row.label} {row.isBaseline ? "(Base)" : ""}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {row.mean != null ? row.mean.toFixed(4) : "--"}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {row.median != null ? row.median.toFixed(4) : "--"}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {row.min != null ? row.min.toFixed(4) : "--"}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {row.max != null ? row.max.toFixed(4) : "--"}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[#059669]">
                            {row.observation_count} / {row.total_observation_count}
                          </td>
                          <td className="py-1.5 px-2 text-right text-amber-700">
                            {row.missing_count}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {diffChartData && (
                <div className="bg-white rounded-xl p-4 border border-slate-200 h-[210px] shrink-0 flex flex-col animate-tabSwitch">
                  <div className="text-xs font-semibold text-[#061b32] mb-2">
                    Observed Difference Overlay (Δ{primaryIndex})
                  </div>
                  <div className="relative flex-1 min-h-0 w-full">
                    <Line data={diffChartData} options={chartOptions} />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {showChatbot && (
          <ChatbotPanel
            timeseries={rawTimeseries}
            stats={rawStats}
            selectedPoint={selectedPoint}
            form={form}
            compareYears={compareYears}
            compareSeriesMap={compareSeriesMap}
            onClose={() => setShowChatbot(false)}
          />
        )}
      </div>
    </div>
  );
}