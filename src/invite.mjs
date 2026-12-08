import { REST, Routes } from "discord.js";
import { readConfig } from "./config.mjs";
import { inviteUrl } from "./commands.mjs";

try {
  const app = await new REST({ version: "10" }).setToken(readConfig().token).get(Routes.oauth2CurrentApplication());
  console.log(inviteUrl(app.id));
  if (!app.bot_public) console.log("Developer PortalのPublic Botを有効にすると、ほかの管理者も招待できます。");
} catch {
  console.error("招待リンクを作れませんでした。.env のBotトークンと接続を確認してください。");
  process.exitCode = 1;
}
