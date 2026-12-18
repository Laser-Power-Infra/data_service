// Read aloud of selected text (browser speech, no key, no cost). Pure helpers.

/** Speech language from the script of the text: Devanagari → Hindi, Bengali → Bengali, else Indian English. */
export function speechLang(text: string) {
  if (/[ऀ-ॿ]/.test(text)) return "hi-IN";
  if (/[ঀ-৿]/.test(text)) return "bn-IN";
  return "en-IN";
}

const MAX_CHUNK = 200;

/** Splits text into sentence-sized pieces: Chrome stops one long utterance after about 15 seconds. */
export function chunks(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.replace(/\s+/g, " ").trim().split(/(?<=[.!?।;])\s+/)) {
    let rest = sentence;
    while (rest.length > MAX_CHUNK) {
      const cut = rest.lastIndexOf(" ", MAX_CHUNK);
      const at = cut > 0 ? cut : MAX_CHUNK;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}
