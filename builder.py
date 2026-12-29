"""Build your beyaynetu: the portions customers lay on their injera, with the prices the owner sets.

A built beyaynetu is one cart line whose key lists its portions: "build:teff-shiro-misir*2-gomen".
The server prices it from the saved portions (never from what the phone says), so it goes through quotes,
promo codes, payments, the kitchen board and receipts exactly like any dish.

Settings (the "builder" setting, JSON):
  {"on": bool, "base": cents,
   "groups": {"injera": {"min": 1, "max": 1}, "wot": {...}, "veg": {...}, "salad": {...}, "extra": {...}},
   "pieces": [{"id", "group", "name", "price" (cents), "look", "on"}]}
`look` picks the picture the app lays on the tray for the portion (see LOOKS).
"""
from __future__ import annotations

import re

GROUPS = ("injera", "wot", "veg", "salad", "extra")      # the injera first: everything is laid on it
GROUP_NAMES = {"injera": "injera", "wot": "wot", "veg": "vegetable", "salad": "salad", "extra": "extra"}
GROUP_LIMITS = {"injera": (1, 1), "wot": (0, 4), "veg": (0, 6), "salad": (0, 3), "extra": (0, 4)}
# the pictures a portion can use, per group: one file each in webapp/build/
LOOKS = {
    "injera": ("injera",),
    "wot": ("shiro", "misir", "kik"),
    "veg": ("gomen", "atkilt", "tikil", "azifa", "beetroot"),
    "salad": ("salad", "beetroot", "azifa"),
    "extra": ("awaze", "injera"),
}
MAX_PIECES = 60
MAX_EACH = 3           # the same portion at most this many times
MAX_KEY = 240
TITLE = "Your beyaynetu"
_ID = re.compile(r"[a-z0-9]{1,12}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f<>]")


def _p(pid, group, name, birr, look):
    return {"id": pid, "group": group, "name": name, "price": birr * 100, "look": look, "on": True}


# A starting set with suggested prices: the owner checks them before switching the builder on.
DEFAULT = {
    "on": False, "base": 6000,
    "groups": {"injera": {"min": 1, "max": 1}, "wot": {"min": 1, "max": 3}, "veg": {"min": 0, "max": 4},
               "salad": {"min": 0, "max": 2}, "extra": {"min": 0, "max": 3}},
    "pieces": [
        _p("teff", "injera", "Teff injera", 40, "injera"),
        _p("shiro", "wot", "Shiro", 90, "shiro"),
        _p("misir", "wot", "Misir wot", 80, "misir"),
        _p("kik", "wot", "Kik alicha", 80, "kik"),
        _p("gomen", "veg", "Gomen", 40, "gomen"),
        _p("atkilt", "veg", "Atkilt", 40, "atkilt"),
        _p("tikil", "veg", "Tikil gomen", 40, "tikil"),
        _p("azifa", "veg", "Azifa", 45, "azifa"),
        _p("salad", "salad", "Green salad", 40, "salad"),
        _p("beetroot", "salad", "Beetroot", 40, "beetroot"),
        _p("awaze", "extra", "Awaze", 30, "awaze"),
        _p("moreinjera", "extra", "Extra injera", 40, "injera"),
    ],
}


def _money(raw) -> int:
    """Birr as typed (12, "12.50") to cents; ValueError if it isn't a price."""
    if isinstance(raw, bool):
        raise ValueError
    try:
        cents = round(float(str(raw).strip() or "x") * 100)
    except ValueError:
        raise ValueError from None
    if not 0 <= cents <= 1_000_000:
        raise ValueError
    return cents


def clean(raw) -> dict:
    """Check the builder settings from the staff app. Prices arrive in cents (`price`) or birr (`birr`)."""
    if not isinstance(raw, dict):
        raise ValueError("Check the beyaynetu builder settings.")
    groups = {}
    for g in GROUPS:
        lo_cap, hi_cap = GROUP_LIMITS[g]
        got = (raw.get("groups") or {}).get(g) or DEFAULT["groups"][g]
        try:
            lo, hi = int(got.get("min", 0)), int(got.get("max", hi_cap))
        except (TypeError, ValueError, AttributeError):
            raise ValueError(f"Check the limits for {g}.") from None
        lo, hi = max(lo_cap, min(lo, hi_cap)), max(1, min(hi, hi_cap))
        if g == "injera":
            lo = hi = 1
        if lo > hi:
            raise ValueError(f"The least {GROUP_NAMES[g]} portions can't be more than the most.")
        groups[g] = {"min": lo, "max": hi}
    pieces_raw = raw.get("pieces")
    if not isinstance(pieces_raw, list) or len(pieces_raw) > MAX_PIECES:
        raise ValueError(f"Up to {MAX_PIECES} portions.")
    pieces, ids, names = [], set(), set()
    for p in pieces_raw:
        if not isinstance(p, dict):
            raise ValueError("Check the portions.")
        group = p.get("group")
        if group not in GROUPS:
            raise ValueError("Each portion needs a group: injera, wot, vegetable, salad or extra.")
        name = " ".join(_CONTROL.sub("", str(p.get("name") or "")).split())[:30]
        if len(name) < 2:
            raise ValueError("Each portion needs a name.")
        if name.casefold() in names:
            raise ValueError(f"Two portions are called {name}: give each its own name.")
        names.add(name.casefold())
        try:
            price = _money(p["birr"]) if "birr" in p else _money(int(p.get("price", 0)) / 100)
        except (ValueError, TypeError):
            raise ValueError(f"Check the price of {name}.") from None
        look = p.get("look") if p.get("look") in LOOKS[group] else LOOKS[group][0]
        pid = str(p.get("id") or "")
        if not _ID.fullmatch(pid) or pid in ids:
            pid = _new_id(name, ids)
        ids.add(pid)
        pieces.append({"id": pid, "group": group, "name": name, "price": price, "look": look, "on": bool(p.get("on", True))})
    try:
        base = _money(raw["base_birr"]) if "base_birr" in raw else _money(int(raw.get("base", 0)) / 100)
    except (ValueError, TypeError):
        raise ValueError("Check the base price.") from None
    out = {"on": bool(raw.get("on")), "base": base, "groups": groups, "pieces": pieces}
    if out["on"]:
        for g in GROUPS:
            if groups[g]["min"] and not any(p["on"] and p["group"] == g for p in pieces):
                raise ValueError(f"Customers must pick {GROUP_NAMES[g]}, but none is available: add one, or switch the builder off.")
    return out


def _new_id(name: str, taken: set) -> str:
    stem = re.sub(r"[^a-z0-9]", "", name.lower())[:8] or "p"
    pid, n = stem, 2
    while pid in taken:
        pid, n = f"{stem[:9]}{n}", n + 1
    return pid


def load(raw_json_value) -> dict:
    """The saved settings, or the starting set (switched off)."""
    if isinstance(raw_json_value, dict) and raw_json_value.get("pieces") is not None:
        try:
            return clean(raw_json_value)
        except ValueError:
            pass
    return clean(DEFAULT)


def public(b: dict | None) -> dict | None:
    """What the customer app needs: the pieces on offer, their prices and drawings."""
    if not b or not b.get("on"):
        return None
    return {"base": b["base"], "groups": [{"id": g, **b["groups"][g]} for g in GROUPS], "max_each": MAX_EACH,
            "pieces": [{k: p[k] for k in ("id", "group", "name", "price", "look")} for p in b["pieces"] if p["on"]]}


def parse(b: dict | None, key: str) -> list[tuple[dict, int]] | None:
    """[(portion, count)] for a "build:" key, or None if it isn't a beyaynetu we can make now.

    The key lists the injera first, then each portion once in the order it was laid down, with a count when there
    is more than one (misir*2)."""
    if not b or not b.get("on") or not key.startswith("build:") or len(key) > MAX_KEY:
        return None
    by_id = {p["id"]: p for p in b["pieces"] if p["on"]}
    parts: list[tuple[dict, int]] = []
    seen: set[str] = set()
    for tok in key[6:].split("-"):
        pid, _, n = tok.partition("*")
        if pid not in by_id or pid in seen or ("*" in tok and not (n.isdigit() and 2 <= int(n) <= MAX_EACH)):
            return None
        seen.add(pid)
        parts.append((by_id[pid], int(n) if n else 1))
    if not parts or parts[0][0]["group"] != "injera":   # everything is laid on the injera
        return None
    in_group = {g: 0 for g in GROUPS}
    for p, n in parts:
        in_group[p["group"]] += n
    for g in GROUPS:
        if not b["groups"][g]["min"] <= in_group[g] <= b["groups"][g]["max"]:
            return None
    return parts


def key_for(parts: list[tuple[dict, int]]) -> str:
    """The key for these portions (each once, with its count)."""
    count: dict[str, int] = {}
    for p, n in parts:
        count[p["id"]] = count.get(p["id"], 0) + n
    return "build:" + "-".join(pid + (f"*{n}" if n > 1 else "") for pid, n in count.items())


def describe(parts: list[tuple[dict, int]], title: str = TITLE) -> str:
    """What the kitchen reads: the injera, then every portion on it."""
    return title + ": " + ", ".join(p["name"] + (f" ×{n}" if n > 1 else "") for p, n in parts)


def price(b: dict, parts: list[tuple[dict, int]]) -> int:
    return b["base"] + sum(p["price"] * n for p, n in parts)
