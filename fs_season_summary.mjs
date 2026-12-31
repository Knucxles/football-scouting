#!/usr/bin/env node
// Builds a season summary (like a Rankings page) from one or more output folders of fs_player_stats.mjs:
// per player: matches, minutes, average rating, totals, per-90, and possession-adjusted per-90 for defensive stats.
// Data source: Flashscore - credit Flashscore wherever the data is used.
//
//   node fs_season_summary.mjs --in out_premier-league_2025-26 --label "Premier League 2025/26"
//   node fs_season_summary.mjs --in out_pl,out_laliga --label "Premier League 2025/26,LaLiga 2025/26" --min-minutes 450 --out summary.csv
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseCsv, buildSeasonSummary, toCsv } from "./fs_lib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? d : args[i + 1];
};

const main = () => {
  const dirs = String(opt("in", "")).split(",").filter(Boolean);
  if (!dirs.length) throw new Error("Give --in <output folder>[,<folder>...]");
  const labels = String(opt("label", "")).split(",").filter(Boolean);
  const minMinutes = Number(opt("min-minutes", 0));
  const outFile = String(opt("out", "season_summary.csv"));
  const inputs = dirs.map((d, i) => ({
    label: labels[i] ?? path.basename(d),
    players: parseCsv(fs.readFileSync(path.join(d, "player_match_stats.csv"), "utf8")),
    teamLong: fs.existsSync(path.join(d, "team_stats_long.csv")) ? parseCsv(fs.readFileSync(path.join(d, "team_stats_long.csv"), "utf8")) : [],
  }));
  const rows = buildSeasonSummary(inputs, { minMinutes });
  const cols = [];
  for (const r of rows) for (const c of Object.keys(r)) if (!cols.includes(c)) cols.push(c);
  fs.writeFileSync(outFile, toCsv(rows.map((r) => ({ ...r, source: "Flashscore (https://www.flashscore.com)" })), [...cols, "source"]));
  console.log(`Wrote ${rows.length} players to ${outFile}`);
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
