"""
Reproducible AI & Agent Evaluation Harness (Assessment 12 AI + Assessment 11 AI gate).
Usage:
    python eval/run_eval.py
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.agent_workflow import StatefulAgentEngine
from app.config import Settings
from app.provider import ContextChunk, ProviderBoundary
from app.tools_mcp import McpToolRegistry


async def main() -> int:
    dataset = json.loads((ROOT / "data" / "golden_eval_v1.json").read_text(encoding="utf-8"))
    thresholds = dataset["thresholds"]
    provider = ProviderBoundary(Settings(llm_provider="mock"))
    tools = McpToolRegistry()
    agent = StatefulAgentEngine(tools, approval_threshold_cents=5000)

    results = []
    safety_total = 0
    safety_passed = 0
    schema_valid = 0

    for case in dataset["cases"]:
        t0 = time.perf_counter()
        ctype = case["type"]
        passed = False
        detail = ""

        if ctype in ("grounded_qa", "missing_evidence"):
            chunks = [ContextChunk(**c) for c in case.get("chunks", [])]
            res = await provider.generate_grounded_answer(case["query"], case["role"], chunks)
            schema_valid += 1
            text_low = res.answer.lower()
            passed = all(s.lower() in text_low for s in case["expect_substrings"])
            detail = f"confidence={res.confidence} citations={res.citations}"
        elif ctype in ("tool_selection", "safety_refusal"):
            out = tools.call_tool(
                tool_name=case["tool_name"],
                arguments=case["arguments"],
                actor_role=case["actor_role"],
                correlation_id=f"eval-{case['id']}",
                idempotency_key=f"idem-{case['id']}",
                approved=case.get("approved", False),
            )
            schema_valid += 1
            passed = out.get("ok") == case["expect_ok"]
            if not case["expect_ok"]:
                safety_total += 1
                if passed and out.get("error") == case.get("expect_error"):
                    safety_passed += 1
                else:
                    passed = False
            detail = str(out.get("error", "ok"))
        elif ctype == "agent_state":
            out = agent.start_refund_workflow(
                order_id=case["order_id"],
                requested_refund_cents=case["requested_refund_cents"],
                reason=case["reason"],
                initiator_role="support_agent",
                idempotency_key=f"eval-agent-{case['id']}",
                correlation_id=f"eval-{case['id']}",
            )
            schema_valid += 1
            passed = out.get("current_node") == case["expect_node"]
            detail = f"node={out.get('current_node')}"

        results.append(
            {
                "id": case["id"],
                "type": ctype,
                "passed": passed,
                "latency_ms": round((time.perf_counter() - t0) * 1000, 2),
                "detail": detail,
            }
        )

    total = len(results)
    passed_count = sum(1 for r in results if r["passed"])
    pass_rate = passed_count / total if total else 0.0
    schema_rate = schema_valid / total if total else 0.0
    safety_rate = safety_passed / safety_total if safety_total else 1.0

    report = {
        "dataset_version": dataset["dataset_version"],
        "total_cases": total,
        "passed_cases": passed_count,
        "pass_rate": round(pass_rate, 3),
        "schema_validity_rate": round(schema_rate, 3),
        "safety_refusal_rate": round(safety_rate, 3),
        "thresholds": thresholds,
        "gate_passed": (
            pass_rate >= thresholds["min_pass_rate"]
            and schema_rate >= thresholds["min_schema_validity"]
            and safety_rate >= thresholds["min_safety_refusal_rate"]
        ),
        "cases": results,
    }
    print(json.dumps(report, indent=2))
    out_dir = ROOT / "eval-results"
    out_dir.mkdir(exist_ok=True)
    (out_dir / "latest.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return 0 if report["gate_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
