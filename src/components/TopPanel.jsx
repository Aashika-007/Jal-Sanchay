import React, { useRef, useState } from "react";
import { downloadGeoTiffFromUrl } from "../services/api";
import { HoverTooltip } from "./HoverTooltip";
import {
  Layers,
  Download,
  Sprout,
  RefreshCw,
  CheckCircle2,
  FileJson,
  AlertCircle,
  Pentagon,
  MapPin,
  Info,
  X,
} from "lucide-react";

export function TopPanel({
  form,
  setForm,
  indexType,
  setIndexType,
  fetchComposite,
  loadingComposite,
  compositeStatus,
  downloadUrl,
  exportToPhenology,
  onImportLocationJson,
  onAnalyzePolygon,
  onClearAoi,
  loadingTimeseries,
  locationImportStatus,
  apiError,
  fieldErrors = {},
  selectedPoint = null,
  hasAoi = false,
  isReady = false,
}) {
  const jsonInputRef = useRef(null);
  const [downloadingTiff, setDownloadingTiff] = useState(false);
  const [tiffError, setTiffError] = useState(null);

  const todayStr = new Date().toISOString().slice(0, 10);
  const nativeResLabel = !indexType
    ? "Select an index layer"
    : indexType === "NSMI"
      ? "20m (SWIR B11/B12)"
      : "10m (VNIR)";

  const hasDates = Boolean(form.start_date && form.end_date && !fieldErrors.start_date && !fieldErrors.end_date);
  const hasCloud = Boolean(
    form.max_cloud !== "" &&
      form.max_cloud !== null &&
      form.max_cloud !== undefined &&
      !fieldErrors.max_cloud
  );
  const hasIndex = Boolean(indexType && !fieldErrors.index_type);

  const steps = [
    {
      label: "Dates",
      done: hasDates,
      tip: "Enter both a Start Date and End Date (Sentinel-2 imagery begins 2015-06-23).",
    },
    {
      label: "Cloud %",
      done: hasCloud,
      tip: "Enter the maximum allowed scene cloud percentage (0–100).",
    },
    {
      label: "Index",
      done: hasIndex,
      tip: "Select which satellite layer to compute: NDVI, NDWI, NSMI, or True Color.",
    },
    {
      label: "Location",
      done: hasAoi,
      tip: "Click any point on the satellite map below, or upload a .json / .geojson file.",
    },
  ];

  const handleDownloadGeoTiff = async () => {
    if (!downloadUrl || downloadingTiff) return;
    setDownloadingTiff(true);
    setTiffError(null);
    try {
      await downloadGeoTiffFromUrl(
        downloadUrl,
        `${indexType}_${form.start_date}_to_${form.end_date}.tif`
      );
    } catch (err) {
      setTiffError(err instanceof Error ? err.message : "GeoTIFF download failed");
    } finally {
      setDownloadingTiff(false);
    }
  };

  return (
    <div className="bg-white border-b border-slate-200 px-4 sm:px-7 py-4 shrink-0 shadow-xs">
      <div className="max-w-[1440px] mx-auto space-y-3.5">
        {/* Title & Status Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <HoverTooltip
              title="Satellite Data Source"
              content="Uses harmonized Sentinel-2 Surface Reflectance imagery (10m visible/NIR or 20m SWIR for soil moisture)."
              placement="bottom"
            >
              <div className="text-xs font-medium text-[#536878] cursor-help">
                Agri-Intelligence · COPERNICUS/S2_SR_HARMONIZED ({nativeResLabel})
              </div>
            </HoverTooltip>
            <h1
              className="text-xl sm:text-2xl font-bold text-[#061b32] m-0 mt-0.5 leading-snug tracking-tight"
              style={{ fontFamily: "Georgia, serif" }}
            >
              Impact Evaluation
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {compositeStatus && !apiError && (
              <HoverTooltip
                title="Active Composite Layer"
                content="Summary of the Sentinel-2 median composite currently overlaid on the map, including the number of cloud-filtered scenes used."
                placement="bottom"
              >
                <div
                  className={`inline-flex items-center gap-1.5 text-xs font-mono tabular-nums font-semibold ${
                    compositeStatus.emptyPeriod ? "text-amber-700" : "text-[#059669]"
                  }`}
                >
                  {compositeStatus.emptyPeriod ? (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {compositeStatus.emptyPeriod
                      ? `${compositeStatus.index} empty period · 0/${compositeStatus.totalSceneCount ?? 0} scenes pass mask`
                      : `${compositeStatus.index} median (${compositeStatus.nativeResolutionM || (compositeStatus.index === "NSMI" ? 20 : 10)}m) · ${compositeStatus.dateRange} · ${compositeStatus.imageCount}/${compositeStatus.totalSceneCount ?? compositeStatus.imageCount} scenes`}
                  </span>
                </div>
              </HoverTooltip>
            )}

            {apiError && (
              <HoverTooltip
                title="Action Needed"
                content={apiError}
                placement="bottom"
              >
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 px-2.5 py-1 rounded-md max-w-full sm:max-w-md">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span className="break-words sm:truncate">{apiError}</span>
                </div>
              </HoverTooltip>
            )}

            {tiffError && (
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 px-2.5 py-1 rounded-md">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{tiffError}</span>
              </div>
            )}

            {locationImportStatus && !apiError && (
              <div
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md border max-w-full ${
                  locationImportStatus.type === "err"
                    ? "text-red-700 bg-red-50 border-red-200"
                    : locationImportStatus.type === "info"
                      ? "text-[#0b4d78] bg-sky-50 border-sky-200"
                      : "text-[#059669] bg-emerald-50 border-emerald-200"
                }`}
              >
                {locationImportStatus.type === "err" ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                ) : locationImportStatus.type === "info" ? (
                  <Info className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="break-words">{locationImportStatus.message}</span>
              </div>
            )}
          </div>
        </div>

        {/* Setup Guide Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#f4f8f7] border border-slate-200 rounded-lg px-3 py-2">
          <div className="flex items-center gap-2 text-xs text-[#334e62]">
            <Info className="w-3.5 h-3.5 text-[#0b4d78] shrink-0" />
            <span>
              {isReady
                ? "All parameters are set. Click Load Composite to view the map layer, or AOI Series to plot the time series."
                : "Initialize every field below, then click a point on the map or import a .json/.geojson file to run analysis."}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium">
            {steps.map((step, i) => (
              <HoverTooltip key={step.label} title={`Step ${i + 1}: ${step.label}`} content={step.tip} placement="bottom">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${
                    step.done
                      ? "bg-emerald-50 border-emerald-200 text-[#059669]"
                      : "bg-white border-slate-200 text-[#536878]"
                  }`}
                >
                  {step.done ? (
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                  ) : (
                    <span className="w-3 h-3 rounded-full border border-slate-300 inline-flex items-center justify-center text-[9px] font-mono">
                      {i + 1}
                    </span>
                  )}
                  <span>{step.label}</span>
                </span>
              </HoverTooltip>
            ))}
          </div>
        </div>

        {/* Parameters Row (4 columns, items-start so error messages never misalign controls) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start">
          {/* Start Date */}
          <div>
            <HoverTooltip
              title="Start Date"
              content="The first day of your satellite analysis window. Choose any date from 2015-06-23 (Sentinel-2 launch) up to today."
              placement="top"
              block
            >
              <label
                htmlFor="ie-start-date"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#536878] mb-1 cursor-help"
              >
                <span>Start Date</span>
                <span className="text-red-500">*</span>
              </label>
            </HoverTooltip>
            <HoverTooltip
              title="Start Date Input"
              content="Pick or type the beginning date (YYYY-MM-DD) for filtering Sentinel-2 observations."
              placement="bottom"
              block
            >
              <input
                id="ie-start-date"
                type="date"
                min="2015-06-23"
                max={todayStr}
                value={form.start_date}
                aria-invalid={Boolean(fieldErrors.start_date)}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className={`w-full px-3 py-2 border rounded-lg text-base sm:text-sm font-mono tabular-nums text-[#061b32] bg-white focus:outline-none transition-colors ${
                  fieldErrors.start_date
                    ? "border-red-400 focus:border-red-500 bg-red-50/30"
                    : "border-slate-300 focus:border-[#0b4d78]"
                }`}
              />
            </HoverTooltip>
            <div
              className={`text-[11px] mt-1 leading-snug ${
                fieldErrors.start_date ? "text-red-600 font-medium" : "text-[#64748b]"
              }`}
            >
              {fieldErrors.start_date || "Enter a date (2015-06-23 to today)"}
            </div>
          </div>

          {/* End Date */}
          <div>
            <HoverTooltip
              title="End Date"
              content="The final day of your analysis window. Must be on or after the Start Date, and the total range cannot exceed 10 years."
              placement="top"
              block
            >
              <label
                htmlFor="ie-end-date"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#536878] mb-1 cursor-help"
              >
                <span>End Date</span>
                <span className="text-red-500">*</span>
              </label>
            </HoverTooltip>
            <HoverTooltip
              title="End Date Input"
              content="Pick or type the closing date (YYYY-MM-DD) for your composite and time series."
              placement="bottom"
              block
            >
              <input
                id="ie-end-date"
                type="date"
                min={form.start_date || "2015-06-23"}
                max={todayStr}
                value={form.end_date}
                aria-invalid={Boolean(fieldErrors.end_date)}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                className={`w-full px-3 py-2 border rounded-lg text-base sm:text-sm font-mono tabular-nums text-[#061b32] bg-white focus:outline-none transition-colors ${
                  fieldErrors.end_date
                    ? "border-red-400 focus:border-red-500 bg-red-50/30"
                    : "border-slate-300 focus:border-[#0b4d78]"
                }`}
              />
            </HoverTooltip>
            <div
              className={`text-[11px] mt-1 leading-snug ${
                fieldErrors.end_date ? "text-red-600 font-medium" : "text-[#64748b]"
              }`}
            >
              {fieldErrors.end_date || "On or after Start Date (max 10 yrs)"}
            </div>
          </div>

          {/* Cloud Coverage */}
          <div>
            <HoverTooltip
              title="Max Cloud Coverage (%)"
              content="Filters out satellite scenes with more cloud cover than this limit. Lower values (10–30%) yield clearer images; higher values include more dates."
              placement="top"
              block
            >
              <label
                htmlFor="ie-max-cloud"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#536878] mb-1 cursor-help"
              >
                <span>Max Cloud %</span>
                <span className="text-red-500">*</span>
              </label>
            </HoverTooltip>
            <HoverTooltip
              title="Cloud Threshold Input"
              content="Enter a number between 0 and 100. For example, 20 keeps only scenes with 20% cloud cover or less."
              placement="bottom"
              block
            >
              <input
                id="ie-max-cloud"
                type="number"
                min="0"
                max="100"
                step="1"
                placeholder="0–100 (e.g. 30)"
                value={form.max_cloud}
                aria-invalid={Boolean(fieldErrors.max_cloud)}
                onChange={(e) => setForm({ ...form, max_cloud: e.target.value })}
                className={`w-full px-3 py-2 border rounded-lg text-base sm:text-sm font-mono tabular-nums text-[#061b32] bg-white focus:outline-none transition-colors placeholder:text-slate-400 ${
                  fieldErrors.max_cloud
                    ? "border-red-400 focus:border-red-500 bg-red-50/30"
                    : "border-slate-300 focus:border-[#0b4d78]"
                }`}
              />
            </HoverTooltip>
            <div
              className={`text-[11px] mt-1 leading-snug ${
                fieldErrors.max_cloud ? "text-red-600 font-medium" : "text-[#64748b]"
              }`}
            >
              {fieldErrors.max_cloud || "Enter 0 to 100 (lower = clearer scenes)"}
            </div>
          </div>

          {/* Index Type */}
          <div>
            <HoverTooltip
              title="Spectral Index Layer"
              content="Choose what the satellite imagery measures: NDVI (vegetation health), NDWI (surface water), NSMI (soil moisture, 20m SWIR), or True Color (natural RGB)."
              placement="top"
              block
            >
              <label
                htmlFor="ie-index-type"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#536878] mb-1 cursor-help"
              >
                <span>Index Type</span>
                <span className="text-red-500">*</span>
              </label>
            </HoverTooltip>
            <HoverTooltip
              title="Choose Index Layer"
              content="Pick NDVI for crop vigor, NDWI for water bodies/ponds, NSMI for moisture trends, or True Color to inspect the landscape visually."
              placement="bottom"
              block
            >
              <select
                id="ie-index-type"
                value={indexType}
                aria-invalid={Boolean(fieldErrors.index_type)}
                onChange={(e) => setIndexType(e.target.value)}
                className={`w-full px-3 py-2 border rounded-lg text-base sm:text-sm font-medium bg-white cursor-pointer focus:outline-none transition-colors ${
                  !indexType ? "text-slate-400" : "text-[#061b32]"
                } ${
                  fieldErrors.index_type
                    ? "border-red-400 focus:border-red-500 bg-red-50/30"
                    : "border-slate-300 focus:border-[#0b4d78]"
                }`}
              >
                <option value="">Select index...</option>
                <option value="NDVI">NDVI — Vegetation (10m)</option>
                <option value="NDWI">NDWI — Water (10m)</option>
                <option value="NSMI">NSMI — Soil Moisture (20m SWIR)</option>
                <option value="TRUE_COLOR">True Color — RGB (10m)</option>
              </select>
            </HoverTooltip>
            <div
              className={`text-[11px] mt-1 leading-snug ${
                fieldErrors.index_type ? "text-red-600 font-medium" : "text-[#64748b]"
              }`}
            >
              {fieldErrors.index_type || "Choose a satellite measurement layer"}
            </div>
          </div>
        </div>

        {/* Location Status & Action Buttons Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-slate-100">
          {/* Active AOI / Location Indicator */}
          <div className="flex flex-wrap items-center gap-2">
            {hasAoi ? (
              <HoverTooltip
                title="Selected Area of Interest (AOI)"
                content="This is the location or boundary currently used for satellite queries. Click anywhere else on the map or import a new .json file to move it."
                placement="bottom"
              >
                <div className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-[#061b32] bg-[#f4f8f7] border border-slate-200 px-2.5 py-1.5 rounded-lg">
                  <MapPin className="w-3.5 h-3.5 text-[#059669] shrink-0" />
                  <span>
                    {selectedPoint
                      ? `${selectedPoint.lat.toFixed(4)}°N, ${selectedPoint.lng.toFixed(4)}°E`
                      : "Custom AOI polygon loaded"}
                  </span>
                </div>
              </HoverTooltip>
            ) : (
              <div
                className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border ${
                  fieldErrors.geometry
                    ? "text-red-700 bg-red-50 border-red-300 font-medium"
                    : "text-[#536878] bg-[#f4f8f7] border-slate-200"
                }`}
              >
                <MapPin className={`w-3.5 h-3.5 shrink-0 ${fieldErrors.geometry ? "text-red-500" : "text-slate-400"}`} />
                <span>
                  {fieldErrors.geometry || "No location selected — click the map or import a .json file"}
                </span>
              </div>
            )}

            {hasAoi && onClearAoi && (
              <HoverTooltip
                title="Clear Selection"
                content="Removes the pinned map marker, AOI boundary, composite overlay, and loaded results so you can start fresh."
                placement="bottom"
              >
                <button
                  type="button"
                  onClick={onClearAoi}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-red-300 hover:text-red-600 text-xs font-medium text-[#536878] transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Clear AOI</span>
                </button>
              </HoverTooltip>
            )}
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {/* Import .json Location File */}
            {onImportLocationJson && (
              <>
                <input
                  ref={jsonInputRef}
                  type="file"
                  accept=".json,.geojson,application/json,application/geo+json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onImportLocationJson(file);
                    e.target.value = "";
                  }}
                />
                <HoverTooltip
                  title="Import Location File"
                  content="Upload a .json or .geojson file containing a point coordinate or farm/pond polygon boundary (max 2 MB)."
                  placement="bottom"
                  className="flex-1 sm:flex-initial"
                >
                  <button
                    type="button"
                    onClick={() => jsonInputRef.current?.click()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:border-[#0b4d78] hover:bg-[#f4f8f7] text-[#061b32] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5 text-[#0b4d78]" />
                    <span>Import .json</span>
                  </button>
                </HoverTooltip>
              </>
            )}

            {/* Load Composite */}
            <HoverTooltip
              title="Load Composite FCC or NCC Map"
              content="Generates a cloud-masked Sentinel-2 median image for your chosen date range, cloud limit, index, and location, and displays it on the map."
              placement="bottom"
              className="flex-1 sm:flex-initial"
            >
              <button
                type="button"
                onClick={fetchComposite}
                disabled={loadingComposite}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#061b32] hover:bg-[#0b4d78] disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer shadow-xs"
              >
                {loadingComposite ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Layers className="w-3.5 h-3.5" />
                )}
                <span>{loadingComposite ? "Loading..." : "Load Composite"}</span>
              </button>
            </HoverTooltip>

            {/* Regional Polygon AOI Timeseries */}
            {onAnalyzePolygon && (
              <HoverTooltip
                title="AOI Time Series"
                content="Extracts averaged Sentinel-2 index values across every valid observation date inside your selected AOI polygon and opens the analytics chart."
                placement="bottom"
                className="flex-1 sm:flex-initial"
              >
                <button
                  type="button"
                  onClick={onAnalyzePolygon}
                  disabled={loadingTimeseries}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:border-[#0b4d78] hover:bg-[#f4f8f7] disabled:opacity-60 text-[#061b32] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Pentagon className="w-3.5 h-3.5 text-[#0b4d78]" />
                  <span>AOI Series</span>
                </button>
              </HoverTooltip>
            )}

            {/* Download GeoTIFF */}
            {downloadUrl && (
              <HoverTooltip
                title="Download GeoTIFF"
                content={
                  tiffError
                    ? `Download failed: ${tiffError}`
                    : "Exports the active satellite composite layer as a georeferenced GeoTIFF raster file for use in GIS tools like QGIS or ArcGIS."
                }
                placement="bottom"
                className="flex-1 sm:flex-initial"
              >
                <button
                  type="button"
                  onClick={handleDownloadGeoTiff}
                  disabled={downloadingTiff}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[#0b4d78] bg-white hover:bg-[#0b4d78] disabled:opacity-60 text-[#0b4d78] hover:text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  {downloadingTiff ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>{downloadingTiff ? "Exporting..." : `Download ${indexType} GeoTIFF`}</span>
                </button>
              </HoverTooltip>
            )}

            {/* Export to Phenological Analysis */}
            {exportToPhenology && (
              <HoverTooltip
                title="Send to Phenological Analysis"
                content="Transfers your selected Sentinel-2 time series to the Phenological Analysis tab to extract crop growth stages (SOS, POS, EOS, LOS) and seasonal comparisons."
                placement="bottom"
                className="w-full sm:w-auto"
              >
                <button
                  type="button"
                  onClick={exportToPhenology}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer shadow-xs"
                >
                  <Sprout className="w-3.5 h-3.5" />
                  <span>Export to Phenological Analysis</span>
                </button>
              </HoverTooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}