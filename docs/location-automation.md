# 勤務記録を閉じている間の打刻をどう補うか

| 方法 | 出社の日 | リモートの日 | 確実さ・遅れ | 作成と維持 | 費用の目安 | 位置情報の行き先 |
|---|---|---|---|---|---|---|
| iPhoneのショートカット | 到着・出発を送れる | 仕事の集中モードなどを合図にできる | 早すぎる検知・遅れ・欠落あり。圏外に弱い | 2件設定し、実際の通勤で確認 | 追加なし | 判定はiPhone。GASに出社の事実と受信時刻が残る。座標は不要 |
| Safari・ホーム画面のWebアプリ | 閉じたままの位置検知は不可 | 開いて報告 | ボタンを押せば時刻を確定できる | 現状のまま | 追加なし | 位置取得なしで使える |
| 自作のiOSアプリ | 領域監視が候補 | 仕事の開始は別の合図が必要 | OSの判定に遅れあり。独自に失敗を記録できる | Swift、権限、署名、保守が必要 | 無料は7日ごとに再署名。有料は年99米ドル相当 | 端末で判定して種別だけ送れる |
| Pushcut | 位置から直接POSTできる | 位置以外の合図が必要 | 同じく位置判定・通信に依存 | 専用アプリで設定 | 無料枠に位置トリガー2件 | 現在地は端末。入力した設定の保存先に注意 |
| OwnTracks / Overland | 位置や移動を記録できる | 在宅時間のみでは判別不可 | 送信時刻と測位時刻がずれる場合あり | 受信処理の追加が必要 | 無料で入手可能。Overlandはアプリ内購入あり | 指定サーバーへ座標を含むデータ |
| Home Assistant | ゾーン出入りからPOSTできる | 別のセンサー等が必要 | スマホ・サーバー両方の稼働に依存 | 自前の常時稼働環境が必要 | ソフトは無料。機器・運用費別 | 自分のサーバーへゾーン名だけ送る設定あり |
| IFTTT | 入退域でWebhooks | 別の連携元が必要 | 通信・サービス側の実行も必要 | アカウント・利用枠の管理 | 無料枠あり。利用量に制限 | 設定エリアと入退域イベントがIFTTTを経由 |
| Geofency | 入退域を記録・POST | 手動チェックインも可能 | 位置判定に依存 | 送信項目の確認・変換が必要 | 国内ストア800円、アプリ内購入あり | 指定先に位置を送れる。同期先にも注意 |
| Macのログイン・復帰・画面ロック | Mac使用時のみ | 作業開始・終了の手がかり | 休憩・私用・離席と区別できない | 常駐処理やショートカットの設定 | 既存Macで試せる | 位置不要。時刻だけを扱える |

確認日 **2026-12-27（日本時間）**。[調査項目](../調査依頼_01_閉じている間の位置検知.md)に沿った比較。表の確実さ・手間はこのアプリに当てはめた判断。公式の発火率や端末での実測値ではない。以下、公開日やOSの記載のない資料は確認日時点の記述を使い、利用者の報告は別に示す。費用はこのアプリに追加する分の目安。

## 1. iPhoneの到着・出発

### Appleの仕様

- [Appleの正式版一覧](https://support.apple.com/ja-jp/100100)で確認した最新のiOSは **27.3.1（2026-12-21公開）**。端末の実際の版は未確認。古い機種には別の更新系列もある。
- 到着・出発の「すぐに実行」は[iOS 17で追加](https://support.apple.com/ja-jp/111098)された（2024-04-25公開）。[iOS 27のガイド](https://support.apple.com/guide/shortcuts/apdfbdbd7123/10.0/ios/27)にも両方が自動実行の対象として載る。ショートカットの編集画面からオートメーションを追加し、情報のプライバシーでロック中の実行を許可する。初回の[個別のアクセス許可](https://support.apple.com/en-om/guide/shortcuts/apd961a4fc65/10.0/ios/27)は別に確認する。
- 日本語のガイドにはiOS 26の画面も残っている。[自動実行の対象](https://support.apple.com/ja-jp/guide/shortcuts/apd602971e63/9.0/ios/26)では「到着」「出発」と「通勤/通学する前」の扱いが違う。[場所・時間範囲の指定](https://support.apple.com/ja-jp/guide/shortcuts/apd8ebfc4e8e/9.0/ios/26)では青い円で境界を変えられる。iOS 27.3.1での最小半径、最大遅延、成功率、電池消費の数値保証は確認できなかった。
- [URLの内容を取得](https://support.apple.com/ja-jp/guide/shortcuts/apd58d46713f/ios)はPOSTの本文にJSONを指定できる。[GASのコンテンツサービス](https://developers.google.com/apps-script/guides/content?hl=ja)は応答をリダイレクトする（2026-04-23更新）。本アプリは返ったJSONの `status` で成否を判定する。通信断からの自動再送保証は見つからなかった。
- [Appleの位置情報サービス](https://www.apple.com/jp/legal/privacy/data/ja/location-services/)は、周辺のWi-Fi・基地局の位置を匿名・暗号化してAppleへ送る場合がある。また[iOS 27のオートメーション](https://support.apple.com/en-om/guide/shortcuts/apd690170742/10.0/ios/27)はiCloudへのバックアップや無効状態での他端末への同期があり得る。表の「端末で判定」は打刻のために別の追跡サービスへ座標を送る必要がないという意味。Google側には出社の事実と時刻が残る。

### 利用者の報告（個別事例）

| 日付・版 | 観察されたこと |
|---|---|
| 2026-10-21、iOS 26 → 27（小数版不明） | [更新後に到着も出発も動かなくなった例](https://www.reddit.com/r/shortcuts/comments/1xbetca/when_i_leave_and_when_i_arrive_automations_not/)。27.3.1での再現・解消は不明 |
| 2026-10-31、版不明 | [家に入ってから遅れて実行された例と、到着前に動いた例](https://www.reddit.com/r/shortcuts/comments/1xk54ho/how_do_i_speed_up_location_automation/)。境界と建物の入口は一致しない |
| 2025-06-12、版不明 | [車で接近中に作動せず、現地で約10秒停止して作動した例](https://www.reddit.com/r/shortcuts/comments/1l9xp8y)。一律の待ち時間は導けない |
| 2024-09-09、版不明 | [最小100mと表示されたが約250m離れて発火したという報告](https://www.reddit.com/r/shortcuts/comments/1fcod4q)。現行版の下限は実機で確認する |
| 2026-09-29〜10-04、版不明 | [到着・出発だけの電池負担は小さく、繰り返し処理の方が気になるとの意見](https://www.reddit.com/r/shortcuts/comments/1wt3uaq/shortcuts_automations_do_they_kill_your_battery/)。対照実験や消費率の提示はない |
| 2026-12-14、版不明 | [オフラインで「URLの内容を取得」がエラーになり、後続処理が止まるとの報告](https://www.reddit.com/r/shortcuts/comments/1yhqeuc/second_contact_for_logging_shortcuts/)。後続の失敗通知自体が出ないことも想定する |

**このアプリでの判断**　位置の合図を受けてから送信されるまでの数分で、例えば09:29が09:31にずれると30分切り捨て後の始業が変わる。ショートカットで時刻を省くと採用されるのはGASの受信時刻。失敗後の再実行は別の打刻になり、受信済みだと二重になる。遅れや欠落はログを確認し、勤務記録を手で修正する。再送キューは作らない。

## 2. Safariとホーム画面のWebアプリ

| 機能 | 閉じている間の位置検知に使えるか |
|---|---|
| Geolocation / watchPosition | 不可。[W3Cの仕様案（2026-12-23）](https://www.w3.org/TR/2026/CRD-geolocation-20261223/)ではWindowに公開し、非表示の文書には位置更新を渡さない。Service Workerで監視を続けられない |
| Geofencing API | 不可。[W3Cで2017-05-30に廃止](https://www.w3.org/standards/history/geofencing/)。[作業中止の経緯](https://www.w3.org/2018/12/web-roadmaps/mobile/sensors.html)も公開されている |
| Background Sync / Periodic Background Sync | [単発](https://caniuse.com/background-sync)・[定期](https://caniuse.com/wf-periodic-background-sync)ともにiOS Safari 27.3の対応表では非対応。同期の仕組み自体にも位置へのアクセス権はない |
| Web Push | [iOS 16.4からホーム画面のWebアプリで通知可能](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)（2023-02-16発表、ユーザー操作と許可が必要）。[WebKitの説明（2025-03-27）](https://webkit.org/blog/16535/meet-declarative-web-push/)では無通知のPushは禁止。通知を使っても背景での測位はできない |

## 3. Swiftで専用アプリを作る場合

[Appleの位置情報の許可表](https://developer.apple.com/documentation/corelocation/requesting-authorization-to-use-location-services)では、システムがアプリを終了した後でも、常に許可（Always）があれば次の3方式は新しいイベントで自動起動の対象になる。「使用中のみ」では終了後の自動起動はできない。

| 方式 | 判定・遅れ | 運用上の注意 |
|---|---|---|
| 領域監視 | [CLMonitor（WWDC23、iOS 17世代）](https://developer.apple.com/videos/play/wwdc2023/10147/)で会社の円の内外を判定。[従来のstartMonitoring(for:)](https://developer.apple.com/documentation/corelocation/cllocationmanager/startmonitoring%28for%3A%29)は非推奨 | [監視は同時20条件まで](https://developer.apple.com/documentation/corelocation/monitoring-the-user-s-proximity-to-geographic-regions)。再起動後は最初のロック解除が必要。アプリ再起動時は同名のモニターでイベントの受け取りを再開する |
| 大きな位置変化 | [Appleの目安](https://developer.apple.com/documentation/corelocation/cllocationmanager/startmonitoringsignificantlocationchanges%28%29)は約500m以上の移動。5分より頻繁な通知は期待できない | 位置の変化を拾う仕組み。会社の門を通った時刻を狙うには粗い |
| 訪問 | [startMonitoringVisits](https://developer.apple.com/documentation/corelocation/cllocationmanager/startmonitoringvisits%28%29)で訪問先や滞在を推定。[Appleは省電力で後から届くと説明](https://developer.apple.com/documentation/corelocation/getting-the-current-location-of-a-device) | 定刻の通知や分単位の精度は保証されない。履歴の補完向き |

**終了方法の区別**　[Appleの技術者の回答（2026-03、OSの小数版不明）](https://developer.apple.com/forums/thread/818908)では領域監視でユーザーの強制終了後にも再起動すると説明。環境によっては100〜500m以上が必要で、境界の内側に一定時間とどまることや、再起動の頻度制限（3〜5分に1回）にも言及している。これはネイティブの領域監視に関する助言で、ショートカットの最小半径や各打刻の遅延時間としては使えない。ほかの2方式の強制終了後の挙動やiOS 27.3.1の全機種での再現は未確認。

**1人で使う費用**　[Xcodeの無料Personal Team](https://developer.apple.com/help/account/basics/about-your-developer-account/)のプロビジョニングは7日で期限切れになり、再ビルド・再インストールが必要になる。[Apple Developer Program](https://developer.apple.com/jp/help/account/membership/program-enrollment)は年99米ドル相当。[登録デバイスへの配布](https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices)や署名の管理が残る。[TestFlight](https://developer.apple.com/jp/help/app-store-connect/test-a-beta-version/testflight-overview/)はApp Store Connectにビルドを上げ、1ビルド最長90日。1人の毎日の打刻用としては更新忘れが欠測につながる。

## 4. 既存のアプリ・サービスとGASの相性

判断基準は[今の受信形式](punch.md)で、座標を送らずに到着・出発を区別できるか。以下は各社資料の確認結果で、実際のアカウント連携・購入・実機送信は行っていない。

- **Pushcut**　[位置のBackground ActionsとWeb Requests](https://www.pushcut.io/support/notifications)は通知のタップなしで、URL・メソッド・本文を指定できる。[無料枠](https://www.pushcut.io/)は位置の背景トリガー2件。[プライバシー方針](https://www.pushcut.io/privacy)では現在地は端末で処理する一方、入力データはアカウントに紐づく。本文の保管範囲は未確認で、接続設定を預ける前提にはしない。
- **OwnTracks**　[領域監視](https://owntracks.org/booklet/features/ios/)と[指定先へのHTTP送信](https://owntracks.org/booklet/tech/http/)が可能。[独自のJSON](https://owntracks.org/booklet/tech/json/)は位置・入退域を含む。[国内ストア](https://apps.apple.com/jp/app/owntracks/id692424691)では無料。既存の打刻処理はそのまま受け取れない。
- **Overland**　[オフライン中も蓄積し一括送信](https://overland.p3k.app/)する。[独自のGeoJSON](https://overland.p3k.app/api)を指定サーバーで処理する必要がある。[国内ストア](https://apps.apple.com/jp/app/overland-gps-tracker/id1292426766)では無料・アプリ内購入あり。今回の用途には位置履歴の量が多い。
- **Home Assistant**　[iOS Companion](https://companion.home-assistant.io/docs/core/location/)でゾーン名だけを自分の[Home Assistant](https://www.home-assistant.io/)に送り、[RESTful Command](https://www.home-assistant.io/integrations/rest_command/)でGASに必要な項目だけをPOSTできる。自前のサーバーを外出先から利用できる構成が必要。
- **IFTTT**　[位置トリガー](https://ifttt.ai/location/triggers/enter_or_exit_region_location)にはエリアの地図情報・出入りの別が含まれ、[Webhooksの送信例](https://ifttt.ai/connect/location/maker_webhooks)もある。IFTTTに宛先と本文を設定する。Webhooksを有料枠に載せた[旧料金表](https://ifttt.com/plans?source=homepage-upsell)も検索に残るが、[現行料金表](https://ifttt.ai/plans)は2026-10-28以降の枠を案内し、全プランでWebhooks、無料は月1,000クレジットとしている。1回の打刻当たりの消費量は未確認。
- **Geofency**　[国内ストア](https://apps.apple.com/jp/app/geofency-%E5%8B%A4%E6%80%A0-gps%E6%99%82%E9%96%93%E8%BF%BD%E8%B7%A1/id615538630)では800円・アプリ内購入あり。[事業者の説明](https://geofency.com/en/privacy-policy.html)では訪問履歴は自社サーバーに保存せず、同期には本人のiCloudを使い、[入退域のPOST](https://www.home-assistant.io/integrations/geofency/)は端末から指定先へ直接送る。現行のGAS本文に完全に合わせられるか、座標を除外できるかは未確認。

## 5. リモートの日の合図

- iPhoneは[集中モードのオン・オフ、指定Wi-Fiへの接続、充電の開始・終了](https://support.apple.com/ja-jp/guide/shortcuts/apde31e9638b/9.0/ios/26)を合図にできる（iOS 26の個別ガイド）。勤務の意思と結びつくのは自分で切り替える仕事用の集中モード。自宅Wi-Fiの再接続や充電は私用でも起きる。
- Macは[macOS 26でショートカットのオートメーションに対応](https://support.apple.com/ja-jp/125148)（2026-04-23公開）。[ログイン項目](https://support.apple.com/ja-jp/guide/mac-help/mh15189/mac)で起動した常駐処理から、[Hammerspoonの復帰・画面ロック・解除イベント](https://www.hammerspoon.org/docs/hs.caffeinate.watcher.html)を受けて[HTTP POST](https://www.hammerspoon.org/docs/hs.http.html)する構成も可能。起動や復帰をそのまま勤務開始とみなすのは誤打刻の原因になる。
- 実例に、[職場のWi-Fiにつないだ時刻をメモに追記](https://www.reddit.com/r/shortcuts/comments/1u1nob2)（2026-06-10、iOS版不明）、[MacBookの開始・終了ショートカットで集中モードと時刻記録をまとめる](https://www.reddit.com/r/shortcuts/comments/1c1nowd)（2024-04-11、macOS版不明）、[画面ロックから勤務時間を集計する公開実装](https://github.com/drodil/worktime)がある。いずれも今回のGASでの動作を裏付けるものではない。

## おすすめは、報告ボタンを基本にして出社日だけショートカットで補う方法

まず実際の勤務開始・終了にボタンを押し、打刻ログと勤務記録の両方を確認する。次に会社の到着・出発を通知だけで試し、通勤経路で誤作動しないことを見てからGASへの送信に進む。リモート・混在の日はボタンを使い、月末は照合で補う。リモートで押し忘れが続く場合は集中モードで報告を促す通知が候補。外部から `start` / `end` を送るだけでは、画面の報告ボタンが行う勤務記録の保存は起きない。

次に使うのは [iPhoneでの確認と設定手順](iphone-shortcuts.md)。
