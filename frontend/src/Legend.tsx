import { Box, Paper, Typography } from "@mui/material";
import { LEVELS } from "./risk";

/** Risk key for the map, on one line so it takes little height. Every colour has its text label. */
export default function Legend() {
  return (
    <Paper
      elevation={2}
      aria-label="Risk legend"
      sx={{ alignSelf: "flex-start", px: { xs: 1, sm: 1.25 }, py: 0.5, maxWidth: "100%", bgcolor: "rgba(255,255,255,0.95)", pointerEvents: "auto" }}
    >
      <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: { xs: 1, sm: 1.25 }, rowGap: 0.25 }}>
        <Box component="li" sx={{ display: { xs: "none", sm: "block" } }}>
          <Typography variant="caption" sx={{ fontWeight: 700 }}>Risk when the truck arrives</Typography>
        </Box>
        {LEVELS.map((l) => (
          <Box component="li" key={l.key} sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <Box sx={{ width: { xs: 12, sm: 16 }, height: 6, borderRadius: 3, bgcolor: l.color }} />
            <Typography variant="caption" sx={{ fontSize: { xs: 11, sm: 12 } }}>{l.label}</Typography>
          </Box>
        ))}
        <Box component="li" sx={{ display: { xs: "none", lg: "flex" }, alignItems: "center", gap: 0.5 }}>
          <Box sx={{ width: 16, height: 3, borderRadius: 2, bgcolor: LEVELS[0].color, opacity: 0.85 }} />
          <Typography variant="caption">Thinner: other routes</Typography>
        </Box>
      </Box>
    </Paper>
  );
}
