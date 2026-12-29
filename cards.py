"""Dish pictures: where a dish's photo is, for the chat and for the app.

A photo of ours is written "/assets/dishes/doro-wat.jpg" in the menu (tools/make_images.py makes the files). The
app shows the lighter .webp next to it; the chat gets the .jpg.

A photo the owner adds from their phone is written "/app/dish/<id>.jpg" ("<id>-s.jpg" is the small one for the
menu). It lives in the database, because the server's disk is emptied by every deploy, and is copied to a
temporary folder the first time it's shown. A link (https://) saved by an older version is used as is.
"""
from __future__ import annotations

import io
import logging
import re
import secrets
import tempfile
from pathlib import Path

from PIL import Image, ImageOps

from menu import Item, Menu

log = logging.getLogger(__name__)
PREFIX = "/assets/"
UPLOADED = re.compile(r"/app/dish/([0-9a-f]{16})(-s)?\.jpg")
MAX_PIXELS = 40_000_000   # the app sends 1280 px at most; a "photo" that unpacks to more than this is refused


def uploaded_id(photo: str) -> str:
    """The id of a photo added from a phone, or "" for any other photo."""
    m = UPLOADED.fullmatch(photo or "")
    return m[1] if m else ""


def new_photo_id() -> str:
    return secrets.token_hex(8)


def dish_jpegs(data: bytes) -> tuple[bytes, bytes]:
    """(full, tile) JPEGs of a phone photo: upright, small enough for mobile data, and without the place and
    phone details a camera writes into the file. Raises ValueError if it isn't a picture."""
    try:
        im = Image.open(io.BytesIO(data))
        if im.width * im.height > MAX_PIXELS:
            raise ValueError("too big")
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "P", "PA"):   # see-through parts become white, not black
            im = im.convert("RGBA")
            im = Image.alpha_composite(Image.new("RGBA", im.size, "white"), im)
        im = im.convert("RGB")
        out = []
        for pic, quality in ((ImageOps.contain(im, (1000, 1000)) if max(im.size) > 1000 else im, 84),
                             (ImageOps.fit(im, (400, 300)), 80)):
            buf = io.BytesIO()
            Image.frombytes("RGB", pic.size, pic.tobytes()).save(buf, "JPEG", quality=quality, optimize=True)
            out.append(buf.getvalue())
        return out[0], out[1]
    except Exception as e:  # noqa: BLE001 - Pillow raises many kinds for a broken file
        raise ValueError("That photo didn't work. Try another one.") from e


def local_photo(assets: Path, photo: str) -> Path | None:
    """The file behind an "/assets/..." photo, or None (a link, or no such file)."""
    if not photo or not photo.startswith(PREFIX):
        return None
    root = assets.resolve()
    path = (root / photo[len(PREFIX):]).resolve()
    return path if path.is_relative_to(root) and path.is_file() else None


def app_images(assets: Path, photo: str) -> tuple[str, str]:
    """(full, tile) addresses for the app."""
    if uploaded_id(photo):
        return photo, photo.replace(".jpg", "-s.jpg")
    path = local_photo(assets, photo)
    if not path:
        return ("", "") if (photo or "").startswith(PREFIX) else (photo or "", photo or "")
    folder = photo.rpartition("/")[0]
    full = f"{folder}/{path.stem}.webp" if path.with_suffix(".webp").exists() else photo
    tile = f"{folder}/s/{path.stem}.webp" if (path.parent / "s" / f"{path.stem}.webp").exists() else full
    return full, tile


class CardMaker:
    def __init__(self, assets: Path, fetch=None) -> None:
        self.assets = assets
        self.fetch = fetch   # photo id -> (full, tile) from the database
        self._dir: tempfile.TemporaryDirectory | None = None

    def uploaded_file(self, photo: str) -> Path | None:
        """The file of a photo added from a phone ("/app/dish/..."), read from the database once per start."""
        photo_id = uploaded_id(photo)
        if not photo_id or not self.fetch:
            return None
        if self._dir is None:
            self._dir = tempfile.TemporaryDirectory(prefix="dishes-")
        path = Path(self._dir.name) / photo.rpartition("/")[2]
        if not path.is_file():
            try:
                got = self.fetch(photo_id)
                if not got:
                    return None
                for name, data in ((f"{photo_id}.jpg", got[0]), (f"{photo_id}-s.jpg", got[1])):
                    part = path.with_name(f"{name}.{secrets.token_hex(4)}")
                    part.write_bytes(data)
                    part.replace(path.with_name(name))   # never half a picture, even if two ask at once
            except Exception as e:  # noqa: BLE001 - the dish is shown without its picture
                log.warning("dish photo %s could not be read (%s)", photo_id, type(e).__name__)
                return None
        return path

    def file_for(self, photo: str) -> Path | None:
        return self.uploaded_file(photo) or local_photo(self.assets, photo)

    def has_card(self, item: Item) -> bool:
        return bool(uploaded_id(item.photo) or local_photo(self.assets, item.photo))

    def card_for(self, menu: Menu, item: Item) -> str:
        """Path of the dish's photo to send in the chat; "" when we have no file for it."""
        path = self.file_for(item.photo)
        return str(path) if path else ""
