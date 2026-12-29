from pathlib import Path

from ai import rule_based
from menu import build_menu, load_menu_file, load_restaurant

ROOT = Path(__file__).resolve().parent.parent
RESTAURANT = load_restaurant(ROOT / "restaurant.json")
MENU = load_menu_file(RESTAURANT, ROOT / "menu_snapshot.json")


def test_the_menu_file():
    assert [c.name for c in MENU.categories] == ["Meat", "Platters", "Fasting", "Breakfast", "Snacks",
                                                 "Drinks", "Extra"]
    assert len(MENU.items) == 15
    from cards import local_photo
    assert all(local_photo(ROOT / "assets", i.photo) for i in MENU.items if i.category_id != "extra")
    assert [i.name for i in MENU.best_sellers] == ["Doro Wat", "Kitfo", "Beyaynetu"]


def test_money_and_totals():
    cart = {"meat-3": 2, "drinks-0": 1}
    assert MENU.subtotal(cart) == 144000
    assert MENU.total(cart, delivery=True) == 144000  # free delivery
    assert MENU.money(144000) == "ETB 1,440"
    assert MENU.money(8550) == "ETB 85.50"


def test_sizes_and_invalid_keys():
    assert MENU.resolve("platters-0:l") == ("Beyaynetu (For 2)", 70000, "platters")
    assert MENU.resolve("platters-0") is None  # needs a size
    assert MENU.resolve("meat-3:l") is None
    assert MENU.resolve("nope") is None


def test_unpublished_products_are_hidden():
    data = {"categories": [{"name": "Meat", "displayOrder": 0, "published": True, "photo": ""}],
            "products": [
                {"id": "a", "name": "On", "category": "Meat", "price": [100], "published": True, "displayOrder": 1},
                {"id": "b", "name": "Off", "category": "Meat", "price": [100], "published": False, "displayOrder": 0},
            ]}
    m = build_menu(RESTAURANT, data)
    assert [i.id for i in m.items] == ["a"]


def test_drink_suggestion_rules():
    assert MENU.should_offer_upsell({"meat-3": 1})
    assert MENU.should_offer_upsell({"platters-0:m": 1})
    assert not MENU.should_offer_upsell({"meat-3": 1, "drinks-0": 1})  # already has a drink
    assert not MENU.should_offer_upsell({"drinks-1": 1})
    assert [i.id for i in MENU.upsell_offers()] == ["drinks-0", "drinks-1"]


def test_rules_yes_and_note():
    it = rule_based("Yes please! And no butter", "upsell", MENU)
    assert it.upsell == "accept" and it.notes == "No butter"


def test_rules_named_drink():
    it = rule_based("spris juice please, and no butter", "upsell", MENU)
    assert [l.item_id for l in it.add_items] == ["drinks-0"]
    assert it.notes == "No butter"


def test_rules_no_thanks_is_not_a_note():
    it = rule_based("no thanks", "upsell", MENU)
    assert it.upsell == "decline" and it.notes == ""


def test_rules_amharic_yes_no():
    assert rule_based("አዎ", "upsell", MENU).upsell == "accept"
    assert rule_based("አይ", "upsell", MENU).upsell == "decline"


def test_rules_longest_name_wins():
    it = rule_based("2 kitfo and a kitfo and tibs", "idle", MENU)
    assert sorted((l.item_id, l.qty) for l in it.add_items) == [("meat-2", 2), ("platters-2", 1)]


def test_rules_address_and_phone():
    assert rule_based("Bole Road, near the mosque", "address", MENU).address == "Bole Road, near the mosque"
    assert rule_based("0917 22 66 55", "phone", MENU).phone == "0917226655"


def test_dish_photos_for_the_chat_and_the_app():
    from dataclasses import replace

    from cards import CardMaker, app_images, local_photo
    assets = ROOT / "assets"
    item = MENU.item("meat-3")
    assert CardMaker(assets).card_for(MENU, item).endswith("zilzil-tibs.jpg")       # the chat gets the jpg
    assert app_images(assets, item.photo) == ("/assets/dishes/zilzil-tibs.webp", "/assets/dishes/s/zilzil-tibs.webp")
    link = "https://example.com/new.jpg"      # a photo link the owner typed is used as it is
    assert CardMaker(assets).card_for(MENU, replace(item, photo=link)) == ""
    assert app_images(assets, link) == (link, link)
    # a file that isn't there, or a path that climbs out of the folder, is no photo
    assert app_images(assets, "/assets/dishes/gone.jpg") == ("", "")
    assert local_photo(assets, "/assets/../bot.py") is None


def test_every_photo_names_its_photographer():
    credits = (ROOT / "assets" / "PHOTO_CREDITS.md").read_text(encoding="utf-8")
    assert credits.count("https://www.flickr.com/") >= 16
