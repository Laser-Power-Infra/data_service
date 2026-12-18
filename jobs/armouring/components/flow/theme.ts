import type { CSSProperties } from "react";

// Business Flow theme (baseline "Theme", from laserpowerinfra.com). Applied as CSS variables on the Business Flow
// wrapper only (app/flow/layout.tsx), so the Kharagpur and Dhulagori pages keep the app's own look.
//
// Brand red is an accent (header stripe, logo side), never a status. Red flags use --critical, a deeper red on its own
// tinted background, always with a word and an icon, so a flag never reads as branding and branding never as a flag.
export const BRAND = {
  red: "#E9232E",
  navy: "#1F2531",
  blue: "#303889",
  white: "#FFFFFF",
  logo: "/brand/lpi-mark.png", // square mark (user, 16-Dec-26); was the wide site logo
} as const;

export const flowThemeStyle = {
  "--brand-red": BRAND.red,
  "--navy": BRAND.navy,
  "--brand-blue": "var(--flow-brand)",
  // Links, active tabs, focus rings and headings use the brand blue inside Business Flow.
  // The values are in app/globals.css (light) and app/dark.css (dark).
  "--primary": "var(--flow-primary)",
  "--primary-fill": "var(--flow-primary-fill)",
  "--primary-tint": "var(--flow-primary-tint)",
  // Status colours: distinct from the brand red (darker, on a tint, with words and icons).
  "--critical": "var(--flow-critical)",
  "--critical-bg": "var(--flow-critical-bg)",
  "--warning": "var(--flow-warning)",
  "--warning-bg": "var(--flow-warning-bg)",
  "--good": "var(--flow-good)",
  "--good-bg": "var(--flow-good-bg)",
  fontFamily: "var(--font-manrope), Arial, Helvetica, sans-serif",
  background: "var(--flow-page)",
} as CSSProperties;
