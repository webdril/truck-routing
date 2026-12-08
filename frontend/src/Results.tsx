import {
  Accordion, AccordionDetails, AccordionSummary, Alert, AlertTitle, Box, Button, Chip, LinearProgress, Link, Paper, Skeleton, Stack, SvgIcon, Typography, alpha,
} from "@mui/material";
import type { Analysis, LevelKey, Route } from "./api";
import { clock, duration, levelMiles, miles, shortDayClock } from "./format";
import { LEVEL } from "./risk";

const num = { fontVariantNumeric: "tabular-nums" } as const;

/** Placeholders shaped like the recommendation and the three route cards, so nothing jumps when they arrive. */
export function LoadingState() {
  return (
    <Stack spacing={1.25} aria-busy="true">
      <Box>
        <Typography variant="subtitle2">Finding truck routes and checking the weather…</Typography>
        <Typography variant="body2" color="text.secondary">
          Long trips check hundreds of points, so this can take a few seconds.
        </Typography>
        <LinearProgress sx={{ mt: 1.5, borderRadius: 1 }} />
      </Box>
      <Box sx={{ p: 1.5, borderRadius: 2, border: 1, borderColor: "divider", bgcolor: "grey.50" }} aria-hidden>
        <Skeleton width="55%" height={24} />
        <Skeleton width="90%" height={18} />
        <Skeleton width="70%" height={18} />
      </Box>
      {[0, 1, 2].map((i) => (
        <Paper key={i} variant="outlined" sx={{ px: 1.5, py: 1.25 }} aria-hidden>
          <Box sx={{ display: "flex", justifyContent: "space-between" }}>
            <Skeleton width={70} height={22} />
            <Skeleton width={80} height={22} />
          </Box>
          <Skeleton width="60%" height={18} />
          <Skeleton variant="rounded" height={8} sx={{ mt: 0.75 }} />
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.75, mt: 0.75 }}>
            {[0, 1, 2, 3].map((j) => <Skeleton key={j} variant="rounded" height={34} />)}
          </Box>
        </Paper>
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
        <Banner tone="ok" title={`Recommended: ${recommended?.name}`} route={recommended} body={recommendation.reason} />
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

      <Box sx={{ pt: 0.75 }}>
        <Accordion>
          <AccordionSummary
            expandIcon={<SvgIcon sx={{ fontSize: 20 }}><path d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z" /></SvgIcon>}
            aria-controls="how-calculated"
            id="how-calculated-title"
          >
            <Typography variant="body2" sx={{ fontWeight: 600 }}>How this is calculated</Typography>
          </AccordionSummary>
          <AccordionDetails id="how-calculated">
            <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, lineHeight: 1.6 }}>
              Risk is the weather forecast at each checkpoint when the truck is due to arrive. Average risk is
              weighted by miles, from 0 (all Low) to 4 (all No Travel). Times are rounded to the minute.
              {" "}{analysis.assumptions.join(" ")}
            </Typography>
          </AccordionDetails>
        </Accordion>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1.25, px: 0.25 }}>
          Weather data by <Link href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo.com</Link> (CC BY 4.0).
          Routing by HERE.
        </Typography>
      </Box>
    </Stack>
  );
}

/** The answer to "which route?", first and strongest: route, time and the reason in one block. */
function Banner({ tone, title, body, route }: { tone: "ok" | "blocked"; title: string; body: string; route?: Route }) {
  const blocked = tone === "blocked";
  const accent = blocked ? LEVEL.noTravel.color : "secondary.main";
  return (
    <Box
      role="status"
      sx={{
        px: 1.75, py: 1.25, borderRadius: 2, border: 1, borderLeft: 5, borderColor: accent,
        bgcolor: blocked ? "#f5f0f9" : "secondary.light",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1 }}>
        <Typography sx={{ fontSize: 17, fontWeight: 700, lineHeight: 1.3, color: blocked ? LEVEL.noTravel.color : "secondary.dark" }}>{title}</Typography>
        {route && (
          <Typography sx={{ fontSize: 17, fontWeight: 700, lineHeight: 1.3, whiteSpace: "nowrap", ...num }}>{duration(route.durationSeconds)}</Typography>
        )}
      </Box>
      {route && (
        <Typography variant="caption" component="div" sx={{ color: "grey.700", ...num }}>
          {miles(route.distanceMiles)} mi · arrives {shortDayClock(route.arrival)} · avg risk {route.averageRisk.toFixed(2)}
        </Typography>
      )}
      <Typography variant="body2" sx={{ mt: 0.5, lineHeight: 1.4, color: "text.primary" }}>{body}</Typography>
    </Box>
  );
}

const SHOWN_LEVELS: LevelKey[] = ["moderate", "high", "severe", "noTravel"];

const ALERT_LEVELS: LevelKey[] = ["high", "severe", "noTravel"];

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
      sx={(t) => ({
        borderColor: selected ? "primary.main" : "divider",
        // A second pixel of border drawn inside, so selecting a card never shifts the layout.
        boxShadow: selected ? `inset 0 0 0 1px ${t.palette.primary.main}, ${t.shadows[2]}` : "none",
        bgcolor: selected ? "#f7f9fc" : "background.paper",
        transition: "border-color 160ms, box-shadow 160ms, background-color 160ms",
        "&:hover": selected ? undefined : { borderColor: "grey.400" },
      })}
    >
      <Box
        component="button"
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${route.name}${route.recommended ? ", recommended" : ""}. Show on map`}
        sx={{
          all: "unset", boxSizing: "border-box", display: "block", width: "100%", px: 1.5, pt: 1, pb: 1.1, cursor: "pointer", borderRadius: 2,
          "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        }}
      >
        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
          <Typography sx={{ fontWeight: 650, fontSize: 15, lineHeight: 1.35 }}>{route.name}</Typography>
          {route.recommended && <Chip size="small" color="secondary" label="Recommended" />}
          {route.blocked && <Chip size="small" label="Blocked: No Travel" sx={{ bgcolor: LEVEL.noTravel.color, color: "#fff" }} />}
          <Box sx={{ flex: 1 }} />
          <Typography sx={{ fontWeight: 700, fontSize: 17, lineHeight: 1.3, ...num, whiteSpace: "nowrap" }}>{duration(route.durationSeconds)}</Typography>
        </Stack>
        <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ ...num, fontSize: 12.5 }}>
            {miles(route.distanceMiles)} mi · arrives {shortDayClock(route.arrival)}
          </Typography>
          <Typography sx={{ ...num, fontSize: 12, color: "text.secondary", whiteSpace: "nowrap" }}>
            Avg risk <Box component="span" sx={{ fontWeight: 700, fontSize: 14, color: "text.primary" }}>{route.averageRisk.toFixed(2)}</Box> / 4
          </Typography>
        </Box>

        <Box sx={{ mt: 0.75 }}><RiskStrip route={route} /></Box>

        {/* Four equal columns across the card, so every level name fits in full. */}
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", columnGap: 0.5, mt: 0.75 }}>
          {SHOWN_LEVELS.map((k) => (
            <LevelMiles key={k} level={k} value={route.milesByLevel[k]} />
          ))}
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

/** Miles at one level. Any High, Severe or No Travel miles get a tinted box with a bar in the level's colour. */
function LevelMiles({ level, value }: { level: LevelKey; value: number }) {
  const meta = LEVEL[level];
  const flagged = value > 0 && ALERT_LEVELS.includes(level);
  return (
    <Box
      sx={{
        minWidth: 0, px: 0.75, py: 0.25, borderRadius: 1,
        bgcolor: flagged ? alpha(meta.color, 0.11) : "transparent",
        boxShadow: flagged ? `inset 3px 0 0 ${meta.color}` : "none",
      }}
    >
      <Typography sx={{ ...num, fontSize: 15, lineHeight: 1.3, fontWeight: value ? 700 : 400, color: value ? "text.primary" : "text.disabled" }}>
        {levelMiles(value)}
      </Typography>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
        <Box sx={{ width: 7, height: 7, borderRadius: "2px", bgcolor: meta.color, flexShrink: 0, opacity: value ? 1 : 0.35 }} />
        <Typography variant="caption" data-testid="level-name"
          sx={{ fontSize: 11, lineHeight: 1.2, whiteSpace: "nowrap", color: flagged ? "text.primary" : "text.secondary", fontWeight: flagged ? 600 : 400 }}>
          {meta.label}
        </Typography>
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
