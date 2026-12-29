/* KT Kitchen Mini App: browse the menu, build a cart, check out, follow the order live.
   The team's screens (admin, kitchen, rider) are in staff.js; the words in three languages are in i18n.js.
   Plain JS, no build step. */
(() => {
  "use strict";
  // this copy's version (app.js?v=…): when the server has a newer one, reload at the next quiet moment
  const APPV = ((document.currentScript && /[?&]v=([^&]+)/.exec(document.currentScript.src)) || [])[1] || "";
  let stale = false;
  const tg = window.Telegram && window.Telegram.WebApp;
  // if telegram-web-app.js didn't load, Telegram still puts the signed data in the address (#tgWebAppData=…)
  const hashInit = () => { try { return new URLSearchParams(location.hash.slice(1)).get("tgWebAppData") || ""; } catch (e) { return ""; } };
  const initData = (tg && tg.initData) || hashInit();
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const haptic = (kind) => { try { tg && tg.HapticFeedback && (kind === "ok" ? tg.HapticFeedback.notificationOccurred("success") : tg.HapticFeedback.impactOccurred(kind || "light")); } catch (e) {} };
  const ic = window.K1Icons.ic;

  // localStorage can throw (private mode, storage full, disabled): fall back to memory for this visit
  const store = (() => {
    const mem = {};
    return {
      get(k) { if (k in mem) return mem[k]; try { return localStorage.getItem(k); } catch (e) { return null; } },
      set(k, v) { mem[k] = String(v); try { localStorage.setItem(k, String(v)); } catch (e) {} },
      remove(k) { delete mem[k]; try { localStorage.removeItem(k); } catch (e) {} },
    };
  })();

  const VER = ((document.currentScript && document.currentScript.src) || "").split("v=")[1] || "";
  const I = window.K1T;
  let lang = I.pick(store.get("k1_lang") || (tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) || navigator.language);
  const t = (k, v) => I.t(lang, k, v);
  const T = (k, v) => esc(t(k, v));

  let M = null;                 // menu payload from /api/menu
  let items = {};               // id -> item
  // "phone" or "table": an operator or waiter is putting an order in for a customer. They use the same
  // menu and cart, with their own cart and form kept apart from their personal ones.
  let take = "";
  const BLANK_FORM = { fulfillment: "delivery", address: "", phone: "", notes: "", payment: "cash", lat: null, lon: null, promo: "", when: null, order_key: "" };
  let cart = load("k1_cart", {});
  let form = Object.assign({}, BLANK_FORM, load("k1_form", {}));
  let view = "home", lastShop = "home", trackId = 0;
  const SHOP = ["home", "menu", "search"], onShop = () => SHOP.includes(view);   // the screens drawn from the menu
  let query = "";
  let sheetItem = null;
  let placing = false;
  let me = { role: null, open: true, places: {}, loyalty: null, verified: false };   // from /api/me
  let live = [];                          // the customer's recent orders
  let hist = null;                        // past orders, loaded when that page opens
  let quote = null, quoteKey = "", quoteSeq = 0;
  let payTimer = null;
  let liveTimer = null, liveSeq = 0, liveGen = 0, liveAt = 0, liveSig = "", trackSig = "";
  let cfgV = null;   // the shop's settings version: when it moves, fetch the menu (and the person's role) again
  let liveV = null, liveCtl = null, liveLoop = 0;   // the server's version of our orders; the waiting request
  let histErr = false;
  let orderErr = null;                    // { msg, sig }: shown until the order details change
  let offline = false;                    // showing the cached menu
  let hiddenAt = 0, menuAt = 0;

  function load(k, d) { try { return JSON.parse(store.get(k)) || d; } catch (e) { return d; } }
  function save() { store.set(take ? "k1_take_cart" : "k1_cart", JSON.stringify(cart)); store.set(take ? "k1_take_form" : "k1_form", JSON.stringify(form)); }
  function startTake(kind) {
    if (kind !== "phone" && kind !== "table") return;
    take = kind;
    cart = load("k1_take_cart", {});
    form = Object.assign({}, BLANK_FORM, { name: "", table: "" }, load("k1_take_form", {}), { when: null, promo: "" });
    if (form.take_kind !== kind) form.order_key = "";   // a phone order's key is never a table order's
    form.take_kind = kind;
    if (kind === "table") { form.fulfillment = "dinein"; form.payment = "cash"; }
    else if (form.fulfillment === "dinein") form.fulfillment = "delivery";
    if (form.payment !== "cash" && !/^tr:/.test(form.payment)) form.payment = "cash";
    quote = null; quoteKey = ""; orderErr = null; query = ""; takeCat = "";
    save(); go("menu");
  }
  function endTake(toStaff) {
    take = "";
    cart = load("k1_cart", {});
    form = Object.assign({}, BLANK_FORM, load("k1_form", {}));
    quote = null; quoteKey = ""; orderErr = null; query = "";
    if (toStaff) go("staff");
  }

  // ---------------- money + cart math ----------------
  function money(c) {
    const cur = (M && M.restaurant.currency) || "ETB";
    const v = c % 100 === 0 ? (c / 100).toLocaleString("en-US") : (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
    return cur + " " + v;
  }
  function resolve(key) {
    if (key.indexOf("build:") === 0) return window.K1Build ? window.K1Build.resolve(key) : null;   // a beyaynetu the customer built
    const [id, vid] = key.split(":");
    const it = items[id];
    if (!it) return null;
    if (it.variants.length) {
      const v = it.variants.find((x) => x.id === vid);
      return v ? { item: it, name: it.name + " (" + v.name + ")", price: v.price } : null;
    }
    return vid ? null : { item: it, name: it.name, price: it.price };
  }
  function lines() {
    return Object.entries(cart).map(([k, q]) => ({ key: k, qty: q, r: resolve(k) })).filter((l) => l.r && l.qty > 0);
  }
  function count() { return lines().reduce((a, l) => a + l.qty, 0); }
  function subtotal() { return lines().reduce((a, l) => a + l.qty * l.r.price, 0); }
  function baseFee() { return M.delivery ? M.delivery.base_fee : M.restaurant.delivery_fee; }
  // the server's price for exactly this cart, address and code (null while it's on its way)
  function fresh() { return quote && quoteKey === JSON.stringify(quoteBody()) ? quote : null; }
  function fee() { const q = fresh(); return form.fulfillment === "delivery" ? (q ? q.fee : baseFee()) : 0; }
  function discount() { const q = fresh(); return q ? q.discount : 0; }
  // take-away packing: a box for each main dish, foil for each other one (the owner sets the prices; 0 = none)
  function packLines() {
    const q = fresh();
    if (q && q.pack) return q.pack;
    if (form.fulfillment === "dinein") return [];   // eaten here: no box, no foil
    const P = M.packaging || {};
    const n = { box: 0, foil: 0 };
    lines().forEach((l) => {
      const kind = (P.kinds || {})[l.r.item.category] || (l.r.item.build ? "foil" : "none");
      if (kind in n) n[kind] += l.qty;
    });
    return ["box", "foil"].filter((k) => P[k] > 0 && n[k]).map((k) => ({ kind: k, qty: n[k], unit: P[k], total: P[k] * n[k] }));
  }
  function packTotal() { return packLines().reduce((a, x) => a + x.total, 0); }
  function total() { const q = fresh(); return q ? q.total : subtotal() + fee() + packTotal(); }
  const sum = (l, r, cls) => '<div class="sum ' + (cls || "") + '"><span>' + l + "</span><span>" + r + "</span></div>";
  function packRows(pack) {
    return (pack || []).map((x) => sum(x.qty + " × " + T("pack_" + x.kind) + " · " + money(x.unit), money(x.total))).join("");
  }
  function itemQty(id) { return lines().filter((l) => l.r.item.id === id).reduce((a, l) => a + l.qty, 0); }
  function add(key, n) {
    cart[key] = Math.max(0, Math.min(99, (cart[key] || 0) + n));
    if (!cart[key]) delete cart[key];
    save();
    haptic(n > 0 ? "light" : "soft");
  }
  function showsDrinks() {
    const cats = new Set(lines().map((l) => l.r.item.category));
    const up = M.upsell;
    return up.items.length && up.trigger.some((c) => cats.has(c)) && !up.skip.some((c) => cats.has(c));
  }

  // ---------------- shop clock (the shop's time zone, not the phone's) ----------------
  const TZ = () => (M && M.tz != null ? M.tz : 3);
  function shopDate(ts) { return new Date((ts + TZ() * 3600) * 1000); }
  function wday(ts) { return (shopDate(ts).getUTCDay() + 6) % 7; }   // Monday = 0, like the server
  function hm(s) { const [h, m] = String(s).split(":").map(Number); return h * 60 + (m || 0); }
  function withinHours(h, ts) {
    if (!h) return true;
    const d = shopDate(ts), now = d.getUTCHours() * 60 + d.getUTCMinutes(), w = wday(ts);
    const start = hm(h.open), end = hm(h.close), closed = h.closed_days || [];
    if (start === end) return !closed.includes(w);
    if (start < end) return !closed.includes(w) && start <= now && now < end;
    if (now >= start) return !closed.includes(w);
    return now < end && !closed.includes((w + 6) % 7);
  }
  function shopClock(ts) {
    const d = shopDate(ts); let h = d.getUTCHours(); const m = d.getUTCMinutes();
    const ap = h < 12 ? "AM" : "PM"; h = h % 12 || 12;
    return h + ":" + String(m).padStart(2, "0") + " " + ap;
  }
  const clock = shopClock;   // every time on screen is the shop's time
  function whenText(ts) {
    const day = Math.floor((ts + TZ() * 3600) / 86400) - Math.floor((Date.now() / 1000 + TZ() * 3600) / 86400);
    return (day === 0 ? t("today") : day === 1 ? t("tomorrow") : t("days")[wday(ts)]) + " " + shopClock(ts);
  }
  // times a customer can order for: the first on a quarter hour, then every half hour, inside opening hours
  function slots() {
    const s = M.schedule;
    if (!s) return [];
    const now = Date.now() / 1000, end = now + s.max_days * 86400, out = [];
    let ts = Math.ceil((now + s.min_ahead * 60) / 900) * 900;
    while (ts <= end && out.length < 96) {
      if (withinHours(M.hours, ts)) out.push(ts);
      ts = Math.floor(ts / 1800) * 1800 + 1800;
    }
    return out;
  }
  function laterOnly() { return !me.open && !!M.schedule && !!M.open_info && M.open_info.manual !== false; }

  // ---------------- images ----------------
  // size: "thumb" (menu tiles, cart lines: the light 320 px file) or "full" (the dish sheet)
  function img(it, cls = "", size = "thumb") {
    if (it.build) return window.K1Build.thumb(it.id);
    if (!it.image) return '<span class="noimg">' + ic("pot", 28) + "</span>";
    const src = size === "full" ? it.image : (it.thumb || it.image);
    // menu pictures load just before they scroll into view (phones on mobile data pay for every byte)
    const at = size === "full" || !lazyIO ? ' loading="lazy" src="' : ' data-src="';
    return '<img decoding="async" class="ph ' + cls + '"' + at + esc(src) + '" alt="">';
  }
  const lazyIO = "IntersectionObserver" in window ? new IntersectionObserver((seen) => seen.forEach((e) => {
    if (!e.isIntersecting) return;
    lazyIO.unobserve(e.target);
    e.target.src = e.target.getAttribute("data-src");
  }), { rootMargin: "400px 0px" }) : null;
  let lazyQueued = false;
  function lazyScan() {
    lazyQueued = false;
    document.querySelectorAll("img[data-src]:not([src]):not([data-watch])").forEach((im) => { im.setAttribute("data-watch", ""); lazyIO.observe(im); });
  }
  if (lazyIO) new MutationObserver(() => { if (!lazyQueued) { lazyQueued = true; requestAnimationFrame(lazyScan); } })
    .observe(document.body, { childList: true, subtree: true });
  function catOf(it) { return M.categories.find((c) => c.id === it.category) || {}; }
  function fromPrice(it) { return it.variants.length ? Math.min(...it.variants.map((v) => v.price)) : it.price; }
  // a menu discount is on: the old price struck through, then the new one (the server's prices are the new ones)
  function fromWas(it) {
    if (!it.variants.length) return it.was || 0;
    const v = it.variants.reduce((a, b) => (b.price < a.price ? b : a));
    return v.was || 0;
  }
  function priceHtml(it) {
    const was = fromWas(it), now = fromPrice(it);
    return (was && was > now ? '<s>' + money(was) + "</s>" : "") + money(now);
  }
  function offTag(it) {
    const was = fromWas(it), now = fromPrice(it);
    if (!(was > now)) return "";
    return '<span class="tag p">−' + (M.sale && M.sale.kind === "percent" ? M.sale.value + "%" : money(was - now)) + "</span>";
  }
  function saleBanner() {
    const s = M.sale;
    if (!s || !s.live) return "";
    const off = s.kind === "percent" ? s.value + "%" : money(s.value);
    const day = new Date((s.until - 1 + TZ() * 3600) * 1000).toLocaleDateString(lang === "en" ? "en-GB" : lang, { day: "numeric", month: "short", timeZone: "UTC" });
    return strip("tag", esc(s.title || t("sale_off", { off })), (s.title ? T("sale_off", { off }) + " " : "") + (s.scope === "all" ? T("sale_all") : T("sale_some")) + " · " + T("sale_until", { day }), "", "sale");
  }

  // ---------------- maps (Leaflet + OpenStreetMap: free, no key) ----------------
  const CITY = [9.0108, 38.7613];   // before the shop's own point is set: the middle of Addis Ababa
  let leaflet = null;
  const maps = {};   // key -> { el, map, marks: {}, moved }
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leaflet) return leaflet;
    leaflet = new Promise((ok, fail) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "/app/static/vendor/leaflet.css?v=" + VER; document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "/app/static/vendor/leaflet.js?v=" + VER;
      js.onload = () => ok(window.L); js.onerror = () => { leaflet = null; fail(new Error(t("map_fail"))); };
      document.head.appendChild(js);
    });
    return leaflet;
  }
  // Put the map called `key` where #slotId is. The same map (and its tiles) is reused when the page re-renders.
  async function mountMap(slotId, key, center, zoom) {
    const L = await loadLeaflet();
    const slot = document.getElementById(slotId);
    if (!slot) return null;
    let m = maps[key];
    if (!m) {
      const el = document.createElement("div"); el.className = "map";
      slot.replaceWith(el);
      m = maps[key] = { el, marks: {}, moved: false };
      m.map = L.map(el, { zoomControl: false }).setView(center || CITY, zoom || 14);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m.map);
      if (key !== "picker" && key.indexOf("track:") !== 0) L.control.zoom({ position: "bottomright" }).addTo(m.map);
      m.map.on("dragstart zoomstart", (e) => { if (e.originalEvent || e.type === "dragstart") m.moved = true; });
    } else {
      slot.replaceWith(m.el);
      m.map.invalidateSize();
    }
    setTimeout(() => m.map.invalidateSize(), 60);
    return m;
  }
  function mark(m, id, ll, kind, html, label) {
    const L = window.L;
    const key = kind + ":" + html + ":" + (label || "");
    const icon = () => L.divIcon({ className: "mk mk-" + kind, html: '<span class="mk-dot">' + html + "</span>" + (label ? '<span class="mk-label">' + esc(label) + "</span>" : ""), iconSize: [44, 44], iconAnchor: [22, 22] });
    let x = m.marks[id];
    if (!x) { x = m.marks[id] = L.marker(ll, { icon: icon(), keyboard: false }).addTo(m.map); x._k = key; }
    else { x.setLatLng(ll); if (x._k !== key) { x.setIcon(icon()); x._k = key; } }
    x._seen = true;
    return x;
  }
  // forget the tracker maps of other orders (Leaflet keeps listeners and tiles alive otherwise)
  function dropMaps(keep) {
    for (const k of Object.keys(maps)) {
      if (k.startsWith("track:") && k !== keep) { try { maps[k].map.remove(); } catch (e) {} delete maps[k]; }
    }
  }
  function sweep(m) { for (const id of Object.keys(m.marks)) { if (!m.marks[id]._seen) { m.marks[id].remove(); delete m.marks[id]; } else m.marks[id]._seen = false; } }
  function fit(m, points, force) {
    if ((m.moved && !force) || !points.length) return;
    if (points.length === 1) m.map.setView(points[0], 16);
    else m.map.fitBounds(points, { paddingTopLeft: [50, 96], paddingBottomRight: [50, 80], maxZoom: 17 });
  }
  function kmText(km) { return km < 1 ? Math.round(km * 1000 / 10) * 10 + " m" : km.toFixed(1) + " km"; }
  function distKm(a, b) {
    const r = (x) => x * Math.PI / 180, dLat = r(b[0] - a[0]), dLon = r(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(h));
  }
  // Where is this phone? Telegram's own location access first (Bot API 8), then the browser's.
  function locate() {
    return new Promise((ok, fail) => {
      const lm = tg && tg.LocationManager;
      const viaBrowser = () => {
        if (!navigator.geolocation) return fail(new Error(t("loc_none")));
        navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, heading: p.coords.heading }),
          (e) => fail(new Error(e.code === 1 ? t("loc_allow") : t("loc_fail"))), { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
      };
      if (!lm || !tg.isVersionAtLeast || !tg.isVersionAtLeast("8.0")) return viaBrowser();
      const ask = () => {
        if (!lm.isLocationAvailable) return viaBrowser();
        lm.getLocation((d) => {
          if (d) return ok({ lat: d.latitude, lon: d.longitude, accuracy: d.horizontal_accuracy, heading: d.course });
          if (lm.isAccessRequested && !lm.isAccessGranted) {
            fail(new Error(t("loc_off")));
            try { lm.openSettings(); } catch (e) {}
          } else viaBrowser();
        });
      };
      if (lm.isInited) ask(); else lm.init(ask);
    });
  }
  const shopPoint = () => (M && M.restaurant.location ? [M.restaurant.location.lat, M.restaurant.location.lon] : null);

  // ---------------- API ----------------
  // Every call has a time limit. A dropped or slow connection becomes one translated message
  // (e.net = true: we don't know whether the server got it), never a raw "Failed to fetch".
  async function api(path, body, ms, stop) {
    const ctl = window.AbortController ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), ms || (path === "/api/order" ? 30000 : 15000));
    if (ctl && stop) { if (stop.aborted) ctl.abort(); else stop.addEventListener("abort", () => ctl.abort()); }   // a newer look replaces this one
    let res, data;
    try {
      const opts = body ? { method: "POST", headers: { "Content-Type": "application/json", "X-Init-Data": initData }, body: JSON.stringify(Object.assign({ initData }, body)) } : {};
      if (ctl) opts.signal = ctl.signal;
      res = await fetch(path, opts);
      data = await res.json().catch(() => null);
      if (data === null) { if (res.ok) throw new Error("cut off"); data = {}; }   // a 200 with a broken body: outcome unknown
    } catch (err) {
      const e = new Error(t("net_err")); e.net = true; e.data = {}; throw e;
    } finally { clearTimeout(timer); }
    if (!res.ok) { const e = new Error(data.error || t("err_generic")); e.data = data; e.status = res.status; throw e; }
    return data;
  }
  // fetch() that keeps the raw response (photos, receipts) but with the same time limit and message
  async function fetchBlob(path, body, ms) {
    const ctl = window.AbortController ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), ms || 20000);
    try {
      const opts = { method: "POST", headers: { "Content-Type": "application/json", "X-Init-Data": initData }, body: JSON.stringify(Object.assign({ initData }, body)) };
      if (ctl) opts.signal = ctl.signal;
      const res = await fetch(path, opts);
      if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || t("err_generic")), { status: res.status });
      return await res.blob();
    } catch (err) {
      if (err.status) throw err;
      throw Object.assign(new Error(t("net_err")), { net: true });
    } finally { clearTimeout(timer); }
  }

  // ---------------- price from the server: delivery by distance, promo, loyalty ----------------
  function quoteBody() {
    const d = form.fulfillment === "delivery";
    return { cart, fulfillment: form.fulfillment, lat: d ? form.lat : null, lon: d ? form.lon : null, promo: take ? "" : form.promo };
  }
  async function refreshQuote() {
    if (!initData || !count()) { quote = null; return; }
    const body = quoteBody(), key = JSON.stringify(body);
    if (key === quoteKey && quote) return;
    const seq = ++quoteSeq;
    try {
      const q = await api(take ? "/api/staff/quote" : "/api/quote", body);
      if (seq !== quoteSeq) return;
      quote = q; quoteKey = key;
    } catch (e) {
      if (!e.net && seq === quoteSeq) reloadMenu();   // a dish or size may have left the menu
      return;
    }
    if (view === "cart" || (take && view === "menu")) cartBits();
  }

  // ---------------- the menu: load, cache, refresh when it may be stale ----------------
  function setMenu(m) {
    M = m; menuAt = Date.now();
    if (m.app_v && APPV && m.app_v !== APPV) stale = true;
    items = Object.fromEntries(M.items.map((i) => [i.id, i]));
    me.open = M.open !== false;
  }
  // drop cart lines whose dish or size is gone; returns their names (looked up in the menu they came from)
  function pruneCart(oldItems) {
    const gone = [];
    for (const k of Object.keys(cart)) {
      if (resolve(k)) continue;
      const [id, vid] = k.split(":"), it = oldItems[id];
      const v = it && vid ? it.variants.find((x) => x.id === vid) : null;
      if (it) gone.push(it.name + (v ? " (" + v.name + ")" : ""));
      delete cart[k];
    }
    save();
    return gone;
  }
  let menuLoading = null, menuTried = 0;
  // fetch /api/menu again (at most every 20 s), tidy the cart and repaint what's on screen
  function reloadMenu(force) {
    if (menuLoading) return menuLoading;
    if (!force && Date.now() - menuTried < 20000) return Promise.resolve(false);
    menuTried = Date.now();
    menuLoading = (async () => {
      let m;
      try { m = await api("/api/menu"); } catch (e) { return false; }
      const old = items;
      setMenu(m); offline = false; cacheMenu(m);
      const gone = pruneCart(old);
      if (gone.length) toast(t("menu_changed", { list: gone.join(", ") }));
      quoteKey = "";
      if (onShop() && !sheetItem) repaint();
      else if (view === "cart" && !placing && !sheetItem) renderCart();
      return true;
    })().finally(() => { menuLoading = null; });
    return menuLoading;
  }
  // the menu, prices, sold-out dishes, opening or the team changed: show it now, not at the next open
  function shopChanged() {
    setTimeout(() => { reloadMenu(true); api("/api/me", {}).then((r) => {
      const was = me.role;
      me.role = r.role; me.open = r.open !== false;
      if (was !== me.role && (onShop() || view === "profile") && !sheetItem) repaint();
    }).catch(() => {}); }, Math.random() * 4000);   // spread out: not every phone in the same second
  }
  function cacheMenu(m) { try { store.set("k1_menu_cache", JSON.stringify(m)); } catch (e) {} }

  // ---------------- render: menu ----------------
  // ---------------- shared pieces ----------------
  const badge = (n) => (n ? '<b class="badge">' + n + "</b>" : "");
  const rnd = (icon, aria, attrs, cls) => '<button class="rnd ' + (cls || "") + '" ' + (attrs || "") + ' aria-label="' + aria + '">' + ic(icon) + "</button>";
  const cartBtn = (cls) => '<button class="rnd cart-btn ' + (cls || "") + '" data-go="cart" aria-label="' + T("cart_aria") + '">' + ic("cart") + badge(count()) + "</button>";
  const searchBtn = () => rnd("search", T("nav_search"), 'data-go="search"');
  const priceBig = (c, cls) => '<span class="pr ' + (cls || "") + '">' + money(c).replace(/^(\S+) /, "<small>$1</small> ") + "</span>";
  const sech = (title, more, attrs) => '<div class="sech"><h2>' + title + "</h2>" + (more ? '<button class="more" ' + attrs + ">" + more + "</button>" : "") + "</div>";
  const isActive = (o) => !CLOSED.includes(o.status);
  // the floating bar at the bottom of the main screens
  function nav(on) {
    if (take) return "";
    const busy = live.some(isActive);
    return '<nav class="nav" aria-label="KT Kitchen">' + [["home", "home"], ["track", "track"], ["search", "search"], ["history", "orders"], ["profile", "user"]].map(([v, icon]) =>
      '<button data-go="' + v + '"' + (v === on ? ' class="on" aria-current="page"' : "") + '><span class="nv">' + ic(icon, 24) + (v === "track" && busy && v !== on ? '<i class="live-dot"></i>' : "") + "</span><span>" +
      T("nav_" + (v === "history" ? "orders" : v)) + "</span></button>").join("") + "</nav>";
  }
  function whereText() {
    const ps = me.places || {};
    const k = ["home", "work", "other"].find((x) => ps[x] && (ps[x].lat != null ? ps[x].lat === form.lat && ps[x].lon === form.lon : !!ps[x].address && ps[x].address === form.address));
    if (k) return t(k) + (ps[k].address ? ", " + ps[k].address : "");
    return form.address.trim() || (form.lat != null ? t("my_pin") : t("add_place"));
  }
  function homeHead() {
    return '<header class="hd"><button class="where" data-where="1"><small>' + ic("pin", 16) + T("deliver_to") + "</small><b><span>" + esc(whereText()) + "</span>" + ic("down", 16) + "</b></button>" + searchBtn() + cartBtn() + "</header>";
  }
  function strip(icon, title, text, attrs, cls) {
    const tag = attrs ? "button" : "div";
    return "<" + tag + ' class="strip ' + (cls || "") + '" ' + (attrs || "") + ">" + ic(icon, 24) + '<span class="t"><b>' + title + "</b>" + (text ? "<small>" + text + "</small>" : "") + "</span>" + (attrs ? ic("next", 18) : "") + "</" + tag + ">";
  }
  function closedBanner() {
    const notes = (offline ? strip("alert", T("offline_note")) : "") +
      (initData ? "" : strip("send", T("open_from_bot"), "", tgLink() ? 'data-tglink="1"' : ""));
    if (me.open) return notes;
    const info = M.open_info || {};
    return notes + strip("clock", esc(info.opens_at ? t("closed_until", { when: info.opens_at }) : t("closed")), laterOnly() ? T("order_later_hint") : "");
  }
  function stampRow(l) {
    return '<div class="stamps">' + Array.from({ length: l.every }, (_, n) => "<i" + (n < (l.ready ? l.every : l.stamps) ? ' class="on">' + ic("check", 13) : ">") + "</i>").join("") + "</div>";
  }
  function loyaltyCard() {
    const l = me.loyalty;
    if (!l) return "";
    const left = Math.max(1, l.every - l.stamps);
    return '<div class="loyal"><div class="row"><b>' + T(l.ready ? "stamps_full" : "loyalty_card", { n: l.stamps, every: l.every }) + '</b><span class="amb">' + ic("gift", 24) + "</span></div>" + stampRow(l) +
      "<p>" + T(l.ready ? "stamps_ready" : "stamps_next", { reward: money(l.reward), left }) + "</p></div>";
  }
  // the dishes to show first: best sellers and the chef's special, then one from each section
  function showcase(n) {
    const best = M.items.filter((i) => (i.best_seller || i.chef_special) && !i.sold_out);
    for (const c of M.categories) {
      if (best.length >= n) break;
      if (best.some((b) => b.category === c.id)) continue;
      const pick = M.items.find((i) => i.category === c.id && i.image && !i.sold_out);
      if (pick) best.push(pick);
    }
    return best.slice(0, n);
  }
  const cats = () => M.categories.filter((c) => M.items.some((i) => i.category === c.id));
  function caps(first) {
    return '<div class="scroll caps">' + cats().map((c, n) => '<button class="cap' + (first && !n ? " on" : "") + '" data-cat="' + esc(c.id) + '"><span class="disc">' +
      (c.thumb ? '<img decoding="async" src="' + esc(c.thumb) + '" alt="">' : ic("pot", 26)) + "</span><span>" + esc(c.name) + "</span></button>").join("") + "</div>";
  }
  function whenHome() {
    const ss = slots().slice(0, 10);
    if (!ss.length) return "";
    return '<div class="card"><h3>' + T("when_h") + '</h3><div class="scroll in">' + ss.map((s) => '<button class="pill' + (s === form.when ? " on" : " bg") + '" data-slot="' + s + '">' + esc(whenText(s)) + "</button>").join("") + "</div></div>";
  }
  function renderHome() {
    if (take) return renderTake();
    view = "home";
    const best = showcase(6), r = M.restaurant;
    $("#app").innerHTML = '<div class="pad">' + homeHead() + '<div class="notes">' + closedBanner() + liveStrip() + "</div>" +
      (me.role ? strip("orders", T("staff_open"), "", 'data-go="staff"') : "") +
      (me.loyalty && me.loyalty.ready ? strip("gift", T("loyalty_ready", { reward: money(me.loyalty.reward) }), "", 'data-go="profile"') : "") + saleBanner() + hero(best) +
      '<div class="scroll">' +
        '<button class="pill" data-quickful="delivery">' + ic("bike", 16) + T("delivery_opt") + '</button><button class="pill" data-quickful="pickup">' + ic("bag", 16) + T("pickup_opt") + "</button>" +
        (M.announcement || (M.sale && M.sale.live) ? '<button class="pill" data-offers="1">' + ic("tag", 16) + T("offers") + "</button>" : "") +
        (M.builder ? '<button class="pill" data-go="build">' + ic("pot", 16) + T("build_card") + "</button>" : "") + "</div>" +
      caps(true) + (laterOnly() ? whenHome() : "") +
      sech(T("best_sellers"), T("see_all"), 'data-go="menu"') + '<div class="grid">' + best.map(tile).join("") + "</div>" +
      '<footer class="foot"><img src="/assets/brand/mark.svg" alt="" width="30" height="31"><b>' + esc(r.name) + "</b><span>" + esc([r.subtitle, r.address].filter(Boolean).join(" · ")) + "</span></footer></div>" + nav("home");
    bindHero();
  }
  function renderMenu() {
    if (take) return renderTake();
    view = "menu";
    const list = cats();
    $("#app").innerHTML = '<div class="pad"><header class="hd stick">' + rnd("back", T("back_aria"), 'data-go="home"') + "<h1>" + T("menu_h") + "</h1>" + searchBtn() + cartBtn() +
      '<div class="scroll subcats" id="subcats">' + list.map((c) => '<button class="pill" data-cat="' + esc(c.id) + '">' + esc(c.name) + "</button>").join("") + "</div></header>" +
      closedBanner() + saleBanner() + caps(false) +
      list.map((c, n) => '<section class="section" id="sec-' + esc(c.id) + '">' + sech(esc(c.name), !n && M.builder ? T("build_own") : "", 'data-go="build"') +
        '<div class="grid">' + M.items.filter((i) => i.category === c.id).map(tile).join("") + "</div></section>").join("") + "</div>" + nav("home");
    bindMenu();
  }
  function toSection(id) {
    const s = $("#sec-" + CSS.escape(id));
    if (s) window.scrollTo({ top: s.getBoundingClientRect().top + window.scrollY - 172, behavior: "smooth" });
  }

  // ---------------- search ----------------
  let searchCat = "";
  const liRow = (i) => '<div class="li' + (i.sold_out ? " soldout" : "") + '" data-item="' + esc(i.id) + '" role="button" tabindex="0"><div class="pic">' + img(i) + '</div><div class="t"><b>' + esc(i.name) + "</b><small>" +
    esc(i.sold_out ? t("sold_out") : catOf(i).name || "") + '</small><span class="price">' + (i.variants.length ? "<em>" + T("from") + "</em> " : "") + priceHtml(i) + "</span></div>" +
    (i.sold_out ? "" : addBtn(i)) + "</div>";
  function searchResults() {
    const q = query.trim().toLowerCase();
    const hit = (i) => (!searchCat || i.category === searchCat) && (!q || (i.name + " " + (i.desc || "") + " " + (catOf(i).name || "")).toLowerCase().includes(q));
    const found = M.items.filter(hit);
    if (!found.length) return '<p class="empty">' + T("nothing_matches", { q: query }) + "</p>";
    if (q || searchCat) return (searchCat ? "<h2>" + esc((M.categories.find((c) => c.id === searchCat) || {}).name || "") + "</h2>" : "") + found.map(liRow).join("");
    const best = showcase(4);
    return againRow() + "<h2>" + T("best_sellers") + "</h2>" + best.map(liRow).join("") + "<h2>" + T("menu_h") + "</h2>" + found.filter((i) => !best.includes(i)).map(liRow).join("");
  }
  // what they've ordered before, one tap from the cart
  function againRow() {
    const seen = {};
    (hist || []).forEach((o) => o.lines.forEach((l) => { const r = l.available && l.key && resolve(l.key); if (r && !r.item.sold_out) { seen[l.key] = seen[l.key] || { r, n: 0 }; seen[l.key].n += l.qty; } }));
    const list = Object.entries(seen).sort((a, b) => b[1].n - a[1].n).slice(0, 10);
    if (!list.length) return "";
    return sech(T("order_again"), T("see_all"), 'data-go="history"') + '<div class="scroll caps">' + list.map(([k, x]) => '<button class="cap" data-addkey="' + esc(k) + '"><span class="disc">' + img(x.r.item) + "</span><span>" +
      esc(x.r.item.name) + "<br>" + x.n + "×</span></button>").join("") + "</div>";
  }
  function renderSearch() {
    if (take) return renderTake();
    view = "search";
    $("#app").innerHTML = '<div class="pad"><header class="hd stick"><label class="fld big">' + ic("search", 18) + '<input id="q" type="search" enterkeyhint="search" placeholder="' + T("search_ph") + '" aria-label="' + T("search_ph") + '" value="' + esc(query) + '" autocomplete="off"></label>' + cartBtn("lg") + "</header>" +
      '<div class="scroll" id="scats">' + [{ id: "", name: t("all") }].concat(cats()).map((c) => '<button class="pill' + (c.id === searchCat ? " on" : "") + '" data-scat="' + esc(c.id) + '">' + esc(c.name) + "</button>").join("") + "</div>" +
      '<div class="results" id="results">' + searchResults() + "</div></div>" + nav("search");
    bindSearch(() => { const el = $("#results"); if (el) el.innerHTML = searchResults(); });
    if (hist === null && !histErr) loadHist().then(() => { if (view === "search" && !query) { const el = $("#results"); if (el) el.innerHTML = searchResults(); } });
  }
  function bindSearch(paint) {
    const qi = $("#q");
    let deb = null;
    const onSearch = (e) => {
      if (e && e.isComposing) return;   // wait until the word is finished (Amharic keyboards compose)
      clearTimeout(deb);
      deb = setTimeout(() => { query = qi.value; paint(); }, 150);
    };
    qi.addEventListener("input", onSearch);
    qi.addEventListener("compositionend", onSearch);
    qi.addEventListener("keydown", (e) => { if (e.key === "Enter") qi.blur(); });
  }

  // ---------------- profile ----------------
  const pItem = (icon, title, text, attrs) => '<button class="item" ' + attrs + '><span class="ci">' + ic(icon) + '</span><span class="t"><b>' + title + "</b>" + (text ? "<small>" + text + "</small>" : "") + "</span>" + ic("next", 18) + "</button>";
  function renderProfile() {
    view = "profile";
    const ps = me.places || {}, name = me.name || t("guest");
    const place = (k, icon) => pItem(icon, T(k), ps[k] ? esc(ps[k].address || t("pinned")) : T("not_saved"), 'data-editplace="' + k + '"');
    $("#app").innerHTML = '<div class="pad"><header class="hd who"><span class="av">' + esc(name.slice(0, 1).toUpperCase()) + "</span><div><h1>" + esc(name) + "</h1>" + (form.phone ? "<small>" + esc(form.phone) + "</small>" : "") + "</div></header>" +
      (initData ? "" : closedBanner()) + loyaltyCard() +
      '<div class="card list">' + (initData ? place("home", "home") + place("work", "bag") + place("other", "pin") : "") + pItem("globe", T("language"), esc(I.NAMES[lang]), 'data-langs="1"') + "</div>" +
      '<div class="card list">' + (me.role ? pItem("orders", T("staff_open"), "", 'data-go="staff"') : "") +
        (M.bot_username ? pItem("chat", T("talk"), T("talk_s"), 'data-talk="1"') : "") +
        (M.restaurant.phones || []).slice(0, 1).map((p) => '<a class="item" href="tel:' + esc(p.replace(/[^\d+]/g, "")) + '"><span class="ci">' + ic("phone") + '</span><span class="t"><b>' + T("call") + "</b><small>" + esc(p) + "</small></span>" + ic("next", 18) + "</a>").join("") +
        (M.bot_username && !me.role ? pItem("bike", T("rider_title"), T("rider_s"), 'data-rider="1"') : "") + "</div></div>" + nav("profile");
  }

  // ---------------- taking an order for a customer: one fast list, a stepper on every dish ----------------
  const TS = (s) => esc(((window.K1_STAFF_I18N || {})[lang] || {})[s] || s);   // the team's words
  let takeCat = "";
  function takeRows() {
    const q = query.trim().toLowerCase(), rows = [];
    lines().filter((l) => l.r.item.build).forEach((l) => rows.push({ key: l.key, it: l.r.item, name: l.r.name, price: l.r.price }));
    M.items.forEach((i) => {
      if ((takeCat && i.category !== takeCat) || (q && !(i.name + " " + (i.desc || "")).toLowerCase().includes(q))) return;
      if (i.variants.length) i.variants.forEach((v) => rows.push({ key: i.id + ":" + v.id, it: i, name: i.name + " (" + v.name + ")", price: v.price }));
      else rows.push({ key: i.id, it: i, name: i.name, price: i.price });
    });
    return rows.map((r) => {
      const n = cart[r.key] || 0;
      return '<div class="cl' + (r.it.sold_out ? " gone" : "") + '"><span class="disc">' + img(r.it) + '</span><div class="t"><b>' + esc(r.name) + '</b><span class="price">' + (r.it.sold_out ? T("sold_out") : money(r.price)) + "</span></div>" +
        (r.it.sold_out && !n ? "" : qtyBox('data-tline="' + esc(r.key) + '"', n)) + "</div>";
    }).join("") || '<p class="empty">' + T("nothing_matches", { q: query }) + "</p>";
  }
  function takeDock() {
    const n = count();
    return '<div class="err" id="err" hidden></div><div class="row"><div class="grow"><small>' + (n === 1 ? T("item") : T("items", { n })) + (take === "table" && form.table ? " · " + TS("Table") + " " + esc(form.table) : "") + "</small><b class=\"sumbig\">" + money(total()) + "</b></div>" +
      (take === "table" ? '<button class="btn wide" id="place"></button>' : '<button class="btn wide" data-go="cart"' + (n ? "" : " disabled") + ">" + TS("The caller's details") + "</button>") + "</div>";
  }
  function takeHead(title, sub) {
    return '<header class="hd"><div class="grow"><h1>' + title + "</h1><small>" + sub + '</small></div><button class="btn o s" data-endtake="1">' + ic("x", 16) + TS("Stop") + "</button></header>";
  }
  function renderTake() {
    view = "menu";
    const table = take === "table", six = ["1", "2", "3", "4", "5", "6"];
    $("#app").innerHTML = '<div class="pad docked">' + takeHead(TS(table ? "Table order" : "Phone order"), TS(table ? "Tap the dishes the table asks for." : "Tap the dishes the caller asks for.")) +
      (me.open ? "" : strip("clock", TS("The shop is closed: orders can't go in right now."))) +
      (table ? '<div class="tables"><span>' + TS("Table") + "</span>" + six.map((n) => '<button class="tb' + (form.table === n ? " on" : "") + '" data-table="' + n + '">' + n + "</button>").join("") +
        '<input class="fld tbx' + (form.table && !six.includes(form.table) ? " on" : "") + '" id="t-table" maxlength="12" placeholder="…" aria-label="' + TS("Table number") + '" value="' + esc(six.includes(form.table) ? "" : form.table || "") + '"></div>' : "") +
      '<label class="fld big">' + ic("search", 18) + '<input id="q" type="search" placeholder="' + TS("Search the menu") + '" aria-label="' + TS("Search the menu") + '" value="' + esc(query) + '" autocomplete="off"></label>' +
      '<div class="scroll">' + [{ id: "", name: t("all") }].concat(cats()).map((c) => '<button class="pill' + (c.id === takeCat ? " on" : "") + '" data-tcat="' + esc(c.id) + '">' + esc(c.name) + "</button>").join("") +
        (M.builder ? '<button class="pill" data-go="build">' + ic("pot", 16) + T("build_card") + "</button>" : "") + "</div>" +
      '<div class="card rows" id="take-rows">' + takeRows() + "</div>" +
      (table ? '<label class="fld big">' + ic("edit", 18) + '<input id="notes" placeholder="' + TS("Note for the kitchen") + '" aria-label="' + TS("Note for the kitchen") + '" value="' + esc(form.notes) + '"></label>' : "") +
      '</div><div class="dock" id="take-dock">' + takeDock() + "</div>";
    bindSearch(() => { $("#take-rows").innerHTML = takeRows(); });
    const tb = $("#t-table"), nt = $("#notes");
    if (tb) tb.addEventListener("input", () => { form.table = tb.value.trim(); save(); document.querySelectorAll(".tb").forEach((b) => b.classList.remove("on")); tb.classList.toggle("on", !!form.table); });
    if (nt) nt.addEventListener("input", () => { form.notes = nt.value; save(); });
    cartBits(); refreshQuote();
  }
  function takeBits() {
    const r = $("#take-rows"), d = $("#take-dock");
    if (r) r.innerHTML = takeRows();
    if (d) d.innerHTML = takeDock();
    cartBits(); refreshQuote();
  }
  // draw the shop screen we're on again (new prices, a dish sold out, another language)
  function repaint() {
    if (view === "home") renderHome();
    else if (view === "menu") renderMenu();
    else if (view === "search") renderSearch();
    else if (view === "profile") renderProfile();
    else if (view === "cart") renderCart();
  }

  // "Build your own beyaynetu": shown while the owner has it switched on
  function hero(best) {
    if (!best.length) return "";
    return '<div class="hero"><div class="hero-track" id="hero">' + best.slice(0, 5).map((i, n) =>
      '<div class="slide" data-item="' + esc(i.id) + '"><img class="hp" ' + (n === 0 ? 'fetchpriority="high" src="' : 'decoding="async" data-hero="') + esc(i.image) + '" alt="">' +
      '<svg viewBox="0 0 358 188" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0H232L176 92L262 188H0Z" fill="#5C0F1A"/><path d="M0 0H218L162 92L248 188H0Z" fill="#851928"/></svg>' +
      '<div class="ht"><small>' + (i.best_seller ? T("best_seller") : i.chef_special ? T("chef_special") : esc(catOf(i).name)) + "</small><b>" + esc(i.name) + "</b><span>" + (i.variants.length ? T("from") + " " : "") + money(fromPrice(i)) +
      '</span><button class="btn w s" data-item="' + esc(i.id) + '">' + T("order_btn") + "</button></div></div>").join("") + "</div>" +
      (best.length > 1 ? '<div class="dots" id="dots">' + best.slice(0, 5).map((_, n) => "<i" + (n ? "" : ' class="on"') + "></i>").join("") + "</div>" : "") + "</div>";
  }

  function addBtn(i) {
    const q = itemQty(i.id);
    return '<button class="rnd p add" data-quick="' + esc(i.id) + '" aria-label="' + T("add_aria", { name: i.name }) + '">' + ic("cart", 19) + (q ? '<b class="badge inv">' + q + "</b>" : "") + "</button>";
  }
  function tile(i) {
    const label = offTag(i) || (i.best_seller ? '<span class="tag p">' + T("best") + "</span>" : i.chef_special ? '<span class="tag p">' + T("chef") + "</span>" : "");
    const was = fromWas(i), now = fromPrice(i);
    return '<div class="dish' + (i.sold_out ? " soldout" : "") + '" data-item="' + esc(i.id) + '" role="button" tabindex="0"><div class="pic">' + img(i) + (i.sold_out ? "" : label) + '</div><div class="nm">' + esc(i.name) + '</div><div class="ft">' +
      (i.sold_out ? '<span class="tag n">' + T("sold_out") + "</span>" : '<div class="pw">' + (i.variants.length ? "<small>" + T("from") + "</small>" : "") + "<div>" + priceBig(now, was > now ? "off" : "") + (was > now ? "<s>" + money(was).replace(/^\S+ /, "") + "</s>" : "") + "</div></div>" + addBtn(i)) + "</div></div>";
  }

  // ---------------- live order (tracker) ----------------
  const CLOSED = ["delivered", "rejected", "cancelled"];
  function liveStrip() {
    const o = live.find(isActive);
    if (!o) return "";
    return '<button class="strip live" data-go="track"><span class="pulse"></span><span class="t"><b>' + esc(o.code) + " · " + esc(stepLabel(o)) + "</b><small>" + esc(liveHint(o)) + "</small></span>" + ic("next", 18) + "</button>";
  }
  function stepLabel(o) {
    if (o.status === "ready") return o.fulfillment === "pickup" ? t("s_ready_pickup") : t("s_ready");
    if (o.status === "delivered") return o.fulfillment === "pickup" ? t("s_picked_up") : t("s_delivered");
    if (o.status === "rejected" || o.status === "cancelled") return t("s_cancelled");
    if (o.status === "new" && o.scheduled_for) return t("s_scheduled");
    return t({ new: "s_new", accepted: "s_accepted", out_for_delivery: "s_out" }[o.status] || o.status);
  }
  function liveHint(o) {
    if (o.scheduled_for && (o.status === "new" || (o.status === "accepted" && !o.eta))) return t("hint_sched", { when: whenText(o.scheduled_for) });
    if (o.status === "new") return t("hint_new");
    if (o.status === "accepted" && o.eta && o.accepted) return t("hint_ready_around", { t: clock(o.accepted + o.eta * 60) });
    if (o.status === "ready") return o.fulfillment === "pickup" ? t("hint_come") : t("hint_wait_rider");
    if (o.status === "out_for_delivery") return t("hint_rider_way", { name: o.rider_name || t("your_rider_n") });
    return "";
  }
  // The tracker: the app asks "anything new since version v?" and the server answers the moment an order
  // changes (or after `wait` seconds). One request at a time: a newer look stops the waiting one.
  // An answer that left before the customer's last action (cancel, rating) is thrown away.
  async function loadLive(wait) {
    if (!initData) return "err";
    if (liveCtl) liveCtl.abort();
    const ctl = window.AbortController ? new AbortController() : null;
    liveCtl = ctl;
    const seq = ++liveSeq, gen = liveGen;
    let r = null;
    try { r = await api("/api/my-orders", wait && liveV != null ? { since: liveV, wait } : {}, wait ? (wait + 15) * 1000 : 15000, ctl && ctl.signal); } catch (e) { r = null; }
    if (liveCtl === ctl) liveCtl = null;
    if (seq !== liveSeq) return "old";   // a newer look took over
    if (!r && view === "track" && !trackSig) {   // offline: show what we have rather than "Loading…" forever
      if (live.length) renderTrack(true);
      else { const em = $(".empty"); if (em) em.textContent = t("net_err"); }
    }
    if (!r) return "err";
    if (gen !== liveGen) return "old";
    if (r.v != null) liveV = r.v;
    if (r.cfg != null) { const was = cfgV; cfgV = r.cfg; if (was != null && was !== r.cfg) shopChanged(); }
    if (r.same) return "same";   // nothing new: keep what's on screen
    setLive(r.orders || []);
    return "ok";
  }
  // the last orders, kept on the phone: the tracking strip shows the moment the app opens
  const LIVE_KEY = "k1_live_" + ((tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) || "");
  function cacheLive() {
    try {
      const keep = live.filter((o) => !CLOSED.includes(o.status)).map((o) => ({ id: o.id, code: o.code, status: o.status, fulfillment: o.fulfillment,
        scheduled_for: o.scheduled_for, eta: o.eta, accepted: o.accepted, rider_name: o.rider_name }));
      if (keep.length) store.set(LIVE_KEY, JSON.stringify({ at: Date.now(), orders: keep })); else store.remove(LIVE_KEY);
    } catch (e) {}
  }
  function cachedLive() {
    try {
      const c = JSON.parse(store.get(LIVE_KEY) || "null");
      return c && Array.isArray(c.orders) && Date.now() - c.at < 6 * 3600000 ? c.orders : [];
    } catch (e) { return []; }
  }
  function setLive(orders) {
    live = orders; liveAt = Date.now(); cacheLive();
    const sig = JSON.stringify(live);
    const changed = sig !== liveSig; liveSig = sig;
    if (view === "track") { if (changed || trackSig !== sig) renderTrack(); }
    else if (view === "home" && changed && !take) {
      const old = $(".live"), fresh_ = liveStrip(), box = $(".notes");
      if (old) old.outerHTML = fresh_ || ""; else if (fresh_ && box) box.insertAdjacentHTML("beforeend", fresh_);
    } else if (view === "history" && changed) renderHistory();
  }
  // the loop: one waiting request after another while the tracker or the menu is on screen
  function schedLive(delay) {
    clearTimeout(liveTimer);
    if (!initData) return;
    const my = ++liveLoop;
    liveTimer = setTimeout(async () => {
      if (my !== liveLoop) return;
      if (document.hidden || !(["track", "history", "profile"].includes(view) || onShop())) return schedLive(5000);
      // the rider's dot on the map moves on its own: then a fresh look every 5 s at the latest
      const t0 = Date.now(), had = liveV;
      const res = await loadLive(view === "track" && live.some((o) => o.status === "out_for_delivery") ? 5 : 25);
      // answered at once with nothing new: the server is too busy to hold the request, so don't hammer it
      const brushed = res !== "err" && Date.now() - t0 < 1000 && had != null && liveV === had;
      if (my === liveLoop) schedLive(res === "err" ? 5000 : brushed ? 3000 + Math.random() * 2000 : 250);
    }, delay == null ? 250 : delay);
  }
  function kickLive() { liveLoop++; clearTimeout(liveTimer); loadLive().finally(() => schedLive()); }
  function stopLive() { liveLoop++; clearTimeout(liveTimer); if (liveCtl) liveCtl.abort(); }
  function stars(kind, id, value) {
    return '<div class="stars" role="group">' + [1, 2, 3, 4, 5].map((n) => '<button data-rate="' + kind + '" data-id="' + id + '" data-n="' + n + '" aria-label="' + T("star_n", { n }) + '" aria-pressed="' + !!(value && n <= value) + '" class="' + (value && n <= value ? "on" : "") + '"' + (value ? " disabled" : "") + ">" + ic("star", 34) + "</button>").join("") + "</div>";
  }
  const STEP_TAG = { new: "waiting", accepted: "cook", ready: "ready", out_for_delivery: "out", delivered: "done", rejected: "stop", cancelled: "stop" };
  const statusTag = (o) => '<span class="tag st-' + (STEP_TAG[o.status] || "done") + '">' + esc(stepLabel(o)) + "</span>";
  const info = (icon, label, value, cls) => '<div class="info"><span class="ci bg">' + ic(icon) + "</span><div><small>" + label + '</small><b class="' + (cls || "") + '">' + value + "</b></div></div>";
  function renderTrack(stale) {
    view = "track"; syncBack();
    const o = live.find((x) => x.id === trackId) || live[0];
    if (!stale && Date.now() - liveAt > 15000) {   // what we have may be old: wait for the first fresh answer
      trackSig = "";
      $("#app").innerHTML = pageHead(t("your_order"), "home") + '<p class="empty">' + T("loading") + "</p></div>" + nav("track");
      return;
    }
    trackSig = liveSig;
    dropMaps(o ? "track:" + o.id : "");
    if (!o) { $("#app").innerHTML = pageHead(t("your_order"), "home") + emptyBox(T("no_orders"), T("empty_s"), true) + "</div>" + nav("track"); return; }
    const pickup = o.fulfillment !== "delivery";
    const steps = pickup ? ["new", "accepted", "ready", "delivered"] : ["new", "accepted", "ready", "out_for_delivery", "delivered"];
    const at = steps.indexOf(o.status), over = o.status === "delivered";
    const names = { new: t("s_placed_long"), accepted: t("s_accepted"), ready: pickup ? t("s_ready_pickup") : t("s_packed"), out_for_delivery: t("s_out"), delivered: pickup ? t("s_picked_up") : t("s_delivered") };
    const times = { new: o.created, accepted: o.accepted, ready: o.ready, out_for_delivery: o.out, delivered: o.done };
    const stopped = o.status === "rejected" || o.status === "cancelled";
    const refund = o.paid || (o.payment || "").startsWith("transfer");
    const stepper = stopped ? "<p>" + (o.status === "cancelled" ? T("cancelled_msg") : T("rejected_msg")) + " " + (refund ? T("refund") + " " : "") + (o.status === "rejected" ? T("call_us") : "") + "</p>" +
      (o.status === "rejected" && o.reject_reason ? "<p><b>" + T("reason_l") + ":</b> " + esc(o.reject_reason) + "</p>" : "") :
      '<div class="steps">' + steps.map((st, n) => {
        const past = n < at || over || (n === 0 && at === 0);   // "placed" is done the moment there's an order
        return '<div class="step' + (past ? " past" : n === at ? " now" : "") + '"><i>' + (past ? ic("check", 14) : "") + "</i><b>" + esc(names[st]) + "</b><small>" +
          (times[st] && n <= at ? clock(times[st]) : n === at + 1 && st === "ready" && o.eta && o.accepted ? T("around", { t: clock(o.accepted + o.eta * 60) }) : "") + "</small></div>";
      }).join("") + "</div>";
    const out = o.status === "out_for_delivery", trip = o.trip && o.trip.km != null ? o.trip : null;
    const showMap = !stopped && !pickup && (out || o.status === "ready") && (o.lat != null || o.rider_pos);
    // the rider bringing it, from the moment one takes the order: name, number, and a button to call
    const tel = (o.rider_phone || "").replace(/[^\d+]/g, "");
    const initials = (o.rider_name || "").split(/\s+/).map((w) => w[0] || "").join("").slice(0, 2).toUpperCase();
    const riderRow = !stopped && !over && !pickup && o.rider_name ? '<div class="rider"><span class="av">' + esc(initials) + '</span><div class="t"><b>' + esc(o.rider_name) + "</b><small>" + T("rider_label") + "</small></div>" +
      (M.bot_username ? rnd("chat", T("msg_shop"), 'data-talk="1"', "b lg") : "") + (tel ? '<a class="rnd p lg" href="tel:' + esc(tel) + '" aria-label="' + T("call") + '">' + ic("phone") + "</a>" : "") + "</div>" : "";
    const where = !pickup && !stopped && (o.address || o.lat != null) ? info("pin", T("your_address"), esc(o.address || t("pinned"))) : "";
    const code = o.drop_code && !pickup && !stopped && !over ? info("lock", T("drop_code_h") + " · " + T("drop_code_short"), esc(o.drop_code), "code") : "";
    const bill = '<div class="bill">' + (o.lines || []).map((l) => sum(l.qty + " × " + esc(l.name), money(l.total))).join("") + packRows(o.pack) +
      (!pickup && o.delivery_fee ? sum(T("delivery_l"), money(o.delivery_fee)) : "") + (o.discount ? sum(T("discount"), "−" + money(o.discount), "disc") : "") + sum(T("total"), money(o.total), "total") + "</div>";
    const rate = over ? '<div class="card"><h3>' + T("rate_food") + "</h3>" + stars("food", o.id, o.rating) +
      (!pickup && o.rider_name ? "<h3>" + T("rate_rider", { name: o.rider_name.split(" ")[0] }) + "</h3>" + stars("rider", o.id, o.rider_rating) : "") +
      (o.feedback ? '<p class="said">“' + esc(o.feedback) + "”</p>" : '<button class="link" data-rsopen="1">' + T("rs_more") + "</button>") + "</div>" : "";
    const cancel = o.can_cancel ? '<button class="btn d block" data-cancel="' + o.id + '">' + ic("x", 18) + T("cancel_order") + '</button><p class="hint mid">' + T("cancel_until") + "</p>" : "";
    if (showMap) {
      $("#app").innerHTML = '<div class="tmap"><div id="track-slot" class="map-slot"></div><div class="over">' + rnd("back", T("back_aria"), 'data-go="home"') + '<div class="float"><b>' +
        (trip ? T("on_way_km", { km: kmText(trip.km) }) : esc(stepLabel(o))) + "</b><small>" + T("order_n", { code: o.code }) + "</small></div></div></div>" +
        '<div class="tsheet"><h1>' + (trip ? T("min_left", { n: trip.min }) : esc(out && !o.rider_pos ? t("wait_loc") : liveHint(o) || stepLabel(o))) + "</h1>" + riderRow + where + code + '<div class="hr"></div>' + stepper + '<div class="hr"></div>' + bill + cancel + "</div>" + nav("track");
      drawTrack(o).catch(() => {});
      return;
    }
    $("#app").innerHTML = pageHead(t("order_n", { code: o.code }), "home") +
      '<div class="card"><div class="row between">' + statusTag(o) + '<small class="mut">' + T("placed_at", { t: clock(o.created) }) + '</small></div><h1 class="big">' + esc(liveHint(o) || (over ? t("enjoy") : stepLabel(o))) + "</h1>" + (o.status === "new" ? '<p class="mut">' + T("usually") + "</p>" : "") + riderRow + "</div>" +
      (where || code ? '<div class="card">' + where + code + "</div>" : "") + '<div class="card">' + stepper + "</div>" + rate + '<div class="card">' + bill + "</div>" + cancel + "</div>" + nav("track");
  }
  async function drawTrack(o) {
    const m = await mountMap("track-slot", "track:" + o.id);
    if (!m) return;
    const pts = [];
    const shop = o.shop ? [o.shop.lat, o.shop.lon] : null;
    if (shop) { mark(m, "shop", shop, "shop", '<img src="/assets/brand/mark.svg" alt="">'); pts.push(shop); }
    if (o.lat != null) { mark(m, "home", [o.lat, o.lon], "home", ic("home", 22), t("you")); pts.push([o.lat, o.lon]); }
    if (o.rider_pos) { mark(m, "rider", [o.rider_pos.lat, o.rider_pos.lon], "rider", ic("bike", 22), (o.rider_name || t("rider_m")).split(" ")[0]); pts.push([o.rider_pos.lat, o.rider_pos.lon]); }
    sweep(m);
    fit(m, o.rider_pos ? pts.filter((p) => p !== shop) : pts);
  }

  // ---------------- past orders ----------------
  async function loadHist() {
    if (loadHist.busy || !initData) return;
    loadHist.busy = true;
    try { hist = (await api("/api/history", {})).orders || []; } catch (e) { histErr = true; }
    loadHist.busy = false;
  }
  function renderHistory() {
    view = "history"; syncBack();
    const now = live.filter((o) => isActive(o) && o.lines);
    const card = (o, active) => {
      const day = new Date((o.created + TZ() * 3600) * 1000).toLocaleDateString(lang === "en" ? "en-GB" : lang, { day: "numeric", month: "short", timeZone: "UTC" });
      const pics = o.lines.map((l) => { const r = l.key && resolve(l.key); return r ? '<span class="disc sm">' + img(r.item) + "</span>" : ""; }).filter(Boolean).slice(0, 3).join("");
      return '<div class="card hist"><div class="row"><b class="grow">' + esc(o.code) + '</b><small class="mut">' + esc(day) + "</small>" + statusTag(o) + "</div>" +
        '<div class="row pics">' + pics + '<span class="names">' + o.lines.map((l) => '<span class="' + (active || l.available ? "" : "gone") + '">' + l.qty + " × " + esc(l.name) + "</span>").join(", ") + "</span></div>" +
        '<div class="row"><b class="grow tot">' + money(o.total) + (o.rating ? ' <span class="gold">' + ic("star", 15) + "</span> " + o.rating : "") + "</b>" +
        (active ? '<button class="btn t s" data-trackid="' + o.id + '">' + T("track") + "</button>" : o.lines.some((l) => l.available) ? '<button class="btn s" data-again="' + o.id + '">' + T("order_again") + "</button>" : "") + "</div></div>";
    };
    const past = (hist || []).filter((o) => !now.some((x) => x.id === o.id));
    const body = now.map((o) => card(o, true)).join("") + past.map((o) => card(o, false)).join("");
    const wait = hist === null ? (histErr ? '<p class="empty">' + T("hist_fail") + '</p><button class="btn block" data-histretry="1">' + ic("refresh", 18) + T("retry") + "</button>" : initData ? '<p class="empty">' + T("loading") + "</p>" : "") : "";
    $("#app").innerHTML = pageHead(t("history"), "home") + body + wait + (body || wait ? "" : emptyBox(T("no_history"), T("empty_s"), true)) + "</div>" + nav("history");
    if (hist === null && !histErr && initData) loadHist().then(() => { if (view === "history") renderHistory(); });
  }
  function orderAgain(id) {
    const o = (hist || []).find((x) => x.id === Number(id));
    if (!o) return;
    let missing = o.missing > 0;
    for (const l of o.lines) {
      if (l.available && resolve(l.key)) add(l.key, l.qty); else missing = true;
    }
    if (missing) toast(t("reorder_missing"));
    haptic("ok");
    go("cart");
  }


  // cheap update after add/remove, without rebuilding the page (keeps scroll position)
  function refreshMenuBits() {
    if (take && view === "menu") return takeBits();
    document.querySelectorAll(".add[data-quick]").forEach((el) => {
      const q = itemQty(el.dataset.quick);
      let b = $(".badge", el);
      if (q && !b) { b = document.createElement("b"); b.className = "badge inv"; el.append(b); }
      if (b) { if (q) b.textContent = q; else b.remove(); }
    });
    document.querySelectorAll(".cart-btn").forEach((el) => { el.innerHTML = ic("cart") + badge(count()); });
  }

  // search: show / hide what's already on the page (the input itself is never rebuilt)
  function bindHero() {
    const el = $("#hero");
    if (el) el.addEventListener("scroll", () => {
      const n = Math.round(el.scrollLeft / el.clientWidth);
      document.querySelectorAll("#dots i").forEach((d, k) => d.classList.toggle("on", k === n));
      el.querySelectorAll(".slide").forEach((sl, k) => {
        const im = k <= n + 2 && sl.querySelector("img[data-hero]");
        if (im) { im.src = im.getAttribute("data-hero"); im.removeAttribute("data-hero"); }
      });
    }, { passive: true });
    const second = el && el.querySelector("img[data-hero]");   // the next one is ready before the swipe
    if (second) { second.src = second.getAttribute("data-hero"); second.removeAttribute("data-hero"); }
  }
  function bindMenu() {
    // past the round pictures, the sections stay in reach as a row under the title; the one on screen is lit
    const bar = $("#subcats"), secs = [...document.querySelectorAll(".section")], all = [...document.querySelectorAll("[data-cat]")];
    const onScroll = () => {
      const big = $(".caps");
      bar.classList.toggle("show", !!big && big.getBoundingClientRect().bottom < 130);
      let cur = secs[0];
      for (const s of secs) if (s.getBoundingClientRect().top < 210) cur = s;
      if (!cur) return;
      const id = cur.id.slice(4);
      all.forEach((c) => {
        const on = c.dataset.cat === id;
        if (on && !c.classList.contains("on") && c.parentNode === bar) bar.scrollTo({ left: c.offsetLeft - 60, behavior: "smooth" });
        c.classList.toggle("on", on);
      });
    };
    window.onscroll = onScroll;
    onScroll();
  }

  // ---------------- "how was it?" pop-up ----------------
  // Comes up once they've likely finished eating (the server says when: `due`), or when they arrive from the
  // "Tell us more" button. Stars for the food and the rider, quick tags about the rider, a few words.
  const GOOD_TAGS = ["on_time", "friendly", "careful"], BAD_TAGS = ["late", "rude", "cold", "lost"];
  let rs = null;   // { o, food, rider, tags: Set, text, sent }
  function maybeAskRating(force) {
    const o = me.toRate;
    if (!o) { if (force) { const l = live[0]; if (l && l.status === "delivered") openRating(l); } return; }
    const unrated = !o.rating || (o.rider_name && !o.rider_rating);
    if (force || (o.due && unrated && !store.get("k1_rs_skip_" + o.id))) { setTimeout(() => { if (!sheetItem && (force || view === "home")) openRating(o); }, force ? 300 : 1200); return true; }
    return false;
  }

  // ---------------- the shop's pop-up: holiday offers, new dishes, news ----------------
  // In the middle of the screen every time the app is opened.
  // mode: undefined = on opening the app, "again" = from the pill, "preview" = the staff checking it
  function showAnnouncement(a, mode) {
    a = a || (M && M.announcement);
    const preview = mode === "preview";
    if (!a || $("#ann")) return;
    if (!mode) {
      if (view !== "home" || sheetItem) return;
    }
    const cat = a.action && a.action.indexOf("cat:") === 0 ? (M.categories || []).find((c) => c.id === a.action.slice(4)) : null;
    const cta = a.action === "code" && a.code ? T("ann_use") : cat ? T("ann_see", { name: cat.name }) : T("ann_order");
    const until = a.until ? '<span class="tag">' + T("ann_until", { d: new Date(a.until * 1000).toLocaleDateString(lang === "en" ? "en-GB" : lang, { weekday: "short", day: "numeric", month: "short" }) }) + "</span>" : "";
    // no picture of its own: the section it points at, or a best seller
    const pick = cat ? M.items.find((i) => i.category === cat.id && i.image) : showcase(1)[0];
    const pic = a.image || (pick && pick.image) || "";
    const el = document.createElement("div");
    el.id = "ann"; el.className = "ann-wrap";
    el.innerHTML = '<div class="ann ann-' + esc(a.theme) + '" role="dialog" aria-modal="true" aria-label="' + esc(a.title) + '">' +
      '<div class="ann-top"><svg viewBox="0 0 342 230" preserveAspectRatio="none" aria-hidden="true"><path d="M210 0H342V230H262L150 112Z" fill="currentColor"/></svg>' +
        (pic ? '<span class="ann-pic"><img src="' + esc(pic) + '" alt=""></span>' : "") + rnd("x", T("close"), 'data-annclose="1"', "ann-x") + "</div>" +
      '<div class="ann-body">' + until + "<h2>" + esc(a.title) + "</h2>" + (a.text ? "<p>" + esc(a.text) + "</p>" : "") +
      (a.code ? '<div class="ann-code"><b>' + esc(a.code) + "</b>" + (a.offer ? "<small>" + T("ann_off", { offer: a.offer }) + "</small>" : "") + ic("tag") + "</div>" : "") +
      '<button class="btn block" data-anngo="' + esc(a.action || "menu") + '" data-code="' + esc(a.code || "") + '"' + (preview ? ' data-preview="1"' : "") + ">" + cta + "</button></div></div>";
    document.body.appendChild(el);
    el.addEventListener("click", (e) => { if (e.target === el) closeAnnouncement(); });
    try { $(".ann-x", el).focus({ preventScroll: true }); } catch (e) {}
    haptic("light");
  }
  function closeAnnouncement() { const el = $("#ann"); if (el) { el.classList.add("out"); setTimeout(() => el.remove(), 180); } }
  function openRating(o) {
    rs = { o, food: o.rating || 0, rider: o.rider_rating || 0, tags: new Set(), text: "", sent: false };
    openSheetHtml(rateSheet(), { rating: true });
    haptic("light");
  }
  function rsStars(kind, value, locked) {
    return '<div class="stars" role="group">' + [1, 2, 3, 4, 5].map((n) => '<button data-rs="' + kind + '" data-n="' + n + '" aria-label="' + T("star_n", { n }) +
      '" aria-pressed="' + (n <= value) + '" class="' + (n <= value ? "on" : "") + '"' + (locked ? " disabled" : "") + ">" + ic("star", 36) + "</button>").join("") + "</div>";
  }
  function rateSheet() {
    const o = rs.o;
    if (rs.sent) return '<div class="center"><span class="tick">' + ic("check", 36) + "</span><h1>" + T("rs_thanks") + '</h1><button class="btn block" data-rsclose="1">OK</button></div>';
    const dishes = (o.lines || []).map((l) => l.qty + " × " + esc(l.name)).join(", ");
    const riderName = o.rider_name ? o.rider_name.split(" ")[0] : "";
    const tagSet = rs.rider ? (rs.rider >= 4 ? GOOD_TAGS : BAD_TAGS) : [];
    return '<b class="kick">' + T("order_n", { code: o.code }) + "</b><h1>" + T("rs_title") + "</h1>" + (dishes ? '<p class="mut">' + dishes + "</p>" : "") +
      "<h3>" + T("rate_food") + "</h3>" + rsStars("food", rs.food, !!o.rating) +
      (riderName ? "<h3>" + T("rate_rider", { name: riderName }) + "</h3>" + rsStars("rider", rs.rider, !!o.rider_rating) : "") +
      (tagSet.length ? '<div class="wrap">' + tagSet.map((k) => '<button class="pill' + (rs.tags.has(k) ? " on" : " bg") + '" data-rtag="' + k + '" aria-pressed="' + rs.tags.has(k) + '">' + T("tg_" + k) + "</button>").join("") + "</div>" : "") +
      '<textarea class="field" id="rs-text" rows="3" maxlength="500" placeholder="' + T("rs_ph") + '">' + esc(rs.text) + "</textarea>" +
      '<button class="btn block" data-rsend="1">' + T("rs_send") + '</button><button class="link mid" data-rsskip="1">' + T("rs_skip") + "</button>";
  }
  function repaintRating() { const ta = $("#rs-text"); if (ta) rs.text = ta.value; $("#sheet").innerHTML = '<div class="grab"></div>' + rateSheet(); }
  async function sendRating(btn) {
    const ta = $("#rs-text"); if (ta) rs.text = ta.value;
    const o = rs.o, body = { id: o.id };
    if (rs.food && !o.rating) body.food = rs.food;
    if (rs.rider && !o.rider_rating) body.rider = rs.rider;
    if (rs.text.trim()) body.feedback = rs.text.trim();
    if (rs.tags.size) body.tags = [...rs.tags];
    if (Object.keys(body).length === 1) { toast(t("rs_pick")); return; }
    btn.disabled = true;
    try {
      const r = await api("/api/rate", body);
      liveGen++;
      const l = live.find((x) => x.id === o.id);
      if (l) { l.rating = r.rating; l.rider_rating = r.rider_rating; l.feedback = r.feedback; }
      me.toRate = null; rs.sent = true; haptic("ok"); repaintRating();
      if (view === "track") renderTrack(true);
    } catch (err) { btn.disabled = false; toast(err.message); }
  }

  // ---------------- sheets ----------------
  // show the sheet as a dialog and move focus into it (a button, so no keyboard pops up)
  function showSheet() {
    const sh = $("#sheet");
    sh.hidden = false; $("#sheet-backdrop").hidden = false;
    const first = sh.querySelector("button:not([disabled]), [href], select");
    try { (first || sh).focus({ preventScroll: true }); } catch (e) {}
  }
  function openSheetHtml(html, state, cls) {
    $("#sheet").className = "sheet " + (cls || "");
    $("#sheet").innerHTML = (cls === "full" ? "" : '<div class="grab"></div>') + html;
    sheetItem = state || { other: true };
    showSheet();
    syncBack();
  }
  function openSheet(id, variant) {
    const it = items[id];
    if (!it) return;
    $("#sheet").className = "sheet";
    sheetItem = { it, variant: variant || (it.variants[0] && it.variants[0].id) || "", qty: 1 };
    renderSheet();
    showSheet();
    syncBack();
    haptic("light");
  }
  function closeSheet() {
    if (rs && !rs.sent && sheetItem && sheetItem.rating) store.set("k1_rs_skip_" + rs.o.id, "1");   // closed: don't pop up again
    if (sheetItem && sheetItem.rating) rs = null;
    $("#sheet").hidden = true; $("#sheet-backdrop").hidden = true; sheetItem = null; syncBack(); }
  function renderSheet() {
    const { it, variant, qty } = sheetItem;
    const price = it.variants.length ? it.variants.find((v) => v.id === variant).price : it.price;
    const c = catOf(it);
    $("#sheet").innerHTML = '<div class="grab"></div><div class="stage">' + img(it, "", "full") + rnd("x", T("close"), 'data-closesheet="1"') + "</div>" +
      '<div class="wrap">' + (c.name ? '<span class="tag">' + esc(c.name) + "</span>" : "") + (it.best_seller ? '<span class="tag p">' + T("best_seller") + "</span>" : "") + (it.chef_special ? '<span class="tag p">' + T("chef_special") + "</span>" : "") + offTag(it) + "</div>" +
      "<h1>" + esc(it.name) + "</h1>" + (it.desc ? '<p class="mut">' + esc(it.desc) + "</p>" : "") +
      (it.variants.length ? '<div class="sizes">' + it.variants.map((v) => '<button data-variant="' + esc(v.id) + '" aria-pressed="' + (v.id === variant) + '" class="' + (v.id === variant ? "on" : "") + '"><b>' + esc(v.name) + "</b><span>" + (v.was && v.was > v.price ? "<s>" + money(v.was) + "</s> " : "") + money(v.price) + "</span></button>").join("") + "</div>"
        : fromWas(it) > price ? '<p class="price big">' + priceHtml(it) + "</p>" : "") +
      '<div class="row buy">' + (it.sold_out ? '<button class="btn block" disabled>' + T("sold_today") + "</button>" :
        '<div class="qty">' + rnd("minus", T("less"), 'data-sq="-1"', "b sm") + '<span aria-live="polite">' + qty + "</span>" + rnd("plus", T("more"), 'data-sq="1"', "t sm") + '</div><button class="btn grow" id="sheet-add">' + T("add_btn") + " · " + money(price * qty) + "</button>") + "</div>";
  }
  function langSheet() {
    openSheetHtml("<h1>" + T("language") + '</h1><div class="langs">' + I.LANGS.map((l) =>
      '<button class="' + (l === lang ? "on" : "") + '" data-setlang="' + l + '" lang="' + l + '"><span>' + esc(I.NAMES[l]) + "</span>" + (l === lang ? ic("check") : "") + "</button>").join("") + "</div>");
  }
  function setLang(l) {
    lang = I.pick(l);
    store.set("k1_lang", lang);
    document.documentElement.lang = lang;
    if (initData) api("/api/lang", { lang }).catch(() => {});
    closeSheet();
    if (view === "staff" && lang !== "en" && !window.K1_STAFF_I18N) {   // the team screens' words, then the screen again
      const w = document.createElement("script"); w.src = "/app/static/staff_i18n.js?v=" + VER;
      w.onload = () => { if (view === "staff") go("staff"); }; document.body.appendChild(w);
    }
    go(["cart", "track", "history", "chapa", "rider", "build", "staff", "menu", "search", "profile"].includes(view) ? view : "home");
  }

  // ---------------- render: cart / checkout ----------------
  function payments() {
    const pays = [];
    const q = fresh();
    const restricted = form.when || (discount() && !(q && q.promo === "LOYALTY"));   // the loyalty reward works with card too
    if (M.payments.cash) pays.push({ id: "cash", ic: "cash", t: t("cash"), s: form.fulfillment === "delivery" ? t("cash_rider") : t("cash_pickup") });
    if (take) {   // a phone order: cash, or a transfer the caller sends us a screenshot of
      M.payments.transfers.forEach((a) => pays.push({ id: "tr:" + a.index, ic: "mobile", t: a.name, s: "" }));
      return pays;
    }
    if (M.payments.chapa) pays.push({ id: "chapa", ic: "globe", t: t("chapa"), s: t("chapa_s") });
    M.payments.transfers.forEach((a) => pays.push({ id: "tr:" + a.index, ic: a.kind === "telebirr" || /birr|pesa|wallet|tele/i.test(a.name) ? "mobile" : "card", t: a.name, s: t("transfer_to", { acc: a.account }) }));
    if (M.payments.card && !restricted) pays.push({ id: "card", ic: "card", t: t("card"), s: t("card_s") });
    return pays;
  }
  const radio = (attrs, icon, title, text, on) => '<button class="radio' + (on ? " on" : "") + '" ' + attrs + ' role="radio" aria-checked="' + !!on + '">' + (icon ? '<span class="ci">' + ic(icon) + "</span>" : "") + '<span class="t"><b>' + title + "</b>" + (text ? "<small>" + text + "</small>" : "") + '</span><i class="dot"></i></button>';
  const PLACE_IC = { home: "home", work: "bag", other: "pin" };
  function placesRow() {
    const ps = me.places || {};
    const keys = ["home", "work", "other"].filter((k) => ps[k]);
    const on = (p) => (p.lat != null ? p.lat === form.lat && p.lon === form.lon : !!p.address && p.address === form.address);
    const canSave = initData && (form.lat != null || form.address.trim());
    const showSave = canSave && !keys.some((k) => on(ps[k]));
    if (!keys.length && !showSave) return "";
    return '<div class="scroll in">' + keys.map((k) => '<button class="pill' + (on(ps[k]) ? " on" : " bg") + '" data-place="' + k + '">' + ic(PLACE_IC[k], 16) + T(k) + "</button>").join("") +
      (showSave ? '<button class="pill bg" data-saveplace="1">' + ic("plus", 16) + T("save_place") + "</button>" : "") + "</div>";
  }
  function whenCard() {
    if (!M.schedule) return "";
    const ss = slots();
    const shut = !!M.open_info && M.open_info.manual === false;   // switched closed by hand: no orders for later either
    if (shut || (form.when && !ss.includes(form.when))) form.when = null;
    const forced = laterOnly();
    if (forced && !form.when && ss.length) form.when = ss[0];
    const later = !!form.when;
    return '<div class="card"><h3>' + T("when_h") + '</h3><div class="seg">' +
      '<button data-when="now" class="' + (later ? "" : "on") + '"' + (forced ? " disabled" : "") + ">" + T("asap") + "</button>" +
      '<button data-when="later" class="' + (later ? "on" : "") + '"' + (ss.length && !shut ? "" : " disabled") + ">" + T("later") + "</button></div>" +
      (later ? '<label class="fld">' + ic("clock", 18) + '<select id="when" aria-label="' + T("pick_time") + '">' + ss.map((s) => '<option value="' + s + '"' + (s === form.when ? " selected" : "") + ">" + esc(whenText(s)) + "</option>").join("") + "</select>" + ic("down", 16) + "</label>" : "") + "</div>";
  }
  function promoNote() {
    const q = fresh();
    if (!q) return "";
    if (q.promo_error) return '<p class="pnote bad">' + ic("alert", 18) + "<span>" + esc(q.promo_error) + "</span></p>";
    if (q.promo === "LOYALTY") return '<p class="pnote ok">' + ic("gift", 18) + "<span>" + T("loyalty_used", { amt: money(q.discount) }) + "</span></p>";
    if (q.promo && q.discount) return '<p class="pnote ok">' + ic("tag", 18) + "<span>" + T("promo_ok", { code: q.promo, amt: money(q.discount) }) + "</span></p>";
    return "";
  }
  function promoCard() {
    if (!initData) return "";
    return '<div class="card"><h3>' + T("promo_h") + '</h3><div class="row"><label class="fld grow">' + ic("tag", 18) + '<input id="promo" autocapitalize="characters" autocomplete="off" aria-label="' + T("promo_h") + '" placeholder="' + T("promo_ph") + '" value="' + esc(form.promo) + '"' + (form.promo ? " readonly" : "") + "></label>" +
      (form.promo ? '<button class="btn t s" data-promo="clear">' + T("remove") + "</button>" : '<button class="btn t s" data-promo="apply">' + T("apply") + "</button>") + "</div>" +
      '<div id="promo-note">' + promoNote() + "</div></div>";
  }
  // the bill as data: what the customer is about to pay, line by line (kept for the receipt and done screens)
  function currentBill() {
    const q = fresh();
    const pay = payments().find((p) => p.id === form.payment);
    return { lines: lines().map((l) => ({ name: l.r.name, qty: l.qty, total: l.r.price * l.qty })), subtotal: subtotal(), pack: packLines(),
      delivery: form.fulfillment === "delivery", dinein: form.fulfillment === "dinein", fee: fee(), km: q && q.km != null ? q.km : null, discount: discount(), total: total(),
      when: form.when || null, pay: pay ? pay.t : "" };
  }
  // every dish, each box and foil, delivery, discount, the total, and how it's paid
  function billHTML(b) {
    const km = b.delivery && b.km != null ? ", " + esc(kmText(b.km)) : "";
    const sub = b.subtotal != null ? b.subtotal : (b.lines || []).reduce((a, l) => a + l.total, 0);
    return "<h3>" + T("bill_h") + '</h3><div class="bill">' + (b.lines || []).map((l) => sum(l.qty + " × " + esc(l.name), money(l.total))).join("") +
      sum(T("subtotal"), money(sub)) + packRows(b.pack) +
      (b.dinein ? "" : sum((b.delivery ? T("delivery_l") : T("pickup_l")) + km, b.fee ? money(b.fee) : '<span class="free">' + T("free") + "</span>")) +
      (b.discount ? sum(T("discount"), "−" + money(b.discount), "disc") : "") +
      (b.when ? sum(T("sched_line", { when: whenText(b.when) }), "") : "") + (b.pay ? sum(T("bill_pay"), esc(b.pay)) : "") + sum(T("total"), money(b.total), "total") + "</div>";
  }
  function sumCard() { return billHTML(currentBill()); }
  function problem() {
    const gone = lines().filter((l) => l.r.item.sold_out);
    const q = fresh();
    if (!me.open && !form.when) return t("not_taking");
    if (gone.length) return t("sold_out_list", { list: gone.map((l) => l.r.name).join(", ") });
    if (q && form.fulfillment === "delivery" && q.error) return q.error;
    if (q && q.promo_error) return q.promo_error;
    return "";
  }
  // an error from placing the order stays on screen until the order itself changes
  function errSig() { return JSON.stringify([quoteBody(), form.payment, form.when, form.address, form.phone]); }
  function showOrderErr(msg) { orderErr = { msg, sig: errSig() }; cartBits(); }
  // the parts of the checkout that change with the price, updated in place (keeps the keyboard where it is)
  function cartBits() {
    const s = $("#sum-card"); if (s) s.innerHTML = sumCard();
    const big = $(".sumbig"); if (big) big.textContent = money(total());
    const pn = $("#promo-note"); if (pn) pn.innerHTML = promoNote();
    const err = $("#err"), p = take && !count() ? "" : problem();
    const shown = p || (orderErr && orderErr.sig === errSig() ? orderErr.msg : "");
    if (err && !placing) { err.textContent = shown; err.hidden = !shown; }
    const b = $("#place");
    if (b) {
      b.disabled = placing || !!p || !count();
      b.innerHTML = placing ? T("placing") : take ? TS("Send to cashier") + (take === "phone" ? " · " + money(total()) : "") : esc(t(form.when ? "place_later" : "place_order", { total: money(total()) }));
    }
  }
  const qtyBox = (attrs, n) => '<div class="qty">' + rnd("minus", T("less"), attrs + ' data-n="-1"' + (n ? "" : " disabled"), "b sm") + "<span>" + n + "</span>" + rnd("plus", T("more"), attrs + ' data-n="1"', "t sm") + "</div>";
  function cartLinesHtml(ls, more) {
    return '<div class="card rows">' + ls.map((l) => '<div class="cl' + (l.r.item.sold_out ? " gone" : "") + '"><span class="disc">' + img(l.r.item) + '</span><div class="t"><b>' + esc(l.r.name) + "</b>" +
      (l.r.item.sold_out ? '<span class="out">' + T("sold_out_remove") + "</span>" : '<span class="price">' + money(l.r.price * l.qty) + "</span>") + "</div>" + qtyBox('data-line="' + esc(l.key) + '"', l.qty) + "</div>").join("") + (more || "") + "</div>";
  }
  const paysCard = (pays) => '<div class="card" role="radiogroup"><h3>' + T("payment_h") + "</h3>" + pays.map((p) => radio('data-pay="' + esc(p.id) + '"', p.ic, esc(p.t), esc(p.s), p.id === form.payment)).join("") + "</div>";
  const howSeg = () => '<div class="seg">' + ["delivery", "pickup"].map((k) => '<button data-ful="' + k + '" class="' + (form.fulfillment === k ? "on" : "") + '">' + T(k + "_opt") + "</button>").join("") + "</div>";
  // the operator's or waiter's checkout: who it's for, not the team member's own details
  function renderTakeCart() {
    view = "cart";
    const ls = lines();
    if (!ls.length || take === "table") return go("menu");   // a table's order is sent from the list itself
    const pays = payments(), f = form.fulfillment;
    if (!pays.some((p) => p.id === form.payment)) form.payment = pays[0] ? pays[0].id : "";
    $("#app").innerHTML = '<div class="pad docked">' + takeHead(TS("Phone order"), (count() === 1 ? T("item") : T("items", { n: count() })) + ' · <span class="sumbig">' + money(total()) + "</span>") +
      cartLinesHtml(ls, '<button class="btn t block s" data-go="menu">' + ic("plus", 18) + TS("Add more dishes") + "</button>") +
      '<div class="card"><h3>' + TS("Who is it for?") + '</h3><label class="lb">' + TS("Name") + '<input class="field" id="t-name" maxlength="60" placeholder="' + TS("Customer name") + '" value="' + esc(form.name || "") + '"></label>' +
        '<label class="lb">' + TS("Phone") + '<input class="field" id="phone" inputmode="tel" placeholder="09…" value="' + esc(form.phone) + '"></label></div>' +
      '<div class="card"><h3>' + TS("How do they want it?") + "</h3>" + howSeg() +
        (f === "delivery" ? '<label class="lb">' + TS("Address") + '<textarea class="field" id="address" rows="2" placeholder="' + TS("Area, street, gate colour") + '">' + esc(form.address) + "</textarea></label>" +
          (form.lat == null ? '<button class="btn t block s" id="pin-open">' + ic("pin", 18) + TS("Pin it on the map") + "</button>" : pinCard()) : "") + "</div>" +
      '<div class="card"><h3>' + T("payment_h") + '</h3><div class="seg">' + pays.map((p) => '<button data-pay="' + esc(p.id) + '" class="' + (p.id === form.payment ? "on" : "") + '">' + esc(p.t) + "</button>").join("") + "</div>" +
        (form.payment !== "cash" ? '<p class="hint">' + TS("The caller sends the screenshot: add it on the order.") + "</p>" : "") + "</div>" +
      '<div class="card"><h3>' + TS("Kitchen note") + '</h3><textarea class="field" id="notes" rows="2" placeholder="' + T("notes_ph") + '">' + esc(form.notes) + "</textarea></div>" +
      '<div class="card" id="sum-card"></div></div><div class="dock"><div class="err" id="err" hidden></div><button class="btn block" id="place"></button></div>';
    [["notes", "notes"], ["address", "address"], ["phone", "phone"], ["t-name", "name"]].forEach(([id, k]) => {
      const el = $("#" + id); if (el) el.addEventListener("input", () => { form[k] = el.value; save(); });
    });
    save(); cartBits(); refreshQuote();
  }
  async function placeTake() {
    if (placing) return;
    orderErr = null;
    const fail = (m) => { showOrderErr(m); const err = $("#err"); if (err) err.scrollIntoView({ behavior: "smooth", block: "center" }); haptic("heavy"); };
    if (take === "table" && !String(form.table || "").trim()) return fail(TS("Enter the table number."));
    if (take === "phone") {
      if (form.phone.replace(/\D/g, "").length < 9) return fail(TS("Enter the caller's phone number."));
      if (form.fulfillment === "delivery" && !form.address.trim()) {   // the pin is a help; the words are a must
        const box = $("#address"); if (box) box.classList.add("need");
        return fail(TS("Write the address as the caller tells it: area, street, gate colour."));
      }
    }
    placing = true; cartBits();
    const body = { kind: take, cart, fulfillment: form.fulfillment, name: form.name || "", phone: form.phone, address: form.address,
      lat: form.lat, lon: form.lon, notes: form.notes, payment: form.payment, table: form.table || "", order_key: orderKey(),
      expect_total: total() };
    const mode = take;
    let r;
    try { r = await api("/api/staff/order", body); }
    catch (e) {
      placing = false;
      if (take !== mode) return toast(e.message);   // stopped meanwhile: the take form is kept for another try
      if (!(e.net || e.status >= 500)) dropKey();   // refused: nothing was made, the next try is a new order
      quoteKey = "";
      if (view === "menu") renderTake(); else renderCart();
      fail(e.message);
      return;
    }
    placing = false;
    haptic("ok");
    toast(r.order.code + " · " + TS("Sent to the cashier"));
    const kept = load("k1_take_form", {});
    const next = Object.assign({}, BLANK_FORM, { name: "", table: "" },
      { fulfillment: kept.fulfillment || form.fulfillment, payment: kept.payment || form.payment, take_kind: mode });
    store.set("k1_take_cart", "{}"); store.set("k1_take_form", JSON.stringify(next));   // only the take order's own copy
    if (take !== mode) { if (view === "cart" || view === "menu") go(view); return; }   // stopped meanwhile: own cart untouched
    cart = {}; form = next;
    quote = null; quoteKey = "";
    endTake(true);
  }
  function emptyBox(title, text, button) {
    const p = M.items.find((i) => i.category === "snacks" && i.image) || showcase(1)[0];
    return '<div class="center gap">' + (p ? '<span class="bigpic">' + img(p) + "</span>" : "") + "<h1>" + title + '</h1><p class="mut">' + text + "</p>" + (button ? '<button class="btn wide" data-go="menu">' + T("see_menu") + "</button>" : "") + "</div>";
  }
  function renderCart() {
    if (take) return renderTakeCart();
    view = "cart";
    const ls = lines();
    if (!ls.length) {
      $("#app").innerHTML = pageHead(t("your_order")) + emptyBox(T("cart_empty"), T("empty_s"), true) + "</div>" + nav("home");
      return;
    }
    const drinks = showsDrinks() ? M.upsell.items.map((id) => items[id]).filter((d) => d && !cart[d.id] && !d.sold_out && !d.variants.length) : [];
    const f = form.fulfillment;
    const canContact = tg && tg.isVersionAtLeast && tg.isVersionAtLeast("6.9") && tg.requestContact;
    const when = whenCard();   // may pick a time when we're closed now, which changes the ways to pay
    const pays = payments();
    if (!pays.some((p) => p.id === form.payment)) form.payment = pays[0] ? pays[0].id : "";
    $("#app").innerHTML = pageHead(t("your_order"), "", "docked") + cartLinesHtml(ls) +
      (drinks.length ? '<div class="card"><h3>' + esc((lang === "en" && M.upsell.title) || t("drink_q")) + '</h3><div class="scroll in">' + drinks.map((d) =>
        '<div class="drink"><span class="disc sm">' + img(d) + '</span><div class="t"><b>' + esc(d.name) + '</b><span class="price">' + money(d.price) + "</span></div>" + rnd("plus", T("add_aria", { name: d.name }), 'data-drink="' + esc(d.id) + '"', "t sm") + "</div>").join("") + "</div></div>" : "") +
      '<div class="card"><h3>' + T("notes_h") + '</h3><textarea class="field" id="notes" rows="2" aria-label="' + T("notes_h") + '" placeholder="' + T("notes_ph") + '">' + esc(form.notes) + "</textarea></div>" +
      '<div class="card"><h3>' + T("how_h") + "</h3>" + howSeg() +
      (f === "delivery" ? placesRow() + pinCard() + '<label class="fld">' + ic("home", 18) + '<input id="address" aria-label="' + T("landmarks_ph") + '" placeholder="' + (form.lat != null ? T("landmarks_ph") : T("where_ph")) + '" value="' + esc(form.address) + '"></label>' :
        '<p class="hint row">' + ic("store", 18) + "<span>" + esc(M.restaurant.address || t("at_shop")) + "</span></p>") +
      '<label class="fld">' + ic("phone", 18) + '<input id="phone" inputmode="tel" aria-label="' + T("phone_ph_rider") + '" placeholder="' + (f === "delivery" ? T("phone_ph_rider") : T("phone_ph_opt")) + '" value="' + esc(form.phone) + '"></label>' +
      (canContact ? '<button class="link" id="share-phone">' + T("use_tg_phone") + "</button>" : "") + "</div>" +
      when + promoCard() + paysCard(pays) + '<div class="card" id="sum-card"></div><div class="err" id="err" hidden></div></div>' +
      '<div class="dock"><button class="btn block" id="place"></button></div>';
    ["notes", "address", "phone"].forEach((k) => { const el = $("#" + k); if (el) el.addEventListener("input", () => { form[k] = el.value; save(); }); });
    const w = $("#when"); if (w) w.addEventListener("change", () => { form.when = Number(w.value); save(); cartBits(); });
    const pi = $("#promo"); if (pi) pi.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyPromo(); } });
    save();
    cartBits();
    refreshQuote();
  }
  function applyPromo() {
    const v = ($("#promo") || {}).value || "";
    form.promo = v.trim().toUpperCase().replace(/\s+/g, ""); save();
    haptic("light");
    renderCart();
  }

  // the same sum the server does (rules.delivery_fee), to show a price while the map moves
  function feeAt(km) {
    const d = M.delivery;
    if (!d) return null;
    if (d.max_km && km > d.max_km) return null;
    return Math.round((d.base_fee + Math.ceil(Math.max(0, km - (d.free_km || 0))) * (d.per_km || 0)) / 100) * 100;
  }
  function pinCard() {
    const on = form.lat != null, shop = shopPoint();
    const km = on && shop ? distKm(shop, [form.lat, form.lon]) : null;
    return '<button class="pin-card" id="pin-open"><span class="ci w">' + ic("pin", 22) + '</span><span class="t"><b>' + (on ? T("pinned") : T("pin_door")) + "</b><small>" +
      (on && km != null ? T("from_us", { km: kmText(km) }).replace(/\s*·\s*$/, ". ") : "") + T("rider_straight") + '</small></span><span class="act">' + (on ? T("edit") : T("pin")) + "</span></button>";
  }
  // the full-screen map. place = "home" / "work" / "other": saving that place, not setting this order's address
  async function openPicker(place) {
    const p = place ? (me.places || {})[place] || {} : form;
    const has = p.lat != null, start = has ? [p.lat, p.lon] : shopPoint() || CITY;
    openSheetHtml('<div id="picker-slot" class="map-slot"></div><div class="center-pin"><span class="mk-dot">' + ic("home", 22) + "</span></div>" +
      '<div class="over">' + rnd("back", T("back_aria"), 'data-closesheet="1"') + '<div class="float"><b>' + T("move_map") + "</b></div></div>" +
      '<div class="zoom">' + rnd("plus", T("zoom_in"), 'data-zoom="1"') + rnd("minus", T("zoom_out"), 'data-zoom="-1"') + "</div>" +
      '<div class="dock"><h1 class="mid20">' + T("where_deliver") + '</h1><p class="hint row" id="pin-info"></p><div class="err" id="pin-err" hidden></div><div class="row two"><button class="btn t" id="pin-me">' + ic("target", 18) + "<span>" + T("my_loc") + '</span></button><button class="btn" id="pin-ok">' + T("confirm_spot") + "</button></div></div>", { picker: true, place: place || "" }, "full");
    try {
      const m = await mountMap("picker-slot", "picker", start, has ? 17 : 15);
      if (m) {
        m.map.off("moveend"); m.map.on("moveend", pickerInfo);
        m.map.setView(start, has ? 17 : 15); pickerInfo();
      }
      if (!has) findMe(false);
    } catch (e) { const er = $("#pin-err"); if (er) { er.textContent = e.message; er.hidden = false; } }
  }
  function pickerInfo() {
    const el = $("#pin-info"), shop = shopPoint();
    if (!el || !shop || !maps.picker) return;
    const c = maps.picker.map.getCenter(), km = distKm(shop, [c.lat, c.lng]), f = feeAt(km);
    el.innerHTML = ic("pin", 18) + "<span>" + T("from_us", { km: kmText(km) }).replace(/\s*·\s*$/, "") + (f == null ? "" : " · " + T("fee_l", { fee: f ? money(f) : t("free") })) + "</span>";
  }
  async function findMe(loud) {
    const label = (k) => { const s = $("#pin-me span"); if (s) s.textContent = t(k); };
    label("finding");
    try {
      const p = await locate();
      const m = maps.picker;
      if (m && $("#pin-ok")) m.map.setView([p.lat, p.lon], 17);
      haptic("light");
    } catch (e) { if (loud) toast(e.message); }
    label("my_loc");
  }
  function savePlaceSheet() {
    openSheetHtml("<h1>" + T("save_as") + "</h1>" + ["home", "work", "other"].map((k) =>
      radio('data-saveas="' + k + '"', PLACE_IC[k], T(k), me.places && me.places[k] ? esc(me.places[k].address || t("pinned")) : "", false)).join(""));
  }
  // "Deliver to": the saved places, or a new pin
  function whereSheet() {
    const ps = me.places || {};
    const on = (p) => (p.lat != null ? p.lat === form.lat && p.lon === form.lon : !!p.address && p.address === form.address);
    const keys = ["home", "work", "other"].filter((k) => ps[k]);
    const own = (form.lat != null || form.address.trim()) && !keys.some((k) => on(ps[k]));
    openSheetHtml("<h1>" + T("where_deliver") + "</h1>" + keys.map((k) => radio('data-place="' + k + '"', PLACE_IC[k], T(k), esc(ps[k].address || t("pinned")), on(ps[k]))).join("") +
      (own ? radio('data-closesheet="1"', "pin", esc(form.address.trim() || t("my_pin")), "", true) : "") +
      '<button class="btn block" id="pin-open">' + ic("pin", 18) + T("pin_door") + "</button>");
  }
  // one saved place: its landmarks, its pin
  let placeDraft = null;
  function placeSheet() {
    const d = placeDraft, had = (me.places || {})[d.key];
    openSheetHtml("<h1>" + T(d.key) + '</h1><button class="pin-card" data-editpin="' + d.key + '"><span class="ci w">' + ic("pin", 22) + '</span><span class="t"><b>' + (d.lat != null ? T("pinned") : T("pin_door")) + '</b></span><span class="act">' + (d.lat != null ? T("edit") : T("pin")) + "</span></button>" +
      '<textarea class="field" id="pl-addr" rows="2" maxlength="200" placeholder="' + T("landmarks_ph") + '">' + esc(d.address || "") + "</textarea>" +
      '<button class="btn block" data-placesave="1">' + T("save_btn") + "</button>" + (had ? '<button class="link mid" data-placedel="' + d.key + '">' + T("remove") + "</button>" : ""));
  }
  async function placeSave(del) {
    const d = placeDraft, box = $("#pl-addr");
    if (box) d.address = box.value.trim();
    if (!del && d.lat == null && !d.address) return openPicker(d.key);
    try {
      const r = await api("/api/places", del ? { key: d.key, delete: true } : { key: d.key, place: { address: d.address || "", lat: d.lat, lon: d.lon } });
      me.places = r.places; closeSheet(); toast(t(del ? "removed" : "saved")); haptic("ok"); repaint();
    } catch (e) { toast(e.message); }
  }
  async function savePlace(key) {
    try {
      const r = await api("/api/places", { key, place: { address: form.address, lat: form.lat, lon: form.lon } });
      me.places = r.places; closeSheet(); toast(t("saved")); haptic("ok"); repaint();
    } catch (e) { toast(e.message); }
  }
  function usePlace(key) {
    const p = (me.places || {})[key];
    if (!p) return;
    form.lat = p.lat; form.lon = p.lon; form.address = p.address || ""; save();
    if (sheetItem) closeSheet();
    haptic("light"); repaint();
  }

  function pageHead(title, back, cls) {
    return '<div class="pad ' + (cls || "") + '"><header class="hd">' + rnd("back", T("back_aria"), 'data-go="' + (back || "back") + '"') + "<h1>" + esc(title) + "</h1></header>";
  }

  // ---------------- placing an order ----------------
  function newKey() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    const a = new Uint8Array(16);
    try { crypto.getRandomValues(a); } catch (e) { for (let n = 0; n < 16; n++) a[n] = Math.floor(Math.random() * 256); }
    return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // One key per checkout: sending the same order twice (a retry after a timeout) can never make two orders.
  // A changed cart, another way to pay or a key older than 30 min gets a new one.
  function orderKey() {
    const sig = JSON.stringify([take, cart, form.fulfillment, form.payment, form.when, form.name, form.phone, form.address,
      form.lat, form.lon, form.notes, form.table, form.promo]);
    if (!form.order_key || form.order_key_sig !== sig || Date.now() - (form.order_key_at || 0) > 30 * 60000) {
      form.order_key = newKey(); form.order_key_sig = sig; form.order_key_at = Date.now();
    }
    save();
    return form.order_key;
  }
  function dropKey() { form.order_key = ""; form.order_key_sig = ""; save(); }
  // after a timeout: did the order arrive anyway? (newest order, made in the last 2 minutes, same size and total)
  async function findPlaced(qty, total) {
    let r;
    try { r = await api("/api/my-orders", {}); } catch (e) { return null; }
    const os = (r.orders || []).slice().sort((a, b) => b.created - a.created);
    const o = os[0];
    if (!o || Date.now() / 1000 - o.created > 120 || CLOSED.includes(o.status)) return null;
    if (o.lines.reduce((a, l) => a + l.qty, 0) !== qty || (total != null && o.total !== total)) return null;
    return o;
  }
  async function placeOrder() {
    if (take) return placeTake();
    if (placing) return;
    orderErr = null;
    const fail = (m) => { showOrderErr(m); const err = $("#err"); if (err) err.scrollIntoView({ behavior: "smooth", block: "center" }); haptic("heavy"); };
    if (!initData) return fail(t("open_from_bot"));
    if (form.fulfillment === "delivery" && !form.address.trim() && form.lat == null) return fail(t("need_address"));
    if (form.fulfillment === "delivery" && form.phone.replace(/\D/g, "").length < 9) return fail(t("need_phone"));
    placing = true; cartBits();
    const placedLines = lines(), ful = form.fulfillment, when = form.when, q = fresh(), qty = count(), placedBill = currentBill();
    const body = { cart, fulfillment: ful, address: form.address, phone: form.phone, notes: form.notes, payment: form.payment,
      lat: form.lat, lon: form.lon, promo: form.promo, scheduled_for: when, expect_total: q ? q.total : total(), order_key: orderKey() };
    let res = null;
    try {
      res = await api("/api/order", body);
    } catch (e) {
      const unknown = e.net || e.status >= 500;   // it may have gone through
      if (unknown && form.payment === "cash") {   // (a transfer order is only made when its receipt comes)
        const o = await findPlaced(qty, body.expect_total);
        if (o) {
          res = { next: "placed", code: o.code, total: o.total, drop_code: o.drop_code };
          if (form.payment.startsWith("tr:")) {
            const a = M.payments.transfers.find((x) => "tr:" + x.index === form.payment);
            if (a) { res.next = "receipt"; res.account = a; }
          }
        }
      }
      if (!res) {
        placing = false;
        if (!unknown) dropKey();   // the server said no, so nothing was made: the next try is a new order
        quoteKey = "";             // the price may have moved: ask again
        renderCart();
        if (e.data && e.data.need === "phone") return verifySheet();
        fail(e.message);
        if (!unknown) reloadMenu();   // maybe a dish or size changed
        return;
      }
    }
    if (res.next === "invoice" && tg && tg.openInvoice) {
      dropKey();
      tg.openInvoice(res.invoice_url, (status) => {
        placing = false;
        if (status === "paid") { clearCart(); renderDone({ next: "paid", total: res.total, lines: placedLines, fulfillment: ful, bill: placedBill }); }
        else renderCart();
      });
      return;
    }
    placing = false;
    if (res.next === "chapa") {
      dropKey();
      // what was paid for, kept with the payment: the cart may change before it's done
      store.set("k1_chapa", JSON.stringify({ tx_ref: res.tx_ref, url: res.checkout_url, total: res.total, test: res.test, at: Date.now(),
        cart: JSON.stringify(cart), ful, bill: Object.assign({}, res.bill || placedBill, { total: res.total })}));
      openPayPage(res.checkout_url);
      return go("chapa");
    }
    // the server's own copy of the bill for a transfer (what it will check the receipt against), else ours
    Object.assign(res, { lines: placedLines, fulfillment: ful, when, bill: Object.assign({}, placedBill, res.bill || {}, { pay: placedBill.pay, when }) });
    clearCart();
    renderDone(res);
  }
  function clearCart() {
    cart = {}; form.notes = ""; form.promo = ""; form.when = null; form.order_key = ""; form.order_key_sig = "";
    quote = null; quoteKey = ""; hist = null; histErr = false; orderErr = null; save();
  }

  // first cash order: the customer shares their Telegram number with one tap
  function verifySheet() {
    openSheetHtml('<span class="ci xl">' + ic("phone", 28) + "</span><h1>" + T("verify_h") + '</h1><p class="mut">' + T("verify_text") + '</p><div class="err" id="v-err" hidden></div>' +
      '<button class="btn block" id="verify-go">' + T("share_phone") + '</button><button class="btn o block" data-closesheet="1">' + T("rs_skip") + "</button>");
  }
  async function verifyPhone() {
    if (!(await shareContact())) { const e = $("#v-err"); if (e) { e.textContent = t("verify_fail"); e.hidden = false; } haptic("heavy"); return; }
    closeSheet(); haptic("ok"); renderCart(); placeOrder();
  }
  // the customer's own Telegram number, signed by Telegram: true once the server has it
  function shareContact() {
    return new Promise((done) => {
    const fail = () => done(false);
    if (!(tg && tg.requestContact && tg.isVersionAtLeast && tg.isVersionAtLeast("6.9"))) return fail();
    tg.requestContact(async (ok, res) => {
      if (!ok) return fail();
      try {
        if (res && res.response) {
          const r = await api("/api/verify-phone", { response: res.response });
          me.verified = true; if (r.phone) form.phone = r.phone;
        } else {
          // older Telegram apps: the number arrives in the chat instead, and the bot marks it there
          for (let n = 0; n < 6 && !me.verified; n++) {
            await new Promise((ok_) => setTimeout(ok_, 1000));
            const r = await api("/api/me", {});
            if (r.verified) { me.verified = true; if (r.phone) form.phone = r.phone; }
          }
          if (!me.verified) return fail();
        }
      } catch (e) { return fail(); }
      save(); done(true);
    });
    });
  }

  // ---------------- files: a receipt or a photo, made small on the phone before it's sent ----------------
  function readAs(file) {
    return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });
  }
  async function prepFile(file, side, pdfOk) {
    if (pdfOk && (file.type === "application/pdf" || /\.pdf$/i.test(file.name || ""))) {
      if (file.size > 3 * 1024 * 1024) throw new Error(t("bad_file"));
      return { data: await readAs(file), pdf: true };
    }
    const bad = () => new Error(t(pdfOk ? "bad_file" : "bad_photo"));
    if (file.type && !/^image\//.test(file.type)) throw bad();
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight, 1));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      return { data: c.toDataURL("image/jpeg", 0.85) };
    } catch (e) { throw bad(); } finally { URL.revokeObjectURL(url); }
  }
  // One file input for the whole app, kept outside the screens. Opening the phone's picker sends the app to the
  // background, and coming back can redraw the screen: an input inside it would be replaced before the photo
  // arrives, and the photo would be lost.
  let picker = null, onPick = null;
  function pickFile(accept, capture, cb) {
    if (!picker) {
      picker = document.createElement("input");
      picker.type = "file"; picker.hidden = true; picker.id = "file-picker";
      document.body.appendChild(picker);
      picker.addEventListener("change", () => {
        const f = picker.files && picker.files[0], then = onPick;
        picker.value = "";   // the same file can be picked again
        if (f && then) then(f);
      });
    }
    picker.accept = accept;
    if (capture) picker.setAttribute("capture", capture); else picker.removeAttribute("capture");
    onPick = cb;
    picker.click();
  }

  // ---------------- the transfer receipt, uploaded here instead of in the chat ----------------
  let rcBusy = false, doneRes = null;
  async function sendReceipt(file) {
    if (rcBusy) return;
    const err = (msg) => { const el = $("#rc-err"); if (el) { el.textContent = msg; el.hidden = false; } haptic("heavy"); };
    let f;
    try { f = await prepFile(file, 1600, true); } catch (e) { return err(e.message); }
    rcBusy = true;
    const btn = $("#rc-pick"), box = $("#rc-box");
    if (btn) { btn.disabled = true; btn.innerHTML = "<span>" + T("receipt_sending") + "</span>"; }
    if (box) box.innerHTML = f.pdf ? '<span class="ci xl">' + ic("orders", 26) + "</span><b>PDF</b>" : '<img src="' + f.data + '" alt="">';
    const er = $("#rc-err"); if (er) er.hidden = true;
    try {
      const r = await api("/api/receipt", { file: f.data }, 60000);
      rcBusy = false; me.awaiting = null;
      renderDone({ next: "placed", code: r.code, total: r.total, drop_code: r.drop_code, fulfillment: r.fulfillment || (doneRes && doneRes.fulfillment),
        lines: doneRes && doneRes.lines, when: doneRes && doneRes.when,
        // the server's saved bill for the order just made, with how it was paid from the screen before
        bill: r.bill ? Object.assign({ pay: doneRes && doneRes.bill && doneRes.bill.pay, when: doneRes && doneRes.when }, r.bill) : doneRes && doneRes.bill });
    } catch (e) {
      rcBusy = false;
      if (btn) { btn.disabled = false; btn.innerHTML = ic("upload", 18) + "<span>" + T("upload_receipt") + "</span>"; }
      err(e.message);
      kickLive();   // it may have gone through before the connection dropped
    }
  }

  // ---------------- become a rider: one form instead of a chat back-and-forth ----------------
  const VEH = [["moto", "bike"], ["bike", "cycle"], ["foot", "walk"], ["car", "car"]];
  const rider = { vehicle: "", plate: "", photo: null, busy: false, err: "" };
  function renderRider() {
    view = "rider"; syncBack();
    const st = me.role ? "team" : me.riderApp;
    let body, dock = "";
    if (!initData) body = '<p class="empty">' + T("rider_open_tg") + "</p>";
    else if (st === "team") {
      body = '<div class="center low"><span class="tick">' + ic("bike", 36) + "</span><h1>" + T("rider_team_h") + '</h1><p class="mut">' + T("rider_team_s") + "</p></div>";
      dock = '<div class="dock"><button class="btn block" data-go="staff">' + T("open_staff") + "</button></div>";
    } else if (st === "pending") {
      body = '<div class="center low"><span class="tick">' + ic("check", 36) + "</span><h1>" + T("rider_pending_h") + '</h1><p class="mut">' + T("rider_pending_s") + "</p></div>";
      dock = '<div class="dock"><button class="btn block" data-go="home">' + T("back_menu") + "</button></div>";
    } else {
      const plate = rider.vehicle === "moto" || rider.vehicle === "car";
      body = '<p class="mut">' + T("rider_intro") + "</p>" +
        (st === "rejected" ? strip("alert", T("rider_rejected")) : "") +
        '<div class="card"><h3>' + T("rider_phone_h") + "</h3>" +
          (me.verified && form.phone ? '<p class="pnote ok">' + ic("check", 18) + "<b>" + esc(form.phone) + "</b></p>" : '<button class="btn t block" id="rd-phone">' + ic("phone", 18) + T("use_tg_phone") + "</button>") +
          '<p class="hint">' + T("rider_phone_s") + "</p></div>" +
        '<div class="card" role="radiogroup"><h3>' + T("rider_how_h") + "</h3>" + VEH.map(([k, icon]) => radio('data-veh="' + k + '"', icon, T("veh_" + k), "", rider.vehicle === k)).join("") +
          (plate ? '<label class="lb">' + T("rider_plate_h") + '<input class="field" id="rd-plate" autocapitalize="characters" autocomplete="off" maxlength="15" placeholder="3-A12345" value="' + esc(rider.plate) + '"></label>' : "") + "</div>" +
        '<div class="card"><h3>' + T("rider_photo_h") + "</h3>" + (rider.photo ? '<img class="rd-ph" src="' + rider.photo + '" alt="">' : "") +
          '<p class="hint">' + T("rider_photo_s") + '</p><button class="btn t block" id="rd-photo-pick">' + ic("cam", 18) + (rider.photo ? T("rider_photo_change") : T("rider_photo_btn")) + "</button></div>";
      dock = '<div class="dock"><div class="err" id="rd-err"' + (rider.err ? "" : " hidden") + ">" + esc(rider.err) + '</div><button class="btn block" id="rd-send"' + (rider.busy ? " disabled" : "") + ">" + (rider.busy ? T("receipt_sending") : T("rider_send")) + "</button></div>";
    }
    $("#app").innerHTML = pageHead(t("rider_title"), "profile", "docked") + body + "</div>" + dock;
    const p = $("#rd-plate"); if (p) p.addEventListener("input", () => { rider.plate = p.value; });
  }
  async function riderPhone() {
    if (await shareContact()) { haptic("ok"); rider.err = ""; } else { rider.err = t("verify_fail"); haptic("heavy"); }
    if (view === "rider") renderRider();
  }
  async function riderPhoto(file) {
    try { rider.photo = (await prepFile(file, 1024, false)).data; rider.err = ""; } catch (e) { rider.err = e.message; }
    if (view === "rider") renderRider();
  }
  // a team member must hear from the bot (new jobs, approval): ask once for permission to message them
  function allowMessages() {
    return new Promise((done) => {
      try {
        if (!(tg && tg.requestWriteAccess && tg.isVersionAtLeast && tg.isVersionAtLeast("6.9"))) return done(false);
        tg.requestWriteAccess((ok) => done(!!ok));
      } catch (e) { done(false); }
    });
  }
  async function riderSend() {
    if (rider.busy) return;
    const fail = (msg) => { rider.err = msg; haptic("heavy"); renderRider(); };
    if (!(me.verified && form.phone)) return fail(t("rider_phone_first"));
    if (!rider.vehicle) return fail(t("rider_choose"));
    if ((rider.vehicle === "moto" || rider.vehicle === "car") && rider.plate.trim().length < 3) return fail(t("rider_plate_need"));
    rider.busy = true; rider.err = ""; renderRider();
    await allowMessages();   // so the bot can tell them when they're approved
    try {
      await api("/api/rider/apply", { vehicle: rider.vehicle, plate: rider.plate, photo: rider.photo }, 60000);
      rider.busy = false; me.riderApp = "pending"; rider.photo = null; haptic("ok"); renderRider();
    } catch (e) {
      rider.busy = false;
      if (e.data && e.data.need === "phone") me.verified = false;
      fail(e.message);
    }
  }

  // ---------------- Chapa: pay online, then the order is made ----------------
  function openPayPage(url) {
    try { if (tg && tg.openLink) tg.openLink(url); else window.open(url, "_blank"); } catch (e) { window.open(url, "_blank"); }
  }
  function pendingPay() {
    const p = load("k1_chapa", null);
    if (p && Date.now() - p.at > 3 * 3600 * 1000) { store.remove("k1_chapa"); return null; }
    return p;
  }
  function renderChapa() {
    view = "chapa"; syncBack();
    const p = pendingPay();
    if (!p) return go("home");
    $("#app").innerHTML = pageHead(t("chapa_wait"), "home", "docked") + '<div class="center pay"><span class="ci huge">' + ic("card", 44) + '</span><b class="amount">' + money(p.total) + '</b><p class="mut">' + T("chapa_text") + "</p>" +
      (p.test ? '<p class="hint">' + T("chapa_test") + "</p>" : "") + '<div class="err" id="pay-note" hidden></div>' +
      '<button class="btn t block" id="pay-open">' + T("chapa_open") + '</button><button class="btn o block" id="pay-other">' + T("pay_other") + "</button></div></div>" +
      '<div class="dock"><button class="btn block" id="pay-check">' + T("chapa_check") + "</button></div>";
    clearInterval(payTimer);
    payTimer = setInterval(() => { if (!document.hidden) checkPay(false); }, 4000);
  }
  async function checkPay(loud) {
    const p = pendingPay();
    if (!p) { clearInterval(payTimer); return; }
    if (checkPay.busy) return;
    checkPay.busy = true;
    let r;
    try { r = await api("/api/pay-status", { tx_ref: p.tx_ref }); } catch (e) { if (loud) toast(e.message); return; } finally { checkPay.busy = false; }
    if (!pendingPay()) return;   // cancelled meanwhile
    if (r.status === "paid") {
      clearInterval(payTimer); store.remove("k1_chapa");
      const sameCart = !p.cart || p.cart === JSON.stringify(cart);
      const placedLines = sameCart ? lines() : [], ful = p.ful || form.fulfillment;
      const placedBill = p.bill || Object.assign(currentBill(), { total: p.total });
      if (sameCart) clearCart();   // dishes added after paying were never ordered: they stay in the cart
      renderDone({ next: "paid", code: r.code, total: p.total, lines: placedLines, fulfillment: ful, bill: placedBill });
    } else if (r.status === "failed" || r.status === "unknown" || r.status === "cancelled") {
      clearInterval(payTimer); store.remove("k1_chapa");
      if (view === "chapa") { go("cart"); if (r.status !== "cancelled") showOrderErr(t("chapa_failed")); }
    } else if (loud && view === "chapa") { const n = $("#pay-note"); if (n) { n.textContent = t("chapa_pending"); n.hidden = false; } }
  }

  // changed their mind: cancel the waiting online payment and go back to the cart to pick another way
  async function payOther(btn) {
    const p = pendingPay();
    if (!p) return go("cart");
    if (btn) btn.disabled = true;
    try { await api("/api/pay-cancel", { tx_ref: p.tx_ref }); }
    catch (e) {
      if (btn) btn.disabled = false;
      toast(e.message);
      if (!e.net) checkPay(false);   // maybe it was paid after all
      return;
    }
    clearInterval(payTimer); payTimer = null;
    store.remove("k1_chapa");
    if (form.payment === "chapa") { form.payment = ""; save(); }
    go("cart");
  }

  // ---------------- render: done ----------------
  function renderDone(res) {
    view = "done"; syncBack();
    haptic("ok");
    window.scrollTo(0, 0);
    const code = res.drop_code && res.fulfillment === "delivery" ? '<div class="card mid codebox"><small>' + T("drop_code_h") + "</small><b>" + esc(res.drop_code) + "</b><p>" + T("drop_code_s") + "</p></div>" : "";
    const bill = res.bill && res.bill.lines && res.bill.lines.length ? '<div class="card">' + billHTML(res.bill) + "</div>" : "";
    if (res.next === "receipt") {
      const a = res.account;
      doneRes = res;
      $("#app").innerHTML = pageHead(t("almost"), "home", "docked") + '<div class="card"><small class="mut">' + T("send_exact") + '</small><b class="amount">' + money(res.total) + '</b><div class="hr"></div><small class="mut">' + esc(a.name) + (a.holder ? " · " + esc(a.holder) : "") + "</small>" +
        '<div class="row"><b class="acct">' + esc(a.account) + "</b>" + rnd("copy", T("copy_num"), 'data-copy="' + esc(a.account) + '"', "t") + "</div></div>" +
        '<div class="strip">' + ic("lock", 22) + '<span class="t"><small>' + T("pay_only") + "</small></span></div>" +
        '<button class="rc-box" id="rc-box" data-rcpick="1"><span class="ci xl">' + ic("upload", 26) + "</span><b>" + T("add_receipt") + "</b><small>" + T("receipt_hint") + "</small></button>" + bill +
        '<button class="link mid" data-go="home">' + T("back_menu") + '</button></div><div class="dock"><div class="err" id="rc-err" hidden></div><button class="btn block" id="rc-pick">' + ic("upload", 18) + "<span>" + T("upload_receipt") + '</span></button><p class="hint mid">' + T("transfer_text") + "</p></div>";
    } else {
      const paid = res.next === "paid";
      $("#app").innerHTML = '<div class="pad docked tall"><div class="center"><span class="tick">' + ic("check", 36) + '</span><b class="kick">' + T(paid ? "paid" : "placed") + "</b><h1 class=\"code\">" + esc(res.code || t("thanks")) + '</h1><p class="mut">' + T(paid ? "paid_text" : "placed_text") + "</p>" +
        (res.when ? '<p class="tag">' + ic("clock", 15) + T("sched_line", { when: whenText(res.when) }) + "</p>" : "") + "</div>" + code + bill +
        '</div><div class="dock"><button class="btn block" data-go="track">' + T("track_my") + '</button><div class="row two"><button class="link mid" data-go="home">' + T("back_menu") + '</button><button class="link mid" id="to-chat">' + T("back_chat") + "</button></div></div>";
    }
    kickLive();
    refreshMe();
  }

  // ---------------- navigation ----------------
  // the staff screens' code is only downloaded by staff, the first time they open them
  let staffJs = null;
  function loadStaff() {
    if (window.K1Staff) return Promise.resolve();
    if (!staffJs) staffJs = new Promise((ok, fail) => {
      // the team screens' words in Amharic and Afaan Oromo come first (only when one of them is chosen)
      if (lang !== "en" && !window.K1_STAFF_I18N) { const w = document.createElement("script"); w.src = "/app/static/staff_i18n.js?v=" + VER; w.async = false; document.body.appendChild(w); }
      const js = document.createElement("script");
      js.async = false;
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "/app/static/staff.css?v=" + VER; document.head.appendChild(css);
      js.src = "/app/static/staff.js?v=" + VER;
      js.onload = () => (window.K1Staff ? ok() : fail(new Error("staff")));
      js.onerror = () => { staffJs = null; fail(new Error("staff")); };
      document.body.appendChild(js);
    });
    return staffJs;
  }
  function go(v) {
    if (v === "back") v = take ? "menu" : lastShop;
    if (v === "home" && take) v = "menu";
    if (SHOP.includes(v)) lastShop = v;
    // a newer app is out: load it when moving to a screen with nothing typed in it (the cart is kept)
    if (stale && ["home", "menu", "search", "track", "history", "profile"].includes(v) && !placing && !take) { stale = false; location.reload(); return; }
    if (v === "staff" && !window.K1Staff) {
      $("#app").innerHTML = '<p class="empty low">' + T("loading") + "</p>";
      view = "staff";
      return loadStaff().then(() => { if (view === "staff") go("staff"); }, () => { toast(t("menu_fail")); go("home"); });
    }
    const was = view;
    view = v;
    window.onscroll = null;
    if (v !== "chapa") { clearInterval(payTimer); payTimer = null; }
    if (was === "track" && v !== "track") { dropMaps(""); trackSig = ""; }
    if (window.K1Staff) window.K1Staff.stop();
    if (v === "staff" && take) endTake(false);   // back to the dashboard: their own cart again
    if (v === "staff" && window.K1Staff) { stopLive(); document.documentElement.dataset.view = "staff"; window.K1Staff.open(me.role); syncBack(); return; }
    if (v === "track") { renderTrack(); kickLive(); }
    else if (v === "cart") renderCart();
    else if (v === "history") renderHistory();
    else if (v === "chapa") renderChapa();
    else if (v === "rider") renderRider();
    else if (v === "build" && window.K1Build && M.builder) window.K1Build.open();
    else if (v === "menu") renderMenu();
    else if (v === "search") renderSearch();
    else if (v === "profile") renderProfile();
    else { view = "home"; renderHome(); }
    if (v !== "track" && v !== "history") trackId = 0;
    if (v !== "track" && was === "staff") schedLive();   // back from the team screens: the customer poll resumes
    document.documentElement.dataset.view = view;   // (the layout for wide screens depends on the screen)
    window.scrollTo(0, 0);
    syncBack();
  }
  function syncBack() {
    if (!tg || !tg.BackButton) return;
    if (sheetItem || ["menu", "search", "profile", "cart", "track", "history", "chapa", "rider", "build"].includes(view) || (view === "staff" && window.K1Staff && window.K1Staff.canGoBack())) tg.BackButton.show(); else tg.BackButton.hide();
  }
  function toast(msg) {
    const el = $("#toast"); el.textContent = msg; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2200);
  }
  function confirmBox(text) {
    return new Promise((ok) => {
      if (tg && tg.showConfirm && tg.isVersionAtLeast && tg.isVersionAtLeast("6.2")) tg.showConfirm(text, ok);
      else ok(window.confirm(text));
    });
  }

  document.addEventListener("click", async (e) => {
    const el = e.target.closest("button, a, .dish, .li, .slide");
    if (!el || el.disabled) return;
    const d = el.dataset;
    if (d.quick) {
      e.stopPropagation();
      const it = items[d.quick];
      if (!it) { repaint(); return; }   // taken off the menu meanwhile: show the menu as it is now
      if (it.sold_out) { toast(t("sold_out_toast", { name: it.name })); return; }
      if (it.variants.length) return openSheet(it.id);
      add(it.id, 1); refreshMenuBits(); toast(t("added", { name: it.name }));
      return;
    }
    if (d.go) return go(d.go);
    if (d.closesheet) return closeSheet();
    if (d.where) return whereSheet();
    if (d.quickful) { form.fulfillment = d.quickful; quoteKey = ""; save(); toast(t(d.quickful + "_opt")); return go("menu"); }
    if (d.offers) { if (M.announcement) return showAnnouncement(null, "again"); go("menu"); const f = M.items.find((i) => fromWas(i) > fromPrice(i)); if (f) toSection(f.category); return; }
    if (d.slot) { form.when = Number(d.slot); save(); haptic("light"); document.querySelectorAll("[data-slot]").forEach((b) => { b.classList.toggle("on", b === el); b.classList.toggle("bg", b !== el); }); return; }
    if (d.scat !== undefined) { searchCat = d.scat; haptic("light"); return renderSearch(); }
    if (d.addkey) { add(d.addkey, 1); refreshMenuBits(); const r = resolve(d.addkey); return toast(t("added", { name: r ? r.item.name : "" })); }
    if (d.tcat !== undefined) { takeCat = d.tcat; haptic("light"); return renderTake(); }
    if (d.table) { form.table = d.table; save(); haptic("light"); return renderTake(); }
    if (d.tline) { add(d.tline, Number(d.n)); return takeBits(); }
    if (d.trackid) { trackId = Number(d.trackid); return go("track"); }
    if (d.editplace) { const p = (me.places || {})[d.editplace]; placeDraft = Object.assign({ key: d.editplace, lat: null, lon: null, address: "" }, p || {}); return p ? placeSheet() : openPicker(d.editplace); }
    if (d.editpin) { const b = $("#pl-addr"); if (b) placeDraft.address = b.value; return openPicker(d.editpin); }
    if (d.placesave) return placeSave(false);
    if (d.placedel) return placeSave(true);
    if (d.zoom) { if (maps.picker) maps.picker.map.setZoom(maps.picker.map.getZoom() + Number(d.zoom)); return; }
    if (d.tglink) { if (tgLink()) location.href = tgLink(); return; }
    if (d.talk) { const u = "https://t.me/" + M.bot_username + "?start=talk"; if (tg && tg.openTelegramLink) tg.openTelegramLink(u); else window.open(u, "_blank"); return; }
    if (d.endtake) return go("staff");
    if (d.annopen) return showAnnouncement(null, "again");
    if (d.annclose) return closeAnnouncement();
    if (d.anngo !== undefined) {
      closeAnnouncement();
      if (d.preview) return;
      if (d.anngo === "code" && d.code) { form.promo = d.code; save(); toast(t("ann_used", { code: d.code })); haptic("ok"); }
      go("menu");
      if (d.anngo.indexOf("cat:") === 0) setTimeout(() => toSection(d.anngo.slice(4)), 250);
      return;
    }
    if (d.rsopen) { const l = live.find((x) => x.status === "delivered"); if (me.toRate || l) openRating(me.toRate && (!l || me.toRate.id === l.id) ? me.toRate : l); return; }
    if (rs && d.rs) { rs[d.rs] = Number(d.n); if (d.rs === "rider") rs.tags.clear(); haptic("light"); return repaintRating(); }
    if (rs && d.rtag) { if (rs.tags.has(d.rtag)) rs.tags.delete(d.rtag); else rs.tags.add(d.rtag); haptic("light"); return repaintRating(); }
    if (rs && d.rsend) return sendRating(el);
    if (rs && d.rsskip) { store.set("k1_rs_skip_" + rs.o.id, "1"); rs = null; return closeSheet(); }
    if (d.rsclose) { rs = null; return closeSheet(); }
    if (d.langs) return langSheet();
    if (d.setlang) return setLang(d.setlang);
    if (d.rider && initData) return go("rider");
    if (d.rider) { const u = "https://t.me/" + M.bot_username + "?startapp=rider"; if (tg && tg.openTelegramLink) tg.openTelegramLink(u); else window.open(u, "_blank"); return; }
    if (d.cat) { if (view !== "menu") go("menu"); toSection(d.cat); return; }
    if (d.item && onShop()) return openSheet(d.item);
    if (d.variant && sheetItem) { sheetItem.variant = d.variant; renderSheet(); haptic("light"); return; }
    if (d.sq && sheetItem) { sheetItem.qty = Math.max(1, Math.min(99, sheetItem.qty + Number(d.sq))); renderSheet(); haptic("light"); return; }
    if (el.id === "sheet-add" && sheetItem) {
      const { it, variant, qty } = sheetItem;
      add(it.variants.length ? it.id + ":" + variant : it.id, qty);
      closeSheet(); refreshMenuBits(); toast(t("added_n", { n: qty, name: it.name }));
      return;
    }
    if (d.line) { add(d.line, Number(d.n)); return renderCart(); }
    if (d.drink) { add(d.drink, 1); toast(t("added", { name: items[d.drink].name })); return renderCart(); }
    if (d.ful) { form.fulfillment = d.ful; save(); haptic("light"); return renderCart(); }
    if (d.pay) { form.payment = d.pay; save(); haptic("light"); return renderCart(); }
    if (d.when) { form.when = d.when === "later" ? (slots()[0] || null) : null; save(); haptic("light"); return renderCart(); }
    if (d.promo === "apply") return applyPromo();
    if (d.promo === "clear") { form.promo = ""; save(); return renderCart(); }
    if (d.place) return usePlace(d.place);
    if (d.saveplace) return savePlaceSheet();
    if (d.saveas) return savePlace(d.saveas);
    if (d.again) return orderAgain(d.again);
    if (d.histretry) { histErr = false; return renderHistory(); }
    if (d.cancel) {
      if (!(await confirmBox(t("cancel_confirm")))) return;
      el.disabled = true;
      liveGen++;   // a tracker answer already on its way is older than this
      try { const r = await api("/api/cancel", { id: Number(d.cancel) }); liveGen++; setLive(r.orders || []); toast(t("cancelled_toast")); haptic("ok"); }
      catch (err) { el.disabled = false; toast(err.message); kickLive(); }
      return;
    }
    if (d.rate) {
      const group = el.closest(".stars"), btns = group ? [...group.querySelectorAll("button")] : [el];
      btns.forEach((b) => { b.disabled = true; });
      liveGen++;
      const body = { id: Number(d.id) }; body[d.rate] = Number(d.n);
      try {
        const r = await api("/api/rate", body);
        liveGen++;
        const o = live.find((x) => x.id === Number(d.id));
        if (o) { o.rating = r.rating; o.rider_rating = r.rider_rating; }
        toast(t("thanks_rating")); haptic("ok"); if (view === "track") renderTrack(true);
      } catch (err) { btns.forEach((b) => { b.disabled = false; }); toast(err.message); }
      return;
    }
    if (d.copy) {
      let ok = false;
      try { await navigator.clipboard.writeText(d.copy); ok = true; } catch (err) {
        try {   // older WebViews: the textarea trick
          const ta = document.createElement("textarea"); ta.value = d.copy; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
          document.body.appendChild(ta); ta.select(); ok = document.execCommand("copy"); ta.remove();
        } catch (e2) { ok = false; }
      }
      toast(ok ? t("copied", { x: d.copy }) : t("copy_fail"));
      if (ok) haptic("light");
      return;
    }
    if (el.id === "place") return placeOrder();
    if (el.id === "verify-go") return verifyPhone();
    if (el.id === "pay-open") { const p = pendingPay(); if (p) openPayPage(p.url); return; }
    if (el.id === "pay-check") return checkPay(true);
    if (el.id === "pay-other") return payOther(el);
    if (el.id === "pin-open") return openPicker("");
    if (el.id === "pin-me") return findMe(true);
    if (el.id === "pin-ok" && maps.picker) {
      const c = maps.picker.map.getCenter();
      const lat = Math.round(c.lat * 1e6) / 1e6, lon = Math.round(c.lng * 1e6) / 1e6;
      haptic("ok");
      if (sheetItem && sheetItem.place) { placeDraft.lat = lat; placeDraft.lon = lon; return placeSheet(); }
      if (Object.values(me.places || {}).some((p) => p && p.address && p.address === form.address)) form.address = "";   // that was another place's gate
      form.lat = lat; form.lon = lon; save();
      closeSheet(); repaint(); return;
    }
    if (el.id === "to-chat") { if (tg) tg.close(); else go("home"); return; }
    if (el.id === "rc-pick" || d.rcpick) { if (!rcBusy) pickFile("image/*,application/pdf", "", sendReceipt); return; }
    if (el.id === "rd-photo-pick") { pickFile("image/*", "user", riderPhoto); return; }
    if (el.id === "rd-phone") return riderPhone();
    if (el.id === "rd-send") return riderSend();
    if (d.veh) { rider.vehicle = d.veh; rider.err = ""; haptic("light"); return renderRider(); }
    if (el.id === "share-phone" && tg && tg.requestContact) {
      tg.requestContact((ok, res) => {
        const p = ok && res && res.responseUnsafe && res.responseUnsafe.contact && res.responseUnsafe.contact.phone_number;
        if (ok && res && res.response) api("/api/verify-phone", { response: res.response }).then(() => { me.verified = true; }).catch(() => {});
        if (p) { form.phone = p.startsWith("+") ? p : "+" + p; save(); renderCart(); }
        else if (ok) setTimeout(() => api("/api/me", {}).then((r) => { if (r.phone) { form.phone = r.phone; me.verified = !!r.verified; save(); renderCart(); } }).catch(() => {}), 1200);
      });
    }
  });
  // a dish card works from a keyboard too
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sheetItem) return closeSheet();
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".dish, .li")) { e.preventDefault(); openSheet(e.target.dataset.item); }
  });
  // while the phone's keyboard is up, the floating bar and the button at the bottom step out of its way
  const typing = (on) => (e) => { if (e.target.matches && e.target.matches("input, textarea") && window.matchMedia("(pointer: coarse)").matches) document.documentElement.classList.toggle("typing", on); };
  document.addEventListener("focusin", typing(true)); document.addEventListener("focusout", typing(false));
  $("#sheet-backdrop").addEventListener("click", closeSheet);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!M) return;
    if (view === "chapa") checkPay(false);
    if (view === "track" || view === "history" || onShop()) kickLive();   // one fresh look when the app comes back
    if (hiddenAt && Date.now() - hiddenAt > 10 * 60000) { reloadMenu(true); refreshMe(); }   // away a while: prices or sold-out may have changed
    hiddenAt = 0;
  });

  // ---------------- start ----------------
  async function refreshMe() {
    if (!initData) return;
    try {
      const r = await api("/api/me", {});
      const had = JSON.stringify([me.role, me.places, me.loyalty, me.name]);
      me = { name: r.name || "", role: r.role, open: r.open !== false, places: r.places || {}, loyalty: r.loyalty, verified: !!r.verified,
        awaiting: r.awaiting_receipt || null, riderApp: r.rider_app || "", toRate: r.to_rate || null };
      if (!store.get("k1_lang") && r.lang) { lang = I.pick(r.lang); document.documentElement.lang = lang; }
      if (!take) {   // (taking an order for someone else: their details, never the team member's own)
        if (!form.phone && r.phone) form.phone = r.phone;
        if (!form.address && r.address) form.address = r.address;
        if (form.lat == null && r.pin) { form.lat = r.pin.lat; form.lon = r.pin.lon; }
        save();
      }
      if (had !== JSON.stringify([me.role, me.places, me.loyalty, me.name]) && !sheetItem && !take && (view === "profile" || (view === "home" && window.scrollY < 40)) && M && $(".nav")) repaint();
    } catch (e) {}
  }
  // the menu: from the server, or (no connection) the copy from the last visit
  async function loadMenu() {
    const inline = document.getElementById("menu-data");   // sent inside the page: no second request
    if (inline) {
      inline.remove();
      try { const m = JSON.parse(inline.textContent); if (m && m.items) { setMenu(m); offline = false; cacheMenu(m); return true; } } catch (e) {}
    }
    try {
      const m = await api("/api/menu");
      setMenu(m); offline = false; cacheMenu(m);
      return true;
    } catch (e) {
      let c = null;
      try { c = JSON.parse(store.get("k1_menu_cache")); } catch (e2) { c = null; }
      if (c && c.items) { setMenu(c); stale = false; offline = true; menuAt = 0; return true; }   // a saved copy says nothing about updates
      $("#app").innerHTML = '<div class="pad center low"><h1>' + T("menu_fail") + '</h1><p class="mut">' + esc(e.message) + '</p><button class="btn wide" id="menu-retry">' + ic("refresh", 18) + T("retry") + "</button></div>";;
      return false;
    }
  }
  function initTelegram() {
    if (!tg || initTelegram.done) return;
    initTelegram.done = true;
    try { tg.ready(); tg.expand(); } catch (e) {}
    try { tg.setHeaderColor("#F8F3F0"); tg.setBackgroundColor("#F8F3F0"); tg.disableVerticalSwipes && tg.disableVerticalSwipes(); } catch (e) {}
    tg.BackButton && tg.BackButton.onClick(() => {
      if (sheetItem) closeSheet();
      else if (view === "staff" && window.K1Staff && window.K1Staff.back()) syncBack();
      else go(view === "cart" || view === "build" ? "back" : view === "rider" ? "profile" : "home");
    });
  }
  // offline: keep trying for the live menu every 20 s while the app is open
  function retryMenu() {
    setTimeout(async () => { if (!offline) return; if (document.hidden || !(await reloadMenu(true))) retryMenu(); }, 20000);
  }
  // t.me/<bot>?startapp opens the bot's main Mini App inside Telegram (set up in BotFather)
  function tgLink(route) {
    if (!M || !M.bot_username) return "";
    const r = /^[A-Za-z0-9_-]{1,64}$/.test(route || "") && route !== "menu" ? "=" + route : "";
    return "https://t.me/" + M.bot_username + "?startapp" + r;
  }
  async function start() {
    document.documentElement.lang = lang;
    initTelegram();
    const meNow = initData ? refreshMe() : null;   // asked for at once, alongside drawing the menu
    if (initData && !live.length) live = cachedLive();   // the tracking strip right away; the server corrects it
    const liveNow = initData ? loadLive() : null;       // and the fresh orders, at the same time
    if (!(await loadMenu())) return;
    const gone = pruneCart(items);   // dishes that left the menu
    if (gone.length) toast(t("menu_changed", { list: gone.join(", ") }));
    if (offline) retryMenu();
    // the team (owner, admins, kitchen, riders) open straight into their own dashboard; the shop button still
    // reaches the menu. The role is remembered so the menu doesn't flash first.
    const crew = (r) => ["rider", "kitchen", "admin", "owner", "operator", "waiter"].includes(r);
    // which screen to open: the bot's buttons add #track, #rider…; Telegram adds its own data after it
    // (#track&tgWebAppData=…), and a t.me/<bot>?startapp=track link passes it as the start parameter
    const route = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || location.hash.slice(1).split("&")[0];
    // opened in an ordinary browser (a shared link, Instagram…): go to the same screen inside Telegram.
    // #web keeps the plain web page, for looking at the menu on a computer.
    if (!initData && route !== "web" && tgLink()) return location.replace(tgLink(route));
    // screens a team member opens as a customer: their own order, a rating, the menu itself
    const dish = /^dish-/.test(route || "") && items[route.slice(5)] ? route.slice(5) : "";   // from the daily message
    const asCustomer = ["menu", "track", "rate", "web", "build"].includes(route) || !!dish || pendingPay();
    const joining = /^join-[A-Za-z0-9]{6,40}$/.test(route || "") ? route.slice(5) : "";   // a team invite link
    const wantStaff = !!joining || route === "staff" || (crew(store.get("k1_role")) && !asCustomer);
    if (joining) $("#app").innerHTML = '<p class="empty low">Joining the KT Kitchen team…</p>';
    else if (!wantStaff) { if (route === "menu") renderMenu(); else renderHome(); }
    if (!initData) { if (wantStaff) renderHome(); return; }
    await meNow;
    if (joining) {
      try {
        await allowMessages();   // new orders and jobs come to them from the bot
        const r = await api("/api/join", { code: joining });
        me.role = r.role; haptic("ok");
        if (!r.already) toast("Welcome to the team!");
      } catch (e) { toast(e.message); }
    }
    if (route === "rider" && !me.role) return go("rider");
    if (crew(me.role)) store.set("k1_role", me.role); else store.remove("k1_role");
    if (me.role && !asCustomer) return go("staff");
    if (pendingPay()) go("chapa");   // back from the payment page
    else if (route === "track") go("track");
    else if (route === "build" && M.builder) go("build");
    else if (me.awaiting && onShop()) renderDone({ next: "receipt", total: me.awaiting.total, account: me.awaiting.account,
      bill: me.awaiting.bill ? Object.assign({ pay: me.awaiting.account.name }, me.awaiting.bill) : null });
    else if (onShop()) repaint();
    if (liveNow) liveNow.finally(() => schedLive()); else kickLive();
    if (dish && onShop()) return openSheet(dish);   // straight to today's dish
    if (!maybeAskRating(route === "rate") && route !== "track") setTimeout(() => showAnnouncement(), 900);
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("#menu-retry")) { $("#app").innerHTML = '<p class="empty low">' + T("loading") + "</p>"; start(); }
  });
  // shared with staff.js
  window.K1 = { tg, initData, $, esc, api, fetchBlob, store, money, haptic, toast, clock, items: () => items, menu: () => M, go, syncBack, showAnnouncement, pickFile,
    lang: () => lang, langShort: () => I.SHORT[lang], langLabel: () => T("language"),
    mountMap, mark, sweep, fit, locate, kmText, distKm, CITY, maps: () => maps,
    setView: (v) => { view = v; },
    // staff sheets are dialogs too, and Telegram's back button closes them
    setSheet: (html) => { $("#sheet").className = "sheet"; $("#sheet").innerHTML = html; sheetItem = sheetItem || { other: true, staff: true }; showSheet(); syncBack(); },
    closeSheet: () => { closeSheet(); },
    ver: VER, count, view: () => view, isOpen: () => me.open || laterOnly(), ic, nav, repaint,
    addToCart: (key, n) => add(key, n),
    startTake, prepFile,
    refreshMenu: async () => { setMenu(await api("/api/menu")); cacheMenu(M); offline = false; } };
  start();
})();
