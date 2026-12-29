"""A dish's photo, added from the owner's phone: kept in the database, shown in the app and the chat."""
from __future__ import annotations

import base64
import io

import pytest
from PIL import Image

import cards
from tests.test_db_copy import dump, open_store, ready, remote  # noqa: F401 - `remote` is a fixture
from tests.test_ops import bot_of
from tests.test_staff import ADMIN, CUSTOMER, OWNER, Api, setup_team, team_harness


def photo(size=(1600, 1200), colour=(200, 60, 30), kind="JPEG", **kw) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB" if kind == "JPEG" else "RGBA", size, colour).save(buf, kind, **kw)
    return buf.getvalue()


def url(data: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(data).decode()


def rows(bot) -> set[str]:
    return {r["id"] for r in bot.store._q("SELECT id FROM dish_photos").fetchall()}


def test_a_phone_photo_is_made_small_upright_and_private():
    exif = Image.Exif()
    exif[0x0112] = 6                      # held sideways: the camera only notes it
    exif[0x010F] = "PhoneMaker"
    exif.get_ifd(0x8825)[1] = "N"         # where it was taken
    full, tile = cards.dish_jpegs(photo((2000, 1000), exif=exif))
    a, b = Image.open(io.BytesIO(full)), Image.open(io.BytesIO(tile))
    assert a.size == (500, 1000) and b.size == (400, 300)
    assert not a.getexif() and b"PhoneMaker" not in full and b"Exif" not in full + tile
    see_through = cards.dish_jpegs(photo((50, 50), (0, 0, 0, 0), "PNG"))[0]
    assert Image.open(io.BytesIO(see_through)).getpixel((5, 5)) == (255, 255, 255)
    for bad in (b"", b"\xff\xd8\xff not a picture", photo()[:900]):
        with pytest.raises(ValueError):
            cards.dish_jpegs(bad)


async def test_a_dish_added_with_a_photo_from_the_phone(tmp_path):
    async with team_harness(tmp_path) as h, Api(h) as api:
        await setup_team(h, api)
        bot = bot_of(h)
        cat = bot.source.menu.categories[0].id
        new = {"name": "Dulet", "price": 450, "category": cat, "photo": url(photo())}
        edits = await api.ok("/api/staff/menu-photo", OWNER, add=new)
        dish = next(i for i in edits["items"] if i["custom"])
        shown = next(i for i in (await api.c.get("/api/menu")).json()["items"] if i["id"] == dish["id"])
        assert dish["own_photo"] and dish["image"] == shown["thumb"] and shown["image"].startswith("/app/dish/")
        # anyone sees it, in two sizes, and phones keep it
        for src, size in ((shown["image"], (1000, 750)), (shown["thumb"], (400, 300))):
            r = await api.c.get(src)
            assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg" and "immutable" in r.headers["cache-control"]
            assert Image.open(io.BytesIO(r.content)).size == size
        assert (await api.c.get("/app/dish/0123456789abcdef.jpg")).status_code == 404
        assert (await api.c.get("/app/dish/..%2f..%2fbot.py")).status_code == 404
        # the chat's dish card sends the same picture, also after a restart with an empty disk
        bot.cards = cards.CardMaker(bot.cards.assets, bot.store.get_dish_photo)
        item = bot.menu.item(dish["id"])
        assert bot.cards.has_card(item)
        with open(bot.cards.card_for(bot.menu, item), "rb") as f:
            assert Image.open(f).size == (1000, 750)
        assert bot._photo_input(item.photo)[:3] == b"\xff\xd8\xff"
        # another photo replaces it, and the old one isn't kept
        await api.ok("/api/staff/menu-photo", OWNER, item=dish["id"], photo=url(photo(colour=(1, 2, 3))))
        now = bot.menu.item(dish["id"]).photo
        assert now != item.photo and rows(bot) == {cards.uploaded_id(now)}
        assert (await api.c.get(shown["image"])).status_code == 404
        # a new price leaves the photo alone; removing it, or the dish, clears it
        await api.ok("/api/staff/menu-edit", OWNER, item=dish["id"], price=500)
        assert bot.menu.item(dish["id"]).photo == now
        await api.ok("/api/staff/menu-photo", OWNER, item=dish["id"], photo="")
        assert bot.menu.item(dish["id"]).photo == "" and not rows(bot)
        await api.ok("/api/staff/menu-photo", OWNER, item=dish["id"], photo=url(photo()))
        assert len(rows(bot)) == 1
        await api.ok("/api/staff/menu-edit", OWNER, item=dish["id"], delete=True)
        assert not rows(bot)


async def test_a_usual_dish_gets_a_new_photo_and_can_go_back(tmp_path):
    async with team_harness(tmp_path) as h, Api(h) as api:
        await setup_team(h, api)
        bot = bot_of(h)
        usual = bot.menu.item("meat-3")
        await api.ok("/api/staff/menu-edit", OWNER, item="meat-3", price=999)
        edits = await api.ok("/api/staff/menu-photo", OWNER, item="meat-3", photo=url(photo()))
        mine = next(i for i in edits["items"] if i["id"] == "meat-3")
        assert mine["own_photo"] and mine["image"] != mine["usual_image"]
        assert cards.uploaded_id(bot.menu.item("meat-3").photo) and bot.menu.item("meat-3").price == 99900
        await api.ok("/api/staff/menu-photo", OWNER, item="meat-3", photo="")
        assert bot.menu.item("meat-3").photo == usual.photo and bot.menu.item("meat-3").price == 99900
        assert not rows(bot)


async def test_only_the_owner_and_only_real_photos(tmp_path):
    async with team_harness(tmp_path) as h, Api(h) as api:
        await setup_team(h, api)
        bot = bot_of(h)
        for who in (ADMIN, CUSTOMER):
            assert (await api.post("/api/staff/menu-photo", who, item="meat-3", photo=url(photo()))).status_code == 403
        pdf = "data:application/pdf;base64," + base64.b64encode(b"%PDF-1.4").decode()
        for bad in (pdf, url(b"\xff\xd8\xff nope"), "data:x", "http://x/y.jpg", "/app/dish/0123456789abcdef.jpg", "/etc/passwd"):
            r = await api.post("/api/staff/menu-photo", OWNER, item="meat-3", photo=bad)
            assert r.status_code == 400 and "photo didn't work" in r.json()["error"], bad
        # refused for another reason: the photo sent with it isn't left behind
        assert (await api.post("/api/staff/menu-photo", OWNER, item="no-such", photo=url(photo()))).status_code == 404
        assert (await api.post("/api/staff/menu-photo", OWNER, add={"name": "X", "price": "abc", "photo": url(photo())})).status_code == 400
        assert not rows(bot) and not bot.dish_photo_ids()


def test_dish_photos_stay_on_turso_and_out_of_the_copy(remote):  # noqa: F811
    store = open_store()
    store.save_dish_photo("ab" * 8, photo(), b"\xff\xd8\xfftile")
    ready(store)
    assert store.get_dish_photo("ab" * 8) == (photo(), b"\xff\xd8\xfftile")
    assert not store.conn.local.execute("SELECT name FROM sqlite_master WHERE name = 'dish_photos'").fetchall()
    assert store.refresh_copy() and dump(store.conn.local) == dump(remote)
    store.delete_dish_photos({"ab" * 8})
    assert store.get_dish_photo("ab" * 8) is None
    store.close()


async def test_an_added_dish_is_in_the_section_chosen_and_can_move(tmp_path):
    async with team_harness(tmp_path) as h, Api(h) as api:
        await setup_team(h, api)
        bot = bot_of(h)
        ids = [c.id for c in bot.source.menu.categories]
        for c in ids:
            await api.ok("/api/staff/menu-edit", OWNER, add={"name": f"New {c}", "price": 100, "category": c})
        shown = {i["name"]: i for i in (await api.c.get("/api/menu")).json()["items"]}
        assert [shown[f"New {c}"]["category"] for c in ids] == ids
        dish = shown[f"New {ids[0]}"]["id"]
        edits = await api.ok("/api/staff/menu-edit", OWNER, item=dish, category=ids[1])
        assert next(i for i in edits["items"] if i["id"] == dish)["category"] == ids[1]
        assert bot.menu.item(dish).category_id == ids[1] and bot.menu.item(dish).price == 10000
        assert (await api.post("/api/staff/menu-edit", OWNER, item=dish, category="nope")).status_code == 400
