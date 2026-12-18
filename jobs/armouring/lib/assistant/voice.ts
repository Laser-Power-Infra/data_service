// Speech to text for the assistant: OpenAI gpt-4o-mini-transcribe. Transcription only; the text then goes to the same
// keyword matcher as typed text. Audio is sent to OpenAI and not stored here.

export const TRANSCRIBE_URL = "https://api.openai.com/v1/audio/transcriptions";
export const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
export const MAX_AUDIO_BYTES = 2_000_000; // ~30 s of browser opus is well under this; OpenAI's own limit is 25 MB
// shortcut: fixed daily cap per user; make it a setting once real usage and the price are known.
export const VOICE_PER_DAY = 100;
export const LANGS = ["en", "hi", "bn"] as const;

/** Browser recorder types OpenAI accepts, and the file extension it reads the format from. */
const EXT: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/ogg": "ogg" };

export class VoiceError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The file extension of an accepted recording, or why it is refused. */
export function checkAudio(file: { size: number; type: string }): string {
  const ext = EXT[file.type.split(";")[0].trim()];
  if (!ext) throw new VoiceError(`Recording type ${file.type || "unknown"} is not supported.`, 415);
  if (!file.size) throw new VoiceError("The recording is empty.", 400);
  if (file.size > MAX_AUDIO_BYTES) throw new VoiceError("The recording is too long. Keep it under 30 seconds.", 413);
  return ext;
}

/** Plant words for the model's prompt, so machine names and terms come back in English letters as the cards spell them. */
export const vocabulary = (machines: string[]) =>
  `Kharagpur cable plant. Machines: ${machines.join(", ")}. Words: lot, order, drum, flange, armour, sheath, conductor, insulation, feed, card, Club & Run, MD, km.`;

/** The words as OpenAI writes them (stream=true): yields each piece of text as it comes, so the composer fills while
 *  the user watches. Throws VoiceError before the first piece if OpenAI refuses. */
export async function* transcribe(file: Blob, ext: string, opts: { lang?: string; prompt: string; key: string }, f: typeof fetch = fetch): AsyncGenerator<string> {
  const form = new FormData();
  form.append("file", file, `voice.${ext}`);
  form.append("model", TRANSCRIBE_MODEL);
  form.append("stream", "true");
  form.append("prompt", opts.prompt);
  if (opts.lang && (LANGS as readonly string[]).includes(opts.lang)) form.append("language", opts.lang);
  const res = await f(TRANSCRIBE_URL, { method: "POST", headers: { Authorization: `Bearer ${opts.key}` }, body: form });
  if (!res.ok || !res.body) {
    console.error("openai transcribe failed", res.status, await res.text().catch(() => ""));
    throw new VoiceError("Could not read the recording now. Try again or type the question.", 502);
  }
  // Server-sent events: "data: {json}" lines, events split by a blank line.
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    const events = buf.split("\n\n");
    buf = done ? "" : (events.pop() ?? "");
    for (const ev of events) {
      for (const line of ev.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        const e = JSON.parse(data) as { type: string; delta?: string };
        if (e.type === "transcript.text.delta" && e.delta) yield e.delta;
      }
    }
    if (done) return;
  }
}
