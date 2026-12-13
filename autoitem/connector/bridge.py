"""Native Messaging host for importing one management-system export per connection."""

import argparse
import base64
import contextlib
import json
import msvcrt
import os
import struct
import subprocess
import sys
import traceback
import uuid
import zipfile
from datetime import datetime
from pathlib import Path

MAX_MESSAGE = 512 * 1024
MAX_CHUNK = 256 * 1024
MAX_FILE = 200 * 1024 * 1024


def receive():
    header = sys.stdin.buffer.read(4)
    if not header:
        return None
    if len(header) != 4:
        raise ValueError("本地消息头不完整。")
    (size,) = struct.unpack("<I", header)
    if not 0 < size <= MAX_MESSAGE:
        raise ValueError("本地消息大小超出限制。")
    data = sys.stdin.buffer.read(size)
    if len(data) != size:
        raise ValueError("本地消息不完整。")
    message = json.loads(data)
    if not isinstance(message, dict):
        raise ValueError("本地消息格式错误。")
    return message


def send(kind, **fields):
    data = json.dumps({"type": kind, **fields}, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def load_project(data_dir):
    settings = read_json(data_dir / "shops.json")
    root = Path(settings["autoitemPath"]).resolve(strict=True)
    if not (root / "autoitem.py").is_file():
        raise ValueError(f"找不到 AutoItem：{root}")
    sys.path.insert(0, str(root))
    return root


@contextlib.contextmanager
def reserve(data_dir, shop_id):
    directory = data_dir / "locks"
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / f"{shop_id}.lock").open("a+b") as handle:
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise ValueError("该店铺已有一批商品正在导出或提交。") from error
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def save_workbook(directory):
    partial = directory / "export.part"
    workbook = directory / "店小秘商品导出.xlsx"
    received = 0
    try:
        with partial.open("xb") as target:
            while (message := receive()) is not None:
                if message["type"] == "finish":
                    if not received or message.get("size") != received:
                        raise ValueError("接收的 Excel 文件大小不一致。")
                    break
                if message["type"] != "chunk":
                    raise ValueError("接收 Excel 时收到未知操作。")
                chunk = base64.b64decode(message["data"], validate=True)
                received += len(chunk)
                if not 0 < len(chunk) <= MAX_CHUNK or received > MAX_FILE:
                    raise ValueError("Excel 文件超出连接器大小限制。")
                target.write(chunk)
                send("received")
            else:
                return None
        with zipfile.ZipFile(partial) as archive:
            if not {"[Content_Types].xml", "xl/workbook.xml"} <= set(archive.namelist()):
                raise ValueError("导出文件不是有效的 XLSX 工作簿。")
        partial.replace(workbook)
        return workbook
    finally:
        partial.unlink(missing_ok=True)


def submit(root, workbook, shop, target_shop, source_shop):
    log = workbook.with_name("autoitem.log")
    send("started", shop=shop, file=str(workbook))
    with log.open("wb") as output:
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(root / "autoitem.py"),
             "--automation", "--engine", "playwright", "--shop", target_shop,
             "--source-shop", str(source_shop), "--import-excel", str(workbook)],
            cwd=root, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW, check=False,
        )
    summary = None
    with log.open(encoding="utf-8", errors="replace") as output:
        for line in output:
            if line.startswith("AutoItem result: "):
                summary = json.loads(line.removeprefix("AutoItem result: "))
    if summary and summary.get("shop_id") != target_shop:
        send("warning", message=f"{shop} · AutoItem 返回的店铺 ID 不一致，请核对日志。", log=str(log))
        return
    import_status = summary.get("import_status") if summary else None
    if result.returncode != 0:
        message = f"{shop} · AutoItem 处理有失败（代码 {result.returncode}），Excel 已保留。"
    elif import_status == "partial":
        message = f"{shop} · Excel 部分导入，Excel 已保留。请检查 AutoItem 的导入结果。"
    elif import_status == "skipped":
        message = f"{shop} · Excel 已导入过，AutoItem 已完成待发布商品处理。"
    elif import_status == "success":
        message = f"{shop} · AutoItem 已完成。"
    else:
        message = f"{shop} · 未找到 Excel 导入结果，Excel 已保留。请检查运行日志。"
    if summary:
        if summary["imported"] is not None:
            message += f" 导入成功 {summary['imported']}，失败 {summary['import_failed']}。"
        message += f" 待发布处理成功 {summary['processed']}，失败 {summary['processing_failed']}。"
    confirmed = result.returncode == 0 and import_status in {"success", "skipped"}
    send("done" if confirmed else "warning",
         message=message, log=str(log))


def main(data_dir):
    workbook = None
    try:
        message = receive()
        if message is None:
            return
        if message.get("type") == "ping":
            send("pong")
            return
        if message.get("type") in {"audit-start", "audit-status"}:
            from audit_jobs import handle_request

            send("audit-status", **handle_request(data_dir, message))
            return
        shop_id = message.get("shopId")
        if message.get("type") != "begin" or type(shop_id) is not int or shop_id <= 0:
            raise ValueError("连接器只接受指定店铺的 Excel 导入。")
        root = load_project(data_dir)
        from autoitem_config import load_config, shop_for_source
        from automation_playwright.config import RuntimeConfig
        from automation_playwright.instance import reserve_profile

        def route():
            config = load_config(root / "config.json")
            target = shop_for_source(config, shop_id)
            return RuntimeConfig.load(None, False, pending_only=True, shop_id=target, source_shop=shop_id,
                                      log=lambda *_args, **_kwargs: None)

        with reserve(data_dir, shop_id):
            target = route()
            with reserve_profile(target.profile_dir):
                job = f"{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:12]}"
                directory = data_dir / "runs" / str(shop_id) / job
                directory.mkdir(parents=True)
                send("ready", shop=target.import_shop_name)
                workbook = save_workbook(directory)
                if workbook and route() != target:
                    raise ValueError("导出期间 AutoItem 路由或配置已变化，Excel 已保留，请检查后重试。")
            if workbook:
                submit(root, workbook, target.import_shop_name, target.active_shop, shop_id)
    except (BrokenPipeError, ConnectionResetError):
        pass
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        with contextlib.suppress(BrokenPipeError, ConnectionResetError, OSError):
            send("error", message=str(error), file=str(workbook) if workbook else None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", required=True, type=Path)
    main(parser.parse_args().data_dir)
