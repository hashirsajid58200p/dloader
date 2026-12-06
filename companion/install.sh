#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_SCRIPT="$SCRIPT_DIR/dloader_host.py"
chmod +x "$HOST_SCRIPT"

HOST_NAME="com.dloader.host"
CHROME_EXT_ID="${1:-}"

# Detect real user home directory (even if invoked from a sandboxed profile)
REAL_HOME="$HOME"
if [[ -n "${USER:-}" && -d "/home/$USER" ]]; then
  REAL_HOME="/home/$USER"
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  FF_DIR="$REAL_HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
  CHROME_DIRS=(
    "$REAL_HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    "$REAL_HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  )
else
  FF_DIR="$REAL_HOME/.mozilla/native-messaging-hosts"
  CHROME_DIRS=(
    "$REAL_HOME/.config/google-chrome/NativeMessagingHosts"
    "$REAL_HOME/.config/chromium/NativeMessagingHosts"
    "$REAL_HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  )
fi

mkdir -p "$FF_DIR"
cat > "$FF_DIR/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Dloader Native Companion (yt-dlp + ffmpeg)",
  "path": "$HOST_SCRIPT",
  "type": "stdio",
  "allowed_extensions": [
    "dloader@local.extension"
  ]
}
EOF
echo "Registered Firefox native host -> $FF_DIR/$HOST_NAME.json"

if [[ -n "$CHROME_EXT_ID" ]]; then
  for dir in "${CHROME_DIRS[@]}"; do
    mkdir -p "$dir"
    cat > "$dir/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Dloader Native Companion (yt-dlp + ffmpeg)",
  "path": "$HOST_SCRIPT",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$CHROME_EXT_ID/"
  ]
}
EOF
    echo "Registered Chromium native host -> $dir/$HOST_NAME.json"
  done
fi

echo "Done! Check tools:"
command -v yt-dlp >/dev/null && echo "  yt-dlp: $(yt-dlp --version)" || echo "  yt-dlp: NOT FOUND (install yt-dlp)"
command -v ffmpeg >/dev/null && echo "  ffmpeg: installed" || echo "  ffmpeg: NOT FOUND (install ffmpeg)"
command -v aria2c >/dev/null && echo "  aria2c: installed (multi-connection boost active)" || echo "  aria2c: optional (install for extra speed)"
