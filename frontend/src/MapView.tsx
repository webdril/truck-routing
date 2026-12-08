import { useEffect, useRef, useState } from "react";
import maplibregl, { type CanvasSource, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Analysis, Checkpoint, Route } from "./api";
import { bounds, otherCheckpointsMinZoom, riskSegments } from "./geo";
import { placeLabels, type Box, type Pt, type Side } from "./labels.ts";
import { dayClock, duration, miles } from "./format";
import { buildField, drawFrame, makeLut, type Field, type HeatmapData, type Scratch } from "./heat/field.ts";
import type { HourChannel } from "./heat/hour.ts";
import { LEVEL, LEVEL_COLOR_EXPRESSION } from "./risk";
import { ACCENT, ACCENT_DARK } from "./theme";

type GeoJSONFeatureCollection = Parameters<GeoJSONSource["setData"]>[0];
type Feature = GeoJSONFeatureCollection extends { features: (infer F)[] } ? F : never;

const STYLE = "https://tiles.openfreemap.org/styles/positron";
const US_VIEW = { center: [-98.5, 39.3] as [number, number], zoom: 3.3 };
const EMPTY: GeoJSONFeatureCollection = { type: "FeatureCollection", features: [] };

/** The heatmap layer goes just below this invisible layer: above the base map, below every route and label. */
export const HEATMAP_SLOT = "heatmap-slot";
const INTERACTIVE = ["checkpoints", "checkpoints-other", "route-labels", "routes-hit"];
const IS_E2E = import.meta.env.MODE === "e2e";

type Props = {
  analysis: Analysis | null;
  selectedId: string | null;
  onSelect: (routeId: string) => void;
  heatmap: HeatmapData | null;
  hour: HourChannel;
};

type Heat = { field: Field; data: HeatmapData; ctx: CanvasRenderingContext2D; image: ImageData; lut: Uint8ClampedArray; scratch?: Scratch };

export default function MapView({ analysis, selectedId, onSelect, heatmap, hour }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  // A click on another route's checkpoint selects that route, then opens its popup after redrawing.
  const pendingPopup = useRef<{ route: string; index: number } | null>(null);
  const heatRef = useRef<Heat | null>(null);
  const latest = useRef({ analysis, onSelect, selectedId });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    latest.current = { analysis, onSelect, selectedId };
  });

  // Create the map once. Data changes go through setData below; the map is never rebuilt.
  useEffect(() => {
    const map = new maplibregl.Map({
      container: container.current!,
      style: STYLE,
      ...US_VIEW,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: false,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: [
          'Weather <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>',
          "Routing HERE",
        ],
      }),
      "top-left",
    );
    mapRef.current = map;
    // Browser tests need the map to find things on screen. Only the e2e build has this;
    // Vite drops the branch from the production build.
    if (IS_E2E) (window as unknown as { __map?: maplibregl.Map }).__map = map;

    map.on("load", () => {
      addLayers(map);
      setReady(true);
    });
    // Labels are placed for what is on screen, so move them when the view changes.
    map.on("moveend", () => {
      const { analysis: a } = latest.current;
      if (map.getSource("route-labels")) updateLabels(map, a?.routes ?? [], latest.current.selectedId, a?.recommendation.routeId);
    });
    // MapLibre opens the compact attribution at first; start it closed so it does not cover the map.
    map.once("idle", () => {
      const attrib = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact");
      attrib?.classList.remove("maplibregl-compact-show");
      attrib?.removeAttribute("open");
    });

    const near = (p: maplibregl.Point): [maplibregl.PointLike, maplibregl.PointLike] => [[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]];
    map.on("click", (e) => {
      const cp = map.queryRenderedFeatures(near(e.point), { layers: ["checkpoints"] })[0];
      if (cp) return openPopup(map, popupRef, latest.current.analysis, String(cp.properties.route), Number(cp.properties.index));
      const other = map.queryRenderedFeatures(near(e.point), { layers: ["checkpoints-other"] })[0];
      if (other) {
        pendingPopup.current = { route: String(other.properties.route), index: Number(other.properties.index) };
        return latest.current.onSelect(String(other.properties.route));
      }
      const route = map.queryRenderedFeatures(near(e.point), { layers: ["route-labels", "routes-hit"] })[0];
      if (route) latest.current.onSelect(String(route.properties.id));
    });
    map.on("mousemove", (e) => {
      const hit = map.getLayer("checkpoints") ? map.queryRenderedFeatures(near(e.point), { layers: INTERACTIVE }) : [];
      map.getCanvas().style.cursor = hit.length ? "pointer" : "";
    });

    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container.current!);
    return () => {
      resize.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Route lines, labels and checkpoints.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    popupRef.current?.remove();
    const routes = analysis?.routes ?? [];
    const selected = routes.find((r) => r.id === selectedId) ?? null;
    const recommended = analysis?.recommendation.routeId;
    source(map, "routes").setData(collection(routes.map((r) => ({
      type: "Feature",
      properties: { id: r.id, selected: r.id === selectedId },
      geometry: { type: "LineString", coordinates: r.geometry },
    }))));
    source(map, "route-risk").setData(collection(routes.flatMap((r) =>
      riskSegments(r).map((s): Feature => ({
        type: "Feature",
        properties: { route: r.id, selected: r.id === selectedId, level: s.level },
        geometry: { type: "LineString", coordinates: s.coords },
      })),
    )));
    updateLabels(map, routes, selectedId, recommended);
    source(map, "checkpoints").setData(collection(routes.flatMap((r) =>
      r.checkpoints.map((cp): Feature => ({
        type: "Feature",
        properties: { route: r.id, index: cp.index, level: cp.level, selected: r.id === selected?.id },
        geometry: { type: "Point", coordinates: [cp.lon, cp.lat] },
      })),
    )));
    if (analysis && routes.length) {
      const [[, south], [, north]] = bounds(routes);
      map.setLayerZoomRange("checkpoints-other", otherCheckpointsMinZoom(analysis.intervalMiles, (south + north) / 2), 24);
    }
    const pending = pendingPopup.current;
    pendingPopup.current = null;
    if (pending && pending.route === selected?.id) openPopup(map, popupRef, analysis, pending.route, pending.index);
  }, [analysis, selectedId, ready]);

  // Frame a new analysis once; changing the selected route keeps the view.
  const analysisId = analysis?.analysisId ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const routes = latest.current.analysis?.routes ?? [];
    if (!routes.length) {
      map.easeTo({ ...US_VIEW, duration: 600 });
      return;
    }
    const small = map.getContainer().clientWidth < 600;
    // Keep routes clear of the legend and hour slider (measured), the zoom buttons and the labels.
    const bottom = map.getContainer().clientHeight - overlayTop(map) + (small ? 16 : 28);
    map.fitBounds(bounds(routes), {
      padding: small ? { top: 40, bottom, left: 28, right: 52 } : { top: 60, bottom, left: 80, right: 80 },
      duration: 700,
      maxZoom: 10,
    });
  }, [analysisId, ready]);

  // Heatmap: set up once per trip (weights and canvas), then redraw on slider changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (map.getLayer("heatmap")) map.removeLayer("heatmap");
    if (map.getSource("heatmap")) map.removeSource("heatmap");
    heatRef.current = null;
    if (!heatmap) return;
    const field = buildField(heatmap, (latest.current.analysis?.routes ?? []).map((r) => r.geometry));
    const canvas = document.createElement("canvas");
    canvas.width = field.width;
    canvas.height = field.height;
    const ctx = canvas.getContext("2d")!;
    heatRef.current = { field, data: heatmap, ctx, image: ctx.createImageData(field.width, field.height), lut: makeLut() };
    drawHeat(map, heatRef.current, hour.value);
    map.addSource("heatmap", { type: "canvas", canvas, coordinates: field.coordinates, animate: false });
    map.addLayer(
      { id: "heatmap", type: "raster", source: "heatmap", paint: { "raster-fade-duration": 0, "raster-resampling": "linear" } },
      HEATMAP_SLOT,
    );
    if (IS_E2E) Object.assign(window as object, { __heat: { field, times: [] as number[] } });
  }, [heatmap, ready, hour]);

  useEffect(() => {
    let frame = 0;
    const unsubscribe = hour.subscribe(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const map = mapRef.current;
        if (map && heatRef.current) drawHeat(map, heatRef.current, hour.value);
      });
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [hour]);

  return <div ref={container} style={{ position: "absolute", inset: 0 }} data-testid="map" />;
}

function openPopup(map: maplibregl.Map, popupRef: { current: maplibregl.Popup | null }, analysis: Analysis | null, routeId: string, index: number) {
  const route = analysis?.routes.find((r) => r.id === routeId);
  const cp = route?.checkpoints[index];
  if (!route || !cp) return;
  popupRef.current?.remove();
  // A short map (phones) has no room above or below a point in the middle, so move the
  // checkpoint near the top and open the popup under it.
  const short = map.getContainer().clientHeight < 500;
  if (short) {
    const at = map.project([cp.lon, cp.lat]);
    map.panBy([0, at.y - 36], { duration: 300 });
  }
  popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: "280px", offset: 10, anchor: short ? "top" : undefined })
    .setLngLat([cp.lon, cp.lat])
    .setDOMContent(popupContent(route, cp))
    .addTo(map);
}

function drawHeat(map: maplibregl.Map, heat: Heat, hour: number) {
  const started = performance.now();
  heat.scratch = drawFrame(heat.field, heat.data, hour, heat.image.data, heat.lut, heat.scratch);
  heat.ctx.putImageData(heat.image, 0, 0);
  // A canvas source copies the canvas into its texture only while "playing": play for one frame.
  const src = map.getSource("heatmap") as CanvasSource | undefined;
  if (src) {
    src.play();
    map.once("render", () => src.pause());
  }
  if (IS_E2E) (window as unknown as { __heat?: { times: number[] } }).__heat?.times.push(performance.now() - started);
}

/** Top of the legend and slider overlay, in map pixels (the map's height if there is none). */
function overlayTop(map: maplibregl.Map) {
  const box = map.getContainer().getBoundingClientRect();
  const overlay = map.getContainer().parentElement?.querySelector("[data-map-overlay]");
  return overlay ? overlay.getBoundingClientRect().top - box.top : box.height;
}

const LABEL_FONT_PX = 12;
const LABEL_LINE_PX = 14;
const LABEL_PAD: [number, number] = [2, 6]; // icon-text-fit padding: vertical, horizontal
const LABEL_GAP = 7; // must match labels.ts
// MapLibre's drawn label reaches this much beyond the padded text box (measured in the browser tests).
const LABEL_EXTRA: [number, number] = [4, 2];
let measurer: CanvasRenderingContext2D | null = null;

function textWidth(text: string) {
  measurer ??= document.createElement("canvas").getContext("2d");
  measurer!.font = `bold ${LABEL_FONT_PX}px "Noto Sans", "Helvetica Neue", Arial, sans-serif`;
  return measurer!.measureText(text).width * 1.06; // a little spare: the map's font is drawn from glyphs
}

/** text-offset (ems) that puts the padded label box where labels.ts placed it. */
function offsetFor(side: Side): [number, number] {
  const pv = LABEL_PAD[0] + LABEL_EXTRA[0], ph = LABEL_PAD[1] + LABEL_EXTRA[1], g = LABEL_GAP, d = LABEL_GAP * 0.7;
  const em = (x: number, y: number): [number, number] => [x / LABEL_FONT_PX, y / LABEL_FONT_PX];
  switch (side) {
    case "bottom": return em(0, -(g + pv));
    case "top": return em(0, g + pv);
    case "left": return em(g + ph, 0);
    case "right": return em(-(g + ph), 0);
    case "bottom-left": return em(d + ph, -(d + pv));
    case "bottom-right": return em(-(d + ph), -(d + pv));
    case "top-left": return em(d + ph, d + pv);
    case "top-right": return em(-(d + ph), d + pv);
  }
}

/** Places route labels for the current view: on screen, above the slider, clear of routes and each other. */
function updateLabels(map: maplibregl.Map, routes: Route[], selectedId: string | null, recommended: string | null | undefined) {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const area = { left: 8, top: 8, right: w - 8, bottom: Math.min(h, overlayTop(map)) - 8 };
  // Keep clear of the attribution button (top left) and the zoom buttons (top right).
  const controls: Box[] = [{ x: 0, y: 0, w: 44, h: 44 }, { x: w - 52, y: 0, w: 52, h: 84 }];
  const order = [...routes].sort((a, b) => rank(a) - rank(b));
  function rank(r: Route) {
    return r.id === selectedId ? 0 : r.id === recommended ? 1 : 2;
  }
  const project = (ll: [number, number]): Pt => {
    const p = map.project(ll);
    return { x: p.x, y: p.y };
  };
  const lines = order.map((r) => {
    const step = Math.max(1, Math.floor(r.geometry.length / 600));
    return r.geometry.filter((_, i) => i % step === 0 || i === r.geometry.length - 1).map(project);
  });
  const texts = order.map((r) => [`${r.id} · ${duration(r.durationSeconds)}`, ...(r.id === recommended ? ["Recommended"] : [])]);
  const inArea = (p: Pt) => p.x > area.left && p.x < area.right && p.y > area.top && p.y < area.bottom;
  const labels = order.map((r, i) => {
    const total = r.vertexMiles[r.vertexMiles.length - 1];
    const step = Math.max(1, Math.floor(r.geometry.length / 80));
    const middle = r.geometry.filter((_, j) => j % step === 0 && r.vertexMiles[j] >= 0.15 * total && r.vertexMiles[j] <= 0.85 * total).map(project).filter(inArea);
    const candidates = middle.length ? middle : lines[i].filter(inArea);
    return {
      id: r.id,
      w: Math.max(...texts[i].map(textWidth)) + 2 * (LABEL_PAD[1] + LABEL_EXTRA[1]),
      h: texts[i].length * LABEL_LINE_PX + 2 * (LABEL_PAD[0] + LABEL_EXTRA[0]),
      candidates,
    };
  });
  const placed = placeLabels(labels, lines, area, controls);
  source(map, "route-labels").setData(collection(placed.map((p) => {
    const r = order.find((x) => x.id === p.id)!;
    const anchor = map.unproject([p.anchor.x, p.anchor.y]);
    return {
      type: "Feature",
      properties: {
        id: r.id,
        recommended: r.id === recommended,
        text: texts[order.indexOf(r)].join("\n"),
        side: p.side,
        offset: offsetFor(p.side),
      },
      geometry: { type: "Point", coordinates: [anchor.lng, anchor.lat] },
    };
  })));
}

function collection(features: Feature[]): GeoJSONFeatureCollection {
  return { type: "FeatureCollection", features };
}

function source(map: maplibregl.Map, id: string) {
  return map.getSource(id) as GeoJSONSource;
}

/** A rounded label background that stretches to fit its text. */
function addPill(map: maplibregl.Map, name: string, fill: string, stroke: string) {
  const size = 32, r = 10;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  c.fillStyle = fill;
  c.strokeStyle = stroke;
  c.lineWidth = 2;
  c.beginPath();
  c.roundRect(1, 1, size - 2, size - 2, r);
  c.fill();
  c.stroke();
  map.addImage(name, c.getImageData(0, 0, size, size), {
    pixelRatio: 2, stretchX: [[r, size - r]], stretchY: [[r, size - r]], content: [r - 2, r - 4, size - r + 2, size - r + 4],
  });
}

function addLayers(map: maplibregl.Map) {
  // Lines go under the base map's labels, so place names stay readable; route labels go on top.
  const labels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  for (const id of ["routes", "route-risk", "checkpoints", "route-labels"]) map.addSource(id, { type: "geojson", data: EMPTY });
  addPill(map, "pill", "#ffffff", "#8a96a3");
  addPill(map, "pill-recommended", ACCENT, ACCENT_DARK);

  const round = { "line-cap": "round", "line-join": "round" } as const;
  const zoomed = (a: number, b: number) => ["interpolate", ["linear"], ["zoom"], 3, a, 10, b] as maplibregl.ExpressionSpecification;
  const lines: maplibregl.LayerSpecification[] = [
    { id: HEATMAP_SLOT, type: "background", paint: { "background-opacity": 0 } },
    // Other routes: also coloured by risk, but thinner and fainter.
    { id: "routes-other-casing", type: "line", source: "route-risk", filter: ["!", ["get", "selected"]], layout: round,
      paint: { "line-color": "#ffffff", "line-width": zoomed(5.5, 8), "line-opacity": 0.95 } },
    { id: "routes-other", type: "line", source: "route-risk", filter: ["!", ["get", "selected"]], layout: round,
      paint: { "line-color": LEVEL_COLOR_EXPRESSION, "line-width": zoomed(2.25, 3.5), "line-opacity": 0.85 } },
    { id: "routes-hit", type: "line", source: "routes", filter: ["!", ["get", "selected"]], layout: round,
      paint: { "line-color": "#000000", "line-width": 18, "line-opacity": 0 } },
    // Other routes' checkpoints: smaller and fainter, below the selected route and its checkpoints.
    { id: "checkpoints-other", type: "circle", source: "checkpoints", filter: ["!", ["get", "selected"]],
      paint: {
        "circle-color": LEVEL_COLOR_EXPRESSION,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.25, 8, 4, 12, 5.5],
        "circle-opacity": 0.8,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1,
        "circle-stroke-opacity": 0.8,
      } },
    { id: "route-selected-casing", type: "line", source: "route-risk", filter: ["get", "selected"], layout: round,
      paint: { "line-color": "#ffffff", "line-width": zoomed(7, 12) } },
    { id: "route-selected", type: "line", source: "route-risk", filter: ["get", "selected"], layout: round,
      paint: { "line-color": LEVEL_COLOR_EXPRESSION, "line-width": zoomed(4, 7) } },
    { id: "checkpoints", type: "circle", source: "checkpoints", filter: ["get", "selected"],
      paint: {
        "circle-color": LEVEL_COLOR_EXPRESSION,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3.5, 8, 6, 12, 8],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      } },
  ];
  for (const layer of lines) map.addLayer(layer, labels);
  map.addLayer({
    id: "route-labels",
    type: "symbol",
    source: "route-labels",
    layout: {
      "text-field": ["get", "text"],
      "text-font": ["Noto Sans Bold"],
      "text-size": LABEL_FONT_PX,
      "text-line-height": LABEL_LINE_PX / LABEL_FONT_PX,
      "icon-image": ["case", ["get", "recommended"], "pill-recommended", "pill"],
      "icon-text-fit": "both",
      "icon-text-fit-padding": [LABEL_PAD[0], LABEL_PAD[1], LABEL_PAD[0], LABEL_PAD[1]],
      // updateLabels has already chosen a side clear of routes and other labels.
      "text-anchor": ["get", "side"],
      "text-offset": ["get", "offset"],
      "text-allow-overlap": true,
      "icon-allow-overlap": true,
    },
    paint: { "text-color": ["case", ["get", "recommended"], "#ffffff", "#1b2430"] },
  });
}

function el(tag: string, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text; // text only: labels come from providers
  return node;
}

function popupContent(route: Route, cp: Checkpoint) {
  const level = LEVEL[cp.level];
  const root = el("div", "cp-popup");
  root.append(el("div", "cp-popup__title", `${route.name} · mile ${miles(cp.miles)}`));
  root.append(el("div", "cp-popup__eta", `Arrives ${dayClock(cp.eta)}`));
  const badge = el("div", "cp-popup__level", level.label);
  badge.style.background = level.color;
  badge.style.color = level.text;
  root.append(badge);
  if (cp.level !== "low") root.append(el("div", "cp-popup__cause", cp.summary));
  const rows: [string, string][] = [
    ["Wind", `${cp.weather.windMph.toFixed(1)} mph`],
    ["Gust (info)", cp.weather.gustMph === null ? "–" : `${cp.weather.gustMph.toFixed(1)} mph`],
    ["Rain", `${cp.weather.rainIn.toFixed(2)} in/hr`],
    ["Snow", `${cp.weather.snowIn.toFixed(2)} in/hr`],
  ];
  const table = el("dl", "cp-popup__table");
  for (const [k, v] of rows) table.append(el("dt", "", k), el("dd", "", v));
  root.append(table);
  root.append(el("div", "cp-popup__note", `Weather when the truck arrives. Covers miles ${miles(cp.startMiles)}–${miles(cp.endMiles)}.`));
  return root;
}
