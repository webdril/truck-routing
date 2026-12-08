import { Box, SvgIcon, Typography } from "@mui/material";

/** A route between two stops: the same mark as the favicon. */
export function RouteMark({ size = 26 }: { size?: number }) {
  return (
    <SvgIcon viewBox="0 0 32 32" sx={{ fontSize: size }} aria-hidden>
      <rect width="32" height="32" rx="7" fill="rgba(255,255,255,0.1)" />
      <path d="M9.5 23.5c0-5 4-6 6.5-7.5s6.5-2.5 6.5-7.5" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="9.5" cy="23.5" r="3.2" fill="#fff" />
      <circle cx="22.5" cy="8.5" r="3.2" fill="#3fbf85" />
    </SvgIcon>
  );
}

export const HEADER_HEIGHT = { xs: 44, md: 48 };

export default function Header() {
  return (
    <Box
      component="header"
      sx={{
        flex: "0 0 auto", height: HEADER_HEIGHT, px: { xs: 1.5, md: 2.5 }, display: "flex", alignItems: "center", gap: 1.25,
        bgcolor: "primary.main", color: "primary.contrastText", borderBottom: 1, borderColor: "primary.dark",
      }}
    >
      <RouteMark />
      <Typography variant="h1" sx={{ color: "inherit" }}>Weather-Aware Truck Routing</Typography>
    </Box>
  );
}
