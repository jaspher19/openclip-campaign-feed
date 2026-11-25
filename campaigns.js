import { readFile, writeFile } from 'node:fs/promises';

// Posts new Content Rewards campaigns to a Discord channel through a webhook.
// Usage: npm start              -> post new campaigns
//        npm run dry-run        -> print what would be posted, change nothing
//
// Logged-out visitors are shown campaigns a few days after launch, so posts lag
// behind what a logged-in Content Rewards account sees.

const SOURCE_URL = 'https://contentrewards.com/discover';
const CAMPAIGN_URL = (id) => `https://contentrewards.com/c/campaigns/${id}`;
const STATE_FILE = new URL('./campaigns-seen.json', import.meta.url);
const FIRST_RUN_POSTS = 5;
const MAX_POSTS_PER_RUN = 20;
const MAX_SPENT_PERCENT = 80;
const EMBEDS_PER_MESSAGE = 10;
const COLOR = 0x8b5cf6;

const dryRun = process.argv.includes('--dry-run');
const webhookUrl = process.env.CAMPAIGNS_WEBHOOK_URL;

// The page streams its data as JS string chunks: self.__next_f.push([1,"..."]).
function decodeStream(html) {
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  for (const m of html.matchAll(re)) chunks.push(JSON.parse(m[1]));
  return chunks.join('');
}

// Pull every {"campaign":{...}} object out of the decoded stream by brace matching.
function extractCampaigns(stream) {
  const byId = new Map();
  const marker = '"campaign":{';
  let from = 0;
  while ((from = stream.indexOf(marker, from)) !== -1) {
    const start = from + marker.length - 1;
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let i = start; i < stream.length; i++) {
      const ch = stream[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    from = start + 1;
    if (end === -1) continue;
    try {
      const c = JSON.parse(stream.slice(start, end + 1));
      if (c.id && c.title && !byId.has(c.id)) byId.set(c.id, c);
    } catch {
      // Not a full campaign record (e.g. a reference); skip it.
    }
  }
  return [...byId.values()];
}

// React Server Components escape a literal leading "$" as "$$".
const unescape = (v) => (typeof v === 'string' && v.startsWith('$$') ? v.slice(1) : v);

const money = (n) =>
  n >= 1000 ? `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '')}K` : `$${Math.round(n)}`;

const budgetLeft = (c) => c.availableBudgetRaw ?? (c.budgetTotalRaw ?? 0) - (c.budgetSpentRaw ?? 0);

function stillWorthJoining(c) {
  const total = c.budgetTotalRaw ?? 0;
  if (total <= 0 || budgetLeft(c) <= 0) return false;
  return ((total - budgetLeft(c)) / total) * 100 <= MAX_SPENT_PERCENT;
}

const PLATFORM_NAMES = { tiktok: 'TikTok', instagram: 'Instagram', youtube: 'YouTube', x: 'X', twitter: 'X', facebook: 'Facebook' };

function toEmbed(c) {
  const rate = unescape(c.ratePer1kLabel);
  const payout = rate
    ? { name: '💵 Rate', value: `${rate} / 1K views` }
    : c.poolCents
      ? { name: '🏆 Prize pool', value: `${money(c.poolCents / 100)}, split among top clippers` }
      : { name: '💵 Payout', value: 'See campaign' };
  const fields = [
    { ...payout, inline: true },
    { name: '💰 Budget left', value: `${money(budgetLeft(c))} of ${money(c.budgetTotalRaw ?? 0)}`, inline: true },
  ];
  if (c.platforms?.length) {
    fields.push({ name: '📱 Platforms', value: c.platforms.map((p) => PLATFORM_NAMES[p] ?? p).join(', '), inline: true });
  }
  if (c.category) fields.push({ name: '🏷️ Category', value: unescape(c.category), inline: true });
  if (c.requiresApplication) fields.push({ name: '📝 Note', value: 'Requires an application', inline: true });

  const description = unescape(c.description ?? '');
  return {
    title: unescape(c.title).slice(0, 256),
    url: CAMPAIGN_URL(c.id),
    color: COLOR,
    author: { name: unescape(c.brand ?? 'Content Rewards').slice(0, 256), ...(c.avatar ? { icon_url: c.avatar } : {}) },
    description: description.length > 300 ? `${description.slice(0, 297)}...` : description,
    fields,
    ...(c.thumbnail ? { image: { url: c.thumbnail } } : {}),
    footer: { text: 'Content Rewards · click the title to join' },
    ...(c.launchedAtMs ? { timestamp: new Date(c.launchedAtMs).toISOString() } : {}),
  };
}

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

async function postEmbeds(embeds) {
  for (let i = 0; i < embeds.length; i += EMBEDS_PER_MESSAGE) {
    const body = {
      username: 'Campaign Feed',
      embeds: embeds.slice(i, i + EMBEDS_PER_MESSAGE),
      allowed_mentions: { parse: [] },
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${webhookUrl}?wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) break;
      if (res.status === 429) {
        const retry = Number((await res.json()).retry_after ?? 2);
        await new Promise((r) => setTimeout(r, retry * 1000));
        continue;
      }
      throw new Error(`Discord webhook failed: ${res.status} ${await res.text()}`);
    }
  }
}

async function main() {
  if (!dryRun && !webhookUrl) {
    console.error('Missing CAMPAIGNS_WEBHOOK_URL.');
    process.exit(1);
  }

  const res = await fetch(SOURCE_URL, { headers: { 'User-Agent': 'Mozilla/5.0 (campaign feed)' } });
  if (!res.ok) throw new Error(`Could not load ${SOURCE_URL}: ${res.status}`);
  const campaigns = extractCampaigns(decodeStream(await res.text()));
  if (!campaigns.length) throw new Error('Found no campaigns on the page; the site layout may have changed.');

  const state = await loadState();
  const seen = new Set(state?.seen ?? []);
  const unseen = campaigns.filter((c) => !seen.has(c.id));
  // Campaigns that are nearly spent are marked seen without posting; they won't refill.
  const spent = unseen.filter((c) => !stillWorthJoining(c));
  const fresh = unseen
    .filter(stillWorthJoining)
    .sort((a, b) => (a.launchedAtMs ?? 0) - (b.launchedAtMs ?? 0));

  // On the very first run only show the newest few, so the channel isn't flooded.
  const limit = state ? MAX_POSTS_PER_RUN : FIRST_RUN_POSTS;
  const toPost = fresh.slice(-limit);
  const skipped = state ? [...spent] : [...spent, ...fresh.slice(0, -limit)];

  console.log(
    `Found ${campaigns.length} campaigns: ${unseen.length} new, ${spent.length} over ${MAX_SPENT_PERCENT}% spent, posting ${toPost.length}.`
  );
  if (dryRun) {
    for (const embed of toPost.map(toEmbed)) {
      console.log(`- ${embed.title} | ${embed.author.name} | ${embed.fields.map((f) => `${f.name}: ${f.value}`).join(' | ')}`);
    }
    return;
  }

  await postEmbeds(toPost.map(toEmbed));
  for (const c of [...skipped, ...toPost]) seen.add(c.id);
  // Remember only ids still on the page plus recent history, so the file stays small.
  const live = new Set(campaigns.map((c) => c.id));
  const kept = [...seen].filter((id) => live.has(id)).concat([...seen].filter((id) => !live.has(id)).slice(-500));
  await writeFile(STATE_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), seen: kept }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
