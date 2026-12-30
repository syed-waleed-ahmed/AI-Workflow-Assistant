"""Tables from the user's own PostgreSQL database."""

from __future__ import annotations

import pandas as pd

from app.connections.details import Details


def run_query(details: Details, sql: str, *, max_rows: int, max_columns: int, max_cells: int) -> pd.DataFrame:
    raise NotImplementedError
