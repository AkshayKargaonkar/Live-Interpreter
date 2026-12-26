// Live Interpreter – Japanese / English switch for the side panel.
// The 日本語 / EN button (top right) flips every label, hint and status in the panel.
// Works by translating the panel's own English text in place (and anything the panel
// writes later), so the rest of the code keeps using English strings.
// Transcript lines, translations, meeting notes and anything you type are never touched.
'use strict';

(() => {
  // Exact text -> Japanese
  const T = {
    // header / status
    'Start': '開始', 'Stop': '停止', 'Idle': '待機中', 'Not started': '未開始', 'Starting…': '開始中…',
    'Connecting…': '接続中…', 'Stopped': '停止しました', 'Could not start': '開始できませんでした',
    'Live': 'ライブ', 'Error — check API keys': 'エラー — APIキーを確認してください',
    'Add your Gemini API key first': '先にGemini APIキーを追加してください',
    'Preparing Whisper…': 'Whisperを準備中…', 'Whisper failed': 'Whisperの読み込みに失敗しました',
    'Whisper error — see message': 'Whisperエラー — メッセージを確認してください',
    'Input level': '入力レベル',
    // quick bar
    'From': '翻訳元', 'To': '翻訳先', 'Translate': '翻訳', 'Auto-detect': '自動検出',
    // languages
    'Japanese': '日本語', 'English': '英語', 'Hindi': 'ヒンディー語', 'Marathi': 'マラーティー語',
    'Chinese (Mandarin)': '中国語（普通話）', 'Korean': '韓国語', 'Vietnamese': 'ベトナム語', 'Thai': 'タイ語',
    'Indonesian': 'インドネシア語', 'Arabic': 'アラビア語', 'Spanish': 'スペイン語', 'French': 'フランス語',
    'German': 'ドイツ語', 'Italian': 'イタリア語', 'Portuguese': 'ポルトガル語', 'Russian': 'ロシア語', 'Turkish': 'トルコ語',
    // calendar bar
    'Calendar event for this meeting': 'この会議のカレンダー予定',
    'Which calendar event this meeting belongs to (used for the title and summary context)': 'この会議に対応するカレンダー予定（タイトルと要約の参考に使用）',
    'Which calendar event this meeting belongs to': 'この会議に対応するカレンダー予定',
    'Reload calendar': 'カレンダーを再読み込み', 'Connect Google Calendar': 'Googleカレンダーを接続',
    'No calendar event': 'カレンダーの予定なし',
    // settings
    'Settings': '設定', 'Speech recognition': '音声認識',
    'Gemini Live — cloud, needs API key': 'Gemini Live — クラウド（APIキーが必要）',
    'Whisper — offline, runs on this PC': 'Whisper — オフライン（このPCで実行）',
    'Whisper model': 'Whisperモデル',
    'Base · ~100 MB · fast, basic accuracy': 'Base · 約100 MB · 高速・標準精度',
    'Small · ~250–450 MB · good for Japanese': 'Small · 約250–450 MB · 日本語におすすめ',
    'Large v3 Turbo · ~1.3 GB · best, needs a good GPU': 'Large v3 Turbo · 約1.3 GB · 最高精度（高性能GPUが必要）',
    '🔒 Offline mode: audio and text never leave this PC. Translation uses Chrome\'s on-device translator. The model downloads once (': '🔒 オフラインモード：音声もテキストもこのPCの外に出ません。翻訳にはChromeのオンデバイス翻訳を使います。モデルは一度だけダウンロードされ（',
    'download now': '今すぐダウンロード',
    '), then works without internet.': '）、その後はインターネットなしで動作します。',
    'Gemini API keys — add up to 3; when one hits its daily limit the next takes over': 'Gemini APIキー — 最大3つまで。1つが1日の上限に達すると次のキーに自動で切り替わります',
    'Key 1 — from aistudio.google.com/apikey': 'キー1 — aistudio.google.com/apikey で取得',
    'Key 2 (optional)': 'キー2（任意）', 'Key 3 (optional)': 'キー3（任意）',
    'Audio source': '音声ソース', 'This tab': 'このタブ', 'Microphone': 'マイク', 'Tab + microphone (calls)': 'タブ＋マイク（通話）',
    'Transcript style': '文字起こしのスタイル', 'Verbatim': 'そのまま', 'Smart (clean up fillers)': 'スマート（「えー」などを除去）',
    'Translation engine': '翻訳エンジン', 'Chrome built-in (on-device, unlimited)': 'Chrome内蔵（オンデバイス・無制限）',
    'Gemini (on-device draft, then Gemini upgrade)': 'Gemini（オンデバイスの下書き → Geminiで改善）',
    'Preferred Gemini model (auto-switches when quota runs out)': '優先するGeminiモデル（上限に達すると自動で切り替え）',
    'Custom vocabulary (comma separated: names, jargon)': 'カスタム語彙（カンマ区切り：名前・専門用語）',
    'e.g. product names, people, jargon': '例：製品名、人名、専門用語',
    'Text size': '文字サイズ', 'Show original text': '原文を表示',
    'Fast mode (finalize lines on short pauses)': '高速モード（短い間で行を確定）',
    'Google Calendar — secret address in iCal format': 'Googleカレンダー — iCal形式の非公開URL',
    'Google Calendar → ⚙ Settings → your calendar → ': 'Googleカレンダー → ⚙ 設定 → 対象のカレンダー → ',
    'Integrate calendar': 'カレンダーの統合', ' → ': ' → ',
    'Secret address in iCal format': 'iCal形式の非公開URL',
    '. Outlook "publish calendar" ICS links work too. Read-only; no sign-in.': '。Outlookの「予定表の公開」ICSリンクも使えます。読み取り専用・サインイン不要。',
    'Keep meeting audio on this PC so speakers can be labelled after the meeting': '会議後に話者を識別できるよう、会議の音声をこのPCに保存する',
    'When I press Stop, label speakers and write the summary automatically': '停止したら話者識別と要約を自動で行う',
    'Floating captions on the page when this panel is closed': 'パネルを閉じたらページ上に字幕を表示',
    'Floating captions show': 'ページ上の字幕の表示内容',
    'Translation + original': '翻訳＋原文', 'Translation only': '翻訳のみ', 'Original only': '原文のみ',
    'Show floating captions on whichever tab I\'m viewing': '表示中のタブに字幕を追従させる',
    'Slack: suggest Japanese while I type': 'Slack：入力中に日本語訳を提案',
    'Slack suggestion tone': 'Slackの提案のトーン',
    'Suggest Japanese while I type in any text box': 'どの入力欄でも入力中に日本語訳を提案',
    'Suggestion tone': '提案のトーン',
    'Casual': 'カジュアル', 'Friendly (in between)': 'フレンドリー（中間）', 'Polite です・ます': '丁寧（です・ます）',
    'Business (light keigo)': 'ビジネス（軽い敬語）', 'Formal 敬語': '敬語（フォーマル）',
    'Using the microphone for the first time? ': '初めてマイクを使いますか？ ', 'Grant microphone access': 'マイクへのアクセスを許可',
    // background hint
    'Running in the background — close this panel to see captions on the page instead. Stop with ■ on the floating bar or ': 'バックグラウンドで実行中 — このパネルを閉じるとページ上に字幕が表示されます。停止はページ上のバーの ■ か ',
    // tabs
    'Speakers': '話者', 'Summary': '要約', 'History': '履歴',
    'Notes': 'メモ', 'Gemini API key': 'Gemini APIキー', 'From aistudio.google.com/apikey': 'aistudio.google.com/apikey で取得',
    'Viewing a past meeting · ': '過去の会議を表示中 · ', 'back to current': '現在の会議に戻る',
    // speakers / summary / history
    '👥 Label speakers': '👥 話者を識別', 'Labelling speakers…': '話者を識別中…',
    'Speaker labels need a Gemini API key (Settings).': '話者識別にはGemini APIキーが必要です（設定）。',
    'No meeting audio was kept for this meeting.': 'この会議の音声は保存されていません。',
    'Turn on "Keep meeting audio" in Settings to label speakers.': '話者を識別するには、設定で「会議の音声を保存」をオンにしてください。',
    'Offline mode: labelling speakers uploads the meeting audio to Gemini.': 'オフラインモード：話者識別では会議の音声がGeminiに送信されます。',
    'Writing summary…': '要約を作成中…', 'Labelling speakers first…': '先に話者を識別中…', 'Preparing audio…': '音声を準備中…',
    'Summaries need a Gemini API key (Settings).': '要約にはGemini APIキーが必要です（設定）。',
    'Start a meeting first.': '先に会議を開始してください。', 'Speaker ?': '話者 ?',
    // voice recognition
    "Recognise people I've named by their voice (voiceprints stay on this PC)": '名前を付けた人を声で認識する（声紋はこのPCにのみ保存）',
    'Known voices': '登録済みの声', 'Forget this voice': 'この声を削除',
    'Tip: click a speaker’s label to name them — their voice is learned and recognised in later meetings.': 'ヒント：話者ラベルをクリックして名前を付けると、声を学習して次回以降の会議で自動認識します。',
    'Recognising voices…': '声を認識中…', 'Removing the name…': '名前を削除中…',
    'Label speakers first.': '先に話者を識別してください。',
    'Stop captions first, then name speakers in a past meeting.': '字幕を停止してから、過去の会議の話者に名前を付けてください。',
    'Still labelling — name speakers when it finishes.': '識別中です — 終わってから名前を付けてください。',
    'Busy with another meeting — try again in a moment.': '別の会議を処理中です — 少し待ってからもう一度お試しください。',
    'Summary language': '要約の言語', '📝 Summarize': '📝 要約する',
    'Overview': '概要', 'Key points': '要点', 'Decisions': '決定事項', 'Action items': 'アクションアイテム', 'Open questions': '未解決の質問',
    'Copy (Markdown)': 'コピー（Markdown）', 'Save .md': '.mdで保存', 'Send to Slack': 'Slackに送信',
    'Slack webhook for meeting notes (optional)': '会議メモ用のSlack Webhook（任意）',
    'Past meetings appear here after you press Stop.': '停止すると、過去の会議がここに表示されます。',
    'Delete': '削除',
    // write panel
    'Write in': '入力言語', 'Swap languages': '言語を入れ替え', 'Translate to': '翻訳先',
    'Type your message… (Ctrl+Enter to translate)': 'メッセージを入力…（Ctrl+Enterで翻訳）',
    'Tone': 'トーン', 'Polite (です・ます)': '丁寧（です・ます）', 'Business (敬語)': 'ビジネス（敬語）',
    'Copy': 'コピー', 'Copied ✓': 'コピーしました ✓',
    'Translation appears here — you can edit it before copying': 'ここに翻訳が表示されます — コピー前に編集できます',
    'On-device draft — press Translate for a natural, tone-aware version.': 'オンデバイスの下書き — 「翻訳」を押すとトーンに合った自然な訳になります。',
    'On-device translation.': 'オンデバイス翻訳。', 'Pick two different languages.': '異なる2つの言語を選んでください。',
    'On-device translation (offline mode).': 'オンデバイス翻訳（オフラインモード）。',
    'On-device translation — add a Gemini API key for tone-aware translation.': 'オンデバイス翻訳 — トーンに合った翻訳にはGemini APIキーを追加してください。',
    'Translating with Gemini…': 'Geminiで翻訳中…',
    'Chrome\'s on-device translator isn\'t available (needs Chrome 138+)': 'Chromeのオンデバイス翻訳は利用できません（Chrome 138以降が必要）',
    // footer
    'Type a message and translate it': 'メッセージを入力して翻訳', 'Copy all': 'すべてコピー',
    'Copy the whole transcript': '文字起こし全体をコピー', 'Save': '保存', 'Clear': 'クリア',
    // common transcript notices
    'Tab audio ended (tab closed or navigated away).': 'タブの音声が終了しました（タブを閉じたか移動しました）。',
    'Applying new setting…': '新しい設定を適用中…',
    'All free Gemini models hit today\'s limit — on-device translation only until they reset.': '無料のGeminiモデルはすべて本日の上限に達しました — リセットまではオンデバイス翻訳のみになります。',
    'Meeting audio reached 2 hours — later audio won\'t be used for speaker labels (captions continue).': '会議の音声が2時間に達しました — 以降の音声は話者識別に使われません（字幕は続きます）。',
    // languages added later
    'Chinese — Mandarin, Simplified (Mainland China)': '中国語 — 普通話・簡体字（中国本土）',
    'Chinese — Mandarin, Traditional (Taiwan)': '中国語 — 普通話・繁体字（台湾）',
    'Chinese — Cantonese (Hong Kong)': '中国語 — 広東語（香港）',
    'English + 日本語': '英語＋日本語',
    // Slack app settings
    'Slack app for meeting notes — summaries arrive as a DM from "Live Interpreter"': '会議メモ用のSlackアプリ — 要約は「Live Interpreter」からDMで届きます',
    'Bot token (xoxb-…)': 'ボットトークン（xoxb-…）',
    'Your Slack member ID (U…) — or a channel ID (C…)': 'SlackのメンバーID（U…）— またはチャンネルID（C…）',
    'Send to Slack automatically when the summary is ready': '要約ができたら自動でSlackに送信',
    '1 · Copy app setup': '1 · アプリ設定をコピー', '2 · Create app in Slack ↗': '2 · Slackでアプリを作成 ↗',
    'Send test': 'テスト送信', 'Or a Slack webhook (optional)': 'またはSlack Webhook（任意）',
    'Post the summary and speaker transcript to Slack': '要約と話者別の文字起こしをSlackに送信',
    'App setup copied. Now open "Create app in Slack", choose "From a manifest", and paste it.': 'アプリ設定をコピーしました。「Slackでアプリを作成」を開き、「From a manifest」を選んで貼り付けてください。',
    'Sending a test message…': 'テストメッセージを送信中…',
    'Sent ✓ — check Slack for a message from Live Interpreter.': '送信しました ✓ — SlackでLive Interpreterからのメッセージを確認してください。',
    'Add the bot token and your member ID first.': '先にボットトークンとメンバーIDを入力してください。',
    'The token should start with xoxb- (Bot User OAuth Token).': 'トークンは xoxb- で始まります（Bot User OAuth Token）。',
    'No response.': '応答がありません。',
    // Send to Slack button
    'Sending…': '送信中…', 'Sent to your Slack ✓': 'Slackに送信しました ✓', 'Posted ✓': '投稿しました ✓',
    'Pasted in Slack — press Enter ✓': 'Slackに貼り付けました — Enterで送信 ✓',
    'Copied — paste into Slack ✓': 'コピーしました — Slackに貼り付けてください ✓',
    '📨 Meeting notes sent to Slack': '📨 会議メモをSlackに送信しました',
    'Make the summary first.': '先に要約を作成してください。', 'Couldn\'t send to Slack.': 'Slackに送信できませんでした。',
    'Couldn\'t reach the Slack message box.': 'Slackのメッセージ欄が見つかりませんでした。',
    'Open a channel or DM in Slack first.': '先にSlackでチャンネルかDMを開いてください。',
    // Slack errors
    'The bot token is wrong or was revoked — copy the "Bot User OAuth Token" (xoxb-…) again.': 'ボットトークンが間違っているか無効です — 「Bot User OAuth Token」（xoxb-…）をもう一度コピーしてください。',
    'Add the bot token (xoxb-…) in Settings.': '設定にボットトークン（xoxb-…）を入力してください。',
    'The app was uninstalled or its token revoked — reinstall it and copy the new token.': 'アプリがアンインストールされたかトークンが無効です — 再インストールして新しいトークンをコピーしてください。',
    'Slack can\'t find that ID. For yourself use your member ID (your profile → ⋯ → Copy member ID); for a channel use its channel ID.': 'そのIDが見つかりません。自分宛てはメンバーID（プロフィール → ⋯ → メンバーIDをコピー）、チャンネル宛てはチャンネルIDを使ってください。',
    'Invite the app to that channel first: type /invite @Live Interpreter in the channel.': '先にアプリをチャンネルに招待してください：チャンネルで /invite @Live Interpreter と入力します。',
    'That channel is archived.': 'そのチャンネルはアーカイブされています。',
    'The app is missing a permission — recreate it from the copied app setup and reinstall.': 'アプリの権限が足りません — コピーしたアプリ設定から作り直して再インストールしてください。',
    'Your workspace doesn\'t allow this app to post there.': 'ワークスペースの設定で、このアプリはそこに投稿できません。',
    'The message was too long for Slack.': 'Slackには長すぎるメッセージです。',
    'Slack is rate-limiting — try again in a minute.': 'Slackの送信制限中です — 1分後にもう一度お試しください。',
    'That Slack webhook address should start with https://hooks.slack.com/': 'Slack WebhookのURLは https://hooks.slack.com/ で始まります',
    // meeting notes: buttons, progress, errors
    '↻ Re-label': '↻ 再識別', '↻ Redo': '↻ 作り直す', 'Preparing…': '準備中…',
    'No meeting yet — press Start first.': 'まだ会議がありません — 先に「開始」を押してください。',
    'Already working on it…': '処理中です…', 'Already working on another meeting…': '別の会議を処理中です…',
    'Speaker labels and summaries need a Gemini API key (Settings).': '話者識別と要約にはGemini APIキーが必要です（設定）。',
    'Offline mode: notes are only made when you ask.': 'オフラインモード：メモはボタンを押したときだけ作成します。',
    'Stop captions first, then make notes for a past meeting.': '先に字幕を停止してから、過去の会議のメモを作成してください。',
    'No audio is kept for this meeting.': 'この会議の音声は保存されていません。',
    'No audio was saved for this meeting. Meetings recorded before v1.6.1, or older than the last 5, have no audio — Summarize still works from the captions.': 'この会議の音声は保存されていません。v1.6.1より前に録音した会議や、直近5件より古い会議には音声がありません — 要約は字幕から作成できます。',
    'Meeting audio wasn\'t kept (turn on "Keep meeting audio" in Settings).': '会議の音声は保存されていません（設定で「会議の音声を保存」をオンにしてください）。',
    'Not enough audio recorded yet.': 'まだ十分な音声が録音されていません。',
    'Nothing to summarize yet — no speech was captured.': 'まだ要約できる内容がありません — 音声が記録されていません。',
    'Gemini is overloaded right now (all models busy). Please try again in a few minutes.': 'Geminiが混雑しています（すべてのモデルが使用中）。数分後にもう一度お試しください。',
    'No speech found in the recording': '録音に音声が見つかりませんでした',
    'Speaker labelling timed out': '話者識別がタイムアウトしました',
    'Summary failed': '要約に失敗しました', 'No response — try again.': '応答がありません — もう一度お試しください。',
    'Interrupted — the background page restarted. Open this meeting in History and press Label speakers again.': '中断されました — バックグラウンドが再起動しました。履歴からこの会議を開き、もう一度「話者を識別」を押してください。',
    'Interrupted — the background page restarted. Open this meeting in History and press Summarize again.': '中断されました — バックグラウンドが再起動しました。履歴からこの会議を開き、もう一度「要約する」を押してください。',
    'Meeting audio reached 3 hours — later audio won\'t be used for speaker labels (captions continue).': '会議の音声が3時間に達しました — 以降の音声は話者識別に使われません（字幕は続きます）。',
    'This meeting is no longer in memory — open it from History.': 'この会議はメモリにありません — 履歴から開いてください。',
  };

  // Text with variable parts
  const P = [
    [/^Live · offline( \((GPU|CPU)\))?$/, (m) => 'ライブ · オフライン' + (m[1] || '')],
    [/^Downloading Whisper model (\d+)% \((\d+) MB, one time only\)$/, (m) => `Whisperモデルをダウンロード中 ${m[1]}%（${m[2]} MB・初回のみ）`],
    [/^Whisper ready \((GPU|CPU)\) — works offline now$/, (m) => `Whisper準備完了（${m[1]}）— オフラインで使えます`],
    [/^Downloading (.+)→(.+) model (\d+)%$/, (m) => `翻訳モデル（${tr(m[1])}→${tr(m[2])}）をダウンロード中 ${m[3]}%`],
    [/^✍ Write ([▴▾])$/, (m) => `✍ 作成 ${m[1]}`],
    [/^Auto — (.*)$/, (m) => '自動 — ' + (m[1] === 'calendar error' ? 'カレンダーエラー' : m[1] === 'no event right now' ? '現在の予定なし' : m[1])],
    [/^Tomorrow (.*)$/s, (m) => '明日 ' + m[1]],
    [/^Gemini failed \((.*)\)\.( Showing on-device version\.)?$/s, (m) => `Geminiで失敗しました（${m[1]}）。` + (m[2] ? 'オンデバイス版を表示しています。' : '')],
    [/^On-device draft unavailable: (.*)$/s, (m) => 'オンデバイスの下書きを利用できません：' + m[1]],
    [/^(.*?)(\d+) lines( · .*)?$/s, (m) => `${m[1]}${m[2]}行${m[3] ? m[3].replace(/(\d+) req today/, '本日$1回') : ''}`],
    [/^Captioning: (.*)$/s, (m) => '字幕対象：' + m[1]],
    [/^Connection dropped \((.*)\)\. Reconnecting…$/s, (m) => `接続が切れました（${m[1]}）。再接続中…`],
    [/^Translation problem — (.*)$/s, (m) => '翻訳の問題 — ' + m[1]],
    [/^Meeting notes failed: (.*)$/s, (m) => '会議メモの作成に失敗しました：' + m[1]],
    [/^Gemini refused the connection on every API key: (.*)$/s, (m) => 'すべてのAPIキーでGeminiに接続を拒否されました：' + m[1]],
    [/^Whisper (could not start|could not load|error): (.*)$/s, (m) => 'Whisperエラー：' + m[2]],
    [/^On-device translator not ready \((.*)\)\..*$/s, (m) => `オンデバイス翻訳の準備ができていません（${m[1]}）。パネルを開いて一度「開始」を押し、言語モデルをダウンロードしてください。`],
    // meeting notes (variable parts)
    [/^(\d+) speakers? detected(.*)$/s, (m) => `${m[1]}人の話者を検出` + m[2]
      .replace(/ · long meeting split into (\d+) parts — speaker numbers restart in each part/, ' · 長い会議のため$1つに分割 — 話者番号は分割ごとに振り直し')
      .replace(' · 3+ speakers is less reliable', ' · 3人以上は精度が下がります')],
    [/^Gemini (.+?) · from (speaker-labelled transcript|live captions)( · with calendar context)?$/, (m) => `Gemini ${m[1]} · ${m[2].startsWith('speaker') ? '話者別の文字起こしから' : 'ライブ字幕から'}${m[3] ? ' · カレンダー情報を使用' : ''}`],
    [/^Labelling speakers(?: \(part (\d+) of (\d+)\))? — uploading (\d+) min of audio, this can take a few minutes…$/, (m) => `話者を識別中${m[1] ? `（${m[1]}/${m[2]}）` : ''} — ${m[3]}分の音声を送信中。数分かかることがあります…`],
    [/^Gemini is busy — retrying speaker labels in (\d+) s…$/, (m) => `Geminiが混雑中 — ${m[1]}秒後に話者識別を再試行します…`],
    [/^Gemini is overloaded right now\. Press Label speakers again in a few minutes\. \((.*)\)$/s, (m) => `Geminiが混雑しています。数分後にもう一度「話者を識別」を押してください。（${m[1]}）`],
    [/^Network error while uploading the audio: (.*)$/s, (m) => '音声の送信中にネットワークエラー：' + m[1]],
    [/^Speaker labelling failed: (.*)$/s, (m) => '話者識別に失敗しました：' + m[1]],
    [/^Summary failed: (.*)$/s, (m) => '要約に失敗しました：' + m[1]],
    [/^Speaker labels: key (\d+) (was rejected|is out of quota) — trying the next key\.$/, (m) => `話者識別：キー${m[1]}${m[2] === 'was rejected' ? 'が拒否されました' : 'の上限に達しました'} — 次のキーを試します。`],
    [/^Slack: (.*)$/s, (m) => 'Slack：' + (T[m[1]] || m[1])],
    [/^Couldn't send notes to Slack: (.*)$/s, (m) => 'Slackに会議メモを送れませんでした：' + (tr(m[1]) || m[1])],
    [/^Summary sent, but the transcript failed: (.*)$/s, (m) => '要約は送信しましたが、文字起こしの送信に失敗しました：' + (tr(m[1]) || m[1])],
    [/^(.*) The notes are copied — press Ctrl\+V in Slack\.$/s, (m) => (tr(m[1]) || m[1]) + ' 会議メモはコピー済みです — SlackでCtrl+Vを押してください。'],
    [/^Couldn't reach Slack: (.*)$/s, (m) => 'Slackに接続できませんでした：' + m[1]],
    // voice recognition (variable parts)
    [/^Saving “(.*)”…$/s, (m) => `「${m[1]}」を保存中…`],
    [/^(Recognising voices|Learning the voice) — listening to (.*?)…( \(first time: downloading the voice model, ~95 MB\))?$/s, (m) => `${m[1] === 'Learning the voice' ? '声を学習中' : '声を認識中'} — ${m[2].replace(/^Speaker (\d+)$/, '話者$1')}の音声を分析中…${m[3] ? '（初回：音声モデルをダウンロード中、約95 MB）' : ''}`],
    [/^Downloading the voice model \(one time\) — (\d+)%$/, (m) => `音声モデルをダウンロード中（初回のみ）— ${m[1]}%`],
    [/^Recognised (\d+) voices? — .*$/s, (m) => `${m[1]}人の声を認識しました — 「?」付きの名前は推定です。名前をクリックして確定・修正できます。`],
    [/^No saved voice matched \((\d+) known\)\. Click a speaker to name them\.$/, (m) => `登録済みの声（${m[1]}人）と一致しませんでした。話者をクリックして名前を付けてください。`],
    [/^Learned (.+?)'s voice from (\d+) s of audio(?: \(now from (\d+) meetings\))?\. .*$/s, (m) => `${m[1]}さんの声を${m[2]}秒の音声から学習しました${m[3] ? `（${m[3]}回分の会議）` : ''}。次回以降の会議で自動認識します。`],
    [/^Named “(.+?)”, but this meeting has no saved audio.*$/s, (m) => `「${m[1]}」と名前を付けましたが、この会議の音声が保存されていないため声を学習できません。最近の会議で名前を付けてください（直近5件の音声を3日間保存）。`],
    [/^Named “(.+?)”, but they spoke too little to learn the voice\.$/, (m) => `「${m[1]}」と名前を付けましたが、発言が短すぎて声を学習できません。`],
    [/^(Could not learn the voice|Voice recognition failed): (.*)$/s, (m) => (m[1].startsWith('Could') ? '声を学習できませんでした：' : '声の認識に失敗しました：') + (m[2].startsWith("Couldn't download") ? '音声モデルをhuggingface.coからダウンロードできませんでした（初回のみ必要）。' : m[2])],
    [/^Recognised by voice \(match (\d+)%\) — click to confirm or correct$/, (m) => `声で認識（一致度${m[1]}%）— クリックで確定・修正`],
    [/^Name \(empty = Speaker (\d+)\)$/, (m) => `名前（空欄で話者${m[1]}）`],
    [/^Learned from (\d+) meetings?, (\d+) s of audio$/, (m) => `${m[1]}回の会議・${m[2]}秒の音声から学習`],
    // history card meta, e.g. "Mon 17 Nov 14:00 · 32 min · 👥 3 · 📝 summary"
    [/^(.*· )(\d+ min|in progress)(.*)$/s, (m) => m[1] + (m[2] === 'in progress' ? '進行中' : m[2].replace(' min', '分')) + m[3].replace('📝 summary', '📝 要約')],
  ];

  // Text that contains markup (<b>, <br>) — replaced as a whole element.
  const H = {
    'Open this panel from the tab you want captioned (toolbar icon or Alt+Shift+L), then press Start.':
      '字幕を付けたいタブでこのパネルを開き（ツールバーのアイコンか <b>Alt+Shift+L</b>）、<b>開始</b> を押してください。',
    'You can close this panel any time — captioning keeps running and switches to floating captions on the page. Reopen it with the icon or Alt+Shift+P.':
      'このパネルはいつでも閉じられます — 字幕は止まらず、ページ上の字幕に切り替わります。アイコンか <b>Alt+Shift+P</b> で再表示できます。',
    'Audio keeps playing normally while it\'s being captioned.': '字幕表示中も音声は普通に再生されます。',
    'After the meeting, press Label speakers.The recording is sent to Gemini, which returns the transcript as Speaker 1, 2, 3…':
      '会議の後に <b>話者を識別</b> を押してください。<br>録音がGeminiに送られ、話者1、2、3…に分けた文字起こしが返ってきます。',
    'Press Summarize for an overview, key points, decisions, action items and open questions.':
      '<b>要約する</b> を押すと、概要・要点・決定事項・アクションアイテム・未解決の質問をまとめます。',
    'Setup (2 min): copy the app setup → in Slack choose Create New App → From a manifest, pick your workspace, paste, Create → Install to Workspace → copy the Bot User OAuth Token here. Your member ID: in Slack click your profile picture → Profile → ⋯ → Copy member ID.':
      '設定（約2分）：アプリ設定をコピー → Slackで <i>Create New App → From a manifest</i> を選び、ワークスペースを選んで貼り付け、Create → <i>Install to Workspace</i> → <i>Bot User OAuth Token</i> をここに貼り付けます。メンバーID：Slackでプロフィール写真 → <i>プロフィール</i> → ⋯ → <i>メンバーIDをコピー</i>。',
    'With a webhook, Send to Slack posts straight to that channel. Without one, it drops the notes into the message box of Slack open in Chrome (you pick the channel and press Enter), or copies them if Slack isn\'t open. Create one at api.slack.com/apps → Incoming Webhooks.':
      'Webhookを設定すると、<b>Slackに送信</b> でそのチャンネルに直接投稿します。未設定の場合は、Chromeで開いているSlackのメッセージ欄に貼り付けるか（チャンネルを選んでEnter）、Slackが開いていなければコピーします。作成は api.slack.com/apps → Incoming Webhooks から。',
  };

  const ATTRS = ['title', 'placeholder', 'data-ph'];
  // Never touch user content: transcript lines, translations, notes, typed text, meeting titles.
  const SKIP = '.line, .interim, .seg, #cOut, #cBack, .htitle, .vtitle, textarea, script, style, #langBtn, .assistsites';
  const SKIP_ATTR = '.line, .interim, .seg, .htitle, .vtitle, #langBtn';

  let lang = 'en';
  let applying = false;
  const orig = new WeakMap();   // text node -> { en, ja }

  function tr(s) {
    const t = s.trim();
    if (!t) return null;
    if (T[t]) return s.replace(t, T[t]);
    if (T[s]) return T[s];
    for (const [re, fn] of P) { const m = t.match(re); if (m) return s.replace(t, fn(m)); }
    return null;
  }

  function doText(n) {
    const rec = orig.get(n);
    if (lang === 'ja') {
      if (rec && n.data === rec.ja) return;
      const ja = tr(n.data);
      if (ja != null && ja !== n.data) { orig.set(n, { en: n.data, ja }); n.data = ja; }
    } else if (rec && n.data === rec.ja) {
      n.data = rec.en;
      orig.delete(n);
    }
  }

  function doAttrs(el) {
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const key = 'i18nEn' + a.replace(/[^a-z]/g, '');
      const cur = el.getAttribute(a);
      if (lang === 'ja') {
        if (el.dataset[key + 'Ja'] === cur) continue;
        const ja = tr(cur);
        if (ja != null && ja !== cur) { el.dataset[key] = cur; el.dataset[key + 'Ja'] = ja; el.setAttribute(a, ja); }
      } else if (el.dataset[key] != null && el.dataset[key + 'Ja'] === cur) {
        el.setAttribute(a, el.dataset[key]);
        delete el.dataset[key]; delete el.dataset[key + 'Ja'];
      }
    }
  }

  function doHtml(el) {
    if (el.children.length && [...el.children].some((c) => !/^(B|BR|I)$/.test(c.tagName))) return false;
    if (lang === 'ja') {
      if (el.dataset.i18nJa != null && el.innerHTML === el.dataset.i18nJa) return true;
      const ja = H[el.textContent.replace(/\s+/g, ' ').trim()];
      if (!ja) return false;
      el.dataset.i18nEnHtml = el.innerHTML;
      el.innerHTML = ja;
      el.dataset.i18nJa = el.innerHTML;
      return true;
    }
    if (el.dataset.i18nEnHtml != null) {
      if (el.innerHTML === el.dataset.i18nJa) el.innerHTML = el.dataset.i18nEnHtml;
      delete el.dataset.i18nEnHtml; delete el.dataset.i18nJa;
      return true;
    }
    return false;
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { if (!root.parentElement?.closest(SKIP)) doText(root); return; }
    if (root.nodeType !== 1 || root.closest(SKIP_ATTR)) return;
    const els = [root, ...root.querySelectorAll('*')];
    const done = new Set();
    for (const el of els) {
      if (el.closest(SKIP_ATTR)) continue;
      doAttrs(el);
      if (el.closest(SKIP)) continue;
      if ([...done].some((d) => d.contains(el))) continue;
      if (/^(P|DIV|SPAN)$/.test(el.tagName) && doHtml(el)) { done.add(el); continue; }
      for (const c of el.childNodes) if (c.nodeType === 3) doText(c);
    }
  }

  function apply() {
    applying = true;
    try {
      document.documentElement.lang = lang;
      walk(document.body);
      document.title = lang === 'ja' ? 'ライブ通訳' : 'Live Interpreter';
      btn.textContent = lang === 'ja' ? 'EN' : '日本語';
      btn.title = lang === 'ja' ? 'Switch to English' : '日本語表示に切り替え';
    } finally { applying = false; }
  }

  // Button, top right of the header
  const css = document.createElement('style');
  css.textContent = '.langbtn{margin-left:auto;padding:3px 9px;font-size:12px;border-radius:6px;white-space:nowrap;flex:none}';
  document.head.appendChild(css);
  const btn = document.createElement('button');
  btn.id = 'langBtn';
  btn.className = 'ghost langbtn';
  btn.textContent = '日本語';
  (document.querySelector('header.bar') || document.body).appendChild(btn);
  btn.addEventListener('click', () => {
    lang = lang === 'ja' ? 'en' : 'ja';
    try { chrome.storage.local.set({ uiLang: lang }); } catch {}
    apply();
  });

  // Translate whatever the panel writes later (statuses, notices, lists).
  new MutationObserver((muts) => {
    if (applying || lang !== 'ja') return;
    applying = true;
    try {
      for (const m of muts) {
        if (m.type === 'characterData') { if (!m.target.parentElement?.closest(SKIP)) doText(m.target); }
        else if (m.type === 'attributes') { if (!m.target.closest(SKIP_ATTR)) doAttrs(m.target); }
        else {
          const t = m.target;
          if (t.nodeType === 1 && !t.closest(SKIP) && /^(P|DIV|SPAN)$/.test(t.tagName) && doHtml(t)) continue;
          m.addedNodes.forEach(walk);
        }
      }
    } finally { applying = false; }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });

  try {
    chrome.storage.local.get({ uiLang: '' }).then(({ uiLang }) => {
      lang = uiLang || ((navigator.language || '').startsWith('ja') ? 'ja' : 'en');
      apply();
    });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'local' && c.uiLang && c.uiLang.newValue !== lang) { lang = c.uiLang.newValue; apply(); }
    });
  } catch { apply(); }
})();
