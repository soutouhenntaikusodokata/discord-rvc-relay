import { open, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import OpusScript from "opusscript";

export const STEREO_FRAME = 3840; // 20 ms at 48 kHz, two signed 16-bit channels.
export const MONO_FRAME = STEREO_FRAME / 2;
export class ClipError extends Error {}

// Discord's player requests one Opus packet every 20 ms. Keeping a single packet
// ahead avoids both a competing timer and an encoder full of pre-buffered silence.
export function createLiveOpusStream(nextFrame) {
  const encoder = new OpusScript(48000, 2, OpusScript.Application.AUDIO);
  return new Readable({
    objectMode: true,
    highWaterMark: 1,
    read() {
      try {
        const pcm = nextFrame();
        this.push(pcm ? encoder.encode(pcm, 960) : null);
      } catch (error) {
        this.destroy(error);
      }
    },
    destroy(error, done) {
      encoder.delete();
      done(error);
    },
  });
}

const MAX_EX_BYTES = 48000 * 4 * 10 + 4096;
const CLIP_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const EX_DIR = new URL("../ex/", import.meta.url);

export function toMono(stereo) {
  if (!stereo.length || stereo.length % 4 !== 0) throw new Error("Invalid stereo PCM.");
  const mono = Buffer.allocUnsafe(stereo.length / 2);
  for (let i = 0; i < mono.length; i += 2) {
    const left = stereo.readInt16LE(i * 2);
    const right = stereo.readInt16LE(i * 2 + 2);
    mono.writeInt16LE(Math.trunc((left + right) / 2), i);
  }
  return mono;
}

export function toStereo(mono, gain = 1) {
  if (gain > 1) {
    let peak = 0;
    for (let offset = 0; offset < mono.length; offset += 2) {
      peak = Math.max(peak, Math.abs(mono.readInt16LE(offset)));
    }
    // Reduce amplification for loud chunks, leaving headroom for Opus.
    gain = Math.min(gain, Math.max(1, 30000 / peak));
  }
  const stereo = Buffer.allocUnsafe(mono.length * 2);
  for (let i = 0; i < mono.length; i += 2) {
    const sample = Math.round(mono.readInt16LE(i) * gain);
    stereo.writeInt16LE(sample, i * 2);
    stereo.writeInt16LE(sample, i * 2 + 2);
  }
  return stereo;
}

export function parseWav(wav, maxSeconds = 10) {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" ||
      wav.toString("ascii", 8, 12) !== "WAVE" || wav.readUInt32LE(4) + 8 !== wav.length) {
    throw new ClipError("正しい WAV ファイルを指定してください。");
  }
  let format;
  let pcm;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const type = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new ClipError("WAV の長さが不正です。");
    if (type === "fmt " && size >= 16) {
      format = {
        encoding: wav.readUInt16LE(start), channels: wav.readUInt16LE(start + 2),
        rate: wav.readUInt32LE(start + 4), bits: wav.readUInt16LE(start + 14),
      };
    } else if (type === "data") {
      pcm = wav.subarray(start, start + size);
    }
    offset = start + size + (size & 1);
  }
  if (format?.encoding !== 1 || format.rate !== 48000 || format.bits !== 16 ||
      ![1, 2].includes(format.channels)) {
    throw new ClipError("EX は PCM 16-bit、48 kHz、モノラルまたはステレオの WAV にしてください。");
  }
  if (!pcm?.length || pcm.length % (2 * format.channels) !== 0 ||
      pcm.length > 48000 * 2 * format.channels * maxSeconds) {
    throw new ClipError(`音声は ${maxSeconds} 秒以内にしてください。`);
  }
  const stereo = format.channels === 1 ? toStereo(pcm) : pcm;
  const padded = Buffer.alloc(Math.ceil(stereo.length / STEREO_FRAME) * STEREO_FRAME);
  stereo.copy(padded);
  return padded;
}

export async function listClips() {
  const entries = await readdir(EX_DIR, { withFileTypes: true });
  return entries.filter((e) => e.isFile() && e.name.endsWith(".wav"))
    .map((e) => e.name.slice(0, -4)).filter((n) => CLIP_NAME.test(n)).sort();
}

export async function loadClip(name) {
  if (!CLIP_NAME.test(name) || !(await listClips()).includes(name)) {
    throw new ClipError("その EX は見つかりません。/voice list で確認できます。");
  }
  const file = await open(fileURLToPath(new URL(name + ".wav", EX_DIR)), "r");
  try {
    const bytes = Buffer.alloc(MAX_EX_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_EX_BYTES) throw new ClipError("EX ファイルが大きすぎます。");
    return parseWav(bytes.subarray(0, length));
  } finally {
    await file.close();
  }
}
