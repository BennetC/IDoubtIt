# I Doubt It!

A browser game and command-line simulator for **Cheat**. Play against bots, call their bluffs, and review the match from the same table.

## Run

```bash
python main.py --players 4 --bots heuristic random heuristic random --games 1 --seed 123 --verbose
```

### Save a Replay

```bash
python main.py --players 4 --bots heuristic random heuristic random --seed 123 --games 1 --save-replay replays/game_123.json
```

### Play in the browser

```bash
python webapp.py --replays-dir replays --port 8000
```

Open `http://127.0.0.1:8000` and choose **Quick Play** for a four-seat match or **Try a challenge** for a seeded opening bluff. Match setup lets you choose two to six seats, switch bot styles, and load a save. Use the match menu to pause or save a game.

The **Replay** tab shows claims, challenges, and pile pickups on a timeline. Completed matches are recorded automatically. Add `--diagnostics` on a loopback host to inspect hidden hands and bot evaluation data from the History dialog.

### Sample Replay

The repository includes `replays/sample_game_123.json` as a demo replay for the web UI.

### CLI Options

- `--players`: number of players (2–6)
- `--bots`: list of bot types per player (repeatable list)
- `--seed`: random seed
- `--games`: number of games to run
- `--verbose`: print full turn-by-turn logs

## Example Logs (trimmed)

### Successful challenge (lie caught)

```
P0 plays 1 claiming 2 (pile=1)
Hand sizes -> P0:0 P1:1
P0 finishes in place 1.
P1 challenges -> LIE
Revealed: 3♣
P0 picks up 1 cards. Pile cleared.
Hand sizes -> P0:1 P1:1
```

### Failed challenge (truthful play)

```
P0 plays 1 claiming 2 (pile=1)
Hand sizes -> P0:0 P1:1
P0 finishes in place 1.
P1 challenges -> TRUTH
Revealed: 2♣
P1 picks up 1 cards. Pile cleared.
Hand sizes -> P0:0 P1:2
```

### Pickup → multiple quad discards → instant win

```
P0 plays 1 claiming 2 (pile=3)
Hand sizes -> P0:5 P1:1
P1 challenges -> LIE
Revealed: 5♥
P0 picks up 3 cards. Pile cleared.
Hand sizes -> P0:8 P1:1
P0 discards four 5s.
Hand sizes -> P0:4 P1:1
P0 discards four 6s.
Hand sizes -> P0:0 P1:1
P0 finishes in place 1.
```

## Tests

```bash
python -m unittest discover -s tests
```
