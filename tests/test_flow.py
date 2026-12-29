"""End-to-end: drive the real handlers with fake Telegram updates, check what the bot sends.

Uses the K1 Takeaway menu snapshot (no network) and the rule-based parser (AI off), so the tests
are deterministic and free.
"""
from __future__ import annotations

import asyncio
import itertools
import json
import os
import time
from dataclasses import replace
from pathlib import Path

from telegram import Update

from bot import build_app
from config import load_config
from tests.fake_telegram import FakeTelegram

ROOT = Path(__file__).resolve().parent.parent
CUSTOMER = {"id": 1001, "is_bot": False, "first_name": "Abel", "last_name": "T", "username": "abel"}
STAFF = {"id": 2002, "is_bot": False, "first_name": "Hana"}
STAFF_CHAT = -100500
# Set TEST_DATABASE_URL to a Turso (libsql://, http://) or Postgres (postgresql://) address
# to run these flows against that database instead of a SQLite file.
TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL", "")
TABLES = ("sessions", "orders", "support_links", "staff", "invites", "settings", "rider_locations", "applications",
          "cash_handovers", "payments", "replica_sync")
# most flows test other things than the anti-fake-order rules, which have their own tests
EASY_RULES = {"limits": {"verify_cash": False, "max_open": 20}}


def fresh_test_database() -> str:
    if TEST_DATABASE_URL.startswith(("libsql://", "http")):
        from turso import Turso
        Turso(TEST_DATABASE_URL, os.getenv("TEST_DATABASE_TOKEN", "")).execute_many(
            [(f"DROP TABLE IF EXISTS {t}", ()) for t in TABLES])
    elif TEST_DATABASE_URL:
        import psycopg
        with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as c:
            c.execute("DROP TABLE IF EXISTS " + ", ".join(TABLES))
    return TEST_DATABASE_URL


class Harness:
    def __init__(self, tmp_path, transfer: bool = False, rules: dict | None = EASY_RULES, **overrides):
        self.fake = FakeTelegram()
        restaurant = json.loads((ROOT / "restaurant.json").read_text(encoding="utf-8"))
        restaurant["payments"]["transfer_accounts"] = []  # tests use their own accounts
        if transfer:
            restaurant["payments"]["transfer_accounts"] = [
                {"name": "telebirr", "account": "0917000000", "holder": "K1 Takeaway"},
                {"name": "CBE", "account": "", "holder": ""},  # no account yet -> hidden
            ]
        rpath = tmp_path / "restaurant.json"
        rpath.write_text(json.dumps(restaurant), encoding="utf-8")
        cfg = replace(
            load_config(),
            bot_token="123:TEST",
            kitchen_chat_id=STAFF_CHAT,
            support_chat_id=STAFF_CHAT,
            payment_provider_token="",
            demo_payments=False,
            restaurant_path=rpath,
            menu_snapshot_path=ROOT / "menu_snapshot.json",
            db_path=tmp_path / "test.db",
            review_delay_seconds=0,
            ai_enabled=False,
            telegram_api_base="",
            database_url=fresh_test_database(),
            database_token=os.getenv("TEST_DATABASE_TOKEN", ""),
            webhook_url="",
            owner_ids=(STAFF["id"],),  # the staff group's buttons only work for the team
            background_messages=False,
        )
        self.cfg = replace(cfg, **overrides)
        self.app = build_app(self.cfg, request=self.fake, sync_menu=False)
        self.ids = itertools.count(1)
        self.bot = self.app.bot_data["restaurant_bot"]
        if rules:
            self.bot.save_rules(rules)

    async def __aenter__(self):
        await self.app.initialize()
        await self.app.start()
        return self

    async def __aexit__(self, *exc):
        await self.app.stop()
        await self.app.shutdown()
        await asyncio.to_thread(self.bot.store.close, 5)   # like the real shutdown

    async def _process(self, data: dict) -> None:
        await self.app.process_update(Update.de_json(data, self.app.bot))

    def _chat(self, chat_id: int) -> dict:
        if chat_id > 0:
            return {"id": chat_id, "type": "private", "first_name": "Abel"}
        return {"id": chat_id, "type": "supergroup", "title": "Staff"}

    def _msg(self, chat_id: int, user: dict, **content) -> dict:
        n = next(self.ids)
        return n, {"message_id": n, "date": int(time.time()), "chat": self._chat(chat_id), "from": user, **content}

    async def say(self, text: str, user=CUSTOMER, chat_id: int | None = None, reply_to: int | None = None):
        chat_id = chat_id or user["id"]
        n, msg = self._msg(chat_id, user, text=text)
        if text.startswith("/"):
            msg["entities"] = [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]
        if reply_to:
            orig = self.fake.messages[(chat_id, reply_to)]
            msg["reply_to_message"] = self.fake._message(chat_id, reply_to, orig.text, None)
        await self._process({"update_id": n, "message": msg})

    async def send(self, user=CUSTOMER, **content):
        n, msg = self._msg(user["id"], user, **content)
        await self._process({"update_id": n, "message": msg})

    async def press(self, label: str, chat_id: int | None = None, user=CUSTOMER) -> None:
        chat_id = chat_id or user["id"]
        sent, data = self.fake.find_button(chat_id, label)
        n = next(self.ids)
        await self._process({"update_id": n, "callback_query": {
            "id": str(n), "from": user, "chat_instance": "ci", "data": data,
            "message": self.fake._message(chat_id, sent.message_id, sent.text, sent.markup, sent.photo)}})

    def last(self, chat_id: int = CUSTOMER["id"]):
        return self.fake.last(chat_id)

    def all_text(self, chat_id: int = CUSTOMER["id"]) -> str:
        return "\n".join(self.fake.texts(chat_id))

    def labels(self, chat_id: int = CUSTOMER["id"]) -> list[str]:
        return [b[0] for b in self.last(chat_id).buttons()]


async def wait_for(h: Harness, text: str) -> None:
    for _ in range(60):
        if text in h.last().text:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"never saw {text!r}; last was {h.last().text!r}")


async def test_full_delivery_flow_with_drink_and_note(tmp_path):
    async with Harness(tmp_path) as h:
        # Welcome: banner photo, brand and buttons
        await h.say("Hi")
        welcome = h.last()
        assert welcome.method == "sendPhoto" and welcome.photo
        assert "K1 Takeaway" in welcome.text and "Ethiopian food, freshly made" in welcome.text
        assert "Delivery and pickup" in welcome.text
        labels = h.labels()
        assert labels[:4] == ["🍽 Order now", "⭐ Best sellers", "📦 Track order", "💬 Talk to us"]

        # The menu sections, in a grid
        await h.press("Order now")
        labels = " ".join(h.labels())
        for cat in ("🥩 Meat · 4", "🍽 Platters · 3", "🥬 Fasting · 1", "🥤 Drinks · 2"):
            assert cat in labels

        # A section shows its cover photo and every dish with its price
        await h.press("Meat")
        assert h.last().photo
        assert h.last().params["media"]["media"].startswith("attach://")  # the designed cover, uploaded
        assert "Kitfo · ETB 660" in " ".join(h.labels())

        # Pick a dish: photo, price, quantity
        await h.press("Zilzil Tibs")
        assert "💰 ETB 590" in h.last().text and h.last().photo
        assert h.last().params["media"]["media"].startswith("attach://")  # our own photo, uploaded
        await h.press("➕")
        assert "Add to cart · ETB 1,180" in " ".join(h.labels())
        await h.press("Add to cart")
        cart = h.last()
        assert "2 × Zilzil Tibs — ETB 1,180" in cart.text
        assert not cart.photo  # cart is text: the photo message was replaced

        # Checkout -> drink suggestion; the customer types instead of tapping
        await h.press("Place order")
        assert "Something to drink with that?" in h.last().text
        assert "Spris Juice · ETB 260" in " ".join(h.labels())
        await h.say("spris juice please, and no butter")
        assert "Spris Juice added" in h.all_text()

        # Delivery (free) -> address -> phone (reply keyboard with contact button)
        assert "How would you like it?" in h.last().text
        assert "🛵 Delivery · Free" in h.labels()
        await h.press("Delivery")
        assert "Where should we deliver?" in h.last().text
        await h.say("Bole Road, near the mosque, blue gate")
        assert "What number can the rider call?" in h.last().text
        assert h.last().markup["keyboard"][0][0]["request_contact"] is True
        await h.send(contact={"phone_number": "251917000111", "first_name": "Abel", "user_id": CUSTOMER["id"]})
        assert "+251917000111 saved" in h.all_text()

        summary = h.last()
        assert "Order summary" in summary.text
        assert "Spris Juice — ETB 260" in summary.text
        assert "Delivery — Free" in summary.text
        assert "Total — ETB 1,440" in summary.text
        assert "No butter" in summary.text and "Bole Road, near the mosque" in summary.text
        labels = h.labels()
        assert "💵 Cash on delivery" in labels
        assert not any("Card" in x for x in labels)  # no card provider configured
        assert not any("telebirr" in x for x in labels)  # no account numbers filled in

        await h.press("Cash on delivery")
        assert "Order <b>#K1-201</b> placed! Please pay ETB 1,440 on delivery" in h.all_text()

        # Kitchen card: note in red, phone, cash to collect
        card = h.last(STAFF_CHAT)
        assert "Order #K1-201" in card.text
        assert "🔴🔴 <b>NO BUTTER</b> 🔴🔴" in card.text
        assert "2 × Zilzil Tibs" in card.text and "1 × Spris Juice" in card.text
        assert "CASH — collect ETB 1,440" in card.text and "+251917000111" in card.text
        assert [b[0] for b in card.buttons()][:3] == ["✅ 15 min", "✅ 25 min", "✅ 40 min"]

        # Kitchen accepts -> customer told the time; updates flow automatically
        await h.press("25 min", chat_id=STAFF_CHAT, user=STAFF)
        assert "Ready in about <b>25 min</b>" in h.last().text
        assert "COOKING" in h.last(STAFF_CHAT).text
        await h.press("Mark ready", chat_id=STAFF_CHAT, user=STAFF)
        assert "Your order is ready" in h.last().text
        await h.press("Out for delivery", chat_id=STAFF_CHAT, user=STAFF)
        assert "rider is on the way" in h.last().text
        await h.press("Track order")
        assert "🟢 On the way" in h.last().text
        # once it's out, the group card has no Delivered button: whoever brings it finishes it (here, with no
        # riders on the team, the owner does it from the staff app)
        assert not any("Delivered" in x for x, _ in h.last(STAFF_CHAT).buttons())
        o = h.bot.store.latest_order(CUSTOMER["id"])
        await h.bot.change_order(o.id, "done", {"id": STAFF["id"], "role": "owner", "name": "Hana"})
        assert "Delivered. Enjoy your meal" in h.all_text()

        # Rating request (delay 0 in tests) -> 5 stars -> social links; staff see it
        await wait_for(h, "Hope you enjoyed it")
        h.bot.menu.restaurant.links["instagram"] = "https://instagram.com/example"
        await h.press("5⭐")
        thanks = h.last()
        assert "Thank you! ❤️" in thanks.text
        assert any(url.startswith("https://") for _, url in thanks.buttons())
        assert "⭐⭐⭐⭐⭐ Abel T rated order #K1-201" in h.all_text(STAFF_CHAT)

        # Next order remembers the address and phone
        await h.say("1 buna")
        await h.press("Place order")
        await h.press("Delivery")
        await h.press("Same as last time")
        assert "Bole Road, near the mosque" in h.last().text and "+251917000111" in h.last().text


async def test_low_rating_routes_to_team(tmp_path):
    async with Harness(tmp_path) as h:
        await h.say("1 ful")
        await h.press("Place order")
        await h.press("No thanks")
        await h.press("Pickup")
        await h.press("Cash at pickup")
        await h.press("15 min", chat_id=STAFF_CHAT, user=STAFF)
        await h.press("Mark ready", chat_id=STAFF_CHAT, user=STAFF)
        await h.press("Picked up", chat_id=STAFF_CHAT, user=STAFF)
        await wait_for(h, "Hope you enjoyed it")
        sent, data = h.fake.find_button(CUSTOMER["id"], "2⭐")
        await h.press("2⭐")
        assert "sorry it wasn't great" in h.last().text
        assert "please follow up" in h.all_text(STAFF_CHAT)
        await h._process({"update_id": 990, "callback_query": {  # an old rating button tapped again
            "id": "again", "from": CUSTOMER, "chat_instance": "ci", "data": data.replace(":2", ":5"),
            "message": h.fake._message(CUSTOMER["id"], sent.message_id, sent.text, None)}})
        assert h.all_text(STAFF_CHAT).count("rated order") == 1
        await h.press("Talk to our team")
        assert "Connecting you to the K1 Takeaway team" in h.last().text


async def test_telebirr_transfer_with_receipt(tmp_path):
    async with Harness(tmp_path, transfer=True) as h:
        await h.say("2 kitfos")
        assert "2 × Kitfo — ETB 1,320" in h.last().text
        await h.press("Place order")
        await h.press("No thanks")
        await h.press("Pickup")
        labels = h.labels()
        assert "📱 telebirr" in labels and not any("CBE" in x for x in labels)
        await h.press("telebirr")
        assert "Send <b>ETB 1,320</b> to:\n<code>0917000000</code>" in h.last().text

        await h.say("done")  # text instead of a screenshot
        assert "screenshot" in h.last().text

        await h.send(photo=[{"file_id": "rcpt", "file_unique_id": "rcpt", "width": 10, "height": 10}])
        assert "Receipt received! Order <b>#K1-201</b>" in h.all_text()
        card = h.last(STAFF_CHAT)
        assert "telebirr — ETB 1,320 · ⚠️ CHECK RECEIPT BELOW" in card.text
        copies = [s for s in h.fake.log if s.method == "copyMessage" and s.chat_id == STAFF_CHAT]
        assert copies and copies[-1].params["reply_parameters"]["message_id"] == card.message_id

        await h.press("15 min", chat_id=STAFF_CHAT, user=STAFF)
        assert "Payment confirmed ✅" in h.last().text
        assert "✅ verified" in h.last(STAFF_CHAT).text


async def test_dish_sizes_and_best_sellers(tmp_path):
    async with Harness(tmp_path) as h:
        await h.say("/start")
        await h.press("Best sellers")
        assert "Doro Wat" in " ".join(h.labels())
        await h.press("← Menu")
        await h.press("Platters")
        assert "Beyaynetu · ETB 570 / 700" in " ".join(h.labels())
        await h.press("Beyaynetu")
        assert "For one or for two?" in h.last().text
        await h.press("For 2")
        await h.press("Add to cart")
        assert "1 × Beyaynetu (For 2) — ETB 700" in h.last().text


async def test_talk_to_a_person(tmp_path):
    async with Harness(tmp_path) as h:
        await h.say("/start")
        await h.press("Talk to us")
        assert "Connecting you to the K1 Takeaway team" in h.last().text
        assert "wants to talk to the team" in h.last(STAFF_CHAT).text

        await h.say("Do you have vegetarian food?")
        relayed = h.last(STAFF_CHAT)
        assert "Do you have vegetarian food?" in relayed.text

        await h.say("Yes! Shiro is fasting 🥬", user=STAFF, chat_id=STAFF_CHAT, reply_to=relayed.message_id)
        assert "<b>Hana</b> · K1 Takeaway\nYes! Shiro is fasting" in h.last().text

        await h.press("End chat", chat_id=STAFF_CHAT, user=STAFF)
        assert "back with the assistant" in h.last().text
        await h.say("menu please")
        assert "📋 <b>Menu</b>" in h.last().text


async def test_kitchen_buttons_only_work_in_kitchen_chat(tmp_path):
    async with Harness(tmp_path) as h:
        await h.say("2 buna")
        await h.press("Place order")
        await h.press("Pickup")
        await h.press("Cash at pickup")
        _, data = h.fake.find_button(STAFF_CHAT, "25 min")
        await h._process({"update_id": 999, "callback_query": {
            "id": "x", "from": CUSTOMER, "chat_instance": "ci", "data": data,
            "message": h.fake._message(CUSTOMER["id"], 1, "x", None)}})
        answers = [p for m, p in h.fake.calls if m == "answerCallbackQuery" and p.get("callback_query_id") == "x"]
        assert answers and answers[-1].get("show_alert")
        assert "COOKING" not in h.last(STAFF_CHAT).text


async def test_real_card_payment_flow(tmp_path):
    async with Harness(tmp_path, payment_provider_token="PROVIDER:TEST") as h:
        await h.say("1 kitfo")
        await h.press("Place order")
        await h.press("No thanks")
        await h.press("Pickup")
        await h.press("Card")
        invoice = h.last()
        assert invoice.method == "sendInvoice"
        assert invoice.params["currency"] == "ETB"
        assert sum(p["amount"] for p in invoice.params["prices"]) == 66000

        await h._process({"update_id": 500, "pre_checkout_query": {
            "id": "pcq1", "from": CUSTOMER, "currency": "ETB", "total_amount": 66000,
            "invoice_payload": invoice.params["payload"]}})
        assert [p for m, p in h.fake.calls if m == "answerPreCheckoutQuery"][-1]["ok"] is True

        await h.send(successful_payment={"currency": "ETB", "total_amount": 66000,
                                         "invoice_payload": invoice.params["payload"],
                                         "telegram_payment_charge_id": "t1", "provider_payment_charge_id": "p1"})
        assert "ETB 660 received" in h.all_text()
        card = h.last(STAFF_CHAT)
        assert "PAID ETB 660" in card.text and "DEMO" not in card.text


async def test_precheckout_rejects_changed_cart(tmp_path):
    async with Harness(tmp_path, payment_provider_token="PROVIDER:TEST") as h:
        await h.say("1 buna")
        await h.press("Place order")
        await h.press("Pickup")
        await h.press("Card")
        payload = h.last().params["payload"]
        await h.say("add a sambusa")  # cart changes after the invoice
        await h._process({"update_id": 600, "pre_checkout_query": {
            "id": "pcq2", "from": CUSTOMER, "currency": "ETB", "total_amount": 8500, "invoice_payload": payload}})
        assert [p for m, p in h.fake.calls if m == "answerPreCheckoutQuery"][-1]["ok"] is False


async def test_menu_sync_from_website(tmp_path, monkeypatch):
    """A dish added on the website appears in the bot after a refresh."""
    import httpx

    data = json.loads((ROOT / "menu_snapshot.json").read_text(encoding="utf-8"))
    data["products"].append({"id": "meat-99", "name": "Test Tower Tibs", "category": "Meat",
                             "description": "", "ingredients": "", "price": [999], "photo": "",
                             "bestSeller": False, "chefSpecial": False, "published": True, "displayOrder": 99})

    def handler(request):
        return httpx.Response(200, json=data)

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))

    from menu import load_restaurant
    from menu_source import MenuSource
    snap = tmp_path / "snap.json"
    snap.write_text((ROOT / "menu_snapshot.json").read_text(encoding="utf-8"), encoding="utf-8")
    r = load_restaurant(ROOT / "restaurant.json")
    assert r.menu_api == ""   # no website of its own yet: the saved menu is the menu
    assert await MenuSource(r, snap).refresh() is False
    r.menu_api = "https://menu.example/api/menu"
    src = MenuSource(r, snap)
    assert src.menu.item("meat-99") is None
    assert await src.refresh() is True
    assert src.menu.item("meat-99").price == 99900
    assert "meat-99" in snap.read_text(encoding="utf-8")
    assert await src.refresh() is False  # unchanged
