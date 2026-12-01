"""Launch and observe the local image-audit job without holding a browser port."""

import contextlib
import ctypes
import json
import msvcrt
import re
import subprocess
import sys
import time
import traceback
import uuid
from datetime import datetime
from pathlib import Path

SHOPS = {4: "62店", 7: "shana1"}
PROJECT = Path(r"D:\GitHub\image-audit")
RUN_NAME = re.compile(r"^\d{8}-\d{6}-[a-f0-9]{12}$")


def downloads_directory():
    folder_id = (ctypes.c_ubyte * 16).from_buffer_copy(
        uuid.UUID("374de290-123f-4565-9164-39c4925e467b").bytes_le
    )
    result = ctypes.c_wchar_p()
    status = ctypes.windll.shell32.SHGetKnownFolderPath(
        ctypes.byref(folder_id), 0, None, ctypes.byref(result)
    )
    try:
        if status or not result.value:
            raise OSError("找不到 Windows 下载文件夹。")
        return Path(result.value)
    finally:
        ctypes.windll.ole32.CoTaskMemFree(result)


@contextlib.contextmanager
def try_lock(path, timeout=0):
    with path.open("a+b") as handle:
        deadline = time.monotonic() + timeout
        while True:
            handle.seek(0)
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    yield False
                    return
                time.sleep(0.05)
        try:
            yield True
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def read_json(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def write_json(path, value):
    temporary = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


def result(state, message, *, status=None, directory=None, retryable=True, finished=False):
    status = status or {}
    counters = {
        key: status[key] if type(status.get(key)) is int and status[key] >= 0 else 0
        for key in ("total", "processed", "review")
    }
    reply = dict(state=state, message=message, retryable=retryable, finished=finished, **counters)
    if directory:
        reply["jobId"] = directory.name
        report = directory / "index.html"
        if report.is_file():
            reply["report"] = str(report)
    return reply


def worker_active(directory):
    with try_lock(directory / "worker.lock") as acquired:
        return not acquired


def batch_finished(status, directory):
    return (status.get("finished") is True and status.get("state") in {"done", "error"}
            and (directory / "index.html").is_file())


def job_status(directory):
    if not directory.is_dir():
        return result("paused", "审核报告目录已移走。继续审核时将恢复原任务目录。", directory=directory)
    status = read_json(directory / "status.json")
    state = status.get("state")
    message = status.get("message")
    message = message if isinstance(message, str) else ""
    fields = {"status": status, "directory": directory}
    if worker_active(directory):
        if state == "running":
            return result("running", message or "正在审核商品。", **fields)
        return result("queued", "正在启动或恢复本地审核程序。", **fields)
    if batch_finished(status, directory):
        fallback = "审核完成，报告已生成。" if state == "done" else "本批有失败，报告已生成。"
        return result(state, message or fallback, retryable=False, finished=True, **fields)
    exit_status = read_json(directory / "worker-result.json")
    if exit_status.get("message"):
        return result("error", exit_status["message"], **fields)
    launched = read_json(directory / "launch.json").get("time")
    if not exit_status and type(launched) in {float, int} and 0 <= time.time() - launched < 10:
        return result("queued", "本地审核程序正在启动。", **fields)
    if state in {"error", "paused"}:
        return result(state, message or "审核已暂停。", retryable=status.get("retryable", True) is not False, **fields)
    if exit_status:
        return result("error", "审核程序未输出完整结果，请查看 audit.log。", **fields)
    return result("paused", "上次审核已中断或还未启动，可以继续该批任务。", **fields)


def audit_command(project, directory, shop_id):
    python = project / ".venv" / "Scripts" / "python.exe"
    shop_path = Path("shops", str(shop_id)) if shop_id == 4 else Path()
    config = project / "local" / shop_path
    data = project / "data" / shop_path
    if not python.is_file() or not config.is_dir():
        raise ValueError("找不到 image-audit 的 Python 环境或 local 配置目录。")
    return [
        str(python), "-X", "utf8", "-m", "mye_c_automation", "browser-audit",
        "--expected-shop", str(shop_id), "--job-dir", str(directory),
        "--config-dir", str(config), "--data-root", str(data),
    ]


def run_worker(project, directory, launch_id, shop_id):
    with try_lock(directory / "worker.lock") as acquired:
        if not acquired or read_json(directory / "launch.json").get("id") != launch_id:
            return
        if batch_finished(read_json(directory / "status.json"), directory):
            return
        outcome = {}
        with (directory / "audit.log").open("ab") as log:
            try:
                completed = subprocess.run(
                    audit_command(project, directory, shop_id), cwd=project,
                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW, check=False,
                )
                outcome = {"exitCode": completed.returncode}
            except (OSError, ValueError) as error:
                log.write(traceback.format_exc().encode("utf-8"))
                outcome = {"message": f"启动 image-audit 失败：{error}"}
        write_json(directory / "worker-result.json", outcome)


def start_worker(project, directory, shop_id):
    (directory / "worker-result.json").unlink(missing_ok=True)
    launch_id = uuid.uuid4().hex
    write_json(directory / "launch.json", {"id": launch_id, "time": time.time()})
    with (directory / "launcher.log").open("ab") as log:
        try:
            worker = subprocess.Popen(
                [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), str(project), str(directory),
                 launch_id, str(shop_id)],
                cwd=directory, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                close_fds=True,
                creationflags=(subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
                               | subprocess.CREATE_BREAKAWAY_FROM_JOB),
            )
        except OSError as error:
            log.write(traceback.format_exc().encode("utf-8"))
            message = ("Windows 拒绝在浏览器之外启动审核任务。请检查浏览器或系统的进程限制。"
                       if getattr(error, "winerror", None) == 5 else f"无法启动审核进程：{error}")
            write_json(directory / "worker-result.json", {"message": message})
            return job_status(directory)
    # Wait for the independent worker to claim the job before releasing the bridge lock.
    deadline = time.monotonic() + 3
    while worker.poll() is None and time.monotonic() < deadline:
        if worker_active(directory):
            return job_status(directory)
        time.sleep(0.05)
    return job_status(directory)


def handle_request(data_dir, message, *, project=PROJECT, downloads=None):
    shop_id = message.get("shopId")
    if type(shop_id) is not int or shop_id not in SHOPS:
        return result("error", "该店铺尚未配置图片审核。", retryable=False)
    try:
        root = (downloads if downloads is not None else downloads_directory()) / "商品审核报告" / SHOPS[shop_id]
        data_dir.mkdir(parents=True, exist_ok=True)
        # Preserve the existing shana1 job pointer so paused jobs can still resume.
        suffix = "" if shop_id == 7 else f"-{shop_id}"
        with try_lock(data_dir / f"audit-control{suffix}.lock", timeout=3.5) as acquired:
            if not acquired:
                return result("queued", "本地审核任务正在启动，请稍后查看进度。")
            pointer = data_dir / f"audit-current{suffix}.json"
            current = read_json(pointer).get("directory")
            previous = root / current if isinstance(current, str) and RUN_NAME.fullmatch(current) else None
            old = job_status(previous) if previous else result("idle", "尚未开始审核。")
            if message["type"] == "audit-status" or old["state"] in {"queued", "running"}:
                return old
            project = project.resolve()
            if previous and not old["finished"]:
                directory = previous
            else:
                directory = root / f"{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:12]}"
            audit_command(project, directory, shop_id)
            directory.mkdir(parents=True, exist_ok=True)
            if directory != previous:
                write_json(pointer, {"directory": directory.name})
            return start_worker(project, directory, shop_id)
    except (OSError, ValueError) as error:
        return result("error", f"无法启动或读取本地审核：{error}")


if __name__ == "__main__":
    run_worker(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], int(sys.argv[4]))
