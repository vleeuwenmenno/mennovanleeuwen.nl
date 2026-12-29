"""The speech service (README "Voice calls"): it writes down what is said and reads text aloud. HTTP
on a Unix socket, in a container with no network at all; the site is the only one that talks to it.

  GET  /health       -> {"ok": true, "missing": 0, "loaded": [...], "calls": 0, "max_calls": 1, "voices": [...]}
  POST /call         <- {"voice": str}
                     -> JSON lines: {"state": "loading"}, then {"state": "ready"} or {"state": "error",
                        "error"}. The call lasts as long as this response is open: the site closes it
                        to hang up, and one that goes away frees its place. 409 when all places are taken.
  POST /transcribe   <- PCM, 16-bit little-endian, mono, 16 kHz
                     -> {"text", "language", "ms"}: "ja", "zh", "yue" or "ko" when it is one of those,
                        else "" (a language written with letters: which one is not said)
  POST /transcribe?file=1&language=nl
                     <- a recording as a browser makes it (WebM, Ogg, MP4, WAV, …)
                     -> the same; `language` (optional) says what it is instead of finding out. A call's
                        words go first: a long recording lets them in between its parts
  POST /speak        <- {"text", "language": "nl" | "en" | "ja", "voice"}
                     -> PCM, 16-bit little-endian, mono, 24 kHz, as it is made

Models are loaded when first needed and dropped after SPEECH_IDLE_S without use. Nothing that was
said or read aloud is written to disk or logged, only that something failed and where.
"""

import ctypes
import gc
import io
import json
import os
import re
import select
import signal
import socket
import socketserver
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

import numpy as np

import fetch


def env_int(name, default):
    try:
        v = int(os.environ.get(name, ""))
        return v if v > 0 else default
    except ValueError:
        return default


SOCKET = os.environ.get("SPEECH_SOCKET", "/run/speech/speech.sock")
MODELS = fetch.MODELS
THREADS = env_int("SPEECH_THREADS", 4)
MAX_CALLS = env_int("SPEECH_MAX_CALLS", 1)
IDLE_S = env_int("SPEECH_IDLE_S", 300)

RATE_IN, RATE_OUT = 16000, 24000
MAX_PCM = RATE_IN * 2 * 90
MAX_FILE = 10 * 1024 * 1024
MAX_SECONDS = 180
MAX_TEXT = 1200

# Pocket TTS's voices for Dutch and English, and who reads Japanese beside each (Kokoro).
VOICES = {"jane": "jf_alpha", "anna": "jf_alpha", "eve": "jf_alpha", "daan": "jm_kumo", "george": "jm_kumo", "michael": "jm_kumo"}
POCKET = {"nl": "dutch", "en": "english"}
# SenseVoice's languages but English, and the writing its text must have to be believed.
ASIAN = {"ja": "[\u3040-\u30ff\u4e00-\u9fff]", "zh": "[\u4e00-\u9fff]", "yue": "[\u4e00-\u9fff]", "ko": "[\uac00-\ud7af]"}


class Refused(Exception):
    def __init__(self, status, text):
        super().__init__(text)
        self.status = status


# --- the models ---------------------------------------------------------------------------------------


def at(*parts):
    return os.path.join(MODELS, *parts)


def ort(threads):
    import onnxruntime as rt

    o = rt.SessionOptions()
    o.intra_op_num_threads = threads
    # Its own arena keeps the most a session ever needed, and a call's sentences are of all lengths:
    # as fast without it, and 200 MB less.
    o.enable_cpu_mem_arena = False
    return o


def load_european():
    import onnx_asr

    return onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", at("parakeet"), quantization="int8", sess_options=ort(THREADS), providers=["CPUExecutionProvider"])


def load_asian():
    import sherpa_onnx

    return sherpa_onnx.OfflineRecognizer.from_sense_voice(model=at("sensevoice", "model.int8.onnx"), tokens=at("sensevoice", "tokens.txt"), num_threads=THREADS, use_itn=True)


def load_pocket(name):
    """Pocket TTS with its files from the volume: its own configuration names them on Hugging Face."""
    import tempfile

    import torch
    import yaml
    from pocket_tts import TTSModel
    from pocket_tts.models.tts_model import CONFIGS_DIR

    torch.set_num_threads(max(1, min(2, THREADS)))
    with open(CONFIGS_DIR / f"{name}.yaml", encoding="utf-8") as f:
        config = yaml.safe_load(f)
    config["weights_path"] = at("pocket", name, "model.safetensors")
    config.pop("weights_path_without_voice_cloning", None)
    config["flow_lm"]["lookup_table"]["tokenizer_path"] = at("pocket", name, "tokenizer.json")
    with tempfile.NamedTemporaryFile("w", suffix=".yaml", encoding="utf-8") as f:
        yaml.safe_dump(config, f)
        f.flush()
        return Pocket(name, TTSModel.load_model(config=f.name))


class Pocket:
    def __init__(self, name, model):
        self.name, self.model, self.states = name, model, {}

    def state(self, voice):
        if voice not in self.states:
            self.states[voice] = self.model.get_state_for_audio_prompt(at("pocket", self.name, "embeddings", f"{voice}.safetensors"))
        return self.states[voice]

    def say(self, text, voice):
        for a in self.model.generate_audio_stream(self.state(voice), text):
            yield a.detach().cpu().numpy().reshape(-1)


class Japanese:
    """Kokoro, with misaki's rules for how Japanese is read (and UniDic, the dictionary they go by)."""

    def __init__(self):
        import types

        import onnxruntime as rt

        # Two packages that are only asked for by name: `unidic` says where its dictionary is (here,
        # with the models), and Open JTalk is misaki's other set of rules, which is not used.
        sys.modules["unidic"] = types.ModuleType("unidic")
        sys.modules["unidic"].DICDIR = at("unidic")
        sys.modules.setdefault("pyopenjtalk", types.ModuleType("pyopenjtalk"))
        from kokoro_onnx import Kokoro
        from misaki import ja

        self.rules = ja.JAG2P()
        self.kokoro = Kokoro.from_session(rt.InferenceSession(at("kokoro", "kokoro-v1.0.onnx"), ort(THREADS), providers=["CPUExecutionProvider"]), at("kokoro", "voices-v1.0.bin"))

    def say(self, text, voice):
        phonemes, _ = self.rules(text)
        audio, _ = self.kokoro.create(phonemes, voice=VOICES[voice], speed=1.0, is_phonemes=True)
        for i in range(0, len(audio), 4800):
            yield audio[i : i + 4800]


class Model:
    """One model: loaded by the first who needs it, while the others wait for it."""

    def __init__(self, load):
        self.load, self.value, self.lock = load, None, threading.Lock()

    def get(self):
        with self.lock:
            if self.value is None:
                gone = fetch.missing()
                if gone:
                    raise Refused(503, f"The speech models are still being downloaded ({len(gone)} files to go)")
                self.value = self.load()
            return self.value


models = {
    "european": Model(load_european),
    "asian": Model(load_asian),
    "nl": Model(lambda: load_pocket(POCKET["nl"])),
    "en": Model(lambda: load_pocket(POCKET["en"])),
    "ja": Model(Japanese),
}
# One text is read aloud at a time, as one recording is written down at a time (`hearing` below): each uses the threads there are.
speaking = threading.Lock()

used = time.monotonic()
busy = 0
busy_lock = threading.Lock()


class Use:
    """While something uses the models they stay; the idle clock starts when the last one is done."""

    def __enter__(self):
        global busy
        with busy_lock:
            busy += 1

    def __exit__(self, *_):
        global busy, used
        with busy_lock:
            busy -= 1
            used = time.monotonic()


def janitor():
    while True:
        time.sleep(min(15, IDLE_S))
        with busy_lock:
            if busy or time.monotonic() - used < IDLE_S or not any(m.value for m in models.values()):
                continue
            for m in models.values():
                m.value = None
        gc.collect()
        try:
            ctypes.CDLL("libc.so.6").malloc_trim(0)
        except OSError:
            pass
        say_log("idle: the models are unloaded")


def say_log(text):
    sys.stderr.write(f"speech: {text}\n")
    sys.stderr.flush()


# --- hearing ------------------------------------------------------------------------------------------


def pieces(pcm, longest):
    """A recording in parts of at most `longest` seconds, cut where it is quietest: the models are made for sentences."""
    most, step = longest * RATE_IN, RATE_IN // 5
    earliest = most * 2 // 3
    while len(pcm) > most:
        window = pcm[earliest:most]
        loud = [float(np.square(window[i : i + step]).mean()) for i in range(0, len(window) - step, step)]
        cut = earliest + int(np.argmin(loud)) * step + step // 2
        yield pcm[:cut]
        pcm = pcm[cut:]
    if len(pcm) >= RATE_IN // 20:
        yield pcm


class Turn:
    """One part at a time is written down, and what is said in a call goes before a recording's next part."""

    def __init__(self):
        self.free, self.busy, self.urgent = threading.Condition(), False, 0

    def __call__(self, urgent, work):
        with self.free:
            self.urgent += urgent
            self.free.wait_for(lambda: not self.busy and (urgent or not self.urgent))
            self.urgent -= urgent
            self.busy = True
        try:
            return work()
        finally:
            with self.free:
                self.busy = False
                self.free.notify_all()


hearing = Turn()


def asian(pcm):
    r = models["asian"].get()
    s = r.create_stream()
    s.accept_waveform(RATE_IN, pcm)
    r.decode_stream(s)
    return s.result.text.strip(), re.sub(r"\W", "", s.result.lang)


def transcribe(pcm, language="", call=True):
    """The text, and its language when SenseVoice (which says so) is the one to write it: Parakeet writes the others."""
    parts = list(pieces(pcm, 45 if call else 20))
    if not parts:
        return "", ""
    model = None if language in ASIAN else models["european"].get()
    if language in ASIAN or not language:
        text, lang = hearing(call, lambda: asian(parts[0]))
        if language in ASIAN or (lang in ASIAN and re.search(ASIAN[lang], text)):
            rest = [hearing(call, lambda p=p: asian(p)[0]) for p in parts[1:]]
            return (" " if (language or lang) == "ko" else "").join([text, *rest]), language or lang
    texts = [hearing(call, lambda p=p: model.recognize(p, sample_rate=RATE_IN).strip()) for p in parts]
    return " ".join(t for t in texts if t), ""


def decode(data):
    """A recording as the browser made it, as samples: PyAV (FFmpeg), from memory."""
    import av

    out, total = [], 0
    try:
        with av.open(io.BytesIO(data)) as f:
            to = av.AudioResampler(format="s16", layout="mono", rate=RATE_IN)
            for frame in f.decode(audio=0):
                for r in to.resample(frame):
                    a = r.to_ndarray().reshape(-1)
                    total += len(a)
                    if total > MAX_SECONDS * RATE_IN:
                        raise Refused(413, "the recording is too long")
                    out.append(a)
            for r in to.resample(None):
                out.append(r.to_ndarray().reshape(-1))
    except (av.FFmpegError, IndexError, ValueError):
        raise Refused(400, "the recording could not be read") from None
    return np.concatenate(out).astype(np.float32) / 32768 if out else np.zeros(0, np.float32)


# --- the server ---------------------------------------------------------------------------------------

calls = 0
calls_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 120

    def log_message(self, *_):
        pass

    def address_string(self):
        return "site"

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def start(self, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

    def chunk(self, data):
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def body(self, most):
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            n = -1
        if n < 0 or n > most:
            # What was sent is not read, so the connection can't be used again.
            self.close_connection = True
            raise Refused(413, "too large")
        return self.rfile.read(n)

    def json(self):
        try:
            v = json.loads(self.body(64 * 1024) or b"{}")
        except ValueError:
            v = None
        if not isinstance(v, dict):
            raise Refused(400, "the body must be a JSON object")
        return v

    def gone(self, wait):
        """Whether the site closed the connection, looked at for up to `wait` seconds."""
        ready, _, _ = select.select([self.connection], [], [], wait)
        try:
            return bool(ready) and not self.connection.recv(1, socket.MSG_PEEK)
        except OSError:
            return True

    def do_GET(self):
        if urlsplit(self.path).path != "/health":
            return self.reply(404, {"error": "not found"})
        self.reply(200, {"ok": True, "missing": len(fetch.missing()), "loaded": [k for k, m in models.items() if m.value is not None], "calls": calls, "max_calls": MAX_CALLS, "voices": list(VOICES)})

    def do_POST(self):
        url = urlsplit(self.path)
        run = {"/call": self.call, "/transcribe": self.transcribe, "/speak": self.speak}.get(url.path)
        if not run:
            self.close_connection = True
            return self.reply(404, {"error": "not found"})
        self.started = False
        try:
            with Use():
                run({k: v[0] for k, v in parse_qs(url.query).items()})
        except Refused as e:
            if not self.started:
                self.reply(e.status, {"error": str(e)})
        except (BrokenPipeError, ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:  # noqa: BLE001 - never what was said: only the kind of failure
            say_log(f"{url.path} failed: {type(e).__name__}")
            self.close_connection = True
            if not self.started:
                self.reply(500, {"error": "the speech service failed"})

    def call(self, _query):
        global calls
        voice = self.json().get("voice")
        voice = voice if voice in VOICES else "jane"
        with calls_lock:
            if calls >= MAX_CALLS:
                raise Refused(409, "another call is going on")
            calls += 1
        try:
            self.started = True
            self.start("application/x-ndjson")
            self.chunk(b'{"state": "loading"}\n')
            failed = []

            def load(*names):
                for n in names:
                    try:
                        m = models[n].get()
                        if n in POCKET:
                            # The first text takes longer than the rest: said to nobody.
                            with speaking:
                                for _ in m.say("Hoi." if n == "nl" else "Hi.", voice):
                                    pass
                        elif n == "asian":
                            transcribe(np.zeros(RATE_IN, np.float32))
                    except Refused as e:
                        failed.append(str(e))
                    except Exception as e:  # noqa: BLE001
                        say_log(f"loading {n} failed: {type(e).__name__}: {e}")
                        failed.append("The speech models could not be loaded")

            # (The Japanese voice comes when Japanese is first heard or read: it is a third of the memory.)
            jobs = [threading.Thread(target=load, args=a, daemon=True) for a in (("european", "asian"), ("nl", "en"))]
            for j in jobs:
                j.start()
            while any(j.is_alive() for j in jobs):
                if self.gone(0.05):
                    return
            if failed:
                self.chunk(json.dumps({"state": "error", "error": failed[0]}).encode() + b"\n")
                self.chunk(b"")
                return
            self.chunk(b'{"state": "ready"}\n')
            while not self.gone(5):
                pass
        finally:
            self.close_connection = True
            with calls_lock:
                calls -= 1

    def transcribe(self, query):
        call = not query.get("file")
        if call:
            data = self.body(MAX_PCM)
            pcm = np.frombuffer(data[: len(data) // 2 * 2], np.int16).astype(np.float32) / 32768
        else:
            pcm = decode(self.body(MAX_FILE))
        t = time.monotonic()
        text, language = transcribe(pcm, query.get("language", ""), call)
        if language == "ja" and call:
            # The answer will likely be Japanese too: its voice is made ready while the model thinks.
            threading.Thread(target=self.ready, args=("ja",), daemon=True).start()
        self.reply(200, {"text": text, "language": language, "ms": round((time.monotonic() - t) * 1000)})

    @staticmethod
    def ready(name):
        try:
            with Use():
                models[name].get()
        except Exception as e:  # noqa: BLE001
            say_log(f"loading {name} failed: {type(e).__name__}")

    def speak(self, _query):
        b = self.json()
        text, language, voice = str(b.get("text") or "").strip()[:MAX_TEXT], b.get("language"), b.get("voice")
        if voice not in VOICES or language not in ("nl", "en", "ja") or not text:
            raise Refused(400, "text, a voice and nl, en or ja are needed")
        model = models[language].get()
        with speaking:
            # Stopped while it waited its turn: nothing to say any more.
            if self.gone(0):
                return
            self.started = True
            self.start("audio/pcm")
            for a in model.say(text, voice):
                # Closing the connection is how the site stops it: noticed between two pieces.
                if self.gone(0):
                    self.close_connection = True
                    return
                self.chunk((np.clip(a, -1, 1) * 32767).astype("<i2").tobytes())
            self.chunk(b"")


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 16


def main():
    try:
        os.unlink(SOCKET)
    except FileNotFoundError:
        pass
    srv = Server(SOCKET, Handler)
    # The socket is on a volume only the site and this service mount: the site's user must connect.
    os.chmod(SOCKET, 0o666)
    threading.Thread(target=janitor, daemon=True).start()
    say_log(f"listening on {SOCKET}, {MAX_CALLS} call(s) at once, {THREADS} threads")
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))
    srv.serve_forever()


if __name__ == "__main__":
    main()
