# OpenClip campaign feed

A live board of clipping campaigns in the 💰┃campaigns channel of the OpenClip
Discord server. Sources:

- **Content Rewards** (formerly "Whop Content Rewards"): its public discover API,
  newest clipping campaigns first. Launches show up within minutes, and spend is
  refreshed every few hours by Content Rewards.
- **Vyro** (Beast Industries): the newest campaigns on vyro.com/campaigns, with
  exact budget left.

Each run (every 30 minutes on GitHub Actions, `.github/workflows/feed.yml`):

1. Posts campaigns launched in the last 7 days that are active, at most 80% spent
   and have at least $200 left. The first run posts the newest 15.
2. Edits every post whose budget changed, so the numbers stay current.
3. Deletes a post once its campaign passes 80% spent, gets locked, or ends.

The limits are constants at the top of `campaigns.js`. One header message at the top
of the channel explains the board and lists other clipping platforms.

`campaigns-seen.json` holds the message id of every live post. On GitHub it is kept
between runs in the Actions cache. If that cache is lost, the next run starts over and
the old posts stay in the channel; delete them by hand.

## Setup

The workflow needs one repository secret, `CAMPAIGNS_WEBHOOK_URL`: the Discord
webhook URL for the channel. Treat it like a password.

To run locally (Node 22+), put the same value in `.env`:

```
CAMPAIGNS_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

then `npm run dry-run` to preview or `npm start` to update the channel. Don't run
`npm start` locally while the GitHub workflow is on: the two keep separate state and
would post duplicates.

## If it stops posting

A source changed its site. The run log names the source that failed; the other one
keeps working. Content Rewards is read in `fetchContentRewards`, Vyro in `fetchVyro`.
