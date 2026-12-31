// Helpers for the Flashscore player-stats collector (any competition).
// Data source: Flashscore (https://www.flashscore.com) - credit Flashscore wherever the data is used.
import fs from "node:fs";
import path from "node:path";

export const TABS = ["top", "shots", "attack", "passes", "defense", "goalkeeping", "general"];

export const slug = (s) =>
  s
    .toLowerCase()
    .replace(/\(([^)]*)\)/g, " $1 ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

// ---------- reading one Player-stats table from a loaded page ----------
// Uses plain <table>/<thead>/<tbody>/<tr>/<td> structure (seen in the page's accessibility tree).
// Header text is read with textContent so columns hidden by CSS are NOT dropped.
export const parseTable = async (page) => {
  // team badges are lazy-loaded images: give them a moment so their src is the real file
  try {
    await page.waitForFunction(
      () => {
        const badges = Array.from(document.querySelectorAll("table tbody tr")).map((tr) => {
          const imgs = tr.querySelectorAll("td:first-child img");
          return imgs.length > 1 ? imgs[imgs.length - 1] : null;
        }).filter(Boolean);
        return badges.every((i) => i.complete && !(i.currentSrc || i.src || "").startsWith("data:"));
      },
      null,
      { timeout: 3500 }
    );
  } catch {}
  return await page.evaluate(() => {
    const table = document.querySelector("table");
    if (!table) return { headers: [], rows: [], header_info: null };
    const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const headerCells = Array.from(
      table.querySelectorAll("thead th, thead [role='columnheader']")
    );
    // first header cell holds the ALL / team filter dropdown, not a stat
    // each sortable header holds the label twice (hidden sizing button + visible button): read one button only
    const headers = headerCells.slice(1).map((th) => clean((th.querySelector("button") ?? th).textContent));
    const imgSrc = (img) => {
      if (!img) return "";
      const lazy = img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("data-lazy-src");
      const real = [lazy, img.currentSrc, img.src].find((u) => u && !u.startsWith("data:"));
      return real || "";
    };
    const rows = Array.from(table.querySelectorAll("tbody tr")).map((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      const first = tds[0];
      if (!first) return null;
      // leaf elements with text: [name, position]; robust to inline vs block layout
      const lines = Array.from(first.querySelectorAll("*"))
        .filter((el) => el.children.length === 0 && clean(el.textContent) !== "")
        .map((el) => clean(el.textContent));
      const imgs = Array.from(first.querySelectorAll("img"));
      // 2nd image next to the player photo = the team badge (crest or national flag)
      const badge = imgs.length > 1 ? imgs[imgs.length - 1] : null;
      return {
        player: lines[0] ?? "",
        position: lines[1] ?? "",
        player_url: first.querySelector("a[href]")?.href ?? "",
        flag_src: imgSrc(badge),
        flag_alt: badge ? badge.alt || badge.title || "" : "",
        values: tds.slice(1).map((td) => clean(td.innerText || td.textContent)),
      };
    });
    const q = (sel) => document.querySelector(sel);
    const header_info = {
      home_name: clean(q(".duelParticipant__home .participant__participantName")?.textContent),
      away_name: clean(q(".duelParticipant__away .participant__participantName")?.textContent),
      home_img: imgSrc(q(".duelParticipant__home .participant__image")),
      away_img: imgSrc(q(".duelParticipant__away .participant__image")),
      title: document.title,
    };
    return { headers, rows: rows.filter(Boolean), header_info };
  });
};

// ---------- value parsing ----------
const FRACTION = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\s*\((\d+(?:\.\d+)?)%\)$/;

// returns {suffix: value} pairs; "-" (no value shown) becomes "" - NOT zero.
export const parseValue = (raw, isFraction = false) => {
  const v = (raw ?? "").trim();
  if (v === "" || v === "-") return isFraction ? { _succ: "", _att: "" } : { "": "" };
  const f = v.match(FRACTION);
  if (f) return { _succ: Number(f[1]), _att: Number(f[2]) };
  if (/^-?\d+(\.\d+)?$/.test(v)) return { "": Number(v) };
  return { "": v };
};

const flagKey = (src) => {
  if (!src) return "";
  try {
    const u = new URL(src);
    return u.pathname.split("/").pop();
  } catch {
    return src.split("/").pop();
  }
};

// ---------- merge the 7 tabs of one match into one row per player ----------
// headers that hold "made/attempted (pct%)" values anywhere in the data set
export const KNOWN_FRACTION = new Set([
  "accurate_passes", "successful_dribbles", "accurate_passes_in_final_third", "accurate_long_passes",
  "accurate_crosses", "duels_won", "aerial_duels_won", "ground_duels_won", "tackles_won",
]);
export const findFractionHeaders = (tabDataList) => {
  const set = new Set(KNOWN_FRACTION);
  for (const tabData of tabDataList)
    for (const t of Object.values(tabData))
      for (const row of t?.rows ?? [])
        (t.headers ?? []).forEach((h, i) => {
          if (h && FRACTION.test((row.values[i] ?? "").trim())) set.add(slug(h));
        });
  return set;
};

export const mergeMatchTabs = (matchId, tabData, fractionHeaders = KNOWN_FRACTION) => {
  const players = new Map();
  const conflicts = [];
  for (const tab of TABS) {
    const t = tabData[tab];
    if (!t || !t.rows) continue;
    const seen = new Map();
    for (const row of t.rows) {
      const fk = flagKey(row.flag_src);
      const base = `${row.player}|${row.position}|${fk}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const key = `${base}#${n}`;
      if (!players.has(key)) {
        players.set(key, {
          match_id: matchId,
          player: row.player,
          position: row.position,
          player_url: row.player_url,
          flag_key: fk,
          stats: {},
        });
      }
      const p = players.get(key);
      t.headers.forEach((h, i) => {
        if (!h) return;
        const parsed = parseValue(row.values[i], fractionHeaders.has(slug(h)));
        for (const [suffix, val] of Object.entries(parsed)) {
          const col = slug(h) + suffix;
          if (col in p.stats && p.stats[col] !== val && p.stats[col] !== "" && val !== "") {
            conflicts.push(`${matchId} ${row.player} ${col}: ${p.stats[col]} vs ${val} (tab ${tab})`);
          }
          if (!(col in p.stats) || p.stats[col] === "") p.stats[col] = val;
        }
      });
    }
  }
  return { players: Array.from(players.values()), conflicts };
};

// ---------- decide which flag group is home / away ----------
// Reconciles per-group sums with the team-level Stats tab (same method as the manual pilot).
const num = (x) => (x === "" || x == null ? NaN : Number(String(x).replace(/[^\d.-]/g, "")));

const stem = (k) => (k || "").replace(/\.[a-z0-9]+$/i, "").replace(/[-_]?\d+x\d+$/i, "");

export const resolveTeams = (players, teamStats, home, away, headerInfo = null) => {
  const groups = Array.from(new Set(players.map((p) => p.flag_key))).filter(Boolean);
  const result = { map: {}, how: "unresolved" };
  if (groups.length !== 2) return result;
  // method 1: the badge file in the table is the same image as the team logo in the match header
  if (headerInfo?.home_img && headerInfo?.away_img) {
    const hk = stem(flagKey(headerInfo.home_img));
    const ak = stem(flagKey(headerInfo.away_img));
    const g0 = stem(groups[0]);
    const g1 = stem(groups[1]);
    if (hk && ak && hk !== ak) {
      if (g0 === hk && g1 === ak) return { map: { [groups[0]]: home, [groups[1]]: away }, how: "header-logo" };
      if (g1 === hk && g0 === ak) return { map: { [groups[1]]: home, [groups[0]]: away }, how: "header-logo" };
    }
  }
  // method 2: reconcile per-group sums with the team totals on the Stats tab
  if (!teamStats) return result;
  const sums = {};
  for (const g of groups) {
    sums[g] = {
      shots: players.filter((p) => p.flag_key === g).reduce((a, p) => a + (num(p.stats["total_shots"]) || 0), 0),
      box: players.filter((p) => p.flag_key === g).reduce((a, p) => a + (num(p.stats["touches_in_opposition_box"]) || 0), 0),
    };
  }
  const find = (name) =>
    teamStats.find((s) => (s.category ?? "").toLowerCase() === name.toLowerCase());
  const tShots = find("Total shots");
  const tBox = find("Touches in opposition box");
  const score = (gHome, gAway) => {
    let s = 0;
    if (tShots) {
      if (sums[gHome].shots === num(tShots.homeValue)) s++;
      if (sums[gAway].shots === num(tShots.awayValue)) s++;
    }
    if (tBox) {
      if (sums[gHome].box === num(tBox.homeValue)) s++;
      if (sums[gAway].box === num(tBox.awayValue)) s++;
    }
    return s;
  };
  const a = score(groups[0], groups[1]);
  const b = score(groups[1], groups[0]);
  if (a > b) {
    result.map = { [groups[0]]: home, [groups[1]]: away };
    result.how = `team-totals(${a} vs ${b})`;
  } else if (b > a) {
    result.map = { [groups[1]]: home, [groups[0]]: away };
    result.how = `team-totals(${b} vs ${a})`;
  }
  return result;
};

// ---------- CSV ----------
const esc = (v) => {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows, columns) =>
  [columns.join(","), ...rows.map((r) => columns.map((c) => esc(r[c])).join(","))].join("\n") + "\n";

// ---------- build all CSVs from the raw folder ----------
export const buildOutputs = (outDir, matchIds) => {
  const playerRows = [];
  const matchRows = [];
  const teamLong = [];
  const review = [];
  const allConflicts = [];
  const statCols = [];
  const SOURCE = "Flashscore (https://www.flashscore.com)";

  const loaded = [];
  for (const mid of matchIds) {
    const dir = path.join(outDir, "raw", mid);
    if (!fs.existsSync(dir)) continue;
    const read = (f) => {
      const p = path.join(dir, f);
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
    };
    const tabData = {};
    for (const t of TABS) tabData[t] = read(`${t}.json`);
    loaded.push({ mid, info: read("match.json") ?? {}, team: read("team.json"), lineups: read("lineups.json"), tabData });
  }
  const fractionHeaders = findFractionHeaders(loaded.map((l) => l.tabData));

  for (const { mid, info, team, lineups, tabData } of loaded) {
    // Lineups give names only ("Garcia R."), so two players with the same short name can't be told apart:
    // if the line-up lists the name fewer times than it appears in the stats, those players' start is unknown (blank)
    const tally = (names) => names.reduce((m, n) => m.set(n, (m.get(n) || 0) + 1), new Map());
    const starters = lineups?.starters?.length ? tally(lineups.starters) : null;

    const hi0 = Object.values(tabData).find((t) => t?.header_info)?.header_info;
    const home = team?.home?.name ?? hi0?.home_name ?? info.home ?? "";
    const away = team?.away?.name ?? hi0?.away_name ?? info.away ?? "";
    const { players, conflicts } = mergeMatchTabs(mid, tabData, fractionHeaders);
    const named = tally(players.map((p) => p.player));
    const startedFor = (name) => {
      if (!starters) return ""; // lineup not collected
      const n = starters.get(name) || 0;
      return n === 0 ? 0 : n >= named.get(name) ? 1 : "";
    };
    allConflicts.push(...conflicts);
    const headerInfo = tabData.top?.header_info ?? Object.values(tabData).find((t) => t?.header_info)?.header_info ?? null;
    const res = resolveTeams(players, team?.statistics, home, away, headerInfo);
    if (res.how === "unresolved") review.push({ match_id: mid, home, away, reason: "team not resolved (need exactly 2 badge groups matching the header logos or the Stats tab totals)" });

    matchRows.push({
      match_id: mid,
      url: info.url ?? "",
      date: team?.date ?? info.date ?? "",
      stage: team?.stage ?? "",
      status: team?.status ?? "",
      home,
      away,
      home_score: team?.result?.home ?? "",
      away_score: team?.result?.away ?? "",
      regulation_time: team?.result?.regulationTime ?? "",
      penalties: team?.result?.penalties ?? "",
      player_rows: players.length,
      team_resolved_by: res.how,
      source: SOURCE,
    });
    for (const s of team?.statistics ?? []) {
      teamLong.push({ match_id: mid, category: s.category, home_team: home, home_value: s.homeValue, away_team: away, away_value: s.awayValue, source: SOURCE });
    }
    for (const p of players) {
      const t = res.map[p.flag_key] ?? "";
      const opp = t ? (t === home ? away : home) : "";
      for (const c of Object.keys(p.stats)) if (!statCols.includes(c)) statCols.push(c);
      playerRows.push({
        match_id: mid,
        date: team?.date ?? info.date ?? "",
        stage: team?.stage ?? "",
        team: t,
        opponent: opp,
        player: p.player,
        position: p.position,
        started: startedFor(p.player), // blank = unknown (lineup not collected, or a shared name)
        flag_key: p.flag_key,
        player_url: p.player_url,
        ...p.stats,
        source: SOURCE,
      });
    }
  }
  const lead = ["match_id", "date", "stage", "team", "opponent", "player", "position", "started", "flag_key", "player_url"];
  fs.writeFileSync(path.join(outDir, "player_match_stats.csv"), toCsv(playerRows, [...lead, ...statCols, "source"]));
  fs.writeFileSync(
    path.join(outDir, "matches.csv"),
    toCsv(matchRows, ["match_id", "url", "date", "stage", "status", "home", "away", "home_score", "away_score", "regulation_time", "penalties", "player_rows", "team_resolved_by", "source"])
  );
  fs.writeFileSync(
    path.join(outDir, "team_stats_long.csv"),
    toCsv(teamLong, ["match_id", "category", "home_team", "home_value", "away_team", "away_value", "source"])
  );
  fs.writeFileSync(path.join(outDir, "needs_review.csv"), toCsv(review, ["match_id", "home", "away", "reason"]));
  fs.writeFileSync(path.join(outDir, "merge_conflicts.txt"), allConflicts.join("\n") + (allConflicts.length ? "\n" : ""));
  fs.writeFileSync(
    path.join(outDir, "CREDIT.txt"),
    "Data source: Flashscore (https://www.flashscore.com).\nCredit Flashscore wherever this data or anything derived from it is shown.\n"
  );
  return { players: playerRows.length, matches: matchRows.length, review: review.length, conflicts: allConflicts.length, statCols };
};

// ---------- page helpers ----------
// Closes the cookie banner and the "Flashscore USA / stay on Flashscore.com" pop-up that can sit on top of the page.
// Starting XI names from a match's Lineups tab (same "Surname I." form as the player-stats tables).
export const parseLineups = async (page) =>
  page.evaluate(() => {
    const head = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && /^starting lineups$/i.test(e.textContent.trim()));
    if (!head) return { starters: [] };
    let grp = head; // the block under the "Starting Lineups" heading: the ancestor that is a direct child of the line-up section
    while (grp.parentElement && !/fp-lineUp_/.test(grp.parentElement.className)) grp = grp.parentElement;
    const starters = grp.innerText.split("\n").map((l) => l.trim())
      .filter((l) => l && !/^starting lineups$/i.test(l) && !/^\d+$/.test(l) && !/^\([A-Z]\)$/.test(l) && !/^\d+(\.\d+)?'?$/.test(l) && !/^\d+\+?\d*'$/.test(l));
    return { starters };
  });

export const dismissOverlays = async (page) => {
  const tries = [
    () => page.getByRole("button", { name: /reject all/i }).first().click({ timeout: 1200 }),
    () => page.getByRole("button", { name: /stay on flashscore/i }).first().click({ timeout: 1200 }),
    () => page.getByRole("button", { name: /close window/i }).first().click({ timeout: 800 }),
  ];
  for (const t of tries) {
    try {
      await t();
    } catch {}
  }
};

// Collects every match link on a results page, pressing "Show more matches" until nothing new appears.
// Clicks are done inside the page (JS), so an overlay cannot block them.
export const collectMatchLinks = async (page, { maxIdle = 4, waitMs = 700 } = {}) => {
  const count = () =>
    page.$$eval('a[href*="/match/football/"][href*="mid="]', (as) => new Set(as.map((a) => new URL(a.href).searchParams.get("mid"))).size);
  // The list renders in pieces: wait until the count stops growing, so an early read can't end the listing short.
  for (let last = -1, n = await count(), t = 0; n !== last && t < 10; t++) { await page.waitForTimeout(1000); last = n; n = await count(); }
  let idle = 0, noButton = 0;
  for (let i = 0; i < 400; i++) {
    const before = await count();
    const clicked = await page.evaluate(() => {
      // Buttons only: once everything is loaded, Flashscore keeps a hidden <a> "Show more matches" that reloads the page.
      const cands = Array.from(document.querySelectorAll('button, [role="button"]'));
      const btn = cands.find((e) => /show more matches/i.test((e.textContent || "").trim()));
      if (!btn) return false;
      btn.scrollIntoView();
      btn.click();
      return true;
    });
    if (!clicked) {
      if (++noButton >= 3) break; // the button can appear late; give up only after a few looks
      await page.waitForTimeout(1500);
      continue;
    }
    noButton = 0;
    await page.waitForTimeout(waitMs);
    const after = await count();
    idle = after === before ? idle + 1 : 0;
    if (idle >= maxIdle) break;
  }
  const raw = await page.$$eval('a[href*="/match/football/"][href*="mid="]', (as) => as.map((a) => a.href));
  const seen = new Map();
  for (const href of raw) {
    const u = new URL(href);
    const id = u.searchParams.get("mid");
    if (id && !seen.has(id)) seen.set(id, { id, url: `${u.origin}${u.pathname}?mid=${id}` });
  }
  return Array.from(seen.values());
};

// ---------- CSV reading ----------
export const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
};

// ---------- season summary (totals, per 90, possession-adjusted defending) ----------
const ID_COLS = new Set(["match_id", "date", "stage", "team", "opponent", "player", "position", "started", "flag_key", "player_url", "source", "league"]);
const RATING = "flashscore_rating";
const MINUTES = "minutes_played";
// defensive columns that get a possession-adjusted version (base name; the _succ variant is used when the table shows made/attempted)
export const PADJ_BASES = ["tackles_won", "interceptions", "clearances", "duels_won", "ground_duels_won", "aerial_duels_won"];

const toNum = (v) => (v === "" || v == null || isNaN(Number(v)) ? null : Number(v));

// possession% per (match, team) from team_stats_long.csv rows
export const possessionMap = (teamLongRows) => {
  const m = new Map();
  for (const r of teamLongRows) {
    if (!/^ball possession$/i.test((r.category || "").trim())) continue;
    const h = toNum(String(r.home_value).replace("%", ""));
    const a = toNum(String(r.away_value).replace("%", ""));
    if (h != null) m.set(`${r.match_id}|${r.home_team}`, h);
    if (a != null) m.set(`${r.match_id}|${r.away_team}`, a);
  }
  return m;
};

// inputs: [{label, players: rows of player_match_stats.csv, teamLong: rows of team_stats_long.csv}]
export const buildSeasonSummary = (inputs, { minMinutes = 0 } = {}) => {
  const acc = new Map();
  const numericCols = new Set();
  for (const inp of inputs) {
    const poss = possessionMap(inp.teamLong ?? []);
    for (const r of inp.players) {
      const mins = toNum(r[MINUTES]);
      const key = `${inp.label}|${r.player_url || r.player}|${r.team}`;
      if (!acc.has(key)) {
        acc.set(key, { league: inp.label, player: r.player, team: r.team, position: r.position, player_url: r.player_url, matches: 0, starts: 0, lineupKnown: false, sums: {}, padj: {}, padjMins: 0, ratingW: 0, ratingMins: 0 });
      }
      const a = acc.get(key);
      a.matches += mins ? 1 : 0;
      if (r.started !== "" && r.started != null) { a.lineupKnown = true; a.starts += +r.started === 1 ? 1 : 0; }
      const p = poss.get(`${r.match_id}|${r.team}`);
      const factor = p != null && p < 100 ? 50 / (100 - p) : null;
      for (const [c, v] of Object.entries(r)) {
        if (ID_COLS.has(c)) continue;
        const n = toNum(v);
        if (n == null) continue;
        numericCols.add(c);
        if (c === RATING) {
          if (mins) {
            a.ratingW += n * mins;
            a.ratingMins += mins;
          }
          continue;
        }
        a.sums[c] = (a.sums[c] ?? 0) + n;
        if (factor != null && PADJ_BASES.some((b) => c === b || c === `${b}_succ`)) a.padj[c] = (a.padj[c] ?? 0) + n * factor;
      }
      if (factor != null && mins) a.padjMins += mins;
    }
  }
  const cols = Array.from(numericCols).filter((c) => c !== RATING && c !== MINUTES).sort();
  const out = [];
  for (const a of acc.values()) {
    const mins = a.sums[MINUTES] ?? 0;
    if (mins < minMinutes) continue;
    const row = { league: a.league, player: a.player, team: a.team, position: a.position, player_url: a.player_url, matches: a.matches, starts: a.lineupKnown ? a.starts : "", minutes: mins, avg_rating: a.ratingMins ? +(a.ratingW / a.ratingMins).toFixed(2) : "" };
    for (const c of cols) row[`${c}_total`] = a.sums[c] == null ? "" : +a.sums[c].toFixed(3); // drop float noise from summing decimals (xG)
    for (const c of cols) row[`${c}_per90`] = mins >= 1 && a.sums[c] != null ? +((a.sums[c] / mins) * 90).toFixed(3) : "";
    for (const c of Object.keys(a.padj)) row[`${c}_padj_per90`] = a.padjMins >= 1 ? +((a.padj[c] / a.padjMins) * 90).toFixed(3) : "";
    out.push(row);
  }
  out.sort((x, y) => (y.minutes || 0) - (x.minutes || 0));
  return out;
};
