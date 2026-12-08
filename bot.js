
const fs = require("fs");

const WEBHOOK = process.env.DISCORD_WEBHOOK;
const STATE_FILE = "state.json";

const APPS = [
  { id: 271590, name: "GTA V Legacy" },
  { id: 3240220, name: "GTA V Enhanced" }
];

const ROCKSTAR_QUERY = `
query NewswireList($locale: String!, $page: Int!, $limit: Int) {
  posts(page: $page, locale: $locale, limit: $limit) {
    results { id: id_hash url title created }
  }
}`;

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function send(title, description, url, color = 0xE5A00D) {
  const response = await fetch(WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "GTA 5 Updates",
      embeds: [{
        title: title.slice(0, 250),
        description: description.slice(0, 3500),
        url,
        color,
        timestamp: new Date().toISOString(),
        footer: { text: "GTA 5 Updates • Automated tracker" }
      }]
    })
  });

  if (!response.ok) {
    throw new Error(`Discord error: ${response.status}`);
  }
}

async function getRockstar() {
  const response = await fetch("https://graph.rockstargames.com/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "GTA5-Discord-Updates"
    },
    body: JSON.stringify({
      query: ROCKSTAR_QUERY,
      variables: { locale: "en_us", page: 1, limit: 30 }
    })
  });

  if (!response.ok) throw new Error("Rockstar API unavailable");

  const json = await response.json();
  if (json.errors) throw new Error("Rockstar GraphQL error");

  return json.data.posts.results.map(item => ({
    id: `rockstar-${item.id}`,
    title: item.title,
    url: item.url.startsWith("http")
      ? item.url
      : `https://www.rockstargames.com${item.url}`,
    description: "New Rockstar Games Newswire article."
  }));
}

async function getSteam(app) {
  const url = new URL(
    "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/"
  );

  url.searchParams.set("appid", app.id);
  url.searchParams.set("count", "10");
  url.searchParams.set("maxlength", "500");
  url.searchParams.set("feeds", "steam_community_announcements");

  const response = await fetch(url);

  if (!response.ok) throw new Error(`Steam API error: ${app.name}`);

  const json = await response.json();

  return (json.appnews.newsitems || []).map(item => ({
    id: `steam-${app.id}-${item.gid}`,
    title: `[${app.name}] ${item.title}`,
    url: item.url,
    description:
      (item.contents || "").replace(/<[^>]*>/g, "").slice(0, 700) ||
      "New Steam announcement.",
    steamdb: `https://steamdb.info/app/${app.id}/history/`
  }));
}

async function main() {
  if (!WEBHOOK) throw new Error("DISCORD_WEBHOOK secret is missing");

  const state = loadState();
  const firstRun = !state.initialized;
  const sources = [];

  sources.push(await getRockstar());

  for (const app of APPS) {
    sources.push(await getSteam(app));
  }

  const all = sources.flat();
  const fresh = all.filter(item => !state[item.id]);

  if (firstRun) {
    for (const item of all) state[item.id] = true;
    state.initialized = true;
    console.log("Initial setup: existing posts saved, no old news sent.");
  } else {
    for (const item of fresh) {
      const description = item.steamdb
        ? `${item.description}\n\n[SteamDB History](${item.steamdb})`
        : item.description;

      await send(item.title, description, item.url);
      state[item.id] = true;
      console.log(`Sent: ${item.title}`);
    }
  }

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
