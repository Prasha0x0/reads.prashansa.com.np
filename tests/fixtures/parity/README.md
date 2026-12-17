# Browser parity fixtures

`test_parity_fixtures_written` in `tests/test_export.py` writes the binary
files and `expected.json` in this directory. Run the test before the TypeScript
parity tests. All catalogue rows, profiles and model inputs are synthetic.

For each track, read `<track>-vec.bin`, `<track>-vecscale.bin`,
`<track>-vec64.bin`, `<track>-cf.bin` and `<track>-pop.bin` according to
`docs/ARTIFACTS.md`. Use the track's `params` and `pop_max` from `expected.json`.
Each profile gives signed weights and ordered `first` and `full` lists. Use
all catalogue ids as candidates, set both sliders to zero, and mask profile
items. For `first`, use dimension 64 and set `w_cf` to zero. Lower ids win
score ties. `isbn.bin` supplies the lookup in `expected.json` under `isbn`.
