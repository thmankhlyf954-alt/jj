// Records a short sentence and hands it over as 16 kHz mono WAV, the same on every phone.
export const MAX_SECONDS = 30;
const RATE = 16_000;

/** 16-bit mono WAV of the samples (-1 to 1). */
export function encodeWav(samples: Float32Array, rate = RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  put(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, Math.round(s * 32767), true); }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Loud enough to hold speech: a closed microphone records near silence. */
export function hasSound(samples: Float32Array): boolean {
  let loud = 0;
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.02) loud++;
  return loud > RATE / 20;
}

export type Recording = { stop: () => Promise<Float32Array>; cancel: () => void };

/** Throws the browser's own error when the microphone is refused or missing. */
export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  let rec: MediaRecorder;
  const chunks: Blob[] = [];
  try {
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.start();
  } catch (e) { release(); throw e; }
  return {
    cancel: () => { try { if (rec.state !== "inactive") rec.stop(); } catch { /* already stopped */ } release(); },
    stop: async () => {
      await new Promise<void>((done) => { if (rec.state === "inactive") { done(); return; } rec.onstop = () => done(); rec.stop(); });
      release();
      const blob = new Blob(chunks, { type: rec.mimeType });
      if (!blob.size) return new Float32Array(0);
      const ctx = new AudioContext();
      try {
        const heard = await ctx.decodeAudioData(await blob.arrayBuffer());
        const length = Math.min(Math.ceil(heard.duration * RATE), (MAX_SECONDS + 2) * RATE);
        if (!length) return new Float32Array(0);
        const off = new OfflineAudioContext(1, length, RATE);
        const src = off.createBufferSource();
        src.buffer = heard; src.connect(off.destination); src.start();
        return (await off.startRendering()).getChannelData(0);
      } finally { void ctx.close(); }
    },
  };
}
