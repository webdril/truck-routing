import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type MapGeoJSONFeature } from "maplibre-gl";

type GeoJSONFeatureCollection = Parameters<GeoJSONSource["setData"]>[0];
import "maplibre-gl/dist/maplibre-gl.css";
import type { Analysis, Checkpoint, Route } from "./api";
import { bounds, riskSegments } from "./geo";
import { dayClock, miles } from "./format";
import { LEVEL, LEVEL_COLOR_EXPRESSION } from "./risk";

const STYLE = "https://tiles.openfreemap.org/styles/positron";
const US_VIEW = { center: [-98.5, 39.3] as [number, number], zoom: 3.3 };
const EMPTY: GeoJSONFeatureCollection = { type: "FeatureCollection", features: [] };

/**
 * Milestone 5 adds the heatmap canvas layer with `beforeId: HEATMAP_SLOT`, so it sits above
 * the base map's roads and below every route line, checkpoint and place label.
 */
export const HEATMAP_SLOT = "heatmap-slot";
const INTERACTIVE = ["checkpoints", "routes-muted-hit"];

type Props = {
  analysis: Analysis | null;
  selectedId: string | null;
  onSelect: (routeId: string) => void;
};

export default function MapView({ analysis, selectedId, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const latest = useRef({ analysis, onSelect });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    latest.current = { analysis, onSelect };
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
      "bottom-right",
    );
    mapRef.current = map;
    // Browser tests need the map to find checkpoints on screen. Only the e2e build has this;
    // Vite drops the branch from the production build.
    if (import.meta.env.MODE === "e2e") (window as unknown as { __map?: maplibregl.Map }).__map = map;

    map.on("load", () => {
      addLayers(map);
      setReady(true);
    });
    // MapLibre opens the compact attribution at first; start it closed so it does not cover the map.
    map.once("idle", () => {
      const attrib = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact");
      attrib?.classList.remove("maplibregl-compact-show");
      attrib?.removeAttribute("open");
    });

    map.on("click", (e) => {
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 6, e.point.y - 6],
        [e.point.x + 6, e.point.y + 6],
      ];
      const cp = map.queryRenderedFeatures(box, { layers: ["checkpoints"] })[0];
      if (cp) return openPopup(map, cp);
      const route = map.queryRenderedFeatures(box, { layers: ["routes-muted-hit"] })[0];
      if (route) latest.current.onSelect(String(route.properties.id));
    });
    map.on("mousemove", (e) => {
      const hit = map.getLayer("checkpoints")
        ? map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: INTERACTIVE })
        : [];
      map.getCanvas().style.cursor = hit.length ? "pointer" : "";
    });

    function openPopup(m: maplibregl.Map, feature: MapGeoJSONFeature) {
      const a = latest.current.analysis;
      const route = a?.routes.find((r) => r.id === feature.properties.route);
      const cp = route?.checkpoints[Number(feature.properties.index)];
      if (!route || !cp) return;
      popupRef.current?.remove();
      // A short map (phones) has no room above or below a point in the middle, so move the
      // checkpoint near the top and open the popup under it.
      const short = m.getContainer().clientHeight < 500;
      if (short) {
        const at = m.project([cp.lon, cp.lat]);
        m.panBy([0, at.y - 36], { duration: 300 });
      }
      popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: "280px", offset: 10, anchor: short ? "top" : undefined })
        .setLngLat([cp.lon, cp.lat])
        .setDOMContent(popupContent(route, cp))
        .addTo(m);
    }

    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container.current!);
    return () => {
      resize.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Route lines and checkpoints.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    popupRef.current?.remove();
    const routes = analysis?.routes ?? [];
    const selected = routes.find((r) => r.id === selectedId) ?? null;
    source(map, "routes").setData({
      type: "FeatureCollection",
      features: routes.map((r) => ({
        type: "Feature",
        properties: { id: r.id, selected: r.id === selectedId },
        geometry: { type: "LineString", coordinates: r.geometry },
      })),
    });
    source(map, "selected-risk").setData(
      selected
        ? {
            type: "FeatureCollection",
            features: riskSegments(selected).map((s) => ({
              type: "Feature",
              properties: { level: s.level },
              geometry: { type: "LineString", coordinates: s.coords },
            })),
          }
        : EMPTY,
    );
    source(map, "checkpoints").setData(
      selected
        ? {
            type: "FeatureCollection",
            features: selected.checkpoints.map((cp) => ({
              type: "Feature",
              properties: { route: selected.id, index: cp.index, level: cp.level },
              geometry: { type: "Point", coordinates: [cp.lon, cp.lat] },
            })),
          }
        : EMPTY,
    );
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
    map.fitBounds(bounds(routes), {
      padding: small ? { top: 30, bottom: 50, left: 30, right: 50 } : { top: 70, bottom: 110, left: 70, right: 70 },
      duration: 700,
      maxZoom: 10,
    });
  }, [analysisId, ready]);

  return <div ref={container} style={{ position: "absolute", inset: 0 }} data-testid="map" />;
}

function source(map: maplibregl.Map, id: string) {
  return map.getSource(id) as GeoJSONSource;
}

function addLayers(map: maplibregl.Map) {
  // Our layers go under the base map's labels, so place names stay readable.
  const labels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  for (const id of ["routes", "selected-risk", "checkpoints"]) map.addSource(id, { type: "geojson", data: EMPTY });

  const round = { "line-cap": "round", "line-join": "round" } as const;
  const layers: maplibregl.LayerSpecification[] = [
    { id: HEATMAP_SLOT, type: "background", paint: { "background-opacity": 0 } },
    {
      id: "routes-muted",
      type: "line",
      source: "routes",
      filter: ["!", ["get", "selected"]],
      layout: round,
      paint: { "line-color": "#6f7d8c", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 3, 10, 6], "line-opacity": 0.8 },
    },
    {
      id: "routes-muted-hit",
      type: "line",
      source: "routes",
      filter: ["!", ["get", "selected"]],
      layout: round,
      paint: { "line-color": "#000000", "line-width": 18, "line-opacity": 0 },
    },
    {
      id: "route-selected-casing",
      type: "line",
      source: "selected-risk",
      layout: round,
      paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 7, 10, 12] },
    },
    {
      id: "route-selected",
      type: "line",
      source: "selected-risk",
      layout: round,
      paint: { "line-color": LEVEL_COLOR_EXPRESSION, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 4, 10, 7] },
    },
    {
      id: "checkpoints",
      type: "circle",
      source: "checkpoints",
      paint: {
        "circle-color": LEVEL_COLOR_EXPRESSION,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3.5, 8, 6, 12, 8],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      },
    },
  ];
  for (const layer of layers) map.addLayer(layer, labels);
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
