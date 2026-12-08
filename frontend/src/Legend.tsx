import { Box, Paper, Typography } from "@mui/material";
import { LEVELS } from "./risk";

/** Risk key for the map. Every colour has its text label beside it. */
export default function Legend() {
  return (
    <Paper
      elevation={2}
      aria-label="Risk legend"
      sx={{
        alignSelf: "flex-start", px: { xs: 1, sm: 1.5 }, py: { xs: 0.5, sm: 1 }, maxWidth: { xs: "100%", sm: 260 },
        bgcolor: "rgba(255,255,255,0.95)", pointerEvents: "auto",
      }}
    >
      <Typography variant="caption" sx={{ fontWeight: 700, display: { xs: "none", sm: "block" }, mb: 0.5 }}>
        Risk when the truck arrives
      </Typography>
      <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexWrap: "wrap", columnGap: { xs: 1, sm: 1.5 }, rowGap: 0.4 }}>
        {LEVELS.map((l) => (
          <Box component="li" key={l.key} sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
            <Box sx={{ width: { xs: 12, sm: 18 }, height: 6, borderRadius: 3, bgcolor: l.color }} />
            <Typography variant="caption" sx={{ fontSize: { xs: 11, sm: 12 } }}>{l.label}</Typography>
          </Box>
        ))}
        <Box component="li" sx={{ display: { xs: "none", sm: "flex" }, alignItems: "center", gap: 0.6 }}>
          <Box sx={{ width: 18, height: 3, borderRadius: 2, bgcolor: "#3a7fc2", opacity: 0.85, outline: "1.5px solid #fff" }} />
          <Typography variant="caption">Thinner: other routes (tap to select)</Typography>
        </Box>
      </Box>
    </Paper>
  );
}
