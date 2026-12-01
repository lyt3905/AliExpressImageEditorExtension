from pathlib import Path
import json
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import venv

CONNECTOR = Path(__file__).resolve().parents[1] / "autoitem" / "connector"


BRIDGE_FIXTURE = """
from functools import partial
from pathlib import Path
import sys

connector, state, project, downloads = map(Path, sys.argv[1:])
sys.path.insert(0, str(connector))
import audit_jobs
import bridge

audit_jobs.handle_request = partial(audit_jobs.handle_request, project=project, downloads=downloads)
bridge.main(state)
"""


FIXTURE = """
import argparse
import json
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("action")
parser.add_argument("--expected-shop")
parser.add_argument("--config-dir", type=Path)
parser.add_argument("--data-root", type=Path)
parser.add_argument("--job-dir", type=Path)
args = parser.parse_args()
assert args.action == "browser-audit"
project = Path.cwd()
if args.expected_shop == "4":
    assert args.config_dir == project / "local" / "shops" / "4"
    assert args.data_root == project / "data" / "shops" / "4"
else:
    assert args.expected_shop == "7"
    assert args.config_dir == project / "local"
    assert args.data_root == project / "data"
job = args.job_dir
count = job / "launches"
launches = int(count.read_text()) + 1 if count.exists() else 1
count.write_text(str(launches))
status = job / "status.json"
def update(state, finished=False):
    temporary = job / "fixture.tmp"
    temporary.write_text(json.dumps({"state": state, "total": 13, "processed": 13 if state == "done" else 5,
                                     "review": 2, "message": state, "retryable": state != "paused",
                                     "finished": finished}), encoding="utf-8")
    temporary.replace(status)
update("running")
deadline = time.monotonic() + 12
while (args.config_dir / "hold").exists():
    assert time.monotonic() < deadline
    time.sleep(0.05)
if (args.config_dir / "pause").exists() and launches == 1:
    update("paused")
else:
    (job / "index.html").write_text("<h1>13 synthetic products</h1>")
    update("error" if (args.config_dir / "terminal-error").exists() else "done", finished=True)
"""


@unittest.skipUnless(sys.platform == "win32", "Windows native connector")
class AuditConnectorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.project = Path(scratch.name) / "audit project"
        cls.project.mkdir()
        (cls.project / "local" / "shops" / "4").mkdir(parents=True)
        (cls.project / "data").mkdir()
        venv.EnvBuilder().create(cls.project / ".venv")
        package = cls.project / "mye_c_automation"
        package.mkdir()
        (package / "__main__.py").write_text(FIXTURE, encoding="utf-8")

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.state = root / "connector"
        self.downloads = root / "Downloads with spaces"
        self.downloads.mkdir()
        self.pause = self.project / "local" / "pause"
        self.pause.unlink(missing_ok=True)
        self.terminal_error = self.project / "local" / "terminal-error"
        self.terminal_error.unlink(missing_ok=True)
        self.hold = self.project / "local" / "hold"
        self.hold.unlink(missing_ok=True)
        self.addCleanup(self.hold.unlink, missing_ok=True)

    def call(self, operation, shop_id=7):
        data = json.dumps({"type": operation, "shopId": shop_id}).encode("utf-8")
        completed = subprocess.run(
            [sys.executable, "-X", "utf8", "-B", "-c", BRIDGE_FIXTURE, str(CONNECTOR), str(self.state),
             str(self.project), str(self.downloads)],
            input=struct.pack("<I", len(data)) + data, capture_output=True, timeout=5, check=True,
        )
        self.assertGreaterEqual(len(completed.stdout), 4, completed.stderr.decode("utf-8", errors="replace"))
        size = struct.unpack("<I", completed.stdout[:4])[0]
        self.assertEqual(size, len(completed.stdout[4:]))
        reply = json.loads(completed.stdout[4:])
        self.assertEqual("audit-status", reply["type"])
        return reply

    def wait(self, *states, shop_id=7):
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            result = self.call("audit-status", shop_id)
            if result["state"] in states:
                return result
            time.sleep(0.1)
        self.fail(result)

    def test_supports_only_the_configured_shops(self):
        self.assertEqual(self.call("audit-status")["state"], "idle")
        self.assertEqual(self.call("audit-start", 99)["state"], "error")
        self.assertFalse(any(self.downloads.iterdir()))

    def test_62_shop_runs_with_its_own_paths_and_keeps_shana1_job(self):
        self.assertEqual(self.call("audit-status", 4)["state"], "idle")
        self.hold.touch()
        shana = self.call("audit-start")
        try:
            shop62 = self.call("audit-start", 4)
            self.assertIn(shop62["state"], ("queued", "running", "done"))
            self.assertNotEqual(shop62["jobId"], shana["jobId"])
            finished = self.wait("done", shop_id=4)
            self.assertEqual(finished["jobId"], shop62["jobId"])
            self.assertEqual(Path(finished["report"]).parents[1],
                             self.downloads / "商品审核报告" / "62店")
            self.assertEqual(self.call("audit-status")["jobId"], shana["jobId"])
        finally:
            self.hold.unlink()
            self.wait("done")


    def test_detached_jobs_report_to_downloads_and_repeat_start_does_not_duplicate(self):
        self.hold.touch()
        started = self.call("audit-start")
        self.assertIn(started["state"], ("queued", "running"))
        duplicate = self.call("audit-start")
        self.assertIn(duplicate["state"], ("queued", "running"))
        self.assertEqual(started["jobId"], duplicate["jobId"])
        self.hold.unlink()
        finished = self.wait("done")
        self.assertEqual((finished["processed"], finished["total"], finished["review"]), (13, 13, 2))
        report = Path(finished["report"])
        self.assertEqual(report.parents[1], self.downloads / "商品审核报告" / "shana1")
        self.assertEqual((report.parent / "launches").read_text(), "1")

    def test_paused_job_resumes_in_the_same_report_directory(self):
        self.pause.touch()
        self.call("audit-start")
        paused = self.wait("paused")
        self.assertEqual(paused["processed"], 5)
        self.assertFalse(paused["retryable"])
        self.call("audit-start")
        finished = self.wait("done")
        report = Path(finished["report"])
        self.assertEqual((report.parent / "launches").read_text(), "2")
        self.assertEqual(len(list(report.parents[1].iterdir())), 1)


    def test_terminal_error_allows_a_new_batch(self):
        self.terminal_error.touch()
        self.call("audit-start")
        failed = self.wait("error")
        self.assertTrue(failed["finished"])
        self.assertTrue(Path(failed["report"]).is_file())
        self.terminal_error.unlink()
        self.call("audit-start")
        completed = self.wait("done")
        self.assertNotEqual(completed["jobId"], failed["jobId"])
        self.assertTrue(Path(failed["report"]).is_file())

    def test_missing_report_directory_reuses_the_original_job_id(self):
        self.pause.touch()
        self.call("audit-start")
        paused = self.wait("paused")
        original = self.downloads / "商品审核报告" / "shana1" / paused["jobId"]
        self.assertTrue(original.is_dir())
        original.rename(self.downloads.parent / "archived-fixture")
        self.pause.unlink()
        self.assertEqual(self.call("audit-status")["state"], "paused")
        self.call("audit-start")
        completed = self.wait("done")
        self.assertEqual(completed["jobId"], paused["jobId"])
        self.assertEqual(Path(completed["report"]).parent, original)


if __name__ == "__main__":
    unittest.main()
