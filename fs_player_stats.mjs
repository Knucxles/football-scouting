#!/usr/bin/env node
// Collects Flashscore PLAYER stats (all 7 tabs) + team stats for every match of a competition season.
// Built on top of gustavofariaa/FlashscoreScraping (uses its match extractors for the team Stats tab).
// Speed: one page per match (tabs are clicked, not reloaded), cookie banner answered once, images/fonts/ads not downloaded.
// Data source: Flashscore - credit Flashscore wherever the data is used.
//
//   node fs_player_stats.mjs --limit 1 --headed --dump-html            # test on ONE match first
//   node fs_player_stats.mjs                                           # Premier League 2025/26 (default)
//   node fs_player_stats.mjs --league-url https://www.flashscore.com/football/spain/laliga-2025-2026 --out out_laliga_2526
//   node fs_player_stats.mjs --match-url "https://www.flashscore.com/match/football/a-ID/b-ID/?mid=XXXX"
// Options: --out DIR  --delay-ms 2500  --limit N  --concurrency 1  --headed  --dump-html  --chrome-path /path  --no-team-stats
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractMatchData, extractMatchInformation, extractMatchStatistics } from "./src/scraper/services/matches/index.js";
import { TABS, parseTable, parseLineups, buildOutputs, dismissOverlays, collectMatchLinks } from "./fs_lib.mjs";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
};

const LEAGUE_URL = String(opt("league-url", "https://www.flashscore.com/football/england/premier-league-2025-2026")).replace(/\/$/, "");
const OUT = String(opt("out", "./out_premier-league_2025-26"));
const DELAY = Number(opt("delay-ms", 2500));
const LIMIT = Number(opt("limit", 0));
const HEADED = !!opt("headed", false);
const DUMP = !!opt("dump-html", false);
const NO_TEAM = !!opt("no-team-stats", false);
const CHROME = opt("chrome-path", null);
const CONCURRENCY = Number(opt("concurrency", 1)); // matches scraped at once; more = faster but likelier to get blocked
const MATCH_URLS = opt("match-url", null) ? String(opt("match-url")).split(",") : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const dbg = (...m) => process.env.FS_DEBUG && console.log(`  [${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...m);
const polite = () => sleep(DELAY + Math.random() * 600);
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 1));

class StopRun extends Error {}

const sectionUrl = (matchUrl, section) => {
  const u = new URL(matchUrl);
  return `${u.origin}${u.pathname.replace(/\/$/, "")}/summary/${section}/?mid=${u.searchParams.get("mid")}`;
};
const checkStatus = (resp) => {
  const status = resp?.status() ?? 0;
  if (status === 403 || status === 429) throw new StopRun(`HTTP ${status} from Flashscore - stopping so we do not keep hitting a block. Wait, then re-run (finished parts are skipped).`);
};
const tableHead = (page) => page.evaluate(() => document.querySelector("table thead")?.innerText.replace(/\s+/g, " ").trim() ?? "");

// Switch to a match section inside the open page by clicking its tab (no full reload); load its URL if there is no tab.
const openSection = async (page, matchUrl, section) => {
  dbg("open", section);
  let link = page.locator(`a[href*="/summary/${section}/"]`).first();
  if (!(await link.count()) && section.startsWith("player-stats/")) {
    // the stats sub-tabs only appear once the Player stats tab is open
    const ps = page.locator('a[href*="/summary/player-stats/?"]').first();
    if (await ps.count()) { await ps.evaluate((a) => a.click()); await link.waitFor({ timeout: 10000 }).catch(() => {}); }
  }
  // a DOM click, not a mouse click: popups that appear mid-run (language, app prompt) cannot block it
  if (await link.count()) await link.evaluate((a) => a.click());
  else checkStatus(await page.goto(sectionUrl(matchUrl, section), { waitUntil: "domcontentloaded" }));
  await page.waitForURL((u) => u.pathname.includes(`/summary/${section}/`), { timeout: 15000 }).catch(() => {});
  await sleep(300 + Math.random() * 400); // small pause between tab clicks
};

// Everything for one match in ONE page: team stats, lineups, the 7 player-stats tabs. Writes each file as it goes.
const scrapeMatch = async (context, m, dir, dumpDir, holder = {}) => {
  const has = (f) => fs.existsSync(path.join(dir, f));
  const needTeam = !NO_TEAM && !has("team.json"), needLineups = !has("lineups.json"), tabs = TABS.filter((t) => !has(`${t}.json`));
  if (!needTeam && !needLineups && !tabs.length) return false; // already complete: nothing fetched
  const page = (holder.page = await context.newPage());
  try {
    dbg("goto match");
    checkStatus(await page.goto(m.url, { waitUntil: "domcontentloaded" }));
    dbg("loaded");
    await dismissOverlaysOnce(page);
    dbg("overlays done");

    if (needTeam) {
      try {
        const matchData = await extractMatchData(page);
        dbg("matchData");
        const information = await extractMatchInformation(page);
        dbg("information");
        await openSection(page, m.url, "stats");
        await page.waitForSelector("div[data-testid='wcl-statistics']", { timeout: 15000 }).catch(() => {});
        writeJson(path.join(dir, "team.json"), { matchId: m.id, ...matchData, information, statistics: await extractMatchStatistics(page) });
      } catch (e) {
        if (e instanceof StopRun) throw e;
        console.warn(`  team stats failed: ${e.message}`);
      }
    }

    if (needLineups) {
      try {
        await openSection(page, m.url, "lineups");
        await page.getByText(/^starting lineups$/i).first().waitFor({ timeout: 15000 }).catch(() => {});
        dbg("lineups visible");
        const lu = await parseLineups(page);
        dbg("lineups parsed", lu.starters.length);
        if (lu.starters.length === 22) writeJson(path.join(dir, "lineups.json"), lu);
        else console.warn(`  lineups: found ${lu.starters.length} starters, expected 22 - not saved, will retry next run`);
      } catch (e) {
        if (e instanceof StopRun) throw e;
        console.warn(`  lineups failed: ${e.message}`);
      }
    }

    let prevHead = "";
    for (const tab of tabs) {
      try {
        await openSection(page, m.url, `player-stats/${tab}`);
        let ok = true;
        try {
          await page.waitForSelector("table tbody tr", { timeout: 15000 });
          // the previous tab's table stays on screen until the new one arrives: wait for the headers to change
          await page.waitForFunction((prev) => (document.querySelector("table thead")?.innerText.replace(/\s+/g, " ").trim() ?? "") !== prev, prevHead, { timeout: 10000 }).catch(() => {});
        } catch {
          ok = false;
        }
        dbg(tab, "table ready", ok);
        const data = ok ? await parseTable(page) : { headers: [], rows: [], header_info: null };
        dbg(tab, "parsed", data.rows.length);
        if (ok) prevHead = await tableHead(page);
        if (dumpDir) {
          fs.mkdirSync(dumpDir, { recursive: true });
          fs.writeFileSync(path.join(dumpDir, `${tab}.html`), await page.content());
        }
        writeJson(path.join(dir, `${tab}.json`), { ...data, title: await page.title(), table_found: ok });
        if (!ok) console.warn(`  ${tab}: no table found`);
      } catch (e) {
        if (e instanceof StopRun) throw e;
        console.warn(`  ${tab} failed: ${e.message}`);
      }
    }
  } finally {
    await page.close();
  }
};

// The cookie banner and app prompt only need answering once per browser session.
let overlaysDone = false;
const dismissOverlaysOnce = async (page) => {
  if (overlaysDone) return;
  await dismissOverlays(page);
  overlaysDone = true;
};

// Skip what the tables don't need: images, fonts, video, and ad/analytics scripts. Everything else (Flashscore's own
// code and its data hosts, which change) still loads. Team badges still work: the table keeps each badge's address,
// which is what the team check compares.
const ADS = /(^|\.)(googlesyndication\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|googleadservices\.com|adnxs\.com|amazon-adsystem\.com|lsaudio\.eu)$/;
const blockExtras = (context) =>
  context.route("**/*", (route) => {
    const req = route.request();
    if (["image", "font", "media"].includes(req.resourceType()) || ADS.test(new URL(req.url()).hostname)) return route.abort();
    return route.continue();
  });

const run = async () => {
  fs.mkdirSync(path.join(OUT, "raw"), { recursive: true });
  const browser = await chromium.launch({ headless: !HEADED, ...(CHROME ? { executablePath: String(CHROME) } : {}) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await blockExtras(context);

  let matches;
  const listFile = path.join(OUT, "match_list.json");
  if (MATCH_URLS) {
    matches = MATCH_URLS.map((url) => ({ id: new URL(url).searchParams.get("mid"), url }));
  } else if (fs.existsSync(listFile)) {
    matches = JSON.parse(fs.readFileSync(listFile, "utf8"));
    console.log(`Using saved match list (${matches.length} matches). Delete ${listFile} to re-read it from Flashscore.`);
  } else {
    console.log(`Listing matches from ${LEAGUE_URL}/results/ ...`);
    const page = await context.newPage();
    await page.goto(`${LEAGUE_URL}/results/`, { waitUntil: "domcontentloaded" });
    await dismissOverlays(page);
    await page.waitForSelector('a[href*="/match/football/"][href*="mid="]', { timeout: 20000 }).catch(() => {});
    matches = await collectMatchLinks(page);
    await page.close();
    console.log(`Found ${matches.length} matches.`);
    writeJson(listFile, matches);
  }
  if (LIMIT) matches = matches.slice(0, LIMIT);
  console.log(`${matches.length} matches to process. Output: ${OUT}`);

  // N workers share one queue of matches; each match still uses one page. A block (403/429) stops every worker.
  let next = 0, done = 0, stop = null;
  const worker = async () => {
    while (!stop && next < matches.length) {
      const i = next++, m = matches[i];
      const dir = path.join(OUT, "raw", m.id);
      fs.mkdirSync(dir, { recursive: true });
      writeJson(path.join(dir, "match.json"), { id: m.id, url: m.url });
      console.log(`[${i + 1}/${matches.length}] ${m.id}`);

      // hard cap per match: a page script that never returns must not stall the whole run (closing the page ends it)
      const holder = {};
      let timer, fetched = true;
      try {
        fetched = await Promise.race([
          scrapeMatch(context, m, dir, DUMP && i === 0 ? path.join(OUT, "debug", m.id) : null, holder),
          new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("match timed out after 3 min")), 180000))),
        ]);
      } catch (e) {
        if (e instanceof StopRun) { stop = e; return; }
        console.warn(`  ${m.id}: ${e.message} - unfinished parts will be retried next run`);
        await Promise.race([holder.page?.close().catch(() => {}), sleep(5000)]); // closing can hang too
      } finally {
        clearTimeout(timer);
      }
      if (fetched !== false) await polite(); // no pause for matches skipped as complete
      if (++done % 25 === 0) buildOutputs(OUT, matches.map((x) => x.id)); // keep the CSVs fresh while it runs
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, (_, k) => sleep(k * 1500).then(worker))); // staggered start
    if (stop) throw stop;
  } catch (e) {
    if (e instanceof StopRun) { console.error(`\nSTOPPED: ${e.message}`); process.exitCode = 2; } // 2 = blocked by Flashscore
    else throw e;
  } finally {
    await browser.close();
  }

  const summary = buildOutputs(OUT, matches.map((m) => m.id));
  console.log(`\nWrote ${summary.players} player-match rows for ${summary.matches} matches.`);
  console.log(`Columns found: ${summary.statCols.join(", ")}`);
  if (summary.review) console.log(`${summary.review} match(es) need a team check - see needs_review.csv`);
  if (summary.conflicts) console.log(`${summary.conflicts} value conflicts between tabs - see merge_conflicts.txt`);
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
