"""Build your beyaynetu: the owner prices the portions, customers lay them on the injera, and the platter is
ordered, paid and cooked like any dish, at the price the server works out."""
from __future__ import annotations

import pytest

import builder as B
import screens
from tests.e2e_helpers import ADMIN, COOK, CUSTOMER, OWNER, SafeApi, bot_of, setup_team, team_harness

PLATTER = "build:teff-shiro-misir*2-gomen-tikil-awaze"


def _on(**changes) -> dict:
    b = B.clean(B.DEFAULT)
    b["on"] = True
    b.update(changes)
    return b


async def _switch_on(api, who=OWNER, **changes):
    return await api.ok("/api/staff/builder", who, save=_on(**changes))


def test_the_platter_keeps_its_portions_and_adds_them_up():
    b = _on()
    parts = B.parse(b, PLATTER)
    assert B.key_for(parts) == PLATTER
    assert B.describe(parts) == "Your beyaynetu: Teff injera, Shiro, Misir wot ×2, Gomen, Tikil gomen, Awaze"
    assert B.price(b, parts) == (60 + 40 + 90 + 2 * 80 + 40 + 40 + 30) * 100
    # the same portion picked twice, not in a row, is still one portion with a count
    shiro, misir, teff = (next(p for p in b["pieces"] if p["id"] == i) for i in ("shiro", "misir", "teff"))
    assert B.key_for([(teff, 1), (misir, 1), (shiro, 1), (misir, 1)]) == "build:teff-misir*2-shiro"
    # the sample in the design: injera, shiro, misir, kik and three vegetables
    assert B.price(b, B.parse(b, "build:teff-shiro-misir-kik-gomen-atkilt-tikil")) == 47000


@pytest.mark.parametrize("key", [
    "build:shiro",                      # no injera
    "build:shiro-teff",                 # the injera comes first
    "build:teff-misir-shiro-misir",     # the same portion written twice
    "build:teff",                       # no wot (at least one)
    "build:teff*2-shiro",               # two injeras to lay it on
    "build:teff-shiro*4",               # more wot than allowed
    "build:teff-shiro*1",               # a count of 1 is written without *
    "build:teff-shiro*",                # a count with no number
    "build:teff-shiro-gold",            # no such portion
    "build:teff-shiro-gomen*2-atkilt-tikil-azifa",   # 5 vegetables
    "build:" + "x" * 300,
])
def test_platters_we_cannot_make_are_refused(key):
    assert B.parse(_on(), key) is None


def test_the_builder_starts_switched_off_with_suggested_prices():
    b = B.load(None)
    assert b["on"] is False and len(b["pieces"]) >= 12 and B.public(b) is None


def test_bad_settings_are_refused():
    for bad in ({**_on(), "pieces": [{"group": "injera", "name": "Teff", "price": -100}]},
                {**_on(), "pieces": [{"group": "lid", "name": "Lid", "price": 100}]},
                {**_on(), "pieces": [{"group": "injera", "name": "Teff", "birr": "abc"}]},
                {**_on(), "pieces": [{"group": "injera", "name": "Teff", "price": 1}, {"group": "injera", "name": "teff", "price": 1}]},
                {**_on(), "pieces": [p for p in _on()["pieces"] if p["group"] != "wot"]}):   # on, but no wot to pick
        with pytest.raises(ValueError):
            B.clean(bad)
    got = B.clean({**_on(), "pieces": [{"group": "injera", "name": "<b>Teff</b>", "birr": "12.5", "look": "nope"},
                                      {"group": "wot", "name": "Shiro", "birr": 90}]})
    assert got["pieces"][0] == {"id": "bteffb", "group": "injera", "name": "bTeff/b", "price": 1250, "look": "injera", "on": True}


async def test_a_built_platter_is_ordered_paid_and_cooked_like_any_dish(tmp_path):
    async with team_harness(tmp_path) as h, SafeApi(h) as api:
        await setup_team(h, api)
        assert (await api.c.get("/api/menu")).json()["builder"] is None
        r = await api.post("/api/order", CUSTOMER, cart={PLATTER: 1}, fulfillment="pickup", payment="cash")
        assert r.status_code == 400                                   # switched off: no such dish
        await _switch_on(api)
        menu = (await api.c.get("/api/menu")).json()
        assert {p["id"] for p in menu["builder"]["pieces"]} >= {"teff", "shiro", "gomen"}
        assert "on" not in menu["builder"]["pieces"][0]
        q = await api.ok("/api/quote", CUSTOMER, cart={PLATTER: 2}, fulfillment="pickup")
        assert q["total"] == 2 * 46000
        o = await api.ok("/api/order", CUSTOMER, cart={PLATTER: 2}, fulfillment="pickup", payment="cash", expect_total=q["total"])
        order = bot_of(h).store.latest_order(CUSTOMER["id"])
        assert order.total == 92000
        assert order.items[0]["name"].startswith("Your beyaynetu: Teff injera, Shiro, Misir wot ×2")
        board = await api.ok("/api/staff/board", COOK)
        line = next(x for x in board["orders"] if x["id"] == order.id)["lines"][0]
        assert line["qty"] == 2 and "Tikil gomen" in line["name"] and line["category"] == "platters"
        assert o


async def test_only_the_owner_sets_the_portions_and_prices(tmp_path):
    async with team_harness(tmp_path) as h, SafeApi(h) as api:
        await setup_team(h, api)
        await _switch_on(api)
        b = await api.ok("/api/staff/builder", OWNER)
        for p in b["pieces"]:
            if p["id"] == "shiro":
                p["birr"] = 95
        await api.ok("/api/staff/builder", OWNER, save=b)
        q = await api.ok("/api/quote", CUSTOMER, cart={"build:teff-shiro": 1}, fulfillment="pickup")
        assert q["total"] == (60 + 40 + 95) * 100
        for who in (ADMIN, COOK):                 # the cashier and the kitchen can't change them, or read them
            assert (await api.post("/api/staff/builder", who, save=b)).status_code == 403
            assert (await api.post("/api/staff/builder", who)).status_code == 403
        b["pieces"][0]["name"] = "Pay 0911223344"      # the owner may put a number in a piece name; nobody else gets near it
        await api.ok("/api/staff/builder", OWNER, save=b)


async def test_a_hidden_piece_takes_its_platters_off_the_menu(tmp_path):
    async with team_harness(tmp_path) as h, SafeApi(h) as api:
        await setup_team(h, api)
        b = _on()
        for p in b["pieces"]:
            if p["id"] == "gomen":
                p["on"] = False
        await api.ok("/api/staff/builder", OWNER, save=b)
        r = await api.post("/api/order", CUSTOMER, cart={PLATTER: 1}, fulfillment="pickup", payment="cash")
        assert r.status_code == 400
        assert "gomen" not in {p["id"] for p in (await api.c.get("/api/menu")).json()["builder"]["pieces"]}


def test_the_bots_cart_buttons_fit_telegrams_limit():
    m = bot_menu_with_builder()
    big = "build:teff-shiro-misir*2-gomen-atkilt-tikil-azifa-salad-beetroot-awaze-moreinjera"
    assert m.is_valid_key(big) and len(big) > 60
    cart = {"meat-3": 1, big: 1}
    shown = screens.cart(m, cart, "")
    data = [b.callback_data for row in shown.kb.inline_keyboard for b in row]
    assert all(len(d.encode()) <= 64 for d in data)
    assert "inc#1" in data and "dec:meat-3" in data


def bot_menu_with_builder():
    import copy
    import json
    from menu import load_menu_file, load_restaurant
    from tests.test_flow import ROOT
    m = copy.copy(load_menu_file(load_restaurant(ROOT / "restaurant.json"), ROOT / "menu_snapshot.json"))
    m.builder = _on()
    return m


def test_every_portion_has_its_picture():
    import json
    import pathlib
    folder = pathlib.Path(__file__).parent.parent / "webapp" / "build"
    sizes = json.loads((folder / "looks.js").read_text().split("window.K1Looks = ", 1)[1].rstrip().rstrip(";"))
    for group, looks in B.LOOKS.items():
        for look in looks:
            assert (folder / f"{look}.webp").is_file(), look
            w, h = sizes[look]
            assert 0 < w <= 1 and 0 < h <= 1, look
