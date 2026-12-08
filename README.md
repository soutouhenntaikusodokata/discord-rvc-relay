# Discord RVC Relay

DiscordのVCにいる人間全員の声を、PC上のRVCにまとめて送り、Botの声として同じVCへ返します。文章の読み上げとEXボイス再生にも対応します。PC側の仮想マイクは不要です。

- 入退室に追従し、同時に話した声は混ぜてから1つのRVCモデルへ通します。Botの音声は変換入力から除きます。
- 読み上げはVOICEVOX単体、またはVOICEVOXで作った声を現在のRVCモデルへ変換します。
- 複数サーバーへの招待とサーバー別設定に対応します。同時接続は8サーバーまでです。
- **VCClientを共有するため、リアルタイム変換は全サーバーで同時に1つのVCだけ**です。文章の音声生成もPC全体で順番に処理します。
- 同じVCには元の発言とBotの変換声の両方が届きます。元の声を消す機能はありません。

[操作と動作確認](H_動作確認手順.md) ／ [仕組み・確認済みの範囲](H_仕組みと動作状況.md)

試作RVCモデルと学習資料は[モデル配布の説明](models/README.md)からダウンロードできます。

## PC側の準備

Node.js 24.17以降、[w-okada VCClient](https://github.com/w-okada/voice-changer)のRVC対応Windows版、文章読み上げ用のVOICEVOX Engineを用意します。モデルと音声素材は同梱しません。

VCClientは48 kHz、RVCモデル選択済み、録音・パススルー・Server Audio・ブロードキャストをオフにします。VCClient自身のマイク変換も停止し、Botだけが変換要求を送る状態にします。HTTPの待受先は127.0.0.1に限定します。ポート開放は不要です。

VOICEVOXアプリを起動するか、Windowsにインストール済みなら付属の Start-Voicevox.cmd でEngineだけを起動できます。既定の接続先は http://127.0.0.1:50021 です。既定話者の表記は「VOICEVOX:ずんだもん」です。RVC経由でもVOICEVOXを使用します。

専用のBotアプリを[Developer Portal](https://discord.com/developers/applications)で作成し、トークンをPC上の .env に設定します。通常投稿も自動で読む場合は、Botページの **Privileged Gateway Intents → Message Content Intent** をオンにして保存し、Botを再起動します。オフでも /tts say と音声変換は使えます。

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
npm run doctor
npm start
```

既存の .env は上書きしないでください。2回目以降は Start-Bot.cmd でも起動できます。

| 設定 | 内容 |
|---|---|
| DISCORD_TOKEN | 必須。Botのトークン。GitHubやチャットへ載せない |
| RVC_URL | 既定 http://127.0.0.1:18888 |
| VOICEVOX_URL | 既定 http://127.0.0.1:50021 |
| VOICEVOX_SPEAKER | 既定3。ずんだもん・ノーマル |
| RVC_CHUNK_MS | 旧API向け60～200 ms、20 ms刻み。v2はモデルの値を使用 |
| RVC_OUTPUT_GAIN_DB | RVC後の音量補正0～12 dB、既定0 |
| DISCORD_GUILD_ID / DISCORD_VOICE_CHANNEL_ID / DISCORD_OWNER_ID | 旧設定との互換用。新規設定では不要。OWNER_IDによる1人限定は廃止 |

## 招待と操作

PCで npm run invite を実行すると招待リンクが表示されます。既存サーバーでは /voice invite も使えます。サーバー管理権限を持つ人がインストールしてください。

招待で求める権限は「チャンネルを見る・メッセージを送信・接続・発言」です。Administratorは要求しません。チャンネル独自の拒否設定は管理者が別途調整します。

1. 管理者が /voice setup text:#読み上げ vc:ボイスチャンネル を実行します。VC付属チャットをtextに選んでも構いません。
2. 設定VCに入り /voice join でBotを呼びます。
3. 全員の声を変換するなら /voice on。参加者ごとの操作は不要です。
4. 文章を読むなら設定textで /tts say text:こんにちは。LIVE中は先に /voice off で止めます。

| コマンド | 動作・操作できる人 |
|---|---|
| /voice setup | 管理者がtextとVCを設定。保存時に接続・再生を終了 |
| /voice join | 設定VCの参加者がBotを呼ぶ。まだ受信しない |
| /voice on | 呼び出した人か管理者が、VCの人間全員の変換を開始 |
| /voice off | 呼び出した人か管理者が再生・変換・待ちを停止 |
| /voice leave | 呼び出した人か管理者が退出させる |
| /voice status | VC参加者が接続・受信・変換・有音出力・待ち件数を確認 |
| /voice invite | 管理者が必要権限付き招待リンクを表示 |
| /voice list、/voice ex clip:名前 | EX一覧・再生。LIVE中は先に停止する |
| /tts say text:文章 | 同じVCの参加者が、設定textから読み上げを追加 |
| /tts on、/tts off | 管理者が通常投稿の自動読み上げを設定 |
| /voice yomiage on、/voice yomiage off | /tts on・offと同じ読み上げ切り替え |
| /tts mode voice:rvc または voicevox | 管理者が読み上げの声を設定 |

読み上げのON/OFF・声の変更はVC接続を維持し、再生・LIVE・待ち行列を一度停止して反映します。未接続なら /voice join で呼んでください。自動読み上げは指定textに投稿した、同じVCの人の発言だけを読みます。VCの全聴取者にtextの閲覧権限がある場合に限ります。他Botも聴取者として権限確認します。

## 制限と保護

変換中はVCチャットへ全員変換中と表示します。後から入った人も対象です。参加者がいなくなると退出します。Botは音声をファイルに保存しません。Discordを経由する通信と、ホストPC内での処理が発生します。

読み上げは120文字、生成音声20秒以内、待ちはサーバー別5件・PC全体の音声生成待ちは8件までです。LIVEと同じVCで読み上げ・EXを同時使用できません。別VCのLIVEが変換機を使用中の場合、RVC読み上げも使用中として失敗します。

停止後に古い変換結果を再生せず、処理中の要求が終わるまで変換機を次へ渡しません。変換要求の失敗後はVCClientを確認し、Botを再起動します。サーバー設定は data/guilds.json に保存します。

読み上げ前後でキャッシュ上の閲覧権限を確認し、検知したチャンネル・ロール変更では停止します。全ての権限変更を瞬時に検出する保証はありません。読み上げ元とVCは同じ参加者が閲覧できる組み合わせにしてください。

EXは ex/ に48 kHz・PCM 16-bit・10秒以内のWAVを置きます。ファイル名は英数字・ハイフン・アンダースコアを使用します。例は hello.wav です。

## 確認と公開

npm test はローカル自動検査、npm run doctor はOpus・VCClient・VOICEVOXの点検です。実Discordの複数人発話や回線遅延の確認とは別です。音声受信はDiscordの仕様変更の影響を受けます。

.env、data/、ログ、モデル、音声素材はGit対象から除外しています。公開前に差分を確認してください。声モデル・原音・EX・VOICEVOX各話者の利用条件はそれぞれに従ってください。Botの公開は声モデルの再配布を意味しません。

## ライセンス

自作コードはPolyForm Noncommercial 1.0.0です。条件は[LICENSE](LICENSE)を参照してください。VCClient・VOICEVOX・依存ライブラリ・声モデル・音声素材にはそれぞれの条件が適用されます。
