"""Dish pictures: where a dish's photo is, for the chat and for the app.

A photo of ours is written "/assets/dishes/doro-wat.jpg" in the menu (tools/make_images.py makes the files). The
app shows the lighter .webp next to it; the chat gets the .jpg. A photo the owner adds as an https:// link is used as is.
"""
from __future__ import annotations

from pathlib import Path

from menu import Item, Menu

PREFIX = "/assets/"


def local_photo(assets: Path, photo: str) -> Path | None:
    """The file behind an "/assets/..." photo, or None (a link, or no such file)."""
    if not photo or not photo.startswith(PREFIX):
        return None
    root = assets.resolve()
    path = (root / photo[len(PREFIX):]).resolve()
    return path if path.is_relative_to(root) and path.is_file() else None


def app_images(assets: Path, photo: str) -> tuple[str, str]:
    """(full, tile) addresses for the app."""
    path = local_photo(assets, photo)
    if not path:
        return ("", "") if (photo or "").startswith(PREFIX) else (photo or "", photo or "")
    folder = photo.rpartition("/")[0]
    full = f"{folder}/{path.stem}.webp" if path.with_suffix(".webp").exists() else photo
    tile = f"{folder}/s/{path.stem}.webp" if (path.parent / "s" / f"{path.stem}.webp").exists() else full
    return full, tile


class CardMaker:
    def __init__(self, assets: Path) -> None:
        self.assets = assets

    def card_for(self, menu: Menu, item: Item) -> str:
        """Path of the dish's photo to send in the chat; "" when we have no file for it."""
        path = local_photo(self.assets, item.photo)
        return str(path) if path else ""
