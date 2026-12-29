/* The app's line icons, one 24 px set in one stroke. K1Icons.ic("cart") draws one;
   K1Icons.paint(html) swaps the emoji in the team screens' words for the matching icon, so every
   screen shares one look (attributes and what people typed into boxes are left alone). */
(() => {
  "use strict";
  const P = {"home":"M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z","track":"M21 11V7l-9-4-9 4v10l7 3M3 7l9 4 9-4M12 11v4M17 13a4 4 0 0 1 4 4c0 3-4 5-4 5s-4-2-4-5a4 4 0 0 1 4-4z","search":"M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5","orders":"M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6","user":"M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 4-6 8-6s8 2 8 6","cart":"M3 4h2l2.5 11h10L20 7H6M9 20h.01M17 20h.01","pin":"M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z","plus":"M12 5v14M5 12h14","minus":"M5 12h14","back":"M15 5l-7 7 7 7","next":"M9 5l7 7-7 7","down":"M6 9l6 6 6-6","check":"M5 12l5 5 9-10","x":"M6 6l12 12M18 6L6 18","phone":"M5 3h4l2 5-2.5 1.5a12 12 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z","chat":"M4 5h16v11H10l-5 4v-4H4zM8 9h8M8 12h5","clock":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2","star":"M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.200L12 17l-5.6 3.1 1.2-6.200L3 9.600l6.3-.800z","cash":"M3 6h18v12H3zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v.01M18 15v.01","mobile":"M7 2h10v20H7zM11 18h2","card":"M3 5h18v14H3zM3 10h18M7 15h3","cycle":"M5.5 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM18.5 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM5.5 15l4-7h6l3 7M9.5 8l3 7h-7M8 5h3M15.5 8l-3 7","car":"M3 16v-4l2-5h14l2 5v4zM3 12h18M6 16v3M18 16v3M7 14h1M16 14h1","bike":"M5 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 17h6l3-9h-3M5 14h6l3 3","bag":"M5 8h14l1 13H4zM9 8V6a3 3 0 0 1 6 0v2","gift":"M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8c-5 0-5-5-2-5 2 0 2 5 2 5s0-5 2-5c3 0 3 5-2 5","globe":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c4 5 4 13 0 18M12 3c-4 5-4 13 0 18","copy":"M8 8h12v12H8zM16 8V4H4v12h4","upload":"M12 16V4M7 9l5-5 5 5M4 16v4h16v-4","cam":"M4 7h4l2-3h4l2 3h4v13H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z","lock":"M5 11h14v10H5zM8 11V8a4 4 0 0 1 8 0v3","map":"M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15","chart":"M4 20V10M10 20V4M16 20v-7M21 20H3","menu":"M4 6h16M4 12h16M4 18h10","more":"M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z","edit":"M4 20h4L20 8l-4-4L4 16z","team":"M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM2 20c0-4 3-5 7-5s7 1 7 5M16 5a3.5 3.5 0 0 1 0 7M18 15c3 .5 4 2 4 5","bell":"M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4","pot":"M4 10h16v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zM2 10h20M9 6V4M15 6V4M12 6V3","table":"M3 9h18M6 9v11M18 9v11M12 9v6","tag":"M3 3h9l9 9-9 9-9-9zM8 8h.01","gear":"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2","alert":"M12 3l10 18H2zM12 10v5M12 18h.01","nav":"M12 2l8 19-8-5-8 5z","store":"M4 10v11h16V10M2 9l3-6h14l3 6zM9 21v-6h6v6","send":"M3 11l18-8-7 18-3-7z","target":"M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 1v4M12 19v4M1 12h4M19 12h4","walk":"M13 3h.01M12 7l-3 6 4 3v5M12 7l4 4h3M9 13l-3 8","refresh":"M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7","eye":"M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z","full":"M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5","up":"M6 15l6-6 6 6"};
  function ic(name, size, fill) {
    const s = size || 20;
    return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="' + (fill ? "currentColor" : "none") +
      '" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (P[name] || P.pot) + '"/></svg>';
  }
  const E = { "📞": "phone", "📱": "mobile", "💵": "cash", "✅": "check", "✓": "check", "🛵": "bike", "🏃": "bag", "🍽": "table", "📍": "pin", "🧾": "orders",
    "👤": "user", "⏱": "clock", "🕒": "clock", "🗓": "clock", "⏰": "clock", "⏳": "clock", "😴": "clock", "📅": "clock", "⚠": "alert", "💡": "alert", "🔔": "bell", "🔕": "bell",
    "⛶": "full", "🍳": "pot", "🍲": "pot", "🔐": "lock", "🔒": "lock", "🚫": "x", "❌": "x", "✕": "x", "🙈": "x", "↻": "refresh", "✏": "edit", "📣": "bell", "📢": "bell",
    "🔥": "tag", "🎉": "gift", "🎁": "gift", "📷": "cam", "📎": "upload", "📨": "send", "✈": "send", "📤": "send", "📲": "send", "⧉": "copy", "👁": "eye", "📄": "orders",
    "📡": "nav", "🧭": "nav", "💬": "chat", "＋": "plus", "🔎": "search", "📦": "bag", "🧻": "bag", "⌖": "target", "💳": "card", "🏠": "home", "⏭": "next", "▴": "up", "▾": "down" };
  const EMOJI = /<(textarea|option)\b[^>]*>[^<]*|<[^>]*>|⭐|🟢|⚪|[→💾]|\uFE0F|📞|📱|💵|✅|✓|🛵|🏃|🍽|📍|🧾|👤|⏱|🕒|🗓|⏰|⏳|😴|📅|⚠|💡|🔔|🔕|⛶|🍳|🍲|🔐|🔒|🚫|❌|✕|🙈|↻|✏|📣|📢|🔥|🎉|🎁|📷|📎|📨|✈|📤|📲|⧉|👁|📄|📡|🧭|💬|＋|🔎|📦|🧻|⌖|💳|🏠|⏭|▴|▾/gu;
  const strip = (s) => String(s).replace(/[\p{Extended_Pictographic}\uFE0F]\s?/gu, "");
  function paint(html) {
    return String(html).replace(EMOJI, (m, box) => {
      if (box) return box === "option" ? m.replace(/>[^<]*$/, strip) : m;
      if (m[0] === "<" || m === "") return m;
      if (m === "⭐") return '<span class="gold">' + ic("star", 15, true) + "</span>";
      if (m === "🟢") return '<i class="dot-on"></i>';
      if (m === "⚪") return '<i class="dot-off"></i>';
      return E[m] ? ic(E[m], 18) : "";
    });
  }
  window.K1Icons = { ic, paint, strip };
})();
