#!/usr/bin/env node
// How much does a short run of matches tell you? For each stat, take a tournament-sized stretch of a senior
// player's season (consecutive appearances until M minutes) and compare it with the REST of that player's
// season (no overlap). Spearman rank correlation across players in the same position group:
// near 1 = a short sample ranks players the way a full season does; near 0 = it's mostly noise.
// Three versions: all leagues pooled; within each league (league strength removed); within each league with
// every stat relative to the player's own team in the same matches (team style/possession removed).
//   node reliability.mjs            -> analysis/stat_reliability.csv + analysis/stat_reliability.md
// Data source: Flashscore (https://www.flashscore.com) - credit Flashscore wherever the results are used.
import fs from "node:fs";
import { STATS, loadSenior, value, sum } from "./senior_lib.mjs";

const MINUTES = [180, 270, 360, 450, 630]; // sample sizes tested (a U17 World Cup gives roughly 180-630)
const MIN_REST = 900; // the "rest of season" must be at least this many minutes to count as the true level
const REPS = 6; // random stretches per player, averaged

const GK_ONLY = new Set(["saves", "prevented"]);
const GK_STATS = new Set(["rating", "passes", "pass_pct", "long", "long_pct", "saves", "prevented"]);

// seeded random so reruns give the same numbers
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const players = loadSenior();

const ranks = (xs) => {
  const idx = xs.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]), out = Array(xs.length);
  for (let i = 0; i < idx.length; ) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) out[idx[k][1]] = (i + j) / 2; i = j + 1; }
  return out;
};
const spearman = (xs, ys) => {
  const rx = ranks(xs), ry = ranks(ys), n = xs.length, mx = (n - 1) / 2;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - mx) * (ry[i] - mx); sxx += (rx[i] - mx) ** 2; syy += (ry[i] - mx) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
};
// top-10% hit rate: of players in the top 10% over the short stretch, how many are top 25% over the rest of the season
const topHit = (xs, ys) => {
  const n = xs.length, order = (v) => v.map((x, i) => [x, i]).sort((p, q) => q[0] - p[0]).map((p) => p[1]);
  const topX = order(xs).slice(0, Math.max(1, Math.round(n * 0.1))), topY = new Set(order(ys).slice(0, Math.round(n * 0.25)));
  return topX.filter((i) => topY.has(i)).length / topX.length;
};
// pooled: one correlation over everyone. within league: one per league (20+ players), averaged weighted by players
const score = (pts, byLeague) => {
  const sets = byLeague ? Object.values(Object.groupBy(pts, (p) => p.league)).filter((s) => s.length >= 20) : [pts];
  let n = 0, r = 0, h = 0;
  for (const s of sets) { const xs = s.map((p) => p.x), ys = s.map((p) => p.y), rr = spearman(xs, ys); if (rr == null) continue; n += s.length; r += rr * s.length; h += topHit(xs, ys) * s.length; }
  return n ? { r: r / n, h: h / n, n } : null;
};

const VERSIONS = [
  ["pooled", "All leagues together", false, false],
  ["league", "Within each league", true, false],
  ["league_adj", "Within each league, relative to own team", true, true],
];
// ---- a stretch = consecutive appearances from a random start until >= M minutes; "rest" = every other appearance
const rows = [];
for (const [version, , byLeague, adj] of VERSIONS) {
  seed = 42; // same stretches in every version, so the versions are directly comparable
  for (const group of ["GK", "DEF", "MID", "ATT"]) {
    const pool = [...players.values()].filter((p) => p.group === group);
    for (const st of STATS) {
      if (group === "GK" ? !GK_STATS.has(st[0]) : GK_ONLY.has(st[0])) continue;
      for (const M of MINUTES) {
        const res = [];
        for (let rep = 0; rep < REPS; rep++) {
          const pts = [];
          for (const p of pool) {
            if (p.total < M + MIN_REST) continue;
            const start = Math.floor(rand() * p.games.length);
            let end = start, min = 0;
            while (end < p.games.length && min < M) min += p.games[end++].min;
            if (min < M) continue; // ran off the end of the season: skip this player for this rep
            const win = p.games.slice(start, end), rest = [...p.games.slice(0, start), ...p.games.slice(end)];
            if (sum(rest, (g) => g.min) < MIN_REST) continue;
            const x = value(win, st, adj), y = value(rest, st, adj);
            if (x == null || y == null || !isFinite(x) || !isFinite(y)) continue;
            pts.push({ league: p.league, x, y });
          }
          const sc = pts.length >= 30 && score(pts, byLeague);
          if (sc) res.push(sc);
        }
        if (!res.length) continue;
        const avg = (f) => res.reduce((s, x) => s + f(x), 0) / res.length;
        rows.push({ version, group, stat: st[1], key: st[0], minutes: M, r: avg((x) => x.r), top_hit: avg((x) => x.h), players: Math.round(avg((x) => x.n)) });
      }
    }
  }
}

fs.mkdirSync("analysis", { recursive: true });
fs.writeFileSync("analysis/stat_reliability.csv",
  "version,position_group,stat,sample_minutes,spearman_r,top10_hit_rate,players\n" +
  rows.map((r) => [r.version, r.group, `"${r.stat}"`, r.minutes, r.r.toFixed(3), r.top_hit.toFixed(3), r.players].join(",")).join("\n") + "\n");

// ---- report: the three versions side by side at 360 min (about 4 full matches)
const AT = 360, OK = 0.6;
const get = (v, g, s, m = AT) => rows.find((r) => r.version === v && r.group === g && r.stat === s && r.minutes === m);
const NAMES = { ATT: "Attackers (AM, winger, forward, striker)", MID: "Midfielders", DEF: "Defenders (CB, fullback, wingback)", GK: "Goalkeepers" };
const leagues = [...new Set([...players.values()].map((p) => p.league))];
const md = ["# How reliable is each stat over a short sample?", "",
  `Senior players: ${players.size} player-seasons across ${leagues.length} leagues (2025/26: ${leagues.join(", ")}).`, "",
  `Each number is a Spearman rank correlation between a tournament-sized stretch (consecutive appearances until ${AT} minutes, about 4 full matches) and the rest of the same player's season (at least ${MIN_REST} min, no overlap), within the position group. 1 = the stretch ranks players exactly as the rest of the season does; 0 = no better than chance.`, "",
  "- **All leagues**: every player ranked against every other player in the position, all leagues together.",
  "- **Within league**: players ranked only against their own league, so league strength can't help.",
  "- **Relative to team**: within league, and each stat measured against the player's own team in the same matches (counts as his share of the team's total while he was on the pitch; success rates and rating as player minus team). Team style and possession can't help either: this is the player on his own.", "",
  `**Holds up in both** = r ≥ ${OK} in the original (all leagues) **and** relative to team.`, "",
  "Data source: Flashscore (https://www.flashscore.com).", "", "## Stats that hold up in both", ""];
for (const g of ["ATT", "MID", "DEF", "GK"]) {
  const both = [...new Set(rows.filter((r) => r.group === g).map((r) => r.stat))].filter((s) => get("pooled", g, s)?.r >= OK && get("league_adj", g, s)?.r >= OK)
    .sort((a, b) => get("league_adj", g, b).r - get("league_adj", g, a).r);
  md.push(`- **${NAMES[g]}**: ${both.length ? both.join(", ") : "none"}`);
}
md.push("");
for (const g of ["ATT", "MID", "DEF", "GK"]) {
  const stats = [...new Set(rows.filter((r) => r.group === g).map((r) => r.stat))].sort((a, b) => (get("league_adj", g, b)?.r ?? -1) - (get("league_adj", g, a)?.r ?? -1));
  md.push(`## ${NAMES[g]}`, "", `| Stat | All leagues | Within league | Relative to team | Top-10% hit (rel. to team) | Rel. to team r ≥ ${OK} from | Holds up in both |`, "|---|---:|---:|---:|---:|---:|:---:|");
  for (const s of stats) {
    const [a, b, c] = ["pooled", "league", "league_adj"].map((v) => get(v, g, s));
    const from = MINUTES.find((m) => get("league_adj", g, s, m)?.r >= OK);
    const f = (x) => (x ? x.r.toFixed(2) : "–");
    md.push(`| ${s} | ${f(a)} | ${f(b)} | ${f(c)} | ${c ? Math.round(c.top_hit * 100) + "%" : "–"} | ${from ? from + " min" : "not within " + MINUTES.at(-1)} | ${a?.r >= OK && c?.r >= OK ? "✓" : ""} |`);
  }
  md.push("");
}
fs.writeFileSync("analysis/stat_reliability.md", md.join("\n"));
console.log(`Wrote analysis/stat_reliability.csv (${rows.length} rows) and analysis/stat_reliability.md`);
