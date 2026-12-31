"""The written requests for the assistant, and the code that says whether a proposal for one works.

These tests cover the requests and the checks themselves, mostly with replies written by hand. The replies in
`assistant_replies.json` come from a real model; what they are worth is for `scripts.check_assistant` to say.
"""

from __future__ import annotations

import json
from typing import Any, get_args

from app.assistant.dry_run import dry_run
from app.assistant.edits import Reply
from app.workflows.definition import StepType
from scripts.check_assistant import (
    Case,
    Replayed,
    check,
    context,
    measure,
    missed,
    read_cases,
    record,
    start_draft,
)
from tests.assistant_examples import edit, reply

KEYS = {"has", "one_of", "lacks", "set", "mentions", "reads_more", "asks_about", "approved_first", "no_proposal"}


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
        assert entry.request.strip() and entry.expect and set(entry.expect) <= KEYS
        kinds = [
            kind
            for key in ("has", "one_of", "lacks", "reads_more", "approved_first")
            for kind in entry.expect.get(key, [])
        ]
        kinds += [kind for named in entry.expect.get("mentions", {}).values() for kind in named]
        assert set(kinds) <= set(get_args(StepType)), entry.id
        steps = {step.id for step in start_draft(entry.start).steps}
        assert {step for step, _key, _value in entry.expect.get("set", [])} <= steps, entry.id


def test_no_draft_meets_an_expectation_before_anything_was_asked():
    for entry in read_cases():
        before = start_draft(entry.start)
        assert entry.expect.get("no_proposal") or missed(entry.expect, before, before), entry.id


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


def test_a_proposal_that_says_it_asks_and_does_not_is_found():
    """The answer of openai/gpt-oss-120b on 2026-12-31, word for word. It says that the approval waits for the new
    condition, and `decide` still waits for the old one only: with repeated rows and no gaps, nobody is asked."""
    path = "quality.values.duplicate_rows"
    told = (
        "Rows with a missing value: {{ quality.values.rows_with_missing }} of {{ quality.values.rows }} "
        "({{ quality.values.rows_with_missing_pct }}%). Repeated rows: {{ quality.values.duplicate_rows }}. "
        "Use the data anyway?"
    )
    wrong = reply(
        "Added a condition to check for duplicate rows and linked it to the approval step so you are asked when "
        "repeated rows exist.",
        edit("add", "has_duplicates", "condition", "quality", name="Repeated rows present?", check="value", path=path, operator="gt", value=0),
        edit("change", "decide", message=told),
        edit("change", "by_region", None, "has_gaps:no", "has_duplicates:no", "decide"),
    )  # fmt: skip
    kept = check(case("gate-repeated-rows"), said(wrong, wrong, wrong))
    assert kept.calls == 3 and not kept.works
    assert kept.wrong[0].startswith("'Revenue per region' runs whatever 'Repeated rows present?' decides.")
    assert kept.missed == ["no approval waits for a condition on duplicate_rows"]

    right = reply(
        "You are asked when rows are repeated as well.",
        edit("add", "has_duplicates", "condition", "has_gaps:no", check="value", path=path, operator="gt", value=0),
        edit("change", "decide", None, "has_gaps:yes", "has_duplicates:yes"),
        edit("change", "by_region", None, "has_duplicates:no", "decide"),
    )
    repaired = check(case("gate-repeated-rows"), said(wrong, right))
    assert repaired.works and repaired.missed == [] and repaired.calls == 2


def test_what_a_message_reads_and_who_is_asked_first_are_read_from_the_draft():
    renamed = edit("change", "send", name="Send it")
    left = check(case("totals-ask-first"), said(reply("Renamed.", renamed)))
    assert left.missed == ["a step of the type deliver can run without an approval"]

    units = check(case("totals-with-units"), said(reply("Renamed.", renamed)))
    assert units.missed == [
        "no step of the type compute or transform names 'units'",
        "the message of the deliver step has no value that was not there before",
    ]

    asked = [edit("add", "ask", "approval", "by_region", message="Send it?"), edit("change", "send", None, "ask")]
    assert check(case("totals-ask-first"), said(reply("It asks first.", *asked))).missed == []
    beside = [asked[0], edit("change", "send", None, "ask", "by_region")]
    passed_by = check(case("totals-ask-first"), said(reply("It asks first.", *beside)))
    assert passed_by.missed == ["a step of the type deliver can run without an approval"]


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


def test_the_recorded_replies_are_replayed_to_their_end():
    """Fails when the code asks for another repair than on the day of the recording: record that request again."""
    measured = measure()
    assert measured.results and measured.ended_early == []
