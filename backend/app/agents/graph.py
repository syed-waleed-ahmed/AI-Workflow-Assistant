"""The analysis workflow as a LangGraph state machine.

    START → plan → agent ⇄ tools → verify → report → ground → END
                     ▲               │        ▲         │
                     └── evidence ───┘        └─ fix ───┘
                         missing                unverified numbers

The `agent ⇄ tools` cycle is a ReAct loop: the model asks for computations and reads their
results until it has enough. The stages around it are:

- plan: the model states its steps and picks the tools it needs (fewer bound tools means
  smaller requests, which matters under tight provider token limits).
- verify: deterministic check that results were actually computed; sends the agent back once
  if not.
- report: the model writes a structured draft that cites evidence ids.
- ground: deterministic check of every stated number against tool results; sends the draft
  back once for correction, then records anything still unverified in the report itself.

Loops are bounded three ways: a cap on agent rounds, a cap on tool calls, and LangGraph's
recursion limit as a backstop. A wall-clock deadline and cancellation are checked before every
model request and tool execution.
"""

from __future__ import annotations

import logging
from typing import Any, Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolCall, ToolMessage
from langgraph.graph import END, START, StateGraph

from app.agents import prompts, toolkit
from app.agents.column_names import resolve_names
from app.agents.evidence import Evidence
from app.agents.llm import LLMError, estimate_message_tokens, estimate_tokens
from app.agents.state import AgentState, AnalysisFailed, Plan, RunDeps
from app.agents.verification import (
    check_evidence_references,
    check_grounding,
    evidence_gaps,
    strip_inline_references,
)
from app.schemas.report import ReportDraft
from app.tools.types import ToolInputError

logger = logging.getLogger(__name__)

PLAN_MAX_TOKENS = 700
AGENT_MAX_TOKENS = 1100
REPORT_MAX_TOKENS = 2800
REPORT_SCHEMA_TOKENS = 650  # the JSON schema sent with a structured-output request
MAX_VERIFY_ATTEMPTS = 1
MAX_GROUNDING_ATTEMPTS = 1
MIN_SECONDS_FOR_CORRECTION = 45


def _join(*parts: str) -> str:
    """The parts that are not empty, as paragraphs."""
    return "\n\n".join(part for part in parts if part)


def _bound_tools(plan: Plan | None) -> list[str]:
    chosen = [name for name in (plan.tools if plan else []) if name in toolkit.TOOLS]
    names = list(dict.fromkeys(chosen)) or list(toolkit.DEFAULT_TOOLS)
    return names[:8]


def _requested_calls(tool_call: ToolCall) -> list[tuple[str, dict[str, Any]]]:
    """The computations one tool call asks for: several for `run_batch`, otherwise one.

    The model's JSON is untrusted in shape as well as content, so malformed entries are skipped.
    """
    name, args = tool_call["name"], tool_call.get("args") or {}
    if name != toolkit.BATCH_TOOL_NAME:
        return [(name, args)]
    listed = args.get("calls")
    calls: list[tuple[str, dict[str, Any]]] = []
    for entry in listed[: toolkit.MAX_BATCH_CALLS] if isinstance(listed, list) else []:
        if isinstance(entry, dict):
            entry_args = entry.get("args")
            calls.append((str(entry.get("tool", "")), entry_args if isinstance(entry_args, dict) else {}))
    return calls


class _Workflow:
    """The nodes and routes of the graph, bound to the dependencies of one analysis run."""

    def __init__(self, deps: RunDeps) -> None:
        self._deps = deps

    # ------------------------------------------------------------------ nodes
    def plan(self, _state: AgentState) -> dict[str, Any]:
        """Ask the model for its steps and tools, and open the transcript for the agent."""
        deps = self._deps
        deps.emit("status", "Planning the analysis", None)
        dataset = prompts.dataset_brief(deps.dataset_name, deps.profile)
        conversation = prompts.conversation_brief(deps.history)
        question = f"Question: {deps.question}"
        catalog = "Available tools:\n" + toolkit.catalog_text()
        request: list[BaseMessage] = [
            SystemMessage(prompts.PLANNER_SYSTEM),
            HumanMessage(_join(dataset, conversation, catalog, question)),
        ]
        try:
            plan = deps.gateway.structured(request, Plan, max_tokens=PLAN_MAX_TOKENS, control=deps.control)
        except LLMError:
            # Planning is an optimisation, not a requirement: fall back to the default toolset.
            logger.warning("planning failed; continuing with default tools")
            plan = Plan(objective=deps.question, steps=[], tools=list(toolkit.DEFAULT_TOOLS))
        plan.steps = [step.strip() for step in plan.steps if step.strip()][:6]
        plan.tools = _bound_tools(plan)
        deps.emit("plan", "Analysis plan ready", {"objective": plan.objective, "steps": plan.steps})

        steps = "\n".join(f"{index}. {step}" for index, step in enumerate(plan.steps, 1)) or "(no explicit steps)"
        opening = [
            SystemMessage(prompts.AGENT_SYSTEM),
            HumanMessage(_join(dataset, conversation, f"Plan:\n{steps}", question)),
        ]
        return {"plan": plan, "messages": opening, "rounds": 0, "verify_attempts": 0, "grounding_attempts": 0}

    def agent(self, state: AgentState) -> dict[str, Any]:
        """Call the model with the transcript so far; it either requests tools or says it is done."""
        deps = self._deps
        if not self._can_compute_more(state):
            # Stop the loop without spending a model call the limits no longer allow.
            return {"messages": [AIMessage("DONE")]}
        tools = toolkit.tool_schemas(_bound_tools(state.get("plan")))
        messages = self._fit_to_budget(list(state["messages"]), tools)
        response = deps.gateway.chat(messages, tools=tools, max_tokens=AGENT_MAX_TOKENS, control=deps.control)
        return {"messages": [response]}

    def tools(self, state: AgentState) -> dict[str, Any]:
        """Execute the requested tool calls and record each result in the evidence ledger."""
        replies: list[ToolMessage] = []
        for tool_call in getattr(state["messages"][-1], "tool_calls", []):
            produced = [self._run_tool(name, args) for name, args in _requested_calls(tool_call)]
            shown = "\n".join(evidence.render() for evidence in produced)
            replies.append(
                ToolMessage(
                    content=shown or "ERROR: run_batch needs a non-empty 'calls' list.",
                    tool_call_id=tool_call["id"],
                    additional_kwargs={"evidence_ids": [evidence.id for evidence in produced]},
                )
            )
        return {"messages": replies, "rounds": state.get("rounds", 0) + 1}

    def verify(self, state: AgentState) -> dict[str, Any]:
        """Check that the evidence can support a report before one is written."""
        deps = self._deps
        deps.emit("status", "Checking the evidence", None)
        gap = evidence_gaps(deps.ledger)
        attempts = state.get("verify_attempts", 0)
        if gap is None:
            return {"verify_attempts": attempts}
        if attempts >= MAX_VERIFY_ATTEMPTS or not self._can_compute_more(state):
            raise AnalysisFailed(
                "The analysis could not compute results for this question with the available columns. "
                "Try rephrasing it or naming the columns to use."
            )
        deps.emit("verification", "More evidence needed; continuing the analysis", None)
        return {"verify_attempts": attempts + 1, "messages": [HumanMessage(f"Verification: {gap}")]}

    def report(self, state: AgentState) -> dict[str, Any]:
        """Write the structured report draft from the evidence ledger."""
        deps = self._deps
        feedback = state.get("report_feedback", "")
        deps.emit("status", "Correcting the report" if feedback else "Writing the report", None)
        plan = state.get("plan")
        charts = [item.id for item in deps.ledger.successful if item.result and item.result.chart]
        context = _join(
            prompts.dataset_brief(deps.dataset_name, deps.profile, max_columns=25),
            prompts.conversation_brief(deps.history, max_turns=2),
            f"Question: {deps.question}",
            "Plan followed:\n" + "\n".join(f"- {step}" for step in (plan.steps if plan else [])),
            f"Evidence ids that have a chart: {', '.join(charts) or 'none'}",
            feedback,
        )
        evidence_budget = (
            deps.limits.request_token_budget
            - REPORT_MAX_TOKENS
            - REPORT_SCHEMA_TOKENS
            - estimate_tokens(prompts.REPORT_SYSTEM)
            - estimate_tokens(context)
            - 150
        )
        evidence = deps.ledger.render(max(evidence_budget, 400))
        messages = [SystemMessage(prompts.REPORT_SYSTEM), HumanMessage(f"{context}\n\nEvidence:\n{evidence}")]
        draft = deps.gateway.structured(messages, ReportDraft, max_tokens=REPORT_MAX_TOKENS, control=deps.control)
        return {"draft": draft}

    def ground(self, state: AgentState) -> dict[str, Any]:
        """Verify every number in the draft against computed results."""
        deps = self._deps
        deps.emit("status", "Verifying figures against computed results", None)
        draft = strip_inline_references(check_evidence_references(state["draft"], deps.ledger))
        result = check_grounding(draft, deps.ledger, deps.profile, deps.question)
        attempts = state.get("grounding_attempts", 0)
        update: dict[str, Any] = {
            "draft": draft,
            "unverified_numbers": result.unverified,
            "numbers_checked": result.checked,
            "report_feedback": "",
        }
        if not result.unverified:
            deps.emit("verification", f"All {result.checked} figures traced to computed results", None)
            return update
        unverified = f"{len(result.unverified)} figure(s)"
        if attempts >= MAX_GROUNDING_ATTEMPTS or deps.control.remaining() <= MIN_SECONDS_FOR_CORRECTION:
            deps.emit("verification", f"{unverified} remain unverified and are flagged", None)
            return update
        deps.emit("verification", f"{unverified} could not be traced to a computation; correcting", None)
        update["grounding_attempts"] = attempts + 1
        update["report_feedback"] = (
            "Your previous draft stated these numbers, which do not appear in the evidence: "
            + ", ".join(result.unverified[:20])
            + ". Rewrite the report using only values present in the evidence; remove any figure "
            "you cannot copy from it."
        )
        return update

    # ------------------------------------------------------------------ routes
    def after_agent(self, state: AgentState) -> Literal["tools", "verify"]:
        """Go to the tools when the last assistant message requests them, otherwise move on."""
        return "tools" if getattr(state["messages"][-1], "tool_calls", None) else "verify"

    def after_verify(self, state: AgentState) -> Literal["agent", "report"]:
        return "agent" if isinstance(state["messages"][-1], HumanMessage) else "report"

    def after_ground(self, state: AgentState) -> Literal["report", "__end__"]:
        return "report" if state.get("report_feedback") else "__end__"

    # ------------------------------------------------------------------ helpers
    def _can_compute_more(self, state: AgentState) -> bool:
        limits = self._deps.limits
        return state.get("rounds", 0) < limits.max_agent_rounds and self._deps.tool_calls < limits.max_tool_calls

    def _fit_to_budget(self, messages: list[BaseMessage], tools: list[dict[str, Any]]) -> list[BaseMessage]:
        """Shrink older tool results until the request fits the provider's per-request token limit.

        Tool messages remember which evidence they showed, so they can be re-rendered with fewer
        table rows instead of being dropped; the full results stay in the ledger for the report.
        """
        budget = self._deps.limits.request_token_budget - AGENT_MAX_TOKENS
        by_id = {item.id: item for item in self._deps.ledger.items}
        for max_rows in (12, 6, 3, 0):
            fitted: list[BaseMessage] = []
            for message in messages:
                if isinstance(message, ToolMessage) and (shown := message.additional_kwargs.get("evidence_ids")):
                    text = "\n".join(by_id[ref].render(max_rows) for ref in shown if ref in by_id)
                    fitted.append(ToolMessage(content=text, tool_call_id=message.tool_call_id))
                else:
                    fitted.append(message)
            if estimate_message_tokens(fitted, tools) <= budget:
                return fitted
        return fitted

    def _run_tool(self, name: str, raw_args: dict[str, Any]) -> Evidence:
        """Run one computation and add what came of it to the ledger, an error included."""
        ledger = self._deps.ledger
        evidence = self._compute(ledger.next_id(), name, raw_args)
        ledger.add(evidence)
        if not evidence.ok:
            logger.info("tool call rejected: %s: %s", name, (evidence.error or "")[:300])
        return evidence

    def _compute(self, evidence_id: str, name: str, raw_args: dict[str, Any]) -> Evidence:
        deps = self._deps

        def failed(error: str, label: str = name, arguments: dict[str, Any] = raw_args) -> Evidence:
            return Evidence(id=evidence_id, tool=name, label=label, arguments=arguments, ok=False, error=error)

        deps.control.check()
        if deps.tool_calls >= deps.limits.max_tool_calls:
            return failed("Tool-call limit reached for this analysis. Finish with the results you have.")
        deps.tool_calls += 1
        try:
            call = resolve_names(toolkit.parse_call(name, raw_args), deps.frame)
        except ToolInputError as exc:
            return failed(str(exc))
        arguments = call.args.model_dump(exclude_none=True, exclude_defaults=True)
        if duplicate := deps.ledger.find_duplicate(name, arguments):
            return failed(f"This exact call was already made; see result {duplicate.id}.", call.label, arguments)

        progress = {"tool": name, "evidence_id": evidence_id}
        deps.emit("tool", call.label, {**progress, "state": "running"})
        try:
            result = toolkit.execute(call, deps.frame)
        except ToolInputError as exc:
            error = str(exc)
        except Exception:
            # A defect in a tool must not take the run down or leak internals to the model.
            logger.exception("tool raised unexpectedly", extra={"tool": name})
            error = "This tool failed on this data. Try a different approach."
        else:
            deps.emit("tool", call.label, {**progress, "state": "done"})
            return Evidence(id=evidence_id, tool=name, label=call.label, arguments=arguments, ok=True, result=result)
        # Close the progress step the user saw start; the model usually retries with new arguments.
        deps.emit("tool", call.label, {**progress, "state": "failed"})
        return failed(error, call.label, arguments)


def build_graph(deps: RunDeps) -> Any:
    """Compile the workflow for one analysis run."""
    workflow = _Workflow(deps)
    # Typed as Any: LangGraph's add_node overloads do not accept nodes over a partial TypedDict.
    graph: Any = StateGraph(AgentState)
    graph.add_node("plan", workflow.plan)
    graph.add_node("agent", workflow.agent)
    graph.add_node("tools", workflow.tools)
    graph.add_node("verify", workflow.verify)
    graph.add_node("report", workflow.report)
    graph.add_node("ground", workflow.ground)

    graph.add_edge(START, "plan")
    graph.add_edge("plan", "agent")
    graph.add_conditional_edges("agent", workflow.after_agent, {"tools": "tools", "verify": "verify"})
    graph.add_edge("tools", "agent")  # the ReAct loop
    graph.add_conditional_edges("verify", workflow.after_verify, {"agent": "agent", "report": "report"})
    graph.add_edge("report", "ground")
    graph.add_conditional_edges("ground", workflow.after_ground, {"report": "report", END: END})
    return graph.compile()


def recursion_limit(max_agent_rounds: int) -> int:
    """Upper bound on graph steps: plan + 2 per round + verify/report/ground with one retry each."""
    return 2 * (max_agent_rounds + MAX_VERIFY_ATTEMPTS + 1) + 10
