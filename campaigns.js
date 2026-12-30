import { readFile, writeFile } from 'node:fs/promises';

// Live clipping-campaign board for a Discord channel, posted through a webhook.
//
// Every run it:
//   1. reads live campaigns from Content Rewards (the old "Whop Content Rewards") and Vyro,
//   2. posts campaigns that launched recently and still have budget,
//   3. edits posts whose budget changed, so the numbers stay current,
//   4. deletes posts once a campaign is over MAX_SPENT_PERCENT spent, locked, or ended.
//
// Usage: npm start          -> update the channel
//        npm run dry-run    -> print what would change, touch nothing

const STATE_FILE = new URL('./campaigns-seen.json', import.meta.url);
const MAX_SPENT_PERCENT = 80;
const MIN_BUDGET_LEFT = 200; // dollars
const NEW_WITHIN_DAYS = 3; // only campaigns launched this recently get posted
const FIRST_RUN_POSTS = 15;
const MAX_NEW_POSTS_PER_RUN = 15;
const CR_PAGES = 4; // 50 newest clipping campaigns per page
const UA = { 'User-Agent': 'Mozilla/5.0 (campaign feed)', Accept: 'application/json' };

const dryRun = process.argv.includes('--dry-run');
const webhookUrl = process.env.CAMPAIGNS_WEBHOOK_URL;

const PLATFORM_NAMES = { tiktok: 'TikTok', instagram: 'Instagram', youtube: 'YouTube', x: 'X', twitter: 'X', facebook: 'Facebook' };
const SOURCES = {
  cr: { label: 'Content Rewards', color: 0x8b5cf6 },
  vyro: { label: 'Vyro', color: 0x22c55e },
};

const money = (n) =>
  n >= 1000 ? `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '')}K` : `$${Math.round(n)}`;
const rate = (n) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n - 3)}...` : s ?? '');
const platforms = (list) => (list ?? []).map((p) => PLATFORM_NAMES[p] ?? p).join(', ');

// Returns null when the API itself says the item is gone or private (404/403/410 with
// its JSON error body). A bare 403 from a firewall still throws, so posts aren't wiped.
async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if ([403, 404, 410].includes(res.status)) {
    const body = await res.json().catch(() => null);
    if (body?.error?.code) return null;
  }
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

// ---------- Content Rewards ----------

const CR_API = 'https://contentrewards.com/api/campaign/campaigns';
const CR_CDN = 'https://crusercontent.com/';

function crCampaign(c) {
  const total = (c.budgetCents ?? 0) / 100;
  const spent = (c.metrics?.budgetSpentCents ?? 0) / 100;
  const rates = (c.payouts ?? []).map((p) => p.rateCents).filter(Boolean);
  if (c.cpmMinRateCents) rates.push(c.cpmMinRateCents);
  if (c.cpmMaxRateCents) rates.push(c.cpmMaxRateCents);
  const min = Math.min(...rates);
  const max = Math.max(0, ...rates);
  let payout;
  if (c.payoutType === 'cpm' && max > 0) {
    payout = { name: '💵 Rate', value: `${min < max ? `${rate(min / 100)}–${rate(max / 100)}` : rate(max / 100)} / 1K views` };
  } else if (c.payoutType === 'pool') {
    payout = { name: '🏆 Prize pool', value: `${money(total)}, split among top clippers` };
  } else {
    payout = { name: '💵 Payout', value: 'See campaign' };
  }
  return {
    key: `cr:${c.id}`,
    source: 'cr',
    id: c.id,
    title: c.name,
    brand: c.organizationName ?? 'Content Rewards',
    logo: c.organizationLogoUrl ? CR_CDN + c.organizationLogoUrl : null,
    image: c.banner ? CR_CDN + c.banner : null,
    url: `https://contentrewards.com/c/campaigns/${c.id}`,
    description: c.description,
    launchedAt: c.launchDate ?? c.listedAt ?? c.createdAt,
    endsAt: c.endDate ?? null,
    total,
    spent,
    payout,
    platforms: c.platforms,
    category: c.categories?.map((x) => x.name).join(', '),
    note: c.requiresApplication ? 'Requires an application' : null,
    open: c.status === 'active' && !c.private,
  };
}

async function fetchContentRewards() {
  const out = [];
  let cursor = null;
  for (let page = 0; page < CR_PAGES; page++) {
    const url = `${CR_API}/discover?collapseGroups=true&limit=50&view=summary&contentTag=clipping&sortBy=newest${
      cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
    }`;
    const j = await getJson(url);
    out.push(...(j?.data ?? []).map(crCampaign));
    cursor = j?.pagination?.nextCursor;
    if (!cursor) break;
  }
  return out;
}

// For a posted campaign that fell off the newest pages: refresh status and spend only.
async function refreshContentRewards(post) {
  const j = await getJson(`${CR_API}/${post.id}`);
  if (!j?.data) return { ...post.campaign, open: false };
  const d = j.data;
  return {
    ...post.campaign,
    spent: (d.metrics?.budgetSpentCents ?? post.campaign.spent * 100) / 100,
    open: d.status === 'active' && !d.private,
  };
}

// ---------- Vyro ----------

// vyro.com/campaigns is a Next.js page; its first page of campaigns sits in the HTML as "initialPage".
function extractObjectAfter(text, marker) {
  const start = text.indexOf(marker);
  if (start === -1) return null;
  let i = start + marker.length;
  let depth = 0;
  let inString = false;
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (inString) {
      if (ch === '\\') j++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(text.slice(i, j + 1));
  }
  return null;
}

function decodeNextStream(html) {
  const chunks = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) chunks.push(JSON.parse(m[1]));
  return chunks.join('');
}

function vyroCampaign(c) {
  const r = c.headlineRate ?? c.payoutModel?.payRate;
  const payout =
    c.payoutModel?.model === 'CPM' && r
      ? { name: '💵 Rate', value: `${c.headlineRateIsRange ? 'Up to ' : ''}${rate(r)} / 1K views` }
      : { name: '💵 Payout', value: 'See campaign' };
  return {
    key: `vyro:${c.id}`,
    source: 'vyro',
    id: c.id,
    title: c.name,
    brand: c.workspace?.name ?? 'Vyro',
    logo: c.workspace?.image ?? null,
    image: null,
    url: `https://vyro.com/campaigns/${c.slug}`,
    description: null,
    launchedAt: c.startDate ?? c.createdAt,
    endsAt: c.endDate ?? null,
    total: c.budget?.value ?? 0,
    spent: c.budget?.spent ?? 0,
    payout,
    platforms: c.targeting?.platforms,
    category: null,
    note: c.targeting?.languages?.length ? `Language: ${c.targeting.languages.join(', ').toUpperCase()}` : null,
    open: c.status?.id === 'active' && !c.isLocked && c.visibility === 'public',
  };
}

async function fetchVyro() {
  const res = await fetch('https://vyro.com/campaigns', { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!res.ok) throw new Error(`vyro.com/campaigns -> ${res.status}`);
  const page = extractObjectAfter(decodeNextStream(await res.text()), '"initialPage":');
  if (!page?.data) throw new Error('Vyro page layout changed: no campaign list found.');
  return page.data.filter((c) => c.type === 'clipping').map(vyroCampaign);
}

// ---------- Rules ----------

const left = (c) => Math.max(0, c.total - c.spent);
const spentPercent = (c) => (c.total > 0 ? (c.spent / c.total) * 100 : 100);
const ended = (c) => c.endsAt && Date.parse(c.endsAt) < Date.now();
const live = (c) => c.open && !ended(c) && c.total > 0 && spentPercent(c) <= MAX_SPENT_PERCENT && left(c) >= MIN_BUDGET_LEFT;
const recent = (c) => Date.now() - Date.parse(c.launchedAt) <= NEW_WITHIN_DAYS * 86400e3;

function toEmbed(c) {
  const pct = Math.round(100 - spentPercent(c));
  const fields = [
    { ...c.payout, inline: true },
    { name: '💰 Budget left', value: `${money(left(c))} of ${money(c.total)} (${pct}% left)`, inline: true },
  ];
  if (c.platforms?.length) fields.push({ name: '📱 Platforms', value: platforms(c.platforms), inline: true });
  if (c.category) fields.push({ name: '🏷️ Category', value: clip(c.category, 100), inline: true });
  if (c.endsAt) fields.push({ name: '⏳ Ends', value: `<t:${Math.floor(Date.parse(c.endsAt) / 1000)}:R>`, inline: true });
  if (c.note) fields.push({ name: '📝 Note', value: c.note, inline: true });
  return {
    title: clip(c.title, 256),
    url: c.url,
    color: SOURCES[c.source].color,
    author: { name: clip(c.brand, 256), ...(c.logo ? { icon_url: c.logo } : {}) },
    description: clip(c.description, 300),
    fields,
    ...(c.image ? { image: { url: c.image } } : {}),
    footer: { text: `${SOURCES[c.source].label} · live budget, updated automatically · click the title to join` },
    timestamp: new Date(c.launchedAt).toISOString(),
  };
}

const HEADER = {
  title: '💰 Live clipping campaigns',
  color: 0xf59e0b,
  description: [
    'New campaigns from **Content Rewards** and **Vyro** land here as they launch.',
    `Budgets update by themselves. A post disappears once its campaign is over **${MAX_SPENT_PERCENT}% spent**, locked, or ended, so everything you see still pays.`,
    '',
    '**More places that run clipping campaigns:**',
    '• [Content Rewards](https://contentrewards.com/c/discover/clipping) — biggest list (formerly Whop Content Rewards)',
    '• [Vyro](https://vyro.com/campaigns) — MrBeast / Beast Industries campaigns',
    '• [Clipster](https://www.clipster.com) — clipping, music and UGC campaigns',
    '• [Clipping.net](https://clipping.net) — no fee for clippers',
    '• [Promote](https://promote.fun) — pay-per-view campaigns',
    '',
    'Always read the brief before you post. Rates and rules can change mid-campaign.',
  ].join('\n'),
};

// ---------- Discord webhook ----------

async function hook(method, path, body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${webhookUrl}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify({ ...body, allowed_mentions: { parse: [] } }) : undefined,
    });
    if (res.status === 429) {
      const retry = Number((await res.json().catch(() => ({}))).retry_after ?? 2);
      await new Promise((r) => setTimeout(r, retry * 1000 + 250));
      continue;
    }
    if (method === 'DELETE' && res.status === 404) return null; // already gone
    if (!res.ok) throw new Error(`Discord ${method} ${path.split('?')[0] || '/'} failed: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }
  throw new Error('Discord kept rate-limiting the webhook.');
}

const send = (embed) => hook('POST', '?wait=true', { username: 'Campaign Feed', embeds: [embed] });
const edit = (id, embed) => hook('PATCH', `/messages/${id}`, { embeds: [embed] });
const remove = (id) => hook('DELETE', `/messages/${id}`);

// ---------- Main ----------

async function loadState() {
  try {
    const s = JSON.parse(await readFile(STATE_FILE, 'utf8'));
    if (s.version === 2) return s;
  } catch {}
  return null;
}

async function main() {
  if (!dryRun && !webhookUrl) {
    console.error('Missing CAMPAIGNS_WEBHOOK_URL.');
    process.exit(1);
  }

  const results = await Promise.allSettled([fetchContentRewards(), fetchVyro()]);
  const failed = new Set();
  const campaigns = [];
  results.forEach((r, i) => {
    const src = ['cr', 'vyro'][i];
    if (r.status === 'fulfilled') campaigns.push(...r.value);
    else {
      failed.add(src);
      console.error(`${SOURCES[src].label} failed:`, r.reason?.message ?? r.reason);
    }
  });
  if (failed.size === 2) throw new Error('Both sources failed.');
  const byKey = new Map(campaigns.map((c) => [c.key, c]));

  const firstRun = !(await loadState());
  const state = (await loadState()) ?? { version: 2, header: null, posts: {}, retired: [] };
  const retired = new Set(state.retired);
  const save = async () => {
    if (dryRun) return;
    state.retired = [...retired].slice(-2000);
    state.updatedAt = new Date().toISOString();
    await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
  };
  try {
    await run(state, retired, failed, byKey, campaigns, firstRun, save);
  } finally {
    await save();
  }
}

async function run(state, retired, failed, byKey, campaigns, firstRun, save) {
  const log = { posted: [], edited: [], removed: [] };

  // Header message, posted once and kept current.
  const headerHash = JSON.stringify(HEADER);
  if (!dryRun) {
    if (!state.header) state.header = { id: (await send(HEADER)).id, hash: headerHash };
    else if (state.header.hash !== headerHash) {
      await edit(state.header.id, HEADER);
      state.header.hash = headerHash;
    }
  }

  // Refresh or remove what is already posted.
  for (const [key, post] of Object.entries(state.posts)) {
    if (failed.has(post.source)) continue; // can't tell, leave it alone this run
    let c = byKey.get(key);
    if (!c && post.source === 'cr') {
      try {
        c = await refreshContentRewards(post);
      } catch (err) {
        console.error(`Could not refresh ${post.campaign.title}; leaving it for now:`, err.message);
        continue;
      }
    }
    if (!c) {
      // Vyro only lists its newest campaigns; past that, close it out when its end date passes.
      c = post.campaign;
    }
    if (!live(c)) {
      log.removed.push(`${c.title} (${Math.round(spentPercent(c))}% spent${c.open ? '' : ', closed'})`);
      if (!dryRun) await remove(post.messageId);
      delete state.posts[key];
      retired.add(key);
      continue;
    }
    const embed = toEmbed(c);
    const hash = JSON.stringify(embed);
    if (hash !== post.hash) {
      log.edited.push(`${c.title}: ${money(left(c))} left`);
      if (!dryRun) await edit(post.messageId, embed);
      Object.assign(post, { hash, campaign: c });
    }
  }

  // Post new campaigns, oldest first so the newest ends up at the bottom of the channel.
  const fresh = campaigns
    .filter((c) => !state.posts[c.key] && !retired.has(c.key) && live(c) && recent(c))
    .sort((a, b) => Date.parse(a.launchedAt) - Date.parse(b.launchedAt))
    .slice(-(firstRun ? FIRST_RUN_POSTS : MAX_NEW_POSTS_PER_RUN));
  for (const c of fresh) {
    const embed = toEmbed(c);
    log.posted.push(`[${SOURCES[c.source].label}] ${c.title} | ${c.payout.value} | ${money(left(c))} left of ${money(c.total)}`);
    if (dryRun) continue;
    const msg = await send(embed);
    state.posts[c.key] = { messageId: msg.id, source: c.source, id: c.id, hash: JSON.stringify(embed), campaign: c };
    await save();
  }

  console.log(
    `Read ${campaigns.length} campaigns (${[...failed].map((s) => `${SOURCES[s].label} failed`).join(', ') || 'all sources ok'}). ` +
      `Posted ${log.posted.length}, updated ${log.edited.length}, removed ${log.removed.length}, live posts ${Object.keys(state.posts).length}.`
  );
  for (const [k, v] of Object.entries(log)) for (const line of v) console.log(`  ${k}: ${line}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
