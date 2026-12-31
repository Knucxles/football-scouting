#!/usr/bin/env node
// Builds rankings/players.json (data for rankings/index.html) from an fs_player_stats.mjs output folder.
//   node build_rankings.mjs --in out_premier-league_2025-26 --label "Premier League 2025/26"
// Data source: Flashscore - credit Flashscore wherever the data is used.
import fs from "node:fs";
import path from "node:path";
import { parseCsv, buildSeasonSummary } from "./fs_lib.mjs";
import { nameResolver } from "./names_lib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? d : args[i + 1];
};
const dir = String(opt("in", "out_premier-league_2025-26"));
const label = String(opt("label", "Premier League 2025/26"));
const outFile = String(opt("out", "rankings/players.json"));

// season totals kept for the page (per 90 is worked out in the page from totals and minutes)
const TOTALS = [
  "goals", "expected_goals_xg", "xg_on_target_xgot", "total_shots", "shots_on_target", "shots_off_target", "blocked_shots",
  "shots_inside_the_box", "shots_outside_the_box", "headed_shots", "big_chances_missed",
  "assists", "expected_assists_xa", "key_passes", "big_chances_created", "touches_in_opposition_box", "fouls_suffered",
  "accurate_passes_succ", "accurate_passes_att", "accurate_passes_in_final_third_succ", "accurate_passes_in_final_third_att",
  "accurate_long_passes_succ", "accurate_long_passes_att", "accurate_crosses_succ", "accurate_crosses_att",
  "touches", "successful_dribbles_succ", "successful_dribbles_att", "offsides",
  "tackles_won_succ", "tackles_won_att", "interceptions", "clearances", "duels_won_succ", "duels_won_att",
  "ground_duels_won_succ", "ground_duels_won_att", "aerial_duels_won_succ", "aerial_duels_won_att",
  "fouls_committed", "errors_leading_to_shot", "errors_leading_to_goal",
  "goalkeeper_saves", "goals_conceded", "goals_prevented", "xgot_faced", "punches", "throws", "act_as_sweeper",
  "yellow_cards", "red_cards", "own_goals",
];
const PADJ = ["tackles_won_succ", "interceptions", "clearances", "duels_won_succ", "ground_duels_won_succ", "aerial_duels_won_succ"];

const players = parseCsv(fs.readFileSync(path.join(dir, "player_match_stats.csv"), "utf8"));
const teamLong = parseCsv(fs.readFileSync(path.join(dir, "team_stats_long.csv"), "utf8"));
const rows = buildSeasonSummary([{ label, players, teamLong }], { minMinutes: 1 });

// position = the one a player played the most minutes at for that team (the summary keeps the first match's);
// same rule as senior_lib.mjs, so the player card and the U17 matches put a player in the same position
const posCount = new Map();
for (const r of players) {
  if (!r.position) continue;
  const k = `${r.player_url || r.player}|${r.team}`;
  const m = posCount.get(k) ?? new Map();
  m.set(r.position, (m.get(r.position) ?? 0) + (Number(r.minutes_played) || 0));
  posCount.set(k, m);
}
const mainPos = (r) => {
  const m = posCount.get(`${r.player_url || r.player}|${r.team}`);
  return m ? [...m].sort((a, b) => b[1] - a[1])[0][0] : r.position;
};

const fullName = nameResolver(dir);

const cols = ["player", "name", "team", "position", "apps", "starts", "minutes", "rating", ...TOTALS, ...PADJ.map((c) => `${c}_padj90`)];
const num = (v) => (v === "" || v == null ? null : +v);
// teams with only a play-off match or two (lower-division sides in a relegation play-off) aren't part of the league
const teamMatches = {};
for (const r of players) (teamMatches[r.team] ??= new Set()).add(r.match_id);
const MIN_TEAM_MATCHES = 15;
const data = rows.filter((r) => (teamMatches[r.team]?.size ?? 0) >= MIN_TEAM_MATCHES).map((r) => [
  r.player, fullName(r.player, r.team, r.minutes), r.team, mainPos(r), r.matches, r.starts === "" ? null : r.starts, r.minutes, num(r.avg_rating),
  ...TOTALS.map((c) => num(r[`${c}_total`]) ?? 0),
  // no adjusted value means the stat was never recorded (blank = none), so it is 0; every match has possession
  ...PADJ.map((c) => num(r[`${c}_padj_per90`]) ?? 0),
]);
// latest match (dates are "dd.mm.yyyy hh:mm"; ties keep Flashscore's order, newest first) and when the data was scraped
const matches = parseCsv(fs.readFileSync(path.join(dir, "matches.csv"), "utf8"));
const when = (d) => d.replace(/^(\d\d)\.(\d\d)\.(\d{4})/, "$3$2$1");
const last = matches.reduce((a, m) => (!a || when(m.date) > when(a.date) ? m : a), null);
const latest = last ? `${last.home} ${last.home_score}-${last.away_score} ${last.away}` : "";
let updated = 0;
for (const id of fs.readdirSync(path.join(dir, "raw"))) for (const f of fs.readdirSync(path.join(dir, "raw", id))) updated = Math.max(updated, fs.statSync(path.join(dir, "raw", id, f)).mtimeMs);

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ league: label, source: "Flashscore (https://www.flashscore.com)", matches: matches.length, latest, updated: new Date(updated).toISOString(), cols, rows: data }));
console.log(`Wrote ${data.length} player rows to ${outFile}`);
