#!/usr/bin/env node
// Club data for the "Club fit" panel in the rankings app's U17 tab: writes rankings/clubs.json.
//   node club_fit.mjs
// Per club (2025/26, all 10 leagues):
//   - team style: per-match team stats, as percentiles among all clubs (passes, crosses, long balls, ...)
//   - pathway per exact position: how open the position is (share of its minutes NOT taken by the regulars) and how
//     strong the regulars are (Flashscore rating percentile within league and position), both as percentiles among clubs
// Role fit (similarity of the club's senior players to a U17 player) is worked out in the page from u17.json.
// Data source: Flashscore - credit Flashscore wherever the data is used.
import fs from "node:fs";
import { STATS, loadSenior, value } from "./senior_lib.mjs";
import { nameResolver } from "./names_lib.mjs";

const LEAGUE = { "premier-league": "Premier League", laliga: "LaLiga", "serie-a": "Serie A", bundesliga: "Bundesliga", "ligue-1": "Ligue 1", eredivisie: "Eredivisie", "liga-portugal": "Liga Portugal", championship: "Championship", "jupiler-pro-league": "Jupiler Pro League", "super-lig": "Süper Lig" };
// regulars per position: how many players a team usually starts there
const SLOTS = { GK: 1, CB: 2, FB: 2, MF: 2, AM: 1, W: 2, ST: 1 };
const MIN_MATCHES = 15;
const MIN_RATED = 600; // rating percentile only for players with this many minutes (same as the matching)
// team style stats, per match: [key, label, columns summed]
const TEAM = [
  ["passes", "passes", ["accurate_passes_succ"]],
  ["pass_pct", "pass accuracy", null],
  ["f3_passes", "final-third passes", ["accurate_passes_in_final_third_succ"]],
  ["long", "long balls", ["accurate_long_passes_succ"]],
  ["crosses", "crosses", ["accurate_crosses_succ"]],
  ["aerials", "aerial duels won", ["aerial_duels_won_succ"]],
  ["dribbles", "dribbles attempted", ["successful_dribbles_att"]],
  ["box", "touches in the box", ["touches_in_opposition_box"]],
  ["chances", "key passes", ["key_passes"]],
  ["defending", "tackles + interceptions", ["tackles_won_succ", "interceptions"]],
  ["clearances", "clearances", ["clearances"]],
];

const players = [...loadSenior().values()].filter((p) => p.fine);
const pctOf = (vals) => { // value -> percentile among vals (ties averaged), 0-100
  const s = [...vals].sort((a, b) => a - b);
  return (v) => { let lo = 0, eq = 0; for (const x of s) { if (x < v) lo++; else if (x === v) eq++; } return Math.round(((lo + eq / 2) / s.length) * 100); };
};

// rating percentile within league + exact position, players with MIN_RATED+ minutes
const rating = STATS.find((s) => s[0] === "rating");
const rated = players.filter((p) => p.total >= MIN_RATED);
for (const p of rated) p.rating = value(p.games, rating, false);
const ratingPct = {};
for (const [k, list] of Object.entries(Object.groupBy(rated.filter((p) => p.rating != null), (p) => `${p.league}|${p.fine}`))) {
  const f = pctOf(list.map((p) => p.rating));
  for (const p of list) p.ratingPct = f(p.rating);
  ratingPct[k] = true;
}

const names = {};
const clubs = Object.values(Object.groupBy(players, (p) => `${p.league}|${p.team}`)).map((squad) => {
  const { league, team } = squad[0];
  // team matches = the distinct team-total objects its players share
  const matches = [...new Set(squad.flatMap((p) => p.games.map((g) => g.t)))];
  const per = (cols) => matches.reduce((s, t) => s + cols.reduce((x, c) => x + t[c], 0), 0) / matches.length;
  const style = Object.fromEntries(TEAM.map(([k, , cols]) => [k, cols ? per(cols) : per(["accurate_passes_succ"]) / per(["accurate_passes_att"])]));
  const pos = {};
  for (const [fine, n] of Object.entries(SLOTS)) {
    const here = squad.filter((p) => p.fine === fine).sort((a, b) => b.total - a.total);
    const total = here.reduce((s, p) => s + p.total, 0);
    if (!total) continue;
    const regs = here.slice(0, n), regMin = regs.reduce((s, p) => s + p.total, 0);
    const withRating = regs.filter((p) => p.ratingPct != null);
    const inc = withRating.length ? withRating.reduce((s, p) => s + p.ratingPct * p.total, 0) / withRating.reduce((s, p) => s + p.total, 0) : null;
    pos[fine] = {
      open: 1 - regMin / total, // share of the position's minutes not taken by the regulars
      inc, // regulars' rating percentile (minutes-weighted)
      regs: regs.map((p) => [(names[p.league] ??= nameResolver(`out_${p.league}_2025-26`))(p.name, p.team, p.total), p.total]),
      players: here.length,
    };
  }
  return { c: team, l: LEAGUE[league] ?? league, m: matches.length, style, pos };
}).filter((c) => c.m >= MIN_MATCHES); // drops lower-division sides that only appear in a play-off match or two

// style and openness as percentiles among all clubs, so every number in the panel reads the same way
for (const [k] of TEAM) { const f = pctOf(clubs.map((c) => c.style[k])); for (const c of clubs) c.style[k] = f(c.style[k]); }
for (const fine of Object.keys(SLOTS)) {
  const has = clubs.filter((c) => c.pos[fine]);
  const f = pctOf(has.map((c) => c.pos[fine].open));
  for (const c of has) { c.pos[fine].openPct = f(c.pos[fine].open); c.pos[fine].open = Math.round(100 * c.pos[fine].open); c.pos[fine].inc = c.pos[fine].inc == null ? null : Math.round(c.pos[fine].inc); }
}

fs.writeFileSync("rankings/clubs.json", JSON.stringify({ updated: new Date().toISOString(), slots: SLOTS, team: TEAM.map(([k, l]) => [k, l]), clubs }));
console.log(`Wrote rankings/clubs.json: ${clubs.length} clubs`);
