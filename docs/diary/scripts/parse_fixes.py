#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
自動日記ステップ1：位置ログパーサー

3つの状態ファイル（1分間隔ジョブの自由文の実行ログ）から、その回の主fix
（時刻・座標・精度・住所）を抽出し、統合・重複除去して時系列JSONLを出す。

入力（読み取り専用。編集しない）:
  - ~/workspace/location-trivia/throttle_state.md        (location-trivia系の実行ログ)
  - ~/workspace/transfer-reminder/station_area_state.md  (station-departure-alerts系の実行ログ)
  - ~/workspace/location-trivia/spot_alert_state.md      (location-triviaのスポット判定ログ)

出力:
  - ~/workspace/location-trivia/diary/out/fixes.jsonl      (1行1fix、時刻順)
  - ~/workspace/location-trivia/diary/out/parse_stats.json (抽出統計)

fixの形式:
  {"ts": "2026-11-27T22:57:10+09:00", "ts_end": "...", "lat": .., "lng": ..,
   "acc_m": 52.4|null, "address": "..."|null, "sources": ["spot_alert", ...],
   "quality": "explicit"|"cross"}

抽出方針:
  - throttle/station: 「HH:MM発の実行」で始まる行を1エントリとし、最初に出てくる
    `location.get は/が成功し、` 直後の座標をその回の主fixとする（後続の座標は
    前回fixとの比較用なので拾わない）。座標直後の窓内に
    「タイムスタンプ YYYY-MM-DD HH:MM:SS JST」があれば時刻はそれを正とする。
    無いエントリは partial（HH:MMと座標だけ）として保持し、他ソースの
    complete fix と（HH:MM一致・座標25m以内）で突き合わせて日付を確定する。
  - spot_alert: 「- 備考（YYYY-MM-DD HH:MM）:」で始まるエントリを単位とし、
    見出しの日付を正とする。fixは次の3形式を拾う:
      (a) 新fix LAT, LNG（精度Am、HH:MM:SS JST、住所）
      (b) 住所（LAT, LNG、精度Am、取得HH:MM:SS JST）
      (c) （LAT, LNG、精度Am、位置取得時刻HH:MM(:SS)?）  ※旧形式
    取得失敗のエントリ（last_seen流用）は新fixとして扱わない。
  - 統合: 時刻順に並べ、90秒以内かつ25m以内の連続fixは同一runの二重記録と
    みなして1件に畳む（ts=最初、ts_end=最後、精度は最小のものを採用）。

使い方: python3 parse_fixes.py [--out-dir DIR]
"""

import argparse
import json
import math
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))
BASE = Path.home() / "workspace"
FILES = {
    "throttle": BASE / "location-trivia" / "throttle_state.md",
    "station": BASE / "transfer-reminder" / "station_area_state.md",
    "spot_alert": BASE / "location-trivia" / "spot_alert_state.md",
}

COORD = r"(3\d\.\d{3,}),\s*(13\d\.\d{3,})"
TS_FULL = re.compile(r"タイムスタンプ\s*(20\d\d-\d\d-\d\d)\s+(\d\d):(\d\d):(\d\d)\s*JST")
ACC = re.compile(r"精度約?\s*([\d.]+)\s*m")


def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def norm_address(addr):
    if not addr:
        return None
    a = addr.strip()
    a = re.sub(r"^日本、?\s*", "", a)
    a = re.sub(r"^〒\d{3}-\d{4}\s*", "", a)
    # 住所の後ろにぶら下がった括弧書き・区切りを落とす（例: "…Ｄ棟（" ）
    a = a.split("（")[0].rstrip("、・）) ")
    return a or None


def parse_runlog(path, source, stats):
    """throttle / station 形式: 1行1エントリ（HH:MM発の実行：…）"""
    text = path.read_text(encoding="utf-8", errors="replace")
    completes, partials = [], []
    entry_re = re.compile(r"^(\d\d):(\d\d)発の実行")
    primary_re = re.compile(r"location\.get\s*(?:は|が成功し、|も成功し、)\s*" + COORD)
    lines = text.splitlines()
    stats[source + "_lines"] = len(lines)
    n_entry = 0
    for line in lines:
        m = entry_re.match(line)
        if not m:
            continue
        n_entry += 1
        pm = primary_re.search(line)
        if not pm:
            continue
        lat, lng = float(pm.group(1)), float(pm.group(2))
        window = line[pm.end(): pm.end() + 320]
        tm = TS_FULL.search(window)
        am = ACC.search(window)
        acc = float(am.group(1)) if am else None
        addr = None
        paren = re.match(r"（([^）]*)）", window)
        if paren:
            inner = paren.group(1)
            adm = re.search(r"住所：(.+)$", inner)
            if adm:
                addr = adm.group(1)
            else:
                addr = inner.split("、")[0]
            addr = norm_address(addr)
        if tm:
            ts = datetime.strptime(
                tm.group(1) + " " + tm.group(2) + ":" + tm.group(3) + ":" + tm.group(4),
                "%Y-%m-%d %H:%M:%S").replace(tzinfo=JST)
            completes.append({"ts": ts, "lat": lat, "lng": lng, "acc_m": acc,
                              "address": addr, "sources": [source], "quality": "explicit"})
        else:
            partials.append({"hh": int(m.group(1)), "mm": int(m.group(2)),
                             "lat": lat, "lng": lng, "acc_m": acc,
                             "address": addr, "sources": [source]})
    stats[source + "_entries"] = n_entry
    stats[source + "_complete"] = len(completes)
    stats[source + "_partial"] = len(partials)
    return completes, partials


def parse_spot(path, stats):
    """spot_alert 形式: - 備考（YYYY-MM-DD HH:MM）: で始まるエントリ"""
    text = path.read_text(encoding="utf-8", errors="replace")
    head_re = re.compile(r"^- 備考（(20\d\d-\d\d-\d\d) (\d\d):(\d\d)）:", re.M)
    heads = list(head_re.finditer(text))
    stats["spot_alert_entries"] = len(heads)
    fixes = []
    n_fail = 0
    # (a) 新fix LAT, LNG（精度Am、HH:MM:SS JST、住所）: groups 1,2=coords 3=acc 4,5,6=h,m,s 7=addr
    pat_new = re.compile(r"新fix\s*" + COORD + r"（精度約?\s*([\d.]+)\s*m、(\d\d):(\d\d):(\d\d)\s*JST、([^）]+)）")
    # (b) （LAT, LNG、精度Am、取得HH:MM:SS JST）: groups 1,2=coords 3=acc 4,5,6=h,m,s
    pat_get = re.compile(COORD + r"、精度約?\s*([\d.]+)\s*m、取得(\d\d):(\d\d):(\d\d)\s*JST")
    # (c) （LAT, LNG、精度Am、位置取得時刻HH:MM(:SS)?）: groups 1,2=coords 3=acc 4,5=h,m 6=s|None
    pat_old = re.compile(COORD + r"、精度約?\s*([\d.]+)\s*m、位置取得時刻(\d\d):(\d\d)(?::(\d\d))?")
    for i, h in enumerate(heads):
        start = h.start()
        end = heads[i + 1].start() if i + 1 < len(heads) else len(text)
        entry = text[start:end]
        date = h.group(1)
        if "取得は失敗" in entry[:120] or "取得に失敗" in entry[:120]:
            n_fail += 1
            continue
        m = pat_new.search(entry)
        if m:
            ts = datetime.strptime(
                date + " " + m.group(4) + ":" + m.group(5) + ":" + m.group(6),
                "%Y-%m-%d %H:%M:%S").replace(tzinfo=JST)
            fixes.append({"ts": ts, "lat": float(m.group(1)), "lng": float(m.group(2)),
                          "acc_m": float(m.group(3)), "address": norm_address(m.group(7)),
                          "sources": ["spot_alert"], "quality": "explicit"})
            continue
        m = pat_get.search(entry)
        if m:
            before = entry[:m.start()]
            seg = re.split(r"[。\n]", before)[-1]
            seg = re.sub(r"^\s*位置取得に成功\s*", "", seg).strip()
            addr = norm_address(seg) if seg and len(seg) <= 60 else None
            ts = datetime.strptime(
                date + " " + m.group(4) + ":" + m.group(5) + ":" + m.group(6),
                "%Y-%m-%d %H:%M:%S").replace(tzinfo=JST)
            fixes.append({"ts": ts, "lat": float(m.group(1)), "lng": float(m.group(2)),
                          "acc_m": float(m.group(3)), "address": addr,
                          "sources": ["spot_alert"], "quality": "explicit"})
            continue
        m = pat_old.search(entry)
        if m:
            ts = datetime.strptime(
                date + " " + m.group(4) + ":" + m.group(5) + ":" + (m.group(6) or "00"),
                "%Y-%m-%d %H:%M:%S").replace(tzinfo=JST)
            fixes.append({"ts": ts, "lat": float(m.group(1)), "lng": float(m.group(2)),
                          "acc_m": float(m.group(3)), "address": None,
                          "sources": ["spot_alert"], "quality": "explicit"})
            continue
    stats["spot_alert_fail_entries"] = n_fail
    stats["spot_alert_complete"] = len(fixes)
    return fixes


def resolve_partials(partials, completes, stats):
    """partial（HH:MM+座標のみ）を complete fix と突き合わせて日付確定する。

    エントリ見出しの HH:MM は実行の予定分で、実際のfix時刻とは最大で
    数分ずれることがあるため、±2分・座標25m以内を候補とする。候補が
    複数日にまたがる場合は確定できないので落とす。
    """
    resolved, dropped, ambiguous = [], 0, 0
    for p in partials:
        p_min = p["hh"] * 60 + p["mm"]
        cands = []
        for c in completes:
            c_min = c["ts"].hour * 60 + c["ts"].minute
            if abs(c_min - p_min) <= 2 or abs(c_min - p_min) >= 1438:
                if haversine_m(p["lat"], p["lng"], c["lat"], c["lng"]) <= 25:
                    cands.append(c)
        if not cands:
            dropped += 1
            continue
        dates = {c["ts"].date() for c in cands}
        if len(dates) > 1:
            ambiguous += 1
            continue
        d0 = next(iter(dates))
        ts = datetime(d0.year, d0.month, d0.day, p["hh"], p["mm"], 0, tzinfo=JST)
        resolved.append({"ts": ts, "lat": p["lat"], "lng": p["lng"],
                         "acc_m": p["acc_m"], "address": p["address"],
                         "sources": list(p["sources"]), "quality": "cross"})
    stats["partials_resolved"] = len(resolved)
    stats["partials_dropped"] = dropped
    stats["partials_ambiguous"] = ambiguous
    return resolved


def dedupe(fixes, stats):
    """90秒以内・25m以内の連続fixを同一runの二重記録として畳む"""
    fixes = sorted(fixes, key=lambda f: f["ts"])
    out = []
    for f in fixes:
        if out:
            last = out[-1]
            dt = (f["ts"] - last["_last_ts"]).total_seconds()
            d = haversine_m(f["lat"], f["lng"], last["lat"], last["lng"])
            if dt <= 90 and d <= 25:
                last["_last_ts"] = max(last["_last_ts"], f["ts"])
                last["sources"] = sorted(set(last["sources"]) | set(f["sources"]))
                if f["acc_m"] is not None and (last["acc_m"] is None or f["acc_m"] < last["acc_m"]):
                    last["acc_m"] = f["acc_m"]
                if not last["address"] and f["address"]:
                    last["address"] = f["address"]
                if f["quality"] == "explicit":
                    last["quality"] = "explicit"
                continue
        g = dict(f)
        g["_last_ts"] = f["ts"]
        out.append(g)
    stats["fixes_before_dedupe"] = len(fixes)
    stats["fixes_after_dedupe"] = len(out)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default=str(BASE / "location-trivia" / "diary" / "out"))
    args = ap.parse_args()
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stats = {}
    completes, partials = [], []
    for src in ("throttle", "station"):
        c, p = parse_runlog(FILES[src], src, stats)
        completes += c
        partials += p
    completes += parse_spot(FILES["spot_alert"], stats)
    resolved = resolve_partials(partials, completes, stats)
    merged = dedupe(completes + resolved, stats)

    out_path = out_dir / "fixes.jsonl"
    with out_path.open("w", encoding="utf-8") as fh:
        for f in merged:
            fh.write(json.dumps({
                "ts": f["ts"].isoformat(),
                "ts_end": f["_last_ts"].isoformat(),
                "lat": f["lat"], "lng": f["lng"],
                "acc_m": f["acc_m"], "address": f["address"],
                "sources": f["sources"], "quality": f["quality"],
            }, ensure_ascii=False) + "\n")
    if merged:
        stats["range"] = [merged[0]["ts"].isoformat(), merged[-1]["_last_ts"].isoformat()]
        by_date = {}
        for f in merged:
            key = f["ts"].date().isoformat()
            by_date[key] = by_date.get(key, 0) + 1
        stats["fixes_by_date"] = by_date
    (out_dir / "parse_stats.json").write_text(
        json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    print("wrote " + str(out_path) + " (" + str(len(merged)) + " fixes)", file=sys.stderr)


if __name__ == "__main__":
    main()
