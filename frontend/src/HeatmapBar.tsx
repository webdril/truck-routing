import { useEffect, useState } from "react";
import { Box, Button, LinearProgress, Paper, Slider, Typography } from "@mui/material";
import type { TimeInfo } from "./api";
import type { HourChannel } from "./heat/hour.ts";

type Props = {
  channel: HourChannel;
  departure: TimeInfo;
  hours: number;
  status: "loading" | "error" | "ready";
  error?: string;
  expired?: boolean;
  onRetry: () => void;
};

/** Local time at the origin, `hour` hours after departure: "Tue 20:15 CST". */
function originTime(departure: TimeInfo, hour: number) {
  const at = new Date(Date.parse(departure.utc) + hour * 3_600_000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: departure.timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}

function offset(hour: number) {
  const h = Math.floor(hour), m = Math.round((hour - h) * 60);
  return m ? `+${h} h ${m} min` : `+${h} h`;
}

const MARKS = [0, 12, 24, 36, 48].map((v) => ({ value: v, label: `${v} h` }));
const NOTE = "Shading: weather everywhere at this hour. Routes and dots: weather when the truck arrives.";
const SHORT_NOTE = "Shading: weather at this hour. Routes: at the truck's arrival.";

/**
 * The hour slider along the map's bottom edge. Its own state drives only its label; the map
 * hears about changes through `channel` and redraws on the next animation frame.
 */
export default function HeatmapBar({ channel, departure, hours, status, error, expired, onRetry }: Props) {
  const [hour, setHour] = useState(0);

  useEffect(() => {
    channel.set(0);
  }, [channel, departure.utc]);

  const set = (h: number) => {
    const v = Math.min(hours, Math.max(0, h));
    setHour(v);
    channel.set(v);
  };

  // The thumb moves in quarter hours when dragged; the keyboard moves whole hours.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 6 : 1;
    const moves: Record<string, number> = {
      ArrowRight: Math.floor(hour) + step, ArrowUp: Math.floor(hour) + step,
      ArrowLeft: Math.ceil(hour) - step, ArrowDown: Math.ceil(hour) - step,
      PageUp: Math.floor(hour) + 6, PageDown: Math.ceil(hour) - 6, Home: 0, End: hours,
    };
    if (e.key in moves) {
      e.preventDefault();
      set(moves[e.key]);
    }
  };

  return (
    <Paper elevation={3} data-testid="hour-bar" sx={{ px: { xs: 1.25, sm: 2 }, pt: { xs: 0.75, sm: 1 }, pb: { xs: 0.5, sm: 0.75 }, bgcolor: "rgba(255,255,255,0.97)", pointerEvents: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1 }}>
        {status === "error" ? (
          <Typography variant="body2" sx={{ fontWeight: 700 }}>Weather map unavailable</Typography>
        ) : (
          <Typography variant="body2" sx={{ fontWeight: 700, fontVariantNumeric: "tabular-nums" }} id="hour-label">
            Weather at {offset(hour)}
            <Box component="span" sx={{ fontWeight: 400, color: "text.secondary" }}> · {originTime(departure, hour)} at origin</Box>
          </Typography>
        )}
      </Box>
      {status === "error" ? (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, pt: 0.25 }} role="alert">
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1, lineHeight: 1.35 }}>
            {expired ? `${error} The routes shown are from the expired analysis.` : `${error} The routes above are not affected.`}
          </Typography>
          <Button size="small" variant="outlined" onClick={onRetry}>{expired ? "Run again" : "Retry"}</Button>
        </Box>
      ) : (
        <Box sx={{ px: 1 }}>
          <Slider
            value={hour}
            min={0}
            max={hours}
            step={0.25}
            marks={MARKS}
            disabled={status !== "ready"}
            onChange={(_, v) => set(v as number)}
            onKeyDown={onKeyDown}
            aria-labelledby="hour-label"
            getAriaValueText={(v) => `${offset(v)}, ${originTime(departure, v)}`}
            size="small"
            sx={{ py: { xs: 1, sm: 1.25 }, "& .MuiSlider-markLabel": { fontSize: 11, top: { xs: 18, sm: 22 } }, mb: { xs: 1.25, sm: 1.5 } }}
          />
          {status === "loading" && <LinearProgress sx={{ mt: -1, mb: 1, height: 2 }} aria-label="Loading the weather map" />}
        </Box>
      )}
      {status !== "error" && <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.35, fontSize: { xs: 11, sm: 12 } }}>
        {status === "loading"
          ? "Loading weather around the routes…"
          : <><Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>{NOTE}</Box><Box component="span" sx={{ display: { xs: "inline", sm: "none" } }}>{SHORT_NOTE}</Box></>}
      </Typography>}
    </Paper>
  );
}
