
const fs = require("fs");

const WEBHOOK = process.env.DISCORD_WEBHOOK;
const STATE_FILE = "state.json";

const APPS = [
  {
    id: 271590,
    name: "GTA V Legacy",
    steamdb: "https://steamdb.info/app/271590/history/"
  },
  {
    id: 3240220,
    name: "GTA V Enhanced",
    steamdb: "https://steamdb.info/app/3240220/history/"
  }
];

const ROCKSTAR_QUERY = `
query NewswireList($locale: String!, $limit: Int) {
  posts(locale: $locale, limit: $limit) {
    results {
      id
      title
      url
      created
    }
  }
}`;

const COLORS = {
  rockstar: 0xF0A500,
  steam: 0x174B78,
  test: 0x2ECC71
};

function truncateText(value, maxLength) {
  if (value.length <= maxLength) {
    return value;
  }

  let end = maxLength - 1;
  const lastCodeUnit = value.charCodeAt(end - 1);

  if (lastCodeUnit >= 0xD800 && lastCodeUnit <= 0xDBFF) {
    end--;
  }

  return `${value.slice(0, end)}…`;
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state) {
  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify(state, null, 2)
  );
}

function cleanHTML(value = "") {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}: ${url}`
    );
  }

  return response.json();
}

async function send(
  title,
  description,
  url,
  color = COLORS.rockstar,
  timestamp = new Date()
) {
  if (!WEBHOOK) {
    throw new Error("DISCORD_WEBHOOK secret is missing");
  }

  const payload = {
    username: "GTA 5 Updates",
    embeds: [{
      title: title.slice(0, 256),
      description: description.slice(0, 4000),
      url,
      color,
      timestamp: new Date(timestamp).toISOString(),
      footer: {
        text: "GTA 5 Updates • Automated Tracker"
      }
    }]
  };

  async function post(body) {
    for (let attempt = 1; attempt <= 4; attempt++) {
      const response = await fetch(WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      });

      if (response.ok || response.status === 204) {
        return;
      }

      if (response.status === 429 && attempt < 4) {
        const data = await response.json();
        const delay = Math.ceil(
          (data.retry_after || 2) * 1000
        );

        console.log(`Discord rate limit. Waiting ${delay}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      const error = new Error(
        `Discord webhook error: ${response.status} - ${await response.text()}`
      );
      error.status = response.status;
      throw error;
    }
  }

  try {
    await post(payload);
  } catch (error) {
    if (error.status !== 400) {
      throw error;
    }

    const fallbackPayload = {
      username: "GTA 5 Updates",
      allowed_mentions: { parse: [] },
      content: truncateText(
        [title, url, description].filter(Boolean).join("\n"),
        2000
      )
    };

    try {
      await post(fallbackPayload);
    } catch (fallbackError) {
      throw new Error(
        `${error.message}; plain-text fallback failed: ${fallbackError.message}`,
        { cause: fallbackError }
      );
    }

    console.log(`Discord notification sent as plain text: ${title}`);
    return;
  }

  console.log(`Discord notification sent: ${title}`);
}

async function getRockstar() {
  console.log("Checking Rockstar Newswire...");

  const json = await fetchJSON(
    "https://graph.rockstargames.com/",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "GTA5-Discord-Updates"
      },
      body: JSON.stringify({
        query: ROCKSTAR_QUERY,
        variables: {
          locale: "en_us",
          limit: 30
        }
      })
    }
  );

  if (json.errors || !json.data?.posts?.results) {
    throw new Error(
      "Invalid Rockstar response: " +
      JSON.stringify(json.errors || json)
    );
  }

  return json.data.posts.results.map(item => {
    const articleURL = item.url.startsWith("http")
      ? item.url
      : `https://www.rockstargames.com${item.url}`;

    return {
      id: `rockstar-${item.id || item.url}`,
      title: item.title || "Rockstar Newswire Update",
      url: articleURL,
      description: "New official Rockstar Games Newswire article.",
      source: "rockstar",
      timestamp: item.created || new Date().toISOString()
    };
  });
}

async function getSteam(app) {
  console.log(`Checking ${app.name}...`);

  const url = new URL(
    "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/"
  );

  url.searchParams.set("appid", app.id);
  url.searchParams.set("count", "20");
  url.searchParams.set("maxlength", "1500");

  const json = await fetchJSON(url);

  const news = json.appnews?.newsitems || [];

  return news.map(item => ({
    id: `steam-${app.id}-${item.gid}`,
    title: `[${app.name}] ${item.title}`,
    url: item.url,
    description: cleanHTML(item.contents) ||
      "New Steam announcement.",
    source: "steam",
    steamdb: app.steamdb,
    timestamp: item.date
      ? new Date(item.date * 1000).toISOString()
      : new Date().toISOString()
  }));
}

async function main() {
  console.log("================================");
  console.log("       GTA 5 UPDATE TRACKER");
  console.log("================================");

  if (!WEBHOOK) {
    throw new Error("Missing DISCORD_WEBHOOK secret!");
  }

  const state = loadState();

  const firstRun = !state.initialized;

  // Optional one-time webhook test:
  if (process.env.SEND_TEST === "true") {
    await send(
      "GTA 5 Updates - TEST",
      "Discord webhook is working successfully!",
      "https://www.rockstargames.com/newswire",
      COLORS.test
    );
  }

  const sources = [];

  // Rockstar Newswire
  sources.push(await getRockstar());

  // Steam announcements
  for (const app of APPS) {
    sources.push(await getSteam(app));
  }

  const all = sources.flat();

  // Save all existing articles without sending notifications.
  if (process.env.BASELINE_ONLY === "true") {
    for (const item of all) {
      state[item.id] = true;
    }
  
    state.initialized = true;
    saveState(state);
  
    console.log(`Baseline saved: ${all.length} existing articles.`);
    return;
  }

  console.log(`Total articles found: ${all.length}`);

  // First execution: save existing articles without
  // sending old notifications.
  if (firstRun) {
    for (const item of all) {
      state[item.id] = true;
    }

    state.initialized = true;
    saveState(state);

    console.log(
      "Initial setup complete. Existing articles saved."
    );

    return;
  }

  // Find articles that have not been sent before.
  const fresh = all
    .filter(item => !state[item.id])
    .sort((a, b) =>
      new Date(a.timestamp) - new Date(b.timestamp)
    );

  console.log(`New articles: ${fresh.length}`);

  for (const item of fresh) {
    let description = item.description;

    if (item.steamdb) {
      description +=
        `\n\n**SteamDB:** ${item.steamdb}`;
    }

    const color = item.source === "steam"
      ? COLORS.steam
      : COLORS.rockstar;

    await send(
      item.title,
      description || "New GTA 5 update.",
      item.url,
      color,
      item.timestamp
    );

    // Save only after successful Discord delivery.
    state[item.id] = true;
    saveState(state);

    // Avoid sending too many requests at once.
    await new Promise(resolve =>
      setTimeout(resolve, 1200)
    );
  }

  console.log("Update check completed successfully.");
}

main().catch(error => {
  console.error("TRACKER ERROR:", error);
  process.exit(1);
});
