#!/usr/bin/env node
// Scrape several leagues one after another with fs_player_stats.mjs (resumable: re-run to continue).
// Stops everything if Flashscore blocks a run (exit code 2), so it does not keep knocking on the next league.
//   node run_leagues.mjs [--concurrency 2]
// Logs: out_<league>/run.log. Data source: Flashscore - credit Flashscore wherever the data is used.
import { spawnSync } from "node:child_process";
import fs from "node:fs";

const LEAGUES = [
  ["spain/laliga-2025-2026", "out_laliga_2025-26"],
  ["italy/serie-a-2025-2026", "out_serie-a_2025-26"],
  ["germany/bundesliga-2025-2026", "out_bundesliga_2025-26"],
  ["france/ligue-1-2025-2026", "out_ligue-1_2025-26"],
  ["netherlands/eredivisie-2025-2026", "out_eredivisie_2025-26"],
  ["portugal/liga-portugal-2025-2026", "out_liga-portugal_2025-26"],
  ["england/championship-2025-2026", "out_championship_2025-26"],
  ["belgium/jupiler-pro-league-2025-2026", "out_jupiler-pro-league_2025-26"],
  ["turkey/super-lig-2025-2026", "out_super-lig_2025-26"],
];
const i = process.argv.indexOf("--concurrency");
const concurrency = i > 0 ? process.argv[i + 1] : "2";

for (const [league, out] of LEAGUES) {
  fs.mkdirSync(out, { recursive: true });
  const t0 = Date.now();
  console.log(`${new Date().toLocaleTimeString()}  ${league} -> ${out}`);
  const log = fs.openSync(`${out}/run.log`, "a");
  const r = spawnSync(process.execPath, ["fs_player_stats.mjs", "--league-url", `https://www.flashscore.com/football/${league}`, "--out", out, "--concurrency", concurrency], { stdio: ["ignore", log, log] });
  fs.closeSync(log);
  console.log(`  finished in ${Math.round((Date.now() - t0) / 60000)} min, exit ${r.status}`);
  if (r.status === 2) { console.log("  Flashscore blocked the run - stopping. Wait a while, then re-run this command (finished work is kept)."); process.exit(2); }
}
console.log("All leagues done.");
