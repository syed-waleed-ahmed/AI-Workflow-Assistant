"""Every figure, in every notation, against answers computed without the application's code."""

from __future__ import annotations

import pytest

from scripts.check_accuracy import NOTATIONS, Notation, expected_figures, load_rows, wrong_figures

ROWS = load_rows()
EXPECTED = expected_figures(ROWS)


@pytest.mark.parametrize("notation", NOTATIONS, ids=lambda notation: notation.name)
def test_figures_are_right_in_every_notation(notation: Notation):
    assert wrong_figures(notation, ROWS, EXPECTED) == []


def test_the_check_notices_a_wrong_figure():
    off_by_a_cent = EXPECTED | {"total revenue": EXPECTED["total revenue"] + 0.01}
    assert len(wrong_figures(NOTATIONS[0], ROWS, off_by_a_cent)) == 1
