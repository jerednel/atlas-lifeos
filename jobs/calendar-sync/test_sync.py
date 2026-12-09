"""Run: python3 -I jobs/calendar-sync/test_sync.py  (no network, no credentials)."""
import importlib.util
import os
import unittest

spec = importlib.util.spec_from_file_location("sync", os.path.join(os.path.dirname(os.path.abspath(__file__)), "sync.py"))
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)

TIMED = {"start": "2026-11-24T13:00:00-06:00", "end": "2026-11-24T14:00:00-06:00", "title": "LT Content Session"}


class SyncTests(unittest.TestCase):
    def test_plan_adds_and_deletes(self):
        self.assertEqual(sync.plan({"a", "b"}, {"b", "c"}), (["a"], ["c"]))

    def test_plan_no_change(self):
        self.assertEqual(sync.plan({"a"}, {"a"}), ([], []))

    def test_id_is_stable_and_valid_for_google(self):
        i = sync.event_id(TIMED)
        self.assertEqual(i, sync.event_id(dict(TIMED)))
        self.assertTrue(set(i) <= set("0123456789abcdefghijklmnopqrstuv") and 5 <= len(i) <= 1024)

    def test_moved_or_renamed_meeting_gets_new_id(self):
        moved = {**TIMED, "start": "2026-11-24T14:00:00-06:00"}
        renamed = {**TIMED, "title": "Other"}
        self.assertEqual(len({sync.event_id(e) for e in (TIMED, moved, renamed)}), 3)

    def test_timed_event_body(self):
        b = sync.to_google(TIMED)
        self.assertEqual(b["start"], {"dateTime": TIMED["start"], "timeZone": sync.TZ})
        self.assertEqual(b["summary"], "LT Content Session")
        self.assertNotIn("attendees", b)

    def test_all_day_event_ends_next_day(self):
        b = sync.to_google({"date": "2026-11-27", "title": "OOO"})
        self.assertEqual((b["start"], b["end"]), ({"date": "2026-11-27"}, {"date": "2026-11-28"}))


if __name__ == "__main__":
    unittest.main()
