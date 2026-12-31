#!/usr/bin/env node
// Match U17 World Cup players to senior players with the same statistical profile.
//   node u17_match.mjs [folder with the u17-*-tot.csv files]      (default: your Downloads folder)
//   -> analysis/u17_matches.csv (every U17 player with 270+ min) and analysis/u17_matches.md (summary)
//
// Method (see analysis/stat_reliability.md for why):
//  - Only stats that rank players reliably over a tournament-sized sample, in both the raw and the
//    team-relative test, for that position group; each weighted by how reliable it is.
//  - Each stat's percentile averages two views: raw (per 90 / raw %) and relative to his own team (share of the
//    team's total while he was on the pitch / player % minus team %). Raw flatters players on dominant teams,
//    team-relative flatters players on weak teams; the average balances the two.
//  - Percentiles within exact position: U17 players against each other; senior players against their own league.
//  - Similarity = 100 minus the (weighted) average percentile gap across the stats; a U17 player's standout
//    stats (top 15% of his position) count double, so matches share what makes him stand out.
// Senior data source: Flashscore (https://www.flashscore.com) - credit Flashscore wherever the results are used.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCsv, toCsv } from "./fs_lib.mjs";
import { STATS, loadSenior, value, FINE, GROUP, num } from "./senior_lib.mjs";
import { nameResolver } from "./names_lib.mjs";

const U17_DIR = process.argv[2] ?? path.join(os.homedir(), "Downloads");
const MIN_U17 = 270, MIN_CREATIVE = 360, MIN_SENIOR = 600;
const CREATIVE = new Set(["xa", "key_passes"]); // need 360+ min to be trusted
const STANDOUT = 90, BOOST = 85; // standout = top 10% of the position; boost weights for his top 15%
const RELIABLE = 0.6, AT = 360;

// senior stat key -> U17 file and columns: [file, count] or [file, successful, attempted] for success rates
const U17_COLS = {
  passes: ["passing", "Passes Comp"],
  pass_pct: ["passing", "Passes Comp", "Passes"],
  touches: ["global", "Touches"],
  f3_passes: ["passing", "F3 Pass Comp"],
  long: ["passing", "Long Pass Comp"],
  crosses: ["creation", "Crosses Comp"],
  dribble_att: ["carrying", "Dribbles Att"],
  dribbles: ["carrying", "Dribbles"],
  box_touches: ["creation", "Box Touches"],
  aerials: ["active_defense", "Aerial Duels Won"],
  ground: ["active_defense", "Ground Duels Won"],
  duels_won: ["active_defense", "Duels Won"],
  clearances: ["active_defense", "Clearances"],
  xa: ["creation", "xA"],
  key_passes: ["creation", "Key Passes"],
  fouls_won: ["global", "Fouls Suffered"],
};
// the stats above are the ones the matching can use (if reliable); these extra ones are only for the Compare tab
const MATCH_KEYS = Object.keys(U17_COLS);
Object.assign(U17_COLS, {
  goals: ["shooting", "Goals"],
  xg: ["shooting", "xG"],
  shots: ["shooting", "Shots"],
  sot: ["shooting", "SoT"],
  assists: ["creation", "Assists"],
  big_ch: ["creation", "Big Chances"],
  f3_pct: ["passing", "F3 Pass Comp", "F3 Pass"],
  long_pct: ["passing", "Long Pass Comp", "Long Pass"],
  dribble_pct: ["carrying", "Dribbles", "Dribbles Att"],
  duel_pct: ["active_defense", "Duels Won", "Duels"],
  aerial_pct: ["active_defense", "Aerial Duels Won", "Aerial Duels"],
  ground_pct: ["active_defense", "Ground Duels Won", "Ground Duels"],
  tackles: ["active_defense", "Tackles Won"],
  tackle_pct: ["active_defense", "Tackles Won", "Tackles"],
  interceptions: ["active_defense", "Interceptions"],
  saves: ["goalkeeping", "Saves"],
  prevented: ["goalkeeping", "G Prevented"],
});
const LEAGUE = { "premier-league": "Premier League", laliga: "LaLiga", "serie-a": "Serie A", bundesliga: "Bundesliga", "ligue-1": "Ligue 1", eredivisie: "Eredivisie", "liga-portugal": "Liga Portugal", championship: "Championship", "jupiler-pro-league": "Jupiler Pro League", "super-lig": "Süper Lig" };
const POS_NAME = { GK: "Goalkeepers", CB: "Centre backs", FB: "Fullbacks and wingbacks", MF: "Midfielders", AM: "Attacking midfielders", W: "Wingers", ST: "Strikers and forwards" };

// ---- which stats to use per position group: reliable in the original AND the team-relative test (r at 360 min)
const rel = parseCsv(fs.readFileSync("analysis/stat_reliability.csv", "utf8"));
const r360 = (v, g, key) => Number(rel.find((x) => x.version === v && x.position_group === g && x.stat === STATS.find((s) => s[0] === key)[1] && Number(x.sample_minutes) === AT)?.spearman_r ?? 0);
const USE = {}; // group -> [{key, label, weight}]
for (const g of ["GK", "DEF", "MID", "ATT"]) {
  USE[g] = MATCH_KEYS.filter((k) => r360("pooled", g, k) >= RELIABLE && r360("league_adj", g, k) >= RELIABLE)
    .map((k) => ({ key: k, label: STATS.find((s) => s[0] === k)[1], weight: r360("league_adj", g, k) }));
}

// ---- U17: merge the totals files into one record per player (Player+Team+Position+Minutes keeps same-name pairs apart)
const u17 = new Map();
for (const file of ["passing", "global", "creation", "carrying", "active_defense", "shooting", "goalkeeping"]) {
  for (const r of parseCsv(fs.readFileSync(path.join(U17_DIR, `u17-${file}-tot.csv`), "utf8"))) {
    const k = [r.Player, r.Team, r.Position, r.Minutes].join("|");
    if (!u17.has(k)) u17.set(k, { name: r.Player, team: r.Team, position: r.Position, minutes: num(r.Minutes), group: GROUP(r.Position), fine: FINE(r.Position), cols: {} });
    for (const [c, v] of Object.entries(r)) u17.get(k).cols[`${file}:${c}`] = v;
  }
}
// team totals per column, and team minutes (all players' minutes / 11 = matches x 90)
const teams = {};
for (const p of u17.values()) {
  const t = (teams[p.team] ??= { minutes: 0, cols: {} });
  t.minutes += p.minutes / 11;
  for (const [c, v] of Object.entries(p.cols)) t.cols[c] = (t.cols[c] || 0) + num(v);
}
// adj = relative to his team (share of team total / player % minus team %); otherwise raw per 90 / raw %
const u17Value = (p, key, adj) => {
  const [file, a, b] = U17_COLS[key], t = teams[p.team];
  if (`${file}:${a}` in p.cols === false) return null; // not in that file (under 90 min)
  const own = num(p.cols[`${file}:${a}`]);
  if (!b) {
    if (!adj) return (own * 90) / p.minutes;
    const team = (t.cols[`${file}:${a}`] * p.minutes) / t.minutes;
    return team ? (100 * own) / team : null;
  }
  const att = num(p.cols[`${file}:${b}`]), tatt = t.cols[`${file}:${b}`];
  if (!att) return null;
  return adj ? (tatt ? own / att - t.cols[`${file}:${a}`] / tatt : null) : own / att;
};

// ---- percentiles (0-100, ties averaged) within a pool
const pctl = (pool, get) => {
  const vals = pool.map(get), ok = vals.map((v, i) => [v, i]).filter(([v]) => v != null && isFinite(v)).sort((x, y) => x[0] - y[0]);
  const out = Array(pool.length).fill(null);
  for (let i = 0; i < ok.length; ) { let j = i; while (j + 1 < ok.length && ok[j + 1][0] === ok[i][0]) j++; for (let k = i; k <= j; k++) out[ok[k][1]] = ok.length > 1 ? (100 * (i + j)) / 2 / (ok.length - 1) : 50; i = j + 1; }
  return out;
};
// Each stat's percentile = average of the raw percentile and the team-relative percentile. Raw favours players on
// dominant teams (more of the ball), team-relative favours players on weak teams (one player takes a big share);
// averaging the two cancels most of each bias.
const ALL_KEYS = Object.keys(U17_COLS);
const RAW_ONLY = new Set(["saves", "prevented"]);
const withPercentiles = (players, poolKey, valueOf) => {
  const pools = Object.groupBy(players, poolKey);
  for (const pool of Object.values(pools)) {
    for (const key of ALL_KEYS) { // every stat, so any two players can be compared on any position's stat set
      // goalkeeper saves / goals prevented: one keeper per team, so a share of the team says nothing - raw only
      const raw = pctl(pool, (p) => valueOf(p, key, false)), rel = RAW_ONLY.has(key) ? raw : pctl(pool, (p) => valueOf(p, key, true));
      pool.forEach((p, i) => ((p.pct ??= {})[key] = raw[i] == null || rel[i] == null ? null : (raw[i] + rel[i]) / 2));
    }
  }
};

const youth = [...u17.values()].filter((p) => p.fine && p.minutes >= MIN_U17);
withPercentiles(youth, (p) => p.fine, (p, key, adj) => (CREATIVE.has(key) && p.minutes < MIN_CREATIVE ? null : u17Value(p, key, adj)));

const senior = [...loadSenior().values()].filter((p) => p.fine && p.total >= MIN_SENIOR);
// full names ("Rice D." -> "Declan Rice") from fetch_names.mjs, where looked up for that league; else Flashscore's short name
const names = {};
for (const s of senior) s.name = (names[s.league] ??= nameResolver(`out_${s.league}_2025-26`))(s.name, s.team, s.total);
withPercentiles(senior, (p) => `${p.league}|${p.fine}`, (p, key, adj) => value(p.games, STATS.find((s) => s[0] === key), adj));

// ---- export the cleaned stats for the Python model (similarity.py): one row per player, raw and team-relative
// values for each matching stat, before any percentiles; plus the stat weights per position group
{
  const vcols = MATCH_KEYS.flatMap((k) => [`raw_${k}`, `rel_${k}`]);
  const row = (p, src, league, val) => Object.assign({ source: src, name: p.name, team: p.team, league, fine: p.fine, group: p.group, minutes: src === "u17" ? p.minutes : p.total },
    Object.fromEntries(MATCH_KEYS.flatMap((k) => [[`raw_${k}`, val(p, k, false)], [`rel_${k}`, val(p, k, true)]])));
  const out = [...youth.map((p) => row(p, "u17", "", u17Value)),
    ...senior.map((p) => row(p, "senior", LEAGUE[p.league] ?? p.league, (s, k, adj) => value(s.games, STATS.find((x) => x[0] === k), adj)))];
  for (const r of out) for (const c of vcols) if (r[c] == null || !isFinite(r[c])) r[c] = "";
  fs.mkdirSync("analysis", { recursive: true });
  fs.writeFileSync("analysis/model_input.csv", toCsv(out, ["source", "name", "team", "league", "fine", "group", "minutes", ...vcols]));
  fs.writeFileSync("analysis/model_weights.csv", toCsv(Object.entries(USE).flatMap(([g, l]) => l.map(({ key, label, weight }) => ({ group: g, stat: key, label, weight }))), ["group", "stat", "label", "weight"]));
}

// ---- matching
const standouts = (p, stats) => stats.filter(({ key }) => p.pct[key] >= STANDOUT).sort((a, b) => p.pct[b.key] - p.pct[a.key]);
const similarity = (u, s, stats) => {
  let w = 0, d = 0;
  for (const { key, weight } of stats) {
    if (u.pct[key] == null || s.pct[key] == null) continue;
    const ww = weight * (u.pct[key] >= BOOST ? 2 : 1);
    w += ww; d += ww * (u.pct[key] - s.pct[key]) ** 2;
  }
  return w ? 100 - Math.sqrt(d / w) : null;
};
const seniorByFine = Object.groupBy(senior, (p) => p.fine);
const results = youth.map((u) => {
  const stats = USE[u.group], mine = standouts(u, stats);
  const matches = (seniorByFine[u.fine] ?? []).map((s) => ({ s, sim: similarity(u, s, stats) })).filter((m) => m.sim != null)
    .sort((a, b) => b.sim - a.sim).slice(0, 3)
    .map(({ s, sim }) => ({ s, sim, shared: mine.filter(({ key }) => s.pct[key] >= STANDOUT).map((x) => x.label) }));
  // standout score: average of his three best percentiles (how far he stands out at his best)
  const best = stats.map(({ key }) => u.pct[key]).filter((x) => x != null).sort((a, b) => b - a).slice(0, 3);
  return { u, mine, matches, score: best.reduce((s, x) => s + x, 0) / (best.length || 1) };
});

// ---- outputs
const fmtStand = (u, list) => list.map(({ key, label }) => `${label} (${Math.round(u.pct[key])})`).join("; ");
const rows = results.sort((a, b) => b.score - a.score).map(({ u, mine, matches, score }) => {
  const o = { player: u.name, team: u.team, position: u.position, minutes: u.minutes, standout_score: score.toFixed(1), standout_stats: fmtStand(u, mine) };
  matches.forEach((m, i) => Object.assign(o, {
    [`match${i + 1}`]: m.s.name, [`match${i + 1}_club`]: m.s.team, [`match${i + 1}_league`]: LEAGUE[m.s.league] ?? m.s.league,
    [`match${i + 1}_similarity`]: m.sim.toFixed(1), [`match${i + 1}_shared_standouts`]: m.shared.join("; "),
  }));
  for (const { key } of USE[u.group]) o[`pct_${key}`] = u.pct[key] == null ? "" : Math.round(u.pct[key]);
  return o;
});
const allKeys = [...new Set(Object.values(USE).flat().map((s) => s.key))];
const cols = ["player", "team", "position", "minutes", "standout_score", "standout_stats", ...[1, 2, 3].flatMap((i) => [`match${i}`, `match${i}_club`, `match${i}_league`, `match${i}_similarity`, `match${i}_shared_standouts`]), ...allKeys.map((k) => `pct_${k}`)];
fs.mkdirSync("analysis", { recursive: true });
fs.writeFileSync("analysis/u17_matches.csv", toCsv(rows, cols));

const md = ["# U17 World Cup players matched to senior players", "",
  `${youth.length} U17 players with ${MIN_U17}+ minutes, matched against ${senior.length} senior players with ${MIN_SENIOR}+ minutes in ${new Set(senior.map((s) => s.league)).size} leagues (2025/26), within the same exact position.`, "",
  "- **Numbers are percentiles** within the position (U17 players against each other, senior players against their own league). Each is the average of the raw percentile (per 90) and the team-relative percentile (share of his team's total), so neither a dominant team nor a weak one flatters a player. 95 = top 5%.",
  `- **Standout stats** = top ${100 - STANDOUT}% of his position at the tournament. **Standout score** = average of his three best percentiles.`,
  "- **Similarity** = 100 minus the average percentile gap across the position's reliable stats (standout stats count double). 90+ is a close profile match; it compares style and relative level, not absolute quality.",
  `- Only stats that are reliable over a tournament-sized sample (see stat_reliability.md). xA and key passes only for players with ${MIN_CREATIVE}+ minutes. Goalkeepers are matched on passing only - shot-stopping stats aren't reliable over a few matches.`, "",
  "Senior data: Flashscore (https://www.flashscore.com).", "", "## Stats used", ""];
for (const g of ["ATT", "MID", "DEF", "GK"]) md.push(`- **${{ ATT: "Attackers", MID: "Midfielders", DEF: "Defenders", GK: "Goalkeepers" }[g]}**: ${USE[g].map((s) => `${s.label} (${s.weight.toFixed(2)})`).join(", ")}`);
md.push("", "Weights in brackets = reliability of that stat for the position.", "");
for (const fine of ["ST", "W", "AM", "MF", "FB", "CB", "GK"]) {
  const list = results.filter((r) => r.u.fine === fine).slice(0, 10);
  if (!list.length) continue;
  md.push(`## ${POS_NAME[fine]}: top 10 by standout score`, "", "| U17 player | Team | Min | Standout stats (percentile) | Closest senior matches (similarity; shared standouts) |", "|---|---|---:|---|---|");
  for (const { u, mine, matches } of list)
    md.push(`| ${u.name} | ${u.team} | ${u.minutes} | ${fmtStand(u, mine) || "–"} | ${matches.map((m) => `${m.s.name} (${m.s.team}, ${LEAGUE[m.s.league]}) ${m.sim.toFixed(0)}${m.shared.length ? `; ${m.shared.join(", ")}` : ""}`).join("<br>")} |`);
  md.push("");
}
fs.writeFileSync("analysis/u17_matches.md", md.join("\n"));

// ---- compact data for the rankings app (rankings/u17.json): each U17 player with his percentiles and his 3 matches'
const r1 = (x) => (x == null ? null : Math.round(x));
fs.writeFileSync("rankings/u17.json", JSON.stringify({
  updated: new Date().toISOString(), minU17: MIN_U17, minCreative: MIN_CREATIVE, minSenior: MIN_SENIOR, standout: STANDOUT,
  seniorPlayers: senior.length, leagues: [...new Set(senior.map((s) => LEAGUE[s.league] ?? s.league))],
  stats: Object.fromEntries(Object.entries(USE).map(([g, l]) => [g, l.map(({ key, label, weight }) => [key, label, +weight.toFixed(2)])])),
  players: results.map(({ u, mine, matches, score }) => ({
    n: u.name, t: u.team, p: u.position, f: u.fine, g: u.group, m: u.minutes, s: +score.toFixed(1),
    so: mine.map((x) => x.key), pc: Object.fromEntries(USE[u.group].map(({ key }) => [key, r1(u.pct[key])])),
    mt: matches.map((x) => ({ n: x.s.name, c: x.s.team, l: LEAGUE[x.s.league] ?? x.s.league, m: x.s.total, sim: +x.sim.toFixed(1),
      pc: Object.fromEntries(USE[u.group].map(({ key }) => [key, r1(x.s.pct[key])])) })),
  })),
  // every player (U17 and senior) for the Compare tab: [name, team, league ("" = U17), exact position, group, minutes, percentiles in keys order]
  compare: {
    keys: ALL_KEYS, labels: ALL_KEYS.map((k) => STATS.find((s) => s[0] === k)[1]),
    players: [...youth.map((u) => [u.name, u.team, "", u.fine, u.group, u.minutes, ALL_KEYS.map((k) => r1(u.pct[k]))]),
      ...senior.map((s) => [s.name, s.team, LEAGUE[s.league] ?? s.league, s.fine, s.group, s.total, ALL_KEYS.map((k) => r1(s.pct[k]))])],
  },
}));
console.log(`Matched ${youth.length} U17 players (of ${u17.size}) against ${senior.length} senior players. Wrote analysis/u17_matches.csv, analysis/u17_matches.md and rankings/u17.json`);
for (const g of Object.keys(USE)) console.log(`  ${g}: ${USE[g].map((s) => s.key).join(", ")}`);
