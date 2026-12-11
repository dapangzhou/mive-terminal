import json
import tempfile
import unittest
from pathlib import Path
import sys

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / "scripts"))
import pipeline as P


class TestArchive(unittest.TestCase):
    def test_archive_keeps_tags_and_rendered_html_for_future_backfill(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data").mkdir()
            (root / "reports").mkdir()
            (root / "archive").mkdir()
            for name in ("latest.json", "summaries.json", "candidates.md", "store.json", "ai_tags.json"):
                (root / "data" / name).write_text("{}" if name.endswith(".json") else "x")
            (root / "data" / "latest.json").write_text(json.dumps({
                "generated_utc": "2026-10-30T00:00:00+00:00",
            }))
            (root / "reports" / "2026-10-30-morning.html").write_text("<html>report</html>")
            old = P.ROOT_DIR
            try:
                P.ROOT_DIR = str(root)
                dst = Path(P.archive("2026-10-30-0812", "morning"))
            finally:
                P.ROOT_DIR = old
            self.assertTrue((dst / "ai_tags.json").exists(), "必须归档标签，否则历史回溯无法保真")
            self.assertEqual((dst / "2026-10-30-morning.html").read_text(), "<html>report</html>")

    def test_archive_infers_edition_and_skips_missing_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data").mkdir()
            (root / "reports").mkdir()
            (root / "data" / "latest.json").write_text(json.dumps({
                "generated_utc": "2026-10-30T14:00:00+00:00",
            }))
            old = P.ROOT_DIR
            try:
                P.ROOT_DIR = str(root)
                dst = Path(P.archive("2026-10-30-2212"))
            finally:
                P.ROOT_DIR = old
            self.assertTrue(dst.is_dir())
            self.assertFalse((dst / "2026-10-30-morning.html").exists())
            self.assertFalse((dst / "2026-10-30-evening.html").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
