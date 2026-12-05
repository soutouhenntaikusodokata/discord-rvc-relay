import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setImmediate as flush } from "node:timers/promises";
import OpusScript from "opusscript";
import { AudioPlayerStatus, StreamType, createAudioPlayer, createAudioResource, entersState } from "@discordjs/voice";
import { Readable } from "node:stream";
import { readConfig } from "../src/config.mjs";
import { RvcClient, checkRvcInfo } from "../src/rvc.mjs";
import { MONO_FRAME, STEREO_FRAME, createLiveOpusStream, parseWav, toMono, toStereo } from "../src/audio.mjs";
import { LiveRelay } from "../src/live.mjs";

const valid = {
  status: "OK", inputSampleRate: 48000, outputSampleRate: 48000,
  passThrough: false, recordIO: 0, serverAudioStated: 0,
  modelSlotIndex: 0, modelSlots: [{ voiceChangerType: "RVC" }],
};

test("captured Opus can be decoded to PCM and encoded using Discord's actual pipeline", async () => {
  const codec = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  const pcm = Buffer.alloc(STEREO_FRAME);
  try {
    assert.equal(codec.decode(codec.encode(pcm, 960)).length, STEREO_FRAME);
    const resource = createAudioResource(Readable.from([pcm], { objectMode: false }), { inputType: StreamType.Raw });
    const player = createAudioPlayer();
    player.play(resource);
    try {
      await entersState(player, AudioPlayerStatus.Playing, 1000);
      assert.ok(resource.read()?.length > 0);
    } finally {
      player.stop(true);
    }
  } finally {
    codec.delete();
  }
});

test("configuration rejects non-local endpoints and mismatched backend settings", () => {
  const env = { DISCORD_TOKEN: "fixture", DISCORD_GUILD_ID: "12345678901234567",
    DISCORD_OWNER_ID: "22345678901234567", DISCORD_VOICE_CHANNEL_ID: "32345678901234567" };
  assert.throws(() => readConfig({ ...env, RVC_URL: "http://example.invalid:18888" }), /127/);
  assert.equal(readConfig(env).chunkMs, 100);
  assert.equal(readConfig(env).outputGainDb, 0);
  assert.equal(readConfig({ ...env, RVC_OUTPUT_GAIN_DB: "8" }).outputGainDb, 8);
  assert.throws(() => readConfig({ ...env, RVC_OUTPUT_GAIN_DB: "20" }), /0〜12/);
  assert.doesNotThrow(() => checkRvcInfo(valid));
  assert.throws(() => checkRvcInfo({ ...valid, passThrough: true }), /録音/);
  assert.throws(() => checkRvcInfo({ ...valid, recordIO: 1 }), /録音/);
  assert.throws(() => checkRvcInfo({ ...valid, outputSampleRate: 24000 }), /48,000/);
  assert.throws(() => checkRvcInfo({ ...valid, modelSlots: [{ voiceChangerType: "Beatrice" }] }), /モデル/);
});

test("HTTP backend preflight, PCM exchange, passthrough suppression and 200 error handling", async (ctx) => {
  let mode = "convert";
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/info") return res.end(JSON.stringify(valid));
    if (req.method !== "POST" || req.url !== "/test") return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { timestamp, buffer } = JSON.parse(Buffer.concat(chunks));
    if (mode === "error") return res.end(JSON.stringify("conversion error"));
    const output = Buffer.from(buffer, "base64");
    if (mode === "convert") output.writeInt16LE(321, 0);
    res.end(JSON.stringify({ timestamp, changedVoiceBase64: output.toString("base64") }));
  });
  ctx.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const rvc = new RvcClient(new URL(`http://127.0.0.1:${server.address().port}`));
  await rvc.check();
  const audio = Buffer.alloc(MONO_FRAME);
  audio.writeInt16LE(123, 0);
  assert.equal((await rvc.convert(audio)).pcm.readInt16LE(0), 321);
  mode = "copy";
  assert.equal((await rvc.convert(audio)).pcm, null);
  mode = "error";
  await assert.rejects(rvc.convert(audio), /音声変換/);
  await assert.rejects(new RvcClient(new URL("http://127.0.0.1:1")).check(), /VCClientに接続できません/);
});

test("relay bounds waiting chunks, preserves mono/stereo conversion, and discards results after stopping", async () => {
  const requests = [];
  const rvc = { convert: (pcm, signal) => new Promise((resolve) => requests.push({ pcm, signal, resolve })) };
  const relay = new LiveRelay(rvc, 60, () => assert.fail("Unexpected error"));
  const mono = Buffer.alloc(MONO_FRAME);
  mono.writeInt16LE(111, 0);
  assert.deepEqual(toMono(toStereo(mono)), mono);
  const chunk = Buffer.concat([toStereo(mono), toStereo(mono), toStereo(mono)]);
  relay.receive(chunk);
  relay.receive(chunk);
  relay.receive(chunk);
  assert.equal(requests.length, 1);
  assert.equal(relay.dropped, 1);
  assert.equal(requests[0].pcm.readInt16LE(0), 111);
  const changed = Buffer.from(requests[0].pcm);
  changed.writeInt16LE(456, 0);
  requests[0].resolve({ pcm: changed, ms: 20 });
  await flush();
  assert.equal(relay.frame().readInt16LE(0), 456);
  assert.equal(relay.receivedPackets, 3);
  assert.equal(relay.convertedChunks, 1);
  // One small click in a chunk does not count as a voiced chunk.
  assert.equal(relay.audibleChunks, 0);
  assert.equal(requests.length, 2);
  relay.close();
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve({ pcm: changed, ms: 20 });
  await flush();
  assert.equal(relay.frame().readInt16LE(0), 0);
});

test("live output keeps one Opus packet ready and can catch up without a producer timer", async (t) => {
  let reads = 0;
  let allowed = true;
  const source = createLiveOpusStream(() => {
    reads++;
    return allowed ? Buffer.alloc(STEREO_FRAME, 12) : null;
  });
  t.after(() => source.destroy());
  const codec = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  t.after(() => codec.delete());
  const resource = createAudioResource(source, { inputType: StreamType.Opus, silencePaddingFrames: 0 });
  source.read(0);
  await flush();
  assert.equal(reads, 1);
  for (let i = 0; i < 12; i++) {
    const packet = resource.read();
    assert.ok(packet);
    assert.equal(codec.decode(packet).length, STEREO_FRAME);
  }
  assert.ok(reads <= 13);
  allowed = false;
  resource.read(); // consume at most the one prefetched frame
  assert.equal(resource.read(), null);
});

test("a short packet gap preserves the chunk, then silence releases just the voiced RVC tail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const inputs = [];
  const tone = Buffer.alloc(MONO_FRAME, 6);
  const rvc = { convert: async (pcm) => {
    inputs.push(pcm);
    const output = Buffer.from(pcm);
    if (inputs.length === 2) tone.copy(output);
    return { pcm: output, ms: 10 };
  } };
  const relay = new LiveRelay(rvc, 500, () => assert.fail("Unexpected error"));
  t.after(() => relay.close());
  const packet = toStereo(tone);
  for (let i = 0; i < 5; i++) relay.receive(packet);
  t.mock.timers.tick(100);
  assert.equal(inputs.length, 0);
  for (let i = 0; i < 20; i++) relay.receive(packet);
  await flush();
  assert.deepEqual(inputs[0], Buffer.alloc(25 * MONO_FRAME, 6));
  t.mock.timers.tick(80);
  await flush();
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[1], Buffer.alloc(25 * MONO_FRAME));
  for (let i = 0; i < 26; i++) assert.deepEqual(relay.frame(), packet);
  assert.deepEqual(relay.frame(), Buffer.alloc(STEREO_FRAME));
  assert.equal(relay.audibleInputPackets, 25);
  assert.equal(relay.audibleChunks, 1);
  assert.equal(relay.audiblePlayedFrames, 26);
  assert.equal(relay.dropped, 0);
  t.mock.timers.tick(2000);
  assert.equal(inputs.length, 2);
  relay.receive(packet);
  relay.close();
  t.mock.timers.tick(2000);
  assert.equal(inputs.length, 2);
});

test("VCClient v2 negotiates its chunk size and validates binary conversion", async (ctx) => {
  let recording = false;
  let sample = 0.25;
  const server = createServer(async (req, res) => {
    if (req.url === "/api/configuration-manager/configuration") {
      return res.end(JSON.stringify({
        input_sample_rate: 48000, output_sample_rate: 48000, current_slot_index: 0,
        pass_through: false, recording_started: recording, voice_changer_input_mode: "client",
        sio_broadcast: false,
      }));
    }
    if (req.url === "/api/voice-changer-manager/information") {
      return res.end(JSON.stringify({
        local_voice_changer_interface_active: false,
        voice_changer_information: {
          input_sample_rate: 48000, output_sample_rate: 48000, slot_index: 0,
          recording_start_flag: false, voice_changer_type: "RVC", chunk_sec: 0.5,
        },
      }));
    }
    if (req.url !== "/api/voice-changer/convert_chunk") return res.writeHead(404).end();
    const request = new Request("http://127.0.0.1", {
      method: "POST", headers: req.headers, body: req, duplex: "half",
    });
    const waveform = Buffer.from(await (await request.formData()).get("waveform").arrayBuffer());
    assert.equal(waveform.length, 96000);
    assert.equal(waveform.readFloatLE(0), 0.5);
    waveform.writeFloatLE(sample, 0);
    res.writeHead(200, { "content-type": "application/octet-stream",
      "x-timestamp": req.headers["x-timestamp"] });
    res.end(waveform);
  });
  ctx.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const rvc = new RvcClient(new URL(`http://127.0.0.1:${server.address().port}`));
  assert.equal((await rvc.check()).chunkMs, 500);
  const pcm = Buffer.alloc(48000);
  pcm.writeInt16LE(16384, 0);
  assert.equal((await rvc.convert(pcm)).pcm.readInt16LE(0), 8192);
  sample = NaN;
  await assert.rejects(rvc.convert(pcm), /不正な音声値/);
  recording = true;
  await assert.rejects(rvc.check(), /録音/);
});

test("EX WAV accepts 48 kHz PCM, pads a frame, and rejects a wrong sample rate", () => {
  const buf = Buffer.alloc(46);
  buf.write("RIFF", 0); buf.writeUInt32LE(38, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(96000, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36);
  buf.writeUInt32LE(2, 40); buf.writeInt16LE(-518, 44);
  const stereo = parseWav(buf);
  assert.equal(stereo.length, STEREO_FRAME);
  assert.equal(stereo.readInt16LE(0), -518);
  assert.equal(stereo.readInt16LE(2), -518);
  buf.writeUInt32LE(44100, 24);
  assert.throws(() => parseWav(buf), /48 kHz/);
});

test("RVC output gain raises quiet samples and limits gain on loud chunks", () => {
  const input = Buffer.alloc(4);
  input.writeInt16LE(1000, 0);
  assert.equal(toStereo(input, 2).readInt16LE(0), 2000);
  input.writeInt16LE(-24000, 2);
  const output = toStereo(input, 2);
  assert.equal(output.readInt16LE(0), 1250);
  assert.equal(output.readInt16LE(4), -30000);
  assert.equal(output.readInt16LE(6), -30000);
  assert.equal(input.readInt16LE(2), -24000);
});
