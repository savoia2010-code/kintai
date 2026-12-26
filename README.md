# 勤務・活動記録（kintai）

裁量労働制向けの勤務・活動記録アプリ。ブラウザだけで動く単一の `index.html` と、
記録の保存・Chatwork 通知を行う Google Apps Script（`gas/`）で構成されています。

- 記録はブラウザの `localStorage` に保存されます（端末ごと・URLごとに別管理）
- GAS のデプロイ URL と合言葉は、アプリの **設定タブ** で入力します（コードには含めません）
- 端末を替えるときは 設定タブ → **バックアップ** で書き出し／取り込み、または **GASから復元** を使います

## iPhoneで打刻を確認する

最初に、実際の勤務日に「Chatwork にも投稿する」をオフにして「開始報告」「終了報告」を使います。打刻ログと勤務記録の両方を確認したら、出社日の到着・出発をショートカットで補えます。

- [iPhoneでの確認、通知だけの試験、ショートカットの設定](docs/iphone-shortcuts.md)
- [位置検知の比較と出典](docs/location-automation.md)
- [打刻・自動保存・同期の仕様](docs/punch.md)

## GAS 側の準備

以下は初回構築用です。運用中の接続先はそのまま使います。ショートカットの設定のために再デプロイする必要はありません。

1. `gas/コード.js` を Apps Script プロジェクトに配置し、ウェブアプリとしてデプロイ
   （実行ユーザー: 自分 / アクセス: 全員）
2. スクリプトプロパティを設定

   | プロパティ | 内容 |
   |---|---|
   | `SPREADSHEET_ID` | 記録先スプレッドシートの ID |
   | `WORKER_NAME` | シート名に使う名前（`{WORKER_NAME}/{YY}/{MM}`） |
   | `CHATWORK_TOKEN` | Chatwork API トークン |
   | `CHATWORK_ROOM_ID` | 送信先ルーム ID |
   | `ACCESS_KEY` | アプリからの読み書きに必要な合言葉 |

3. デプロイ URL と `ACCESS_KEY` を、アプリの設定タブに入力

`ACCESS_KEY` が一致しないリクエストは、読み取り（`doGet`）・書き込み（`doPost`）ともに拒否されます。

## ローカルで動かす

`起動.bat`（Windows）または `起動.command`（Mac）をダブルクリックすると
`http://localhost:8080` で開きます。GitHub Pages 等の静的ホスティングにそのまま置くこともできます。
