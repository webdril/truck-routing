import { useEffect, useState } from "react";
import {
  Autocomplete,
  Box,
  Button,
  CircularProgress,
  InputAdornment,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  type SxProps,
  type Theme,
} from "@mui/material";
import { fetchPlaces, type Place } from "./api";
import { nowInZone, pounds, zoneAbbreviation } from "./format";

export type Interval = 10 | 25 | 50;
export type FormValues = {
  origin: Place | null;
  destination: Place | null;
  departure: string; // YYYY-MM-DDTHH:MM, local time at the origin
  loadLb: string;
  intervalMiles: Interval;
};
export type FieldName = "origin" | "destination" | "departure" | "loadLb" | "intervalMiles";
export type FieldErrors = Partial<Record<FieldName, string>>;

export const EMPTY_FORM: FormValues = { origin: null, destination: null, departure: "", loadLb: "", intervalMiles: 25 };
const MAX_LOAD = 80_000;
const PERMIT_LOAD = 45_000;

export function validate(v: FormValues, now = new Date()): FieldErrors {
  const errors: FieldErrors = {};
  if (!v.origin) errors.origin = "Choose an origin from the suggestions.";
  if (!v.destination) errors.destination = "Choose a destination from the suggestions.";
  if (!v.departure) errors.departure = "Choose a departure date and time.";
  else if (v.origin?.timeZone && v.departure < nowInZone(v.origin.timeZone, new Date(now.getTime() - 15 * 60_000)))
    errors.departure = "Departure is in the past. Choose a time from now on.";
  const load = Number(v.loadLb);
  if (v.loadLb.trim() === "" || !Number.isFinite(load)) errors.loadLb = "Enter the cargo weight in pounds.";
  else if (load <= 0) errors.loadLb = "Cargo weight must be above 0 lb.";
  else if (load > MAX_LOAD) errors.loadLb = `Cargo weight can be at most ${pounds(MAX_LOAD)} lb.`;
  return errors;
}

type Props = {
  values: FormValues;
  errors: FieldErrors;
  busy: boolean;
  onChange: (patch: Partial<FormValues>) => void;
  onSubmit: () => void;
};

export default function TripForm({ values, errors, busy, onChange, onSubmit }: Props) {
  const zone = values.origin?.timeZone ?? null;
  const load = Number(values.loadLb);
  const loadHelp = errors.loadLb
    ?? (load > PERMIT_LOAD && load <= MAX_LOAD ? "Over 45,000 lb: this trip may need an overweight permit." : "Cargo only, up to 80,000 lb.");

  return (
    <Box component="form" id={FORM_ID} noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }} aria-label="Trip details">
      <Stack spacing={2}>
        <PlaceField id="origin" label="Origin" value={values.origin} error={errors.origin} onChange={(origin) => onChange({ origin })} />
        <PlaceField
          id="destination"
          label="Destination"
          value={values.destination}
          error={errors.destination}
          onChange={(destination) => onChange({ destination })}
        />
        <TextField
          id="departure"
          label="Departure"
          type="datetime-local"
          value={values.departure}
          onChange={(e) => onChange({ departure: e.target.value })}
          error={!!errors.departure}
          helperText={errors.departure ?? (zone ? `Local time at the origin (${zone})` : "Local time at the origin. Choose an origin first.")}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: zone ? nowInZone(zone) : undefined, step: 300 },
            input: zone
              ? { endAdornment: <InputAdornment position="end"><ZoneTag zone={zone} departure={values.departure} /></InputAdornment> }
              : undefined,
          }}
        />
        <TextField
          id="loadLb"
          label="Cargo weight"
          inputMode="numeric"
          value={values.loadLb}
          onChange={(e) => onChange({ loadLb: e.target.value.replace(/[^\d.]/g, "") })}
          placeholder="e.g. 42000"
          error={!!errors.loadLb}
          helperText={loadHelp}
          slotProps={{
            inputLabel: { shrink: true },
            input: { endAdornment: <InputAdornment position="end">lb</InputAdornment> },
            formHelperText: { sx: load > PERMIT_LOAD && !errors.loadLb ? { color: "warning.dark" } : undefined },
          }}
        />
        <Box>
          <Typography component="div" variant="body2" color="text.secondary" id="interval-label" sx={{ mb: 0.75 }}>
            Checkpoint every
          </Typography>
          <ToggleButtonGroup
            exclusive
            fullWidth
            size="small"
            color="primary"
            aria-labelledby="interval-label"
            value={values.intervalMiles}
            onChange={(_, v: Interval | null) => v && onChange({ intervalMiles: v })}
          >
            {([10, 25, 50] as const).map((n) => (
              <ToggleButton key={n} value={n} sx={{ fontWeight: 600 }}>
                {n} mi
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {errors.intervalMiles && (
            <Typography variant="caption" color="error" sx={{ display: "block", mt: 0.5, mx: 1.75 }}>
              {errors.intervalMiles}
            </Typography>
          )}
        </Box>
        {/* On desktop the panel footer holds this button instead, always in view. */}
        <SubmitButton busy={busy} sx={{ display: { xs: "inline-flex", md: "none" } }} />
      </Stack>
    </Box>
  );
}

export const FORM_ID = "trip-form";

/** Submits the trip form from inside it (phones) or from the panel footer (desktop). */
export function SubmitButton({ busy, sx }: { busy: boolean; sx?: SxProps<Theme> }) {
  return (
    <Button
      type="submit"
      form={FORM_ID}
      variant="contained"
      size="large"
      fullWidth
      disabled={busy}
      startIcon={busy ? <CircularProgress size={18} color="inherit" /> : undefined}
      sx={sx}
    >
      {busy ? "Analyzing…" : "Analyze routes"}
    </Button>
  );
}

function ZoneTag({ zone, departure }: { zone: string; departure: string }) {
  return (
    <Box
      component="span"
      title={zone}
      sx={{ fontSize: 12, fontWeight: 700, px: 0.75, py: 0.25, borderRadius: 1, bgcolor: "action.selected", color: "text.primary" }}
    >
      {zoneAbbreviation(zone, departure || undefined)}
    </Box>
  );
}

type PlaceFieldProps = { id: string; label: string; value: Place | null; error?: string; onChange: (p: Place | null) => void };

function PlaceField({ id, label, value, error, onChange }: PlaceFieldProps) {
  const [input, setInput] = useState(value?.label ?? "");
  const [options, setOptions] = useState<Place[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // An example trip sets the value from outside; show its label.
  useEffect(() => setInput(value?.label ?? ""), [value]);

  useEffect(() => {
    const q = input.trim();
    if (q.length < 2 || (value && q === value.label)) {
      setLoading(false);
      setOptions(value ? [value] : []);
      return;
    }
    // Debounce typing, and cancel the previous request so a stale answer never wins.
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const { results } = await fetchPlaces(q, ctrl.signal);
        setOptions(results);
        setSearchError(null);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setSearchError((e as Error).message);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [input, value]);

  return (
    <Autocomplete
      id={id}
      options={options}
      value={value}
      inputValue={input}
      onInputChange={(_, v) => setInput(v)}
      onChange={(_, v) => onChange(v)}
      filterOptions={(x) => x}
      getOptionLabel={(o) => o.label}
      isOptionEqualToValue={(a, b) => a.id === b.id && a.label === b.label}
      getOptionKey={(o) => o.id + o.label}
      loading={loading}
      autoHighlight
      noOptionsText={input.trim().length < 2 ? "Type at least 2 characters" : (searchError ?? "No matching US places")}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder="City or address"
          slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps?.inputLabel, shrink: true } }}
          error={!!error}
          helperText={error ?? searchError ?? undefined}
        />
      )}
    />
  );
}
