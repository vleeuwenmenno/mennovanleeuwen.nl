# syntax=docker/dockerfile:1

# The speech service for calls in Agents (README "Voice calls"): it writes down what is said and
# reads the answers aloud, on the CPU. It is a separate image from the site's and only runs with
# COMPOSE_PROFILES=speech (compose.yml). The models are not in it: fetch.py gets them into a volume.
FROM python:3.12-slim-trixie
# OpenMP, for PyTorch and ONNX Runtime; tini reaps nothing here but passes on the stop signal.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 tini \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/speech/requirements.txt
# Every package by version and checksum, never built from source.
RUN pip install --no-cache-dir --require-hashes --only-binary :all: -r /opt/speech/requirements.txt
COPY fetch.py server.py models.json /opt/speech/
# Its own user (the site's is 1000, the runner's 10001, the browser's 10002). /run/speech holds the
# socket, on a volume shared with the site; /models is a volume, written by fetch.py only.
RUN useradd --uid 10003 --no-create-home --shell /usr/sbin/nologin speech \
 && mkdir -p /run/speech /models \
 && chown speech:speech /run/speech /models \
 && chmod 0755 /run/speech
USER speech
# Nothing is looked up or sent anywhere: the libraries' own downloads and usage counts are off.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 HOME=/tmp \
    MALLOC_ARENA_MAX=2 SPEECH_SOCKET=/run/speech/speech.sock SPEECH_MODELS=/models
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["python", "/opt/speech/server.py"]
