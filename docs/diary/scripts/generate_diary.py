#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
自動日記：定型日記ジェネレータ

parse_fixes.py が出した fixes.jsonl と台帳（seen_*）から、AI文面を使わず
定型文で1日分の日記を組み立てる。1日の区切りは朝4時（04:00〜翌04:00）。

- 滞在: 200m以内に収まるfixの集まりが10分以上続いた区間
- 移動: 滞在と滞在の間（距離はfix間の直線距離の合計）
- 記録なし: fixが20分以上途切れた区間。「0件（取得できたが何もなかった）」
  と「未取得（fix自体が無い）」は文面で区別する
- 台帳: seen_places / seen_lines / seen_wards / seen_prefectures の
  その日付の行を「初めての記録」として載せる（参照のみ。台帳は書き換えない）

使い方:
  python3 generate_diary.py                 # 前日分（04:00区切り）を生成
  python3 generate_diary.py 2026-11-27      # 指定日分を生成
出力: ~/workspace/location-trivia/diary/YYYY-MM-DD.md と out/YYYY-MM-DD.json
"""

import argparse
import json
import math
import os
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from diary_routes import enrich
from transport import classify, load_railways, load_ride_hint

JST = timezone(timedelta(hours=9))
BASE = Path.home() / "workspace"
DIARY_DIR = BASE / "location-trivia" / "diary"
FIXES = DIARY_DIR / "out" / "fixes.jsonl"
INPUTS_DIR = DIARY_DIR / "inputs"
HOME = (0.0, 0.0)  # 自宅アンカー（location-trivia ジョブの定義）
STAY_RADIUS_M = 200
STAY_MIN_MIN = 10
GAP_MIN = 20


def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def fmt_t(dt):
    return dt.strftime("%H:%M")


def fmt_dur(minutes):
    minutes = int(round(minutes))
    if minutes < 60:
        return str(minutes) + "分"
    h, m = divmod(minutes, 60)
    return str(h) + "時間" + (str(m) + "分" if m else "")


def load_fixes():
    fixes = []
    for line in FIXES.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        f = json.loads(line)
        f["ts"] = datetime.fromisoformat(f["ts"])
        f["ts_end"] = datetime.fromisoformat(f["ts_end"])
        f["address"] = clean_address(f.get("address"))
        fixes.append(f)
    return fixes


def segment(fixes):
    """fix列を (stays, transits) に分ける。transit は stay 間のfix列。

    クラスタは空間（200m）だけでなく時間でも切る: fixが GAP_MIN 以上
    途切れたら別クラスタにする（オフラインの穴を滞在が跨がないように）。
    """
    clusters = []  # (fixes, centroid)
    cur, clat, clng, n = [], 0.0, 0.0, 0
    prev = None
    for f in fixes:
        if cur:
            clat_c, clng_c = clat / n, clng / n
            gap_min = (f["ts"] - prev["ts_end"]).total_seconds() / 60
            if haversine_m(f["lat"], f["lng"], clat_c, clng_c) > STAY_RADIUS_M or gap_min >= GAP_MIN:
                clusters.append(cur)
                cur, clat, clng, n = [], 0.0, 0.0, 0
        cur.append(f)
        clat += f["lat"]
        clng += f["lng"]
        n += 1
        prev = f
    if cur:
        clusters.append(cur)
    items = []  # {"kind": "stay"|"transit", "fixes": [...]}
    buf = []
    for c in clusters:
        if buf and (c[0]["ts"] - buf[-1]["ts_end"]).total_seconds() / 60 >= GAP_MIN:
            items.append({"kind": "transit", "fixes": buf})
            buf = []
        span_min = (c[-1]["ts_end"] - c[0]["ts"]).total_seconds() / 60
        if span_min >= STAY_MIN_MIN:
            if buf:
                items.append({"kind": "transit", "fixes": buf})
                buf = []
            items.append({"kind": "stay", "fixes": c})
        else:
            buf += c
    if buf:
        items.append({"kind": "transit", "fixes": buf})
    return items


def clean_address(address):
    return re.split(r"[。．、\s（(]*端末の返した住所欄は", address, maxsplit=1)[0].strip() or None if address else None


def address_parts(address):
    if not address:
        return "", "不明な場所"
    local = re.sub(r"^(?:東京都|北海道|京都府|大阪府|[^\s]{2,3}県)", "", address)
    match = re.match(r"^(.+?[市区町村])(.+)$", local)
    municipality, rest = match.groups() if match else (local, "")
    if rest.startswith("市"):
        municipality, rest = municipality + "市", rest[1:]
    building = re.search(r"[0-9０-９][\s　]+([^\d０-９].+)$", rest)
    district = re.match(r"^.*?([0-9０-９]+丁目)", rest)
    place = building.group(1).strip() if building else district.group() if district else re.split(r"[0-9０-９]", rest)[0]
    return municipality, place.strip() or municipality


def stay_label(fixes):
    clat = sum(f["lat"] for f in fixes) / len(fixes)
    clng = sum(f["lng"] for f in fixes) / len(fixes)
    addrs = Counter(f["address"] for f in fixes if f["address"])
    addr = addrs.most_common(1)[0][0] if addrs else None
    if haversine_m(clat, clng, HOME[0], HOME[1]) <= 250:
        return "自宅", addr
    return addr, addr


def load_ledger(day):
    """seen_* から day 日付の行を拾う。台帳は読み取り専用。"""
    lt = BASE / "location-trivia"
    out = {"places": [], "lines": [], "wards": [], "prefectures": []}
    p = lt / "seen_places.md"
    if p.exists():
        for m in re.finditer(r"^\|\s*(20\d\d-\d\d-\d\d)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|",
                             p.read_text(encoding="utf-8", errors="replace"), re.M):
            if m.group(1) == day:
                out["places"].append((m.group(2), m.group(3)))
    p = lt / "seen_lines.md"
    if p.exists():
        for m in re.finditer(r"^-\s*(20\d\d-\d\d-\d\d)\s+([^（\n]+)",
                             p.read_text(encoding="utf-8", errors="replace"), re.M):
            if m.group(1) == day:
                out["lines"].append(m.group(2).strip())
    p = lt / "seen_wards.md"
    if p.exists():
        for m in re.finditer(r"^\|\s*(20\d\d-\d\d-\d\d)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|",
                             p.read_text(encoding="utf-8", errors="replace"), re.M):
            if m.group(1) == day:
                out["wards"].append((m.group(2), m.group(3)))
    p = lt / "seen_prefectures.md"
    if p.exists():
        for m in re.finditer(r"^\|\s*(20\d\d-\d\d-\d\d)\s*\|\s*([^|]+?)\s*\|",
                             p.read_text(encoding="utf-8", errors="replace"), re.M):
            if m.group(1) == day:
                out["prefectures"].append(m.group(2))
    return out


def build(day_str, now, *, day_data=None, railways=None, ride_hint=None, dt01_connected=None, route_tracks=None):
    day = date.fromisoformat(day_str)
    win_start = datetime.combine(day, time(4, 0), JST)
    win_end = win_start + timedelta(days=1)
    eff_end = max(win_start, min(win_end, now))  # 生成時点でまだ終わっていない日は「ここまで」
    fixes = [dict(f, ts_end=min(f["ts_end"], eff_end)) for f in load_fixes() if win_start <= f["ts"] < eff_end]
    ledger = load_ledger(day_str)

    # 文字起こしダイジェスト（inputs/<日付>/transcript_digest.md があれば取り込む）
    digest_path = INPUTS_DIR / day_str / "transcript_digest.md"
    digest_text = ""
    if digest_path.is_file():
        digest_text = digest_path.read_text(encoding="utf-8").strip()
        # ダイジェスト側の先頭H1（タイトル）は節見出しと重なるので取り除く
        if digest_text.startswith("# "):
            digest_text = digest_text.split("\n", 1)[1].lstrip() if "\n" in digest_text else ""

    lines = []
    lines.append("# 自動日記 " + day_str + "（04:00〜翌04:00）")
    lines.append("")
    if digest_text:
        lines.append("生成: " + now.strftime("%Y-%m-%d %H:%M") + " JST／定型文＋文字起こしダイジェスト・ステップ1")
    else:
        lines.append("生成: " + now.strftime("%Y-%m-%d %H:%M") + " JST／定型文（AI文面なし）・ステップ1")
    if eff_end < win_end:
        lines.append("※ この日はまだ終わっていないため、生成時点までの記録です。")
    lines.append("")

    # ---- 概要と時系列 ----
    items_for_space = []
    covered_min = 0
    gap_min = (eff_end - win_start).total_seconds() / 60
    if not fixes:
        if win_start < eff_end:
            items_for_space.append({"kind": "gap", "start": win_start.isoformat(), "end": eff_end.isoformat()})
        lines.append("## 概要")
        lines.append("- この日の位置記録は取得できませんでした（未取得）。fix 0件です。")
        lines.append("")
        lines.append("## 時系列")
        lines.append("- " + fmt_t(win_start) + "〜翌" + fmt_t(win_end) + " 記録なし（位置が取得できなかった日）")
        lines.append("")
    else:
        items = segment(fixes)
        # gaps（記録なし）
        gaps = []
        prev_end = win_start
        for f in fixes:
            if (f["ts"] - prev_end).total_seconds() / 60 >= GAP_MIN and prev_end >= win_start:
                gaps.append((prev_end, f["ts"]))
            prev_end = max(prev_end, f["ts_end"])
        if (eff_end - prev_end).total_seconds() / 60 >= GAP_MIN:
            gaps.append((prev_end, eff_end))
        covered_min = 24 * 60 - sum((b - a).total_seconds() / 60 for a, b in gaps)
        if eff_end < win_end:
            covered_min = (eff_end - win_start).total_seconds() / 60 - \
                sum((b - a).total_seconds() / 60 for a, b in gaps)
        gap_min = sum((b - a).total_seconds() / 60 for a, b in gaps)
        stay_names = []
        for it in items:
            if it["kind"] == "stay":
                name, _ = stay_label(it["fixes"])
                if name and name not in stay_names:
                    stay_names.append(name)
        # 距離は移動区間だけで数える（滞在中のGPSの揺れを距離に混ぜない）
        total_km = 0.0
        prev_last = None
        for it in items:
            fs = it["fixes"]
            if prev_last is not None:
                total_km += haversine_m(prev_last["lat"], prev_last["lng"],
                                        fs[0]["lat"], fs[0]["lng"]) / 1000
            if it["kind"] == "transit":
                for a, b in zip(fs, fs[1:]):
                    total_km += haversine_m(a["lat"], a["lng"], b["lat"], b["lng"]) / 1000
            prev_last = fs[-1]

        lines.append("## 概要")
        lines.append("- 記録: fix " + str(len(fixes)) + "件／カバー " + fmt_dur(max(covered_min, 0)) +
                     "（記録なし " + fmt_dur(gap_min) + "）")
        lines.append("- 移動距離の目安: 約" + format(total_km, ".1f") + "km（移動区間のfix間の直線距離の合計）")
        lines.append("- 主な滞在: " + ("、".join(stay_names) if stay_names else "なし（滞在と判定できる区間はありませんでした）"))
        lines.append("")
        lines.append("## 時系列")
        # gaps と items を時刻順にマージ
        events = []
        for it in items:
            events.append((it["fixes"][0]["ts"], "item", it))
        for a, b in gaps:
            events.append((a, "gap", (a, b)))
        events.sort(key=lambda e: e[0])
        prev_stay_name = None
        prev_stay_address = None
        for event_index, (_, kind, obj) in enumerate(events):
            if kind == "gap":
                a, b = obj
                lines.append("- " + fmt_t(a) + "〜" + fmt_t(b) + " 記録なし（位置が取得できなかった時間帯）")
                items_for_space.append({"kind": "gap", "start": a.isoformat(), "end": b.isoformat()})
                continue
            it = obj
            fs = it["fixes"]
            t0, t1 = fs[0]["ts"], fs[-1]["ts_end"]
            interval = {"start": t0.isoformat(), "end": t1.isoformat()}
            if it["kind"] == "stay":
                name, addr = stay_label(fs)
                label = name if name else "不明な場所"
                detail = "（" + addr + "）" if addr and addr != name else ""
                lines.append("- " + fmt_t(t0) + "〜" + fmt_t(t1) + " " + label + "に滞在" + detail)
                prev_stay_name = label
                prev_stay_address = addr
                municipality, place = address_parts(addr)
                items_for_space.append({
                    "kind": "stay", **interval, "place": ("自宅" if name == "自宅" else place)[:100],
                    "address": (addr or "")[:250], "municipality": municipality[:100], "isHome": name == "自宅",
                    "lat": sum(f["lat"] for f in fs) / len(fs), "lng": sum(f["lng"] for f in fs) / len(fs),
                })
            else:
                dist_km = 0.0
                for a, b in zip(fs, fs[1:]):
                    dist_km += haversine_m(a["lat"], a["lng"], b["lat"], b["lng"]) / 1000
                dur = (t1 - t0).total_seconds() / 60
                from_addr = fs[0]["address"] or prev_stay_name or "不明"
                to_addr = fs[-1]["address"] or "不明"
                if t0 < t1:
                    travel_origin = fs[0]["address"] or prev_stay_address
                    known_stays = 0 < event_index < len(events) - 1 and all(
                        events[i][1] == "item" and events[i][2]["kind"] == "stay"
                        for i in (event_index - 1, event_index + 1))
                    mode, source, line_name = classify(fs, travel_origin or from_addr, to_addr, railways,
                                                       ride_hint, dt01_connected, known_stays=known_stays)
                    movement = {
                        "kind": "move", **interval, "mode": mode, "modeSource": source, "distanceKm": round(dist_km, 3),
                        "fromMunicipality": address_parts(travel_origin)[0][:100],
                        "toMunicipality": address_parts(fs[-1]["address"])[0][:100],
                        "path": [[round(f["lng"], 5), round(f["lat"], 5)] for f in fs],
                    }
                    if line_name:
                        movement["lineName"] = line_name[:100]
                    items_for_space.append(movement)
                    if route_tracks is not None:
                        by_time = {f["ts"].timestamp(): (f["lat"], f["lng"], f.get("acc_m")) for f in fs}
                        route_tracks[interval["start"]] = [(stamp, *by_time[stamp]) for stamp in sorted(by_time)]
                lines.append("- " + fmt_t(t0) + "〜" + fmt_t(t1) + " 移動: " + from_addr +
                             " → " + to_addr + "（約" + format(dist_km, ".1f") + "km、" + fmt_dur(dur) + "）")
        lines.append("")

    # ---- 台帳 ----
    lines.append("## 台帳の記録（この日の初めて）")
    any_ledger = False
    if ledger["prefectures"]:
        any_ledger = True
        lines.append("- 初めての都道府県: " + "、".join(ledger["prefectures"]))
    if ledger["places"]:
        any_ledger = True
        lines.append("- 初めての市区町村: " + "、".join(
            name + "（" + area + "）" for name, area in ledger["places"]))
    if ledger["wards"]:
        any_ledger = True
        lines.append("- 初めての区: " + "、".join(city + " " + ward for city, ward in ledger["wards"]))
    if ledger["lines"]:
        any_ledger = True
        lines.append("- 初めての路線: " + "、".join(ledger["lines"]))
    if not any_ledger:
        lines.append("- この日の新規記録はありません（台帳は確認できており、初めての記録が0件の日です）。")
    lines.append("")

    # ---- 会話の記録（文字起こしダイジェスト） ----
    if digest_text:
        lines.append("## 会話の記録（文字起こしから）")
        lines.append("")
        lines.append(digest_text)
        lines.append("")

    lines.append("※ 台帳の日付は暦日（00:00区切り）で記録されているため、04:00区切りの")
    lines.append("　 この日記とは最大で4時間ずれます。深夜0〜4時の「初めて」は前日側の")
    lines.append("　 日記に載る場合があります。")
    if day_data is not None:
        day_data.update({
            "date": day_str, "generatedAt": now.isoformat(), "status": "ok",
            "coverage": {"fixes": len(fixes), "coveredMin": max(0, covered_min), "gapMin": gap_min},
            "digest": digest_text or None,
            "firsts": ([{"kind": "municipality", "label": name} for name, _ in ledger["places"]] +
                       [{"kind": "municipality", "label": city + " " + ward} for city, ward in ledger["wards"]] +
                       [{"kind": "line", "label": name} for name in ledger["lines"]]),
            "items": items_for_space,
        })
    return "\n".join(lines) + "\n"


def write_atomic(path, content):
    tmp = NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False)
    try:
        with tmp:
            tmp.write(content)
        Path(tmp.name).replace(path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def main():
    now = datetime.now(JST)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("day", nargs="?", type=date.fromisoformat, default=(now - timedelta(days=1)).date())
    parser.add_argument("--railways", type=Path, help="optional path to the existing railway GeoJSON asset")
    args = parser.parse_args()
    day_str = args.day.isoformat()
    # パーサーを先に回して最新の fixes.jsonl を使う
    subprocess.run([sys.executable, str(Path(__file__).with_name("parse_fixes.py"))],
                   check=True, capture_output=True)

    railways = None
    paths = [args.railways] if args.railways else [
        BASE / "location-trivia" / "railways" / "lines_asset.json",
        Path(__file__).resolve().parents[3] / "client" / "src" / "assets" / "visited-lines.ts",
    ]
    for path in paths:
        if not path.is_file():
            continue
        try:
            railways = load_railways(path)
            break
        except (OSError, ValueError, TypeError, KeyError, IndexError) as error:
            print(f"鉄道データを読み込めませんでした: {path}: {error}", file=sys.stderr)

    win_start = datetime.combine(args.day, time(4), JST)
    ride_hint = None
    try:
        ride_hint = load_ride_hint(INPUTS_DIR / day_str / "motorcycle.json", win_start, win_start + timedelta(days=1))
    except (OSError, ValueError) as error:
        print(f"バイク走行の手掛かりを読み込めませんでした: {error}", file=sys.stderr)

    payload = {}
    tracks = {}
    text = build(day_str, now, day_data=payload, railways=railways, ride_hint=ride_hint, route_tracks=tracks)
    out = DIARY_DIR / (day_str + ".md")
    write_atomic(out, text)
    print("wrote " + str(out))

    payload["markdown"] = text
    tiles = Path(os.environ.get("DIARY_ROAD_TILES", str(DIARY_DIR / "data" / "road-tiles")))
    payload = enrich(payload, INPUTS_DIR, tiles, tracks)
    sidecar = FIXES.with_name(day_str + ".json")
    write_atomic(sidecar, json.dumps(payload, ensure_ascii=False, allow_nan=False) + "\n")
    print("wrote " + str(sidecar))


if __name__ == "__main__":
    main()
