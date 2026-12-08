import type { LevelKey } from "./api";

/**
 * Risk colours: a blue for Low, then amber, orange, red and near-black purple, so lightness
 * falls as risk rises and the order survives red-green colour blindness and greyscale.
 * Every place a colour appears also carries the level's text label.
 */
export const LEVELS: { key: LevelKey; label: string; color: string; text: string }[] = [
  { key: "low", label: "Low", color: "#3a7fc2", text: "#ffffff" },
  { key: "moderate", label: "Moderate", color: "#e3a600", text: "#1d1d1d" },
  { key: "high", label: "High", color: "#ee6b1c", text: "#1d1d1d" },
  { key: "severe", label: "Severe", color: "#c92a2a", text: "#ffffff" },
  { key: "noTravel", label: "No Travel", color: "#3b1658", text: "#ffffff" },
];
