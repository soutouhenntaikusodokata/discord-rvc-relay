import { parseWav, toMono, toStereo } from "./audio.mjs";

export class SpeechError extends Error {}
export function speechText(text) {
  return text.replace(/```[\s\S]*?```/g, " コード省略 ")
    .replace(/https?:\/\/\S+/g, " URL省略 ")
    .replace(/<@!?\d+>|<@&\d+>|<#\d+>|@everyone|@here/g, " メンション ")
    .replace(/<a?:([a-zA-Z0-9_]+):\d+>/g, "$1")
    .replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

async function responseBytes(response, limit) {
  if (!response.ok || !response.body) throw new SpeechError("VOICEVOXから正常な応答がありません。");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) {
      await response.body.cancel().catch(() => {});
      throw new SpeechError("読み上げ音声が長すぎます。短い文章で試してください。");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export class SpeechService {
  constructor(config, converter) {
    this.config = config;
    this.converter = converter;
    this.tail = Promise.resolve();
    this.queued = 0;
  }
  render(text, mode, signal) {
    if (this.queued >= 8) throw new SpeechError("読み上げが混み合っています。少し待ってください。");
    this.queued++;
    const job = this.tail.catch(() => {}).then(() => this.synthesize(speechText(text), mode, signal));
    this.tail = job;
    return job.finally(() => { this.queued--; });
  }
  async synthesize(text, mode, signal) {
    signal.throwIfAborted();
    if (!text) throw new SpeechError("読み上げる文章がありません。");
    const lease = mode === "rvc" ? this.converter.acquire("tts") : null;
    try {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const url = new URL("/audio_query", this.config.ttsUrl);
      url.search = new URLSearchParams({ text, speaker: this.config.ttsSpeaker });
      const queryResponse = await fetch(url, { method: "POST", signal: timeout, redirect: "error" });
      const query = JSON.parse((await responseBytes(queryResponse, 256000)).toString("utf8"));
      query.outputSamplingRate = 48000;
      query.outputStereo = false;
      const synthesis = new URL("/synthesis", this.config.ttsUrl);
      synthesis.search = new URLSearchParams({ speaker: this.config.ttsSpeaker });
      const response = await fetch(synthesis, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(query), signal: timeout, redirect: "error",
      });
      const pcm = parseWav(await responseBytes(response, 48000 * 2 * 20 + 4096), 20);
      if (!lease) return pcm;
      const settings = await lease.check();
      const size = (settings.chunkMs ?? this.config.chunkMs) * 96;
      const input = toMono(pcm);
      const outputs = [];
      // Flush residual acoustic history before this utterance and collect its tail.
      await lease.prepare(size);
      for (let offset = 0; offset < input.length + size; offset += size) {
        signal.throwIfAborted();
        const chunk = Buffer.alloc(size);
        if (offset < input.length) input.copy(chunk, 0, offset, Math.min(input.length, offset + size));
        const result = await lease.convert(chunk);
        outputs.push(result.pcm ?? Buffer.alloc(size));
      }
      signal.throwIfAborted();
      return toStereo(Buffer.concat(outputs), 10 ** (this.config.outputGainDb / 20));
    } catch (error) {
      if (error instanceof SpeechError || /使用中|再起動/.test(error.message)) throw error;
      if (signal.aborted) throw error;
      throw new SpeechError("読み上げに失敗しました。PCのVOICEVOX・VCClientを確認してください。", { cause: error });
    } finally {
      await lease?.release();
    }
  }
}
