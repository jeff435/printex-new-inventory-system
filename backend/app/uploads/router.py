import io
import uuid
from pathlib import Path

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, File, Query, UploadFile
from PIL import Image, UnidentifiedImageError

from app.auth.models import User
from app.config import settings
from app.core.deps import require_catalog_manager
from app.core.exceptions import AppException, ValidationError
from app.core.storage import get_r2_client, public_url_for_key

router = APIRouter(prefix="/uploads", tags=["Uploads"])

# Local-disk store used when R2 isn't configured. Lives under backend/ so the
# docker bind mount keeps it on the host; served by app.main at /media.
MEDIA_DIR = Path(__file__).resolve().parents[2] / "media"

ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ("jpg", "JPEG"),
    "image/png": ("png", "PNG"),
    "image/webp": ("webp", "WEBP"),
}
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
ALLOWED_FOLDERS = {"products", "categories", "brands", "avatars", "services"}
MAX_DIMENSION = 2000


@router.post("/image")
async def upload_image(
    file: UploadFile = File(...),
    folder: str = Query("products", description="products | categories | brands"),
    _: User = Depends(require_catalog_manager),
):
    if folder not in ALLOWED_FOLDERS:
        raise ValidationError(
            f"folder must be one of: {', '.join(sorted(ALLOWED_FOLDERS))}"
        )

    if file.content_type not in ALLOWED_IMAGE_TYPES:
        raise ValidationError("Only JPEG, PNG or WEBP images are allowed")

    raw = await file.read()
    if not raw:
        raise ValidationError("Uploaded file is empty")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ValidationError("Image must be smaller than 5MB")

    try:
        probe = Image.open(io.BytesIO(raw))
        probe.verify()
        img = Image.open(io.BytesIO(raw))
        img.load()
    except (UnidentifiedImageError, OSError):
        raise ValidationError("File is not a valid image")

    ext, save_format = ALLOWED_IMAGE_TYPES[file.content_type]

    if max(img.size) > MAX_DIMENSION:
        img.thumbnail((MAX_DIMENSION, MAX_DIMENSION), Image.LANCZOS)
    if save_format == "JPEG" and img.mode in ("RGBA", "P", "LA"):
        img = img.convert("RGB")

    buffer = io.BytesIO()
    save_kwargs = {"optimize": True}
    if save_format in ("JPEG", "WEBP"):
        save_kwargs["quality"] = 88
    img.save(buffer, format=save_format, **save_kwargs)
    buffer.seek(0)

    key = f"{folder}/{uuid.uuid4()}.{ext}"

    # No cloud storage configured (the default for a fresh install): keep the
    # photo on this server's own disk and hand back a relative /media/ URL. The
    # frontend proxies /media/* to the backend, so the same URL works from the
    # laptop, a phone on the LAN, or behind a domain. Without this fallback,
    # "upload photo" always failed with a storage error until R2 was set up.
    if not (settings.R2_ACCOUNT_ID and settings.R2_ACCESS_KEY_ID and settings.R2_SECRET_ACCESS_KEY):
        target = MEDIA_DIR / key
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(buffer.getvalue())
        return {"url": f"/media/{key}", "key": key}

    try:
        client = get_r2_client()
        client.put_object(
            Bucket=settings.R2_BUCKET_NAME,
            Key=key,
            Body=buffer.getvalue(),
            ContentType=file.content_type,
            CacheControl="public, max-age=31536000, immutable",
        )
    except (BotoCoreError, ClientError) as exc:
        raise AppException(
            502, f"Failed to upload image to storage: {exc}", "UPLOAD_FAILED"
        )

    return {"url": public_url_for_key(key), "key": key}
