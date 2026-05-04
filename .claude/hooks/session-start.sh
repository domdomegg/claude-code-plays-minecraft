#!/bin/bash
# SessionStart hook:
#   1. Check if a MC server is listening on localhost:25565.
#   2. If yes, auto-start the default bot ("claude") if it's not already alive.
#   3. If no server, tell Claude to spin up Paper at the latest mineflayer-supported version.
#   4. Summarise registered bots and remind Claude to tail any it operates.

DEFAULT_BOT="claude"
MC_HOST="localhost"
MC_PORT="25565"
HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# If the bot CLI hasn't been installed (mc-bot not on PATH), tell Claude to do it.
NEEDS_INSTALL=
if ! command -v mc-bot >/dev/null 2>&1; then
    NEEDS_INSTALL=1
fi
# Latest java release supported by mineflayer + minecraft-protocol on npm.
MC_VERSION="1.21.11"
SERVER_DIR="${HARNESS_DIR}/.runtime/server"

if nc -z "$MC_HOST" "$MC_PORT" 2>/dev/null; then
    SERVER_UP=1
fi

if [ -n "$SERVER_UP" ]; then
    if ! mc-bot list 2>/dev/null | awk -v b="$DEFAULT_BOT" '$1==b && $2=="alive"{found=1} END{exit !found}'; then
        mc-bot start "$DEFAULT_BOT" >/dev/null 2>&1 &
        AUTO_STARTED=1
    fi
fi

LIST=$(mc-bot list 2>/dev/null)
SUMMARY=$(printf '%s' "$LIST" | awk 'NF{printf "%s (%s) ", $1, $2}')
[ -z "$SUMMARY" ] && SUMMARY="(none registered)"

if [ -n "$SERVER_UP" ]; then
    SERVER_LINE="MC server: up at ${MC_HOST}:${MC_PORT}."
    if [ -n "$AUTO_STARTED" ]; then
        SERVER_LINE="${SERVER_LINE} Default bot \`${DEFAULT_BOT}\` was auto-started by the SessionStart hook (give it a few seconds to connect before issuing eval calls)."
    fi
else
    SERVER_LINE="MC server: NOT running on ${MC_HOST}:${MC_PORT}.

Spin up a vanilla Mojang ${MC_VERSION} server before doing anything else. Vanilla is preferred over Paper here because Paper bundles plugins (notably spark) that crash on non-LTS JDKs. Workflow:
  1. \`mkdir -p ${SERVER_DIR} && cd ${SERVER_DIR}\`
  2. If \`server-${MC_VERSION}.jar\` not present, fetch the official server jar:
       \`URL=\$(curl -s https://piston-meta.mojang.com/mc/game/version_manifest_v2.json | python3 -c 'import json,sys; m=json.load(sys.stdin); v=next(x for x in m[\"versions\"] if x[\"id\"]==\"${MC_VERSION}\"); print(v[\"url\"])')\`
       \`SERVER_URL=\$(curl -s \$URL | python3 -c 'import json,sys; print(json.load(sys.stdin)[\"downloads\"][\"server\"][\"url\"])')\`
       \`curl -o server-${MC_VERSION}.jar \$SERVER_URL\`
  3. \`echo eula=true > eula.txt\`
  4. Write \`server.properties\` with \`online-mode=false\` (so the bot can join offline). Optionally add \`enable-rcon=true\`, \`rcon.port=25575\`, \`rcon.password=botadmin\` if you want to send console commands (e.g. /op).
  5. Launch java as a plain Bash background task (\`run_in_background: true\`), NOT under Monitor:
       \`cd ${SERVER_DIR} && java -Xms2G -Xmx2G -jar server-${MC_VERSION}.jar nogui </dev/null\`
     Wait for \"Done (Xs)!\" in \`logs/latest.log\` before starting the bot.
  6. Start the bot: \`mc-bot start ${DEFAULT_BOT}\`.

The auto-start of \`${DEFAULT_BOT}\` was skipped because the server is down."
fi

if [ -n "$NEEDS_INSTALL" ]; then
    INSTALL_LINE="The \`mc-bot\` CLI isn't on PATH yet — first-time setup. Run \`npm install -g .\` in ${HARNESS_DIR} (this installs the bot daemon deps and puts \`mc-bot\` on PATH). Then continue with the steps below.

"
else
    INSTALL_LINE=""
fi

MSG="${INSTALL_LINE}${SERVER_LINE}

mc-bot bots: ${SUMMARY}

For any bot you operate in this session, run a long-lived \`mc-bot tail <name>\` under Monitor (persistent: true) — each line is a JSON event ({\"seq\",\"t\",\"type\",\"data\"}) and is your event channel for that bot's per-bot signals (damage, death, health, sleep, kicked, etc.). Do NOT tail bots you aren't operating — they may belong to the user or another session, and chat is shared across all bots so one tail already surfaces global chat."

cat <<EOF
{"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": $(printf '%s' "$MSG" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')}}
EOF
