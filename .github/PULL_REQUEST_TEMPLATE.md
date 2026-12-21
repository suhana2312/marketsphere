## Summary
Describe what changed and which Assessment(s) it maps to.

## Checklist
- [ ] Module boundaries respected; no secrets or real PII committed.
- [ ] Server-side validation and authorization enforced.
- [ ] Unit/API/failure-path tests added and passing.
- [ ] Database migrations reviewed (expand/contract + indexes + rollback documented).

## AI / Prompt / Agent Change Review (if applicable)
- [ ] Prompt/tool version bumped with owner and rationale in `prompts/`.
- [ ] Before/after evaluation comparison captured via `python services/ai-engine/eval/run_eval.py`.
- [ ] Safety refusal rate = 100%, schema validity = 100%.
- [ ] Rollback target version documented.
