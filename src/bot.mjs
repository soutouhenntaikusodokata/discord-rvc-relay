import { ChannelType, Client, Events, GatewayIntentBits, MessageFlags, REST, Routes } from "discord.js";
import { readConfig } from "./config.mjs";
import { Converter } from "./converter.mjs";
import { SpeechService, speechText } from "./speech.mjs";
import { SettingsStore } from "./settings.mjs";
import { GuildSession, CommandError, isManager } from "./guild-session.mjs";
import { commands, inviteUrl, canReadToRoom } from "./commands.mjs";
import { listClips, loadClip } from "./audio.mjs";

async function start(config) {
  const rest = new REST({ version: "10" }).setToken(config.token);
  const app = await rest.get(Routes.oauth2CurrentApplication());
  const contentEnabled = Boolean(app.flags & (1 << 18) || app.flags & (1 << 19));
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (contentEnabled) intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  const client = new Client({ intents });
  const store = new SettingsStore();
  await store.load();
  if (config.guildId && config.channelId && !store.get(config.guildId)) {
    await store.set(config.guildId, { textId: config.channelId, voiceId: config.channelId, mode: "rvc", auto: false });
  }
  const converter = new Converter(config.baseUrl);
  const speech = new SpeechService(config, converter);
  const sessions = new Map();
  function session(guild) {
    if (!sessions.has(guild.id)) {
      if (sessions.size >= 8) {
        const idle = [...sessions].find(([, s]) => !s.connection && !s.processing);
        if (!idle) throw new CommandError("このPCの同時接続上限は8サーバーです。少し待ってください。");
        sessions.delete(idle[0]);
      }
      sessions.set(guild.id, new GuildSession(client, guild, config, store, converter, speech));
    }
    return sessions.get(guild.id);
  }
  function manager(member) {
    if (!isManager(member)) throw new CommandError("この設定には「サーバー管理」権限が必要です。");
  }
  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isChatInputCommand() || !["voice", "tts"].includes(i.commandName) || !i.inGuild()) return;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const member = await i.guild.members.fetch(i.user.id);
      const sub = i.options.getSubcommand();
      const yomiage = i.commandName === "voice" && i.options.getSubcommandGroup(false) === "yomiage";
      if (i.commandName === "voice" && sub === "invite") {
        manager(member);
        await i.editReply(`サーバー管理権限のある人が、このリンクから追加できます。\n${inviteUrl(app.id)}\nチャンネル個別の拒否設定は管理者が調整してください。`);
        return;
      }
      const s = session(i.guild);
      let reply;
      if (i.commandName === "voice" && !yomiage) {
        switch (sub) {
          case "setup": {
            manager(member);
            const text = await i.guild.channels.fetch(i.options.getChannel("text", true).id);
            const voice = await i.guild.channels.fetch(i.options.getChannel("vc", true).id);
            if (![ChannelType.GuildText, ChannelType.GuildVoice].includes(text?.type) || voice?.type !== ChannelType.GuildVoice ||
                text.guildId !== i.guildId || voice.guildId !== i.guildId) throw new CommandError("このサーバーのテキストチャンネルと通常のVCを指定してください。");
            const me = await i.guild.members.fetchMe();
            if (!text.permissionsFor(me)?.has(["ViewChannel", "SendMessages"]) ||
                !voice.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak", "SendMessages"])) {
              throw new CommandError("Botにテキストの閲覧・送信、VCの閲覧・接続・発言・チャット送信を許可してください。");
            }
            await s.updateSettings({ textId: text.id, voiceId: voice.id, mode: store.get(i.guildId)?.mode ?? "rvc", auto: false });
            reply = "設定しました。指定のVCに入り /voice join。文章は /tts say、通常投稿の自動読み上げは /tts on、VC全員の発言を変換するには /voice on。";
            break;
          }
          case "join": reply = await s.join(member); break;
          case "on": reply = await s.startLive(member); break;
          case "off": s.requireReady(member); s.requireController(member); s.stop(); reply = "変換と再生を停止しました。"; break;
          case "leave": s.requireMember(member); s.requireController(member); s.leave(); reply = "退出しました。"; break;
          case "status": s.requireMember(member); reply = s.status() + `\n通常投稿を読む権限 ${contentEnabled ? "有効" : "Message Content Intentの有効化が必要"}`; break;
          case "list": {
            s.requireMember(member);
            reply = (await listClips()).slice(0, 30).join(", ") || "EXボイスがありません。";
            break;
          }
          case "ex": {
            s.requireReady(member);
            const generation = s.generation;
            const pcm = await loadClip(i.options.getString("clip", true));
            if (generation !== s.generation) throw new CommandError("再生は取り消されました。");
            reply = s.enqueue(member, i.channel, { pcm });
            break;
          }
        }
      } else if (sub === "say") {
        reply = s.enqueue(member, i.channel, { text: i.options.getString("text", true) });
      } else {
        manager(member);
        if (!s.settings) throw new CommandError("先に /voice setup でチャンネルを設定してください。");
        if (sub === "on" && !contentEnabled) throw new CommandError("Developer PortalのBotページでMessage Content Intentを有効にし、Botを再起動してください。/tts say は今すぐ使えます。");
        const settings = { ...s.settings };
        if (sub === "mode") settings.mode = i.options.getString("voice", true);
        else settings.auto = sub === "on";
        await s.updateSettings(settings, { disconnect: false });
        reply = sub === "mode" ? `読み上げの声を ${settings.mode} にしました。VOICEVOX使用時の表記は「VOICEVOX:ずんだもん」です。` :
          settings.auto ? "自動読み上げを有効にしました。指定チャンネルの、同じVCに参加している人の投稿を読みます。未接続なら /voice join で呼んでください。" : "自動読み上げを停止しました。";
      }
      await i.editReply(reply ?? "操作を確認できませんでした。");
    } catch (error) {
      const text = /[ぁ-んァ-ヶ一-龯]/.test(error.message) ? error.message : "操作に失敗しました。接続・権限・PCの変換ソフトを確認してください。";
      if (i.deferred || i.replied) await i.editReply(text).catch(() => {});
    }
  });
  client.on(Events.MessageCreate, async (message) => {
    if (!message.inGuild() || message.author.bot || message.webhookId || message.system) return;
    const settings = store.get(message.guildId);
    if (!settings?.auto || settings.textId !== message.channelId || !speechText(message.content)) return;
    const s = sessions.get(message.guildId);
    if (!s?.connection || s.relay || !s.room?.members.has(message.author.id)) return;
    if (!canReadToRoom(message.channel, s.room, client.user.id)) return;
    try { s.enqueue(s.room.members.get(message.author.id), message.channel, { text: message.content }); }
    catch { /* Automatic traffic is bounded without generating reply storms. */ }
  });
  client.on(Events.VoiceStateUpdate, (before, after) => sessions.get(after.guild.id)?.voiceChanged(before, after));
  client.on(Events.ChannelUpdate, (_before, after) => {
    const s = after.guildId && sessions.get(after.guildId);
    if (s && [s.settings?.textId, s.settings?.voiceId].includes(after.id)) s.stop("チャンネル設定が変更されたため停止しました。");
  });
  client.on(Events.ChannelDelete, (channel) => {
    const s = channel.guildId && sessions.get(channel.guildId);
    if (s && [s.settings?.textId, s.settings?.voiceId].includes(channel.id)) s.leave("設定チャンネルが削除されました。");
  });
  client.on(Events.GuildRoleUpdate, (_before, role) => {
    sessions.get(role.guild.id)?.stop("ロール権限が変更されたため停止しました。");
  });
  const remove = (guild) => { sessions.get(guild.id)?.leave("サーバーとの接続が終了しました。"); sessions.delete(guild.id); };
  client.on(Events.GuildUnavailable, remove);
  client.on(Events.GuildDelete, remove);
  client.on(Events.Error, () => { for (const s of sessions.values()) s.leave("Discord接続エラーのため停止しました。"); });
  client.once(Events.ClientReady, async () => {
    try {
      for (const guild of client.guilds.cache.values()) await guild.commands.set(commands);
      await client.application.commands.set(commands);
      console.log(`準備完了。管理者は /voice setup を実行してください。自動読み上げIntent ${contentEnabled ? "有効" : "無効・/tts say は利用可能"}。`);
    } catch {
      console.error("Discordコマンドの登録に失敗しました。招待と権限を確認してください。");
      for (const s of sessions.values()) s.leave();
      client.destroy(); process.exitCode = 1;
    }
  });
  client.on(Events.GuildCreate, (guild) => { guild.commands.set(commands).catch(() => console.warn("新規サーバーへのコマンド登録に失敗しました。")); });
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => {
    for (const s of sessions.values()) s.leave();
    client.destroy();
  });
  await client.login(config.token);
}

try { await start(readConfig()); }
catch (error) {
  console.error(/[ぁ-んァ-ヶ一-龯]/.test(error.message) ? error.message : "Botの起動に失敗しました。トークンとDiscordのIntent設定を確認してください。");
  process.exitCode = 1;
}
