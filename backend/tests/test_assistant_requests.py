"""The written requests for the assistant, and the code that says whether a proposal for one works.

No reply of a real model is in the repository yet. Until one is recorded, these tests cover the requests and
the checks themselves, with replies written by hand. They say nothing about the model.
"""

from __future__ import annotations

import json
from typing import Any, get_args

import pytest

from app.assistant.dry_run import dry_run
from app.assistant.edits import Reply
from app.workflows.definition import StepType
from scripts.check_assistant import REPLIES, Case, Replayed, check, context, measure, read_cases, record, start_draft
from tests.assistant_examples import edit, reply


def case(name: str) -> Case:
    return next(entry for entry in read_cases() if entry.id == name)


def said(*replies: Reply) -> Replayed:
    return Replayed([item.model_dump(mode="json") for item in replies])


def keep(column: str = "region") -> Reply:
    kept = {"op": "filter", "filters": [{"column": column, "op": "eq", "value": "Europe"}]}
    return reply(
        "It keeps the orders from Europe.",
        edit("add", "europe", "transform", "sales", input="sales", operations=[kept]),
    )


def test_there_are_thirty_requests_and_each_names_a_draft_and_steps_that_exist():
    cases = read_cases()
    assert len(cases) == 30 and len({entry.id for entry in cases}) == 30
    for entry in cases:
        assert entry.request.strip() and set(entry.expect) <= {"has", "one_of", "lacks", "set", "no_proposal"}
        kinds = [*entry.expect.get("has", []), *entry.expect.get("one_of", []), *entry.expect.get("lacks", [])]
        assert set(kinds) <= set(get_args(StepType)), entry.id
        steps = {step.id for step in start_draft(entry.start).steps}
        assert {step for step, _key, _value in entry.expect.get("set", [])} <= steps, entry.id


def test_every_draft_to_start_from_runs_on_the_sample_sales():
    for start in sorted({entry.start for entry in read_cases()}):
        trials = dry_run(start_draft(start), context().load)
        assert [trial.error for trial in trials.values() if trial.error] == [], start
        assert trials or start == "empty"


def test_a_reply_that_does_what_was_asked_works():
    result = check(case("data-only-europe"), said(keep()))
    assert result.works and result.missed == [] and result.calls == 1
    assert result.answer == "It keeps the orders from Europe."


def test_a_column_the_data_does_not_have_goes_back_and_the_repair_counts():
    repaired = check(case("data-only-europe"), said(keep("area"), keep()))
    assert repaired.works and repaired.calls == 2

    never = check(case("data-only-europe"), said(keep("area"), keep("area"), keep("area")))
    assert not never.works and never.calls == 3
    assert any("Europe" in sentence and "cannot run" in sentence for sentence in never.wrong)


def test_a_recording_that_ends_before_the_answer_counts_as_nothing():
    cut = check(case("data-only-europe"), said(keep("area")))
    assert cut.unanswered == "The recording ends before the answer." and not cut.works

    measured = measure([case("data-only-europe"), case("alert-per-week")], {"data-only-europe": {"replies": []}})
    assert measured.ended_early == ["data-only-europe"] and measured.not_recorded == ["alert-per-week"]
    assert measured.replayed == []


def test_a_step_that_no_line_joins_to_the_others_does_not_work():
    alone = edit("add", "more", "get_data", source="dataset", dataset_id="d1")
    result = check(case("data-only-europe"), said(reply("It loads the sales a second time.", alone)))
    assert result.wrong == ["'More' is not connected to the other steps."]


def test_what_the_request_names_is_counted_apart_from_whether_the_proposal_works():
    args = {"date_column": "order_date", "value_column": "revenue", "freq": "W", "complete_periods_only": True}
    weekly = edit("change", "by_month", input="sales", tool="time_series", args=args)
    asked = check(case("alert-per-week"), said(reply("It compares weeks now.", weekly)))
    assert asked.works and asked.missed == []

    other = edit("change", "big_drop", check="value", path="by_month.table[last].change_pct", operator="lt", value=-5)
    not_asked = check(case("alert-per-week"), said(reply("It alerts earlier now.", other)))
    assert not_asked.works and not_asked.missed == ["by_month: args.freq is 'M', not 'W'"]

    gone = check(case("alert-without-approval"), said(reply("Nothing to change.", other)))
    assert gone.missed == ["still a step of the type approval"]


def test_a_question_wants_an_answer_and_no_proposal():
    answered = check(case("question-what-a-step-does"), said(reply("It asks whether revenue fell by more than 10%.")))
    assert answered.works and answered.missed == [] and answered.calls == 1

    changed = check(case("cannot-run-code"), said(keep()))
    assert changed.works and changed.missed == ["a proposal came where an answer in words was expected"]

    silent = check(case("data-only-europe"), said(reply("I am not sure what you mean.")))
    assert silent.wrong == ["No proposal came."]


def test_recording_keeps_what_the_model_answered(tmp_path, monkeypatch):
    class Model(Replayed):
        model_name = "a-model"

    monkeypatch.setattr("scripts.check_assistant.get_settings", lambda: None)
    replies = [item.model_dump(mode="json") for item in (keep("area"), keep())]
    monkeypatch.setattr("scripts.check_assistant.GroqGateway", lambda _settings: Model(replies))
    path = tmp_path / "replies.json"
    assert record([case("data-only-europe")], pause=0, path=path) == 0
    kept: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))["requests"]["data-only-europe"]
    assert kept["model"] == "a-model" and len(kept["replies"]) == 2
    assert check(case("data-only-europe"), Replayed(kept["replies"])).works

    # A request the model could not answer is not kept, and the one before it stays.
    monkeypatch.setattr("scripts.check_assistant.GroqGateway", lambda _settings: Model([]))
    assert record([case("alert-per-week")], pause=0, path=path) == 1
    assert list(json.loads(path.read_text(encoding="utf-8"))["requests"]) == ["data-only-europe"]


@pytest.mark.skipif(not REPLIES.exists(), reason="no reply of the real model is recorded yet")
def test_the_recorded_replies_are_replayed_to_their_end():
    assert measure().ended_early == []
