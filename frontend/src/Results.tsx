import { Alert, AlertTitle, Box, Button, Chip, LinearProgress, Link, Paper, Skeleton, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import type { Analysis, LevelKey, Route } from "./api";
import { clock, dayClock, duration, miles, pounds, shortDayClock } from "./format";
import { LEVEL } from "./risk";

const num = { fontVariantNumeric: "tabular-nums" } as const;

// Every place is in the US, so the country adds nothing to the heading.
const shortLabel = (label: string) => label.replace(/, United States$/, "");

export function EmptyState({ examples }: { examples: ReactNode }) {
  return (
    <Box>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Try an example trip</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        Fills the form with a departure tomorrow at 08:00 local time and runs the analysis.
      </Typography>
      {examples}
    </Box>
  );
}

export function LoadingState() {
  return (
    <Stack spacing={1.5} aria-live="polite" aria-busy="true">
      <Box>
        <Typography variant="subtitle2">Finding truck routes and checking the weather…</Typography>
        <Typography variant="body2" color="text.secondary">
          Long trips check hundreds of points, so this can take a few seconds.
        </Typography>
        <LinearProgress sx={{ mt: 1.5, borderRadius: 1 }} />
      </Box>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} variant="rounded" height={176} />
      ))}
    </Stack>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert
      severity="error"
      variant="outlined"
      role="alert"
      action={<Button color="inherit" size="small" onClick={onRetry}>Try again</Button>}
    >
      <AlertTitle>Analysis failed</AlertTitle>
      {message}
    </Alert>
  );
}

type ResultsProps = { analysis: Analysis; selectedId: string | null; onSelect: (id: string) => void };

export function Results({ analysis, selectedId, onSelect }: ResultsProps) {
  const { recommendation } = analysis;
  const recommended = analysis.routes.find((r) => r.id === recommendation.routeId);
  return (
    <Stack spacing={1.5}>
      <Box>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
          {shortLabel(analysis.origin.label)} → {shortLabel(analysis.destination.label)}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={num}>
          Departs {dayClock(analysis.departure)} · {pounds(analysis.loadLb)} lb · checkpoints every {analysis.intervalMiles} mi
        </Typography>
      </Box>

      {recommendation.allBlocked ? (
        <Banner tone="blocked" title="Do not depart at this time" body={`${recommendation.reason.replace(/^Do not depart at this time\.\s*/, "")} Routes are listed by fewest No Travel miles.`} />
      ) : (
        <Banner tone="ok" title={`Recommended: ${recommended?.name}`} body={recommendation.reason} />
      )}

      {analysis.notes.map((note) => (
        <Alert key={note} severity={note.startsWith("Only") ? "warning" : "info"} variant="outlined" sx={{ py: 0 }}>
          {note}
        </Alert>
      ))}

      <Stack spacing={1.25} role="list" aria-label="Routes">
        {analysis.routes.map((r) => (
          <RouteCard key={r.id} route={r} selected={r.id === selectedId} onSelect={() => onSelect(r.id)} />
        ))}
      </Stack>

      <Box sx={{ pt: 1 }}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.6 }}>
          Risk is the weather forecast at each checkpoint when the truck is due to arrive.
          {" "}{analysis.assumptions.join(" ")}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          Weather data by <Link href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo.com</Link> (CC BY 4.0).
          Routing by HERE.
        </Typography>
      </Box>
    </Stack>
  );
}

function Banner({ tone, title, body }: { tone: "ok" | "blocked"; title: string; body: string }) {
  const accent = tone === "ok" ? "#2b8a3e" : LEVEL.noTravel.color;
  return (
    <Paper
      variant="outlined"
      role="status"
      sx={{ p: 1.75, borderLeft: `5px solid ${accent}`, bgcolor: tone === "ok" ? "#f3faf4" : "#f7f2fb" }}
    >
      <Typography variant="subtitle1" sx={{ fontWeight: 700, color: accent, lineHeight: 1.3 }}>{title}</Typography>
      <Typography variant="body2" sx={{ mt: 0.25 }}>{body}</Typography>
    </Paper>
  );
}

function RouteCard({ route, selected, onSelect }: { route: Route; selected: boolean; onSelect: () => void }) {
  const worst = route.checkpoints[route.worstCheckpoint];
  const critical = route.notices.filter((n) => n.severity === "critical");
  const info = route.notices.filter((n) => n.severity !== "critical");
  return (
    <Paper
      role="listitem"
      variant="outlined"
      sx={{
        p: 0,
        borderWidth: 2,
        borderColor: selected ? "primary.main" : "divider",
        boxShadow: selected ? "0 2px 10px rgba(20, 40, 70, 0.12)" : "none",
        transition: "border-color 120ms, box-shadow 120ms",
      }}
    >
      <Box
        component="button"
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${route.name}${route.recommended ? ", recommended" : ""}. Show on map`}
        sx={{
          all: "unset", boxSizing: "border-box", display: "block", width: "100%", p: 1.75, cursor: "pointer", borderRadius: 1,
          "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 1.25 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{route.name}</Typography>
          {route.recommended && <Chip size="small" label="Recommended" sx={{ bgcolor: "#2b8a3e", color: "#fff", fontWeight: 600 }} />}
          {route.blocked && <Chip size="small" label="Blocked: No Travel" sx={{ bgcolor: LEVEL.noTravel.color, color: "#fff", fontWeight: 600 }} />}
          <Box sx={{ flex: 1 }} />
          <Typography variant="caption" color="text.secondary">#{route.rank}</Typography>
        </Stack>

        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.25fr", gap: 1, mb: 1.5 }}>
          <Stat label="Time" value={duration(route.durationSeconds)} />
          <Stat label="Distance" value={`${miles(route.distanceMiles)} mi`} />
          <Stat label="Arrives" value={shortDayClock(route.arrival)} />
        </Box>

        <RiskStrip route={route} />

        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1, mt: 1.25 }}>
          {(["high", "severe", "noTravel"] as LevelKey[]).map((k) => (
            <LevelMiles key={k} level={k} value={route.milesByLevel[k]} />
          ))}
        </Box>

        <Typography variant="body2" sx={{ mt: 1.25, color: worst.level === "low" ? "text.secondary" : "text.primary" }}>
          {worst.level === "low" ? (
            "Every checkpoint is Low."
          ) : (
            <>
              <Box component="span" sx={{ fontWeight: 600 }}>Worst: </Box>
              {worst.summary} at mile {miles(worst.miles)}, {clock(worst.eta)}
            </>
          )}
        </Typography>
        {critical.map((n) => (
          <Typography key={n.code + n.title} variant="body2" color="error" sx={{ mt: 0.5 }}>
            Restriction: {n.title || n.code}
          </Typography>
        ))}
        {info.length > 0 && (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
            {info.map((n) => n.title || n.code).join(" · ")}
          </Typography>
        )}
      </Box>
    </Paper>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="div">{label}</Typography>
      <Typography variant="body1" sx={{ fontWeight: 600, ...num, whiteSpace: "nowrap" }}>{value}</Typography>
    </Box>
  );
}

function LevelMiles({ level, value }: { level: LevelKey; value: number }) {
  const meta = LEVEL[level];
  return (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
        <Box sx={{ width: 8, height: 8, borderRadius: "2px", bgcolor: meta.color, flexShrink: 0, opacity: value ? 1 : 0.35 }} />
        <Typography variant="caption" color="text.secondary" noWrap>{meta.label}</Typography>
      </Box>
      <Typography variant="body2" sx={{ ...num, fontWeight: value ? 700 : 400, color: value ? "text.primary" : "text.secondary" }}>
        {miles(value)} mi
      </Typography>
    </Box>
  );
}

function RiskStrip({ route }: { route: Route }) {
  const total = route.distanceMiles || 1;
  return (
    <Box
      role="img"
      aria-label={`Risk along ${route.name}: ${Object.entries(route.milesByLevel)
        .filter(([, m]) => m > 0)
        .map(([k, m]) => `${miles(m)} miles ${LEVEL[k as LevelKey].label}`)
        .join(", ")}`}
      sx={{ display: "flex", height: 8, borderRadius: 1, overflow: "hidden", bgcolor: "grey.200" }}
    >
      {route.checkpoints.filter((cp) => cp.representedMiles > 0).map((cp) => (
        <Box
          key={cp.index}
          title={`Miles ${miles(cp.startMiles)}–${miles(cp.endMiles)}: ${LEVEL[cp.level].label}`}
          sx={{ width: `${(cp.representedMiles / total) * 100}%`, bgcolor: LEVEL[cp.level].color }}
        />
      ))}
    </Box>
  );
}
