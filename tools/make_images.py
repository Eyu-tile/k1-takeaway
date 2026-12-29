"""Pictures for the bot and the app. Needs only Pillow (already installed for the bot).

    python tools/make_images.py                          redraw the banner, the section covers and the bot's profile picture
    python tools/make_images.py photo.jpg "Doro Wat"     add a dish photo: prints the line to put in menu_snapshot.json

A dish photo is cropped to 4:3 and saved three ways in assets/dishes/: a .webp for the app, a small one in s/ for
the menu tiles, and a .jpg the bot sends in the chat.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
NAME = json.loads((ROOT / "restaurant.json").read_text(encoding="utf-8"))["name"]   # written under the logo
MAROON, DEEP, WHITE, AMBER = (133, 25, 40), (92, 15, 26), (255, 255, 255), (255, 224, 138)
COVERS = {   # menu section id (the name in small letters) -> what the cover says, and its photo
    "meat": ("Meat", "doro-wat"), "platters": ("Platters", "beyaynetu"), "fasting": ("Fasting", "shiro"),
    "breakfast": ("Breakfast", "firfir"), "snacks": ("Snacks", "sambusa"), "drinks": ("Drinks", "spris"),
    "best": ("Best sellers", "mahberawi"),
}


def font(size: int, weight: int = 800) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(str(ASSETS / "fonts" / "Urbanist.ttf"), size)
    f.set_variation_by_axes([weight])
    return f


def brand(name: str, width: int) -> Image.Image:
    im = Image.open(ASSETS / "brand" / f"{name}.png").convert("RGBA")
    return im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)


def angled(size: tuple[int, int], photo: Image.Image | None, at: float) -> Image.Image:
    """The brand's K cut: maroon on the left, a deep maroon edge, the photo (or deep maroon) on the right."""
    w, h = size
    k = 2   # drawn twice as big, then shrunk, so the edges are smooth
    img = Image.new("RGB", (w * k, h * k), DEEP)
    x = at * w
    if photo:
        p = ImageOps.fit(photo, (round(w - x * .72) * k, h * k), Image.LANCZOS)
        img.paste(p, (w * k - p.width, 0))
    d = ImageDraw.Draw(img)
    for off, colour in ((h * .08, DEEP), (0, MAROON)):
        pts = [(0, 0), (x + off, 0), (x + off - h * .3, h * .49), (x + off + h * .16, h), (0, h)]
        d.polygon([(a * k, b * k) for a, b in pts], fill=colour)
    return img.resize(size, Image.LANCZOS)


def photo_of(name: str) -> Image.Image:
    return Image.open(ASSETS / "dishes" / f"{name}.jpg").convert("RGB")


def covers() -> None:
    (ASSETS / "covers").mkdir(exist_ok=True)
    for cid, (title, dish) in COVERS.items():
        img = angled((1200, 630), photo_of(dish), .56)
        mark = brand("mark-white", 84)
        img.paste(mark, (64, 60), mark)
        d = ImageDraw.Draw(img)
        size = 104
        while d.textlength(title, font=font(size)) > 470:
            size -= 4
        d.text((62, 566), title, font=font(size), fill=WHITE, anchor="ls")
        img.save(ASSETS / "covers" / f"{cid}.jpg", quality=88, optimize=True)


def banner() -> None:
    img = angled((1280, 720), photo_of("doro-wat"), .6)
    mark = brand("mark-white", 260)
    img.paste(mark, (130, 150), mark)
    ImageDraw.Draw(img).text((260, 500), NAME, font=font(72), fill=WHITE, anchor="mm")
    img.save(ASSETS / "banner.jpg", quality=90, optimize=True)
    pic = Image.new("RGB", (640, 640), MAROON)
    mark = brand("mark-white", 330)
    pic.paste(mark, ((640 - mark.width) // 2, (640 - mark.height) // 2), mark)
    pic.save(ASSETS / "botfather_userpic.jpg", quality=92)
    wide = angled((640, 360), photo_of("beyaynetu"), .56)
    mark = brand("mark-white", 130)
    wide.paste(mark, (70, 70), mark)
    ImageDraw.Draw(wide).text((135, 250), NAME, font=font(38), fill=WHITE, anchor="mm")
    wide.save(ASSETS / "botfather_description.jpg", quality=90)


def add_photo(src: str, name: str) -> None:
    key = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    if not key:
        raise SystemExit("Give the dish a name in English letters, e.g. \"Doro Wat\".")
    im = ImageOps.fit(ImageOps.exif_transpose(Image.open(src)).convert("RGB"), (800, 600), Image.LANCZOS)
    folder = ASSETS / "dishes"
    (folder / "s").mkdir(parents=True, exist_ok=True)
    im.save(folder / f"{key}.jpg", quality=88, optimize=True)
    im.save(folder / f"{key}.webp", "WEBP", quality=82, method=6)
    im.resize((400, 300), Image.LANCZOS).save(folder / "s" / f"{key}.webp", "WEBP", quality=78, method=6)
    print(f'Saved. In menu_snapshot.json, give the dish:  "photo": "/assets/dishes/{key}.jpg"')


if __name__ == "__main__":
    if len(sys.argv) == 3:
        add_photo(sys.argv[1], sys.argv[2])
    elif len(sys.argv) == 1:
        covers()
        banner()
        print("Banner, covers and profile pictures drawn.")
    else:
        raise SystemExit(__doc__)
