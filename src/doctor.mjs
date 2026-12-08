import OpusScript from "opusscript";
import { generateDependencyReport } from "@discordjs/voice";
import { readConfig } from "./config.mjs";
import { RvcClient } from "./rvc.mjs";

try {
  const config = readConfig();
  console.log(generateDependencyReport());
  const codec = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  try {
    if (codec.decode(codec.encode(Buffer.alloc(3840), 960)).length !== 3840) {
      throw new Error("Opus の往復検査に失敗しました。");
    }
  } finally {
    codec.delete();
  }
  console.log("Opus コーデック: OK");
  await new RvcClient(config.baseUrl).check();
  console.log("VCClient 設定: OK（48 kHz、RVC、録音・パススルーなし）");
  const response = await fetch(new URL("/version", config.ttsUrl), { signal: AbortSignal.timeout(3000), redirect: "error" });
  if (!response.ok) throw new Error("VOICEVOX Engineの起動とポートを確認してください。");
  await response.body?.cancel();
  console.log("VOICEVOX Engine: OK（読み上げに利用可能）");
} catch (error) {
  console.error(error instanceof Error && /[ぁ-んァ-ヶ一-龯]/.test(error.message)
    ? error.message : "ローカルの動作確認に失敗しました。.env と VCClient が正しいか確認してください。");
  process.exitCode = 1;
}
