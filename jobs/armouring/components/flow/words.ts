// Status words and their badge tones. Status is always a word; the tone only supports it.

export const PROFIT_TONES = {
  "Enough profit": "good",
  "Below threshold": "warning",
  Loss: "critical",
  // Cost coverage too low to call it profit: never shown as profit.
  "Cost incomplete": "neutral",
  "Threshold not set – MD to give": "neutral",
  "No revenue": "neutral",
} as const;
export const PROFIT_ORDER = Object.keys(PROFIT_TONES);

export const CLOCK_TONES = { "On time": "good", Late: "critical", "No limit set – MD to give": "neutral", Lost: "neutral", "Closed in ERP": "neutral", "Not participated": "neutral" } as const;

export const ESCALATION_TONES = { "On time": "good", Owner: "warning", Backup: "warning", HOD: "critical", MD: "critical", "No limit set – MD to give": "neutral" } as const;

export const MD_TO_GIVE = "MD to give";
