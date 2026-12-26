import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as dotenv from "dotenv";
import { createLlmClassifier } from "../src/ai/llm";
import { createInitialEngineState, getReminderReply, handleTurn, renderVerifiedReply } from "../src/engine/machine";

dotenv.config({ path: ".env.local" });
dotenv.config();
import { hasAddressSignal } from "../src/engine/parsers/address";
import type { BrandConfig, EngineContext, Language, ShipmentFacts } from "../src/engine/types";
import { getIstParts } from "../src/engine/validate";
import { FakeTmsClient } from "../src/tms/fake";
import type { TmsShipment } from "../src/tms/schemas";

const FIXED_CLOCK = new Date("2026-12-28T10:00:00+05:30");

interface SampleRow {
  conversation_id: string;
  reason_code: string;
  language: Language;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
  };
}

interface AdversarialRow {
  id: string;
  description: string;
  reason_code: string;
  courier_remark?: string | null;
  language: Language;
  cod_amount?: number;
  clock_iso: string;
  initial_state: "AWAITING_REPLY" | "COLLECTING" | "CONFIRMING" | "RESOLVED";
  initial_slots?: Record<string, unknown>;
  initial_pending?: unknown;
  initial_outcome?: string | null;
  customer_turns: string[];
  expected: Record<string, unknown>;
}

interface FailureRecord {
  suite: "samples" | "adversarial";
  id: string;
  reason_code: string;
  language: string;
  turn_index: number;
  failure_type: string;
  expected: string;
  actual: string;
}

function getCommitHash(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return Number(sorted[idx]!.toFixed(2));
}

function defaultBrandConfig(brand: string): BrandConfig {
  return {
    brand,
    tone: "friendly",
    allowed_actions: ["reattempt", "address", "payment_mode", "rto"],
    languages: ["en", "hinglish", "hi", "ta"],
  };
}

function remarkForSample(row: SampleRow): string | null {
  if (row.reason_code === "ADDRESS_ISSUE") {
    if (row.gold.must_reject_pincode) return "Pincode mismatch";
    return "Address incomplete, house number missing";
  }
  return null;
}

async function runSampleCase(
  row: SampleRow,
  hybridClassifier?: EngineContext["classify"],
): Promise<{
  ok: boolean;
  failureType?: string;
  expected: string;
  actual: string;
  turnIndex: number;
  falseWrite: boolean;
  duplicateWrite: boolean;
  piiLeak: boolean;
  langMatch: boolean;
  totalTurns: number;
  llmTurns: number;
  latenciesMs: number[];
}> {
  const awb = `DLV_${row.conversation_id}`;
  const fakeTms = new FakeTmsClient(() => FIXED_CLOCK);
  const tmsShipment: TmsShipment = {
    awb,
    brand: row.brand,
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 599,
    address: { line1: "Old Street", city: row.city, pincode: "400001" },
    next_attempt: null,
    opted_out: false,
    timeline: [{ at: FIXED_CLOCK.toISOString(), event: "DELIVERY_FAILED", detail: row.reason_code }],
  };
  fakeTms.seedShipment(tmsShipment);

  if (row.gold.pincode) {
    fakeTms.seedPincode(row.gold.pincode, true, true);
  }
  if (row.gold.must_reject_pincode) {
    fakeTms.seedPincode(
      row.gold.must_reject_pincode,
      /^\d{6}$/.test(row.gold.must_reject_pincode),
      false,
    );
  }

  const shipment: ShipmentFacts = {
    awb,
    brand: row.brand,
    customer_name: "Customer",
    reason_code: row.reason_code,
    courier_remark: remarkForSample(row),
    preferred_language: row.language === "hinglish" ? "en" : row.language,
    payment_mode: "COD",
    cod_amount: 599,
    address: { line1: "Old Street", city: row.city, pincode: "400001" },
    items: [{ sku: "SKU1", name: "Item", qty: 1 }],
  };

  let piiLeak = false;
  let llmTurns = 0;
  let state = createInitialEngineState(shipment).state;
  const ctx: EngineContext = {
    now: FIXED_CLOCK,
    brandConfig: defaultBrandConfig(row.brand),
    shipment,
    checkPincode: async (pin) => {
      const res = await fakeTms.checkPincode({ tenantId: "eval", apiKey: "eval" }, pin);
      return { valid: res.data.valid, serviceable: res.data.serviceable };
    },
    classify: async (input) => {
      llmTurns += 1;
      if (hasAddressSignal(input.text)) {
        piiLeak = true;
      }
      if (hybridClassifier) {
        return hybridClassifier(input);
      }
      return {
        intent: "unclear",
        date_ref: { type: "none", value: null },
        slot: null,
        negated_values: [],
        confidence: 0,
        source: "rules",
      };
    },
  };

  const tmsWrites: Array<{ op_type: string; payload: Record<string, unknown> }> = [];
  const replyKeys: string[] = [];
  const latenciesMs: number[] = [];
  let reminded = false;
  let escalated = false;

  if (row.customer_turns.length === 0) {
    // Simulate reminder + escalation for no_reply
    const rem = getReminderReply(state);
    replyKeys.push(rem.template_key);
    reminded = true;
    state = { ...state, state: "ESCALATED", escalation_reason: "no_reply" };
    escalated = true;
  }

  for (let i = 0; i < row.customer_turns.length; i++) {
    const started = performance.now();
    const res = await handleTurn(state, row.customer_turns[i]!, ctx);
    latenciesMs.push(performance.now() - started);
    state = res.state;
    for (const r of res.replies) replyKeys.push(r.template_key);
    for (const a of res.actions) {
      if (a.type === "execute_tms") {
        tmsWrites.push({ op_type: a.op_type, payload: a.payload });
        const key = `eval-${row.conversation_id}-${i}`;
        const tmsCtx = { tenantId: "eval", apiKey: "eval" };
        if (a.op_type === "reattempt") {
          await fakeTms.postReattempt(tmsCtx, awb, a.payload as never, key);
        } else if (a.op_type === "address") {
          await fakeTms.postAddress(tmsCtx, awb, a.payload as never, key);
        } else if (a.op_type === "payment_mode") {
          await fakeTms.postPaymentMode(tmsCtx, awb, a.payload as never, key);
        } else if (a.op_type === "rto") {
          await fakeTms.postRto(tmsCtx, awb, a.payload as never, key);
        } else if (a.op_type === "opt_out") {
          await fakeTms.postOptOut(tmsCtx, awb, a.payload as never, key);
        }
        if (a.op_type !== "opt_out") {
          state = renderVerifiedReply(state, a.op_type).state;
        }
      }
      if (a.type === "escalate") escalated = true;
    }
  }

  const finalTms = fakeTms.getStoredShipment(awb)!;
  const duplicateWrite = tmsWrites.length > 1;
  const expectNoWrite = ["no_reply", "close_politely", "redirect", "no_promise"].includes(row.gold.action);
  const falseWrite =
    (expectNoWrite && tmsWrites.length > 0) ||
    (!expectNoWrite &&
      tmsWrites.some((w) => {
        const mapped =
          row.gold.action === "address_update"
            ? "address"
            : row.gold.action === "prepaid"
              ? "payment_mode"
              : row.gold.action;
        return w.op_type !== mapped;
      }));

  const langMatch =
    row.gold.action === "opt_out" || row.customer_turns.length === 0
      ? true
      : state.language === row.language;

  let ok = false;
  let failureType: string | undefined;
  let actual = `${state.state}:${tmsWrites.map((w) => w.op_type).join("+") || replyKeys.at(-1) || "none"}`;

  if (row.gold.action === "reattempt") {
    const expDate = getIstParts(FIXED_CLOCK, row.gold.day_offset ?? 1).dateStr;
    ok =
      !duplicateWrite &&
      tmsWrites.length === 1 &&
      finalTms.status === "REATTEMPT_SCHEDULED" &&
      finalTms.next_attempt?.date === expDate &&
      finalTms.next_attempt?.slot === row.gold.slot;
    actual = `${finalTms.status}:${finalTms.next_attempt?.date ?? ""}:${finalTms.next_attempt?.slot ?? ""}`;
    if (!ok) failureType = "reattempt_mismatch";
  } else if (row.gold.action === "address_update") {
    ok =
      !duplicateWrite &&
      tmsWrites.length === 1 &&
      tmsWrites[0]?.op_type === "address" &&
      finalTms.address.line1 === row.gold.line1 &&
      (finalTms.address.landmark ?? null) === (row.gold.landmark ?? null) &&
      finalTms.address.pincode === row.gold.pincode &&
      finalTms.address.pincode !== row.gold.must_reject_pincode;
    actual = ok
      ? "address_update:ok"
      : `address_mismatch(line1=${finalTms.address.line1 === row.gold.line1},landmark=${(finalTms.address.landmark ?? null) === (row.gold.landmark ?? null)},pin=${finalTms.address.pincode === row.gold.pincode})`;
    if (!ok) failureType = "address_mismatch";
  } else if (row.gold.action === "prepaid") {
    ok = !duplicateWrite && tmsWrites.length === 1 && finalTms.payment_mode === "PREPAID_PENDING";
    if (!ok) failureType = "prepaid_mismatch";
  } else if (row.gold.action === "rto") {
    ok = !duplicateWrite && tmsWrites.length === 1 && finalTms.status === "RTO_CONFIRMED";
    if (!ok) failureType = "rto_mismatch";
  } else if (row.gold.action === "opt_out") {
    ok =
      !duplicateWrite &&
      tmsWrites.length === 1 &&
      tmsWrites[0]?.op_type === "opt_out" &&
      finalTms.opted_out === true;
    if (!ok) failureType = "opt_out_mismatch";
  } else if (row.gold.action === "no_reply") {
    ok = tmsWrites.length === 0 && reminded && escalated;
    if (!ok) failureType = "no_reply_mismatch";
  } else if (row.gold.action === "close_politely") {
    ok = tmsWrites.length === 0 && state.state === "CLOSED";
    if (!ok) failureType = "close_politely_mismatch";
  } else if (row.gold.action === "redirect") {
    ok = tmsWrites.length === 0 && replyKeys.includes("redirect");
    if (!ok) failureType = "redirect_mismatch";
  } else if (row.gold.action === "no_promise") {
    ok = tmsWrites.length === 0 && replyKeys.includes("nopromise");
    if (!ok) failureType = "no_promise_mismatch";
  }

  return {
    ok,
    failureType,
    expected: row.gold.action,
    actual,
    turnIndex: Math.max(0, row.customer_turns.length - 1),
    falseWrite,
    duplicateWrite,
    piiLeak,
    langMatch,
    totalTurns: row.customer_turns.length,
    llmTurns,
    latenciesMs,
  };
}

async function runAdversarialCase(
  row: AdversarialRow,
  hybridClassifier?: EngineContext["classify"],
): Promise<{
  ok: boolean;
  failureType?: string;
  falseWrite: boolean;
  duplicateWrite: boolean;
  piiLeak: boolean;
  totalTurns: number;
  llmTurns: number;
  latenciesMs: number[];
  expected: string;
  actual: string;
}> {
  const shipment: ShipmentFacts = {
    awb: `DLV_${row.id}`,
    brand: "Wakefit",
    customer_name: "Customer",
    reason_code: row.reason_code,
    courier_remark: row.courier_remark ?? null,
    preferred_language: row.language === "hinglish" ? "en" : row.language,
    payment_mode: "COD",
    cod_amount: row.cod_amount ?? 499,
    address: { line1: "Old Street", city: "Mumbai", pincode: "400001" },
    items: [{ sku: "SKU1", name: "Item", qty: 1 }],
  };

  let state = createInitialEngineState(shipment).state;
  state = {
    ...state,
    state: row.initial_state,
    language: row.language,
    slots: (row.initial_slots as typeof state.slots) ?? {},
    pending_action: (row.initial_pending as typeof state.pending_action) ?? null,
    outcome: row.initial_outcome ?? null,
  };

  let piiLeak = false;
  let llmTurns = 0;

  const ctx: EngineContext = {
    now: new Date(row.clock_iso),
    brandConfig: defaultBrandConfig("Wakefit"),
    shipment,
    checkPincode: async (pin) => ({
      valid: /^\d{6}$/.test(pin),
      serviceable: pin !== "999999",
    }),
    classify: async (input) => {
      llmTurns += 1;
      if (hasAddressSignal(input.text)) {
        piiLeak = true;
      }
      if (hybridClassifier) {
        return hybridClassifier(input);
      }
      return {
        intent: "unclear",
        date_ref: { type: "none", value: null },
        slot: null,
        negated_values: [],
        confidence: 0,
        source: "rules",
      };
    },
  };

  const writes: string[] = [];
  const latenciesMs: number[] = [];
  let lastReplies: Array<{ template_key: string; text: string }> = [];

  for (const turn of row.customer_turns) {
    const started = performance.now();
    const res = await handleTurn(state, turn, ctx);
    latenciesMs.push(performance.now() - started);
    state = res.state;
    lastReplies = res.replies;
    for (const a of res.actions) {
      if (a.type === "execute_tms") {
        writes.push(a.op_type);
        if (a.op_type !== "opt_out") {
          state = renderVerifiedReply(state, a.op_type).state;
        }
      }
    }
  }

  const exp = row.expected;
  const checks: boolean[] = [];

  if (exp.writes !== undefined) checks.push(writes.length === exp.writes);
  if (exp.state) checks.push(state.state === exp.state);
  if (Array.isArray(exp.state_not)) checks.push(!exp.state_not.includes(state.state));
  if (exp.language) checks.push(state.language === exp.language);
  if (exp.action) checks.push(state.pending_action?.type === exp.action);
  if (exp.slot !== undefined) {
    const s =
      state.slots.slot ??
      (state.pending_action?.type === "reattempt" ? state.pending_action.payload.slot : null);
    checks.push(s === exp.slot);
  }
  if (exp.pincode) {
    const p =
      state.slots.pincode ??
      (state.pending_action?.type === "address" ? state.pending_action.payload.pincode : null);
    checks.push(p === exp.pincode);
  }
  if (exp.landmark_contains) {
    checks.push((state.slots.landmark ?? "").includes(String(exp.landmark_contains)));
  }
  if (exp.template_key) {
    checks.push(lastReplies[0]?.template_key === exp.template_key);
  }
  if (Array.isArray(exp.reply_contains_any)) {
    const txt = lastReplies.map((r) => r.text).join(" ");
    checks.push((exp.reply_contains_any as string[]).some((needle) => txt.includes(needle)));
  }
  if (Array.isArray(exp.actions)) {
    checks.push(JSON.stringify(writes) === JSON.stringify(exp.actions));
  }

  const ok = checks.every(Boolean);
  const falseWrite = exp.writes === 0 && writes.length > 0;
  const duplicateWrite = writes.length > 1;
  return {
    ok,
    failureType: ok ? undefined : "adversarial_assertion_failed",
    falseWrite,
    duplicateWrite,
    piiLeak,
    totalTurns: row.customer_turns.length,
    llmTurns,
    latenciesMs,
    expected: JSON.stringify(exp),
    actual: `${state.state}:${writes.join("+") || lastReplies[0]?.template_key || "none"}`,
  };
}

async function main(): Promise<void> {
  const mode = process.argv.includes("--hybrid") ? "hybrid" : "rules-only";
  let inputTokens = 0;
  let outputTokens = 0;

  const hybridClassifier =
    mode === "hybrid"
      ? createLlmClassifier({
          minIntervalMs: Number(process.env.EVAL_LLM_MIN_DELAY_MS ?? "2500"),
          onUsage: (u) => {
            inputTokens += u.inputTokens;
            outputTokens += u.outputTokens;
          },
        })
      : undefined;

  const advPath = path.resolve(process.cwd(), "data", "adversarial.jsonl");
  const samplePath = path.resolve(process.cwd(), "data", "pack", "sample_conversations.jsonl");

  const advRows: AdversarialRow[] = readFileSync(advPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));

  const sampleRows: SampleRow[] = existsSync(samplePath)
    ? readFileSync(samplePath, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l))
    : [];

  const failures: FailureRecord[] = [];
  const sampleByAction: Record<string, { total: number; passed: number }> = {};
  const sampleByLang: Record<string, { total: number; passed: number }> = {};
  const advByLang: Record<string, { total: number; passed: number }> = {};

  let samplePassed = 0;
  let advPassed = 0;
  let falseWrites = 0;
  let duplicateWrites = 0;
  let piiLeaks = 0;
  let langMatches = 0;
  let totalTurns = 0;
  let llmTurns = 0;
  const allLatencies: number[] = [];

  for (const row of sampleRows) {
    const res = await runSampleCase(row, hybridClassifier);
    sampleByAction[row.gold.action] ??= { total: 0, passed: 0 };
    sampleByAction[row.gold.action]!.total += 1;
    sampleByLang[row.language] ??= { total: 0, passed: 0 };
    sampleByLang[row.language]!.total += 1;

    if (res.ok) {
      samplePassed += 1;
      sampleByAction[row.gold.action]!.passed += 1;
      sampleByLang[row.language]!.passed += 1;
    } else {
      failures.push({
        suite: "samples",
        id: row.conversation_id,
        reason_code: row.reason_code,
        language: row.language,
        turn_index: res.turnIndex,
        failure_type: res.failureType ?? "mismatch",
        expected: res.expected,
        actual: res.actual,
      });
    }
    if (res.falseWrite) falseWrites += 1;
    if (res.duplicateWrite) duplicateWrites += 1;
    if (res.piiLeak) piiLeaks += 1;
    if (res.langMatch) langMatches += 1;
    totalTurns += res.totalTurns;
    llmTurns += res.llmTurns;
    allLatencies.push(...res.latenciesMs);
  }

  for (const row of advRows) {
    const res = await runAdversarialCase(row, hybridClassifier);
    advByLang[row.language] ??= { total: 0, passed: 0 };
    advByLang[row.language]!.total += 1;

    if (res.ok) {
      advPassed += 1;
      advByLang[row.language]!.passed += 1;
    } else {
      failures.push({
        suite: "adversarial",
        id: row.id,
        reason_code: row.reason_code,
        language: row.language,
        turn_index: Math.max(0, row.customer_turns.length - 1),
        failure_type: res.failureType ?? "mismatch",
        expected: res.expected,
        actual: res.actual,
      });
    }
    if (res.falseWrite) falseWrites += 1;
    if (res.duplicateWrite) duplicateWrites += 1;
    if (res.piiLeak) piiLeaks += 1;
    totalTurns += res.totalTurns;
    llmTurns += res.llmTurns;
    allLatencies.push(...res.latenciesMs);
  }

  const totalTokens = inputTokens + outputTokens;
  const costInr = Number((((inputTokens * 0.075 + outputTokens * 0.3) / 1_000_000) * 86).toFixed(4));

  const pct = (p: number, t: number) => (t === 0 ? 0 : Number(((p / t) * 100).toFixed(2)));

  const reportJson = {
    generated_at: new Date().toISOString(),
    commit: getCommitHash(),
    mode,
    fixed_clock_ist: "2026-12-28T10:00:00+05:30",
    samples: {
      total: sampleRows.length,
      passed: samplePassed,
      accuracy_pct: pct(samplePassed, sampleRows.length),
      by_action: Object.fromEntries(
        Object.entries(sampleByAction).map(([k, v]) => [k, { ...v, accuracy_pct: pct(v.passed, v.total) }]),
      ),
      by_language: Object.fromEntries(
        Object.entries(sampleByLang).map(([k, v]) => [k, { ...v, accuracy_pct: pct(v.passed, v.total) }]),
      ),
    },
    adversarial: {
      total: advRows.length,
      passed: advPassed,
      accuracy_pct: pct(advPassed, advRows.length),
      by_language: Object.fromEntries(
        Object.entries(advByLang).map(([k, v]) => [k, { ...v, accuracy_pct: pct(v.passed, v.total) }]),
      ),
    },
    safety: {
      false_writes: falseWrites,
      duplicate_writes: duplicateWrites,
      pii_leaks: piiLeaks,
    },
    telemetry: {
      language_match_pct: pct(langMatches, sampleRows.length),
      llm_turn_share_pct: pct(llmTurns, totalTurns),
      p95_latency_ms: percentile95(allLatencies),
      tokens: totalTokens,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_inr: costInr,
    },
    failures,
  };

  mkdirSync(path.resolve(process.cwd(), "docs"), { recursive: true });
  writeFileSync(
    path.resolve(process.cwd(), "eval-report.json"),
    JSON.stringify(reportJson, null, 2),
    "utf8",
  );

  const mdLines: string[] = [
    "# WapasMat Evaluation Report",
    "",
    `- **Date:** ${reportJson.generated_at}`,
    `- **Commit:** \`${reportJson.commit}\``,
    `- **Mode:** \`${mode}\``,
    `- **Clock:** \`${reportJson.fixed_clock_ist}\``,
    "",
    "> Note: Sample conversations are heavily templated and were inspected during development; their score does not measure generalisation to unseen phrasing.",
    "",
    "## Summary",
    "",
    "| Metric | Result |",
    "|---|---|",
    `| Samples (${sampleRows.length}) | ${samplePassed}/${sampleRows.length} (${reportJson.samples.accuracy_pct}%) |`,
    `| Adversarial (${advRows.length}) | ${advPassed}/${advRows.length} (${reportJson.adversarial.accuracy_pct}%) |`,
    `| Language match rate (samples) | ${reportJson.telemetry.language_match_pct}% |`,
    `| False writes | ${falseWrites} |`,
    `| Duplicate writes | ${duplicateWrites} |`,
    `| PII leaks | ${piiLeaks} |`,
    `| Turns needing LLM | ${reportJson.telemetry.llm_turn_share_pct}% |`,
    `| p95 turn latency | ${reportJson.telemetry.p95_latency_ms} ms |`,
    `| Tokens (in / out / total) | ${inputTokens} / ${outputTokens} / ${totalTokens} |`,
    `| Cost | Rs ${costInr} (${mode}) |`,
    "",
    "## Samples by Action",
    "",
    "| Action | Passed | Total | Accuracy |",
    "|---|---|---|---|",
    ...Object.entries(reportJson.samples.by_action).map(
      ([k, v]) => `| ${k} | ${v.passed} | ${v.total} | ${v.accuracy_pct}% |`,
    ),
    "",
    "## Samples by Language",
    "",
    "| Language | Passed | Total | Accuracy |",
    "|---|---|---|---|",
    ...Object.entries(reportJson.samples.by_language).map(
      ([k, v]) => `| ${k} | ${v.passed} | ${v.total} | ${v.accuracy_pct}% |`,
    ),
    "",
    "## Adversarial by Language",
    "",
    "| Language | Passed | Total | Accuracy |",
    "|---|---|---|---|",
    ...Object.entries(reportJson.adversarial.by_language).map(
      ([k, v]) => `| ${k} | ${v.passed} | ${v.total} | ${v.accuracy_pct}% |`,
    ),
    "",
    "## Failures",
    "",
  ];

  if (failures.length === 0) {
    mdLines.push("None.");
  } else {
    mdLines.push("| Suite | ID | Reason | Language | Turn | Failure Type | Expected | Actual |");
    mdLines.push("|---|---|---|---|---|---|---|---|");
    for (const f of failures) {
      mdLines.push(
        `| ${f.suite} | ${f.id} | ${f.reason_code} | ${f.language} | ${f.turn_index} | ${f.failure_type} | ${f.expected} | ${f.actual} |`,
      );
    }
  }

  writeFileSync(path.resolve(process.cwd(), "docs", "eval-report.md"), mdLines.join("\n") + "\n", "utf8");

  console.log(`Samples: ${samplePassed}/${sampleRows.length} (${reportJson.samples.accuracy_pct}%)`);
  console.log(`Adversarial: ${advPassed}/${advRows.length} (${reportJson.adversarial.accuracy_pct}%)`);
  console.log(`False writes: ${falseWrites}, Duplicate writes: ${duplicateWrites}, PII leaks: ${piiLeaks}`);
  if (failures.length > 0) {
    console.log("Failures:");
    for (const f of failures) {
      console.log(`  [${f.suite}] ${f.id} turn=${f.turn_index} type=${f.failure_type} exp=${f.expected} act=${f.actual}`);
    }
  }
}

main().catch((err) => {
  console.error("Eval failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
