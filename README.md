# Football Scouting Model

Finds standout players at the U17 World Cup and matches each one to the senior players with the most similar statistical profile, using 2025/26 player stats from 10 European leagues.

**Stack:** Python (pandas, NumPy), JavaScript, Node.js, Playwright

## What it does

1. **Scraping:** collects player and team stats for every match of a league season from [Flashscore](https://www.flashscore.com). 3,559 matches from 10 leagues: Premier League, LaLiga, Serie A, Bundesliga, Ligue 1, Eredivisie, Liga Portugal, Championship, Jupiler Pro League and Süper Lig. Playwright drives a real browser because the stats only appear after the page's JavaScript runs. Several browser workers run in parallel (about 4× faster), and a run can resume where it stopped.
2. **Cleaning:** looks up full player names (Flashscore lists "Rice D."), standardises formats and missing values, and drops play-off-only teams.
3. **Reliability test:** a U17 World Cup gives only a few matches per player. For each stat, the test compares a tournament-sized stretch of a senior player's season (about 360 minutes) with the rest of his season, using Spearman rank correlation. Only stats that still rank players consistently in that short sample are used, weighted by how reliable they are.
4. **Similarity model:** each stat becomes a percentile within the player's exact position (GK, CB, FB, MF, AM, W, ST). It averages two views, the raw per-90 value and the value relative to his own team, so a dominant or weak team doesn't flatter him. U17 players are ranked against each other, and senior players against their own league. Similarity is 100 minus the weighted root-mean-square percentile gap, and a U17 player's top-15% stats count double.
5. **Standouts:** standout score = the average of a player's three best percentiles. Standout stats = his stats in the top 10% of his position.
6. **Web app:** league rankings, player cards, a two-player pizza-chart comparison (U17 or senior) and a club-fit score across 190 clubs.

## Run it

You need Node.js 18+ and Python 3.10+ with pandas and NumPy.

```bash
npm install
npx playwright install chromium

# 1. scrape (test on one match first, then a whole league)
node fs_player_stats.mjs --limit 1 --headed
node fs_player_stats.mjs --league-url https://www.flashscore.com/football/england/premier-league-2025-2026 --out out_premier-league_2025-26 --concurrency 2
node run_leagues.mjs --concurrency 2          # the other 9 leagues, one after another
node fetch_names.mjs --in out_premier-league_2025-26

# 2. reliability test
node reliability.mjs                          # -> analysis/stat_reliability.md

# 3. match U17 players (folder with the U17 World Cup u17-*-tot.csv files)
node u17_match.mjs path/to/u17-csvs           # also writes analysis/model_input.csv for Python
python similarity.py                          # top 10 standouts and their closest senior players
python similarity.py --top 20 --position W    # top 20 wingers

# 4. web app data, then open rankings/index.html through a local server
node build_rankings.mjs --in out_premier-league_2025-26 --label "Premier League 2025/26" --out rankings/leagues/premier-league.json
node club_fit.mjs
python -m http.server 8000 --directory rankings
```

The scraped data isn't in this repository. Run the scraper to make your own copy. The U17 World Cup stats come from a separate CSV dataset.

## Files

| File | What it does |
|---|---|
| `fs_player_stats.mjs`, `fs_lib.mjs`, `run_leagues.mjs` | Scraper |
| `fetch_names.mjs`, `names_lib.mjs` | Full player names |
| `senior_lib.mjs` | Loads the scraped seasons and calculates stats per 90 and relative to the team |
| `reliability.mjs` | Stat reliability test |
| `similarity.py` | Similarity model and top standouts (Python) |
| `u17_match.mjs` | The same model in JavaScript; builds the web app's U17 data |
| `build_rankings.mjs`, `club_fit.mjs` | Web app data |
| `rankings/index.html` | Web app |
| `src/` | The original FlashscoreScraping project (match extractors used by the scraper) |

## Credits

- Data: [Flashscore](https://www.flashscore.com). Credit Flashscore wherever the data is used, and respect its terms of use.
- Built on [gustavofariaa/FlashscoreScraping](https://github.com/gustavofariaa/FlashscoreScraping) (public domain, see `LICENSE`). Its code is in `src/`.
