/**
 * api.js — Shared API client for Jal Sanchay (Auth + Google Earth Engine Flask backend + AI).
 *
 * Uses VITE_BACKEND_URL as the configurable backend base URL for all pages.
 * Never silently falls back to synthetic satellite data when the GEE backend is unavailable.
 */

import axios from "axios";
import { auth } from "../firebase";

const rawBaseUrl = (import.meta.env.VITE_BACKEND_URL || "").trim().replace(/\/+$/, "");
export const BACKEND_URL = rawBaseUrl;

const api = axios.create({
  baseURL: BACKEND_URL,
  headers: { "Content-Type": "application/json" },
});

// ── Request interceptor: attach verified Firebase ID token when signed in ─────
api.interceptors.request.use(
  async (config) => {
    const currentUser = auth.currentUser;
    if (currentUser) {
      try {
        const token = await currentUser.getIdToken();
        if (token) {
          config.headers.Authorization = `Bearer ${token}`;
        }
      } catch {
        // proceed without token if unavailable
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// ── Response interceptor ──────────────────────────────────────────────────────
api.interceptors.response.use(
  (response) => {
    if (typeof response.data === "string" && response.data.trim().startsWith("<")) {
      return Promise.reject(
        new Error("Satellite API returned HTML instead of JSON. Ensure the Express backend server is running.")
      );
    }
    return response;
  },
  async (error) => {
    let data = error.response?.data;
    if (data instanceof Blob) {
      try {
        const text = await data.text();
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    const message =
      data?.error ||
      data?.message ||
      error.message ||
      "Request failed";
    return Promise.reject(new Error(message));
  }
);

export function resolveBackendUrl(pathOrUrl) {
  if (!pathOrUrl) return null;
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${BACKEND_URL}${cleanPath}`;
}

export function getGeoTiffDownloadUrl({
  index = "NDVI",
  start_date,
  end_date,
  max_cloud = 30,
  scale,
  geometry,
  bbox,
}) {
  if (!start_date || !end_date) return null;
  const params = new URLSearchParams();
  params.set("index", String(index).toUpperCase());
  params.set("start_date", start_date);
  params.set("end_date", end_date);
  params.set("max_cloud", String(max_cloud ?? 30));
  if (scale) params.set("scale", String(scale));

  if (geometry) {
    params.set("geometry", typeof geometry === "string" ? geometry : JSON.stringify(geometry));
  } else if (bbox) {
    params.set("min_lng", String(bbox.minLng));
    params.set("min_lat", String(bbox.minLat));
    params.set("max_lng", String(bbox.maxLng));
    params.set("max_lat", String(bbox.maxLat));
  } else {
    return null;
  }

  return resolveBackendUrl(`/api/download/geotiff?${params.toString()}`);
}

/**
 * Downloads a GeoTIFF using the authenticated Axios client (so Firebase Bearer token is attached),
 * then triggers a browser file save from the resulting Blob.
 */
export async function downloadGeoTiffFromUrl(url, filename = "satellite_composite.tif") {
  if (!url) throw new Error("No GeoTIFF export URL available.");
  const target = resolveBackendUrl(url);
  const response = await api.get(target, {
    responseType: "blob",
    timeout: 60000,
  });
  const blob = response.data;
  if (blob instanceof Blob && blob.type && blob.type.includes("json")) {
    const errText = await blob.text();
    let msg = "GeoTIFF export failed.";
    try {
      const parsed = JSON.parse(errText);
      msg = parsed.error || parsed.message || msg;
    } catch {
      // ignore parse failure
    }
    throw new Error(msg);
  }
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

// ─────────────────────────────────────────────────────────────────────────────
// Real Google Earth Engine Satellite Endpoints (Single Source of Truth)
// ─────────────────────────────────────────────────────────────────────────────

/** GET /api/health */
export const checkHealth = () =>
  api.get("/api/health").then((r) => r.data);

/** POST /api/composite */
export const getComposite = (payload) =>
  api.post("/api/composite", payload).then((r) => r.data);

/** POST /api/timeseries */
export const getTimeseries = (payload) =>
  api.post("/api/timeseries", payload).then((r) => r.data);

/** POST /api/pond/analyze */
export const analyzePondAndLandCover = (payload) =>
  api.post("/api/pond/analyze", payload).then((r) => r.data);

// ─────────────────────────────────────────────────────────────────────────────
// Non-Satellite RAG / Phenology AI Endpoints
// ─────────────────────────────────────────────────────────────────────────────

/** POST /api/analyze */
export const analyzeRag = (payload) =>
  api.post("/api/analyze", payload).then((r) => r.data);

/** POST /api/chat */
export const chatRag = (payload) =>
  api.post("/api/chat", payload).then((r) => r.data);

/** POST /api/phenology/impact-summary (Express Gemini synthesizer on same origin) */
export const getPhenologyImpactSummary = (payload) =>
  api.post("/api/phenology/impact-summary", payload).then((r) => {
    if (!r.data?.success) {
      throw new Error(r.data?.error || "Impact summary error");
    }
    return r.data;
  });

export default api;
