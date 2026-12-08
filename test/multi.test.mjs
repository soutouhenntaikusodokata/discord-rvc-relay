import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { commands, inviteUrl, canReadToRoom } from "../src/commands.mjs";
import { InputMixer } from "../src/mixer.mjs";
import { Converter } from "../src/converter.mjs";
import { SettingsStore } from "../src/settings.mjs";
import { speechText, SpeechService } from "../src/speech.mjs";
import { GuildSession } from "../src/guild-session.mjs";
import { STEREO_FRAME } from "../src/audio.mjs";
import { readConfig } from "../src/config.mjs";
import { createServer } from "node:http";

function frame(sample) {
  const data = Buffer.alloc(STEREO_FRAME);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE(sample, i);
  return data;
}
function wav() {
  const data = frame(1000).subarray(0, 1920);
  const h = Buffer.alloc(44);
  h.write("RIFF"); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("all-human input mixing bounds queues, averages overlapping speakers and removes departed input", () => {
  const mixer = new InputMixer();
  mixer.push("one", frame(20000)); mixer.push("two", frame(10000));
  assert.equal(mixer.frame().readInt16LE(0), 15000);
  mixer.push("one", frame(-10000)); mixer.remove("one");
  assert.equal(mixer.frame().readInt16LE(0), 0);
  for (let i = 0; i < 20; i++) mixer.push("two", frame(i));
  assert.equal(mixer.dropped, 10);
  assert.equal(mixer.frame().readInt16LE(0), 10);
  mixer.clear(); assert.equal(mixer.frame().readInt16LE(0), 0);
});

test("RVC lease cannot pass to another guild until an outstanding conversion settles", async () => {
  let finish;
  const converter = new Converter(null, { convert: () => new Promise((resolve) => { finish = resolve; }) });
  const first = converter.acquire("guild-a");
  const pending = first.convert(Buffer.alloc(10));
  const releasing = first.release();
  assert.throws(() => converter.acquire("guild-b"), /使用中/);
  finish({ pcm: Buffer.alloc(10), ms: 1 }); await pending; await releasing;
  const second = converter.acquire("guild-b"); await second.release();
  const broken = new Converter(null, { convert: async () => { throw new Error("backend fault"); } });
  const lease = broken.acquire("a"); await assert.rejects(lease.convert(Buffer.alloc(10)));
  await lease.release(); assert.throws(() => broken.acquire("b"), /再起動/);
});

test("guild settings persist independent concurrent writes without lost updates", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rvc-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = pathToFileURL(join(dir, "guilds.json"));
  const store = new SettingsStore(file); await store.load();
  const a = "12345678901234567", b = "22345678901234567";
  await Promise.all([store.set(a, { textId: a, voiceId: a, mode: "rvc", auto: false }),
    store.set(b, { textId: b, voiceId: b, mode: "voicevox", auto: true })]);
  const reread = new SettingsStore(file); await reread.load();
  assert.equal(reread.get(a).mode, "rvc"); assert.equal(reread.get(b).mode, "voicevox");
});

test("invite includes voice and text permissions without administrator and commands serialize", () => {
  const invite = new URL(inviteUrl("12345678901234567"));
  assert.equal(invite.searchParams.get("integration_type"), "0");
  assert.equal(BigInt(invite.searchParams.get("permissions")) & 8n, 0n);
  assert.ok(invite.searchParams.get("scope").includes("applications.commands"));
  assert.ok(commands.find((c) => c.name === "voice").options.some((o) => o.name === "setup"));
  assert.ok(commands.find((c) => c.name === "tts").options.some((o) => o.name === "say"));
  assert.deepEqual(commands.find((c) => c.name === "voice").options.find((o) => o.name === "yomiage").options.map((o) => o.name), ["on", "off"]);
  assert.doesNotThrow(() => readConfig({ DISCORD_TOKEN: "fixture" }));
  assert.throws(() => readConfig({ DISCORD_TOKEN: "fixture", VOICEVOX_URL: "https://external.invalid" }));
});

test("private messages cannot be read into an audience lacking view permission", () => {
  const human = { id: "human", user: { bot: false } };
  const room = { guildId: "a", members: new Map([[human.id, human]]) };
  assert.equal(canReadToRoom({ guildId: "a", permissionsFor: () => ({ has: () => false }) }, room, "bot"), false);
  assert.equal(canReadToRoom({ guildId: "a", permissionsFor: () => ({ has: () => true }) }, room, "bot"), true);
  assert.equal(canReadToRoom({ guildId: "b" }, room, "bot"), false);
  const listener = { id: "other-bot", user: { bot: true } };
  room.members.set(listener.id, listener);
  assert.equal(canReadToRoom({ guildId: "a", permissionsFor: (m) => ({ has: () => m.id !== listener.id }) }, room, "bot"), false);
});

test("settings changes block old-channel joins until persistence settles", async () => {
  let finish;
  const store = { get: () => ({ voiceId: "old" }), set: () => new Promise((resolve) => { finish = resolve; }) };
  const session = new GuildSession({ user: { id: "bot" }, channels: { cache: new Map() } }, { id: "guild" }, {}, store, {}, {});
  const saving = session.updateSettings({ voiceId: "new" });
  const member = { voice: { channelId: "old" } };
  await assert.rejects(session.join(member), /保存中/);
  await assert.rejects(session.updateSettings({ voiceId: "third" }), /保存中/);
  finish(); await saving;
  assert.equal(session.changingSettings, false);
  let fetched;
  session.guild.channels = { fetch: () => new Promise((resolve) => { fetched = resolve; }) };
  session.guild.members = { fetchMe: async () => ({}) };
  const pendingJoin = session.join(member);
  const updating = session.updateSettings({ voiceId: "new" });
  finish(); await updating;
  fetched({ id: "old", permissionsFor: () => ({ has: () => true }) });
  await assert.rejects(pendingJoin, /取り消され/);
  assert.equal(session.connection, undefined);
  const connection = { state: { status: "ready" }, destroy: () => assert.fail("TTS settings must keep the VC connection") };
  session.connection = connection;
  const toggling = session.updateSettings({ voiceId: "old", auto: true }, { disconnect: false });
  finish(); await toggling;
  assert.equal(session.connection, connection);
});

test("late synthesis is discarded after stopping, with separate queues per guild", async () => {
  let finish;
  const human = { id: "human", user: { bot: false }, voice: { channelId: "vc" } };
  const text = { id: "text", guildId: "a", permissionsFor: () => ({ has: () => true }) };
  const room = { id: "vc", guildId: "a", members: new Map([[human.id, human]]) };
  const client = { user: { id: "bot" }, channels: { cache: new Map([["vc", room], ["text", text]]) } };
  const store = { get: () => ({ textId: "text", voiceId: "vc", mode: "rvc" }) };
  const speech = { render: () => new Promise((resolve) => { finish = resolve; }) };
  const s = new GuildSession(client, { id: "a" }, {}, store, {}, speech);
  s.connection = { state: { status: "ready" } };
  const other = new GuildSession(client, { id: "b" }, {}, store, {}, speech);
  let plays = 0; s.player.play = () => { plays++; };
  s.enqueue(human, text, { text: "hello" });
  assert.equal(other.queue.length, 0);
  assert.throws(() => s.requireController(human), /開始した人/);
  s.stop(); finish(frame(1000)); await flush();
  assert.equal(plays, 0); assert.equal(s.processing, false);
});

test("local VOICEVOX returns validated PCM and unsafe speech markup is normalized", async (t) => {
  assert.ok(!speechText("@everyone https://example.com/secret").includes("example.com"));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/audio_query") return res.end(JSON.stringify({ accent_phrases: [] }));
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.outputSamplingRate, 48000); assert.equal(body.outputStereo, false);
    res.end(wav());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const speech = new SpeechService({ ttsUrl: new URL(`http://127.0.0.1:${server.address().port}`), ttsSpeaker: 3 }, {});
  const result = await speech.render("テストです", "voicevox", new AbortController().signal);
  assert.equal(result.length, STEREO_FRAME); assert.equal(result.readInt16LE(0), 1000);
});
