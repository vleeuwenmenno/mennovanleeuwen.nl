"""The Python runner's server (README "Python runner"): HTTP on a Unix socket, standard library only.

  GET  /health  -> {"ok": true, "limits": {...}, "python": "3.12.x"}
  POST /run     <- {"code": str, "files": [{"path": str, "data": base64}], "timeout_s": int}
                -> {"exit_code", "signal", "timed_out", "sandbox_error", "duration_ms", "stdout",
                    "stderr", "stdout_truncated", "stderr_truncated",
                    "files": [{"path", "size", "data"}], "skipped": [str]}

Each run gets a fresh, empty folder under RUNNER_JOBS and runs in nsjail: its own user, mount, PID,
network (nothing but a down loopback), UTS and IPC namespaces; a root of read-only binds of the
Python install and nothing else; rlimits on memory, CPU time, processes, file size and open files;
a seccomp filter; and a hard wall-clock kill. One run at a time (a lock: the rest wait in line, and
past RUNNER_QUEUE waiting they are turned away). The folder is deleted afterwards, whatever happened.
"""

import base64
import errno
import json
import os
import shutil
import signal
import socketserver
import stat
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler


def env_int(name, default):
    try:
        v = int(os.environ.get(name, ""))
        return v if v > 0 else default
    except ValueError:
        return default


SOCKET = os.environ.get("RUNNER_SOCKET", "/run/runner/runner.sock")
JOBS = os.environ.get("RUNNER_JOBS", "/jobs")
NSJAIL = os.environ.get("RUNNER_NSJAIL", "/usr/local/bin/nsjail")
PYTHON = os.environ.get("RUNNER_PYTHON", "/usr/local/bin/python3")
MPLCACHE = os.environ.get("RUNNER_MPLCACHE", "/opt/mplcache")

LIMITS = {
    "timeout_s": env_int("RUNNER_TIMEOUT_S", 60),
    "max_timeout_s": env_int("RUNNER_MAX_TIMEOUT_S", 120),
    "memory_mb": env_int("RUNNER_MEMORY_MB", 512),
    "pids": env_int("RUNNER_PIDS", 32),
    "file_mb": env_int("RUNNER_FILE_MB", 50),
    "open_files": env_int("RUNNER_OPEN_FILES", 128),
    "output_mb": env_int("RUNNER_OUTPUT_MB", 25),
    "output_files": env_int("RUNNER_OUTPUT_FILES", 50),
    "input_mb": env_int("RUNNER_INPUT_MB", 20),
    "code_kb": env_int("RUNNER_CODE_KB", 1024),
    "stdio_kb": env_int("RUNNER_STDIO_KB", 64),
    "queue": env_int("RUNNER_QUEUE", 8),
}
# Address space is what an rlimit can cap, not resident memory: CPython with numpy and pandas maps
# far more than it touches, so the jail's RLIMIT_AS is the memory figure plus this much headroom.
# The container's mem_limit (compose.yml) caps the real memory of the run as a whole.
AS_HEADROOM_MB = env_int("RUNNER_AS_HEADROOM_MB", 128)

# Syscalls the jailed code never needs: debugging other processes, new namespaces (a nested user
# namespace would hand it a fresh set of capabilities to probe the kernel with), mounts, kernel
# keyrings, BPF, perf, userfaultfd, io_uring, modules. On top of the container's own seccomp filter.
SECCOMP = (
    "ERRNO(1) { ptrace, process_vm_readv, process_vm_writev, mount, umount, pivot_root, chroot, "
    "unshare, setns, bpf, perf_event_open, keyctl, add_key, request_key, userfaultfd, "
    "io_uring_setup, io_uring_enter, io_uring_register, init_module, finit_module, delete_module, "
    "kexec_load, kexec_file_load, reboot, swapon, swapoff, acct, syslog, personality, "
    "open_by_handle_at, name_to_handle_at, fanotify_init, quotactl, mknod, mknodat } "
    # clone3 can't be filtered by its flags (they are behind a pointer): "not implemented" makes
    # glibc fall back to clone, whose flags can, and new namespaces there are refused.
    "ERRNO(38) { clone3 } "
    "ERRNO(1) { clone { (clone_flags & 0x7E020000) != 0 } } "
    "DEFAULT ALLOW"
)

lock = threading.Lock()
waiting = 0
waiting_lock = threading.Lock()


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def safe_path(raw):
    """A relative, /-separated path inside the job folder, or None."""
    if not isinstance(raw, str) or not raw or len(raw) > 200 or "\0" in raw or "\\" in raw:
        return None
    parts = raw.split("/")
    if raw.startswith("/") or any(p in ("", ".", "..") for p in parts):
        return None
    return raw


def read_capped(path, cap):
    with open(path, "rb") as f:
        data = f.read(cap + 1)
    text = data[:cap].decode("utf-8", errors="replace")
    return text, len(data) > cap


# The most folders deep under out/ that files are kept from. The walk holds one open folder per level.
MAX_DEPTH = 100
OPEN_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
# O_NONBLOCK: opening a FIFO would otherwise wait for a writer that never comes.
OPEN_FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def collect(work_dir):
    """The files the run left in work/out/: regular files only (never a link), within the caps.

    This runs outside the jail on folders the jailed code could write to, so out/ and anything in it
    may have been swapped for a link to the container's own files. Every folder and file is therefore
    opened by its bare name relative to its parent's descriptor, with O_NOFOLLOW: no path is resolved
    that could lead out of the job's folder.
    """
    files, skipped, total = [], [], 0
    max_bytes = LIMITS["output_mb"] * 1024 * 1024

    def take(dir_fd, name, rel):
        nonlocal total
        if len(files) >= LIMITS["output_files"]:
            skipped.append(f"{rel}: more than {LIMITS['output_files']} files")
            return
        fd = os.open(name, OPEN_FILE, dir_fd=dir_fd)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                skipped.append(f"{rel}: not a regular file")
                return
            data = b""
            fits = total + st.st_size <= max_bytes
            if fits:
                with os.fdopen(fd, "rb", closefd=False) as f:
                    data = f.read(max_bytes - total + 1)
                fits = total + len(data) <= max_bytes
        finally:
            os.close(fd)
        if not fits:
            skipped.append(f"{rel}: over the {LIMITS['output_mb']} MB of output")
            return
        total += len(data)
        files.append({"path": rel, "size": len(data), "data": base64.b64encode(data).decode()})

    def walk(dir_fd, prefix, depth):
        """The folder's own files first, then its subfolders, each in name order."""
        dirs = []
        for name in sorted(os.listdir(dir_fd)):
            rel = prefix + name
            try:
                mode = os.lstat(name, dir_fd=dir_fd).st_mode
                if stat.S_ISDIR(mode):
                    dirs.append(name)
                elif stat.S_ISREG(mode):
                    take(dir_fd, name, rel)
                else:
                    skipped.append(f"{rel}: not a regular file")
            except OSError:
                skipped.append(f"{rel}: could not be read")
        for name in dirs:
            rel = prefix + name
            if depth >= MAX_DEPTH:
                skipped.append(f"{rel}: more than {MAX_DEPTH} folders deep")
                continue
            try:
                sub_fd = os.open(name, OPEN_DIR, dir_fd=dir_fd)
                try:
                    walk(sub_fd, rel + "/", depth + 1)
                finally:
                    os.close(sub_fd)
            except OSError:
                skipped.append(f"{rel}: could not be read")

    try:
        work_fd = os.open(work_dir, OPEN_DIR)
        try:
            out_fd = os.open("out", OPEN_DIR, dir_fd=work_fd)
        finally:
            os.close(work_fd)
        try:
            walk(out_fd, "", 0)
        finally:
            os.close(out_fd)
    except FileNotFoundError:
        pass  # The script removed out/: nothing to return.
    except OSError as e:
        # With O_NOFOLLOW, a link is ENOTDIR (or ELOOP) like any other thing that isn't a folder.
        replaced = e.errno in (errno.ENOTDIR, errno.ELOOP)
        skipped.append("out: not a folder" if replaced else "out: could not be read")
    return files, skipped


def jail_command(job, timeout_s):
    memory = LIMITS["memory_mb"] + AS_HEADROOM_MB
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": "/tmp",
        "LANG": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUNBUFFERED": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": "/tmp/mpl",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
    }
    cmd = [
        NSJAIL, "--mode", "o", "--quiet", "--log", os.path.join(job, "nsjail.log"),
        "--hostname", "sandbox", "--user", "1000", "--group", "1000",
        "--disable_proc", "--max_cpus", "1",
        "--time_limit", str(timeout_s),
        "--rlimit_as", str(memory), "--rlimit_cpu", str(timeout_s), "--rlimit_core", "0",
        "--rlimit_fsize", str(LIMITS["file_mb"]), "--rlimit_nofile", str(LIMITS["open_files"]),
        "--rlimit_nproc", str(LIMITS["pids"]), "--rlimit_stack", "8",
        "--seccomp_string", SECCOMP,
        # The root is an empty tmpfs; only these appear in it, and only /work and /tmp are writable.
        "--bindmount_ro", "/usr", "--symlink", "usr/bin:/bin", "--symlink", "usr/lib:/lib",
        "--bindmount_ro", "/etc/ld.so.cache", "--bindmount_ro", "/etc/fonts", "--bindmount_ro", "/var/cache/fontconfig",
        "--bindmount", "/dev/null", "--bindmount_ro", "/dev/urandom", "--bindmount_ro", "/dev/zero",
        "--bindmount_ro", f"{job}/code:/code",
        "--bindmount", f"{job}/work:/work", "--bindmount", f"{job}/tmp:/tmp",
        "--cwd", "/work",
    ]
    if os.path.isdir("/usr/lib64"):
        cmd += ["--symlink", "usr/lib64:/lib64"]
    for k, v in env.items():
        cmd += ["--env", f"{k}={v}"]
    return cmd + ["--", PYTHON, "-B", "-s", "/code/main.py"]


def run_job(req):
    code = req.get("code")
    if not isinstance(code, str) or not code.strip():
        raise Refused(400, "code must be a non-empty string")
    if len(code.encode()) > LIMITS["code_kb"] * 1024:
        raise Refused(413, f"code is over {LIMITS['code_kb']} KB")
    timeout_s = req.get("timeout_s", LIMITS["timeout_s"])
    if not isinstance(timeout_s, int) or isinstance(timeout_s, bool) or timeout_s < 1:
        raise Refused(400, "timeout_s must be a positive integer")
    timeout_s = min(timeout_s, LIMITS["max_timeout_s"])
    files = req.get("files") or []
    if not isinstance(files, list):
        raise Refused(400, "files must be a list")
    inputs, total = [], 0
    for f in files:
        path = safe_path(f.get("path") if isinstance(f, dict) else None)
        if not path or path == "out" or path.startswith("out/"):
            raise Refused(400, "each input file needs a relative path outside out/")
        try:
            data = base64.b64decode(f.get("data", ""), validate=True)
        except (ValueError, TypeError):
            raise Refused(400, f"{path}: data is not base64")
        total += len(data)
        if total > LIMITS["input_mb"] * 1024 * 1024:
            raise Refused(413, f"input files are over {LIMITS['input_mb']} MB")
        inputs.append((path, data))

    job = os.path.join(JOBS, uuid.uuid4().hex)
    os.makedirs(job, mode=0o700)
    try:
        for d in ("code", "work", "work/out", "tmp"):
            os.mkdir(os.path.join(job, d), 0o700)
        with open(os.path.join(job, "code", "main.py"), "w", encoding="utf-8") as fh:
            fh.write(code)
        if os.path.isdir(MPLCACHE):
            shutil.copytree(MPLCACHE, os.path.join(job, "tmp", "mpl"))
        for path, data in inputs:
            dest = os.path.join(job, "work", path)
            try:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "xb") as fh:
                    fh.write(data)
            except OSError:
                raise Refused(400, f"{path}: clashes with another input file")
        stdout_path, stderr_path = os.path.join(job, "stdout"), os.path.join(job, "stderr")
        started = time.monotonic()
        with open(stdout_path, "wb") as out, open(stderr_path, "wb") as err:
            # If the container runs out of memory, the run goes first, not this server.
            oom_first = ["/bin/sh", "-c", 'echo 1000 > /proc/self/oom_score_adj 2>/dev/null; exec "$@"', "sh"]
            proc = subprocess.Popen(
                oom_first + jail_command(job, timeout_s), stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                start_new_session=True,
            )
            try:
                # nsjail kills the run at timeout_s; this is the backstop if nsjail itself hangs.
                proc.wait(timeout=timeout_s + 10)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
        elapsed = time.monotonic() - started
        status = proc.returncode
        log = ""
        try:
            log, _ = read_capped(os.path.join(job, "nsjail.log"), 4096)
        except OSError:
            pass
        # nsjail reports a signal as 128 + its number (the time limit kills with SIGKILL), and its
        # own failure as 255 with a fatal line in its log.
        jail_failed = status == 255 and "[F]" in log
        sig = -status if status < 0 else (status - 128 if 128 < status < 255 else None)
        timed_out = "time limit" in log or (sig is not None and elapsed >= timeout_s - 0.5)
        stdout, stdout_cut = read_capped(stdout_path, LIMITS["stdio_kb"] * 1024)
        stderr, stderr_cut = read_capped(stderr_path, LIMITS["stdio_kb"] * 1024)
        if jail_failed:
            sys.stderr.write("runner: nsjail failed: " + log.strip()[-2000:] + "\n")
            stderr = "[sandbox] the sandbox could not start: " + log.strip()[-1000:]
        outputs, skipped = collect(os.path.join(job, "work"))
        return {
            "exit_code": None if sig is not None or jail_failed else status,
            "signal": sig,
            "timed_out": timed_out,
            "sandbox_error": jail_failed,
            "duration_ms": int(elapsed * 1000),
            "stdout": stdout,
            "stderr": stderr,
            "stdout_truncated": stdout_cut,
            "stderr_truncated": stderr_cut,
            "files": outputs,
            "skipped": skipped,
        }
    finally:
        shutil.rmtree(job, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "mvlos-runner"

    def address_string(self):
        return "unix"

    def log_message(self, fmt, *args):
        sys.stderr.write("runner: " + (fmt % args) + "\n")

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {"ok": True, "python": sys.version.split()[0], "limits": LIMITS, "busy": lock.locked()})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        global waiting
        if self.path != "/run":
            return self.reply(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        cap = (LIMITS["input_mb"] * 1024 * 1024) * 4 // 3 + LIMITS["code_kb"] * 1024 * 2 + 65536
        if length < 0 or length > cap:
            return self.reply(413, {"error": "request too large"})
        try:
            req = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(req, dict):
                raise ValueError
        except ValueError:
            return self.reply(400, {"error": "body must be a JSON object"})
        with waiting_lock:
            if waiting >= LIMITS["queue"]:
                return self.reply(503, {"error": "the runner is busy: try again in a minute"})
            waiting += 1
        with lock:
            with waiting_lock:
                waiting -= 1
            try:
                return self.reply(200, run_job(req))
            except Refused as e:
                return self.reply(e.status, {"error": str(e)})
            except Exception as e:  # noqa: BLE001 - the site gets a message, the log the rest
                sys.stderr.write(f"runner: job failed: {e!r}\n")
                return self.reply(500, {"error": "the runner failed to run the script"})


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def main():
    os.makedirs(JOBS, exist_ok=True)
    try:
        os.unlink(SOCKET)
    except FileNotFoundError:
        pass
    # Leftovers of a run cut short by a restart.
    for name in os.listdir(JOBS):
        shutil.rmtree(os.path.join(JOBS, name), ignore_errors=True)
    srv = Server(SOCKET, Handler)
    # The socket is on a volume only the site and the runner mount: the site's user must connect.
    os.chmod(SOCKET, 0o666)
    sys.stderr.write(f"runner: listening on {SOCKET}\n")
    signal.signal(signal.SIGTERM, lambda *_: (srv.server_close(), sys.exit(0)))
    srv.serve_forever()


if __name__ == "__main__":
    main()
