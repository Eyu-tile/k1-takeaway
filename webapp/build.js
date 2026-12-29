/* "Build a beyaynetu": the customer lays wot, vegetables and salad on a tray of injera and orders the tray
   they made. The owner and cashiers set the pieces and prices (staff app → More → Beyaynetu builder); the
   server prices every tray itself (builder.py), so the number shown here is only a preview of the quote.
   Piece pictures: /app/static/build/<look>.webp; how big each lies on the tray is in looks.js (window.K1Looks). */
(() => {
  "use strict";
  // loaded before app.js (so a built tray in a saved cart is known from the first paint); app.js's helpers
  // (window.K1) are picked up on first use
  let G, $, esc, haptic, toast;
  const ready = () => { if (!G && window.K1) { G = window.K1; ({ $, esc, haptic, toast } = G); } return G; };
  const I = window.K1T, ic = window.K1Icons.ic;
  const t = (k, v) => I.t(G.lang(), k, v);
  const T = (k, v) => esc(t(k, v));

  // where each portion's middle goes, as a share of the tray, for 1, 2, 3… portions (six is the usual platter)
  const RING = {
    1: [[.5, .5]], 2: [[.33, .5], [.67, .5]], 3: [[.5, .27], [.29, .64], [.71, .64]], 4: [[.31, .31], [.69, .31], [.31, .69], [.69, .69]],
    5: [[.5, .2], [.79, .41], [.68, .75], [.32, .75], [.21, .41]],
    6: [[.306, .255], [.685, .255], [.205, .612], [.515, .535], [.815, .6], [.55, .815]],
  };
  const src = (look) => "/app/static/build/" + look + ".webp?v=" + G.ver;
  const size = (look) => (window.K1Looks && window.K1Looks[look]) || [.3, .3];

  let B = null, picks = {}, undo = [], tab = "wot", done = false, fresh = "";   // picks: piece id -> how many

  const piece = (id) => B.pieces.find((p) => p.id === id);
  const inGroup = (g) => Object.keys(picks).reduce((a, id) => a + (piece(id).group === g ? picks[id] : 0), 0);
  const price = () => B.base + Object.keys(picks).reduce((a, id) => a + piece(id).price * picks[id], 0);
  const base = (b) => (b.groups[0] || {}).id;   // the injera: everything else lies on it
  // the cart key, written the server's way: each piece once with its count, in the owner's order (injera first)
  function keyOf() {
    const ids = [];
    B.groups.forEach((g) => B.pieces.forEach((p) => { if (p.group === g.id && picks[p.id]) ids.push(p.id); }));
    return "build:" + ids.map((id) => id + (picks[id] > 1 ? "*" + picks[id] : "")).join("-");
  }
  function missing() {
    const g = B.groups.find((x) => inGroup(x.id) < x.min);
    return g ? t("build_need_" + g.id) : "";
  }

  // ---- the tray ----
  function trayHTML(list) {   // [look, fresh?]
    const n = list.length;
    let spots = RING[n];
    if (n > 6) {   // more than a platter holds: one in the middle ring by ring, a little smaller
      const outer = Math.min(n - 1, 9), inner = n - outer;
      spots = Array.from({ length: outer }, (_, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / outer; return [.5 + .335 * Math.cos(a), .5 + .335 * Math.sin(a)]; })
        .concat(Array.from({ length: inner }, (_, i) => { const a = i * 2 * Math.PI / inner, r = inner > 1 ? .12 : 0; return [.5 + r * Math.cos(a), .5 + r * Math.sin(a)]; }));
    }
    const k = n > 6 ? Math.max(.52, .8 - (n - 7) * .05) : 1;
    return '<img class="binj" alt="" src="' + src("injera") + '">' + list.map(([look, isNew], i) => {
      const [w, h] = size(look), [x, y] = spots[i];
      return '<img class="bpc' + (isNew ? " drop" : "") + '" alt="" src="' + src(look) + '" style="width:' + (w * k * 100).toFixed(1) + "%;height:" + (h * k * 100).toFixed(1) + "%;left:" + ((x - w * k / 2) * 100).toFixed(1) + "%;top:" + ((y - h * k / 2) * 100).toFixed(1) + '%">';
    }).join("");
  }
  // a small picture of a built tray (cart lines, order history)
  function thumb(key) {
    const parts = parse(key);
    if (!parts) return '<span class="noimg">' + ic("pot", 28) + "</span>";
    const list = [];
    parts.forEach(([p, n]) => { if (p.look !== "injera") for (let i = 0; i < n; i++) list.push([p.look, false]); });
    return '<span class="btray mini">' + trayHTML(list) + "</span>";
  }

  // ---- reading a cart key (the same rules as builder.parse on the server) ----
  function parse(key) {
    if (!ready()) return null;
    const b = (G.menu() || {}).builder;
    if (!b || typeof key !== "string" || key.indexOf("build:") !== 0 || key.length > 240) return null;
    const seen = {}, per = {}, parts = [];
    for (const tok of key.slice(6).split("-")) {
      const [id, n0] = tok.split("*"), n = n0 === undefined ? 1 : Number(n0);
      const p = b.pieces.find((x) => x.id === id);
      if (!p || seen[id] || !(n >= 1 && n <= b.max_each) || (n0 !== undefined && n < 2)) return null;
      seen[id] = true;
      per[p.group] = (per[p.group] || 0) + n; parts.push([p, n]);
    }
    if (!parts.length || parts[0][0].group !== base(b)) return null;
    for (const g of b.groups) if ((per[g.id] || 0) < g.min || (per[g.id] || 0) > g.max) return null;
    return parts;
  }
  function resolve(key) {
    const parts = parse(key);
    if (!parts) return null;
    const b = G.menu().builder, food = t("your_food");
    const name = food + ": " + parts.map(([p, n]) => p.name + (n > 1 ? " ×" + n : "")).join(", ");
    const cat = (G.menu().categories.find((c) => c.id === "platters") || {}).id || "build";
    return { item: { id: key, name: food, category: cat, image: "", variants: [], build: true }, name, price: b.base + parts.reduce((a, [p, n]) => a + p.price * n, 0) };
  }

  // ---- the screen ----
  function open() {
    ready();
    const now = (G.menu() || {}).builder;
    if (!now) { toast(t("build_off")); return G.go("home"); }
    const gone = B && Object.keys(picks).some((id) => !now.pieces.some((p) => p.id === id));
    B = now;
    if (!Object.keys(picks).length || done || gone) start();
    paint(true);
  }
  function start() {
    picks = {}; undo = []; done = false; fresh = "";
    const first = B.pieces.find((p) => p.group === base(B));   // the injera is on the tray already
    if (first) picks[first.id] = 1;
    const next = B.groups[1];
    tab = next && B.pieces.some((p) => p.group === next.id) ? next.id : base(B);
  }
  function stageHTML() {
    const list = [];
    if (!done) B.groups.slice(1).forEach((g) => B.pieces.filter((p) => p.group === g.id).forEach((p) => { for (let i = 0; i < (picks[p.id] || 0); i++) list.push([p.look, p.id === fresh && i === picks[p.id] - 1]); }));
    return '<div class="btray" id="btray">' + (done ? "" : trayHTML(list.filter((x) => x[0] !== "injera"))) + "</div>";
  }
  function piecesHTML() {
    return B.pieces.filter((p) => p.group === tab).map((p) => {
      const n = picks[p.id] || 0;
      return '<div class="bcell"><button class="bpick' + (n ? " on" : "") + '" data-bpick="' + esc(p.id) + '" aria-pressed="' + !!n + '"><img alt="" loading="lazy" src="' + src(p.look) + '"><span>' + esc(p.name) + "</span><b>" + esc(G.money(p.price)) + "</b>" +
        (n ? '<i class="badge">' + n + "</i>" : "") + "</button>" + (n && tab !== base(B) ? '<button class="bminus" data-bminus="' + esc(p.id) + '" aria-label="' + T("less") + '">' + ic("minus", 16) + "</button>" : "") + "</div>";
    }).join("");
  }
  function hint() {
    const g = B.groups.find((x) => x.id === tab) || {}, n = inGroup(tab);
    return T(g.max === 1 ? "build_one" : "build_upto", { max: g.max, n });
  }
  function paint(first) {
    const need = missing(), y = document.querySelector("#bpieces"), left = y ? y.scrollLeft : 0;
    const groups = B.groups.filter((g) => B.pieces.some((p) => p.group === g.id));
    if (!groups.some((g) => g.id === tab)) tab = groups[0].id;
    $("#app").innerHTML = '<div class="pad docked"><header class="hd"><button class="rnd" data-go="back" aria-label="' + T("back_aria") + '">' + ic("back") + "</button><h1>" + T("build_title") + "</h1>" +
      (undo.length && !done ? '<button class="link" data-bundo="1">' + T("build_undo") + "</button>" : "") +
      '<button class="rnd cart-btn" data-go="cart" aria-label="' + T("cart_aria") + '">' + ic("cart") + (G.count() ? '<b class="badge">' + G.count() + "</b>" : "") + "</button></header>" +
      '<div class="bstage">' + stageHTML() + (done ? '<div class="bdone"><span class="tick">' + ic("check", 36) + "</span><b>" + T("build_added") + "</b></div>" : "") + "</div>" +
      (done ? "" : '<div class="scroll" id="btabs">' + groups.map((g) => '<button class="pill' + (g.id === tab ? " on" : "") + '" data-btab="' + g.id + '">' + T("g_" + g.id) + (inGroup(g.id) ? "<em>" + inGroup(g.id) + "</em>" : "") + "</button>").join("") + "</div>" +
        '<div class="scroll pieces" id="bpieces">' + piecesHTML() + '</div><p class="mut">' + hint() + "</p>") + "</div>" +
      '<div class="dock"><div class="row">' + (done ? '<button class="btn t grow" data-bagain="1">' + T("build_again") + '</button><button class="btn grow" data-go="cart">' + T("view_cart") + "</button>" :
        '<div class="grow"><small>' + (need ? esc(need) : T("your_food")) + '</small><b class="sumbig">' + esc(G.money(price())) + '</b></div><button class="btn wide" data-badd="1"' + (need || !G.isOpen() ? " disabled" : "") + ">" + T("build_add") + "</button>") + "</div></div>";
    if (first) window.scrollTo(0, 0);
    const now = document.querySelector("#bpieces"); if (now) now.scrollLeft = left;
    const on = document.querySelector("#btabs .on"); if (on) on.parentNode.scrollLeft = Math.max(0, on.offsetLeft - 90);
    fresh = "";
  }
  function snapshot() { undo.push(Object.assign({}, picks)); if (undo.length > 40) undo.shift(); }
  function pick(id) {
    const p = piece(id), g = B.groups.find((x) => x.id === p.group);
    if (g.max === 1) {   // one of these at a time: the new one takes the old one's place
      if (picks[id]) { if (g.min) return; snapshot(); delete picks[id]; haptic("soft"); return paint(); }
      snapshot();
      B.pieces.forEach((x) => { if (x.group === g.id) delete picks[x.id]; });
      picks[id] = 1; fresh = id; haptic("light");
      return paint();
    }
    if ((picks[id] || 0) >= B.max_each || inGroup(p.group) >= g.max) { haptic("heavy"); return toast(t("build_limit")); }
    snapshot();
    picks[id] = (picks[id] || 0) + 1; fresh = id;
    haptic("light");
    paint();
  }
  function minus(id) {
    if (!picks[id]) return;
    snapshot();
    if (picks[id] > 1) picks[id]--; else delete picks[id];
    haptic("soft");
    paint();
  }
  // the tray shrinks into the cart
  function addToCart() {
    if (missing()) return;
    const tray = $("#btray"), cart = $(".cart-btn");
    G.addToCart(keyOf(), 1);
    done = true;
    haptic("medium");
    const finish = () => { if (G.view() === "build") paint(); };
    if (!tray || !cart || !tray.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
    const a = tray.getBoundingClientRect(), b = cart.getBoundingClientRect(), fly = tray.cloneNode(true);
    fly.removeAttribute("id");
    fly.style.cssText = "position:fixed;margin:0;z-index:60;left:" + a.left + "px;top:" + a.top + "px;width:" + a.width + "px;height:" + a.height + "px";
    document.body.appendChild(fly);
    tray.style.visibility = "hidden";
    fly.animate([{ transform: "none", opacity: 1 }, { transform: "translate(" + (b.left + b.width / 2 - a.left - a.width / 2) + "px," + (b.top + b.height / 2 - a.top - a.height / 2) + "px) scale(.08)", opacity: .7 }],
      { duration: 600, easing: "cubic-bezier(.5,-.1,.7,1)" }).onfinish = () => { fly.remove(); finish(); };
  }

  document.addEventListener("click", (e) => {
    if (!ready() || G.view() !== "build") return;
    const el = e.target.closest("button");
    if (!el || el.disabled) return;
    const d = el.dataset;
    if (d.bpick) pick(d.bpick);
    else if (d.bminus) minus(d.bminus);
    else if (d.btab) { tab = d.btab; haptic("soft"); paint(); }
    else if (d.bundo) { if (undo.length) { picks = undo.pop(); haptic("soft"); paint(); } }
    else if (d.badd) addToCart();
    else if (d.bagain) { start(); haptic("light"); paint(true); }
  });

  window.K1Build = { open, resolve, thumb, parse };
})();
