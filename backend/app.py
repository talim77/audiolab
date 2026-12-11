"""
AudioLab / VocalCut Studio - Free Cloud AI Backend (Demucs HTDemucs)
Can be hosted for FREE on:
- Hugging Face Spaces (CPU Basic: 16GB RAM)
- Google Colab (Free T4 GPU: 16GB VRAM)
- Local Python Server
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
from fastapi import FastAPI, UploadFile, File, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import torch

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("audiolab.api")

app = FastAPI(title="Demucs Vocal Separation Cloud API", version="1.0.0")

DEFAULT_ALLOWED_ORIGINS = [
    "https://talim77.github.io",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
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
)

TEMP_DIR = Path("./temp_audio").resolve()
TEMP_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"}
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_MB", "50")) * 1024 * 1024
PROCESS_TIMEOUT_SECONDS = int(os.environ.get("DEMUCS_TIMEOUT_SEC", "300"))
RATE_LIMIT_MAX_REQUESTS = int(os.environ.get("RATE_LIMIT_PER_MIN", "6"))
RATE_LIMIT_WINDOW_SECONDS = 60
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


def _check_rate_limit(client_ip: str) -> None:
    now = time.monotonic()
    bucket = _rate_buckets[client_ip]
    while bucket and (now - bucket[0]) > RATE_LIMIT_WINDOW_SECONDS:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT_MAX_REQUESTS:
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


@app.get("/")
@app.get("/api/health")
def health_check():
    has_gpu = torch.cuda.is_available()
    device_name = torch.cuda.get_device_name(0) if has_gpu else "CPU (16GB RAM)"
    return {
        "status": "online",
        "service": "VocalCut Demucs AI Server",
        "gpu_available": has_gpu,
        "device": device_name,
        "model": "htdemucs",
    }


@app.post("/api/separate")
async def separate_audio(request: Request, file: UploadFile = File(...)):
    """
    Separates vocals and background music from an uploaded audio file using Meta HTDemucs.
    Returns base64 encoded audio strings for direct in-browser decoding.
    """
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


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 7860))
    print(f"Starting Demucs AI Server on port {port}...")
    uvicorn.run(app, host="0.0.0.0", port=port)
