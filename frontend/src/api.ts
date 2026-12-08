import type { HeatmapData } from "./heat/field.ts";

export type { HeatmapData };

export type LevelKey = "low" | "moderate" | "high" | "severe" | "noTravel";

export type Place = { id: string; label: string; lat: number; lon: number; timeZone: string | null };

export type TimeInfo = { utc: string; local: string; timeZone: string; abbreviation: string };

export type Checkpoint = {
  index: number;
  lat: number;
  lon: number;
  miles: number;
  startMiles: number;
  endMiles: number;
  representedMiles: number;
  eta: TimeInfo;
  weather: { windMph: number; gustMph: number | null; rainIn: number; snowIn: number };
  level: LevelKey;
  levelValue: number;
  cause: "wind" | "rain" | "snow";
  loadRuleApplied: boolean;
  summary: string;
};

export type Route = {
  id: string;
  name: string;
  rank: number;
  recommended: boolean;
  blocked: boolean;
  distanceMiles: number;
  durationSeconds: number;
  arrival: TimeInfo;
  milesByLevel: Record<LevelKey, number>;
  averageRisk: number;
  worstCheckpoint: number;
  notices: { code: string; severity: string; title: string }[];
  geometry: [number, number][]; // [lon, lat]
  vertexMiles: number[];
  checkpoints: Checkpoint[];
};

export type Analysis = {
  analysisId: string;
  origin: { label: string; lat: number; lon: number };
  destination: { label: string; lat: number; lon: number };
  departure: TimeInfo;
  loadLb: number;
  intervalMiles: number;
  routes: Route[]; // ordered by rank
  recommendation: { routeId: string | null; reason: string; allBlocked: boolean };
  notes: string[];
  assumptions: string[];
};

export type AnalyzeRequest = {
  origin: { label: string; lat: number; lon: number };
  destination: { label: string; lat: number; lon: number };
  departure: string; // local time at the origin, YYYY-MM-DDTHH:MM
  loadLb: number;
  intervalMiles: number;
};

/** Every API error has this shape: {code, message, field?}. */
export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError("network", "Could not reach the server. Check your connection and try again.");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (body && typeof body.message === "string") throw new ApiError(body.code, body.message, body.field);
    throw new ApiError("http_" + res.status, `The server answered with an error (HTTP ${res.status}).`);
  }
  return body as T;
}

export function fetchPlaces(q: string, signal: AbortSignal): Promise<{ results: Place[] }> {
  return request(`/api/places?q=${encodeURIComponent(q)}`, { signal });
}

export function fetchHeatmap(analysisId: string): Promise<HeatmapData> {
  return request("/api/trips/heatmap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ analysisId }),
  });
}

export function analyzeTrip(body: AnalyzeRequest): Promise<Analysis> {
  return request("/api/trips/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
