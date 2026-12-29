"""Checks the Claude request we send and how we read the answer, using a mocked HTTP transport
(no network, no API key needed)."""
import json
from pathlib import Path

import anthropic
import httpx2

from ai import MODEL, Waiter
from menu import load_menu_file, load_restaurant

ROOT = Path(__file__).resolve().parent.parent
MENU = load_menu_file(load_restaurant(ROOT / "restaurant.json"), ROOT / "menu_snapshot.json")


def _waiter_with(handler) -> Waiter:
    w = Waiter(MENU, use_claude=False)
    w.client = anthropic.AsyncAnthropic(
        api_key="test-key",
        max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    return w


def _message(text: str, stop_reason: str = "end_turn") -> dict:
    return {
        "id": "msg_test", "type": "message", "role": "assistant", "model": MODEL,
        "content": [{"type": "text", "text": text}],
        "stop_reason": stop_reason, "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 10},
    }


async def test_request_shape_and_parsing():
    seen = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen["body"] = json.loads(request.content)
        seen["beta"] = request.headers.get("anthropic-beta", "")
        answer = {
            "action": "none",
            "add_items": [{"item_id": "drinks-0", "variant_id": "", "qty": 1},
                          {"item_id": "platters-0", "variant_id": "l", "qty": 1},
                          {"item_id": "platters-0", "variant_id": "xl", "qty": 1},
                          {"item_id": "made_up_item", "variant_id": "", "qty": 3}],
            "remove_items": [],
            "upsell": "accept",
            "notes": "No butter on both kitfos",
            "fulfillment": "none",
            "address": "",
            "phone": "",
            "reply": "ተጨምሯል ✅ Spris Juice. No butter on both kitfos.",
        }
        return httpx2.Response(200, json=_message(json.dumps(answer)))

    w = _waiter_with(handler)
    it = await w.interpret("yes spris juice and no butter, plus a large beyaynetu", "upsell",
                          {"meat-3": 2}, "")

    body = seen["body"]
    assert body["model"] == "claude-opus-5-5"
    assert body["output_config"]["effort"] == "low"
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert body["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in seen["beta"]
    assert "<message>yes spris juice and no butter" in body["messages"][0]["content"]
    system = body["system"][0]["text"]
    assert "meat-3" in system and "K1 Takeaway" in system  # menu ids and brand are in the system prompt

    assert it.source == "claude"
    assert it.upsell == "accept"
    assert it.notes == "No butter on both kitfos"
    assert [(l.item_id, l.variant_id) for l in it.add_items] == [("drinks-0", ""), ("platters-0", "l")]  # invalid dropped


async def test_refusal_falls_back_to_rules():
    w = _waiter_with(lambda r: httpx2.Response(200, json=_message("", stop_reason="refusal")))
    it = await w.interpret("Yes please! And no butter", "upsell", {"meat-3": 2}, "")
    assert it.source == "rules" and it.upsell == "accept" and it.notes == "No butter"


async def test_server_error_falls_back_to_rules():
    w = _waiter_with(lambda r: httpx2.Response(500, json={"type": "error", "error": {"type": "api_error",
                                                                                      "message": "boom"}}))
    it = await w.interpret("no thanks", "upsell", {"meat-3": 1}, "")
    assert it.source == "rules" and it.upsell == "decline"


async def test_bad_key_disables_claude():
    w = _waiter_with(lambda r: httpx2.Response(401, json={"type": "error", "error": {
        "type": "authentication_error", "message": "invalid x-api-key"}}))
    await w.interpret("hi", "idle", {}, "")
    assert w.client is None
