# syntax=docker/dockerfile:1

# Build the static site. public/*.json is whatever the build context has: the committed
# snapshot locally, or a fresh one when the release workflow runs `pnpm data` first.
FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The release workflow passes these; the system menu and /api/version show them.
ARG APP_VERSION=""
ARG APP_COMMIT=""
ENV APP_VERSION=$APP_VERSION APP_COMMIT=$APP_COMMIT
RUN pnpm build
# The server's only npm packages: tldts and tldts-core (the Public Suffix List, for Mail's sender
# logos), copied as plain folders, since pnpm's node_modules is links into its store.
RUN mkdir -p /server-modules && cp -rL node_modules/tldts node_modules/.pnpm/node_modules/tldts-core /server-modules/

# Serve it with the small Node server (no npm packages but tldts), which also pings the Minecraft server
# live for /api/minecraft.
FROM node:24-alpine
ARG APP_VERSION=""
ARG APP_COMMIT=""
WORKDIR /app
ENV NODE_ENV=production PORT=8080 APP_VERSION=$APP_VERSION APP_COMMIT=$APP_COMMIT
COPY --from=build /app/dist ./dist
COPY server ./server
COPY --from=build /server-modules ./node_modules
COPY src/data/agentMentions.ts src/data/agentSkillRules.ts src/data/imageModels.ts src/data/modelFamilies.ts src/data/imageObservations.ts src/data/normalize.ts src/data/code.ts src/data/zip.ts src/data/tar.ts src/data/archive.ts src/data/agentsPrompt.ts src/data/notifySources.ts src/data/gitTypes.ts ./src/data/
# Empires At War multiplayer: names and messages now, the battle itself for refereeing matches.
COPY src/apps/games/empires ./src/apps/games/empires
# Games by their direct link (/play/<game>): the game list, for each page's title and link preview.
COPY src/apps/games/catalog.ts ./src/apps/games/
# The agents: the shell's parser (to tell read-only command lines apart) and its reference (the msh skill).
COPY src/data/mshReference.ts ./src/data/
COPY src/terminal/msh/parse.ts src/terminal/msh/remembered.ts ./src/terminal/msh/
COPY src/data/steering.ts src/data/terminalResources.ts ./src/data/
# Shared calculator parser classifies rate-fetching terminal expressions without network I/O.
COPY src/os/smartcalc.ts ./src/os/
# Tasks: its settings, which the server's reminders read.
COPY src/data/taskPrefs.ts ./src/data/
# Mail: the remote-content rules (mode and allowed senders), which the server applies.
COPY src/data/mailRemote.ts ./src/data/
# Agents shared links (/s/<token>): the Markdown parser and code colours, to render the page.
COPY src/data/markdown/parse.ts src/data/markdown/highlight.ts ./src/data/markdown/
# Visual blocks: their text version on shared pages (svg.ts reads scenes), and how the Agents prompt describes them.
COPY src/data/visual/spec.ts src/data/visual/svg.ts src/data/visual/lang.ts src/data/visual/prompt.ts ./src/data/visual/
# Notes linked to calendar events: how a link is kept, and the meeting note's template; and the
# counters note changes carry, so the agents' edits merge with the browser's.
COPY src/data/noteEvents.ts src/data/noteClock.ts ./src/data/
# Camera raws (their embedded preview) and multi-picture JPEGs as Agents image sources.
COPY src/data/rawImage.ts ./src/data/
# Agent tasks: the permission policy table (the server's only authority over a run's calls) and schedule math; subagents' limits.
COPY src/data/agentTaskPolicy.ts src/data/agentTaskSchedule.ts src/data/agentTaskMail.ts src/data/agentSubagents.ts src/data/agentStepLimit.ts ./src/data/
# The Video Studio: frame and size rules, and the prompt plan with its timeline compiler (the server checks every render).
COPY src/data/videoModels.ts src/data/videoPlan.ts ./src/data/
# Dictation: the vocabulary's matching and prompt, and the everyday words it never changes.
COPY src/data/vocabulary.ts src/data/commonWords.ts ./src/data/
# Artifacts (server/artifact*.ts): the shared contract and path rules
COPY src/data/artifacts.ts src/data/artifactPaths.ts src/data/artifactGit.ts src/data/artifactPackage.ts ./src/data/
# Per-account limits (server/limits.ts): which there are, their defaults and how values are checked.
COPY src/data/limits.ts ./src/data/
# Thinking effort levels (server/agents.ts, server/agentClaude.ts): the same resolution as the app's.
COPY src/data/agentModelNames.ts ./src/data/
# How much a compaction keeps, which ones outlive a rewind, and how much a message takes (server/agentCompact.ts, server/agents.ts).
COPY src/data/compactKeep.ts src/data/messageSize.ts ./src/data/
# The assistant's settings and where the answering model changes (server/agentAssistant.ts, server/shares.ts).
COPY src/data/assistantPrefs.ts src/data/modelSwitch.ts ./src/data/
# Bank accounts (server/bank.ts, server/agentBank.ts): the tools' names, what a thread with bank data may do unasked, retention choices.
COPY src/data/bankRules.ts ./src/data/
# The backup model's settings (server/agentBackup.ts).
COPY src/data/backupPrefs.ts ./src/data/
# Voice calls' settings (server/agentCall.ts).
COPY src/data/callPrefs.ts ./src/data/
# The morning check-in's settings and shapes (server/agentCheckin.ts).
COPY src/data/checkinPrefs.ts ./src/data/
# The account's time zone (server/accountZone.ts, server/agentTasks.ts).
COPY src/data/timeZone.ts ./src/data/
# PDF attachment caps (server/agentPdf.ts).
COPY src/data/pdfLimits.ts ./src/data/
# Provider logos for shared pages (server/shares.ts).
COPY src/data/providerLogos.ts ./src/data/
# The named viewport sizes of artifact_view (server/agentArtifactView.ts).
COPY src/data/viewSizes.ts ./src/data/
# How a plugin's stored results are read, to name what a call is about (server/pluginNames.ts).
COPY src/data/toolCard.ts ./src/data/
# Sign-in sessions, linked instances and synced notes live here (a volume in compose.yml).
RUN mkdir -p /app/data && chown node:node /app/data
ENV DATA_DIR=/app/data
VOLUME /app/data
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/index.ts"]
