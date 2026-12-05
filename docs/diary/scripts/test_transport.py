import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from generate_diary import address_parts, clean_address, segment
from transport import Railways, classify, load_ride_hint


class TransportTests(unittest.TestCase):
    def fixes(self, step, latitude=35.2):
        start = datetime.fromisoformat("2026-01-10T09:00:00+09:00")
        return [
            {
                "ts": start + timedelta(minutes=i),
                "ts_end": start + timedelta(minutes=i),
                "lat": latitude, "lng": 139.1 + i * step, "acc_m": 20,
            }
            for i in range(10)
        ]

    def test_bike_estimate_requires_a_matching_ride_and_preserves_road_without_it(self):
        points = self.fixes(0.005)
        with TemporaryDirectory() as folder:
            path = Path(folder) / "motorcycle.json"
            path.write_text('{"from":"出発市","to":"目的市"}', encoding="utf-8")
            start = points[0]["ts"]
            hint = load_ride_hint(path, start - timedelta(hours=1), start + timedelta(hours=1))
        self.assertEqual(classify(points, "出発市", "目的市", ride_hint=hint), ("bike", "estimate", None))
        self.assertEqual(classify(points, "出発市", "別の市", ride_hint=hint), ("road", "speed", None))
        self.assertEqual(classify(points, "出発市", "目的市", ride_hint=hint, dt01_connected=lambda *_: False),
                         ("road", "speed", None))
        self.assertEqual(classify(points[::4], "出発市", "目的市", ride_hint=hint), ("unknown", "none", None))

    def test_rail_movement_and_intercom_have_distinct_sources(self):
        points = self.fixes(0.005)
        rail = Railways({"name": "試験線", "geometry": {
            "type": "LineString", "coordinates": [[139.1, 35.2], [139.16, 35.2]]
        }})
        self.assertEqual(classify(points, "", "", rail), ("train", "rail", "試験線"))
        self.assertEqual(classify(points, "", "", rail, dt01_connected=lambda *_: True), ("train", "rail", "試験線"))
        self.assertEqual(classify(self.fixes(0.005, 35.3), "", "", rail, dt01_connected=lambda *_: True),
                         ("bike", "intercom", None))
        self.assertEqual(classify(self.fixes(0.0007), "", "", rail), ("walk", "speed", None))

    def test_recording_gap_splits_transit_and_address_note_is_removed(self):
        first = self.fixes(0.005)
        second = [{**row, "ts": row["ts"] + timedelta(hours=1), "ts_end": row["ts_end"] + timedelta(hours=1)}
                  for row in first]
        self.assertEqual([interval["fixes"] for interval in segment(first + second)], [first, second])
        address = clean_address("東京都試験市山町１丁目１−１ 試験ビル。端末の返した住所欄は座標と一致するため採用")
        self.assertEqual(address_parts(address), ("試験市", "試験ビル"))


if __name__ == "__main__":
    unittest.main()
