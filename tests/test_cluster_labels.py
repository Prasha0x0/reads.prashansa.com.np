from __future__ import annotations

import numpy as np
import polars as pl

from pustak.layout import _labels


def test_short_labels_keep_full_ranked_terms():
    long_term = "Gardens and gardeners in English literature"
    rows = [
        ["Fiction", long_term], ["FICTION", long_term], ["Fiction", "Rivers"],
        ["Fiction", "Gardens of Japan", "Botany"], ["Fiction", "Gardens of Japan", "Botany"],
        ["Fiction", "Gardens of Japan"],
    ]
    cat = pl.DataFrame({
        "id": range(len(rows)), "subjects": rows, "genres": [["Fiction"]] * len(rows),
    })
    labels = _labels(np.zeros((6, 2)), np.array([0, 0, 0, 1, 1, 1]), cat.reverse())
    assert labels[0]["label"] == "Gardens and gardeners in"
    assert labels[1]["label"] == "Botany"
    assert long_term in labels[0]["terms"]
    assert labels[1]["terms"] == ["Fiction", "Gardens of Japan", "Botany"]
    assert labels[0]["terms"].count("Fiction") == 1


def test_unlabelled_clusters_have_distinct_fallbacks():
    labels = _labels(np.zeros((3, 2)), np.arange(3), None)
    assert len({row["label"] for row in labels}) == 3
    assert all(row["terms"] == [] for row in labels)
