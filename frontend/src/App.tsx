import { lazy, Suspense, useRef, useState } from "react";
import { Box, Button, Divider, Paper, Typography } from "@mui/material";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, analyzeTrip, fetchHeatmap, type Analysis, type AnalyzeRequest, type HeatmapData, type Place } from "./api";
import { cityOf, pounds, tomorrowAt, zoneAbbreviation } from "./format";
import { HourChannel } from "./heat/hour.ts";
import HeatmapBar from "./HeatmapBar";
import Legend from "./Legend";
import Examples from "./Examples";
import Header from "./Header";
import { ErrorState, LoadingState, Results } from "./Results";
import TripForm, { EMPTY_FORM, SubmitButton, validate, type FieldErrors, type FieldName, type FormValues } from "./TripForm";

const place = (id: string, label: string, lat: number, lon: number, timeZone: string): Place => ({ id, label, lat, lon, timeZone });
const CHICAGO = place("example-chicago", "Chicago, IL, United States", 41.8781, -87.6298, "America/Chicago");

// Departures are computed when clicked, so they are always tomorrow at 08:00 at the origin.
const EXAMPLES = [
  { name: "Chicago → Indianapolis", short: "Chicago–Indy", detail: "185 mi, short haul", origin: CHICAGO,
    destination: place("example-indianapolis", "Indianapolis, IN, United States", 39.7684, -86.1581, "America/Indiana/Indianapolis") },
  { name: "Salt Lake City → Denver", short: "SLC–Denver", detail: "I-80 Wyoming wind",
    origin: place("example-slc", "Salt Lake City, UT, United States", 40.7608, -111.891, "America/Denver"),
    destination: place("example-denver", "Denver, CO, United States", 39.7392, -104.9903, "America/Denver") },
  { name: "Chicago → Los Angeles", short: "Chicago–LA", detail: "2,000 mi, long haul", origin: CHICAGO,
    destination: place("example-la", "Los Angeles, CA, United States", 34.0522, -118.2437, "America/Los_Angeles") },
];

// MapLibre is most of the bundle; loading it separately lets the form appear first.
const MapView = lazy(() => import("./MapView"));

const FIELDS: FieldName[] = ["origin", "destination", "departure", "loadLb", "intervalMiles"];

function toRequest(v: FormValues): AnalyzeRequest {
  const p = (x: Place) => ({ label: x.label, lat: x.lat, lon: x.lon });
  return { origin: p(v.origin!), destination: p(v.destination!), departure: v.departure, loadLb: Number(v.loadLb), intervalMiles: v.intervalMiles };
}

export default function App() {
  const [values, setValues] = useState<FormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // After an analysis the form folds into a one-line summary, so results start at the top.
  const [formOpen, setFormOpen] = useState(true);
  const [hour] = useState(() => new HourChannel());

  const analysis = useMutation<Analysis, ApiError, AnalyzeRequest>({
    mutationFn: analyzeTrip,
    onSuccess: (data) => setSelectedId(data.recommendation.routeId ?? data.routes[0]?.id ?? null),
    onError: (err) => {
      // A server error about one field is shown beside that field, like client-side checks.
      const field = err.field?.split(".")[0] as FieldName | undefined;
      if (field && FIELDS.includes(field)) {
        setErrors({ [field]: err.message });
        setFormOpen(true);
      }
    },
  });

  function run(v: FormValues) {
    const found = validate(v);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSelectedId(null);
    setFormOpen(false);
    analysis.mutate(toRequest(v));
    panelRef.current?.scrollTo({ top: 0 });
  }

  function runExample(ex: (typeof EXAMPLES)[number]) {
    const next: FormValues = { origin: ex.origin, destination: ex.destination, departure: tomorrowAt(ex.origin.timeZone!, 8), loadLb: "42000", intervalMiles: 25 };
    setValues(next);
    run(next);
  }

  const fieldError = analysis.error?.field && FIELDS.includes(analysis.error.field.split(".")[0] as FieldName);
  const data = analysis.isPending ? null : (analysis.data ?? null);

  // Routes first; the weather map loads after them and can fail on its own.
  const heat = useQuery<HeatmapData, ApiError>({
    queryKey: ["heatmap", data?.analysisId],
    queryFn: () => fetchHeatmap(data!.analysisId),
    enabled: !!data,
    retry: false,
    staleTime: Infinity,
  });

  const examples = (title?: string) => (
    <Examples examples={EXAMPLES} onRun={runExample} disabled={analysis.isPending} title={title} />
  );
  const showBelowForm = analysis.isPending || !!data || (analysis.isError && !fieldError);

  return (
    <Box sx={{ height: "100dvh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
    <Header />
    <Box sx={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: { xs: "column", md: "row" } }}>
      <Box
        component="aside"
        aria-label="Trip and results"
        sx={{
          order: { xs: 2, md: 1 },
          flex: { xs: "1 1 auto", md: "0 0 400px" },
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          bgcolor: "background.paper",
          borderRight: { md: 1 },
          borderTop: { xs: 1, md: 0 },
          borderColor: { xs: "divider", md: "divider" },
        }}
      >
        {/* On desktop the scrolling area only grows as tall as its content, so the footer button
            sits right under a short form and stays pinned to the bottom once the form overflows. */}
        <Box ref={panelRef} sx={{ flex: { xs: "1 1 auto", md: "0 1 auto" }, minHeight: 0, overflowY: "auto" }}>
        <Box sx={{ px: 2.5, pt: formOpen && !data ? 2.25 : 1.5, pb: formOpen ? 2.5 : 3 }}>
          {formOpen && !data && !analysis.isPending && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Compare up to three truck routes by forecast wind, rain and snow along the way.
            </Typography>
          )}

          {!formOpen && <TripSummary values={values} onEdit={() => setFormOpen(true)} />}

          {/* On the first screen the examples come before the form, so they are seen without scrolling. */}
          {formOpen && !data && !analysis.isPending && <Box sx={{ mb: 2.5 }}>{examples()}</Box>}

          {formOpen && (
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5, minHeight: 32 }}>
              <Typography variant="h2" id="trip-details-title">{data ? "Edit trip" : "Trip details"}</Typography>
              {data && <Button size="small" onClick={() => setFormOpen(false)}>Back to results</Button>}
            </Box>
          )}
          {formOpen && <TripForm
            values={values}
            errors={errors}
            busy={analysis.isPending}
            onChange={(patch) => {
              setValues((v) => ({ ...v, ...patch }));
              setErrors((e) => {
                const next = { ...e };
                for (const k of Object.keys(patch)) delete next[k as FieldName];
                return next;
              });
            }}
            onSubmit={() => run(values)}
          />}

          {formOpen && showBelowForm && <Divider sx={{ my: 3 }} />}

          <Box aria-live="polite">
            {analysis.isPending && <LoadingState />}
            {analysis.isError && !fieldError && (
              <ErrorState message={analysis.error.message} onRetry={() => analysis.variables && analysis.mutate(analysis.variables)} />
            )}
            {data && <Results analysis={data} selectedId={selectedId} onSelect={setSelectedId} />}
            {data && <Box sx={{ mt: 3 }}>{examples("Other example trips")}</Box>}
          </Box>
        </Box>
        </Box>
        {/* Desktop: the submit button sits below the scrolling area, so it is always in view and
            never covers a field. Phones keep it inside the form, clear of the on-screen keyboard. */}
        {formOpen && (
          <Box sx={{ display: { xs: "none", md: "block" }, flexShrink: 0, px: 2.5, py: 1.5, borderTop: 1, borderColor: "divider", bgcolor: "background.paper" }}>
            <SubmitButton busy={analysis.isPending} />
          </Box>
        )}
      </Box>

      <Box
        component="main"
        sx={{ order: { xs: 1, md: 2 }, position: "relative", flex: { xs: "0 0 52dvh", md: "1 1 auto" }, minWidth: 0 }}
      >
        <Suspense fallback={null}>
          <MapView analysis={data} selectedId={selectedId} onSelect={setSelectedId} heatmap={heat.data ?? null} hour={hour} />
        </Suspense>
        <Box
          data-map-overlay
          sx={{
            position: "absolute", left: { xs: 6, sm: 12 }, right: { xs: 6, sm: 12 }, bottom: { xs: 6, sm: 12 },
            display: "flex", flexDirection: "column", gap: { xs: 0.5, sm: 1 }, pointerEvents: "none", maxWidth: 760,
          }}
        >
          <Legend />
          {data && (
            <HeatmapBar
              key={data.analysisId}
              channel={hour}
              departure={data.departure}
              hours={heat.data?.hours ?? 48}
              status={heat.isError ? "error" : heat.data ? "ready" : "loading"}
              error={heat.error?.message}
              // An expired analysis cannot get a heatmap; run the analysis again instead.
              expired={heat.error?.code === "analysis_expired"}
              onRetry={() => (heat.error?.code === "analysis_expired" ? analysis.variables && analysis.mutate(analysis.variables) : heat.refetch())}
            />
          )}
        </Box>
        {analysis.isPending && <MapNotice text="Finding routes and weather…" />}
        {analysis.isIdle && <MapNotice text="Routes appear here after an analysis." quiet />}
      </Box>
    </Box>
    </Box>
  );
}

function MapNotice({ text, quiet }: { text: string; quiet?: boolean }) {
  return (
    <Paper
      elevation={quiet ? 1 : 3}
      sx={{ position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", px: 2, py: 0.75, borderRadius: 999, whiteSpace: "nowrap" }}
    >
      <Typography variant="body2" sx={{ fontWeight: quiet ? 400 : 600, color: quiet ? "text.secondary" : "text.primary" }}>{text}</Typography>
    </Paper>
  );
}

/** The submitted trip on one line, with "Edit trip" beside it to reopen the form with the same values. */
function TripSummary({ values, onEdit }: { values: FormValues; onEdit: () => void }) {
  const zone = values.origin?.timeZone;
  const [date, time] = values.departure.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const load = Number(values.loadLb);
  const route = `${cityOf(values.origin?.label ?? "")} → ${cityOf(values.destination?.label ?? "")}`;
  const detail = [
    `${day}, ${time}${zone ? ` ${zoneAbbreviation(zone, values.departure)}` : ""}`,
    `${+(load / 1000).toFixed(1)}k lb`,
    `${values.intervalMiles} mi`,
  ].join(" · ");
  const full = `${values.origin?.label} to ${values.destination?.label}, departing ${values.departure.replace("T", " ")} local time, ${pounds(load)} lb cargo, checkpoints every ${values.intervalMiles} miles`;
  const line = { display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 1.5 }}>
      <Typography component="div" title={full} aria-label={full} data-testid="trip-summary" sx={{ flex: 1, minWidth: 0, fontVariantNumeric: "tabular-nums", overflow: "hidden" }}>
        <Box component="span" sx={{ ...line, fontSize: 15, fontWeight: 650, lineHeight: 1.3 }}>{route}</Box>
        {/* Read as one line by tests and copy-paste: "Denver → Casper · Dec 10, …". */}
        <Box component="span" sx={{ position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)" }}> · </Box>
        <Box component="span" sx={{ ...line, fontSize: 12.5, color: "text.secondary", lineHeight: 1.35 }}>{detail}</Box>
      </Typography>
      <Button size="small" variant="outlined" onClick={onEdit} sx={{ flexShrink: 0 }}>Edit trip</Button>
    </Box>
  );
}
