export function readConfig(env = process.env) {
  const getId = (key) => {
    const id = env[key]?.trim();
    if (!id) return undefined;
    if (!/^\d{17,20}$/.test(id ?? "")) {
      throw new Error(`${key} に Discord の ID を設定してください。`);
    }
    return id;
  };

  const token = env.DISCORD_TOKEN?.trim();
  if (!token) throw new Error("DISCORD_TOKEN を .env に設定してください。");
  const baseUrl = new URL(env.RVC_URL || "http://127.0.0.1:18888");
  if (baseUrl.protocol !== "http:" || baseUrl.hostname !== "127.0.0.1" ||
      baseUrl.username || baseUrl.password || baseUrl.pathname !== "/" ||
      baseUrl.search || baseUrl.hash) {
    throw new Error("RVC_URL は http://127.0.0.1:ポート の形式にしてください。");
  }
  const chunkMs = Number(env.RVC_CHUNK_MS || 100);
  if (!Number.isInteger(chunkMs) || chunkMs < 60 || chunkMs > 200 || chunkMs % 20 !== 0) {
    throw new Error("RVC_CHUNK_MS は 60〜200 の 20 ms 刻みです。");
  }
  const outputGainDb = Number(env.RVC_OUTPUT_GAIN_DB?.trim() || 0);
  if (!Number.isFinite(outputGainDb) || outputGainDb < 0 || outputGainDb > 12) {
    throw new Error("RVC_OUTPUT_GAIN_DB は 0〜12 dB に設定してください。");
  }

  const ttsUrl = new URL(env.VOICEVOX_URL || "http://127.0.0.1:50021");
  if (ttsUrl.protocol !== "http:" || ttsUrl.hostname !== "127.0.0.1" || ttsUrl.username ||
      ttsUrl.password || ttsUrl.pathname !== "/" || ttsUrl.search || ttsUrl.hash) {
    throw new Error("VOICEVOX_URL は http://127.0.0.1:ポート の形式にしてください。");
  }
  const ttsSpeaker = Number(env.VOICEVOX_SPEAKER || 3);
  if (!Number.isSafeInteger(ttsSpeaker) || ttsSpeaker < 0) throw new Error("VOICEVOX_SPEAKER は0以上の整数です。");
  return {
    token, baseUrl, chunkMs, outputGainDb,
    ttsUrl, ttsSpeaker,
    guildId: getId("DISCORD_GUILD_ID"),
    channelId: getId("DISCORD_VOICE_CHANNEL_ID"),
    ownerId: getId("DISCORD_OWNER_ID"),
  };
}
