"""Gets the speech service's models (README "Voice calls"): every file in models.json, at the exact
revision there, checked against its size and SHA-256 before it is put in place. Standard library only.

It runs as a container of its own (compose.yml `speech-models`), the only one of the two with a
network, and is done when everything is there: the service itself never downloads anything. A file
that is there already and right is left alone; one that fails is tried again, slower each time.
"""

import hashlib
import json
import os
import shutil
import sys
import time
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.environ.get("SPEECH_MODELS", "/models")
WAITS = [5, 30, 120, 600]


def manifest():
    with open(os.path.join(HERE, "models.json"), encoding="utf-8") as f:
        return json.load(f)


def wanted():
    """What has to be on disk: path -> (size, sha256). An archive counts as the files kept from it."""
    out = {}
    for m in manifest():
        if "unzip" in m:
            for name, f in m["files"].items():
                out[f"{m['unzip']}/{name}"] = (f["size"], f["sha256"])
        else:
            out[m["path"]] = (m["size"], m["sha256"])
    return out


def missing(root=MODELS):
    """What is not there yet, by size alone: the checksum was checked before a file got its name."""
    return [p for p, (size, _) in wanted().items() if not os.path.isfile(os.path.join(root, p)) or os.path.getsize(os.path.join(root, p)) != size]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def right(path, size, digest):
    return os.path.isfile(path) and os.path.getsize(path) == size and sha256(path) == digest


def download(url, to, size, digest):
    os.makedirs(os.path.dirname(to), exist_ok=True)
    part = to + ".part"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "speech-models/1"})
        got = 0
        with urllib.request.urlopen(req, timeout=60) as res, open(part, "wb") as out:
            while chunk := res.read(1 << 20):
                got += len(chunk)
                if got > size:
                    raise ValueError("larger than it should be")
                out.write(chunk)
        if not right(part, size, digest):
            raise ValueError("not the file it should be (its size or checksum differs)")
        os.replace(part, to)
    finally:
        if os.path.exists(part):
            os.unlink(part)


def unpack(archive, folder, files):
    """Only the listed files, by their own name: nothing in the archive says where they go."""
    with zipfile.ZipFile(archive) as z:
        inside = {os.path.basename(i.filename): i for i in z.infolist() if not i.is_dir() and i.filename.count("/") == 1}
        for name, f in files.items():
            part = os.path.join(folder, name + ".part")
            with z.open(inside[name]) as src, open(part, "wb") as out:
                shutil.copyfileobj(src, out, 1 << 20)
            if not right(part, f["size"], f["sha256"]):
                raise ValueError(f"{name} in the archive is not the file it should be")
            os.replace(part, os.path.join(folder, name))


def fetch(m):
    to = os.path.join(MODELS, m["path"])
    if "unzip" in m:
        folder = os.path.join(MODELS, m["unzip"])
        os.makedirs(folder, exist_ok=True)
        # MeCab won't open a dictionary without a settings file beside it; an empty one will do.
        open(os.path.join(folder, "mecabrc"), "a").close()
        if all(right(os.path.join(folder, n), f["size"], f["sha256"]) for n, f in m["files"].items()):
            return False
        if not right(to, m["size"], m["sha256"]):
            download(m["url"], to, m["size"], m["sha256"])
        unpack(to, folder, m["files"])
        os.unlink(to)
        return True
    if right(to, m["size"], m["sha256"]):
        return False
    download(m["url"], to, m["size"], m["sha256"])
    return True


def main():
    for m in manifest():
        for wait in [*WAITS, None]:
            try:
                if fetch(m):
                    print(f"speech-models: {m['path']} ({m['size'] / 1e6:.0f} MB)", flush=True)
                break
            except Exception as e:  # noqa: BLE001 - said, and tried again
                print(f"speech-models: {m['path']}: {e}", file=sys.stderr, flush=True)
                if wait is None:
                    sys.exit(1)
                time.sleep(wait)
    print("speech-models: everything is there", flush=True)


if __name__ == "__main__":
    main()
