// Pure request checks of the sama-ai-brain Edge Function (no Deno APIs), so they are tested with
// node --test in CI (tests/ai_brain.test.ts). The function itself stays a thin wrapper.

export const MODES = ["command", "ocr", "cfo", "notebook", "speak"] as const;
export type Mode = (typeof MODES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The access token of "Authorization: Bearer <token>", or "" when missing or malformed. */
export function bearerToken(header: string | null | undefined): string {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m?.[1] ?? "";
}

/** org_id must be a UUID and mode one of MODES; anything else is refused before any call. */
export function parseRequest(body: unknown): { orgId: string; mode: Mode } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const orgId = typeof b.org_id === "string" ? b.org_id.trim() : "";
  const mode = typeof b.mode === "string" ? b.mode.trim() : "";
  if (!UUID.test(orgId) || !(MODES as readonly string[]).includes(mode)) return null;
  return { orgId, mode: mode as Mode };
}

/** The quota RPC must answer an object with allowed === true; anything else stops the request. */
export function quotaAllowed(data: unknown): data is Record<string, unknown> {
  return !!data && typeof data === "object" && !Array.isArray(data) && (data as Record<string, unknown>).allowed === true;
}

/** Strips a ```json fence around a model answer. */
export function cleanJson(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
}

/** The visible text of a Gemini answer (thought parts excluded); "" when there is none. */
export function geminiText(data: unknown): string {
  const parts = ((data as { candidates?: Array<{ content?: { parts?: unknown } }> } | null)?.candidates?.[0]?.content?.parts ?? []) as unknown;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p): p is { text: string; thought?: boolean } => !!p && typeof p === "object" && !(p as { thought?: boolean }).thought && typeof (p as { text?: unknown }).text === "string")
    .map((p) => p.text)
    .join("")
    .trim();
}

export const MAX_TEXT = 2000;
export const MAX_IMAGE_B64 = 5_500_000; // ~4 MB image
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_AUDIO_B64 = 1_800_000; // ~40 seconds of 16 kHz mono WAV
export const AUDIO_TYPES = ["audio/wav"] as const;

/** The quota (0030) counts pictures and commands: a debt-book page is a picture, a spoken sale a command. */
export function quotaMode(mode: Mode): "command" | "ocr" | "cfo" {
  return mode === "notebook" ? "ocr" : mode === "speak" ? "command" : mode;
}

const isBase64 = (s: string) => /^[A-Za-z0-9+/=\s]+$/.test(s.slice(0, 2000));

/**
 * The mode's input, checked before any quota is used: command → text, cfo → question,
 * ocr and notebook → image, speak → audio (allowed type, size). Returns an error message or the cleaned input.
 */
export function modeInput(mode: Mode, body: Record<string, unknown>):
  { ok: true; text?: string; image?: { data: string; mimeType: string }; audio?: { data: string; mimeType: string } } | { ok: false; error: string } {
  if (mode === "speak") {
    const data = typeof body.audio_base64 === "string" ? body.audio_base64.trim() : "";
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.trim().toLowerCase() : "audio/wav";
    if (!data) return { ok: false, error: "Empty audio" };
    if (data.length > MAX_AUDIO_B64) return { ok: false, error: "Recording too long (max 40 seconds)" };
    if (!isBase64(data)) return { ok: false, error: "Audio must be base64" };
    if (!(AUDIO_TYPES as readonly string[]).includes(mimeType)) return { ok: false, error: "Unsupported audio type" };
    return { ok: true, audio: { data, mimeType } };
  }
  if (mode === "ocr" || mode === "notebook") {
    const data = typeof body.image_base64 === "string" ? body.image_base64.trim() : "";
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.trim().toLowerCase() : "image/jpeg";
    if (!data) return { ok: false, error: "Empty image" };
    if (data.length > MAX_IMAGE_B64) return { ok: false, error: "Image too large (max 4MB)" };
    if (!isBase64(data)) return { ok: false, error: "Image must be base64" };
    if (!(IMAGE_TYPES as readonly string[]).includes(mimeType)) return { ok: false, error: "Unsupported image type" };
    return { ok: true, image: { data, mimeType } };
  }
  const raw = mode === "command" ? body.text : body.question;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, error: mode === "command" ? "Empty command text" : "Empty question" };
  if (text.length > MAX_TEXT) return { ok: false, error: `Text too long (max ${MAX_TEXT} characters)` };
  return { ok: true, text };
}
