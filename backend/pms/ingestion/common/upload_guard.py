"""Checks an uploaded file must pass before any parser touches it.

    data = await read_capped(file)       # size limit (PMS_MAX_UPLOAD_MB), streamed
    check_signature(".xlsx", data)       # real type matches the extension
    check_archive_safety(".xlsx", data)  # zip bombs, macros, path tricks
"""
from __future__ import annotations

import zipfile
from io import BytesIO

from pms import settings

CHUNK = 1024 * 1024  # 1 MiB

ZIP_TYPES = {".xlsx", ".docx"}
OLE_TYPES = {".xls", ".doc"}
TEXT_TYPES = {".csv", ".txt"}
OLE_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")

MAX_ZIP_ENTRIES = 5000
MAX_UNCOMPRESSED_BYTES = 300 * 1024 * 1024
MAX_COMPRESSION_RATIO = 200


class UploadRejected(Exception):
    """Raised for any reason an upload must be refused. status_code is HTTP."""

    def __init__(self, status_code: int, message: str, kind: str = "rejected"):
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.kind = kind


# ------------------------------------------------------------------ size cap
async def read_capped(upload, max_bytes: int | None = None) -> bytes:
    """Read an UploadFile in chunks and stop as soon as the cap is exceeded."""
    cap = max_bytes if max_bytes is not None else int(settings.MAX_UPLOAD_MB * 1024 * 1024)
    buf = bytearray()
    while True:
        chunk = await upload.read(CHUNK)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > cap:
            raise UploadRejected(
                413, f"File is larger than the {cap // (1024 * 1024)} MB limit.", "too_large")
    if not buf:
        raise UploadRejected(422, "The uploaded file is empty.", "empty")
    return bytes(buf)


# ------------------------------------------------------------ type checking
def check_signature(suffix: str, data: bytes) -> None:
    """The first bytes must match what the extension claims."""
    s = suffix.lower()
    if s in ZIP_TYPES:
        ok = data[:4] == b"PK\x03\x04"
    elif s == ".pdf":
        ok = data[:1024].lstrip().startswith(b"%PDF")
    elif s in OLE_TYPES:
        ok = data[:8] == OLE_MAGIC
    elif s in TEXT_TYPES:
        ok = b"\x00" not in data[:4096]
    else:
        ok = False
    if not ok:
        raise UploadRejected(
            415, f"The content of this file does not match its '{s}' extension.", "bad_signature")


def check_archive_safety(suffix: str, data: bytes) -> None:
    """xlsx/docx are zip files: refuse macros, zip bombs and path tricks."""
    if suffix.lower() not in ZIP_TYPES:
        return
    try:
        zf = zipfile.ZipFile(BytesIO(data))
        infos = zf.infolist()
    except zipfile.BadZipFile:
        raise UploadRejected(415, "The file is not a valid Office document (corrupt zip).", "bad_zip")

    if len(infos) > MAX_ZIP_ENTRIES:
        raise UploadRejected(422, "The document contains too many internal parts.", "zip_bomb")

    total = 0
    for info in infos:
        name = info.filename.replace("\\", "/")
        if name.startswith("/") or ".." in name.split("/"):
            raise UploadRejected(422, "The document contains an unsafe internal path.", "unsafe_path")
        if name.lower().endswith("vbaproject.bin"):
            raise UploadRejected(422, "Documents with macros are not accepted.", "macro")
        total += info.file_size
        if info.compress_size and info.file_size / max(info.compress_size, 1) > MAX_COMPRESSION_RATIO \
                and info.file_size > 10 * 1024 * 1024:
            raise UploadRejected(422, "The document looks like a decompression bomb.", "zip_bomb")
    if total > MAX_UNCOMPRESSED_BYTES:
        raise UploadRejected(422, "The document expands to an unreasonable size.", "zip_bomb")
