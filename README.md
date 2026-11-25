# OpenClip campaign feed

Posts new [Content Rewards](https://contentrewards.com/discover) clipping campaigns
into the 💰┃campaigns channel of the OpenClip Discord server, as cards with the rate,
budget left, platforms and a link to join.

- Runs every hour on GitHub Actions (`.github/workflows/feed.yml`). Run it by hand
  from the Actions tab with "Run workflow".
- Reads the public campaign list, which Content Rewards shows to logged-out visitors
  a few days after a campaign launches. There is no official API.
- Skips campaigns that are more than 80% spent (`MAX_SPENT_PERCENT` in `campaigns.js`).
- `campaigns-seen.json` remembers what was already posted so nothing repeats. On
  GitHub it is kept between runs in the Actions cache.

## Setup

The workflow needs one repository secret, `CAMPAIGNS_WEBHOOK_URL`: the Discord
webhook URL for the channel. Treat it like a password.

To run locally (Node 22+), put the same value in `.env`:

```
CAMPAIGNS_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

then `npm run dry-run` to preview or `npm start` to post.

## If it stops posting

Content Rewards may have changed their page layout. The run then fails with
"Found no campaigns on the page", and the parsing in `extractCampaigns` needs updating.
