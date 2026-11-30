import { MONO_FRAME, STEREO_FRAME, toMono, toStereo } from "./audio.mjs";

const silence = Buffer.alloc(STEREO_FRAME);
const MAX_OUTPUT_FRAMES = 12;

export class LiveRelay {
  constructor(client, chunkMs, onError, outputGainDb = 0) {
    this.client = client;
    this.chunkBytes = MONO_FRAME * (chunkMs / 20);
    this.maxOutputFrames = Math.max(MAX_OUTPUT_FRAMES, chunkMs / 20 + 2);
    this.onError = onError;
    this.outputGain = 10 ** (outputGainDb / 20);
    this.output = [];
    // One chunk may be converting and one may be waiting. Old waiting audio is dropped.
    this.waiting = null;
    this.buffer = Buffer.alloc(this.chunkBytes);
    this.used = 0;
    this.busy = false;
    this.active = true;
    this.abort = new AbortController();
    this.dropped = 0;
    this.lastMs = null;
    this.receivedPackets = 0;
    this.convertedChunks = 0;
    this.audibleChunks = 0;
  }

  receive(stereo) {
    if (!this.active) return;
    const mono = toMono(stereo);
    this.receivedPackets++;
    for (let offset = 0; offset < mono.length;) {
      const size = Math.min(mono.length - offset, this.chunkBytes - this.used);
      mono.copy(this.buffer, this.used, offset, offset + size);
      this.used += size;
      offset += size;
      if (this.used === this.chunkBytes) this.submit();
    }
    clearTimeout(this.tail);
    if (this.used) this.tail = setTimeout(() => this.submit(), 65);
  }

  submit() {
    if (!this.active || !this.used) return;
    this.buffer.fill(0, this.used);
    if (this.waiting) this.dropped++;
    this.waiting = this.buffer;
    this.buffer = Buffer.alloc(this.chunkBytes);
    this.used = 0;
    if (!this.busy) void this.pump();
  }

  async pump() {
    this.busy = true;
    try {
      while (this.active && this.waiting) {
        const chunk = this.waiting;
        this.waiting = null;
        const { pcm, ms } = await this.client.convert(chunk, this.abort.signal);
        if (!this.active) break;
        this.convertedChunks++;
        this.lastMs = Math.round(ms);
        if (!pcm) continue;
        for (let offset = 0; offset < pcm.length; offset += 2) {
          if (Math.abs(pcm.readInt16LE(offset)) >= 128) {
            this.audibleChunks++;
            break;
          }
        }
        const stereo = toStereo(pcm, this.outputGain);
        for (let i = 0; i < stereo.length; i += STEREO_FRAME) {
          this.output.push(stereo.subarray(i, i + STEREO_FRAME));
        }
        if (this.output.length > this.maxOutputFrames) {
          this.dropped += this.output.length - this.maxOutputFrames;
          this.output.splice(0, this.output.length - this.maxOutputFrames);
        }
      }
    } catch {
      if (this.active) {
        this.close();
        this.onError();
      }
    } finally {
      this.busy = false;
    }
  }

  frame() {
    return this.active ? (this.output.shift() ?? silence) : silence;
  }

  close() {
    this.active = false;
    this.abort.abort();
    clearTimeout(this.tail);
    this.waiting?.fill(0);
    this.waiting = null;
    this.buffer.fill(0);
    this.used = 0;
    this.output.length = 0;
  }
}
