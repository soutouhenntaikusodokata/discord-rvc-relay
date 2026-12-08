import { Readable } from "node:stream";
import { PermissionFlagsBits } from "discord.js";
import { AudioPlayerStatus, EndBehaviorType, NoSubscriberBehavior, StreamType, VoiceConnectionStatus,
  createAudioPlayer, createAudioResource, entersState, joinVoiceChannel } from "@discordjs/voice";
import OpusScript from "opusscript";
import { MONO_FRAME, STEREO_FRAME, createLiveOpusStream } from "./audio.mjs";
import { LiveRelay } from "./live.mjs";
import { InputMixer } from "./mixer.mjs";
import { canReadToRoom } from "./commands.mjs";

export class CommandError extends Error {}
export const isManager = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));

export class GuildSession {
  constructor(client, guild, config, store, converter, speech) {
    Object.assign(this, { client, guild, config, store, converter, speech });
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
    this.generation = 0;
    this.captures = new Map();
    this.queue = [];
    this.abort = new AbortController();
    this.lastFailure = "";
    this.player.on("error", () => this.stop("Discord音声の再生に失敗しました。"));
    this.player.on(AudioPlayerStatus.Idle, () => {
      if (this.relay) this.stop("LIVE再生が終了しました。/voice on で再開できます。");
    });
  }
  get settings() { return this.store.get(this.guild.id); }
  get room() { return this.client.channels.cache.get(this.settings?.voiceId); }
  async updateSettings(settings, { disconnect = true } = {}) {
    if (this.changingSettings) throw new CommandError("設定を保存中です。少し待ってください。");
    this.changingSettings = true;
    if (disconnect) this.leave();
    else this.stop();
    try { await this.store.set(this.guild.id, settings); }
    finally { this.changingSettings = false; }
  }
  requireMember(member) {
    if (this.changingSettings) throw new CommandError("設定を保存中です。少し待ってください。");
    if (!this.settings) throw new CommandError("管理者が /voice setup でテキストチャンネルとVCを設定してください。");
    if (member.voice.channelId !== this.settings.voiceId) throw new CommandError("設定されたVCに参加してから実行してください。");
  }
  requireReady(member) {
    this.requireMember(member);
    if (this.connection?.state.status !== VoiceConnectionStatus.Ready) throw new CommandError("先に /voice join を実行してください。");
  }
  requireController(member) {
    if (!isManager(member) && member.id !== this.controller) throw new CommandError("開始した人か、サーバー管理権限のある人が操作してください。");
  }
  async join(member) {
    this.requireMember(member);
    const generation = this.generation;
    const voiceId = this.settings.voiceId;
    if (this.connection?.state.status === VoiceConnectionStatus.Ready) return "接続済みです。/tts say で読み上げ、/voice on でVC全員の音声変換を開始できます。";
    if (this.connection) throw new CommandError("接続処理中です。少し待ってください。");
    const room = await this.guild.channels.fetch(voiceId);
    const me = await this.guild.members.fetchMe();
    if (generation !== this.generation || voiceId !== this.settings?.voiceId || this.changingSettings) throw new CommandError("接続は取り消されました。");
    if (!room.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) throw new CommandError("BotにVCの閲覧・接続・発言を許可してください。");
    this.requireMember(member);
    if (this.connection) throw new CommandError("接続処理中です。");
    this.controller = member.id;
    const connection = joinVoiceChannel({ guildId: this.guild.id, channelId: room.id,
      adapterCreator: this.guild.voiceAdapterCreator, selfDeaf: false, selfMute: false });
    this.connection = connection;
    const disconnected = () => { if (this.connection === connection) this.leave("Discordとの音声接続が終了しました。"); };
    connection.on(VoiceConnectionStatus.Disconnected, disconnected);
    connection.on(VoiceConnectionStatus.Destroyed, disconnected);
    connection.on("error", disconnected);
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15000);
      if (generation !== this.generation || this.connection !== connection) throw new CommandError("接続は取り消されました。");
      this.requireMember(member);
      connection.subscribe(this.player);
    } catch (error) {
      if (this.connection === connection) this.leave();
      throw error instanceof CommandError ? error : new CommandError("VCに接続できません。権限と回線を確認してください。");
    }
    return "接続しました。/tts say で文章を読み上げます。/voice on はVC内の人間全員の発言を変換します。";
  }
  stop(reason = "") {
    this.generation++;
    this.abort.abort();
    this.abort = new AbortController();
    clearInterval(this.guard);
    const relay = this.relay;
    this.relay = undefined;
    if (relay) this.lastStats = { received: this.mixer.received, converted: relay.convertedChunks,
      audible: relay.audiblePlayedFrames, dropped: relay.dropped + this.mixer.dropped, ms: relay.lastMs };
    relay?.close();
    if (this.speakingListener) this.connection?.receiver.speaking.off("start", this.speakingListener);
    this.speakingListener = undefined;
    for (const id of [...this.captures.keys()]) this.removeSpeaker(id);
    this.mixer?.clear();
    const lease = this.lease;
    this.lease = undefined;
    this.settling = lease?.release() ?? this.settling;
    this.queue.length = 0;
    this.player.stop(true);
    this.stream?.destroy();
    this.stream = undefined;
    if (reason) this.lastFailure = reason;
  }
  leave(reason = "") {
    this.stop(reason);
    const connection = this.connection;
    this.connection = undefined;
    if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
  }
  removeSpeaker(id) {
    const capture = this.captures.get(id);
    this.captures.delete(id);
    capture?.stream.destroy();
    capture?.decoder.delete();
    this.mixer?.remove(id);
  }
  addSpeaker(id, generation) {
    const member = this.room?.members.get(id);
    if (!this.relay || generation !== this.generation || this.captures.has(id) ||
        !member || member.user.bot || member.voice.mute || member.voice.suppress) return;
    const stream = this.connection.receiver.subscribe(id, { end: { behavior: EndBehaviorType.Manual } });
    const decoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
    this.captures.set(id, { stream, decoder });
    stream.on("data", (packet) => {
      if (generation !== this.generation) return;
      const current = this.room?.members.get(id);
      if (!current || current.user.bot || current.voice.mute || current.voice.suppress) return;
      try {
        const payload = Buffer.isBuffer(packet) ? packet : packet.payload;
        this.mixer.push(id, decoder.decode(Buffer.from(payload)));
      } catch { this.stop("受信音声を復号できませんでした。/voice on で再開してください。"); }
    });
    stream.on("error", () => { if (generation === this.generation) this.removeSpeaker(id); });
    stream.on("end", () => { if (generation === this.generation) this.removeSpeaker(id); });
  }
  async startLive(member) {
    this.requireReady(member);
    this.requireController(member);
    if (this.processing || this.queue.length) throw new CommandError("読み上げ中です。/voice off で停止してから開始してください。");
    this.stop();
    const generation = this.generation;
    await this.settling;
    if (generation !== this.generation) throw new CommandError("開始は取り消されました。");
    const lease = this.converter.acquire(this.guild.id);
    this.lease = lease;
    try {
      const settings = await lease.check();
      const chunkMs = settings.chunkMs ?? this.config.chunkMs;
      await lease.prepare(MONO_FRAME * (chunkMs / 20));
      if (generation !== this.generation) throw new CommandError("開始は取り消されました。");
      this.requireReady(member);
      this.lastFailure = "";
      const notice = "このVCで人間全員の発言をRVC変換中です。参加・退出に追従します。同時発話はミックスされます。停止は /voice off。";
      await this.room.send({ content: notice, allowedMentions: { parse: [] } });
      if (generation !== this.generation) throw new CommandError("開始は取り消されました。");
      this.mixer = new InputMixer();
      this.relay = new LiveRelay(lease, chunkMs, () => this.stop("RVC変換に失敗しました。VCClientを確認してください。"), this.config.outputGainDb);
      for (const human of this.room.members.values()) this.addSpeaker(human.id, generation);
      this.speakingListener = (id) => this.addSpeaker(id, generation);
      this.connection.receiver.speaking.on("start", this.speakingListener);
      this.stream = createLiveOpusStream(() => {
        if (generation !== this.generation || !this.relay) return null;
        this.relay.receive(this.mixer.frame());
        return this.relay.frame();
      });
      this.player.play(createAudioResource(this.stream, { inputType: StreamType.Opus, silencePaddingFrames: 0 }));
      let checking = false;
      this.guard = setInterval(async () => {
        if (checking || generation !== this.generation) return;
        checking = true;
        try {
          const now = await lease.check();
          if (generation !== this.generation) return;
          if (now.model !== settings.model || now.chunkMs !== settings.chunkMs) this.stop("RVCモデルが変更されたため停止しました。");
        } catch { if (generation === this.generation) this.stop("RVC設定を確認できず停止しました。"); }
        finally { checking = false; }
      }, 3000);
      return notice;
    } catch (error) {
      if (this.lease === lease) this.stop();
      await lease.release();
      throw error;
    }
  }
  enqueue(member, textChannel, item) {
    this.requireReady(member);
    if (textChannel.id !== this.settings.textId) throw new CommandError("管理者が設定した読み上げチャンネルで実行してください。");
    if (this.relay || this.lease) throw new CommandError("LIVE変換中です。/voice off で停止してから読み上げてください。");
    if (!canReadToRoom(textChannel, this.room, this.client.user.id)) throw new CommandError("VCの全参加者が読めるチャンネルから実行してください。");
    if (this.queue.length >= 5) throw new CommandError("このサーバーの読み上げ待ちは5件までです。");
    this.queue.push({ ...item, textId: textChannel.id, requester: member.id });
    void this.drain();
    return "読み上げキューに追加しました。";
  }
  async drain() {
    if (this.processing) return;
    this.processing = true;
    const generation = this.generation;
    const signal = this.abort.signal;
    try {
      while (this.queue.length && generation === this.generation) {
        const item = this.queue.shift();
        const member = this.room?.members.get(item.requester);
        const text = this.client.channels.cache.get(item.textId);
        if (!member || !canReadToRoom(text, this.room, this.client.user.id)) continue;
        try {
          const audio = item.pcm ?? await this.speech.render(item.text, this.settings.mode, signal);
          if (generation !== this.generation) break;
          // Permissions and listeners can change while synthesis is running.
          if (!this.room?.members.has(item.requester) || !canReadToRoom(this.client.channels.cache.get(item.textId), this.room, this.client.user.id)) continue;
          const frames = function* () { for (let i = 0; i < audio.length; i += STEREO_FRAME) yield audio.subarray(i, i + STEREO_FRAME); };
          this.player.play(createAudioResource(Readable.from(frames(), { objectMode: false }), { inputType: StreamType.Raw }));
          const timeout = AbortSignal.any([signal, AbortSignal.timeout(audio.length / 192 + 10000)]);
          await entersState(this.player, AudioPlayerStatus.Playing, timeout);
          await entersState(this.player, AudioPlayerStatus.Idle, timeout);
        } catch (error) {
          if (generation !== this.generation) break;
          this.lastFailure = /[ぁ-んァ-ヶ一-龯]/.test(error.message) ? error.message : "読み上げに失敗しました。";
          await text?.send({ content: this.lastFailure, allowedMentions: { parse: [] } }).catch(() => {});
        }
      }
    } finally {
      this.processing = false;
      if (this.queue.length && !this.relay) void this.drain();
    }
  }
  voiceChanged(before, after) {
    if (!this.connection) return;
    if (after.id === this.client.user.id && (after.mute || after.suppress)) {
      this.stop("Botがミュートされたため停止しました。"); return;
    }
    if (after.id === this.client.user.id && after.channelId !== this.settings.voiceId) {
      this.leave("BotのVCが変更されたため停止しました。"); return;
    }
    if (after.channelId !== this.settings.voiceId || after.mute || after.suppress) this.removeSpeaker(after.id);
    else if (this.relay) this.addSpeaker(after.id, this.generation);
    const humans = [...(this.room?.members.values() ?? [])].filter((m) => !m.user.bot);
    if (!humans.length) this.leave("参加者がいなくなったため退出しました。");
    const current = this.queue.filter((item) => item.requester !== after.id || after.channelId === this.settings.voiceId);
    this.queue = current;
    if (this.processing && !canReadToRoom(this.client.channels.cache.get(this.settings.textId), this.room, this.client.user.id)) {
      this.stop("読み上げチャンネルの閲覧権限が参加者と一致しないため停止しました。");
    }
  }
  status() {
    const stats = this.relay ? { received: this.mixer.received, converted: this.relay.convertedChunks,
      audible: this.relay.audiblePlayedFrames, ms: this.relay.lastMs, dropped: this.relay.dropped + this.mixer.dropped } : this.lastStats;
    return `接続 ${this.connection?.state.status ?? "未接続"} ／ 全員音声変換 ${this.relay ? "稼働中" : "停止"}` +
      `\n読み上げ ${this.settings?.mode ?? "未設定"} ／ 待ち ${this.queue.length}件 ／ 自動読み上げ ${this.settings?.auto ? "有効" : "無効"}` +
      (this.relay ? `\n音声受信対象 ${this.captures.size}人` : "") +
      (stats ? `\n受信 ${stats.received} ／ 変換 ${stats.converted} ／ 有音出力 ${stats.audible} ／ 破棄 ${stats.dropped} ／ 処理 ${stats.ms ?? "未計測"}ms` : "") +
      (this.lastFailure ? `\n直近のエラー ${this.lastFailure}` : "");
  }
}
