# OpenClip campaign feed

A live board of clipping campaigns in the 💰┃campaigns channel of the OpenClip
Discord server. Sources:

- **Content Rewards** (formerly "Whop Content Rewards"): its public discover API,
  newest clipping campaigns first. Launches show up within minutes, and spend is
  refreshed every few hours by Content Rewards.
- **Vyro** (Beast Industries): the newest campaigns on vyro.com/campaigns, with
  exact budget left.

Every 10 minutes, on GitHub Actions:

1. Posts campaigns launched in the last 3 days that are active, at most 80% spent
   and have at least $200 left. The first run posts the newest 15; later runs post
   up to 15 at a time.
2. Edits every post whose budget changed, so the numbers stay current.
3. Deletes a post once its campaign passes 80% spent, gets locked, or ends.

The limits are constants at the top of `campaigns.js`. One header message at the top
of the channel explains the board and lists other clipping platforms.

## How it runs

GitHub's own schedule is unreliable for small repos (the old hourly job ran every
5-7 hours), so `.github/workflows/feed.yml` runs one job that loops for about 5h40m,
updating every 10 minutes, then starts the next run itself. A `*/30` schedule is a
backup that restarts the chain if it breaks. The repo is public, so Actions minutes
are free.

`campaigns-seen.json` holds the message id of every live post. It is saved to the
`feed-state` branch after every update. If it is lost, the next run starts over and
the old posts stay in the channel; delete them by hand first.

The workflow needs one repository secret, `CAMPAIGNS_WEBHOOK_URL`: the Discord
webhook URL for the channel. Treat it like a password. To stop the feed, disable the
workflow in the Actions tab.

Locally (Node 22+), with `CAMPAIGNS_WEBHOOK_URL=...` in `.env`, `npm run dry-run`
previews a run without touching Discord. Don't run `npm start` locally while the
workflow is on: it would post duplicates.

`run-feed.ps1` is the old Windows scheduled-task runner, kept in case the feed moves
back to a PC.

## If it stops posting

A source changed its site. The Actions run log names the source that failed; the other one
keeps working. Content Rewards is read in `fetchContentRewards`, Vyro in `fetchVyro`.
