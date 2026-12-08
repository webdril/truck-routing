import { Alert, AlertTitle, Box, Button, Chip, LinearProgress, Link, Paper, Skeleton, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import type { Analysis, LevelKey, Route } from "./api";
import { clock, duration, levelMiles, miles, shortDayClock } from "./format";
import { LEVEL } from "./risk";

const num = { fontVariantNumeric: "tabular-nums" } as const;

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
    <Stack spacing={1.25} aria-live="polite" aria-busy="true">
      <Box>
        <Typography variant="subtitle2">Finding truck routes and checking the weather…</Typography>
        <Typography variant="body2" color="text.secondary">
          Long trips check hundreds of points, so this can take a few seconds.
        </Typography>
        <LinearProgress sx={{ mt: 1.5, borderRadius: 1 }} />
      </Box>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} variant="rounded" height={112} />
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
    <Stack spacing={1.25}>
      {recommendation.allBlocked ? (
        <Banner tone="blocked" title="Do not depart at this time" body={`${recommendation.reason.replace(/^Do not depart at this time\.\s*/, "")} Routes are listed by fewest No Travel miles.`} />
      ) : (
        <Banner tone="ok" title={`Recommended: ${recommended?.name}`} body={recommendation.reason} />
      )}

      {analysis.notes.map((note) => (
        <Alert key={note} severity={note.startsWith("Only") ? "warning" : "info"} variant="outlined" sx={{ py: 0, "& .MuiAlert-message": { fontSize: 13 } }}>
          {note}
        </Alert>
      ))}

      <Stack spacing={1} role="list" aria-label="Routes">
        {analysis.routes.map((r) => (
          <RouteCard key={r.id} route={r} selected={r.id === selectedId} onSelect={() => onSelect(r.id)} />
        ))}
      </Stack>

      <Box sx={{ pt: 0.5 }}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.6 }}>
          Risk is the weather forecast at each checkpoint when the truck is due to arrive. Average risk is
          weighted by miles, from 0 (all Low) to 4 (all No Travel). Times are rounded to the minute.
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
      sx={{ px: 1.5, py: 1, borderLeft: `5px solid ${accent}`, bgcolor: tone === "ok" ? "#f3faf4" : "#f7f2fb" }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 700, color: accent, lineHeight: 1.3 }}>{title}</Typography>
      <Typography variant="body2" sx={{ mt: 0.25, lineHeight: 1.4 }}>{body}</Typography>
    </Paper>
  );
}

const SHOWN_LEVELS: LevelKey[] = ["moderate", "high", "severe", "noTravel"];

/**
 * Compact enough to compare three at 1366 x 768. Every ranking criterion is on the card:
 * Severe and High miles, average risk, time, and No Travel miles for blocked routes.
 * The selected card adds the worst checkpoint and any notices.
 */
function RouteCard({ route, selected, onSelect }: { route: Route; selected: boolean; onSelect: () => void }) {
  const worst = route.checkpoints[route.worstCheckpoint];
  const critical = route.notices.filter((n) => n.severity === "critical");
  const info = route.notices.filter((n) => n.severity !== "critical");
  return (
    <Paper
      role="listitem"
      variant="outlined"
      sx={{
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
          all: "unset", boxSizing: "border-box", display: "block", width: "100%", px: 1.5, py: 1.1, cursor: "pointer", borderRadius: 1,
          "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        }}
      >
        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: 15 }}>{route.name}</Typography>
          {route.recommended && <Chip size="small" label="Recommended" sx={{ height: 20, bgcolor: "#2b8a3e", color: "#fff", fontWeight: 600 }} />}
          {route.blocked && <Chip size="small" label="Blocked: No Travel" sx={{ height: 20, bgcolor: LEVEL.noTravel.color, color: "#fff", fontWeight: 600 }} />}
          <Box sx={{ flex: 1 }} />
          <Typography sx={{ fontWeight: 700, fontSize: 15, ...num, whiteSpace: "nowrap" }}>{duration(route.durationSeconds)}</Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ ...num, mb: 0.75 }}>
          {miles(route.distanceMiles)} mi · arrives {shortDayClock(route.arrival)}
        </Typography>

        <RiskStrip route={route} />

        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr) 1.1fr", columnGap: 0.75, mt: 0.75 }}>
          {SHOWN_LEVELS.map((k) => (
            <LevelMiles key={k} level={k} value={route.milesByLevel[k]} />
          ))}
          <Box sx={{ minWidth: 0, borderLeft: 1, borderColor: "divider", pl: 0.75 }}>
            <Typography sx={{ ...num, fontWeight: 700, fontSize: 14, lineHeight: 1.3 }}>{route.averageRisk.toFixed(2)}</Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div" sx={{ fontSize: 11, lineHeight: 1.2 }}>
              Avg risk /4
            </Typography>
          </Box>
        </Box>

        {selected && (
          <Box sx={{ mt: 0.75, pt: 0.75, borderTop: 1, borderColor: "divider" }}>
            <Typography variant="body2" sx={{ color: worst.level === "low" ? "text.secondary" : "text.primary", lineHeight: 1.4 }}>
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
              <Typography key={n.code + n.title} variant="body2" color="error" sx={{ mt: 0.25 }}>
                Restriction: {n.title || n.code}
              </Typography>
            ))}
            {info.length > 0 && (
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
                {info.map((n) => n.title || n.code).join(" · ")}
              </Typography>
            )}
          </Box>
        )}
      </Box>
    </Paper>
  );
}

function LevelMiles({ level, value }: { level: LevelKey; value: number }) {
  const meta = LEVEL[level];
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ ...num, fontSize: 14, lineHeight: 1.3, fontWeight: value ? 700 : 400, color: value ? "text.primary" : "text.disabled" }}>
        {levelMiles(value)}
      </Typography>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
        <Box sx={{ width: 7, height: 7, borderRadius: "2px", bgcolor: meta.color, flexShrink: 0, opacity: value ? 1 : 0.35 }} />
        <Typography variant="caption" color="text.secondary" noWrap sx={{ fontSize: 11, lineHeight: 1.2 }}>{meta.label}</Typography>
      </Box>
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
        .map(([k, m]) => `${levelMiles(m)} miles ${LEVEL[k as LevelKey].label}`)
        .join(", ")}`}
      sx={{ display: "flex", height: 6, borderRadius: 1, overflow: "hidden", bgcolor: "grey.200" }}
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
