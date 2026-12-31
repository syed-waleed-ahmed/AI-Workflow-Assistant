"""The fields that the builder shows for a compute step."""

from __future__ import annotations

import pytest

from app.agents.toolkit import TOOLS, parse_call
from app.workflows import tool_forms as forms
from app.workflows.tool_forms import ToolField, tool_forms

FORMS = {form.name: form for form in tool_forms()}


def _example(field: ToolField) -> object:
    match field.kind:
        case "column":
            return "sales"
        case "columns":
            return ["region"]
        case "metrics":
            return [{"column": "sales", "agg": "sum"}]
        case "filters":
            return [{"column": "region", "op": "eq", "value": "North"}]
        case "calculations":
            return [{"name": "total", "expression": "price * quantity"}]
        case "choice":
            return field.options[-1]
        case "number":
            return 3
        case "date":
            return "2025-01-31"
        case "switch":
            return False
        case "text":
            return "won"


def test_every_tool_and_every_argument_has_a_form() -> None:
    assert list(FORMS) == list(TOOLS)
    for name, spec in TOOLS.items():
        assert [field.name for field in FORMS[name].fields] == list(spec.args_schema.model_fields)


def test_no_text_is_left_over() -> None:
    used = {(form.name, field.name) for form in FORMS.values() for field in form.fields}
    assert set(forms._TITLES) == set(TOOLS)
    assert set(forms._EXCEPTIONS) <= used
    assert set(forms._FIELDS) == {field for _, field in used}


@pytest.mark.parametrize("name", list(TOOLS))
def test_what_the_form_collects_is_accepted_by_the_tool(name: str) -> None:
    fields = FORMS[name].fields
    parse_call(name, {field.name: _example(field) for field in fields})
    parse_call(name, {field.name: _example(field) for field in fields if field.required})


@pytest.mark.parametrize("name", list(TOOLS))
def test_defaults_and_choices_are_those_of_the_tool(name: str) -> None:
    for field in FORMS[name].fields:
        info = TOOLS[name].args_schema.model_fields[field.name]
        assert field.required == info.is_required()
        if not field.required:
            assert field.default == info.default
        assert bool(field.options) == (field.kind == "choice")
