"""Safe arithmetic expressions for calculated columns.

The model may ask for a derived column such as ``price * quantity``. The expression is parsed
with `ast` and evaluated by walking the tree ourselves: only numbers, column references and the
operators + - * / are accepted. Nothing is ever passed to `eval`, `exec` or `DataFrame.query`,
so attribute access, calls, subscripts, comprehensions and names that are not columns are all
rejected before any evaluation happens.
"""

from __future__ import annotations

import ast
import operator
import re
from collections.abc import Callable

import numpy as np
import pandas as pd

from app.tools.types import ToolInputError
from app.utils.dataframe_utils import require_numeric

MAX_EXPRESSION_CHARS = 200
MAX_NODES = 40
_BACKTICK = re.compile(r"`([^`]+)`")
_Operand = pd.Series | float
_BINARY_OPS: dict[type[ast.operator], Callable[[_Operand, _Operand], _Operand]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}


def evaluate_expression(df: pd.DataFrame, expression: str) -> pd.Series:
    """Evaluate an arithmetic expression over numeric columns of `df`.

    Column names that are not valid identifiers are written in backticks: ``\\`Unit Price\\` * Qty``.
    """
    return _evaluate(expression, lambda column: require_numeric(df, column).astype("float64"))


def check_expression(expression: str) -> list[str]:
    """Check an expression without data and return the columns it uses.

    The expression is evaluated by the same rules with a stand-in for every column, so what passes
    here can only fail later because of the data.
    """
    columns: list[str] = []

    def _stand_in(column: str) -> pd.Series:
        columns.append(column)
        return pd.Series([1.0])

    _evaluate(expression, _stand_in)
    return list(dict.fromkeys(columns))


def _evaluate(expression: str, column_values: Callable[[str], pd.Series]) -> pd.Series:
    placeholders: dict[str, str] = {}

    def _swap(match: re.Match[str]) -> str:
        token = f"__col{len(placeholders)}__"
        placeholders[token] = match.group(1)
        return token

    # Column names may be long; the limit is about the formula around them.
    source = _BACKTICK.sub(_swap, expression)
    if not source or len(source) > MAX_EXPRESSION_CHARS:
        raise ToolInputError(f"Expression must be 1-{MAX_EXPRESSION_CHARS} characters long.")
    try:
        tree = ast.parse(source, mode="eval")
    except SyntaxError as exc:
        raise ToolInputError("Expression is not valid arithmetic. Use numbers, column names and + - * / only.") from exc
    if sum(1 for _ in ast.walk(tree)) > MAX_NODES:
        raise ToolInputError("Expression is too complex.")

    def _eval(node: ast.AST) -> _Operand:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.BinOp) and type(node.op) in _BINARY_OPS:
            return _BINARY_OPS[type(node.op)](_eval(node.left), _eval(node.right))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub | ast.UAdd):
            operand = _eval(node.operand)
            return -operand if isinstance(node.op, ast.USub) else operand
        if isinstance(node, ast.Constant) and isinstance(node.value, int | float) and not isinstance(node.value, bool):
            return float(node.value)
        if isinstance(node, ast.Name):
            return column_values(placeholders.get(node.id, node.id))
        raise ToolInputError("Expression may only contain numbers, column names and the operators + - * /.")

    try:
        result = _eval(tree)
    except ZeroDivisionError as exc:  # two plain numbers; a column with zeros gives missing values
        raise ToolInputError("Expression divides by zero.") from exc
    if not isinstance(result, pd.Series):
        raise ToolInputError("Expression must reference at least one column.")
    return result.replace([np.inf, -np.inf], np.nan)
