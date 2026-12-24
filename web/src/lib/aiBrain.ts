import { supabase } from "@/lib/supabase";

export type AiQuota = { allowed: boolean; used: number; limit: number; remaining: number };

export type AiCommandResult = {
  action: "expense" | "debt_in" | "debt_collect" | "quick_sale" | "add_product" | "question";
  amount?: string;
  currency?: string;
  party_name?: string;
  contact_id?: string;
  product_name?: string;
  product_id?: string;
  qty?: string;
  payment_mode?: "cash" | "credit" | "partial";
  paid_amount?: string;
  memo?: string;
  summary_ar: string;
  reply_ar: string;
};

export type AiOcrResult = {
  doc_kind: "expense" | "purchase" | "sales";
  party_name?: string;
  issue_date?: string;
  currency: string;
  total_amount: string;
  summary_ar: string;
  confidence: "high" | "medium" | "low";
  items?: Array<{ name: string; qty: string; unit_price: string }>;
};

async function callBrain<T>(payload: Record<string, unknown>, limits: { signal?: AbortSignal; timeout?: number } = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("sama-ai-brain", { body: payload, ...limits });
  if (error) {
    let detail = error.message;
    try {
      const res = (error as { context?: Response }).context;
      if (res && typeof res.json === "function") {
        const body = await res.json().catch(() => null);
        if (body?.error) detail = String(body.error);
      }
    } catch {}
    throw new Error(detail);
  }
  if (data?.error) throw new Error(String(data.error));
  return data as T;
}

export const invokeAiCommand = (orgId: string, text: string) =>
  callBrain<{ ok: true; model: string; quota: AiQuota; result: AiCommandResult }>({
    org_id: orgId, mode: "command", text,
  });

export const invokeAiOcr = (orgId: string, imageBase64: string, mimeType: string) =>
  callBrain<{ ok: true; model: string; quota: AiQuota; result: AiOcrResult }>({
    org_id: orgId, mode: "ocr", image_base64: imageBase64, mime_type: mimeType,
  });

/** Two readings of the same recording. The app compares them (lib/two-readings.ts). */
type Reads = { ok: true; quota: AiQuota; reads: unknown[] };
/** A weak line loses requests: sent again by itself, quietly. Nothing is recorded by it, so a repeat is harmless. */
export async function invokeSpeak(orgId: string, audioBase64: string, mimeType: string, signal: AbortSignal): Promise<Reads> {
  for (let n = 1; ; n++) {
    try { return await callBrain<Reads>({ org_id: orgId, mode: "speak", audio_base64: audioBase64, mime_type: mimeType }, { signal, timeout: 35_000 }); }
    catch (e) {
      if (signal.aborted || n === 3 || !/failed to send|fetch|network|timeout|abort|busy|too long; try/i.test(e instanceof Error ? e.message : String(e))) throw e;
      await new Promise((r) => setTimeout(r, n * 1000));
      if (signal.aborted) throw e;
    }
  }
}

export const invokeAiCfo = (orgId: string, question: string) =>
  callBrain<{ ok: true; model: string; quota: AiQuota; reply: string }>({
    org_id: orgId, mode: "cfo", question,
  });

/** True/false once known; null when it cannot be read (offline, or a database before 0076). */
export async function getAiConsent(orgId: string): Promise<boolean | null> {
  const { data, error } = await supabase.from("ai_consents").select("org_id").eq("org_id", orgId).maybeSingle();
  if (error) return null;
  return !!data;
}

/** Owner only (the server checks): allow or stop sending shop data to the AI provider. */
export async function setAiConsent(orgId: string, on: boolean): Promise<void> {
  const { error } = await supabase.rpc("set_ai_consent", { p_org: orgId, p_on: on });
  if (error) throw new Error(error.message);
}

export const isConsentError = (e: unknown) => /consent/i.test(e instanceof Error ? e.message : String(e));
