"""U17 World Cup -> senior player similarity model (Python version of the matching in u17_match.mjs).

    python similarity.py                     top 10 standout U17 players, all positions
    python similarity.py --top 20 --position W

Input (written by `node u17_match.mjs`):
    analysis/model_input.csv    one row per player: raw (per 90 / %) and team-relative value of each stat
    analysis/model_weights.csv  which stats each position group uses, weighted by how reliable they are
Output:
    analysis/u17_matches_py.csv every U17 player with his standout score and 3 closest senior players
    analysis/top_standouts.csv  the top N standouts

Senior data: Flashscore (https://www.flashscore.com).
"""
import argparse
import sys

import numpy as np
import pandas as pd

MIN_CREATIVE = 360  # xA and key passes only trusted for U17 players with 360+ minutes
CREATIVE = ["xa", "key_passes"]
STANDOUT = 90       # a stat in the top 10% of his position is a "standout"
BOOST = 85          # stats in his top 15% count double when matching
POSITIONS = {"GK": "Goalkeeper", "CB": "Centre back", "FB": "Fullback", "MF": "Midfielder",
             "AM": "Attacking mid", "W": "Winger", "ST": "Striker"}


def percentile(values: pd.Series) -> pd.Series:
    """0-100 rank within the group; ties share the average rank; missing values stay missing."""
    n = values.notna().sum()
    if n <= 1:
        return values.where(values.isna(), 50.0)
    return (values.rank(method="average") - 1) / (n - 1) * 100


def add_percentiles(df: pd.DataFrame, stats: list[str]) -> pd.DataFrame:
    """Each stat's percentile = average of the raw and the team-relative percentile.

    U17 players are ranked against each other at the same exact position; senior players against
    their own league at the same position. Raw flatters players on dominant teams, team-relative
    flatters players on weak teams; averaging the two cancels most of each bias.
    """
    pool = np.where(df.source == "u17", "u17|" + df.fine, df.league + "|" + df.fine)
    groups = df.groupby(pool)
    for s in stats:
        raw = groups[f"raw_{s}"].transform(percentile)
        rel = groups[f"rel_{s}"].transform(percentile)
        df[s] = (raw + rel) / 2  # missing if either is missing
    return df


def similarity(u: pd.Series, seniors: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """100 minus the weighted root-mean-square percentile gap, for one U17 player vs every senior.

    The weights are each stat's reliability, doubled for the U17 player's top-15% stats,
    so his matches share what makes him stand out. Stats missing on either side are skipped.
    """
    u = u.to_numpy(dtype=float)
    w = weights * np.where(u >= BOOST, 2, 1)
    w = np.where(np.isnan(u) | np.isnan(seniors), 0, w)           # one weight row per senior
    gap2 = np.nan_to_num((seniors - u) ** 2)
    total = w.sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(total > 0, 100 - np.sqrt((w * gap2).sum(axis=1) / total), np.nan)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--top", type=int, default=10, help="how many standout players to show (default 10)")
    ap.add_argument("--position", choices=list(POSITIONS), help="only this exact position")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    df = pd.read_csv("analysis/model_input.csv", keep_default_na=False, na_values=[""])
    weights = pd.read_csv("analysis/model_weights.csv")
    stats = sorted(weights.stat.unique())

    # 1. clean: creative stats need a bigger sample at the tournament
    short = (df.source == "u17") & (df.minutes < MIN_CREATIVE)
    for s in CREATIVE:
        df.loc[short, [f"raw_{s}", f"rel_{s}"]] = np.nan

    # 2. percentiles
    df = add_percentiles(df, stats)
    u17 = df[df.source == "u17"].reset_index(drop=True)
    senior = df[df.source == "senior"].reset_index(drop=True)
    use = {g: (w.stat.tolist(), w.weight.to_numpy(), dict(zip(w.stat, w.label))) for g, w in weights.groupby("group")}

    # 3. standout score and the 3 closest senior players at the same exact position
    rows = []
    for _, u in u17.iterrows():
        keys, w, labels = use[u.group]
        pcs = u[keys].astype(float)
        best3 = pcs.dropna().sort_values(ascending=False).head(3)
        standouts = pcs[pcs >= STANDOUT].sort_values(ascending=False)
        pool = senior[senior.fine == u.fine]
        sim = pd.Series(similarity(pcs, pool[keys].to_numpy(dtype=float), w), index=pool.index).dropna()
        top = sim.sort_values(ascending=False, kind="stable").head(3)
        row = {"player": u["name"], "team": u.team, "position": u.fine, "minutes": u.minutes,
               "standout_score": round(best3.mean(), 1) if len(best3) else 0.0,
               "standout_stats": "; ".join(f"{labels[k]} ({v:.0f})" for k, v in standouts.items())}
        for i, (j, s) in enumerate(top.items(), 1):
            m = senior.loc[j]
            row |= {f"match{i}": m["name"], f"match{i}_club": m.team, f"match{i}_league": m.league, f"match{i}_similarity": round(s, 1)}
        rows.append(row)
    res = pd.DataFrame(rows).sort_values("standout_score", ascending=False, kind="stable")
    res.to_csv("analysis/u17_matches_py.csv", index=False, encoding="utf-8")

    # 4. top N standouts
    top = res if args.position is None else res[res.position == args.position]
    top = top.head(args.top)
    top.to_csv("analysis/top_standouts.csv", index=False, encoding="utf-8")
    where = POSITIONS[args.position] + "s" if args.position else "all positions"
    print(f"Top {len(top)} U17 World Cup standouts ({where}); standout score = average of his 3 best percentiles\n")
    for n, r in enumerate(top.itertuples(), 1):
        print(f"{n:>2}. {r.player} ({r.team}, {POSITIONS[r.position]}, {r.minutes} min): {r.standout_score}")
        print(f"    standout stats: {r.standout_stats or '-'}")
        if isinstance(r.match1, str):
            print(f"    closest senior: {r.match1} ({r.match1_club}, {r.match1_league}) {r.match1_similarity:.0f}")
    print(f"\nWrote analysis/u17_matches_py.csv ({len(res)} players) and analysis/top_standouts.csv. Senior data: Flashscore.")


if __name__ == "__main__":
    main()
