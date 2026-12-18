// Cost of one AI answer, for the monthly cap. Pure.
/** Claude Sonnet 5.5 list prices, USD per million tokens (cache write = 1.25x input). */
const PRICE = { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 };

export type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };

// shortcut: priced at Sonnet 5.5 rates even when a refusal fallback answered on another model; fine for a monthly cap.
export const costOf = (u: Usage) =>
  (u.input_tokens * PRICE.input + u.output_tokens * PRICE.output + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead) / 1_000_000;
