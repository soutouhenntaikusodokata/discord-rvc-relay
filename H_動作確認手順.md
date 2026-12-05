# Discord RVC Relay 動作確認手順

iPhoneのDiscordから自分の声を送り、Windows PCでRVC変換し、同じボイスチャンネル（VC）にBotの声として返します。**最初はイヤホンで、EX（定型音声）→ RVC → 停止の順**に試します。EXには短いテスト音を使えるので、声モデルの準備前でもDiscord側の再生を確認できます。

## 1. 初回だけ準備する

1. Discord Developer Portalでアプリを作り、BotページでBotトークンを取得します。Installationでサーバーへのインストールを設定し、`bot` と `applications.commands` を付けてテスト用サーバーへ招待します。Botに必要な権限は「チャンネルを見る」「接続」「発言」です。[Discord公式のBot作成手順](https://docs.discord.com/developers/quick-start/getting-started)
2. テスト用サーバーに通常のVCを作ります。そのVCの権限設定で `@everyone` の「チャンネルを見る」を明示的に拒否し、自分とBotには「チャンネルを見る」「接続」を許可します。Botには「発言」も許可します。スラッシュコマンドは、同じサーバーで自分とBotが使えるテキストチャンネルに入力します。
3. Discordの「設定 → 詳細設定 → 開発者モード」をオンにし、サーバー名、作ったVC名、自分のユーザー名からそれぞれのIDをコピーします。[Discord公式のID確認手順](https://support.discord.com/hc/ja/articles/206346498)
4. プロジェクトフォルダーをエクスプローラーで開き、アドレス欄に `powershell` と入力して Enter を押します。依存関係をまだ入れていない場合は `npm ci` を実行します。次を実行して設定を開きます。

   ```powershell
   if (-not (Test-Path -LiteralPath '.env')) { Copy-Item .env.example .env }
   notepad .env
   ```

| 設定名 | 入れる値 |
| --- | --- |
| `DISCORD_TOKEN` | Botページのトークン。PC上の `.env` にだけ貼り付ける |
| `DISCORD_GUILD_ID` | テスト用サーバーのID |
| `DISCORD_VOICE_CHANNEL_ID` | 手順2で作った非公開VCのID |
| `DISCORD_OWNER_ID` | iPhoneのDiscordで使う自分のユーザーID |
| `RVC_URL` | 既定は `http://127.0.0.1:18888`。VCClientが別ポートで動く場合はポート番号を合わせる |
| `RVC_CHUNK_MS` | 旧API用。最初は `100`。VCClient v2ではモデル指定の処理単位を自動使用 |

## 2. iPhoneでテスト音を聞く

1. `ex/test-tone.wav` があればそのまま使います。ファイルが無い環境では、FFmpegが使えるPowerShellで次のコマンドを実行すると、約0.6秒のテスト音を作れます。

   ```powershell
   ffmpeg -hide_banner -loglevel error -n -f lavfi -i "sine=frequency=523:sample_rate=48000:duration=0.6" -af "volume=0.25,afade=t=out:st=0.5:d=0.1" -ac 1 -c:a pcm_s16le "ex/test-tone.wav"
   ```

2. PCで `npm start` を実行し、ターミナルに「準備完了」が出るまで待ちます。起動中はこの画面を開いておきます。
3. iPhoneにイヤホンを接続し、自分だけの状態で専用VCに入ります。自分のマイクはミュート、スピーカーミュートは解除します。
4. iPhoneで同じサーバーのテキストチャンネルを開き、入力欄で `/voice` と打って候補を選びます。`/voice join` でBotがVCに入り、`/voice list` に `test-tone` が出ることを確認します。
5. `/voice ex` を選び、`clip` 欄に `test-tone` を入れて送信します。**イヤホンから短い音が1回聞こえれば合格**です。

## 3. RVCで自分の声を変換する

1. PCでRVC対応版のw-okada VCClientを起動し、使用できるRVCモデルを1つ選びます。入力・出力を両方 **48,000 Hz** に設定し、パススルー、録音、Server Audioをオフにします。VCClient自身のマイク変換も止めておきます。[w-okada VCClient](https://github.com/w-okada/voice-changer)
2. PCで別のPowerShellをプロジェクトフォルダーから開き、`npm run doctor` を実行します。「Opus コーデック: OK」と「VCClient 設定: OK」の両方を確認します。これはPC側の設定を調べるコマンドです。
3. iPhoneのテキスト欄で `/voice on` を送り、マイクのミュートを解除します。「こちらは変換テストです」と短く話します。**自分の声が変換され、イヤホンからBotの声で聞こえれば合格**です。聞いてから `/voice status` を送り、「変換中」、RVCの直近の処理時間、破棄数を見ます。処理時間はPC内のRVC処理の目安です。
4. `/voice off` を送り、もう一度話してもBotから声が返らず、`/voice status` が「停止」と表示されることを確認します。使い終わったら `/voice leave` でBotを退出させ、PCのターミナルで `Ctrl+C` を押します。

変換中にEXを再生すると、変換は停止します。EXが終わって変換に戻るときは `/voice on` をもう一度送ります。

## 4. 売り子用の機材で試す

1. イヤホンで合格したら、iPhoneに本番用のスピーカーを接続します。首元のマイクをスピーカーから離し、音量は小さく始めます。声が何度も繰り返される、またはハウリングしたら、iPhoneのマイクをミュートしてスピーカーの音量も下げます。
2. Wi-Fiと携帯回線でそれぞれ「ありがとうございます」などを話します。スピーカーから1回だけ明瞭に返るか、売り子の会話を遮るほど遅れないかを確認します。実際の遅れを測るなら、別の録音機で自分の声とスピーカーの音を両方録り、それぞれの声の立ち上がりの差を測ります。
3. 本番の接続と電源で、会話、EX、停止を繰り返します。自分がVCを抜いたときはBotが退出することも確認します。PCまたは通信が使えない場合に流すEXは、iPhoneのローカルファイルから再生できるようにしておきます。

## うまくいかないとき

| 症状 | 最初に見る場所 |
| --- | --- |
| `/voice` が候補に出ない | PCに「準備完了」が出ているか、招待時のスコープ、サーバーID、使っているテキストチャンネルでアプリコマンドを使えるかを確認 |
| `join` が通らない | iPhoneが設定したVCに入っているか、参加者が自分だけか、`@everyone` の閲覧拒否とBotの3つの権限を確認 |
| EXだけ聞こえない | `/voice list`、iPhoneの音量と出力先、DiscordのBot個別音量を確認。持ち込みWAVは48 kHz、16-bit PCM、モノラルまたはステレオ、10秒以内 |
| EXは聞こえるがRVCは返らない | 一文話してから `/voice status` で受信・変換・再生の有音数を順に確認。最初に0のままの箇所が、マイク・RVC・再生のどこかを切り分ける |
| 声が途切れ、破棄数が増える | RVCの処理時間と回線を確認。旧APIは `RVC_CHUNK_MS` を100から120に変えて再試験。v2ではモデルやVCClientの処理設定を確認 |

「再生に渡した有音」は、BotがDiscord向けに用意した20ミリ秒単位の音声です。イヤホンに届いたかは実際に聞いて確かめます。音量の表示は各区間で測った最大の平均音量（RMS）で、0 dBFSに近いほど大きくなります。「直前の変換」は停止前の値です。

## GitHubへ公開する前の確認

- EX・RVC変換・停止について、iPhoneでの試験結果を残します。手元のスピーカーと回線での結果も添えると、どの構成で使えたか分かります。
- `npm test` を実行し、`git status --short` と `git diff --cached --name-only` で公開候補を確認します。`.env`、トークン、モデル、元音声、ログは手元で管理します。配布コードの条件は [LICENSE](LICENSE) を確認してください。
