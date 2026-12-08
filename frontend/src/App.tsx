import { lazy, Suspense, useRef, useState } from "react";
import { Box, Button, Divider, Paper, Stack, Typography } from "@mui/material";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, analyzeTrip, fetchHeatmap, type Analysis, type AnalyzeRequest, type HeatmapData, type Place } from "./api";
import { tomorrowAt } from "./format";
import { HourChannel } from "./heat/hour.ts";
import HeatmapBar from "./HeatmapBar";
import Legend from "./Legend";
import { EmptyState, ErrorState, LoadingState, Results } from "./Results";
import TripForm, { EMPTY_FORM, validate, type FieldErrors, type FieldName, type FormValues } from "./TripForm";

const place = (id: string, label: string, lat: number, lon: number, timeZone: string): Place => ({ id, label, lat, lon, timeZone });
const CHICAGO = place("example-chicago", "Chicago, IL, United States", 41.8781, -87.6298, "America/Chicago");

// Departures are computed when clicked, so they are always tomorrow at 08:00 at the origin.
const EXAMPLES = [
  { name: "Chicago → Indianapolis", detail: "185 mi, short haul", origin: CHICAGO,
    destination: place("example-indianapolis", "Indianapolis, IN, United States", 39.7684, -86.1581, "America/Indiana/Indianapolis") },
  { name: "Salt Lake City → Denver", detail: "I-80 Wyoming wind corridor",
    origin: place("example-slc", "Salt Lake City, UT, United States", 40.7608, -111.891, "America/Denver"),
    destination: place("example-denver", "Denver, CO, United States", 39.7392, -104.9903, "America/Denver") },
  { name: "Chicago → Los Angeles", detail: "2,000 mi, cross-country", origin: CHICAGO,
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
  const resultsRef = useRef<HTMLDivElement>(null);
  const [hour] = useState(() => new HourChannel());

  const analysis = useMutation<Analysis, ApiError, AnalyzeRequest>({
    mutationFn: analyzeTrip,
    onSuccess: (data) => setSelectedId(data.recommendation.routeId ?? data.routes[0]?.id ?? null),
    onError: (err) => {
      // A server error about one field is shown beside that field, like client-side checks.
      const field = err.field?.split(".")[0] as FieldName | undefined;
      if (field && FIELDS.includes(field)) setErrors({ [field]: err.message });
    },
  });

  function run(v: FormValues) {
    const found = validate(v);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSelectedId(null);
    analysis.mutate(toRequest(v));
    // On a phone the results are below the form; bring them into view.
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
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

  const examples = (
    <Stack spacing={1}>
      {EXAMPLES.map((ex) => (
        <Button
          key={ex.name}
          variant="outlined"
          color="inherit"
          onClick={() => runExample(ex)}
          disabled={analysis.isPending}
          sx={{ justifyContent: "space-between", textTransform: "none", borderColor: "divider", py: 1, px: 1.5 }}
        >
          <Box component="span" sx={{ fontWeight: 600 }}>{ex.name}</Box>
          <Box component="span" sx={{ color: "text.secondary", fontSize: 13 }}>{ex.detail}</Box>
        </Button>
      ))}
    </Stack>
  );

  return (
    <Box sx={{ height: "100dvh", display: "flex", flexDirection: { xs: "column", md: "row" }, overflow: "hidden" }}>
      <Box
        component="aside"
        sx={{
          order: { xs: 2, md: 1 },
          flex: { xs: "1 1 auto", md: "0 0 400px" },
          minHeight: 0,
          overflowY: "auto",
          bgcolor: "background.paper",
          borderRight: { md: 1 },
          borderTop: { xs: 1, md: 0 },
          borderColor: { xs: "divider", md: "divider" },
        }}
      >
        <Box sx={{ px: 2.5, pt: { xs: 2, md: 3 }, pb: 3 }}>
          <Box component="header" sx={{ mb: 2.5 }}>
            <Typography variant="h6" component="h1" sx={{ fontWeight: 800, letterSpacing: "-0.01em", lineHeight: 1.2 }}>
              Weather-Aware Truck Routing
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              Compare up to three truck routes by forecast wind, rain and snow along the way.
            </Typography>
          </Box>

          <TripForm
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
          />

          <Divider sx={{ my: 3 }} />

          <Box ref={resultsRef} sx={{ scrollMarginTop: 16 }} aria-live="polite">
            {analysis.isPending && <LoadingState />}
            {analysis.isError && !fieldError && (
              <ErrorState message={analysis.error.message} onRetry={() => analysis.variables && analysis.mutate(analysis.variables)} />
            )}
            {data && <Results analysis={data} selectedId={selectedId} onSelect={setSelectedId} />}
            {(analysis.isIdle || (analysis.isError && fieldError)) && <EmptyState examples={examples} />}
            {data && (
              <Box sx={{ mt: 3 }}>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>Other example trips</Typography>
                {examples}
              </Box>
            )}
          </Box>
        </Box>
      </Box>

      <Box
        component="main"
        sx={{ order: { xs: 1, md: 2 }, position: "relative", flex: { xs: "0 0 52dvh", md: "1 1 auto" }, minWidth: 0 }}
      >
        <Suspense fallback={null}>
          <MapView analysis={data} selectedId={selectedId} onSelect={setSelectedId} heatmap={heat.data ?? null} hour={hour} />
        </Suspense>
        <Box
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
              onRetry={() => heat.refetch()}
            />
          )}
        </Box>
        {analysis.isPending && <MapNotice text="Finding routes and weather…" />}
        {analysis.isIdle && <MapNotice text="Routes appear here after an analysis." quiet />}
      </Box>
    </Box>
  );
}

function MapNotice({ text, quiet }: { text: string; quiet?: boolean }) {
  return (
    <Paper
      elevation={quiet ? 1 : 3}
      sx={{
        position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", px: 2, py: 0.75,
        borderRadius: 999, whiteSpace: "nowrap", bgcolor: "rgba(255,255,255,0.95)",
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: quiet ? 400 : 600, color: quiet ? "text.secondary" : "text.primary" }}>{text}</Typography>
    </Paper>
  );
}
