# syntax=docker/dockerfile:1

# The Python runner for Agents (README "Python runner"): CPython with the libraries for making files,
# nsjail around every run, and a small stdlib server on a Unix socket. It is a separate image from
# the site's and only runs with COMPOSE_PROFILES=runner (compose.yml).

# nsjail, built from a pinned tag: Debian doesn't package it.
FROM debian:trixie-slim AS nsjail
ARG NSJAIL_VERSION=3.6
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git g++ make pkg-config bison flex \
      protobuf-compiler libprotobuf-dev libnl-route-3-dev \
 && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "$NSJAIL_VERSION" https://github.com/google/nsjail /src/nsjail \
 && make -C /src/nsjail -j"$(nproc)" \
 && install -m 0755 /src/nsjail/nsjail /usr/local/bin/nsjail

FROM python:3.12-slim-trixie
# nsjail's own libraries, and fonts the documents and charts can use (DejaVu, also matplotlib's default).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libprotobuf32t64 libnl-route-3-200 fonts-dejavu-core fontconfig \
 && rm -rf /var/lib/apt/lists/*
COPY --from=nsjail /usr/local/bin/nsjail /usr/local/bin/nsjail
# Pinned: what the tool's description tells the model it has (server/agentPython.ts).
RUN pip install --no-cache-dir \
      reportlab==5.1.3 pypdf==7.4.2 fpdf2==2.9.0 python-docx==1.2.0 python-pptx==1.0.2 openpyxl==3.1.5 \
      matplotlib==3.11.2 pandas==3.1.2 numpy==2.5.5 pillow==13.0.0
# matplotlib's font list, made once here; each run gets a copy in its own /tmp so it doesn't rebuild it.
RUN MPLCONFIGDIR=/opt/mplcache python -c "import matplotlib.pyplot" && fc-cache -f
COPY server.py /opt/runner/server.py
# The runner's own user (the site's is 1000). /run/runner holds the socket, on a volume shared with
# the site; /jobs is a tmpfs in compose.yml (each run's folders, removed after it).
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin runner \
 && mkdir -p /run/runner /jobs \
 && chown runner:runner /run/runner /jobs \
 && chmod 0755 /run/runner
USER runner
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 RUNNER_SOCKET=/run/runner/runner.sock RUNNER_JOBS=/jobs
CMD ["python", "-I", "/opt/runner/server.py"]
