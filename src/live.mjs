import { MONO_FRAME, STEREO_FRAME, toMono, toStereo } from "./audio.mjs";

const silence = Buffer.alloc(STEREO_FRAME);
const MAX_OUTPUT_FRAMES = 12;
const JITTER_MS = 80;
const SIGNAL_DBFS = -55;

function levelDbfs(pcm) {
  let sum = 0;
  for (let i = 0; i < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
  return 10 * Math.log10(sum / (pcm.length / 2 * 32768 ** 2));
}

export class LiveRelay {
  constructor(client, chunkMs, onError, outputGainDb = 0) {
    this.client = client;
    this.chunkBytes = MONO_FRAME * (chunkMs / 20);
    this.maxOutputFrames = Math.max(MAX_OUTPUT_FRAMES, 2 * chunkMs / 20);
    this.onError = onError;
    this.outputGain = 10 ** (outputGainDb / 20);
    this.output = [];
    // One chunk may be converting and one may be waiting. Old waiting audio is dropped.
    this.waiting = null;
    this.buffer = Buffer.alloc(this.chunkBytes);
    this.silentChunk = Buffer.alloc(this.chunkBytes);
    this.flushRequested = false;
    this.used = 0;
    this.busy = false;
    this.active = true;
    this.abort = new AbortController();
    this.droppedInputChunks = 0;
    this.droppedOutputFrames = 0;
    this.lastMs = null;
    this.receivedPackets = 0;
    this.audibleInputPackets = 0;
    this.convertedChunks = 0;
    this.audibleChunks = 0;
    this.audiblePlayedFrames = 0;
    this.maxInputDb = -Infinity;
    this.maxConvertedDb = -Infinity;
    this.maxPlayedDb = -Infinity;
  }

  get dropped() { return this.droppedInputChunks + this.droppedOutputFrames; }

  receive(stereo) {
    if (!this.active) return;
    const mono = toMono(stereo);
    clearTimeout(this.tail);
    this.flushRequested = false;
    this.receivedPackets++;
    const level = levelDbfs(mono);
    this.maxInputDb = Math.max(this.maxInputDb, level);
    if (level >= SIGNAL_DBFS) this.audibleInputPackets++;
    for (let offset = 0; offset < mono.length;) {
      const size = Math.min(mono.length - offset, this.chunkBytes - this.used);
      mono.copy(this.buffer, this.used, offset, offset + size);
      this.used += size;
      offset += size;
      if (this.used === this.chunkBytes) this.submit();
    }
    // Let the remaining part of this chunk arrive before padding it. A short
    // packet gap should not turn into hundreds of milliseconds of silence.
    const missingMs = this.used ? (this.chunkBytes - this.used) / (MONO_FRAME / 20) : 0;
    this.tail = setTimeout(() => {
      if (!this.active) return;
      if (this.used) this.submit();
      this.flushRequested = true;
      if (!this.busy) void this.pump();
    }, missingMs + JITTER_MS);
  }

  submit() {
    if (!this.active || !this.used) return;
    this.buffer.fill(0, this.used);
    if (this.waiting) this.droppedInputChunks++;
    this.waiting = this.buffer;
    this.buffer = Buffer.alloc(this.chunkBytes);
    this.used = 0;
    if (!this.busy) void this.pump();
  }

  async pump() {
    this.busy = true;
    try {
      while (this.active && (this.waiting || this.flushRequested)) {
        const flushing = !this.waiting;
        const chunk = this.waiting ?? this.silentChunk;
        this.waiting = null;
        if (flushing) this.flushRequested = false;
        const { pcm, ms } = await this.client.convert(chunk, this.abort.signal);
        if (!this.active) break;
        if (!flushing) {
          this.convertedChunks++;
          this.lastMs = Math.round(ms);
        }
        if (!pcm) continue;
        const level = levelDbfs(pcm);
        if (!flushing) {
          this.maxConvertedDb = Math.max(this.maxConvertedDb, level);
          if (level >= SIGNAL_DBFS) this.audibleChunks++;
        }
        let end = pcm.length;
        // RVC's overlap can release the last syllable on the first silent request.
        // Keep its voiced tail without queueing a whole extra chunk of silence.
        if (flushing) {
          while (end && levelDbfs(pcm.subarray(end - MONO_FRAME, end)) < SIGNAL_DBFS) end -= MONO_FRAME;
        }
        const stereo = toStereo(pcm.subarray(0, end), this.outputGain);
        for (let i = 0; i < stereo.length; i += STEREO_FRAME) {
          this.output.push(stereo.subarray(i, i + STEREO_FRAME));
        }
        if (this.output.length > this.maxOutputFrames) {
          this.droppedOutputFrames += this.output.length - this.maxOutputFrames;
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
    const pcm = this.active && this.output.shift();
    if (!pcm) return silence;
    const level = levelDbfs(pcm);
    this.maxPlayedDb = Math.max(this.maxPlayedDb, level);
    if (level >= SIGNAL_DBFS) this.audiblePlayedFrames++;
    return pcm;
  }

  close() {
    this.active = false;
    this.abort.abort();
    clearTimeout(this.tail);
    this.waiting?.fill(0);
    this.waiting = null;
    this.flushRequested = false;
    this.buffer.fill(0);
    this.used = 0;
    this.output.length = 0;
  }
}
