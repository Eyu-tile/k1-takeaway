# KT Kitchen · Telegram ordering bot

Ethiopian food, ordered inside Telegram. Customers browse the menu with photos, order, pay and follow their
delivery in a Mini App; the whole team (owner, cashier, operator, waiter, kitchen, riders) works in the same app.

This is a stand-alone project: its own repository, bot, database and hosting.

## What customers see

- **Home**: offers, best sellers, menu sections and "Build your own beyaynetu". The bar at the bottom leads to
  Home, Track, Search, Orders and Profile.
- **Dish → cart → checkout**: portions, notes for the kitchen, a drink suggestion, delivery or pickup, a pin on the
  map, saved places, order for later, a promo code and loyalty stamps.
- **Payment**: cash, telebirr / CBE transfer (they upload the receipt), or online through Chapa if it is set up.
- **Track**: accepted with a ready time, ready, the rider moving on the map, a 4-digit delivery code, then a rating.
- English, አማርኛ and Afaan Oromoo. The Amharic and Oromo texts are a first draft: have a native speaker read
  `webapp/i18n.js`, `webapp/staff_i18n.js`, `i18n.py` and `i18n_extra.py`.

Ordering by chatting with the bot works too. With an Anthropic API key it understands Amharic, Afaan Oromo and
English; without one it uses simple English keywords.

## The team

Everyone opens the same Mini App and sees the screen for their job (or sends `/staff` to the bot):

| Role | What they get |
|---|---|
| **Owner** | The order board, Sales, Map, Menu, and More: team, stats, offers, shop rules, beyaynetu builder, payment accounts. **More → Team screens** opens any role's own screen and works it as they would |
| **Cashier** | The order board and the day's sales: accept with a ready time or reject, pick a rider, take the riders' cash, open or close the shop |
| **Operator** | Takes phone orders, and checks receipts and cash orders before they reach the cashier |
| **Waiter** | Takes table orders and sees what is ready to serve |
| **Kitchen** | Tickets to cook with the notes, a countdown and one big Ready button. Works well on a tablet |
| **Rider** | Jobs to pick up (the first tap wins), map, call, cash to collect, the customer's code, and their history |

The bot also messages each person privately when something needs them.

**Maps and live tracking** (free: OpenStreetMap through the Leaflet library, no Google key or card needed)

- Customers pin their door on a map at checkout ("My location" finds them), or share a location in the chat.
- When the rider sets off, the customer's tracker shows a live map: the rider's scooter moving towards
  their house, the distance and about how many minutes are left.
- Riders share their position two ways: from the app while it's open (it starts by itself when they head
  out), and as a Telegram **Live Location** in the bot chat (📎 → Location → Share My Live Location), which
  keeps updating with the phone in their pocket. The bot asks them for it when they pick up an order.
- Riders get a **Navigate** button that opens turn-by-turn directions in Google Maps (a plain link, free).
- The owner has a **Map** tab: every rider, every delivery, and the shop. Set the shop's location once there
  ("I'm at the shop"), so distances start from it.
- Customers only see a rider's position while that rider is bringing *their* order.

**Setting up the team**

1. Send `/myid` to the bot, put the number in `OWNER_IDS` (Render → Environment) and redeploy. You are now
   the owner. Several owners: separate the numbers with commas.
2. Open the app → **More → Team and invites** → "+ Rider" (or Cashier, Operator, Waiter, Kitchen) and send the link to that person. They
   open it, tap Start, and they're in. Each link works once, for 7 days. Only the owner can invite people.
3. Riders put their phone number in once, in their screen, so customers can call them.

## Running the shop day to day

**Riders sign up themselves.** Share `https://t.me/<your bot>?start=rider` (More → Team → Find riders, or
customers tap "Become a rider" in the app). It opens a one-page form in the app: their Telegram phone number
(one tap, it must be their own), vehicle, plate and a selfie. No ID documents. Owners and admins approve or reject under Team or in the chat.
Riders switch **on / off duty** in their screen or with `/duty`; only riders on duty get jobs.

**Nothing gets forgotten.** Every minute the bot checks: a new order nobody accepted pings the admins
again, a late order gets an apology to the customer and a warning to the admins, a ready delivery with no
rider is flagged, and orders for later remind the kitchen when it's time to cook.

**More → Shop rules** (owner): opening hours (the shop opens and closes by itself), delivery fee by distance and
the furthest you deliver, fake-order protection (a first cash order needs the customer's Telegram phone
number, and a limit of open orders per customer), alarm times, packing (box or foil), order-for-later and the loyalty
reward. **More → Offers and messages**: the pop-up, menu discount, daily dish message and **promo codes**. Admins can **block** a customer from an order card.

**Delivery code.** Each delivery has a 4-digit code the customer sees. The rider types it to mark the
order delivered. **Phone orders have no code**: the caller has no app to read it from, so the rider taps
**Delivered** and the cashier is told and confirms it. The customer also gets "your rider is 2 minutes away".

**Cash.** The Map tab shows each rider's cash in hand; tap **Received** when they hand it over.

**More → Stats**: today / 7 / 30 days, sales, average order, delivery time, ratings, top dishes, riders,
payments, and a CSV file of the orders sent to your chat (opens in Excel or Google Sheets). Owners get a
summary in the chat every night after closing.

**Menu**: switch off a dish that ran out today, change prices, hide a dish, or add one. Its photo is taken or picked on the phone; **Edit** changes the photo of any dish (kept in the database, so a deploy doesn't lose it).

**Chapa (online payments).** Optional. Put your secret key in `CHAPA_SECRET_KEY` (Render → Environment;
never in the chat). In the Chapa dashboard set the webhook URL to `<your site>/chapa/webhook` and copy its secret
into `CHAPA_WEBHOOK_SECRET`. A test key (`CHASECK_TEST-…`) takes no real money. Every payment is checked with
Chapa itself before the order is made.

**Staff group.** Optional: a backup log where every order is posted, with working buttons, and where "Talk to us"
chats arrive (reply to a message to answer the customer).

## Menu, photos and details

- `menu_snapshot.json` is the menu: sections, dishes, prices, photos. If you ever have a website with a menu API, put
  its address in `menu_api` in `restaurant.json` and the bot follows it.
- Add a dish photo: `python tools/make_images.py photo.jpg "Doro Wat"`. The same tool without a photo redraws the
  banner, section covers and the bot's profile picture.
- Photo sources and licences are in `assets/PHOTO_CREDITS.md`.
- `restaurant.json`: phones, address, hours, social links, `review_url`, telebirr / CBE accounts (a method stays
  hidden until it has a number; the owner can also fill them in in the app) and which drinks to suggest.

## Run it on your computer

```bash
pip install -r requirements.txt
```

```bash
cp .env.example .env
```

Fill in `TELEGRAM_BOT_TOKEN` (from @BotFather) and `OWNER_IDS`, then:

```bash
python bot.py
```

On a computer the bot works in the chat only. The Mini App needs a public https address, so it runs on the hosting.

## Hosting on Render

1. **Database:** create a new, empty database at turso.tech. Copy its URL (`libsql://...`) and create a token.
   Render's free disk is wiped on every restart, so the orders live there.
2. **Render, the quick way:** signed in to the right Render account, open
   [this link](https://render.com/deploy?repo=https://github.com/Eyu-tile/k1-takeaway). It reads `render.yaml`, asks for the
   bot token and the database address and token, and creates the service. Add `OWNER_IDS` afterwards.
   Or by hand: New → Web Service → pick this repository, then:
   - Language: Python 3. Region: Frankfurt.
   - Build command: `pip install -r requirements.txt`
   - Start command: `python bot.py`
   - Health check path (Advanced): `/health`
   - Environment variables: `TELEGRAM_BOT_TOKEN`, `OWNER_IDS`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and optionally
     `ANTHROPIC_API_KEY`, `STAFF_CHAT_ID` and the Chapa keys. (The Python version comes from `.python-version`.)
3. The bot sets up its webhook and the **Order** button by itself. Optional: @BotFather → your bot → Bot Settings →
   Configure Mini App → `https://<your-service>.onrender.com/app`.
4. Don't run the bot on your computer with the same token at the same time: the one started last takes the messages.

`/health` answers `ok` while the bot can work, and 503 when it can't reach its database. The free plan sleeps after 15
minutes without visits; on Render the bot visits itself to stay awake (`KEEP_AWAKE=0` turns that off).

### Busy evenings: how the bot keeps up

Everything runs in one process, so nothing may make it wait:

- **Database copy in memory.** With Turso, the bot keeps a copy of the whole database in memory. Reads
  (menus, order tracking, the staff screens) and writes are answered from it at once. A background
  thread sends each change on to Turso, in order, many in one round trip. If Turso is slow or away
  for a while, the bot keeps working: the changes wait and go out when it's back. After 3 minutes of
  waiting, the owners get a message. Don't redeploy then, or the waiting changes are lost.
  `DB_MEMORY_COPY=sync` makes each change wait for Turso instead; `DB_MEMORY_COPY=0` turns the copy off.
- **Deploys.** Render starts the new version before it stops the old one. Only one of them keeps a copy:
  the new one works straight against Turso until the old one has saved its last changes and stopped
  (or for 60 s at most), then loads its own. When stopping, the bot first sends its last messages and
  saves its last changes.
- **Edits by hand** in Turso's dashboard reach the bot's copy within 30 minutes, or straight away
  after a restart.
- **Telegram messages** go out in the background, so customers and staff get their answer without
  waiting for Telegram. They're spaced to stay under Telegram's limits: 25 a second, and 18 a minute
  into the staff group. At a big rush, cards in the staff group can run a few minutes behind. The staff
  screen in the Mini App is always up to date.

Measured on a test copy with Telegram's limits and a 20 ms database: 100 orders placed at the same
moment were all saved in 0.2 s with different order numbers. 500 people opening the app in 10 seconds
waited 7 ms (half of them) and under 25 ms (95 in 100). Render's free plan has a tenth of a CPU, which
is plenty for an ordinary busy evening (a few hundred people in the app). For big rushes,
Starter (half a CPU) gives five times the room. The bot is built to run as one instance, so it scales
with a bigger plan, not with more instances.

Render's free service sleeps after 15 minutes without messages and takes about a minute to wake
up. Telegram keeps the messages and delivers them once it's awake. To keep it awake, have a free
pinger such as cron-job.org open `https://<your-service>.onrender.com/health` every 10 minutes.
One service running all month fits in Render's 750 free hours.

## Files

| File | What it is |
|---|---|
| `bot.py` | Telegram handlers: customer flow, group buttons, human chat |
| `staff.py`, `ops.py`, `rules.py` | The team, the order rules every screen shares, offers, shop rules |
| `screens.py`, `i18n.py`, `i18n_extra.py` | Every chat message and button, in three languages |
| `menu.py`, `menu_source.py`, `builder.py` | The menu, and the beyaynetu builder |
| `ai.py` | Understands typed messages (Claude, with a keyword fallback) |
| `db.py`, `turso.py` | Carts, orders, ratings (SQLite file, Turso, or Postgres) |
| `webapp.py`, `webapp/` | The Mini App and its API: `app.js` + `app.css` for customers, `staff.js` + `staff.css` for the team, `build.js` the builder, `icons.js` the icons, `vendor/` the Leaflet map |
| `cards.py`, `tools/`, `assets/` | Dish pictures, covers, logo, fonts |

Run the tests with `pip install -r requirements-dev.txt` and then `python -m pytest -q`.
