# Keeping Printex running 24/7 (laptop on or off)

## What actually runs where

| Piece | Where it lives | Needs your laptop? |
|---|---|---|
| Website / app (Next.js) | **Vercel** | No |
| API (FastAPI) | **Render** | No |
| Database | **Supabase** | No |
| Docker containers on your laptop | `docker compose` (printex-db, -backend, -frontend, -redis) | Yes — but this is only a **practice copy** for development |

Everyone who opens `printex-new-inventory-system.vercel.app` (browser or installed app) is talking to
Vercel + Render + Supabase. Your laptop is not involved, so it can be off. If someone ever sees the
system "not working" with the laptop off, the cause is one of the two below — not Docker.

## 1. The free Render plan falls asleep
After ~15 minutes with nobody using it, the free API sleeps; the next person waits 30–60 seconds.
Three layers keep it awake:

1. **GitHub keep-alive (already added)** — `.github/workflows/keepalive.yml` pings the API, the
   database and the website every 10 minutes from GitHub's servers. Nothing to install. After the next
   push, open the repo's **Actions** tab once and press **Enable** if GitHub asks. GitHub can delay
   scheduled jobs by a few minutes, and pauses them after 60 days with no commits — any push re-arms it.
2. **Inside the app** — the app itself wakes the API when it is opened and every 8 minutes while open.
3. **Guaranteed, no waiting ever:** in Render → your service → **Settings → Instance type → Starter**
   (about US$7/month). A paid instance never sleeps. This is the only option that is truly 100%.

Optional second pinger (free): create an account at uptimerobot.com → *Add monitor* → HTTP(s) →
`https://printex-new-inventory-system.onrender.com/health` every 5 minutes.

## 2. Database speed / pausing
- Free Supabase projects pause after a week with no use — the keep-alive above prevents that.
- In Render → Environment, `DATABASE_URL` should use Supabase's **Session pooler** (port **5432**) or a
  direct connection. Port **6543** (transaction mode) works but makes every query about 3× slower.
- Put Render and Supabase in the **same region** (Render → Settings shows its region; Supabase →
  Project Settings → General shows its).

## 3. Docker on your laptop (practice copy)
- Containers already restart themselves (`restart: unless-stopped`).
- Docker Desktop is now set to **start when you sign in to Windows** (Settings → General →
  *Start Docker Desktop when you sign in*). When it starts, the four containers come back on their own.
- A website cannot start Docker on a computer when someone logs in — browsers are not allowed to
  control programs on a laptop. That is exactly why production is on Vercel/Render/Supabase.

## 4. Why not Firebase?
Firebase could host the website (like Vercel does) or replace the database — but it cannot run the
Python API or Postgres, so adding it would mean a second system to keep in sync, with no gain in
uptime. The current set-up is already always-on; Firebase is not needed.

## If it ever looks down
1. Open `https://printex-new-inventory-system.onrender.com/health` — `{"status":"ok"}` means the API is up.
2. Open `https://printex-new-inventory-system.vercel.app/api/version` — JSON means the website is up.
3. If (1) is slow the first time, it was asleep; it will be fast after it wakes.
