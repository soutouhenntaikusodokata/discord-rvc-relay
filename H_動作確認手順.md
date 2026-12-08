# Discord RVC Relay 動作確認手順

PCでVCClientとBotを起動します。文章読み上げにはVOICEVOX Engineも必要です。

## 全員の声を変換する

1. 管理者が /voice setup でtextとVCを指定します。旧設定を移行済みなら省略できます。
2. 指定VCに入り /voice join → /voice on。VCチャットに「人間全員の発言をRVC変換中」が出ることを確認します。
3. 1人目が話し、変換声が戻るか確認します。/voice status の受信・変換・有音出力が増えるか確認します。
4. 2人目が参加して交互に話します。2人目の操作なしで変換されることを確認します。
5. 2人同時に話します。音は混ぜて変換されるため、別々の声として明瞭に変換されるとは限りません。
6. 片方が退出・ミュートしても、残った人の変換が続くことを確認します。
7. /voice off → /voice on で再開。停止前の声が遅れて再生されないことを確認します。
8. /voice leave で退出させます。

同じVCの人には元の声も届きます。スピーカーからマイクへの回り込みを避けるため、初回はイヤホンで試します。

## 文章を読み上げる

通常投稿の読み上げは管理者が `/voice yomiage on` で有効、`/voice yomiage off` で無効にできます。既存の `/tts on`・`/tts off` も同じ機能です。切り替え時に再生・待ち行列・LIVEは停止しますが、BotのVC接続は維持します。

1. LIVE中なら /voice off。設定textで /tts say text:こんにちは。
2. 管理者が /tts mode voice:voicevox → /voice join → /tts say でずんだもんを確認します。
3. /tts mode voice:rvc → /voice join → /tts say で現在のRVCモデルを通した声を確認します。
4. 管理者が /tts on → /voice join。そのVCにいる人が設定textへ投稿し、順番に読まれることを確認します。
5. VCにいない人の投稿やBotの投稿が読まれないことを確認します。
6. /voice off で再生と待ちを停止。自動受付も止めるなら /tts off を使います。

通常投稿だけ読めない場合は /voice status のIntentを確認します。自分で別のBotを作った場合はDeveloper Portal → 対象アプリ → Bot → Privileged Gateway Intents → Message Content Intentをオンにして保存し、Botを再起動します。

## 別サーバーへ追加する

管理者が /voice invite のリンクを開き追加先を選びます。最初から閲覧・送信・接続・発言を要求します。追加先管理者が /voice setup を実行します。

同じBotを複数サーバーに接続できますが、RVCのLIVE変換はPC全体で1VCまでです。2つ目のVCの /voice on は使用中と表示され、既存の変換を奪わないことを確認します。文章の生成はPC全体で順番待ちです。

## 音が出ない場合

/voice status で未接続なら /voice join。LIVE停止なら /voice on。受信数が増えない場合は入力先とミュートを確認します。受信が増えて有音出力が増えない場合はVCClientのモデル・GPU状態を確認します。

読み上げだけ失敗する場合は npm run doctor。VOICEVOX Engineが起動しているか確認します。変換機エラー後はVCClientを確認してBotを再起動します。最初のRVC処理はモデル準備で時間がかかる場合があります。

## 確認範囲

2026-12-09のローカル検証では、自動検査17件、VOICEVOXとRVCの音声生成、Opusの往復処理を確認しました。実Discordで2人同時に話す試験、携帯回線・会場のスピーカーによる試験は別途必要です。
