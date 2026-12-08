import { Box, ButtonBase, SvgIcon, Typography } from "@mui/material";

export type Example = { name: string; short: string; detail: string };

/** A row of example trips that look and behave like buttons: one click fills the form and runs it. */
export default function Examples<T extends Example>({ examples, onRun, disabled, title = "Try an example" }: {
  examples: T[];
  onRun: (ex: T) => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <Box component="section" aria-labelledby="examples-title" sx={{ px: 1, pt: 1.25, pb: 1, borderRadius: 2, bgcolor: "grey.50", border: 1, borderColor: "divider" }}>
      <Typography id="examples-title" variant="h2" sx={{ px: 0.5 }}>{title}</Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, mt: 0.25, mb: 1, px: 0.5 }}>
        Departs tomorrow at 08:00 local time and runs immediately.
      </Typography>
      {/* Equal columns, but none narrower than its one-line name plus padding: when a scrollbar
          takes width, the longest name borrows from the shorter ones instead of overflowing. */}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(min-content, 1fr))", gap: 0.75 }}>
        {examples.map((ex) => (
          <ButtonBase
            key={ex.name}
            onClick={() => onRun(ex)}
            disabled={disabled}
            aria-label={`Run example trip: ${ex.name}, ${ex.detail}`}
            focusRipple
            sx={{
              display: "flex", flexDirection: "column", alignItems: "flex-start", justifyContent: "flex-start", textAlign: "left", gap: 0.25,
              height: "100%", px: 0.75, py: 0.75, borderRadius: 1.5, border: 1, borderColor: "grey.300", bgcolor: "background.paper",
              boxShadow: 1, transition: "background-color 160ms, border-color 160ms, box-shadow 160ms",
              "&:hover": { bgcolor: "action.hover", borderColor: "primary.main", boxShadow: 2 },
              "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
              "&.Mui-disabled": { opacity: 0.55 },
            }}
          >
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.4, width: "100%" }}>
              <SvgIcon sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }} aria-hidden>
                <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 14.5v-9l6 4.5-6 4.5z" />
              </SvgIcon>
              <Typography data-testid="example-name" sx={{ fontSize: 12, fontWeight: 650, lineHeight: 1.25, color: "text.primary", whiteSpace: "nowrap" }}>{ex.short}</Typography>
            </Box>
            <Typography sx={{ fontSize: 11.5, lineHeight: 1.3, color: "text.secondary" }}>{ex.detail}</Typography>
          </ButtonBase>
        ))}
      </Box>
    </Box>
  );
}
