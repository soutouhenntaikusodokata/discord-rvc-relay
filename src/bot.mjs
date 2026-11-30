import { PassThrough, Readable } from "node:stream";
import { ChannelType, Client, Events, GatewayIntentBits, MessageFlags, SlashCommandBuilder } from "discord.js";
import {
  AudioPlayerStatus, EndBehaviorType, NoSubscriberBehavior, StreamType,
  VoiceConnectionStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel,
} from "@discordjs/voice";
import OpusScript from "opusscript";
import { readConfig } from "./config.mjs";
import { RvcClient, RvcError } from "./rvc.mjs";
import { ClipError, STEREO_FRAME, listClips, loadClip } from "./audio.mjs";
import { LiveRelay } from "./live.mjs";

class CommandError extends Error {}

const command = new SlashCommandBuilder().setName("voice").setDescription("自分の声をRVCで変換・EX再生");
for (const [name, description] of Object.entries({
  join: "専用通話にBotを呼ぶ（変換はオフ）",
  on: "自分の声の変換を始める",
  off: "変換とEXを今すぐ停止する",
  status: "接続と処理時間を表示する",
  list: "EXボイスのファイル名を確認する",
  leave: "音声を止めてBotを退出させる",
})) command.addSubcommand((sub) => sub.setName(name).setDescription(description));
command.addSubcommand((sub) => sub.setName("ex").setDescription("指定したEXを一度だけ流す（LIVEは停止）")
  .addStringOption((arg) => arg.setName("clip").setDescription("例: hello（拡張子なし）")
    .setMinLength(1).setMaxLength(32).setRequired(true)));

function start(config) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const rvc = new RvcClient(config.baseUrl);
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
  let connection;
  let room;
  let capture;
  let decoder;
  let audioStream;
  let relay;
  let clock;
  let guard;
  let guardBusy = false;
  let exPlaying = false;
  let lastFailure = "";
  let epoch = 0;

  function stopAudio() {
    epoch++;
    clearInterval(clock);
    clearInterval(guard);
    relay?.close();
    relay = undefined;
    capture?.destroy();
    capture = undefined;
    decoder?.delete();
    decoder = undefined;
    player.stop(true);
    audioStream?.destroy();
    audioStream = undefined;
    exPlaying = false;
  }

  function leave() {
    stopAudio();
    const previous = connection;
    connection = undefined;
    room = undefined;
    if (previous && previous.state.status !== VoiceConnectionStatus.Destroyed) previous.destroy();
  }

  function privateRoom(channel) {
    return Boolean(channel?.type === ChannelType.GuildVoice && channel.guild.available &&
      channel.permissionsFor(channel.guild.roles.everyone)?.has("ViewChannel") === false &&
      channel.members.has(config.ownerId) &&
      [...channel.members.keys()].every((id) => id === config.ownerId || id === client.user.id));
  }

  function requireReady() {
    if (connection?.state.status !== VoiceConnectionStatus.Ready || !privateRoom(room)) {
      throw new CommandError("自分だけの専用VCに入り、先に /voice join を実行してください。");
    }
  }

  async function join(guild) {
    if (connection) {
      requireReady();
      return "接続済みです。/voice on で変換を開始できます。";
    }
    const requestedAt = epoch;
    const channel = await guild.channels.fetch(config.channelId, { force: true });
    if (requestedAt !== epoch) throw new CommandError("接続は取り消されました。");
    if (!privateRoom(channel)) {
      throw new CommandError("指定の非公開VCに自分だけで入ってください。@everyone の「チャンネルを見る」は拒否にしてください。");
    }
    const perms = channel.permissionsFor(guild.members.me);
    if (!perms?.has(["ViewChannel", "Connect", "Speak"])) {
      throw new CommandError("Botに専用VCの「チャンネルを見る」「接続」「発言」を許可してください。");
    }
    if (connection) throw new CommandError("接続処理中です。少し待って /voice status を確認してください。");
    const joined = joinVoiceChannel({
      guildId: guild.id, channelId: channel.id, adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, selfMute: false,
    });
    connection = joined;
    room = channel;
    joined.on(VoiceConnectionStatus.Disconnected, () => {
      if (connection === joined) { lastFailure = "Discord との接続が切れました。"; leave(); }
    });
    joined.on(VoiceConnectionStatus.Destroyed, () => {
      if (connection === joined) { lastFailure = "Discord との音声接続が終了しました。"; leave(); }
    });
    joined.on("error", () => {
      if (connection === joined) { lastFailure = "Discord 音声接続でエラーが発生しました。"; leave(); }
    });
    try {
      await entersState(joined, VoiceConnectionStatus.Ready, 12000);
      if (connection !== joined) throw new Error("Connection replaced.");
      requireReady();
      joined.subscribe(player);
    } catch {
      if (connection === joined) leave();
      throw new CommandError("VCに接続できませんでした。権限と回線を確認してください。");
    }
    return "接続しました。まだ音声は受信していません。/voice on で変換、/voice ex で定型音声を再生できます。";
  }

  async function startLive() {
    requireReady();
    stopAudio();
    const id = epoch;
    const settings = await rvc.check();
    if (id !== epoch) throw new CommandError("開始は取り消されました。");
    requireReady();
    lastFailure = "";
    const fail = (message) => {
      if (id !== epoch) return;
      lastFailure = message;
      stopAudio();
      console.warn(message);
    };
    relay = new LiveRelay(
      rvc, settings.chunkMs ?? config.chunkMs,
      () => fail("RVC変換に失敗したため停止しました。VCClientを確認して /voice on で再開してください。"),
      config.outputGainDb,
    );
    capture = connection.receiver.subscribe(config.ownerId, { end: { behavior: EndBehaviorType.Manual } });
    decoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
    capture.on("data", (packet) => {
      if (id !== epoch || !privateRoom(room)) return;
      try {
        const payload = Buffer.isBuffer(packet) ? packet : packet.payload;
        if (!Buffer.isBuffer(payload) && !(payload instanceof Uint8Array)) throw new Error("Invalid packet.");
        relay.receive(decoder.decode(Buffer.from(payload)));
      } catch {
        fail("受信音声を復号できなかったため停止しました。");
      }
    });
    capture.on("error", () => fail("Discordの音声受信が止まりました。"));
    capture.on("end", () => fail("Discordの音声受信が終了しました。"));
    audioStream = new PassThrough({ highWaterMark: 2 * STEREO_FRAME });
    player.play(createAudioResource(audioStream, { inputType: StreamType.Raw, silencePaddingFrames: 0 }));
    clock = setInterval(() => {
      if (!privateRoom(room)) {
        leave();
      } else if (audioStream && !audioStream.writableNeedDrain) {
        audioStream.write(relay.frame());
      }
    }, 20);
    guard = setInterval(async () => {
      if (id !== epoch || guardBusy) return;
      guardBusy = true;
      try {
        const current = await rvc.check();
        if (current.model !== settings.model || current.chunkMs !== settings.chunkMs) {
          fail("VCClientでモデルまたは変換設定が切り替わったため停止しました。");
        }
      }
      catch (error) { fail(error instanceof RvcError ? error.message : "VCClientを確認できず停止しました。"); }
      finally { guardBusy = false; }
    }, 3000);
    return "変換を始めました。Discordのマイクをオンにして話してください。停止は /voice off。";
  }

  async function playEx(name) {
    requireReady();
    const id = epoch;
    const clip = await loadClip(name);
    if (id !== epoch) throw new CommandError("再生は取り消されました。");
    requireReady();
    stopAudio();
    const frames = function* () {
      for (let i = 0; i < clip.length; i += STEREO_FRAME) yield clip.subarray(i, i + STEREO_FRAME);
    };
    player.play(createAudioResource(Readable.from(frames(), { objectMode: false }), { inputType: StreamType.Raw }));
    exPlaying = true;
    return `EX「${name}」を再生します。変換に戻るには /voice on。`;
  }

  player.on(AudioPlayerStatus.Idle, () => {
    exPlaying = false;
    if (relay) {
      lastFailure = "再生が途切れたため変換を停止しました。";
      stopAudio();
    }
  });
  player.on("error", () => { lastFailure = "音声の再生に失敗しました。"; stopAudio(); });

  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (!connection || after.guild.id !== config.guildId) return;
    if (after.id === client.user.id && after.channelId !== config.channelId ||
        after.id === config.ownerId && after.channelId !== config.channelId ||
        after.id !== client.user.id && after.id !== config.ownerId && after.channelId === config.channelId) {
      lastFailure = "参加者またはチャンネルが変わったため停止しました。";
      leave();
    }
  });

  client.on(Events.ChannelUpdate, (_before, after) => {
    if (!connection || after.id !== config.channelId) return;
    room = after;
    if (!privateRoom(room)) {
      lastFailure = "専用VCの公開範囲が変わったため停止しました。";
      leave();
    }
  });

  client.on(Events.GuildUnavailable, (guild) => {
    if (connection && guild.id === config.guildId) {
      lastFailure = "専用サーバーと通信できないため停止しました。";
      leave();
    }
  });

  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== "voice") return;
    if (i.guildId !== config.guildId || i.user.id !== config.ownerId) {
      await i.reply({ content: "このBotは設定した利用者専用です。", flags: MessageFlags.Ephemeral }).catch(() => {});
      return;
    }
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      let reply;
      switch (i.options.getSubcommand()) {
        case "join": reply = await join(i.guild); break;
        case "on": reply = await startLive(); break;
        case "off": stopAudio(); reply = "停止しました。"; break;
        case "leave": leave(); reply = "退出しました。"; break;
        case "ex": reply = await playEx(i.options.getString("clip", true)); break;
        case "list": {
          const names = await listClips();
          reply = names.length ? names.slice(0, 30).join(", ") +
            (names.length > 30 ? `（先頭30件、全${names.length}件）` : "") :
            "EXがありません。プロジェクトの ex フォルダーに WAV を置いてください。";
          break;
        }
        case "status":
          reply = `接続: ${connection?.state.status ?? "未接続"} / 音声: ${relay ? "変換中" : exPlaying ? "EX再生中" : "停止"}` +
            `\nRVCの直近の処理時間: ${relay?.lastMs ?? "未計測"}${relay?.lastMs == null ? "" : " ms"}（携帯回線の遅延は含まない）` +
            (relay ? `\n受信パケット: ${relay.receivedPackets} / 変換応答: ${relay.convertedChunks} / 音量が検出された変換: ${relay.audibleChunks}` : "") +
            (relay ? `\n遅延で破棄したデータ（入力チャンク・出力フレームの合計）: ${relay.dropped}` : "") +
            (lastFailure ? `\n前回停止: ${lastFailure}` : "");
          break;
        default: reply = "不明な操作です。";
      }
      await i.editReply(reply);
    } catch (error) {
      const message = error instanceof CommandError || error instanceof RvcError || error instanceof ClipError
        ? error.message : "操作に失敗しました。接続・権限・VCClientの状態を確認してください。";
      await i.editReply(message).catch(() => {});
    }
  });

  client.once(Events.ClientReady, async () => {
    try {
      const guild = await client.guilds.fetch(config.guildId);
      await guild.commands.create(command.toJSON());
      console.log("準備完了。専用VCに入って /voice join を実行してください。");
    } catch {
      console.error("専用サーバーにコマンドを登録できません。IDと招待方法を確認してください。");
      leave();
      client.destroy();
      process.exitCode = 1;
    }
  });

  client.on(Events.Error, () => {
    lastFailure = "Discord 接続でエラーになったため音声を停止しました。";
    leave();
  });
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { leave(); client.destroy(); });
  return client.login(config.token);
}

try {
  await start(readConfig());
} catch (error) {
  console.error(error instanceof Error && /[ぁ-んァ-ヶ一-龯]/.test(error.message)
    ? error.message : "Botの起動に失敗しました。.env とDiscordの接続を確認してください。");
  process.exitCode = 1;
}
