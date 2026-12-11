# 自動日記の資料置き場

「行きたいスポット通知」（ikitai-spot）に自動日記を組み込むための資料一式。デザイン担当（くろこ先生）と実装担当（Codex先生）の共通の読み物として、みゅーちゃんが 2026-12-05 に置いた。

## 自動日記とは

ひろむの位置チェック（1分間隔）の記録から、1日の滞在・移動を定型文で自動生成する日記。1日の区切りは朝4時。毎朝4:30に前日分が自動生成される（ステップ1まで稼働中）。

## 資料

| ファイル | 内容 |
|---|---|
| diary_synthesis_20261127.md | 3者（ぴーたん・ふーたん・くろにゃん）のブレストを統合した設計の叩き台。本人の決定4点（1日の区切りは朝4時／仕事も普通に記録／バイク判定はDT01／ほか）を含む |
| （削除） | ステップ0の報告書は個人の位置情報を含むため、公開リポジトリから外した |
| diary_step1_20261128.md | ステップ1（MVP：位置ログ＋台帳で定型日記を毎朝自動生成）の実施記録。パーサーと生成の仕様、観察期間で見るべき欠け・誤りのパターン |
| scripts/generate_diary.py | 日記の Markdown とスペース連携用 JSON を生成するスクリプト |
| scripts/parse_fixes.py | 状態ファイル3件から位置fixを抽出・統合するパーサー |
| scripts/transport.py | 位置fixから移動手段を判定するモジュール |
| samples/2026-11-27.md | 日記の実物サンプル（移動の多い日：出勤・映画・帰宅） |
| samples/2026-12-04.md | 日記の実物サンプル（直近の平日） |

## ステップ計画（統合叩き台より）

- ステップ0：前提確認（完了）
- ステップ1：位置ログ＋台帳の定型日記を毎朝自動生成（完了・稼働中）
- ステップ2：写真の自動取り込みの検証（未着手）
- ステップ3：移動手段のラベル（電車／徒歩／道路移動／DT01接続でバイク）と、バイクの日のツーリングカード（← 今回のお題）
- ステップ4：「何をしたか」の充実（カレンダー・Gmail・チャット、AI文章化）

## 今回のお願い

- くろこ先生：日記の組み込みデザイン（スペース内での置き場所・日別ビュー・ツーリングカード）と、スペース全体のデザインのリファイン。成果物はCodex先生へ渡せるデザイン仕様の形で。
- Codex先生：データ連携と土台の実装（スペース側で日記を読んで表示できる状態、ステップ3のラベル付け）。バイク判定はDT01（バイク用Bluetoothインカム）の接続記録が本命だが、取得経路が未確定なら速度と道路移動からの推定で実装し、後から差し替えられる構造にすること。
- 2026-12-06 にバイクでの初めての外出があり、その走行がバイクとして判定されるかを確かめる（行き先などの詳細は個人情報のため省略）。

## Muse VM とスペースの連携

Muse VM の `~/workspace/location-trivia/diary/scripts/` で、このディレクトリの `generate_diary.py` と `transport.py` を既存の `parse_fixes.py` と同じ場所に配置します。`diary-daily-generate` の実行コマンドは引き続き `python3 ~/workspace/location-trivia/diary/scripts/generate_diary.py` です。日付を引数に渡すと指定日を再生成できます。

生成成功後に `~/workspace/location-trivia/diary/out/YYYY-MM-DD.json` を読み、スペース `xing-kitaisupotutotong-zhi` のオーナー認証済みアクション `saveDiary` の引数に JSON オブジェクトを渡します。同じ日付への再送は同じ日記を更新します。画面の「日記」からも、生成 JSON や既存の `YYYY-MM-DD.md` を取り込めます。

```json
{
  "date": "2026-01-10",
  "generatedAt": "2026-01-11T04:30:00+09:00",
  "status": "ok",
  "coverage": { "fixes": 10, "coveredMin": 30, "gapMin": 1410 },
  "markdown": "# 自動日記 2026-01-10\n",
  "digest": null,
  "firsts": [],
  "items": [
    {
      "kind": "move",
      "start": "2026-01-11T01:00:00+09:00",
      "end": "2026-01-11T01:30:00+09:00",
      "mode": "bike",
      "modeSource": "estimate",
      "distanceKm": 12.5,
      "fromMunicipality": "出発地",
      "toMunicipality": "目的地",
      "path": []
    }
  ]
}
```

`date` の04:00から翌04:00までが1日です。時刻はオフセット付き ISO 8601、地図の経路は `[経度, 緯度]` の配列です。データには日記の本文と位置情報が含まれるため、生成した JSON は VM からオーナー専用アクションに渡します。生成失敗をカレンダーに表示する場合は、送信側から同じ日付で `status: "failed"`、`markdown: ""`、`items: []` を渡せます。細かい型は [saveDiary のスキーマ](../../shared/diary.ts)を参照してください。

### バイク判定

DT01 の取得を接続するまでは、日付ごとの `~/workspace/location-trivia/diary/inputs/YYYY-MM-DD/motorcycle.json` に走行の手掛かりを置けます。内容は `{"from":"出発地の住所の一部","to":"目的地の住所の一部"}` または `{"startedAt":"オフセット付き開始時刻","endedAt":"オフセット付き終了時刻"}` です。位置fixに時刻または住所が一致し、速度と距離の条件を満たす移動区間が「バイク?」になります。走行の手掛かりがない車両速度の区間は「道路移動」と表示します。

鉄道照合には VM の `~/workspace/location-trivia/railways/lines_asset.json` を使います。別の場所にある場合は `--railways` で指定できます。DT01 の接続ログの取得が決まったら `classify` の `dt01_connected(start, end)` に接続します。

### 経路の推測

04:30の生成と同じ `generate_diary.py` が、区切りを出した直後に
`diary_routes.py` を呼びます。リポジトリの依存をインストールし、実行環境の
PATH に Bun を置くか `DIARY_BUN` で指定します。道路には Python の
`numpy`、タイルの構築には `osmium` も必要です。タイルの場所は
`DIARY_ROAD_TILES`（既定は日記ディレクトリの `data/road-tiles`）。
`inputs/YYYY-MM-DD/routes.json` があれば駅名・時刻だけに整理した追加の
材料（`RunOptions`）を読みます。会話の原文と生fixは追加データに書き出しません。

元の `path` と Markdown を維持し、鉄道は `transit`、道路は
`roadRoute` に形状と根拠を追加します。欠測をまたぐ道路ジオメトリは出力しません。
従来と同じオーナー認証付きの送信処理へ生成 JSON を渡します。

過去日は元の sidecar を保存したまま、別ディレクトリに一度だけ作成します。
結果を確認してから既存の取り込み経由で反映します。

```sh
python docs/diary/scripts/diary_routes.py ORIGINAL_DIR STAGING_DIR \
  --evidence INPUTS_DIR --tiles ROAD_TILES_DIR --tracks TRACKS_DIR
```

`--tracks` は省略できます。各ファイル名は `YYYY-MM-DD.json`、キーは移動開始の
ISO時刻、値は `[UNIX秒, 緯度, 経度, 精度mまたはnull]` の配列です。
Markdownのみの試行には `--markdown-only` を使うと `YYYY-MM-DD-input.md` を読みます。

車（`road`）も道路照合に渡します。走行fixがない過去日は、既存の
`path` に両端があればその2点からローカルの道路網で経路を推定します。
旧タイルでは車も既存の motor 列を使い、新しいタイルでは
`motorcar` の通行条件を反映した車用列を使います。どちらの端点も
得られない区間は、前後に位置の分かる記録があるときだけ地図でつなぎます。

別の資料で裏付けた鉄道区間は、日別の `routes.json` の
`observedRail` に追加できます。キーは移動開始を UTC の
`toISOString()` 形式で表した時刻、値は根拠参照付きの `transit` です。
この場合は重なる記録なし区間があっても鉄道形状を優先し、
元の欠測とfixは保持します。

### 滞在をはさむ折り返しと乗車記録

通常の経路推定後、最後の系統の到着駅付近で45分以内の滞在があり、経路上の手前の駅へ所要時間が合う範囲で戻った場合に限り、行きの最終 leg に `overrunTo` を付け、`role: "overrun-return"` の電車移動を挿入する。元の滞在、記録なし、path、Markdown は保持する。地図では戻りを細い破線で重ねる。

観測した乗車または会話の終点を越えた場合は、ローカルの N02 線形に投影して進行方向を確認する。既知の終点までの leg は保持し、その先の往復には必要に応じて `offMaster`（lineKey、fromPoint、toPoint、任意の stationName）を付ける。駅名が取れない場合は距離で表示する。質問やマスターの編集は行わない。

0018 の移行後、saveDiary で乗車区間を同期する。日付を再送すると、その日だけを出所とする不要な区間を外す。複数日で同じ区間を共有する場合は diaryDates に全日付、diaryDate に代表日を残す。手入力区間と full 行は保護する。Markdown だけの再送は元の項目を保つ。駅が未収録の区間は保留し、取り込み時およびオーナーの resolveDiaryStations で保留日の項目を再照合する。候補は A（未取り込み）、B（新駅等）、C（表記）、D（系統不一致）の暫定分類。listDiaryStationCandidates はオーナー専用。位置を含むため内容を出力・共有しない。
