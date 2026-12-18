// Keyword matcher of the in-app assistant (guided mode, no AI). Pure: the route passes the questions the user's role may
// ask and the machine names, and gets back which question was asked and what it is about. Typed and spoken text use it
// alike; spoken Hindi arrives in Devanagari, so every key list mixes English, Hinglish and Hindi.

export type Role = "admin" | "planner" | "operator" | "inspection" | "plant" | "viewer";
export type Need = "machine" | "order" | "rule";
export type QuestionDef = { id: string; label: string; roles: Role[] | "all"; needs?: Need; keys: string[] };

const DEVANAGARI_DIGIT = 0x0966;
const BENGALI_DIGIT = 0x09e6;

/** Lower case, Devanagari and Bengali digits to 0-9, punctuation to spaces, single spaces. */
export function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - DEVANAGARI_DIGIT))
    .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - BENGALI_DIGIT))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

/** Machine words as Hindi speech comes back from transcription, to the names the cards use. */
const HINDI_MACHINE: [RegExp, string][] = [
  [/एक्सट्रूडर|एक्स्ट्रूडर|extrudar/g, "extruder"],
  [/लेइंग|लेयिंग|लेईंग/g, "laying"],
  [/आर्मरिंग|आर्मोरिंग|armoring/g, "armouring"],
  [/स्किप/g, "skip"],
  [/सियोप्लास|सायोप्लास|सिओप्लास/g, "sioplas"],
  [/बंचर/g, "buncher"],
  [/बॉयलर|बोइलर/g, "boiler"],
];

/** A name compared without spaces, hyphens or brackets: "MS-14" = "ms 14" = "ms14". */
const squash = (s: string) => normalize(s).replace(/ /g, "");

/** The machine named in the text, from `machines` (c5_machine names); the longest name wins ("Skip (12+7)-1" over "Skip 7"). */
export function findMachine(text: string, machines: string[]): string | null {
  let t = normalize(text);
  for (const [re, en] of HINDI_MACHINE) t = t.replace(re, en);
  const flat = t.replace(/ /g, "");
  const hit = [...machines].sort((a, b) => squash(b).length - squash(a).length).find((m) => {
    const name = squash(m);
    const at = flat.indexOf(name);
    // "extruder5" must not match inside "extruder52".
    return at >= 0 && !/\d/.test(flat[at + name.length] ?? "");
  });
  return hit ?? null;
}

/** A production order number such as P726Y-00267, upper case. */
export const findOrder = (text: string) => /\bP\d{3}[A-Z]-\d{5}\b/i.exec(text)?.[0].toUpperCase() ?? null;

/** A rule number such as KGP-M-01 or CR-E-24, upper case. */
export const findRuleCode = (text: string) => /\b(?:KGP|CR)-[A-Z]-\d{2}\b/i.exec(text)?.[0].toUpperCase() ?? null;

export const canAsk = (q: QuestionDef, role: Role) => q.roles === "all" || q.roles.includes(role);

/**
 * The question asked, out of `questions` (already cut to the user's role): the one with the most keys found in the
 * text, the first on a tie. A rule number alone means the rule question. null = nothing matched.
 */
export function matchQuestion(text: string, questions: QuestionDef[]): QuestionDef | null {
  const t = ` ${normalize(text)} `;
  let best: QuestionDef | null = null;
  let bestScore = 0;
  for (const q of questions) {
    const score = q.keys.filter((k) => t.includes(` ${normalize(k)} `) || (k.length > 4 && t.includes(normalize(k)))).length;
    if (score > bestScore) [best, bestScore] = [q, score];
  }
  if (!best && findRuleCode(text)) best = questions.find((q) => q.needs === "rule") ?? null;
  return best;
}
