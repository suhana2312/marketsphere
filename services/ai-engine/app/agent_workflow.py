from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, Field

from .tools_mcp import McpToolRegistry


class AgentState(BaseModel):
    run_id: str
    workflow_name: str = "return_refund_resolution"
    order_id: str
    requested_refund_cents: int = Field(gt=0)
    reason: str
    initiator_role: str
    idempotency_key: str
    current_node: Literal[
        "intake",
        "lookup_order",
        "policy_check",
        "awaiting_human_approval",
        "execute_refund",
        "completed",
        "escalated",
        "failed",
    ] = "intake"
    iteration_count: int = 0
    max_iterations: int = 6
    order_snapshot: dict[str, Any] | None = None
    requires_approval: bool = False
    approved_by: str | None = None
    decision_note: str | None = None
    outcome: dict[str, Any] | None = None
    checkpoints: list[dict[str, Any]] = Field(default_factory=list)


class StatefulAgentEngine:
    """
    Bounded LangGraph-style stateful agentic workflow (Assessment 07 AI).
    Explicit states:
      intake -> lookup_order -> policy_check
        -> (refund > threshold) awaiting_human_approval -> (approve) execute_refund -> completed
                                                       -> (reject)  escalated
        -> (refund <= threshold & valid) execute_refund -> completed
        -> (missing order / over-limit) escalated
    Checkpoints every node transition; enforces idempotency so retries never duplicate refunds.
    """

    def __init__(self, tool_registry: McpToolRegistry, approval_threshold_cents: int = 5000):
        self.tools = tool_registry
        self.approval_threshold_cents = approval_threshold_cents
        self.runs: dict[str, AgentState] = {}
        self.runs_by_idem: dict[str, str] = {}

    def _checkpoint(self, state: AgentState) -> None:
        state.iteration_count += 1
        state.checkpoints.append(
            {
                "step": state.iteration_count,
                "node": state.current_node,
                "ts": datetime.now(timezone.utc).isoformat(),
            }
        )

    def start_refund_workflow(
        self,
        order_id: str,
        requested_refund_cents: int,
        reason: str,
        initiator_role: str,
        idempotency_key: str,
        correlation_id: str,
    ) -> dict[str, Any]:
        # Idempotency guard: duplicate triggers return existing run without duplicating side effects
        if idempotency_key in self.runs_by_idem:
            existing = self.runs[self.runs_by_idem[idempotency_key]]
            return {"deduplicated": True, **existing.model_dump()}

        run_id = str(uuid.uuid4())
        state = AgentState(
            run_id=run_id,
            order_id=order_id.upper(),
            requested_refund_cents=requested_refund_cents,
            reason=reason,
            initiator_role=initiator_role,
            idempotency_key=idempotency_key,
        )
        self.runs[run_id] = state
        self.runs_by_idem[idempotency_key] = run_id
        self._checkpoint(state)

        # Node: lookup_order
        state.current_node = "lookup_order"
        self._checkpoint(state)
        lookup = self.tools.call_tool(
            "lookup_order_status",
            {"order_id": state.order_id},
            actor_role=initiator_role,
            correlation_id=correlation_id,
        )
        if not lookup.get("ok") or not lookup.get("result", {}).get("found"):
            state.current_node = "escalated"
            state.outcome = {"reason": "Order not found or inaccessible; escalated to human support."}
            self._checkpoint(state)
            return {"deduplicated": False, **state.model_dump()}

        state.order_snapshot = lookup["result"]

        # Node: policy_check (bounded iteration check)
        if state.iteration_count >= state.max_iterations:
            state.current_node = "failed"
            state.outcome = {"reason": "Bounded iteration limit reached."}
            return {"deduplicated": False, **state.model_dump()}

        state.current_node = "policy_check"
        self._checkpoint(state)
        refundable = int(state.order_snapshot.get("refundable_cents", 0))
        if state.requested_refund_cents > refundable:
            state.current_node = "escalated"
            state.outcome = {
                "reason": (
                    f"Requested refund (${state.requested_refund_cents/100:.2f}) exceeds "
                    f"refundable balance (${refundable/100:.2f})."
                )
            }
            self._checkpoint(state)
            return {"deduplicated": False, **state.model_dump()}

        # Consequential action gate: HITL approval required above threshold
        if state.requested_refund_cents >= self.approval_threshold_cents:
            state.requires_approval = True
            state.current_node = "awaiting_human_approval"
            state.outcome = {
                "proposed_action": "propose_refund_action",
                "amount_cents": state.requested_refund_cents,
                "message": "Paused for human support/admin approval before executing write tool.",
            }
            self._checkpoint(state)
            return {"deduplicated": False, **state.model_dump()}

        # Auto-execute low-value refund with idempotency key
        return self._execute_refund_node(state, approver="auto_policy_under_threshold", correlation_id=correlation_id)

    def approve_or_reject(
        self,
        run_id: str,
        approved: bool,
        approver_id: str,
        approver_role: str,
        note: str,
        correlation_id: str,
    ) -> dict[str, Any]:
        state = self.runs.get(run_id)
        if not state:
            raise KeyError("Agent run not found")
        if approver_role not in ("support_agent", "admin"):
            raise PermissionError("Only support_agent or admin can approve refund agent actions")
        if state.current_node != "awaiting_human_approval":
            return {"deduplicated": True, **state.model_dump()}

        state.approved_by = approver_id
        state.decision_note = note
        if not approved:
            state.current_node = "escalated"
            state.outcome = {"reason": f"Rejected by {approver_id}: {note}"}
            self._checkpoint(state)
            return {"deduplicated": False, **state.model_dump()}

        return self._execute_refund_node(state, approver=approver_id, correlation_id=correlation_id)

    def _execute_refund_node(
        self,
        state: AgentState,
        approver: str,
        correlation_id: str,
    ) -> dict[str, Any]:
        state.current_node = "execute_refund"
        self._checkpoint(state)
        exec_res = self.tools.call_tool(
            "propose_refund_action",
            {
                "order_id": state.order_id,
                "amount_cents": state.requested_refund_cents,
                "reason": state.reason,
            },
            actor_role="admin",  # executed under verified approval policy
            correlation_id=correlation_id,
            idempotency_key=f"agent-refund-{state.idempotency_key}",
            approved=True,
        )
        if not exec_res.get("ok"):
            state.current_node = "failed"
            state.outcome = exec_res
        else:
            state.current_node = "completed"
            state.outcome = {"approved_by": approver, **exec_res["result"]}
        self._checkpoint(state)
        return {"deduplicated": False, **state.model_dump()}
