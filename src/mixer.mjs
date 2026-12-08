import { STEREO_FRAME } from "./audio.mjs";

export class InputMixer {
  constructor() {
    this.inputs = new Map();
    this.received = 0;
    this.dropped = 0;
  }
  push(id, pcm) {
    if (!pcm.length || pcm.length % STEREO_FRAME) throw new Error("Unexpected decoded frame size");
    const queue = this.inputs.get(id) ?? [];
    this.received++;
    for (let offset = 0; offset < pcm.length; offset += STEREO_FRAME) {
      queue.push(Buffer.from(pcm.subarray(offset, offset + STEREO_FRAME)));
    }
    if (queue.length > 10) {
      this.dropped += queue.length - 10;
      queue.splice(0, queue.length - 10);
    }
    this.inputs.set(id, queue);
  }
  remove(id) { this.inputs.delete(id); }
  frame() {
    const frames = [...this.inputs.values()].filter((queue) => queue.length).map((queue) => queue.shift());
    const output = Buffer.alloc(STEREO_FRAME);
    if (!frames.length) return output;
    for (let i = 0; i < output.length; i += 2) {
      let sample = 0;
      for (const frame of frames) sample += frame.readInt16LE(i);
      output.writeInt16LE(Math.round(sample / frames.length), i);
    }
    return output;
  }
  clear() { this.inputs.clear(); }
}
