import base64
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


BRIDGE = Path(__file__).resolve().parents[1] / "autoitem" / "connector" / "bridge.py"
AUTOITEM = Path(os.environ.get(
    "AUTOITEM_TEST_PROJECT", BRIDGE.parents[3] / "auto_Tools" / "autoitem"
))


def read(process):
    header = process.stdout.read(4)
    if len(header) != 4:
        raise AssertionError("Native host closed before replying")
    return json.loads(process.stdout.read(struct.unpack("<I", header)[0]))


def exchange(process, message):
    data = json.dumps(message).encode()
    process.stdin.write(struct.pack("<I", len(data)) + data)
    process.stdin.flush()
    return read(process)


@unittest.skipUnless(sys.platform == "win32" and AUTOITEM.is_dir(), "requires Windows and the AutoItem checkout")
class BridgeRoutingTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.project = self.root / "autoitem"
        self.project.mkdir()
        package = self.project / "automation_playwright"
        package.mkdir()
        shutil.copy2(AUTOITEM / "autoitem_config.py", self.project)
        for module in ("__init__.py", "config.py", "instance.py"):
            shutil.copy2(AUTOITEM / "automation_playwright" / module, package)
        (self.project / "autoitem.py").write_text(
            "from pathlib import Path\n"
            "import json\n"
            "import sys\n"
            "shop = sys.argv[sys.argv.index('--shop') + 1]\n"
            "source = sys.argv[sys.argv.index('--source-shop') + 1]\n"
            "book = Path(sys.argv[sys.argv.index('--import-excel') + 1])\n"
            "assert book.is_file() and book.parent.parent.name == source\n"
            "Path(f'{source}-{shop}.txt').write_bytes(book.read_bytes())\n"
            "print('AutoItem result: ' + json.dumps(dict(shop_id=shop, import_status='success', "
            "imported=1, import_failed=0, processed=1, processing_failed=0)))\n",
            encoding="utf-8",
        )
        chrome = self.project / "chrome.exe"
        chrome.touch()
        self.config = {
            "BROWSER": "chrome",
            "BROWSER_PATH": str(chrome),
            "UPLOAD_LOCAL_IMAGE": False,
            "ACTIVE_SHOP": "8443005",
            "ACCOUNTS": {"a": {"NAME": "62店"}, "b": {"NAME": "shana1"}},
            "SHOP_PROFILES": {},
        }
        for source, target, account, name in (("4", "8443005", "a", "62店"), ("7", "8892049", "b", "shana1")):
            url = f"https://www.dianxiaomi.com/web/smt/smtProductList/offline?shopId={target}"
            self.config["SHOP_PROFILES"][target] = {
                "SOURCE_SHOP_ID": source, "ACCOUNT_ID": account, "IMPORT_SHOP_NAME": name,
                "PRODUCT_LIST_URL": url + "&dxmState=draft", "IMPORT_PAGE_URL": url,
            }
        self.save_config()
        (self.root / "shops.json").write_text(json.dumps({"autoitemPath": str(self.project)}))

    def save_config(self):
        (self.project / "config.json").write_text(json.dumps(self.config), encoding="utf-8")

    def start(self):
        process = subprocess.Popen(
            [sys.executable, "-X", "utf8", str(BRIDGE), "--data-dir", str(self.root)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.stdin.close)
        self.addCleanup(process.wait, 10)
        self.addCleanup(process.kill)
        return process

    def test_each_export_reaches_only_its_explicit_destination(self):
        for source, target, name in ((4, "8443005", "62店"), (7, "8892049", "shana1")):
            with self.subTest(source=source):
                host = self.start()
                ready = exchange(host, {"type": "begin", "shopId": source})
                self.assertEqual({"type": "ready", "shop": name}, ready)
                book = io.BytesIO()
                with zipfile.ZipFile(book, "w") as archive:
                    archive.writestr("[Content_Types].xml", f"<Types>{source}</Types>")
                    archive.writestr("xl/workbook.xml", "<workbook/>")
                data = book.getvalue()
                self.assertEqual("received", exchange(host, {
                    "type": "chunk", "data": base64.b64encode(data).decode(),
                })["type"])
                started = exchange(host, {"type": "finish", "size": len(data)})
                self.assertEqual("started", started["type"])
                result = read(host)
                self.assertEqual("done", result["type"], result)
                self.assertEqual(data, (self.project / f"{source}-{target}.txt").read_bytes())
                self.assertEqual(data, Path(started["file"]).read_bytes())
        self.assertEqual(2, len(list(self.project.glob("*.txt"))))

    def test_busy_account_blocks_other_shop_in_same_account_before_export(self):
        self.config["SHOP_PROFILES"]["8892049"]["ACCOUNT_ID"] = "a"
        self.save_config()
        self.assertEqual("ready", exchange(self.start(), {"type": "begin", "shopId": 4})["type"])
        self.assertEqual("error", exchange(self.start(), {"type": "begin", "shopId": 7})["type"])

    def test_ambiguous_source_fails_before_export(self):
        self.config["SHOP_PROFILES"]["8892049"]["SOURCE_SHOP_ID"] = "4"
        self.save_config()
        result = exchange(self.start(), {"type": "begin", "shopId": 4})
        self.assertEqual("error", result["type"])
        self.assertIn("唯一", result["message"])
