"""
AudioLab / VocalCut Studio - Cloud AI & Social Video Downloader Backend
Features:
- Meta HTDemucs AI Vocal & Instrumental Separation
- Instagram & YouTube Video Preview Metadata & Download (via yt-dlp + FFmpeg)
Can be hosted on:
- Local Python Server (default: http://localhost:7860)
- Hugging Face Spaces / Docker
- Google Colab
"""

import os
import re
import time
import shutil
import uuid
import base64
import logging
import subprocess
from collections import defaultdict, deque
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import urlparse

from fastapi import FastAPI, UploadFile, File, HTTPException, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, FileResponse, Response
from pydantic import BaseModel
from starlette.background import BackgroundTask

try:
    import torch
except ImportError:
    torch = None

try:
    import yt_dlp
except ImportError:
    yt_dlp = None

try:
    import httpx
except ImportError:
    httpx = None

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("audiolab.api")

app = FastAPI(title="VocalCut Studio Cloud API", version="1.1.0")

DEFAULT_ALLOWED_ORIGINS = [
    "https://talim77.github.io",
    "http://localhost",
    "http://127.0.0.1",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
]
raw_origins = os.environ.get("ALLOWED_ORIGINS", "")
ALLOWED_ORIGINS = [
    o.strip() for o in raw_origins.split(",") if o.strip()
] if raw_origins.strip() else DEFAULT_ALLOWED_ORIGINS

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["Content-Disposition"],
)

TEMP_DIR = Path("./temp_audio").resolve()
TEMP_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"}
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_MB", "50")) * 1024 * 1024
PROCESS_TIMEOUT_SECONDS = int(os.environ.get("DEMUCS_TIMEOUT_SEC", "300"))
VIDEO_DOWNLOAD_TIMEOUT_SECONDS = int(os.environ.get("VIDEO_DOWNLOAD_TIMEOUT_SEC", "240"))
RATE_LIMIT_MAX_REQUESTS = int(os.environ.get("RATE_LIMIT_PER_MIN", "6"))
VIDEO_RATE_LIMIT_MAX_REQUESTS = int(os.environ.get("VIDEO_RATE_LIMIT_PER_MIN", "20"))
RATE_LIMIT_WINDOW_SECONDS = 60
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_video_rate_buckets: dict[str, deque[float]] = defaultdict(deque)

ALLOWED_VIDEO_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "instagram.com",
    "www.instagram.com",
}

ALLOWED_THUMB_HOST_SUFFIXES = (
    ".ytimg.com",
    ".ggpht.com",
    ".cdninstagram.com",
    ".fbcdn.net",
    ".googleusercontent.com",
)


class VideoInfoRequest(BaseModel):
    url: str


class VideoDownloadRequest(BaseModel):
    url: str
    mode: Literal["video", "audio"] = "video"
    height: Optional[int] = None
    audio_format: Literal["mp3", "m4a"] = "mp3"
    bitrate: Optional[int] = 192


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


def _check_rate_limit(client_ip: str, buckets=None, limit: int = RATE_LIMIT_MAX_REQUESTS) -> None:
    target_buckets = buckets if buckets is not None else _rate_buckets
    now = time.monotonic()
    bucket = target_buckets[client_ip]
    while bucket and (now - bucket[0]) > RATE_LIMIT_WINDOW_SECONDS:
        bucket.popleft()
    if len(bucket) >= limit:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please wait before retrying.")
    bucket.append(now)


def _safe_audio_extension(filename: str | None) -> str:
    raw_name = Path(filename or "audio.mp3").name
    ext = Path(raw_name).suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{2,5}", ext) or ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format. Allowed: mp3, wav, flac, ogg, m4a, aac.",
        )
    return ext


def _validate_social_video_url(raw_url: str) -> tuple[str, Literal["youtube", "instagram"]]:
    url = (raw_url or "").strip()
    if not url or len(url) > 2048:
        raise HTTPException(status_code=400, detail="Please provide a valid YouTube or Instagram URL.")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="Only http/https URLs are allowed.")
    host = (parsed.hostname or "").lower().strip(".")
    if host not in ALLOWED_VIDEO_HOSTS:
        raise HTTPException(
            status_code=400,
            detail="Only YouTube (youtube.com, youtu.be) and Instagram (instagram.com) links are supported.",
        )
    platform: Literal["youtube", "instagram"] = (
        "youtube" if ("youtube" in host or host == "youtu.be") else "instagram"
    )
    return url, platform


def _detect_content_type(url: str, platform: str) -> str:
    lower = url.lower()
    if platform == "youtube":
        return "short" if "/shorts/" in lower else "video"
    if "/reel/" in lower or "/reels/" in lower:
        return "reel"
    if "/tv/" in lower:
        return "video"
    return "post"


def _safe_download_filename(title: str, ext: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", title or "vocalcut_media")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    if not cleaned:
        cleaned = "vocalcut_media"
    # Keep filename compact and ASCII-safe for HTTP Content-Disposition
    ascii_safe = cleaned.encode("ascii", "ignore").decode("ascii").strip(" ._")
    if not ascii_safe:
        ascii_safe = "vocalcut_media"
    return f"{ascii_safe[:80]}.{ext.lstrip('.')}"


def _cleanup_dir(path: Path) -> None:
    shutil.rmtree(path, ignore_errors=True)


def _has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


@app.get("/")
@app.get("/api/health")
def health_check():
    has_gpu = bool(torch is not None and torch.cuda.is_available())
    device_name = (
        torch.cuda.get_device_name(0)
        if has_gpu and torch is not None
        else ("CPU (16GB RAM)" if torch is not None else "PyTorch not installed")
    )
    return {
        "status": "online",
        "service": "VocalCut Studio Server",
        "gpu_available": has_gpu,
        "device": device_name,
        "model": "htdemucs" if torch is not None else None,
        "demucs_available": torch is not None,
        "yt_dlp_available": yt_dlp is not None,
        "ffmpeg_available": _has_ffmpeg(),
    }


@app.post("/api/separate")
async def separate_audio(request: Request, file: UploadFile = File(...)):
    """
    Separates vocals and background music from an uploaded audio file using Meta HTDemucs.
    Returns base64 encoded audio strings for direct in-browser decoding.
    """
    if torch is None:
        raise HTTPException(
            status_code=503,
            detail="PyTorch/Demucs is not installed on this server instance.",
        )

    client_ip = request.client.host if request.client else "unknown"
    _check_rate_limit(client_ip)

    file_ext = _safe_audio_extension(file.filename)
    job_id = str(uuid.uuid4())
    job_dir = (TEMP_DIR / job_id).resolve()
    if job_dir.parent != TEMP_DIR:
        raise HTTPException(status_code=400, detail="Invalid job directory.")
    job_dir.mkdir(parents=True, exist_ok=True)

    input_file_path = job_dir / f"input{file_ext}"

    try:
        total_bytes = 0
        with open(input_file_path, "wb") as buffer:
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds maximum allowed size ({MAX_UPLOAD_BYTES // (1024 * 1024)} MB).",
                    )
                buffer.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

        out_dir = job_dir / "out"
        out_dir.mkdir(parents=True, exist_ok=True)

        # Run Meta Demucs CLI with strict timeout
        device_arg = "cuda" if torch.cuda.is_available() else "cpu"
        cmd = [
            "python", "-m", "demucs.separate",
            "-n", "htdemucs",
            "--two-stems=vocals",
            "-d", device_arg,
            "-o", str(out_dir),
            str(input_file_path),
        ]

        logger.info("[%s] Running Demucs separation on %s (%d bytes)", job_id, device_arg, total_bytes)
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=PROCESS_TIMEOUT_SECONDS,
        )

        if result.returncode != 0:
            logger.error("[%s] Demucs error: %s", job_id, result.stderr[-500:])
            raise HTTPException(status_code=500, detail="Audio separation failed during processing.")

        input_basename = input_file_path.stem
        model_out_dir = out_dir / "htdemucs" / input_basename

        vocals_file = model_out_dir / "vocals.wav"
        instrumental_file = model_out_dir / "no_vocals.wav"

        if not vocals_file.exists() or not instrumental_file.exists():
            raise HTTPException(status_code=500, detail="Separated audio stems could not be generated.")

        with open(vocals_file, "rb") as f:
            vocals_b64 = base64.b64encode(f.read()).decode("utf-8")

        with open(instrumental_file, "rb") as f:
            inst_b64 = base64.b64encode(f.read()).decode("utf-8")

        return JSONResponse({
            "status": "success",
            "job_id": job_id,
            "format": "wav",
            "vocals_base64": f"data:audio/wav;base64,{vocals_b64}",
            "instrumental_base64": f"data:audio/wav;base64,{inst_b64}",
        })

    except HTTPException:
        raise
    except subprocess.TimeoutExpired:
        logger.warning("[%s] Demucs process timed out after %ss", job_id, PROCESS_TIMEOUT_SECONDS)
        raise HTTPException(status_code=504, detail="Audio processing timed out. Try a shorter track.")
    except Exception:
        logger.exception("[%s] Unexpected separation failure", job_id)
        raise HTTPException(status_code=500, detail="Internal server error during audio separation.")
    finally:
        await file.close()
        shutil.rmtree(job_dir, ignore_errors=True)


@app.post("/api/video/info")
def get_video_info(request: Request, payload: VideoInfoRequest):
    """
    Extracts metadata, preview info, and available video/audio quality options
    for a YouTube or Instagram link using yt-dlp (no download).
    """
    if yt_dlp is None:
        raise HTTPException(
            status_code=503,
            detail="yt-dlp is not installed on this server. Run: pip install yt-dlp",
        )

    client_ip = request.client.host if request.client else "unknown"
    _check_rate_limit(client_ip, _video_rate_buckets, VIDEO_RATE_LIMIT_MAX_REQUESTS)

    url, platform = _validate_social_video_url(payload.url)
    content_type = _detect_content_type(url, platform)

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "extract_flat": False,
        "socket_timeout": 20,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc)
        logger.warning("yt-dlp info error for %s: %s", url, msg[:250])
        if "private" in msg.lower() or "login" in msg.lower():
            raise HTTPException(
                status_code=403,
                detail="This video is private or requires login. Only public YouTube & Instagram links are supported.",
            )
        raise HTTPException(
            status_code=400,
            detail="Could not fetch video info. Make sure the link is valid and publicly accessible.",
        )
    except Exception:
        logger.exception("Unexpected error extracting video info for %s", url)
        raise HTTPException(status_code=500, detail="Failed to extract video metadata.")

    if not info:
        raise HTTPException(status_code=404, detail="No video metadata found for this link.")

    # If a carousel/post returned entries, grab the first video entry
    if info.get("entries"):
        entries = [e for e in info["entries"] if e]
        if entries:
            info = entries[0]

    duration = info.get("duration") or 0
    formats = info.get("formats") or []
    ffmpeg_ok = _has_ffmpeg()

    # Estimate best audio bitrate/size for combining video-only streams
    best_audio_bytes = 0
    best_audio_tbr = 128.0
    for f in formats:
        if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none"):
            abr = float(f.get("abr") or f.get("tbr") or 0)
            size = int(f.get("filesize") or f.get("filesize_approx") or 0)
            if abr > best_audio_tbr:
                best_audio_tbr = abr
            if size > best_audio_bytes:
                best_audio_bytes = size
    if not best_audio_bytes and duration:
        best_audio_bytes = int((best_audio_tbr * 1000 / 8) * duration)

    # Deduplicate video qualities by height
    height_map: dict[int, dict] = {}
    progressive_preview_url: Optional[str] = None

    for f in formats:
        vcodec = f.get("vcodec")
        acodec = f.get("acodec")
        height = f.get("height")
        if not vcodec or vcodec == "none" or not height:
            continue

        has_audio = bool(acodec and acodec != "none")
        # Prefer progressive mp4 as instant browser preview stream (especially for Instagram)
        if has_audio and f.get("ext") == "mp4" and f.get("url"):
            if not progressive_preview_url or (height <= 720):
                progressive_preview_url = f.get("url")

        # Without ffmpeg, only list muxed progressive formats
        if not ffmpeg_ok and not has_audio:
            continue

        est_size = int(f.get("filesize") or f.get("filesize_approx") or 0)
        if not est_size and duration and f.get("tbr"):
            est_size = int((float(f["tbr"]) * 1000 / 8) * duration)
        if not has_audio and est_size:
            est_size += best_audio_bytes

        label = f"{height}p HD" if height >= 720 else f"{height}p"
        existing = height_map.get(height)
        is_mp4 = f.get("ext") == "mp4"
        score = (1 if is_mp4 else 0, 1 if has_audio else 0, float(f.get("tbr") or 0))
        if not existing or score > existing["_score"]:
            height_map[height] = {
                "height": int(height),
                "label": label,
                "ext": "mp4",
                "filesize_bytes": est_size or None,
                "has_audio": has_audio,
                "_score": score,
            }

    video_formats = sorted(height_map.values(), key=lambda x: x["height"], reverse=True)
    # Keep top standard tiers (max 4 to keep UI clean)
    preferred_heights = [1080, 720, 480, 360]
    selected_videos = [v for v in video_formats if v["height"] in preferred_heights]
    if len(selected_videos) < 2:
        selected_videos = video_formats[:4]
    else:
        selected_videos = selected_videos[:4]

    if not selected_videos:
        selected_videos = [
            {
                "height": 720,
                "label": "Best Quality",
                "ext": "mp4",
                "filesize_bytes": None,
                "has_audio": True,
            }
        ]
    else:
        for v in selected_videos:
            v.pop("_score", None)

    def _est_audio_size(kbps: int) -> Optional[int]:
        if not duration:
            return None
        return int((kbps * 1000 / 8) * duration)

    audio_formats = []
    if ffmpeg_ok:
        audio_formats = [
            {"bitrate": 320, "label": "320 kbps", "ext": "mp3", "filesize_bytes": _est_audio_size(320)},
            {"bitrate": 256, "label": "256 kbps", "ext": "m4a", "filesize_bytes": _est_audio_size(256)},
            {"bitrate": 192, "label": "192 kbps", "ext": "mp3", "filesize_bytes": _est_audio_size(192)},
            {"bitrate": 128, "label": "128 kbps", "ext": "m4a", "filesize_bytes": _est_audio_size(128)},
        ]
    else:
        audio_formats = [
            {"bitrate": 128, "label": "Best Audio", "ext": "m4a", "filesize_bytes": best_audio_bytes or _est_audio_size(128)},
        ]

    # Normalize upload_date (YYYYMMDD -> YYYY-MM-DD)
    upload_date = info.get("upload_date")
    if isinstance(upload_date, str) and len(upload_date) == 8 and upload_date.isdigit():
        upload_date = f"{upload_date[:4]}-{upload_date[4:6]}-{upload_date[6:]}"

    return {
        "platform": platform,
        "content_type": content_type,
        "id": info.get("id") or "",
        "url": url,
        "title": info.get("title") or f"{platform.title()} Video",
        "uploader": info.get("uploader") or info.get("channel") or info.get("uploader_id") or "",
        "thumbnail": info.get("thumbnail") or "",
        "duration": duration,
        "view_count": info.get("view_count"),
        "upload_date": upload_date,
        "preview_url": progressive_preview_url,
        "ffmpeg_available": ffmpeg_ok,
        "video_formats": selected_videos,
        "audio_formats": audio_formats,
    }


@app.post("/api/video/download")
def download_video(request: Request, payload: VideoDownloadRequest):
    """
    Downloads a YouTube or Instagram video (MP4) or audio track (MP3/M4A) via yt-dlp
    and streams it back as a downloadable attachment. Temp files are removed automatically.
    """
    if yt_dlp is None:
        raise HTTPException(
            status_code=503,
            detail="yt-dlp is not installed on this server. Run: pip install yt-dlp",
        )

    client_ip = request.client.host if request.client else "unknown"
    _check_rate_limit(client_ip, _video_rate_buckets, 10)

    url, _platform = _validate_social_video_url(payload.url)
    ffmpeg_ok = _has_ffmpeg()

    job_id = str(uuid.uuid4())
    job_dir = (TEMP_DIR / f"vid_{job_id}").resolve()
    if job_dir.parent != TEMP_DIR:
        raise HTTPException(status_code=400, detail="Invalid job directory.")
    job_dir.mkdir(parents=True, exist_ok=True)

    output_template = str(job_dir / "media.%(ext)s")

    ydl_opts: dict = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "outtmpl": output_template,
        "socket_timeout": 30,
        "retries": 2,
    }

    if payload.mode == "audio":
        target_ext = payload.audio_format if ffmpeg_ok else "m4a"
        target_bitrate = str(payload.bitrate if payload.bitrate in (128, 192, 256, 320) else 192)
        ydl_opts["format"] = "bestaudio/best"
        if ffmpeg_ok:
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": target_ext,
                    "preferredquality": target_bitrate,
                }
            ]
    else:
        target_height = int(payload.height) if payload.height and 144 <= payload.height <= 4320 else None
        if ffmpeg_ok:
            if target_height:
                ydl_opts["format"] = (
                    f"bestvideo[ext=mp4][height<={target_height}]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={target_height}]+bestaudio/"
                    f"best[ext=mp4][height<={target_height}]/best[height<={target_height}]/best"
                )
            else:
                ydl_opts["format"] = (
                    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best"
                )
            ydl_opts["merge_output_format"] = "mp4"
        else:
            if target_height:
                ydl_opts["format"] = (
                    f"best[ext=mp4][height<={target_height}]/best[height<={target_height}]/best"
                )
            else:
                ydl_opts["format"] = "best[ext=mp4]/best"

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            if info and info.get("entries"):
                entries = [e for e in info["entries"] if e]
                if entries:
                    info = entries[0]

        downloaded_files = [p for p in job_dir.iterdir() if p.is_file() and not p.name.endswith(".part")]
        if not downloaded_files:
            raise HTTPException(status_code=500, detail="Download finished but no output file was created.")

        output_file = max(downloaded_files, key=lambda p: p.stat().st_size)
        ext = output_file.suffix.lstrip(".").lower() or ("mp3" if payload.mode == "audio" else "mp4")
        title = (info or {}).get("title") or "vocalcut_media"
        filename = _safe_download_filename(title, ext)

        media_type_map = {
            "mp4": "video/mp4",
            "webm": "video/webm",
            "mkv": "video/x-matroska",
            "mp3": "audio/mpeg",
            "m4a": "audio/mp4",
            "ogg": "audio/ogg",
            "wav": "audio/wav",
        }
        media_type = media_type_map.get(ext, "application/octet-stream")

        return FileResponse(
            path=str(output_file),
            media_type=media_type,
            filename=filename,
            background=BackgroundTask(_cleanup_dir, job_dir),
        )
    except HTTPException:
        _cleanup_dir(job_dir)
        raise
    except yt_dlp.utils.DownloadError as exc:
        _cleanup_dir(job_dir)
        logger.warning("yt-dlp download error for %s: %s", url, str(exc)[:250])
        raise HTTPException(
            status_code=400,
            detail="Failed to download media. Please check that the link is public and try again.",
        )
    except Exception:
        _cleanup_dir(job_dir)
        logger.exception("Unexpected download failure for %s", url)
        raise HTTPException(status_code=500, detail="Internal error while downloading video.")


@app.get("/api/video/thumbnail")
async def proxy_thumbnail(url: str = Query(..., max_length=2048)):
    """
    Safely proxies remote YouTube/Instagram thumbnails to avoid cross-origin / hotlink blocks.
    Strictly allowlists official CDN host suffixes to prevent SSRF.
    """
    if httpx is None:
        raise HTTPException(status_code=503, detail="httpx is not installed on this server.")

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not any(host.endswith(suffix) for suffix in ALLOWED_THUMB_HOST_SUFFIXES):
        raise HTTPException(status_code=400, detail="Thumbnail host is not allowed.")

    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
            resp = await client.get(
                url,
                headers={"User-Agent": "Mozilla/5.0"},
            )
            if resp.status_code != 200:
                raise HTTPException(status_code=502, detail="Could not load thumbnail.")
            content_type = resp.headers.get("content-type", "image/jpeg")
            if not content_type.startswith("image/"):
                raise HTTPException(status_code=400, detail="Remote resource is not an image.")
            return Response(
                content=resp.content,
                media_type=content_type,
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Thumbnail fetch failed.")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 7860))
    print(f"Starting VocalCut Studio Server on port {port}...")
    uvicorn.run(app, host="0.0.0.0", port=port)
