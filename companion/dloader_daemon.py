#!/usr/bin/env python3
"""
Dloader Localhost Companion Daemon (127.0.0.1:47921)
IDM-grade resumable download engine for Chrome, Brave, Edge, Firefox & Flatpak Firefox:
- Persistent job state (~/.cache/dloader/state.json) surviving browser & PC restarts
- Isolated per-job checkpoint staging (~/.cache/dloader/jobs/<job_id>) — zero .part clutter in ~/Downloads
- True Pause & Resume anytime (--continue) with automatic signed-URL refresh
- Network-drop detection ("waiting") + automatic background auto-resume when connectivity returns
- ffprobe zero-corruption container verification & +faststart repair before completion
"""

import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dloader_host import (
    build_ytdlp_base_args,
    clean_codec,
    cleanup_staging_dir,
    get_download_dir,
    get_staging_dir,
    get_state_file,
    get_tool_version,
    handle_open_path,
    has_internet,
    is_network_error,
    parse_float,
    parse_int,
    prune_old_staging_dirs,
    quality_tier,
    resolution_label,
    verify_media_integrity,
)

HOST = "127.0.0.1"
PORT = int(os.environ.get("DLOADER_PORT", "47921"))

JOBS = {}            # job_id -> public job dict
PAYLOADS = {}        # job_id -> original download request payload (for true resume)
PROCS = {}           # job_id -> subprocess.Popen
STAGING_DIRS = {}    # job_id -> persistent staging directory
PAUSED_IDS = set()   # job_ids intentionally paused by user
CANCELED_IDS = set() # job_ids explicitly canceled/deleted by user
STATE_LOCK = threading.Lock()
LAST_SAVE_TS = 0.0


def save_state_locked(force=False):
    global LAST_SAVE_TS
    now = time.time()
    if not force and (now - LAST_SAVE_TS) < 1.5:
        return
    LAST_SAVE_TS = now
    state_path = get_state_file()
    tmp_path = f"{state_path}.tmp"
    try:
        snapshot = {
            "jobs": JOBS,
            "payloads": PAYLOADS,
            "stagingDirs": STAGING_DIRS,
        }
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(snapshot, fh, ensure_ascii=False)
        os.replace(tmp_path, state_path)
    except Exception:
        pass


def load_persisted_state():
    state_path = get_state_file()
    if not os.path.isfile(state_path):
        return
    try:
        with open(state_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        raw_jobs = data.get("jobs") or {}
        raw_payloads = data.get("payloads") or {}
        raw_staging = data.get("stagingDirs") or {}
        with STATE_LOCK:
            for jid, job in raw_jobs.items():
                if not isinstance(job, dict):
                    continue
                st = job.get("status")
                # Any download interrupted by browser/OS restart restores safely as paused
                if st in ("downloading", "muxing"):
                    job["status"] = "paused"
                    job["speedBps"] = 0
                    job["eta"] = 0
                JOBS[jid] = job
                if jid in raw_payloads:
                    PAYLOADS[jid] = raw_payloads[jid]
                if jid in raw_staging:
                    STAGING_DIRS[jid] = raw_staging[jid]
            save_state_locked(force=True)
    except Exception:
        pass


def is_allowed_origin(origin):
    if not origin:
        return True
    low = origin.lower()
    return (
        low.startswith("moz-extension://")
        or low.startswith("chrome-extension://")
        or low.startswith("extension://")
        or low.startswith("safari-web-extension://")
    )


def extract_media(url, headers=None, proxy=None):
    cmd = build_ytdlp_base_args(headers, proxy=proxy) + ["--socket-timeout", "10", "-J", url]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=22)
    if res.returncode != 0 or not res.stdout.strip():
        err_lines = (res.stderr or "Extraction failed").strip().splitlines()
        return {"ok": False, "error": (err_lines[-1] if err_lines else "Extraction failed")[:200]}

    info = json.loads(res.stdout)
    raw_formats = info.get("formats") or []
    duration = info.get("duration") or 0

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

    return {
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
    }


def terminate_proc_gracefully(proc, timeout=3.0):
    if not proc or proc.poll() is not None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except Exception:
        try:
            proc.terminate()
        except Exception:
            pass
    try:
        proc.wait(timeout=timeout)
    except Exception:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def run_download_worker(payload):
    job_id = payload["jobId"]
    url = payload.get("url", "")
    filename = payload.get("filename") or "%(title).90s.%(ext)s"
    fmt = payload.get("format") or {}
    headers = payload.get("headers") or {}
    proxy = payload.get("proxy") or ""
    threads = max(2, min(16, int(payload.get("threads") or 8)))

    dl_dir = get_download_dir()
    with STATE_LOCK:
        staging_dir = STAGING_DIRS.get(job_id) or get_staging_dir(job_id)
        os.makedirs(staging_dir, exist_ok=True)
        STAGING_DIRS[job_id] = staging_dir
        prev_job = JOBS.get(job_id) or {}
        best_pct = int(prev_job.get("progress") or 0)
        last_bytes = int(prev_job.get("downloadedBytes") or 0)
        last_total = int(prev_job.get("totalBytes") or 0)
        PAUSED_IDS.discard(job_id)
        CANCELED_IDS.discard(job_id)
        save_state_locked(force=True)

    base_name = os.path.splitext(os.path.basename(filename))[0]

    cmd = build_ytdlp_base_args(headers, proxy=proxy)
    cmd += [
        "--continue",
        "--part",
        "--no-simulate",
        "--no-quiet",
        "--progress",
        "--newline",
        "--progress-delta", "0.25",
        "--socket-timeout", "8",
        "--retries", "2",
        "--fragment-retries", "4",
        "--abort-on-unavailable-fragments",
        "--retry-sleep", "linear=1::1",
        "--retry-sleep", "fragment:exp=1:4",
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
    is_dual_stream = False

    if shutil.which("aria2c") and protocol not in ("hls",):
        cmd += ["--downloader", "aria2c", "--external-downloader-args", f"aria2c:-x {min(16, threads * 2)} -s {min(16, threads * 2)} -k 1M -c true"]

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
        cmd += ["--merge-output-format", "mp4", "--remux-video", "mp4"]
    else:
        is_dual_stream = True
        if fmt_id and not str(fmt_id).startswith("fmt_"):
            cmd += ["-f", f"{fmt_id}+bestaudio[ext=m4a]/{fmt_id}+bestaudio/{fmt_id}/best", "--merge-output-format", "mp4"]
        elif height > 0:
            cmd += ["-f", f"bestvideo[height<={height}]+bestaudio/best[height<={height}]/best", "--merge-output-format", "mp4"]
        else:
            cmd += ["-f", "bestvideo+bestaudio/best", "--merge-output-format", "mp4"]

    cmd.append(url)

    should_cleanup_staging = False
    try:
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=env,
            start_new_session=True,
        )
        with STATE_LOCK:
            PROCS[job_id] = proc

        final_filepath = ""
        last_error = ""
        all_errors = []
        stream_index = 0

        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith("DLOADER_FILE:"):
                final_filepath = line[len("DLOADER_FILE:"):].strip()
                continue
            if line.startswith("[download] Destination:"):
                stream_index += 1
                continue
            if line.startswith("DLOADER_PROG:"):
                parts = line[len("DLOADER_PROG:"):].split("|")
                if len(parts) >= 9:
                    st = parts[0]
                    raw_pct = parse_float(parts[1], 0.0)
                    dl_b = parse_int(parts[2], 0)
                    tot_b = parse_int(parts[3], 0) or parse_int(parts[4], 0)
                    spd = parse_float(parts[5], 0.0)
                    eta = parse_int(parts[6], 0)
                    seg_done = parse_int(parts[7], 0)
                    seg_tot = parse_int(parts[8], 0)
                    if raw_pct <= 0.0 and seg_tot > 0 and seg_done > 0:
                        raw_pct = min(99.0, (seg_done / seg_tot) * 100.0)
                    elif raw_pct <= 0.0 and tot_b > 0 and dl_b > 0:
                        raw_pct = min(99.0, (dl_b / tot_b) * 100.0)
                    last_bytes = max(last_bytes, dl_b)
                    last_total = max(last_total, tot_b)

                    if is_dual_stream:
                        if stream_index <= 1:
                            mapped_pct = int(round(raw_pct * 0.85))
                        else:
                            mapped_pct = 85 + int(round(raw_pct * 0.10))
                    else:
                        mapped_pct = int(round(raw_pct * 0.95))

                    best_pct = max(best_pct, min(95, mapped_pct))

                    with STATE_LOCK:
                        if job_id in PAUSED_IDS or job_id in CANCELED_IDS:
                            continue
                        if job_id in JOBS:
                            if st == "finished":
                                next_status = "downloading" if (is_dual_stream and stream_index <= 1) else "muxing"
                                next_pct = max(best_pct, 85 if next_status == "downloading" else 96)
                                best_pct = next_pct
                                JOBS[job_id].update({
                                    "status": next_status,
                                    "progress": next_pct,
                                    "speedBps": 0,
                                    "downloadedBytes": dl_b or last_bytes,
                                    "totalBytes": tot_b or last_total,
                                    "segmentsDone": seg_done,
                                    "segmentsTotal": seg_tot,
                                    "error": "",
                                    "updatedAt": time.time(),
                                })
                                save_state_locked(force=True)
                            else:
                                JOBS[job_id].update({
                                    "status": "downloading",
                                    "progress": best_pct,
                                    "speedBps": int(spd),
                                    "eta": eta,
                                    "downloadedBytes": max(dl_b, last_bytes),
                                    "totalBytes": max(tot_b, last_total),
                                    "segmentsDone": seg_done,
                                    "segmentsTotal": seg_tot,
                                    "error": "",
                                    "updatedAt": time.time(),
                                })
                                save_state_locked(force=False)
                continue

            if "ERROR:" in line:
                cleaned = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?", "", line)[:200]
                last_error = cleaned
                all_errors.append(cleaned)
            elif "Retrying" in line or "Giving up" in line or "Connection" in line or "timed out" in line.lower():
                all_errors.append(line[:200])
            elif "[Merger]" in line or "[ExtractAudio]" in line or "[VideoRemuxer]" in line:
                best_pct = max(best_pct, 97)
                with STATE_LOCK:
                    if job_id in JOBS and job_id not in PAUSED_IDS and job_id not in CANCELED_IDS:
                        JOBS[job_id].update({"status": "muxing", "progress": best_pct, "speedBps": 0, "updatedAt": time.time()})
                        save_state_locked(force=True)

        rc = proc.wait()

        with STATE_LOCK:
            PROCS.pop(job_id, None)
            if job_id in CANCELED_IDS:
                CANCELED_IDS.discard(job_id)
                should_cleanup_staging = True
                return
            if job_id in PAUSED_IDS:
                # Keep staging_dir & exact progress intact for later resume!
                if job_id in JOBS:
                    JOBS[job_id].update({
                        "status": "paused",
                        "progress": best_pct,
                        "speedBps": 0,
                        "eta": 0,
                        "downloadedBytes": last_bytes,
                        "totalBytes": last_total,
                        "updatedAt": time.time(),
                    })
                    save_state_locked(force=True)
                return

        if rc == 0:
            ok_media, integrity_err = verify_media_integrity(final_filepath)
            if ok_media:
                size = os.path.getsize(final_filepath) if (final_filepath and os.path.isfile(final_filepath)) else (last_total or last_bytes)
                should_cleanup_staging = True
                with STATE_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id].update({
                            "status": "completed",
                            "progress": 100,
                            "speedBps": 0,
                            "eta": 0,
                            "filePath": final_filepath,
                            "filename": os.path.basename(final_filepath) if final_filepath else filename,
                            "sizeBytes": size,
                            "totalBytes": size,
                            "downloadedBytes": size,
                            "error": "",
                            "updatedAt": time.time(),
                        })
                    STAGING_DIRS.pop(job_id, None)
                    PAYLOADS.pop(job_id, None)
                    save_state_locked(force=True)
            else:
                # Keep staging intact so user can resume/retry without losing data
                with STATE_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id].update({
                            "status": "error",
                            "speedBps": 0,
                            "eta": 0,
                            "error": integrity_err,
                            "updatedAt": time.time(),
                        })
                    save_state_locked(force=True)
        else:
            joined_errs = " | ".join(all_errors[-5:]) or last_error
            is_local_url = any(h in (url or "") for h in ("127.0.0.1", "localhost", "::1"))
            host_online = has_internet(url) if is_local_url else has_internet("")

            if last_bytes == 0 and best_pct == 0 and host_online and not is_local_url:
                # Host IS online, but this specific domain failed at 0% (browser VPN extension, ISP block, TLS/cookie wall).
                # Hand off seamlessly to Browser Engine (runs inside Firefox/Chrome VPN!) instead of looping at 0%.
                should_cleanup_staging = True
                with STATE_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id].update({
                            "status": "fallback_browser",
                            "progress": 0,
                            "speedBps": 0,
                            "eta": 0,
                            "error": last_error or "Host unreachable — switching to Browser Engine",
                            "updatedAt": time.time(),
                        })
                    STAGING_DIRS.pop(job_id, None)
                    PAYLOADS.pop(job_id, None)
                    save_state_locked(force=True)
            elif is_network_error(joined_errs) or not host_online:
                # Genuine offline or mid-download drop: preserve checkpoint on disk & auto-resume when online!
                with STATE_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id].update({
                            "status": "waiting",
                            "progress": best_pct,
                            "speedBps": 0,
                            "eta": 0,
                            "downloadedBytes": last_bytes,
                            "totalBytes": last_total,
                            "error": "Waiting for internet…",
                            "updatedAt": time.time(),
                        })
                    save_state_locked(force=True)
            else:
                # Preserve staging dir on error so Retry resumes instead of restarting at 0%!
                with STATE_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id].update({
                            "status": "error",
                            "progress": best_pct,
                            "speedBps": 0,
                            "eta": 0,
                            "error": last_error or f"yt-dlp exited with code {rc}",
                            "updatedAt": time.time(),
                        })
                    save_state_locked(force=True)
    except Exception as exc:
        with STATE_LOCK:
            PROCS.pop(job_id, None)
            if job_id in JOBS and job_id not in CANCELED_IDS and job_id not in PAUSED_IDS:
                JOBS[job_id].update({
                    "status": "error",
                    "speedBps": 0,
                    "error": str(exc)[:200],
                    "updatedAt": time.time(),
                })
                save_state_locked(force=True)
    finally:
        if should_cleanup_staging:
            cleanup_staging_dir(staging_dir)


def network_auto_resume_loop():
    """Quietly monitors jobs in 'waiting' status and auto-resumes the moment connectivity returns."""
    while True:
        time.sleep(3.5)
        to_resume = []
        with STATE_LOCK:
            for jid, job in list(JOBS.items()):
                if job.get("status") == "waiting" and jid not in PROCS and jid in PAYLOADS:
                    to_resume.append((jid, PAYLOADS[jid]))

        for jid, payload in to_resume:
            if not has_internet(payload.get("url", "")):
                continue
            with STATE_LOCK:
                job = JOBS.get(jid)
                if not job or job.get("status") != "waiting" or jid in PROCS:
                    continue
                job.update({
                    "status": "downloading",
                    "error": "",
                    "updatedAt": time.time(),
                })
                save_state_locked(force=True)
            threading.Thread(target=run_download_worker, args=(payload,), daemon=True).start()


class DloaderHandler(BaseHTTPRequestHandler):
    def log_message(self, _fmt, *_args):
        return

    def _check_origin(self):
        origin = self.headers.get("Origin", "")
        if not is_allowed_origin(origin):
            self.send_response(403)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":false,"error":"Forbidden origin"}')
            return False
        return True

    def _send_json(self, code, data):
        origin = self.headers.get("Origin", "")
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if origin and is_allowed_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 8 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        if not self._check_origin():
            return
        self._send_json(200, {"ok": True})

    def do_GET(self):
        if not self._check_origin():
            return
        if self.path == "/api/ping":
            yt_dlp_ver = get_tool_version("yt-dlp", ["--version"])
            ffmpeg_ver = get_tool_version("ffmpeg", ["-version"])
            aria2_ver = get_tool_version("aria2c", ["--version"])
            self._send_json(200, {
                "ok": bool(yt_dlp_ver),
                "mode": "http",
                "ytDlp": yt_dlp_ver,
                "ffmpeg": bool(ffmpeg_ver),
                "aria2c": bool(aria2_ver),
                "downloadDir": get_download_dir(),
            })
            return

        if self.path == "/api/jobs":
            with STATE_LOCK:
                snapshot = {jid: dict(j) for jid, j in JOBS.items()}
            self._send_json(200, {"ok": True, "jobs": snapshot})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        if not self._check_origin():
            return
        try:
            body = self._read_json()
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON"})
            return

        if self.path == "/api/extract":
            url = body.get("url", "")
            if not url:
                self._send_json(400, {"ok": False, "error": "Missing URL"})
                return
            try:
                result = extract_media(url, body.get("headers"), proxy=body.get("proxy"))
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)[:200]})
            return

        if self.path == "/api/download":
            job_id = body.get("jobId")
            url = body.get("url")
            if not job_id or not url:
                self._send_json(400, {"ok": False, "error": "Missing jobId or url"})
                return
            with STATE_LOCK:
                if len(JOBS) > 40:
                    finished = [k for k, v in JOBS.items() if v.get("status") == "completed"]
                    for k in finished[:-15]:
                        JOBS.pop(k, None)
                        PAYLOADS.pop(k, None)
                PAYLOADS[job_id] = dict(body)
                JOBS[job_id] = {
                    "jobId": job_id,
                    "status": "downloading",
                    "progress": 0,
                    "speedBps": 0,
                    "eta": 0,
                    "downloadedBytes": 0,
                    "totalBytes": int((body.get("format") or {}).get("sizeBytes") or 0),
                    "segmentsDone": 0,
                    "segmentsTotal": 0,
                    "filename": body.get("filename") or "video.mp4",
                    "title": body.get("title") or body.get("filename") or "Video",
                    "host": body.get("host") or "",
                    "quality": (body.get("format") or {}).get("label") or "",
                    "ext": (body.get("format") or {}).get("ext") or "mp4",
                    "filePath": "",
                    "sizeBytes": 0,
                    "error": "",
                    "updatedAt": time.time(),
                }
                save_state_locked(force=True)
            threading.Thread(target=run_download_worker, args=(body,), daemon=True).start()
            self._send_json(200, {"ok": True, "jobId": job_id})
            return

        if self.path == "/api/pause":
            job_id = body.get("jobId")
            if not job_id:
                self._send_json(400, {"ok": False, "error": "Missing jobId"})
                return
            with STATE_LOCK:
                PAUSED_IDS.add(job_id)
                proc = PROCS.get(job_id)
                if job_id in JOBS:
                    JOBS[job_id].update({
                        "status": "paused",
                        "speedBps": 0,
                        "eta": 0,
                        "error": "",
                        "updatedAt": time.time(),
                    })
                    save_state_locked(force=True)
            if proc:
                terminate_proc_gracefully(proc, timeout=3.0)
            self._send_json(200, {"ok": True, "jobId": job_id})
            return

        if self.path == "/api/resume":
            job_id = body.get("jobId")
            if not job_id:
                self._send_json(400, {"ok": False, "error": "Missing jobId"})
                return
            with STATE_LOCK:
                payload = PAYLOADS.get(job_id)
                if not payload and body.get("url"):
                    payload = dict(body)
                    PAYLOADS[job_id] = payload
                if not payload:
                    self._send_json(404, {"ok": False, "error": "Job not found for resume"})
                    return
                if job_id in PROCS and PROCS[job_id].poll() is None:
                    self._send_json(200, {"ok": True, "jobId": job_id})
                    return
                PAUSED_IDS.discard(job_id)
                CANCELED_IDS.discard(job_id)
                if job_id in JOBS:
                    JOBS[job_id].update({
                        "status": "downloading",
                        "error": "",
                        "updatedAt": time.time(),
                    })
                else:
                    JOBS[job_id] = {
                        "jobId": job_id,
                        "status": "downloading",
                        "progress": int(body.get("progress") or 0),
                        "speedBps": 0,
                        "eta": 0,
                        "downloadedBytes": int(body.get("downloadedBytes") or 0),
                        "totalBytes": int(body.get("totalBytes") or 0),
                        "segmentsDone": 0,
                        "segmentsTotal": 0,
                        "filename": payload.get("filename") or "video.mp4",
                        "filePath": "",
                        "sizeBytes": 0,
                        "error": "",
                        "updatedAt": time.time(),
                    }
                save_state_locked(force=True)
            threading.Thread(target=run_download_worker, args=(payload,), daemon=True).start()
            self._send_json(200, {"ok": True, "jobId": job_id})
            return

        if self.path == "/api/cancel":
            job_id = body.get("jobId")
            with STATE_LOCK:
                CANCELED_IDS.add(job_id)
                PAUSED_IDS.discard(job_id)
                proc = PROCS.pop(job_id, None)
                JOBS.pop(job_id, None)
                PAYLOADS.pop(job_id, None)
                staging_dir = STAGING_DIRS.pop(job_id, None)
                save_state_locked(force=True)
            if proc:
                terminate_proc_gracefully(proc, timeout=2.0)
            if staging_dir:
                cleanup_staging_dir(staging_dir)
            self._send_json(200, {"ok": True})
            return

        if self.path == "/api/open":
            handle_open_path(body)
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})


def main():
    load_persisted_state()
    with STATE_LOCK:
        active_ids = list(JOBS.keys())
    prune_old_staging_dirs(active_ids=active_ids)
    threading.Thread(target=network_auto_resume_loop, daemon=True).start()
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer((HOST, PORT), DloaderHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
