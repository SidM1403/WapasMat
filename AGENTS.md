Read BLUEPRINT.md before any task. It is the specification.
1. Inspect existing files before editing. List the files you will touch, then edit.
2. Do not change stack, schema, API paths or payloads without asking me.
3. Never invent TMS fields or endpoints. Use docs/tms-fixtures/. If missing, stop and ask.
4. src/engine is pure: no database, network or process.env. Inject clock, LLM, pincode lookup.
5. No model-generated text is ever sent to a customer. Templates only.
6. Only src/ai/llm.ts calls the LLM. Only src/tms/client.ts calls the TMS.
   Only src/server/outbound.ts creates outbound messages.
7. Never log message bodies, names, phones, addresses or keys.
8. Never report success before the TMS effect is verified.
9. No mock data in the UI. No button without working behaviour.
10. Write tests with each module; run typecheck, lint and test before saying done. Show the output.
11. Check current official docs for SDK and framework APIs; do not rely on memory.
12. After each task update CHECKLIST.md, docs/ai-usage.md and affected docs.
13. Finish by explaining in 10 lines how the code works and what could break.