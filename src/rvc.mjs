import { performance } from "node:perf_hooks";

export class RvcError extends Error {}

async function readJson(response, limit) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new RvcError(`VCClient が HTTP ${response.status} を返しました。対応版とポートを確認してください。`);
  }
  const body = await readBody(response, limit);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new RvcError("VCClient から JSON 応答を受け取れませんでした。");
  }
}

async function readBody(response, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new RvcError("VCClient の応答が長すぎます。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function checkRvcInfo(info) {
  if (info?.status !== "OK") throw new RvcError("VCClient の /info を確認できません。");
  if (info.inputSampleRate !== 48000 || info.outputSampleRate !== 48000) {
    throw new RvcError("VCClient の入出力を両方 48,000 Hz に設定してください。");
  }
  if (info.passThrough !== false || info.recordIO !== 0) {
    throw new RvcError("VCClient のパススルーと録音をオフにしてください。");
  }
  if (![false, 0, undefined].includes(info.serverAudioStated)) {
    throw new RvcError("VCClient の Server Audio を停止してください。");
  }
  const slot = info.modelSlots?.[info.modelSlotIndex];
  if (slot?.voiceChangerType !== "RVC") {
    throw new RvcError("VCClient の RVC モデルを選択してください。");
  }
  return { model: `legacy:${info.modelSlotIndex}:${slot.modelFile ?? ""}`, chunkMs: null };
}

function checkModern(info, config) {
  const vc = info?.voice_changer_information;
  if (vc?.input_sample_rate !== 48000 || vc.output_sample_rate !== 48000 ||
      config?.input_sample_rate !== 48000 || config.output_sample_rate !== 48000) {
    throw new RvcError("VCClient の入出力を両方 48,000 Hz に設定してください。");
  }
  if (config.pass_through !== false || config.recording_started !== false || vc.recording_start_flag !== false) {
    throw new RvcError("VCClient のパススルーと録音をオフにしてください。");
  }
  if (info.local_voice_changer_interface_active !== false ||
      config.voice_changer_input_mode !== "client" || config.sio_broadcast !== false) {
    throw new RvcError("VCClient を Client Audio にし、Server Audio と音声ブロードキャストをオフにしてください。");
  }
  if (vc.voice_changer_type !== "RVC" || vc.slot_index !== config.current_slot_index) {
    throw new RvcError("VCClient の RVC モデルを選択してください。");
  }
  const chunkMs = Math.round(vc.chunk_sec * 1000);
  if (!Number.isInteger(chunkMs) || chunkMs < 60 || chunkMs > 1000 || chunkMs % 20 !== 0) {
    throw new RvcError("このRVCモデルの処理単位はBotの対応範囲外です。別のモデルを選択してください。");
  }
  return { model: `modern:${vc.slot_index}:${vc.pipeline_info?.slot_info?.model_file ?? ""}`, chunkMs };
}

export class RvcClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.timestamp = Date.now();
    this.completedConversions = 0;
  }

  async check() {
    try {
      const get = (path) => fetch(new URL(path, this.baseUrl), {
        redirect: "error", signal: AbortSignal.timeout(3000),
      });
      if (this.api !== "modern") {
        const response = await get("/info");
        if (response.status !== 404) {
          const settings = checkRvcInfo(await readJson(response, 2_000_000));
          this.api = "legacy";
          return settings;
        }
        await response.body?.cancel();
      }
      const [info, config] = await Promise.all([
        get("/api/voice-changer-manager/information").then((response) => readJson(response, 128_000)),
        get("/api/configuration-manager/configuration").then((response) => readJson(response, 64_000)),
      ]);
      const settings = checkModern(info, config);
      this.api = "modern";
      return settings;
    } catch (error) {
      if (error instanceof RvcError) throw error;
      throw new RvcError("PC上のVCClientに接続できません。起動状態とRVC_URLのポートを確認してください。");
    }
  }

  async convert(input, signal) {
    if (this.inFlight) throw new Error("直前の変換がまだ終わっていません。");
    this.inFlight = true;
    try {
      const result = await (this.api === "modern" ? this.requestModern(input, signal) : this.request(input, signal));
      this.completedConversions++;
      return result;
    } finally {
      this.inFlight = false;
    }
  }

  async request(input, signal) {
    const timestamp = ++this.timestamp;
    const started = performance.now();
    const timeout = AbortSignal.timeout(1500);
    const response = await fetch(new URL("/test", this.baseUrl), {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ timestamp, buffer: input.toString("base64") }),
    });
    const result = await readJson(response, 65536);
    const value = result?.changedVoiceBase64;
    if (result?.timestamp !== timestamp || typeof value !== "string" ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      throw new Error("VCClient が音声変換に失敗しました。");
    }
    const pcm = Buffer.from(value, "base64");
    if (pcm.length !== input.length) throw new Error("VCClient が異なる長さの音声を返しました。");
    // Raw passthrough is never relayed, even if changed in VCClient while live.
    return { pcm: pcm.equals(input) ? null : pcm, ms: performance.now() - started };
  }

  async requestModern(input, signal) {
    const started = performance.now();
    const timestamp = String(++this.timestamp);
    const waveform = Buffer.alloc(input.length * 2);
    for (let offset = 0; offset < input.length; offset += 2) {
      waveform.writeFloatLE(input.readInt16LE(offset) / 32768, offset * 2);
    }
    const body = new FormData();
    body.set("waveform", new Blob([waveform]), "chunk.bin");
    const timeout = AbortSignal.timeout(this.completedConversions < 3 ? 10000 : 1500);
    const response = await fetch(new URL("/api/voice-changer/convert_chunk", this.baseUrl), {
      method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "x-timestamp": timestamp }, body,
    });
    if (!response.ok || !response.body || response.headers.get("x-timestamp") !== timestamp ||
        response.headers.get("content-type")?.split(";")[0] !== "application/octet-stream") {
      await response.body?.cancel();
      throw new RvcError("VCClient が正しい音声変換結果を返しませんでした。");
    }
    const output = await readBody(response, waveform.length);
    if (output.length !== waveform.length) {
      throw new RvcError("VCClient が異なる長さの音声を返しました。");
    }
    const pcm = Buffer.alloc(input.length);
    for (let offset = 0; offset < pcm.length; offset += 2) {
      const sample = output.readFloatLE(offset * 2);
      if (!Number.isFinite(sample)) throw new RvcError("VCClient の変換結果に不正な音声値があります。");
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), offset);
    }
    return { pcm: pcm.equals(input) ? null : pcm, ms: performance.now() - started };
  }
}
