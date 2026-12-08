import { RvcClient, RvcError } from "./rvc.mjs";

export class BusyError extends Error {}
// The converter retains acoustic history. Ownership spans an entire utterance
// or LIVE session, including any request still finishing after cancellation.
export class Converter {
  constructor(baseUrl, client = new RvcClient(baseUrl)) {
    this.client = client;
    this.owner = null;
    this.failure = false;
  }
  acquire(label) {
    if (this.failure) throw new BusyError("RVCでエラーが発生しました。VCClientを確認し、Botを再起動してください。");
    if (this.owner) throw new BusyError("RVCは別の変換で使用中です。LIVEを停止するか、少し待って再実行してください。");
    const lease = { label, pending: null, closing: false };
    this.owner = lease;
    const check = () => {
      if (this.owner !== lease || lease.closing) throw new BusyError("変換は取り消されました。");
    };
    return {
      check: async () => { check(); return this.client.check(); },
      prepare: async (size) => {
        // Some VCClient builds return a short placeholder for the first silent
        // request. Its HTTP response has completed, so one silent retry is safe.
        for (let attempt = 0; attempt < 2; attempt++) {
          check();
          const request = this.client.convert(Buffer.alloc(size));
          lease.pending = request;
          try { await request; return; }
          catch (error) {
            if (attempt === 0 && error instanceof RvcError && /異なる長さ/.test(error.message)) continue;
            this.failure = true;
            throw error;
          }
        }
      },
      convert: (pcm) => {
        check();
        const request = this.client.convert(pcm).catch((error) => { this.failure = true; throw error; });
        lease.pending = request;
        return request;
      },
      release: async () => {
        lease.closing = true;
        await lease.pending?.catch(() => {});
        if (this.owner === lease) this.owner = null;
      },
    };
  }
  get busy() { return Boolean(this.owner); }
}
