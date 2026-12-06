#!/usr/bin/env python3
"""
Dloader Native Messaging Host (zero external Python dependencies)
Bridges the Dloader Chrome/Firefox extension to local yt-dlp + ffmpeg (+ optional aria2c)
for full-speed SD->4K/8K downloads, real MP3 with metadata, and zero-drop background disk writes.
"""

import json
import os
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import urlparse

STDOUT_LOCK = threading.Lock()
ACTIVE_PROCS = {}  # job_id -> subprocess.Popen
PROCS_LOCK = threading.Lock()


def send_message(payload):
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    with STDOUT_LOCK:
        sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
        sys.stdout.buffer.write(encoded)
        sys.stdout.buffer.flush()


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 32 * 1024 * 1024:
        return None
    raw_body = sys.stdin.buffer.read(msg_len)
    if not raw_body:
        return None
    return json.loads(raw_body.decode("utf-8"))


def get_download_dir():
    home = os.path.expanduser("~")
    # Handle sandboxed profile homes gracefully on Linux
    user = os.environ.get("USER") or os.environ.get("USERNAME")
    if user and os.path.isdir(f"/home/{user}/Downloads"):
        dl_dir = f"/home/{user}/Downloads"
    else:
        dl_dir = os.path.join(home, "Downloads")
    os.makedirs(dl_dir, exist_ok=True)
    return dl_dir


def get_cache_root():
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        root = os.path.join(base, "Dloader")
    else:
        user = os.environ.get("USER") or os.environ.get("USERNAME")
        if user and os.path.isdir(f"/home/{user}"):
            base = f"/home/{user}/.cache"
        else:
            base = os.path.join(os.path.expanduser("~"), ".cache")
        root = os.path.join(base, "dloader")
    os.makedirs(root, exist_ok=True)
    return root


def get_state_file():
    return os.path.join(get_cache_root(), "state.json")


def get_staging_root():
    root = os.path.join(get_cache_root(), "jobs")
    os.makedirs(root, exist_ok=True)
    return root


def get_staging_dir(job_id):
    safe_id = re.sub(r"[^a-zA-Z0-9_.-]+", "_", str(job_id or "job"))
    path = os.path.join(get_staging_root(), safe_id)
    os.makedirs(path, exist_ok=True)
    return path


def cleanup_staging_dir(path):
    if path and os.path.isdir(path):
        shutil.rmtree(path, ignore_errors=True)


def prune_old_staging_dirs(active_ids=None, max_age_sec=7 * 86400):
    try:
        keep = set(active_ids or [])
        root = get_staging_root()
        now = time.time()
        for entry in os.listdir(root):
            if entry in keep:
                continue
            full = os.path.join(root, entry)
            if os.path.isdir(full) and (now - os.path.getmtime(full)) > max_age_sec:
                shutil.rmtree(full, ignore_errors=True)
    except Exception:
        pass


NETWORK_ERR_MARKERS = (
    "timed out",
    "timeout",
    "connection reset",
    "connection refused",
    "connection aborted",
    "remotedisconnected",
    "incompleteread",
    "name or service not known",
    "temporary failure in name resolution",
    "network is unreachable",
    "failed to resolve",
    "unable to download",
    "urlopen error",
    "transport endpoint",
    "broken pipe",
    "http error 403",
    "http error 410",
    "http error 429",
    "http error 500",
    "http error 502",
    "http error 503",
    "http error 504",
    "eof occurred",
)


def is_network_error(err_text):
    low = (err_text or "").lower()
    return any(m in low for m in NETWORK_ERR_MARKERS)


def has_internet(target_url=""):
    # If testing/downloading from a local/LAN server, probe that exact host:port
    if target_url:
        try:
            parsed = urlparse(target_url)
            host = parsed.hostname or ""
            if host in ("127.0.0.1", "localhost", "::1") or host.startswith("192.168.") or host.startswith("10."):
                port = parsed.port or (443 if parsed.scheme == "https" else 80)
                with socket.create_connection((host, port), timeout=1.5):
                    return True
                return False
        except Exception:
            return False

    for host, port in (("1.1.1.1", 443), ("8.8.8.8", 443)):
        try:
            with socket.create_connection((host, port), timeout=2.0):
                return True
        except Exception:
            continue
    return False


def verify_media_integrity(file_path):
    """Verify final media container with ffprobe; auto-remux repair if header/moov is damaged."""
    if not file_path or not os.path.isfile(file_path):
        return False, "Output file missing"
    if os.path.getsize(file_path) == 0:
        return False, "Output file is empty"

    ffprobe_bin = shutil.which("ffprobe")
    if not ffprobe_bin:
        return True, ""

    def probe(path):
        try:
            res = subprocess.run(
                [ffprobe_bin, "-v", "error", "-show_entries", "format=duration,size", "-of", "json", path],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if res.returncode != 0:
                return False
            data = json.loads(res.stdout or "{}")
            fmt = data.get("format") or {}
            size = int(fmt.get("size") or 0)
            return size > 0
        except Exception:
            return False

    if probe(file_path):
        return True, ""

    # Attempt lossless container repair (+faststart) before failing
    ffmpeg_bin = shutil.which("ffmpeg")
    ext = os.path.splitext(file_path)[1].lower()
    if ffmpeg_bin and ext in (".mp4", ".m4a", ".mkv", ".webm", ".mp3"):
        repaired = f"{file_path}.repaired{ext}"
        try:
            cmd = [ffmpeg_bin, "-y", "-i", file_path, "-c", "copy"]
            if ext in (".mp4", ".m4a"):
                cmd += ["-movflags", "+faststart"]
            cmd.append(repaired)
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
            if r.returncode == 0 and probe(repaired):
                os.replace(repaired, file_path)
                return True, ""
        except Exception:
            pass
        finally:
            if os.path.exists(repaired):
                try:
                    os.remove(repaired)
                except Exception:
                    pass

    return False, "Integrity check failed (corrupt media header)"


def get_tool_version(cmd, args):
    path = shutil.which(cmd)
    if not path:
        return None
    try:
        res = subprocess.run([path] + args, capture_output=True, text=True, timeout=5)
        out = (res.stdout or res.stderr or "").strip().splitlines()
        return out[0].strip() if out else "installed"
    except Exception:
        return "installed"


def quality_tier(height):
    if height >= 4320:
        return "8K UHD"
    if height >= 2160:
        return "4K UHD"
    if height >= 1440:
        return "2K QHD"
    if height >= 1080:
        return "FHD"
    if height >= 720:
        return "HD"
    if height > 0:
        return "SD"
    return ""


def resolution_label(height):
    if height >= 4320:
        return "4320p 8K"
    if height >= 2160:
        return "2160p 4K"
    if height >= 1440:
        return "1440p"
    if height > 0:
        return f"{height}p"
    return "Auto"


def clean_codec(vcodec):
    c = (vcodec or "").lower()
    if c.startswith("avc") or "h264" in c:
        return "H.264"
    if c.startswith("av01") or "av1" in c:
        return "AV1"
    if c.startswith("vp9") or c.startswith("vp09"):
        return "VP9"
    if c.startswith("hev") or c.startswith("hvc"):
        return "HEVC"
    return ""


def handle_ping(msg):
    req_id = msg.get("reqId")
    yt_dlp_ver = get_tool_version("yt-dlp", ["--version"])
    ffmpeg_ver = get_tool_version("ffmpeg", ["-version"])
    aria2_ver = get_tool_version("aria2c", ["--version"])
    send_message({
        "type": "PING_RESULT",
        "reqId": req_id,
        "ok": bool(yt_dlp_ver),
        "ytDlp": yt_dlp_ver,
        "ffmpeg": bool(ffmpeg_ver),
        "aria2c": bool(aria2_ver),
        "downloadDir": get_download_dir(),
    })


def build_ytdlp_base_args(headers=None, proxy=None):
    args = ["yt-dlp", "--no-playlist", "--no-warnings"]
    if shutil.which("node"):
        args += ["--js-runtimes", "node", "--remote-components", "ejs:github"]
    elif shutil.which("deno"):
        args += ["--js-runtimes", "deno", "--remote-components", "ejs:github"]

    clean_proxy = (proxy or "").strip()
    if clean_proxy and re.match(r"^(https?|socks4a?|socks5h?)://", clean_proxy, re.I):
        args += ["--proxy", clean_proxy]

    if headers:
        ref = headers.get("referer") or headers.get("Referer")
        org = headers.get("origin") or headers.get("Origin")
        ua = headers.get("user-agent") or headers.get("User-Agent")
        cookie = headers.get("cookie") or headers.get("Cookie")
        if ref:
            args += ["--add-header", f"Referer:{ref}"]
        if org:
            args += ["--add-header", f"Origin:{org}"]
        if ua:
            args += ["--add-header", f"User-Agent:{ua}"]
        if cookie:
            args += ["--add-header", f"Cookie:{cookie}"]
    return args


def handle_extract(msg):
    req_id = msg.get("reqId")
    url = msg.get("url", "")
    headers = msg.get("headers") or {}
    if not url:
        send_message({"type": "EXTRACT_RESULT", "reqId": req_id, "ok": False, "error": "Missing URL"})
        return

    cmd = build_ytdlp_base_args(headers) + ["-J", url]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
        if res.returncode != 0 or not res.stdout.strip():
            err_line = (res.stderr or "Extraction failed").strip().splitlines()[-1]
            send_message({"type": "EXTRACT_RESULT", "reqId": req_id, "ok": False, "error": err_line[:180]})
            return

        info = json.loads(res.stdout)
        raw_formats = info.get("formats") or []
        duration = info.get("duration") or 0

        # Estimate best audio bitrate/size for paired video+audio size calculation
        audios = [
            f for f in raw_formats
            if (f.get("vcodec") in (None, "none")) and (f.get("acodec") not in (None, "none"))
        ]
        audios.sort(key=lambda a: (a.get("abr") or a.get("tbr") or 0), reverse=True)
        best_audio = audios[0] if audios else None
        best_audio_bytes = (
            (best_audio.get("filesize") or best_audio.get("filesize_approx") or 0)
            if best_audio else 0
        )
        if not best_audio_bytes and best_audio and duration:
            best_audio_bytes = int(((best_audio.get("abr") or 128) * 1000 * duration) / 8)

        video_by_key = {}
        for f in raw_formats:
            vcodec = f.get("vcodec")
            if not vcodec or vcodec == "none":
                continue
            h = int(f.get("height") or 0)
            if h < 144:
                continue
            fps = float(f.get("fps") or 30)
            tbr = float(f.get("tbr") or f.get("vbr") or 0)
            ext = (f.get("ext") or "mp4").lower()
            is_mp4_compat = ext == "mp4" or clean_codec(vcodec) in ("H.264", "AV1", "HEVC")
            has_audio = f.get("acodec") not in (None, "none")

            key = f"{h}_{'60' if fps >= 50 else '30'}"
            prev = video_by_key.get(key)
            if prev:
                # Prefer H.264/MP4 compatibility, then higher bitrate
                if prev["_compat"] and not is_mp4_compat:
                    continue
                if prev["_compat"] == is_mp4_compat and prev["_tbr"] >= tbr:
                    continue

            size = f.get("filesize") or f.get("filesize_approx") or 0
            if not size and duration and tbr:
                size = int((tbr * 1000 * duration) / 8)
            if not has_audio:
                size += best_audio_bytes

            video_by_key[key] = {
                "formatId": f.get("format_id"),
                "url": url,
                "height": h,
                "width": int(f.get("width") or 0),
                "bandwidth": int(tbr * 1000),
                "fps": int(round(fps)),
                "codec": clean_codec(vcodec),
                "tier": quality_tier(h),
                "label": resolution_label(h),
                "ext": "mp4",
                "protocol": "native",
                "hasVideo": True,
                "hasAudio": True,
                "sizeBytes": int(size),
                "_compat": is_mp4_compat,
                "_tbr": tbr,
            }

        formats = sorted(
            video_by_key.values(),
            key=lambda x: (x["height"], x["fps"], x["bandwidth"]),
            reverse=True,
        )
        for item in formats:
            item.pop("_compat", None)
            item.pop("_tbr", None)

        # Add clean Audio options (MP3 320k/192k/128k + M4A Original)
        for kbps in (320, 192, 128):
            formats.append({
                "formatId": f"mp3_{kbps}",
                "url": url,
                "height": 0,
                "bandwidth": kbps * 1000,
                "mp3Bitrate": kbps * 1000,
                "codec": "MP3",
                "tier": "Audio",
                "label": f"MP3 · {kbps}k",
                "ext": "mp3",
                "protocol": "native_mp3",
                "hasVideo": False,
                "hasAudio": True,
                "sizeBytes": int((kbps * 1000 * duration) / 8) if duration else 0,
            })

        if best_audio:
            formats.append({
                "formatId": best_audio.get("format_id") or "bestaudio",
                "url": url,
                "height": 0,
                "bandwidth": int((best_audio.get("abr") or 128) * 1000),
                "codec": "AAC" if best_audio.get("ext") == "m4a" else (best_audio.get("acodec") or "").upper(),
                "tier": "Original",
                "label": "M4A Original",
                "ext": "m4a",
                "protocol": "native_audio",
                "hasVideo": False,
                "hasAudio": True,
                "sizeBytes": int(best_audio_bytes),
            })

        # Subtitles (prefer human subtitles, fallback to automatic English)
        subtitles = []
        raw_subs = info.get("subtitles") or {}
        for lang, tracks in list(raw_subs.items())[:8]:
            vtt = next((t for t in tracks if t.get("ext") == "vtt" and t.get("url")), None)
            if vtt:
                subtitles.append({
                    "url": vtt["url"],
                    "label": vtt.get("name") or lang,
                    "lang": lang,
                })

        send_message({
            "type": "EXTRACT_RESULT",
            "reqId": req_id,
            "ok": True,
            "media": {
                "id": info.get("id") or "",
                "sourceUrl": info.get("webpage_url") or url,
                "title": info.get("title") or "Video",
                "thumbnail": info.get("thumbnail") or "",
                "duration": duration,
                "formats": formats,
                "subtitles": subtitles,
            },
        })
    except Exception as exc:
        send_message({"type": "EXTRACT_RESULT", "reqId": req_id, "ok": False, "error": str(exc)[:180]})


def parse_float(val, default=0.0):
    try:
        if val in (None, "", "NA", "None"):
            return default
        return float(str(val).replace("%", "").strip())
    except Exception:
        return default


def parse_int(val, default=0):
    try:
        if val in (None, "", "NA", "None"):
            return default
        return int(float(str(val).strip()))
    except Exception:
        return default


def handle_download(msg):
    job_id = msg.get("jobId")
    url = msg.get("url", "")
    filename = msg.get("filename") or "%(title).90s.%(ext)s"
    fmt = msg.get("format") or {}
    headers = msg.get("headers") or {}
    threads = max(2, min(16, int(msg.get("threads") or 8)))

    dl_dir = get_download_dir()
    staging_dir = get_staging_dir(job_id)
    base_name = os.path.splitext(os.path.basename(filename))[0]

    cmd = build_ytdlp_base_args(headers)
    cmd += [
        "--continue",
        "--part",
        "--no-simulate",
        "--no-quiet",
        "--progress",
        "--newline",
        "--progress-delta", "0.25",
        "--socket-timeout", "15",
        "--retries", "15",
        "--fragment-retries", "15",
        "--abort-on-unavailable-fragments",
        "--retry-sleep", "linear=1::2",
        "--retry-sleep", "fragment:exp=1:15",
        "--concurrent-fragments", str(threads),
        "--postprocessor-args", "Merger+ffmpeg:-movflags +faststart",
        "--progress-template",
        "DLOADER_PROG:%(progress.status)s|%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s",
        "--print", "after_move:DLOADER_FILE:%(filepath)s",
        "-P", f"temp:{staging_dir}",
        "-P", f"home:{dl_dir}",
        "-o", f"{base_name}.%(ext)s",
    ]

    protocol = fmt.get("protocol") or "native"
    fmt_id = fmt.get("formatId")
    height = int(fmt.get("height") or 0)

    # Use aria2c acceleration for direct / single-file HTTP streams when installed
    if shutil.which("aria2c") and protocol not in ("hls",):
        cmd += ["--downloader", "aria2c", "--external-downloader-args", f"aria2c:-x {min(16, threads * 2)} -s {min(16, threads * 2)} -k 1M"]

    if protocol in ("native_mp3", "mp3"):
        kbps = int((fmt.get("mp3Bitrate") or 192000) / 1000)
        q_map = {320: "0", 256: "1", 192: "2", 128: "5"}
        cmd += [
            "-f", "bestaudio/best",
            "-x", "--audio-format", "mp3",
            "--audio-quality", q_map.get(kbps, "2"),
            "--embed-thumbnail", "--add-metadata",
        ]
    elif protocol == "native_audio":
        cmd += ["-f", f"{fmt_id}/bestaudio[ext=m4a]/bestaudio" if fmt_id else "bestaudio[ext=m4a]/bestaudio"]
    elif protocol == "hls":
        # Direct HLS playlist URL with exact Referer/Origin headers -> native multi-fragment speed + FFmpeg remux!
        cmd += ["--merge-output-format", "mp4", "--remux-video", "mp4"]
    else:
        if fmt_id and not str(fmt_id).startswith("fmt_"):
            cmd += ["-f", f"{fmt_id}+bestaudio[ext=m4a]/{fmt_id}+bestaudio/{fmt_id}/best", "--merge-output-format", "mp4"]
        elif height > 0:
            cmd += ["-f", f"bestvideo[height<={height}]+bestaudio/best[height<={height}]/best", "--merge-output-format", "mp4"]
        else:
            cmd += ["-f", "bestvideo+bestaudio/best", "--merge-output-format", "mp4"]

    cmd.append(url)

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            start_new_session=True,
        )
        with PROCS_LOCK:
            ACTIVE_PROCS[job_id] = proc

        final_filepath = ""
        last_error = ""
        last_emit = 0.0
        last_bytes = 0
        last_total = 0

        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith("DLOADER_FILE:"):
                final_filepath = line[len("DLOADER_FILE:"):].strip()
                continue
            if line.startswith("DLOADER_PROG:"):
                parts = line[len("DLOADER_PROG:"):].split("|")
                if len(parts) >= 9:
                    st = parts[0]
                    pct = parse_float(parts[1], 0.0)
                    dl_b = parse_int(parts[2], 0)
                    tot_b = parse_int(parts[3], 0) or parse_int(parts[4], 0)
                    spd = parse_float(parts[5], 0.0)
                    eta = parse_int(parts[6], 0)
                    seg_done = parse_int(parts[7], 0)
                    seg_tot = parse_int(parts[8], 0)
                    if pct <= 0.0 and seg_tot > 0 and seg_done > 0:
                        pct = min(99.0, (seg_done / seg_tot) * 100.0)
                    elif pct <= 0.0 and tot_b > 0 and dl_b > 0:
                        pct = min(99.0, (dl_b / tot_b) * 100.0)
                    last_bytes = max(last_bytes, dl_b)
                    last_total = max(last_total, tot_b)

                    now = time.monotonic()
                    if st == "finished":
                        send_message({
                            "type": "DOWNLOAD_PROGRESS",
                            "jobId": job_id,
                            "status": "muxing",
                            "progress": 96,
                            "speedBps": 0,
                            "downloadedBytes": last_bytes,
                            "totalBytes": last_total,
                            "segmentsDone": seg_done,
                            "segmentsTotal": seg_tot,
                        })
                    elif now - last_emit >= 0.3:
                        last_emit = now
                        send_message({
                            "type": "DOWNLOAD_PROGRESS",
                            "jobId": job_id,
                            "status": "downloading",
                            "progress": min(95, int(round(pct))),
                            "speedBps": int(spd),
                            "eta": eta,
                            "downloadedBytes": dl_b,
                            "totalBytes": tot_b,
                            "segmentsDone": seg_done,
                            "segmentsTotal": seg_tot,
                        })
                continue

            if "ERROR:" in line:
                last_error = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?", "", line)[:180]
            elif "[Merger]" in line or "[ExtractAudio]" in line or "[VideoRemuxer]" in line:
                send_message({
                    "type": "DOWNLOAD_PROGRESS",
                    "jobId": job_id,
                    "status": "muxing",
                    "progress": 97,
                    "speedBps": 0,
                })

        rc = proc.wait()
        with PROCS_LOCK:
            was_removed = job_id not in ACTIVE_PROCS
            ACTIVE_PROCS.pop(job_id, None)

        if was_removed:
            return

        if rc == 0:
            size = os.path.getsize(final_filepath) if (final_filepath and os.path.isfile(final_filepath)) else (last_total or last_bytes)
            send_message({
                "type": "DOWNLOAD_COMPLETE",
                "jobId": job_id,
                "filePath": final_filepath,
                "filename": os.path.basename(final_filepath) if final_filepath else filename,
                "sizeBytes": size,
            })
        else:
            send_message({
                "type": "DOWNLOAD_ERROR",
                "jobId": job_id,
                "error": last_error or f"yt-dlp exited with code {rc}",
            })
    except Exception as exc:
        with PROCS_LOCK:
            ACTIVE_PROCS.pop(job_id, None)
        send_message({
            "type": "DOWNLOAD_ERROR",
            "jobId": job_id,
            "error": str(exc)[:180],
        })
    finally:
        cleanup_staging_dir(staging_dir)


def handle_cancel(msg):
    job_id = msg.get("jobId")
    with PROCS_LOCK:
        proc = ACTIVE_PROCS.pop(job_id, None)
    if proc and proc.poll() is None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:
            try:
                proc.terminate()
            except Exception:
                pass


def handle_open_path(msg):
    file_path = msg.get("filePath") or ""
    reveal = bool(msg.get("reveal"))
    target = os.path.dirname(file_path) if (reveal and file_path) else (file_path or get_download_dir())
    if not os.path.exists(target):
        target = get_download_dir()
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", "-R", file_path] if (reveal and os.path.exists(file_path)) else ["open", target])
        elif sys.platform.startswith("win"):
            if reveal and os.path.exists(file_path):
                subprocess.Popen(["explorer", "/select,", os.path.normpath(file_path)])
            else:
                os.startfile(target)
        else:
            subprocess.Popen(["xdg-open", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def main():
    while True:
        try:
            msg = read_message()
        except Exception:
            break
        if msg is None:
            break

        action = msg.get("action")
        if action == "PING":
            threading.Thread(target=handle_ping, args=(msg,), daemon=True).start()
        elif action == "EXTRACT":
            threading.Thread(target=handle_extract, args=(msg,), daemon=True).start()
        elif action == "DOWNLOAD":
            threading.Thread(target=handle_download, args=(msg,), daemon=True).start()
        elif action == "CANCEL":
            handle_cancel(msg)
        elif action == "OPEN_PATH":
            handle_open_path(msg)


if __name__ == "__main__":
    main()
