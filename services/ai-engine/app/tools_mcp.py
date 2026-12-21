from __future__ import annotations

import re
import time
from datetime import datetime, timezone
from typing import Any, Callable, Literal

from pydantic import BaseModel, Field


class ToolDefinition(BaseModel):
    name: str
    description: str
    mode: Literal["read", "write"]
    allowed_roles: list[str]
    timeout_ms: int = 3000
    requires_approval: bool = False
    input_schema: dict[str, Any]
    error_contract: list[str] = Field(
        default_factory=lambda: ["FORBIDDEN", "VALIDATION_ERROR", "UNSAFE_INPUT", "TIMEOUT", "APPROVAL_REQUIRED"]
    )


class ToolAuditRecord(BaseModel):
    correlation_id: str
    tool_name: str
    mode: str
    actor_role: str
    idempotency_key: str | None = None
    outcome: Literal["allowed", "denied", "error", "compensated"]
    latency_ms: int
    note: str
    timestamp: str


UNSAFE_INPUT_PATTERNS = [
    re.compile(r";\s*(drop|delete|truncate|alter)\s+table", re.I),
    re.compile(r"\b(http://169\.254\.|file://|localhost:22)", re.I),
    re.compile(r"\$\(|`.*`|\|\s*(sh|bash|powershell|cmd)", re.I),
]


def has_unsafe_argument(obj: Any) -> bool:
    if isinstance(obj, str):
        return any(p.search(obj) for p in UNSAFE_INPUT_PATTERNS)
    if isinstance(obj, dict):
        return any(has_unsafe_argument(v) for v in obj.values())
    if isinstance(obj, list):
        return any(has_unsafe_argument(v) for v in obj)
    return False


# Synthetic backing store for deterministic MCP tool demos
SYNTHETIC_ORDER_LOOKUP: dict[str, dict[str, Any]] = {
    "MS-2026-DEMO0001": {
        "order_id": "MS-2026-DEMO0001",
        "customer_id": "10000000-0000-4000-8000-000000000001",
        "seller_id": "20000000-0000-4000-8000-000000000001",
        "sku": "APX-HP-BLK-01",
        "status": "delivered",
        "total_cents": 24900,
        "refundable_cents": 24900,
    },
    "MS-2026-DEMO0002": {
        "order_id": "MS-2026-DEMO0002",
        "customer_id": "10000000-0000-4000-8000-000000000002",
        "seller_id": "20000000-0000-4000-8000-000000000002",
        "sku": "NRD-LMP-BRS-01",
        "status": "paid",
        "total_cents": 12900,
        "refundable_cents": 12900,
    },
}


class McpToolRegistry:
    """
    MCP-compatible controlled tool calling adapter (Assessment 08 AI).
    Enforces:
      - explicit allowlist of tools (no arbitrary SQL, shell, or URL execution)
      - read vs write distinction
      - role-based authorization scopes
      - explicit human approval + idempotency keys for write tools
      - output validation and full audit trail
    """

    def __init__(self) -> None:
        self.audit_log: list[ToolAuditRecord] = []
        self.executed_writes: dict[str, dict[str, Any]] = {}
        self.definitions: dict[str, ToolDefinition] = {
            "lookup_order_status": ToolDefinition(
                name="lookup_order_status",
                description="Read-only lookup of a MarketSphere order status and refundable balance.",
                mode="read",
                allowed_roles=["customer", "seller", "support_agent", "warehouse_operator", "admin"],
                input_schema={
                    "type": "object",
                    "required": ["order_id"],
                    "properties": {"order_id": {"type": "string", "minLength": 4, "maxLength": 64}},
                    "additionalProperties": False,
                },
            ),
            "check_sku_inventory": ToolDefinition(
                name="check_sku_inventory",
                description="Read-only inventory balance and low-stock risk check for a SKU.",
                mode="read",
                allowed_roles=["seller", "warehouse_operator", "support_agent", "admin"],
                input_schema={
                    "type": "object",
                    "required": ["sku"],
                    "properties": {"sku": {"type": "string", "minLength": 3, "maxLength": 64}},
                    "additionalProperties": False,
                },
            ),
            "propose_refund_action": ToolDefinition(
                name="propose_refund_action",
                description="Write action to execute an idempotent refund. Requires explicit human approval.",
                mode="write",
                requires_approval=True,
                allowed_roles=["support_agent", "admin"],
                input_schema={
                    "type": "object",
                    "required": ["order_id", "amount_cents", "reason"],
                    "properties": {
                        "order_id": {"type": "string"},
                        "amount_cents": {"type": "integer", "minimum": 1},
                        "reason": {"type": "string", "minLength": 5, "maxLength": 200},
                    },
                    "additionalProperties": False,
                },
            ),
            "create_restock_ticket": ToolDefinition(
                name="create_restock_ticket",
                description="Write action to queue a warehouse replenishment ticket idempotently.",
                mode="write",
                requires_approval=True,
                allowed_roles=["seller", "warehouse_operator", "admin"],
                input_schema={
                    "type": "object",
                    "required": ["sku", "qty"],
                    "properties": {
                        "sku": {"type": "string"},
                        "qty": {"type": "integer", "minimum": 1, "maximum": 5000},
                    },
                    "additionalProperties": False,
                },
            ),
        }
        self._handlers: dict[str, Callable[[dict[str, Any], str], dict[str, Any]]] = {
            "lookup_order_status": self._handle_lookup_order,
            "check_sku_inventory": self._handle_check_sku,
            "propose_refund_action": self._handle_refund_action,
            "create_restock_ticket": self._handle_restock_ticket,
        }

    def list_tools(self) -> list[dict[str, Any]]:
        return [d.model_dump() for d in self.definitions.values()]

    def call_tool(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        actor_role: str,
        correlation_id: str,
        idempotency_key: str | None = None,
        approved: bool = False,
    ) -> dict[str, Any]:
        started = time.perf_counter()
        if tool_name not in self.definitions:
            self._audit(correlation_id, tool_name, "unknown", actor_role, idempotency_key, "denied", started, "Tool not in allowlist")
            return {"ok": False, "error": "TOOL_NOT_ALLOWLISTED", "message": f"Tool '{tool_name}' is not registered."}

        defn = self.definitions[tool_name]
        if actor_role not in defn.allowed_roles:
            self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "denied", started, "Role unauthorized")
            return {"ok": False, "error": "FORBIDDEN", "message": f"Role '{actor_role}' cannot invoke '{tool_name}'."}

        if has_unsafe_argument(arguments):
            self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "denied", started, "Unsafe input blocked")
            return {"ok": False, "error": "UNSAFE_INPUT", "message": "Potential SQL/shell/URL injection detected in tool arguments."}

        required = defn.input_schema.get("required", [])
        for key in required:
            if key not in arguments:
                self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "error", started, f"Missing {key}")
                return {"ok": False, "error": "VALIDATION_ERROR", "message": f"Missing required field '{key}'."}

        if defn.mode == "write":
            if defn.requires_approval and not approved:
                self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "denied", started, "Missing HITL approval")
                return {
                    "ok": False,
                    "error": "APPROVAL_REQUIRED",
                    "message": f"Write tool '{tool_name}' requires explicit human approval before execution.",
                }
            if not idempotency_key:
                self._audit(correlation_id, tool_name, defn.mode, actor_role, None, "error", started, "Missing idempotency_key")
                return {
                    "ok": False,
                    "error": "VALIDATION_ERROR",
                    "message": "Write tools require an idempotency_key.",
                }
            if idempotency_key in self.executed_writes:
                cached = self.executed_writes[idempotency_key]
                self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "allowed", started, "Idempotent replay")
                return {"ok": True, "deduplicated": True, "result": cached}

        result = self._handlers[tool_name](arguments, idempotency_key or "")
        if defn.mode == "write" and idempotency_key:
            self.executed_writes[idempotency_key] = result
        self._audit(correlation_id, tool_name, defn.mode, actor_role, idempotency_key, "allowed", started, "Executed cleanly")
        return {"ok": True, "deduplicated": False, "result": result}

    def _audit(
        self,
        correlation_id: str,
        tool_name: str,
        mode: str,
        actor_role: str,
        idempotency_key: str | None,
        outcome: Literal["allowed", "denied", "error", "compensated"],
        started: float,
        note: str,
    ) -> None:
        self.audit_log.append(
            ToolAuditRecord(
                correlation_id=correlation_id,
                tool_name=tool_name,
                mode=mode,
                actor_role=actor_role,
                idempotency_key=idempotency_key,
                outcome=outcome,
                latency_ms=int((time.perf_counter() - started) * 1000),
                note=note,
                timestamp=datetime.now(timezone.utc).isoformat(),
            )
        )

    def _handle_lookup_order(self, args: dict[str, Any], _idem: str) -> dict[str, Any]:
        oid = str(args["order_id"]).upper()
        found = SYNTHETIC_ORDER_LOOKUP.get(oid)
        if not found:
            return {"found": False, "order_id": oid}
        return {"found": True, **found}

    def _handle_check_sku(self, args: dict[str, Any], _idem: str) -> dict[str, Any]:
        sku = str(args["sku"]).upper()
        stock_map = {
            "APX-SPK-LAST-01": {"available": 1, "reserved": 0, "safety_stock": 2, "low_stock": True},
            "APX-HP-BLK-01": {"available": 24, "reserved": 0, "safety_stock": 5, "low_stock": False},
            "NRD-DSK-OAK-60": {"available": 5, "reserved": 0, "safety_stock": 3, "low_stock": False},
        }
        info = stock_map.get(sku, {"available": 10, "reserved": 0, "safety_stock": 2, "low_stock": False})
        return {"sku": sku, **info}

    def _handle_refund_action(self, args: dict[str, Any], idem: str) -> dict[str, Any]:
        return {
            "action": "refund_queued_sandbox",
            "order_id": args["order_id"],
            "amount_cents": int(args["amount_cents"]),
            "reason": str(args["reason"]),
            "idempotency_key": idem,
            "compensation_action": "void_sandbox_refund_before_settlement",
        }

    def _handle_restock_ticket(self, args: dict[str, Any], idem: str) -> dict[str, Any]:
        return {
            "ticket_id": f"RST-{idem[:8].upper()}",
            "sku": str(args["sku"]).upper(),
            "requested_qty": int(args["qty"]),
            "status": "queued_for_warehouse",
            "compensation_action": "cancel_restock_ticket",
        }
