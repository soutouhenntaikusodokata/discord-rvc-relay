import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";

const voice = new SlashCommandBuilder().setName("voice").setDescription("VCの音声変換・接続・サーバー設定").setDMPermission(false);
voice.addSubcommandGroup((g) => g.setName("yomiage").setDescription("チャットの自動読み上げを切り替える")
  .addSubcommand((s) => s.setName("on").setDescription("管理者用・自動読み上げを開始"))
  .addSubcommand((s) => s.setName("off").setDescription("管理者用・自動読み上げを停止")));
for (const [name, description] of Object.entries({
  join: "設定されたVCにBotを呼ぶ", on: "VCの人間全員の発言を変換する", off: "変換と再生を停止する",
  status: "接続・変換・読み上げキューを確認", list: "EXボイス一覧", leave: "停止してVCから退出",
  invite: "必要権限付き招待リンクを表示",
})) voice.addSubcommand((s) => s.setName(name).setDescription(description));
voice.addSubcommand((s) => s.setName("ex").setDescription("EXボイスを再生（LIVE中は停止が必要）")
  .addStringOption((o) => o.setName("clip").setDescription("ファイル名・拡張子なし").setRequired(true).setMaxLength(32)));
voice.addSubcommand((s) => s.setName("setup").setDescription("管理者用・読み上げチャンネルとVCを設定")
  .addChannelOption((o) => o.setName("text").setDescription("読む投稿のチャンネル").addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice).setRequired(true))
  .addChannelOption((o) => o.setName("vc").setDescription("音声を流すボイスチャンネル").addChannelTypes(ChannelType.GuildVoice).setRequired(true)));
const tts = new SlashCommandBuilder().setName("tts").setDescription("文章を読み上げる（VOICEVOX／RVC）").setDMPermission(false);
tts.addSubcommand((s) => s.setName("say").setDescription("入力した文章をVCへ読み上げる")
  .addStringOption((o) => o.setName("text").setDescription("120文字まで").setRequired(true).setMaxLength(120)));
for (const name of ["on", "off"]) tts.addSubcommand((s) => s.setName(name).setDescription(`管理者用・チャット自動読み上げを${name === "on" ? "開始" : "停止"}`));
tts.addSubcommand((s) => s.setName("mode").setDescription("管理者用・読み上げの声を選ぶ")
  .addStringOption((o) => o.setName("voice").setDescription("RVCは現在のVCClientモデルへ変換").setRequired(true)
    .addChoices({ name: "RVC変換（現在のモデル）", value: "rvc" }, { name: "VOICEVOX（ずんだもん）", value: "voicevox" })));
export const commands = [voice, tts].map((c) => c.toJSON());
export const invitePermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.Connect | PermissionFlagsBits.Speak;
export function inviteUrl(clientId) {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.search = new URLSearchParams({ client_id: clientId, scope: "bot applications.commands", permissions: String(invitePermissions), integration_type: "0" });
  return url.href;
}

export function canReadToRoom(text, room, botId) {
  if (!text || !room || text.guildId !== room.guildId) return false;
  const required = PermissionFlagsBits.ViewChannel;
  return [...room.members.values()].filter((m) => m.id !== botId)
    .every((m) => text.permissionsFor(m)?.has(required));
}
