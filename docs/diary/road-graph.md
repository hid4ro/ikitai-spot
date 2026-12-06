# 日記の道路グラフ（D1）

## 範囲と更新

運用端末にある日記生成済みの日別 JSON（`YYYY-MM-DD.json`）から、`kind: move` かつ `mode: bike` または `walk` の `path` だけを読む。履歴の外接矩形に各辺 5 km の余白を取る。履歴に座標がなければ、対象の地域が決まってから手動で矩形を指定する。範囲外の点は D2 の入力時に範囲外として扱う。

初回は [Geofabrik の日本の OSM 抽出データ](https://download.geofabrik.de/asia/japan.html) などから対象を含む公開の広域 PBF スナップショットを取得する。対象範囲の計算と切り出しは運用端末で行う。毎月、利用可能な履歴から範囲を見直し、通常の移動が範囲外に増えたときや道路データが古くなったときに、スナップショットの取得から再実行する。運用側で元データの URL と取得日を控える。生成前後の節・辺数とサイズを確認し、数十 MB を超える場合は地域の分割を検討する。

```sh
python3 docs/diary/scripts/build_road_graph.py --diary /private/diary/out/????-??-??.json
# 上の結果は west, south, east, north。OSM の切り出しは端末内で実行する。
osmium extract --strategy complete_ways -b WEST,SOUTH,EAST,NORTH japan.osm.pbf -o region.osm.pbf
osmium cat region.osm.pbf -o region.osm
python3 docs/diary/scripts/build_road_graph.py \
  --bbox WEST SOUTH EAST NORTH --osm region.osm --output /private/diary/roads.json.gz
```

生成には Python 標準ライブラリを使う。切り出しと XML 変換には Osmium Tool が必要。生成先は日記生成端末の非公開領域に置く。グラフの範囲と確認地図からも日常の行動範囲が分かるため、日別 JSON、実範囲のグラフと地図はコミット対象から外す。

## 保存形式と D2 での読み方

1 地域につき gzip 圧縮 JSON ファイル 1 個。元 XML の SHA-256、ライセンス、形式のバージョン、範囲をヘッダーに持つ。OSM の道路上の隣接ノードを辺にし、ノード ID が同じ地点だけを接続する。曲がりを構成する中間ノードを保持するため、D2 は辺上に点を投影し、複数辺をたどって道路の形を復元できる。境界付近の辺には範囲外の端点が含まれうる。

- `nodes` の各行は `[OSMノードID, 経度, 緯度]`。
- `edges` の各行は `[始点インデックス, 終点インデックス, 長さcm, highway, 自転車, 徒歩, オートバイ]`。
- 各モードの重みは `[順方向のcm, 逆方向のcm]`。通行不可の方向は `null`。長さと同じ重みを使う。徒歩は歩道・歩行者道・階段を含む。モーターウェイとその連絡路は全モードで除く。
- 道路種、通行タグ、一方通行を扱う。条件付き通行、ノードの障害物、交差点での曲折規制は未対応。
- 設計書の道路条件は自転車向け。既存日記の `bike` は DT01 を根拠とするオートバイなので、双方の重みを持たせている。D2 でどちらを `bike` に使うかは確認事項。

## 公開データでの確認

東京駅周辺の公共エリア（W 139.764、S 35.680、E 139.770、N 35.685）の OSM XML で生成した。2,089 節、2,538 辺、gzip 52,975 バイト。通行可能辺は自転車 472、徒歩 2,360、オートバイ 504。これは処理確認用の範囲で、運用範囲は日記の入力が揃った時点で確定する。

[公開データの検証範囲地図](road-graph-validation.svg)
