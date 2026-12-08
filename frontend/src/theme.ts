import { alpha, createTheme } from "@mui/material";

/**
 * One theme for the whole app: deep navy for structure and actions, one green accent for the
 * recommendation, neutral greys for everything else. Risk colours live in levels.ts and are
 * deliberately separate, so nothing here competes with them.
 */
export const NAVY = "#15304d";
export const NAVY_DARK = "#0e2238";
export const ACCENT = "#1d7a50"; // white text on it is 5.3:1
export const ACCENT_DARK = "#145c3b";

const GREY = {
  50: "#f7f8fa", 100: "#f0f2f5", 200: "#e3e7ec", 300: "#cfd5dd", 400: "#a7b0bc",
  500: "#7c8694", 600: "#5b6675", 700: "#434c58", 800: "#2b323c", 900: "#1b2430",
};

const FONT = '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// Soft, low shadows: a raised card is a hint, not a float.
const shadow = (y: number, blur: number, a: number) => `0 ${y}px ${blur}px rgba(16, 32, 52, ${a})`;
const SHADOWS = [
  "none",
  `${shadow(1, 2, 0.06)}, ${shadow(1, 3, 0.05)}`,
  `${shadow(1, 3, 0.08)}, ${shadow(2, 6, 0.06)}`,
  `${shadow(2, 4, 0.08)}, ${shadow(4, 12, 0.08)}`,
  `${shadow(3, 6, 0.1)}, ${shadow(8, 20, 0.1)}`,
];

export const theme = createTheme({
  palette: {
    primary: { main: NAVY, dark: NAVY_DARK, light: "#2d4f74", contrastText: "#ffffff" },
    secondary: { main: ACCENT, dark: ACCENT_DARK, light: "#e9f4ee", contrastText: "#ffffff" },
    grey: GREY,
    background: { default: GREY[100], paper: "#ffffff" },
    // "Disabled" text is used for zero miles, so it must still read at 4.5:1 on white (this is 4.7:1).
    text: { primary: GREY[900], secondary: GREY[600], disabled: "#6b7584" },
    divider: GREY[200],
    action: { hover: alpha(NAVY, 0.05), selected: alpha(NAVY, 0.09), focus: alpha(NAVY, 0.14) },
  },
  shape: { borderRadius: 8 },
  spacing: 8,
  shadows: [...SHADOWS, ...Array(25 - SHADOWS.length).fill(SHADOWS[SHADOWS.length - 1])] as never,
  typography: {
    fontFamily: FONT,
    fontSize: 14,
    h1: { fontSize: 16, fontWeight: 650, letterSpacing: "-0.005em", lineHeight: 1.25 },
    h2: { fontSize: 13, fontWeight: 650, lineHeight: 1.3, color: GREY[800] },
    subtitle1: { fontSize: 16, fontWeight: 650, lineHeight: 1.3 },
    subtitle2: { fontSize: 14, fontWeight: 600, lineHeight: 1.35 },
    body1: { fontSize: 14, lineHeight: 1.5 },
    body2: { fontSize: 13.5, lineHeight: 1.45 },
    caption: { fontSize: 12, lineHeight: 1.4 },
    overline: { fontSize: 11, fontWeight: 650, letterSpacing: "0.06em", lineHeight: 1.4 },
    button: { textTransform: "none", fontWeight: 600, letterSpacing: 0 },
  },
  transitions: { duration: { shortest: 120, shorter: 160, short: 200, standard: 220 } },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { WebkitFontSmoothing: "antialiased", MozOsxFontSmoothing: "grayscale" },
        "*:focus-visible": { outlineColor: NAVY },
        // Respect the reader's motion setting everywhere, including MUI's own transitions.
        "@media (prefers-reduced-motion: reduce)": {
          "*, *::before, *::after": {
            animationDuration: "0.01ms !important",
            animationIterationCount: "1 !important",
            transitionDuration: "0.01ms !important",
            scrollBehavior: "auto !important",
          },
        },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: { outlined: { borderColor: GREY[200] } },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { borderRadius: 8, transition: "background-color 160ms, border-color 160ms, color 160ms, box-shadow 160ms" },
        sizeSmall: { minHeight: 32, paddingInline: 12 },
        sizeMedium: { minHeight: 40 },
        sizeLarge: { minHeight: 44, fontSize: 15 },
        outlined: { borderColor: GREY[300], "&:hover": { borderColor: NAVY, backgroundColor: alpha(NAVY, 0.04) } },
        contained: {
          "&:hover": { backgroundColor: NAVY_DARK },
          "&.Mui-disabled": { backgroundColor: GREY[300], color: GREY[700] },
        },
      },
    },
    MuiTextField: { defaultProps: { size: "small", fullWidth: true, slotProps: { inputLabel: { shrink: true } } } },
    MuiAutocomplete: { defaultProps: { size: "small" } },
    MuiInputLabel: { styleOverrides: { root: { color: GREY[700], fontWeight: 500, "&.Mui-focused": { color: NAVY } } } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          backgroundColor: "#ffffff",
          transition: "box-shadow 160ms",
          "& .MuiOutlinedInput-notchedOutline": { borderColor: GREY[300], transition: "border-color 160ms" },
          "&:hover:not(.Mui-disabled):not(.Mui-error) .MuiOutlinedInput-notchedOutline": { borderColor: GREY[500] },
          "&.Mui-focused": { boxShadow: `0 0 0 3px ${alpha(NAVY, 0.12)}` },
          "&.Mui-focused.Mui-error": { boxShadow: "0 0 0 3px rgba(211, 47, 47, 0.12)" },
          "&.Mui-disabled": { backgroundColor: GREY[100] },
        },
        // Every field is 40 px tall, the same as the interval buttons beside them.
        sizeSmall: { minHeight: 40 },
      },
    },
    MuiFormHelperText: { styleOverrides: { root: { marginInline: 2, marginTop: 4, fontSize: 12, lineHeight: 1.4 } } },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          height: 40, fontWeight: 600, color: GREY[700], borderColor: GREY[300], backgroundColor: "#ffffff",
          transition: "background-color 160ms, color 160ms",
          "&:hover": { backgroundColor: alpha(NAVY, 0.05) },
          "&.Mui-selected": { backgroundColor: alpha(NAVY, 0.1), color: NAVY, "&:hover": { backgroundColor: alpha(NAVY, 0.14) } },
        },
      },
    },
    MuiChip: { styleOverrides: { root: { fontWeight: 600, borderRadius: 6 }, sizeSmall: { height: 22, fontSize: 12 } } },
    MuiAlert: { styleOverrides: { root: { borderRadius: 8, fontSize: 13.5 } } },
    MuiLink: { defaultProps: { underline: "hover" }, styleOverrides: { root: { color: NAVY, fontWeight: 500 } } },
    MuiSkeleton: { defaultProps: { animation: "wave" }, styleOverrides: { root: { backgroundColor: GREY[200] } } },
    MuiAccordion: {
      defaultProps: { disableGutters: true, elevation: 0, square: false },
      styleOverrides: { root: { border: `1px solid ${GREY[200]}`, borderRadius: 8, backgroundColor: GREY[50], "&::before": { display: "none" } } },
    },
    MuiAccordionSummary: {
      styleOverrides: {
        root: { minHeight: 40, paddingInline: 12, borderRadius: 8, "&.Mui-focusVisible": { backgroundColor: alpha(NAVY, 0.06) } },
        content: { margin: "8px 0" },
      },
    },
    MuiAccordionDetails: { styleOverrides: { root: { padding: "0 12px 12px" } } },
  },
});
