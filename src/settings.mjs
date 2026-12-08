import { readFile, mkdir, writeFile, rename } from "node:fs/promises";

const id = (value) => /^\d{17,20}$/.test(value ?? "");
export class SettingsStore {
  constructor(file = new URL("../data/guilds.json", import.meta.url)) {
    this.file = file;
    this.guilds = {};
    this.saving = Promise.resolve();
  }
  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8"));
      if (data.version !== 1 || !data.guilds || typeof data.guilds !== "object") throw new Error("format");
      for (const [guild, value] of Object.entries(data.guilds)) {
        if (!id(guild) || !id(value.textId) || !id(value.voiceId) ||
            !["rvc", "voicevox"].includes(value.mode) || typeof value.auto !== "boolean") throw new Error("format");
      }
      this.guilds = data.guilds;
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("サーバー設定を読み込めません。data/guilds.json を確認してください。");
    }
  }
  get(guild) { return this.guilds[guild]; }
  set(guild, value) {
    if (!id(guild) || !id(value.textId) || !id(value.voiceId)) throw new Error("Invalid guild settings");
    const operation = this.saving.catch(() => {}).then(async () => {
      const next = { ...this.guilds, [guild]: { ...value } };
      await mkdir(new URL(".", this.file), { recursive: true });
      const temp = new URL(this.file.href + ".tmp");
      await writeFile(temp, JSON.stringify({ version: 1, guilds: next }, null, 2), { mode: 0o600 });
      await rename(temp, this.file);
      this.guilds = next;
    });
    this.saving = operation;
    return operation;
  }
}
