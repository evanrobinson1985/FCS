// Keeps automated collectors ("scrapers") away from the site's content.
//
// Pure functions and small in-memory counters only; server.js decides what
// to refuse, record and report. Three kinds of collector are handled:
//
//  1. Crawlers that say who they are (AI-training and data-harvesting bots,
//     SEO crawlers) and scripts using a programming library's default name.
//  2. Anything that follows the hidden "trap" link, which no person can see
//     or click and which robots.txt tells well-behaved crawlers to leave alone.
//  3. A signed-in account taking far more narratives, photos or maps than
//     anyone reading the site would (BulkWatch).
//
// Ordinary search engines and the link-preview readers of chat apps
// (Facebook, iMessage, Slack...) are deliberately not on these lists.

// Crawlers that collect pages for AI training or resale, and SEO crawlers
const AI_AND_DATA_CRAWLERS =
  /\b(GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|Claude-User|Claude-SearchBot|anthropic-ai|CCBot|Google-Extended|GoogleOther|Bytespider|TikTokSpider|Amazonbot|Applebot-Extended|PerplexityBot|Perplexity-User|meta-externalagent|meta-externalfetcher|FacebookBot|cohere-ai|cohere-training-data-crawler|Diffbot|ImagesiftBot|Omgilibot|Omgili|YouBot|AI2Bot|Ai2Bot-Dolma|Timpibot|PetalBot|DataForSeoBot|SemrushBot|AhrefsBot|MJ12bot|DotBot|BLEXBot|SeznamBot|serpstatbot|Scrapy|magpie-crawler|img2dataset|Kangaroo Bot|PanguBot|Webzio-Extended|ISSCyberRiskCrawler|Sidetrade|DuckAssistBot|MistralAI-User|iaskspider|ICC-Crawler|HTTrack|WebCopier|SiteSucker|Teleport|WebZIP|Offline Explorer|WebReaper|wpull|heritrix|archive\.org_bot|ia_archiver)\b/i;

// Scripts that never changed their library's default name. (A browser never
// sends these.) They may still read the front page and the status check,
// which is all an uptime monitor needs, and run the daily dues reminders,
// which Plesk's "Fetch a URL" scheduled task calls (that address needs its
// own secret key, so nothing else is reachable through it).
const SCRIPT_LIBRARIES =
  /^(python-requests|python-urllib|python-httpx|aiohttp|httpx|curl|wget|libwww-perl|lwp-|go-http-client|java\/|okhttp|apache-httpclient|axios|node-fetch|got |got\/|undici|ruby|faraday|guzzlehttp|php\/|scrapy|mechanize|httpie|postmanruntime|insomnia|restsharp|colly|rust-reqwest|reqwest|dart)|\b(HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium|Electron-fetch)\b/i;
const SCRIPT_ALLOWED_PATHS = new Set(["/", "/robots.txt", "/api/site-status", "/favicon.ico", "/api/dues/run-reminders", "/api/home-server/update-script"]);

// "crawler", "script" or null for a request's User-Agent and path
function automatedKind(userAgent, pathname) {
  const ua = String(userAgent || "").slice(0, 400);
  if (pathname === "/robots.txt") return null;
  if (AI_AND_DATA_CRAWLERS.test(ua)) return "crawler";
  // (/hs/<code>: the home file server fetches its setup script with curl)
  if (SCRIPT_LIBRARIES.test(ua) && !SCRIPT_ALLOWED_PATHS.has(pathname) && !/^\/hs\/[A-Za-z0-9]{1,12}$/.test(pathname)) return "script";
  return null;
}

// The hidden link in the page. Nothing on the site lives here.
const TRAP_PATH = "/archive/all-caves-export";

// Search engines may list the front page (so members can find the site),
// and link previews (iMessage, Facebook, X...) may fetch the logo; nothing
// else. AI and data crawlers are told to stay out altogether. Only
// honest crawlers obey this file: the rest is enforced by the server.
const ROBOTS_NAMED = ["GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot", "Claude-Web", "anthropic-ai", "CCBot", "Google-Extended", "GoogleOther", "Bytespider", "Amazonbot", "Applebot-Extended", "PerplexityBot", "meta-externalagent", "FacebookBot", "cohere-ai", "Diffbot", "ImagesiftBot", "Omgilibot", "YouBot", "AI2Bot", "Timpibot", "PetalBot", "DataForSeoBot", "SemrushBot", "AhrefsBot", "MJ12bot", "DotBot", "ia_archiver"];
const ROBOTS_TXT =
  "# Florida Cave and Karst Survey: members-only site.\n" +
  "# No automated collection of any kind, including for AI training.\n\n" +
  ROBOTS_NAMED.map((name) => `User-agent: ${name}`).join("\n") +
  "\nDisallow: /\n\n" +
  "User-agent: *\nAllow: /$\nAllow: /fcks-logo.png\nAllow: /favicon.ico\nDisallow: /\n";

// What browsers and crawlers are told about indexing each address
const ROBOTS_HEADER = "noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai";
const ROBOTS_HEADER_FRONT_PAGE = "noarchive, noimageindex, noai, noimageai";

// Counts how many DIFFERENT items (narratives, photos, map files) each
// account has taken in the last hour and day. Looking at the same item again
// never counts twice, so reading normally can't trip it.
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
class BulkWatch {
  constructor({ perHour, perDay, maxAccounts = 5000 }) {
    this.perHour = perHour;
    this.perDay = perDay;
    this.maxAccounts = maxAccounts;
    this.byAccount = new Map(); // account -> Map(item -> first taken at)
  }
  // Returns { allowed, hour, day, firstRefusal }. `scale` raises the limits
  // (staff do bulk work as part of their role).
  take(account, item, { scale = 1, now = Date.now() } = {}) {
    let items = this.byAccount.get(account);
    if (!items) {
      items = new Map();
      items.refusedAt = 0;
      this.byAccount.set(account, items);
      while (this.byAccount.size > this.maxAccounts) this.byAccount.delete(this.byAccount.keys().next().value);
    }
    for (const [key, at] of items) {
      if (now - at >= DAY) items.delete(key);
      else break; // a Map keeps the order things were added in
    }
    const key = String(item).slice(0, 300);
    let hour = 0;
    for (const at of items.values()) if (now - at < HOUR) hour++;
    const counts = { hour, day: items.size };
    if (items.has(key)) return { allowed: true, ...counts, firstRefusal: false };
    if (hour >= this.perHour * scale || items.size >= this.perDay * scale) {
      const firstRefusal = now - items.refusedAt >= DAY;
      if (firstRefusal) items.refusedAt = now;
      return { allowed: false, ...counts, firstRefusal, window: items.size >= this.perDay * scale ? "day" : "hour" };
    }
    items.set(key, now);
    return { allowed: true, hour: hour + 1, day: items.size, firstRefusal: false };
  }
}

// Addresses refused for a while (after following the trap link)
class AddressBlocks {
  constructor(max = 5000) {
    this.max = max;
    this.until = new Map();
  }
  block(address, ms, now = Date.now()) {
    this.until.delete(address);
    this.until.set(address, now + ms);
    while (this.until.size > this.max) this.until.delete(this.until.keys().next().value);
  }
  isBlocked(address, now = Date.now()) {
    const until = this.until.get(address);
    if (!until) return false;
    if (until > now) return true;
    this.until.delete(address);
    return false;
  }
  clear() { this.until.clear(); }
  // The blocks in force: [{ address, until }]
  list(now = Date.now()) {
    const out = [];
    for (const [address, until] of this.until) if (until > now) out.push({ address, until });
    return out;
  }
}

module.exports = { automatedKind, TRAP_PATH, ROBOTS_TXT, ROBOTS_HEADER, ROBOTS_HEADER_FRONT_PAGE, BulkWatch, AddressBlocks };
