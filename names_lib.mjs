import fs from "node:fs";
import path from "node:path";
// Shared full-name matching for fetch_names.mjs, build_rankings.mjs and u17_match.mjs.
// Flashscore stats use short names ("Haaland E.", "van Hecke J. P."); squad pages and search use "Surname Firstname".
const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// "van Hecke J. P." -> { sur: "van Hecke", ini: "J" }; names without initials ("Rodrigo") -> null
export const parseShort = (short) => {
  const m = short.match(/^(.+?) ((?:[^ .]+\. ?)+)$/);
  return m ? { sur: m[1], ini: m[2].split(".")[0] } : null;
};

// candidates ("Surname Firstname") that fit the short name, in the order given
export const fits = (short, list) => {
  const p = parseShort(short);
  if (!p) return [];
  const pre = fold(p.sur) + " ";
  return list.filter((n) => fold(n).startsWith(pre) && fold(n.slice(p.sur.length + 1)).startsWith(fold(p.ini)));
};

// "Haaland Erling" + short "Haaland E." -> "Erling Haaland"
export const display = (short, full) => {
  const p = parseShort(short);
  return `${full.slice(p.sur.length + 1)} ${full.slice(0, p.sur.length)}`;
};

// full names ("Haaland E." -> "Erling Haaland") for one league folder, from fetch_names.mjs's files: the player's own
// team's squad page first (current squads, so it is only trusted for the same team), then Flashscore's player search
// (a fitting player at this club, else the top-ranked football player that fits). Not found, or longer than MAX_NAME
// characters -> the short name.
const MAX_NAME = 22;
export const nameResolver = (dir) => {
  const readJson = (f) => (fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) : {});
  const squadOf = Object.fromEntries(Object.values(readJson("squads.json")).map((s) => [s.team, s.players]));
  const searched = readJson("name_search.json");
  return (short, team, minutes) => {
    if (!parseShort(short)) return short;
    const own = fits(short, squadOf[team] ?? []);
    let hit = own.length === 1 ? own[0] : null;
    if (!hit) {
      // several people can fit "Scarlett D.": prefer one whose current club is this team, else Flashscore's top-ranked
      const cands = searched[parseShort(short).sur] ?? [];
      const ok = new Set(fits(short, cands.map((c) => c.name)));
      const fit = cands.filter((c) => ok.has(c.name));
      // top-ranked is reliable for regulars but not for fringe players (Scarlett D. ranked "Daniel", not Spurs' Dane)
      hit = (fit.find((c) => c.teams.includes(team)) ?? (fit.length === 1 || minutes >= 300 ? fit[0] : null))?.name;
    }
    const full = hit ? display(short, hit) : short;
    return full.length > MAX_NAME ? short : full;
  };
};
