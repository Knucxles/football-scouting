// Shared by reliability.mjs and u17_match.mjs: the senior Flashscore stats and how to read them.
// Data source: Flashscore (https://www.flashscore.com) - credit Flashscore wherever the results are used.
import fs from "node:fs";
import { parseCsv } from "./fs_lib.mjs";

// [key, label, kind, a, b]: kind "p90" = a per 90; "rate" = a / b (successful / attempted); "avg" = mean per match
export const STATS = [
  ["rating", "Flashscore rating", "avg", "flashscore_rating"],
  ["shots", "Shots", "p90", "total_shots"],
  ["sot", "Shots on target", "p90", "shots_on_target"],
  ["xg", "xG", "p90", "expected_goals_xg"],
  ["goals", "Goals", "p90", "goals"],
  ["box_touches", "Touches in opp. box", "p90", "touches_in_opposition_box"],
  ["touches", "Touches", "p90", "touches"],
  ["passes", "Accurate passes", "p90", "accurate_passes_succ"],
  ["pass_pct", "Pass accuracy %", "rate", "accurate_passes_succ", "accurate_passes_att"],
  ["f3_passes", "Final-third passes", "p90", "accurate_passes_in_final_third_succ"],
  ["f3_pct", "Final-third pass accuracy %", "rate", "accurate_passes_in_final_third_succ", "accurate_passes_in_final_third_att"],
  ["long", "Accurate long passes", "p90", "accurate_long_passes_succ"],
  ["long_pct", "Long pass accuracy %", "rate", "accurate_long_passes_succ", "accurate_long_passes_att"],
  ["crosses", "Accurate crosses", "p90", "accurate_crosses_succ"],
  ["key_passes", "Key passes", "p90", "key_passes"],
  ["big_ch", "Big chances created", "p90", "big_chances_created"],
  ["xa", "xA", "p90", "expected_assists_xa"],
  ["assists", "Assists", "p90", "assists"],
  ["dribbles", "Successful dribbles", "p90", "successful_dribbles_succ"],
  ["dribble_att", "Dribbles attempted", "p90", "successful_dribbles_att"],
  ["dribble_pct", "Dribble success %", "rate", "successful_dribbles_succ", "successful_dribbles_att"],
  ["fouls_won", "Fouls suffered", "p90", "fouls_suffered"],
  ["duels_won", "Duels won", "p90", "duels_won_succ"],
  ["duel_pct", "Duel win %", "rate", "duels_won_succ", "duels_won_att"],
  ["aerials", "Aerial duels won", "p90", "aerial_duels_won_succ"],
  ["aerial_pct", "Aerial win %", "rate", "aerial_duels_won_succ", "aerial_duels_won_att"],
  ["ground", "Ground duels won", "p90", "ground_duels_won_succ"],
  ["ground_pct", "Ground duel win %", "rate", "ground_duels_won_succ", "ground_duels_won_att"],
  ["tackles", "Tackles won", "p90", "tackles_won_succ"],
  ["tackle_pct", "Tackle success %", "rate", "tackles_won_succ", "tackles_won_att"],
  ["interceptions", "Interceptions", "p90", "interceptions"],
  ["clearances", "Clearances", "p90", "clearances"],
  ["fouls", "Fouls committed", "p90", "fouls_committed"],
  ["saves", "Saves (GK)", "p90", "goalkeeper_saves"],
  ["prevented", "Goals prevented (GK)", "p90", "goals_prevented"],
];
export const GROUP = (pos) => (/Goalkeeper/.test(pos) ? "GK" : /back|Defender/i.test(pos) ? "DEF" : /Attacking|Winger|Striker|Forward/.test(pos) ? "ATT" : /Midfielder/.test(pos) ? "MID" : null);
// exact position, for comparing like with like (a fullback with fullbacks, not with centre backs)
export const FINE = (pos) => ({ Goalkeeper: "GK", "Centre back": "CB", Defender: "CB", Fullback: "FB", Wingback: "FB", Midfielder: "MF", "Attacking midfielder": "AM", Winger: "W", Striker: "ST", Forward: "ST" })[pos] ?? null;
export const num = (v) => (v === "" || v == null ? 0 : Number(v));
export const parseDate = (d) => { const [dd, mm, yy] = d.split(" ")[0].split("."); return `${yy}${mm}${dd}`; };

// ---- load every league's match rows into per-player season logs, plus each team's totals per match
const COLS = [...new Set(STATS.flatMap(([, , , a, b]) => [a, b]).filter(Boolean))];
// Every league folder (out_<league>_2025-26) -> Map of player-season: { league, team, name, games:[{date,min,r,t}], group, fine, total }
// t = that team's totals in that match (shared by all its players), used for team-relative values.
export const loadSenior = () => {
const players = new Map(), teamTot = new Map();
for (const dir of fs.readdirSync(".").filter((d) => /^out_.*_2025-26$/.test(d) && fs.existsSync(`${d}/player_match_stats.csv`))) {
  for (const r of parseCsv(fs.readFileSync(`${dir}/player_match_stats.csv`, "utf8"))) {
    const tk = `${dir}|${r.match_id}|${r.team}`;
    if (!teamTot.has(tk)) teamTot.set(tk, Object.fromEntries([...COLS, "_rated"].map((c) => [c, 0])));
    const t = teamTot.get(tk); // shared by every player of that team in that match; complete once loading ends
    for (const c of COLS) t[c] += num(r[c]);
    if (r.flashscore_rating !== "") t._rated++;
    const min = num(r.minutes_played);
    if (!min) continue;
    const k = `${dir}|${r.team}|${r.player}`;
    if (!players.has(k)) players.set(k, { league: dir.replace(/^out_|_2025-26$/g, ""), team: r.team, name: r.player, games: [], pos: {} });
    const p = players.get(k);
    p.pos[r.position] = (p.pos[r.position] || 0) + min;
    p.games.push({ date: parseDate(r.date), min, r, t });
  }
}
for (const p of players.values()) {
  p.games.sort((a, b) => a.date.localeCompare(b.date));
  const main = Object.entries(p.pos).sort((a, b) => b[1] - a[1])[0][0];
  p.group = GROUP(main);
  p.fine = FINE(main);
  p.total = p.games.reduce((s, g) => s + g.min, 0);
}
return players;
};

export const sum = (games, f) => games.reduce((s, g) => s + f(g), 0);
// raw value, or (adj) relative to the player's team in the same matches:
//   counts -> % of the team's total while he was on the pitch; success rates -> player % minus team %; rating -> minus team average
export const value = (games, [, , kind, a, b], adj) => {
  if (kind === "p90") {
    const own = sum(games, (g) => num(g.r[a]));
    if (!adj) return (own * 90) / sum(games, (g) => g.min);
    const team = sum(games, (g) => (g.t[a] * g.min) / 90);
    return team ? (100 * own) / team : null;
  }
  if (kind === "avg") {
    const v = games.filter((g) => g.r[a] !== "");
    if (!v.length) return null;
    const own = sum(v, (g) => num(g.r[a])) / v.length;
    return adj ? own - sum(v, (g) => g.t[a] / g.t._rated) / v.length : own;
  }
  const att = sum(games, (g) => num(g.r[b]));
  if (!att) return null;
  const own = sum(games, (g) => num(g.r[a])) / att;
  if (!adj) return own;
  const tatt = sum(games, (g) => g.t[b]);
  return tatt ? own - sum(games, (g) => g.t[a]) / tatt : null;
};
