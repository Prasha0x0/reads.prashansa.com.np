from __future__ import annotations

import json
from pathlib import Path

from pustak.text import norm_author, norm_title


def test_text_golden() -> None:
    path = Path(__file__).resolve().parents[1] / "site/tests/fixtures/text-golden.json"
    cases = json.loads(path.read_text(encoding="utf-8"))
    assert sum(map(len, cases.values())) == 60
    for key, normalize in (("normTitle", norm_title), ("normAuthor", norm_author)):
        for value, expected in cases[key]:
            assert normalize(value) == expected, (key, value)
