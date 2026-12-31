// Fetch full player names from each team's Flashscore squad page (one page per team).
// Writes <out>/squads.json: { "<team slug>": { team, players: ["Haaland Erling", ...] } }
// Then, for players not found in their own team's squad (squads are the current season's, so players who moved
// are missing), asks Flashscore's player search once per surname and writes <out>/name_search.json:
// { "<surname>": [{ name: "Watkins Ollie", teams: ["Al Hilal", ...] }, ...] } (football players only, in Flashscore's ranking order).
// Usage: node fetch_names.mjs [--in out_premier-league_2025-26]
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { parseShort, fits } from "./names_lib.mjs";
import { parseCsv } from "./fs_lib.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("--in", "out_premier-league_2025-26");
const outFile = path.join(OUT, "squads.json");
const squads = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : {};

// team slug/id pairs from the match URLs: /match/football/<slug>-<id>/<slug>-<id>/
const teams = new Map();
for (const line of fs.readFileSync(path.join(OUT, "matches.csv"), "utf8").split("\n")) {
  const m = line.match(/\/match\/football\/([a-z0-9-]+)-([A-Za-z0-9]{8})\/([a-z0-9-]+)-([A-Za-z0-9]{8})\//);
  if (m) { teams.set(m[1], m[2]); teams.set(m[3], m[4]); }
}
console.log(`${teams.size} teams`);

const browser = await chromium.launch();
const page = await browser.newPage();
try {
  for (const [slug, id] of teams) {
    if (squads[slug]?.players?.length) continue;
    const resp = await page.goto(`https://www.flashscore.com/team/${slug}/${id}/squad/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = resp?.status() ?? 0;
    if (status === 403 || status === 429) { console.warn(`HTTP ${status}, stopping; re-run later (done teams are kept)`); break; }
    await page.locator('a[href*="/player/"]').first().waitFor({ timeout: 15000 }).catch(() => {});
    const data = await page.evaluate(() => ({
      team: document.querySelector(".heading__name")?.textContent.trim() ?? "",
      players: [...new Set([...document.querySelectorAll('a[href*="/player/"]')].map((a) => a.textContent.trim()).filter(Boolean))],
    }));
    squads[slug] = data;
    fs.writeFileSync(outFile, JSON.stringify(squads, null, 1));
    console.log(`${slug}: ${data.team || "?"} - ${data.players.length} players`);
    await page.waitForTimeout(2500 + Math.random() * 1500);
  }

  // player search for the rest
  const searchFile = path.join(OUT, "name_search.json");
  const found = fs.existsSync(searchFile) ? JSON.parse(fs.readFileSync(searchFile, "utf8")) : {};
  const byTeam = Object.fromEntries(Object.values(squads).map((s) => [s.team, s.players]));
  const need = new Set();
  for (const { player, team } of parseCsv(fs.readFileSync(path.join(OUT, "player_match_stats.csv"), "utf8"))) {
    if (!player || !parseShort(player)) continue;
    if (fits(player, byTeam[team] ?? []).length !== 1) need.add(parseShort(player).sur);
  }
  const todo = [...need].filter((s) => !(s in found));
  console.log(`${need.size} surnames need a search, ${todo.length} not done yet`);
  for (const sur of todo) {
    const r = await page.request.get(`https://s.livesport.services/api/v2/search/?q=${encodeURIComponent(sur)}&lang-id=1&type-ids=1,2,3,4&project-id=2&project-type-id=1`, { headers: { Referer: "https://www.flashscore.com/" }, timeout: 20000 });
    if (r.status() === 403 || r.status() === 429) { console.warn(`HTTP ${r.status()}, stopping; re-run later (done names are kept)`); break; }
    const j = r.ok() ? await r.json().catch(() => []) : [];
    found[sur] = (Array.isArray(j) ? j : []).filter((x) => x.sport?.id === 1 && x.participantTypes?.some((t) => t.name === "Player")).map((x) => ({ name: x.name, teams: (x.teams ?? []).map((t) => t.name) }));
    fs.writeFileSync(searchFile, JSON.stringify(found, null, 1));
    await page.waitForTimeout(900 + Math.random() * 600);
  }
  console.log(`searched ${Object.keys(found).length} surnames`);
} finally {
  await browser.close();
}
