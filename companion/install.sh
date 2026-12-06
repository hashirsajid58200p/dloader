#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_SCRIPT="$SCRIPT_DIR/dloader_host.py"
DAEMON_SCRIPT="$SCRIPT_DIR/dloader_daemon.py"
chmod +x "$HOST_SCRIPT" "$DAEMON_SCRIPT"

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

# 1. Register Native Messaging manifest (for non-Flatpak Firefox & Chrome)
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

# 2. Install & start Localhost Companion Daemon (works for Flatpak Firefox, Snap Firefox, Chrome, Brave, Edge!)
if [[ "$(uname -s)" == "Linux" ]]; then
  SYSTEMD_DIR="$REAL_HOME/.config/systemd/user"
  mkdir -p "$SYSTEMD_DIR"
  SERVICE_FILE="$SYSTEMD_DIR/dloader-companion.service"
  cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Dloader Local Companion Daemon (yt-dlp + ffmpeg on 127.0.0.1:47921)
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 $DAEMON_SCRIPT
Restart=on-failure
RestartSec=3
Environment=HOME=$REAL_HOME
Environment=PATH=/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF
  echo "Installed systemd user service -> $SERVICE_FILE"
  if command -v systemctl >/dev/null 2>&1; then
    if systemctl --user daemon-reload && systemctl --user enable --now dloader-companion.service; then
      echo "Started systemd service: dloader-companion.service"
    else
      echo "Note: systemd user bus unavailable here; starting daemon in background..."
      pkill -f "$DAEMON_SCRIPT" 2>/dev/null || true
      nohup /usr/bin/python3 "$DAEMON_SCRIPT" >/dev/null 2>&1 &
    fi
  fi
fi

echo "Done! Check tools:"
command -v yt-dlp >/dev/null && echo "  yt-dlp: $(yt-dlp --version)" || echo "  yt-dlp: NOT FOUND"
command -v ffmpeg >/dev/null && echo "  ffmpeg: installed" || echo "  ffmpeg: NOT FOUND"
command -v aria2c >/dev/null && echo "  aria2c: installed (16x boost active)" || echo "  aria2c: optional"
