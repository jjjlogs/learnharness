#!/usr/bin/env bash
#
# Electron dev window on the INSTALLED app's real data (macOS):
#
#   npm run desktop:dev:app-data
#
# Same as `npm run desktop:dev`, but the dev server reads and writes
# ~/Library/Application Support/LearnHarness instead of the repo's data/:
#
#   LH_DATA_DIR  → <userData>/data       chats, graph, plugins, settings
#   LH_AUTH_FILE → <userData>/auth.json  BYOK keys; its folder also holds the
#                                        ChatGPT/subscription sign-ins
#
# Refuses to start while the installed LearnHarness app is running: both
# servers would write the same chat and graph files.

set -euo pipefail

USER_DATA="$HOME/Library/Application Support/LearnHarness"

if pgrep -f '\.app/Contents/MacOS/LearnHarness$' >/dev/null; then
	echo "LearnHarness is running. Quit it first: the dev window would share its data files." >&2
	exit 1
fi

if [ ! -d "$USER_DATA/data" ]; then
	echo "No app data at $USER_DATA/data" >&2
	exit 1
fi

export LH_DATA_DIR="$USER_DATA/data"
export LH_AUTH_FILE="$USER_DATA/auth.json"

cd "$(dirname "${BASH_SOURCE[0]}")/.."
exec npm run desktop:dev
