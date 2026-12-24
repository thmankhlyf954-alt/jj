// Records a short sentence, small enough for a weak mobile line: ten seconds are about 20 KB as Opus
// (as WAV they were 430 KB and never arrived, 24 Dec 2026). WAV is kept for phones without Opus.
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

export type Sound = { samples: Float32Array; bytes: Uint8Array; type: string };
export type Recording = {
  stop: () => Promise<Sound>; cancel: () => void;
  /** How loud it is right now, 0 to 1. */
  level: () => number;
};
const SMALL = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"];

/** Throws the browser's own error when the microphone is refused or missing. */
export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const small = SMALL.find((t) => MediaRecorder.isTypeSupported?.(t));
  let meter: AudioContext | null = null, ear: AnalyserNode | null = null;
  const release = () => { stream.getTracks().forEach((t) => t.stop()); void meter?.close().catch(() => {}); meter = null; ear = null; };
  let rec: MediaRecorder;
  const chunks: Blob[] = [];
  try {
    rec = new MediaRecorder(stream, small ? { mimeType: small, audioBitsPerSecond: 16_000 } : undefined);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.start();
  } catch (e) { release(); throw e; }
  // The moving bars are a courtesy: without them the recording is just as good.
  try { meter = new AudioContext(); ear = meter.createAnalyser(); ear.fftSize = 512; meter.createMediaStreamSource(stream).connect(ear); } catch { ear = null; }
  const wave = new Float32Array(512);
  return {
    level: () => { if (!ear) return 0; ear.getFloatTimeDomainData(wave); let m = 0; for (const v of wave) m = Math.max(m, Math.abs(v)); return Math.min(1, m * 1.6); },
    cancel: () => { try { if (rec.state !== "inactive") rec.stop(); } catch { /* already stopped */ } release(); },
    stop: async () => {
      await new Promise<void>((done) => { if (rec.state === "inactive") { done(); return; } rec.onstop = () => done(); rec.stop(); });
      release();
      const blob = new Blob(chunks, { type: rec.mimeType });
      const none: Sound = { samples: new Float32Array(0), bytes: new Uint8Array(0), type: "audio/wav" };
      if (!blob.size) return none;
      const raw = await blob.arrayBuffer(), ctx = new AudioContext();
      try {
        const heard = await ctx.decodeAudioData(raw.slice(0));
        const length = Math.min(Math.ceil(heard.duration * RATE), (MAX_SECONDS + 2) * RATE);
        if (!length) return none;
        const off = new OfflineAudioContext(1, length, RATE);
        const src = off.createBufferSource();
        src.buffer = heard; src.connect(off.destination); src.start();
        const samples = (await off.startRendering()).getChannelData(0);
        return small ? { samples, bytes: new Uint8Array(raw), type: small.split(";")[0] } : { samples, bytes: encodeWav(samples), type: "audio/wav" };
      } finally { void ctx.close(); }
    },
  };
}
