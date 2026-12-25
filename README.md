# OpenClip campaign feed

A live board of clipping campaigns in the 💰┃campaigns channel of the OpenClip
Discord server. Sources:

- **Content Rewards** (formerly "Whop Content Rewards"): its public discover API,
  newest clipping campaigns first. Launches show up within minutes, and spend is
  refreshed every few hours by Content Rewards.
- **Vyro** (Beast Industries): the newest campaigns on vyro.com/campaigns, with
  exact budget left.

Each run (every 10 minutes, on the owner's PC):

1. Posts campaigns launched in the last 3 days that are active, at most 80% spent
   and have at least $200 left. The first run posts the newest 15; later runs post
   up to 15 at a time.
2. Edits every post whose budget changed, so the numbers stay current.
3. Deletes a post once its campaign passes 80% spent, gets locked, or ends.

The limits are constants at the top of `campaigns.js`. One header message at the top
of the channel explains the board and lists other clipping platforms.

## Where it runs

A Windows scheduled task, **OpenClip Campaign Feed**, runs `run-feed.ps1` every 10
minutes while the PC is on (it catches up after sleep). Output goes to `feed.log`.
It runs locally because GitHub ran the old hourly schedule only every 5-7 hours;
`.github/workflows/feed.yml` is now manual-only. Don't run both: they keep separate
state and would post duplicates.

`campaigns-seen.json` (not committed) holds the message id of every live post. If it
is lost, the next run starts over and the old posts stay in the channel; delete them
by hand first.

The webhook URL lives in `.env` as `CAMPAIGNS_WEBHOOK_URL=...` (Node 22+). Treat it
like a password. `npm run dry-run` previews a run without touching Discord.

## If it stops posting

A source changed its site. `feed.log` names the source that failed; the other one
keeps working. Content Rewards is read in `fetchContentRewards`, Vyro in `fetchVyro`.
