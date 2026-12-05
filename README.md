# Discord RVC Relay

iPhoneなどから非公開のDiscordボイスチャンネルに入り、Windows PCで自分の声をRVC変換して、Botの声として同じチャンネルへ返す試作品です。PC側の仮想マイクは不要です。EXボイスも同じBotからワンショットで再生できます。

現在の対象は **1台のPC、1つの非公開VC、1人の利用者**です。Botと設定したユーザー以外が入ると停止して退出します。この制限は、第三者の音声を意図せず扱わないためのものです。

初めて試すときは [動作確認手順](H_動作確認手順.md) に沿って、iPhoneでテスト音の再生、RVC変換、停止を順に確認できます。

利用者向けには [仕組みと動作状況](H_仕組みと動作状況.md) に、音声の流れと現在の試作状況をまとめています。

## 1. PCでRVCの準備

- Node.js 24.17以降を用意します。
- [w-okada VCClient](https://github.com/w-okada/voice-changer) のうち、**RVC対応と案内されているWindows版**を起動し、利用できるRVCモデルを選びます。配布版や設定によって互換性が異なります。RVCや声モデルは同梱していません。
- VCClientの入出力を **48,000 Hz** にします。**Server Audio、パススルー、録音、音声ブロードキャストをオフ**にします。Botはループバック上で、VCClient v2のチャンク変換APIと、従来の `/info`・`/test` に対応しています。VCClientの管理画面をインターネットへ公開したり、ルーターでポート転送したりする必要はありません。
- 手元で音が出ることを確認したら、VCClient自身のマイク変換を停止しておきます。Botと同時に音声を渡すと、変換器の前後の音が混ざる可能性があります。試用中は別クライアントからVCClientの設定やモデルを変更しないでください。

## 2. Discordに自分専用のBotとVCを作る

1. [Discord Developer Portal](https://discord.com/developers/applications) の **New Application** で、この試作用のアプリを新規作成します。
2. **Bot** ページでトークンを取得します。トークンは**パスワード相当**です。後述のPC上の `.env` にだけ貼ります。チャット、スクリーンショット、GitHubに載せないでください。漏れた場合はポータルで再発行します。
3. **Installation** または **OAuth2 → URL Generator** でサーバーへの招待リンクを作成します。スコープは `bot` と `applications.commands`、Botの権限は **View Channel / Connect / Speak**。管理者権限や特権インテントは不要です。テスト用サーバーを1つ選び、Botを招待します。
4. テストサーバーに通常のボイスチャンネルを作ります。チャンネルの権限で **@everyoneの「チャンネルを見る」を拒否**し、自分とBotだけに閲覧・接続を許可します。Botには発言も許可します。管理権限を持つ人などが参加した場合も、Botは停止します。
5. Discordで **設定 → 詳細設定 → 開発者モード** をオンにします。サーバー、専用VC、自分のユーザー名を右クリックしてそれぞれのIDをコピーします。

## 3. Windowsで起動する

リポジトリを開き、PowerShellで以下を実行します。

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
```

既存の `.env` がある場合はコピーせず、編集だけします。手順2の値を設定してください。

| 項目 | 入れるもの |
|---|---|
| `DISCORD_TOKEN` | Developer PortalのBotトークン |
| `DISCORD_GUILD_ID` | テストサーバーのID |
| `DISCORD_VOICE_CHANNEL_ID` | 非公開VCのID |
| `DISCORD_OWNER_ID` | あなたのユーザーID |
| `RVC_URL` | PC内のVCClientのHTTPアドレス。例：`http://127.0.0.1:18888` |
| `RVC_CHUNK_MS` | 旧API用。最初は100。v2では選択したモデルが要求する処理単位を自動使用します。 |
| `RVC_OUTPUT_GAIN_DB` | 変換後の声が小さいときの音量補正。既定は0。0〜12 dB。EXの音量は別です。 |

```powershell
npm run doctor
npm start
```

`doctor` はDiscordに接続せず、OpusとローカルVCClientの設定を確認します。2回目からはプロジェクト内の `Start-Bot.cmd` を開いても起動できます。起動したBotを止めるにはターミナルで `Ctrl+C`。秘密情報を端末に表示する機能はありません。

## 4. iPhoneで使う

1. iPhoneのDiscordで専用VCに入り、最初はイヤホンで試します。
2. 同じサーバーのテキスト欄で `/voice join`。この時点ではBotはマイクを購読しません。
3. `/voice on` を実行し、iPhoneのマイクをオンにして短く話します。声の戻りを確認したら `/voice off`。
4. Wi-Fiを切って携帯回線で同じ試験を行います。左右の音声経路が想定どおりなら、有線スピーカーを小音量で試します。手元でのマイクミュートもすぐ使えるようにします。

| コマンド | 動作 |
|---|---|
| `/voice join` | 専用VCに接続。変換はまだオフ |
| `/voice on` | 現在選択しているRVCモデルで変換開始 |
| `/voice off` | 変換とEX再生を停止、待機中の音声も破棄 |
| `/voice status` | 接続状態と、受信・変換・再生の音量、処理時間、破棄数を表示。停止後もBotを再起動するまで直前の値を確認できる |
| `/voice list` | EXのファイル名を確認 |
| `/voice ex clip:hello` | `ex/hello.wav` を1回再生。LIVEは停止し、再開は `/voice on` |
| `/voice leave` | 停止して専用VCから退出 |

EXは `ex/` に **48 kHz、PCM 16-bit、モノラルまたはステレオ、10秒以内のWAV** を置きます。ファイル名は英数字・ハイフン・アンダースコアで、例は `hello.wav`。回線が落ちたときのため、会場に流せる音声はiPhoneにもローカル保存しておくと再生できます。収録済みの台詞や音声モデルは、用途に応じて権利を確認してください。

## トラブル時

- **コマンドが出ない**：ターミナルの「準備完了」、Botの招待スコープ、サーバーIDを確認します。
- **入れない**：自分が設定したVCにいるか、VCが非公開か、他の人やBotがいないかを確認します。
- **音が戻らないとき**は、一文話してから `/voice status` を開きます。「未接続」なら `/voice join` → `/voice on`。「変換中」で受信の有音数が0ならマイクとミュートを、入力に音があり変換後だけ静かならVCClientのモデルと入力設定を確認します。再生の有音数も増えていれば、DiscordのBot個別音量とイヤホン・スピーカーの出力先を確認します。
- **音がぶつ切り**：VCClientの処理時間と破棄数を確認し、まずローカルでRVCの設定を見直します。旧APIの場合は `RVC_CHUNK_MS` を増やしてBotを再起動し、音切れと遅れを比較します。v2の処理単位は選択したモデルに依存します。
- **本番前**：自分の声がスピーカーに戻るまでの時間、同じセリフが何度も回り込まないか、`/voice off` が効くかを、実際の機材と回線で確認します。

## データと公開

- Botは指定された本人だけの音声を処理し、音声をファイルに保存しません。Discordを経由する通信と、手元のPCでの変換が発生します。VCClientは `127.0.0.1` にだけバインドし、録音はオフにします。Botは開始時と動作中にVCClientの設定を点検し、不適合を検出すると停止します。試験中は他のアプリやブラウザーからVCClientの設定を変えないでください。
- `.env`、モデル、音声素材は `.gitignore` に設定済みです。公開前に `git status` と `git diff --cached` を確認してください。
- 同じVCの他の人に対して元の発言を置き換える機能はありません。公開する場合も、Botアカウントを使い、対応する音声ライブラリとDiscordの規約を確認します。
- `npm test` はWindows上でも動くローカル検査です。実際のDiscordと声モデルを使った試験は別途必要です。
- 音声変換はPC上の [VCClient](https://github.com/w-okada/voice-changer) のHTTP APIを使用します。音声の受信は [discord.js voice](https://discord.js.org/docs/packages/voice/0.19.2) の機能で、Discordの仕様変更に対する安定性は保証されていません。

## ライセンス

このリポジトリの自作コードは、PolyForm Noncommercial 1.0.0の条件で非営利利用・改変・再配布できます。VCClient、依存ライブラリ、声モデル、音声素材にはそれぞれの条件が適用されます。[LICENSE](LICENSE)
