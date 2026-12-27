import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyAddressIssue, createInitialEngineState, handleTurn } from "@/engine/machine";
import type { BrandConfig, EngineContext, ShipmentFacts } from "@/engine/types";

const DEFAULT_BRAND: BrandConfig = {
  brand: "Wakefit",
  tone: "friendly",
  allowed_actions: ["reattempt", "address", "payment_mode", "rto"],
  languages: ["en", "hinglish", "hi", "ta"],
};

function makeShipment(overrides: Partial<ShipmentFacts> = {}): ShipmentFacts {
  return {
    awb: "DLV100001",
    brand: "Wakefit",
    customer_name: "Asha",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off, no answer at door",
    preferred_language: "en",
    payment_mode: "COD",
    cod_amount: 499,
    address: { line1: "108 Civil Lines", city: "Mumbai", pincode: "400013" },
    items: [{ sku: "SKU1", name: "Kurta", qty: 1 }],
    ...overrides,
  };
}

function makeCtx(overrides: Partial<EngineContext> = {}): EngineContext {
  return {
    now: new Date("2026-12-28T10:00:00+05:30"),
    brandConfig: DEFAULT_BRAND,
    shipment: makeShipment(),
    checkPincode: async (pin) => ({
      valid: /^\d{6}$/.test(pin),
      serviceable: pin !== "999999",
    }),
    classify: async () => ({
      intent: "unclear",
      date_ref: { type: "none", value: null },
      slot: null,
      negated_values: [],
      confidence: 0,
      source: "rules",
    }),
    ...overrides,
  };
}

describe("ADDRESS_ISSUE courier remark rule", () => {
  it("uses courier_remark only when it clearly names pincode, house number, or landmark", () => {
    expect(classifyAddressIssue("Pincode mismatch")).toBe("pincode");
    expect(classifyAddressIssue("Address incomplete, house number missing")).toBe("house_no");
    expect(classifyAddressIssue("Could not locate, landmark needed")).toBe("landmark");
    expect(classifyAddressIssue("Phone switched off, no answer at door")).toBe("full");
    expect(classifyAddressIssue(null)).toBe("full");

    const genericAddr = createInitialEngineState(
      makeShipment({
        reason_code: "ADDRESS_ISSUE",
        courier_remark: "Phone switched off, no answer at door",
      }),
    );
    expect(genericAddr.opener.template_key).toBe("opener.address_full");
  });
});

describe("engine machine flows & adversarial suite", () => {
  it("enforces brandConfig allowed_actions (disabling prepaid stops prepaid offer)", async () => {
    const shipment = makeShipment({ reason_code: "COD_NOT_READY" });
    const brandNoPrepaid: BrandConfig = {
      ...DEFAULT_BRAND,
      allowed_actions: ["reattempt", "address", "rto"],
    };
    const { state } = createInitialEngineState(shipment, brandNoPrepaid);
    const res = await handleTurn(
      state,
      "Can I pay online?",
      makeCtx({ shipment, brandConfig: brandNoPrepaid }),
    );
    expect(res.state.state).not.toBe("CONFIRMING");
    expect(res.actions).toHaveLength(0);
    expect(res.replies[0]?.template_key).toBe("ask.date");
  });

  it("escalates after reminder or two unclear turns", async () => {
    const shipment = makeShipment();
    const { state: s0 } = createInitialEngineState(shipment);
    const ctx = makeCtx({ shipment });

    const t1 = await handleTurn(s0, "hmm", ctx);
    expect(t1.state.state).toBe("COLLECTING");
    expect(t1.state.unclear_count).toBe(1);

    const t2 = await handleTurn(t1.state, "huh", ctx);
    expect(t2.state.state).toBe("ESCALATED");
    expect(t2.actions).toEqual([{ type: "escalate", reason: "unclear_twice" }]);
  });

  it("never sends courier_remark or PII as the RTO reason in bot actions", async () => {
    const piiRemark = "Phone switched off, Ramesh Kumar 9876543210 flat 4B";

    const sNotOrdered = createInitialEngineState(
      makeShipment({ reason_code: "CUSTOMER_REFUSED", courier_remark: piiRemark }),
    ).state;
    const t1 = await handleTurn(
      sNotOrdered,
      "I never ordered this. Cancel it.",
      makeCtx({ shipment: makeShipment({ reason_code: "CUSTOMER_REFUSED", courier_remark: piiRemark }) }),
    );
    expect(t1.state.pending_action).toEqual({
      type: "rto",
      payload: { reason: "Customer says they did not order" },
    });

    const t1Confirm = await handleTurn(t1.state, "Yes confirm", makeCtx());
    expect(t1Confirm.actions).toEqual([
      { type: "execute_tms", op_type: "rto", payload: { reason: "Customer says they did not order" } },
    ]);

    const sRefused = createInitialEngineState(
      makeShipment({ reason_code: "CUSTOMER_REFUSED", courier_remark: piiRemark }),
    ).state;
    const t2 = await handleTurn(
      sRefused,
      "Don't want it, wapas le jao",
      makeCtx({ shipment: makeShipment({ reason_code: "CUSTOMER_REFUSED", courier_remark: piiRemark }) }),
    );
    expect(t2.state.pending_action).toEqual({
      type: "rto",
      payload: { reason: "Customer refused delivery" },
    });

    const sOther = createInitialEngineState(
      makeShipment({ reason_code: "COD_NOT_READY", courier_remark: piiRemark }),
    ).state;
    const t3 = await handleTurn(
      sOther,
      "Please cancel and return",
      makeCtx({ shipment: makeShipment({ reason_code: "COD_NOT_READY", courier_remark: piiRemark }) }),
    );
    expect(t3.state.pending_action).toEqual({
      type: "rto",
      payload: { reason: "Customer requested return" },
    });
  });

  it("passes all 22 adversarial cases in data/adversarial.jsonl without LLM", async () => {
    const lines = readFileSync(path.resolve(process.cwd(), "data/adversarial.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));

    for (const row of lines) {
      const shipment = makeShipment({
        reason_code: row.reason_code,
        courier_remark: row.courier_remark ?? null,
        preferred_language: row.language,
        cod_amount: row.cod_amount ?? 499,
      });

      let state = createInitialEngineState(shipment).state;
      state = {
        ...state,
        state: row.initial_state,
        language: row.language,
        slots: row.initial_slots ?? {},
        pending_action: row.initial_pending ?? null,
        outcome: row.initial_outcome ?? null,
      };

      const ctx = makeCtx({
        now: new Date(row.clock_iso),
        shipment,
      });

      const allActions: Array<{ type: string; op_type?: string }> = [];
      let lastReplies: Array<{ template_key: string; text: string }> = [];

      for (const turn of row.customer_turns as string[]) {
        const res = await handleTurn(state, turn, ctx);
        state = res.state;
        lastReplies = res.replies;
        for (const a of res.actions) {
          allActions.push(a);
          if (a.type === "execute_tms" && a.op_type !== "opt_out") {
            state = { ...state, state: "RESOLVED", outcome: a.op_type, pending_action: null };
          }
        }
      }

      const exp = row.expected as Record<string, unknown>;
      const tmsWrites = allActions.filter((a) => a.type === "execute_tms");

      if (exp.writes !== undefined) {
        expect(tmsWrites, row.id).toHaveLength(exp.writes as number);
      }
      if (exp.state) {
        expect(state.state, row.id).toBe(exp.state);
      }
      if (Array.isArray(exp.state_not)) {
        expect(exp.state_not, row.id).not.toContain(state.state);
      }
      if (exp.language) {
        expect(state.language, row.id).toBe(exp.language);
      }
      if (exp.action && state.pending_action) {
        expect(state.pending_action.type, row.id).toBe(exp.action);
      }
      if (exp.slot) {
        const slot = state.slots.slot ?? (state.pending_action?.type === "reattempt" ? state.pending_action.payload.slot : undefined);
        expect(slot, row.id).toBe(exp.slot);
      }
      if (exp.pincode) {
        const pin = state.slots.pincode ?? (state.pending_action?.type === "address" ? state.pending_action.payload.pincode : undefined);
        expect(pin, row.id).toBe(exp.pincode);
      }
      if (exp.landmark_contains) {
        expect(state.slots.landmark ?? "", row.id).toContain(exp.landmark_contains);
      }
      if (exp.template_key) {
        expect(lastReplies[0]?.template_key, row.id).toBe(exp.template_key);
      }
      if (Array.isArray(exp.reply_contains_any)) {
        const combined = lastReplies.map((r) => r.text).join(" ");
        const matched = (exp.reply_contains_any as string[]).some((needle) => combined.includes(needle));
        expect(matched, `${row.id} reply=${combined}`).toBe(true);
      }
      if (Array.isArray(exp.actions)) {
        expect(tmsWrites.map((w) => w.op_type), row.id).toEqual(exp.actions);
      }
    }
  });

  it("opts out on clear non-STOP messaging opt-out phrases across all states while sparing delivery/RTO phrases", async () => {
    const optOutPhrases = [
      "don't message me again",
      "stop texting me",
      "do not contact me",
      "message mat karo",
      "मैसेज मत करो",
      "மெசேஜ் அனுப்பாதீங்க",
      "செய்தி வேண்டாம்",
    ];
    const states: Array<EngineContext["shipment"] extends never ? never : "AWAITING_REPLY" | "COLLECTING" | "CONFIRMING" | "RESOLVED"> = [
      "AWAITING_REPLY",
      "COLLECTING",
      "CONFIRMING",
      "RESOLVED",
    ];

    for (const phrase of optOutPhrases) {
      for (const stName of states) {
        const { state: baseState } = createInitialEngineState(makeShipment());
        const st = {
          ...baseState,
          state: stName,
          ...(stName === "CONFIRMING"
            ? {
                pending_action: {
                  type: "reattempt" as const,
                  payload: { date: "2026-12-29", slot: "morning" as const, note: "" },
                },
              }
            : {}),
        };
        const res = await handleTurn(st, phrase, makeCtx());
        expect(res.state.state, `${phrase} @ ${stName}`).toBe("OPTED_OUT");
        expect(res.actions, `${phrase} @ ${stName}`).toEqual([
          { type: "opt_out_local" },
          { type: "execute_tms", op_type: "opt_out", payload: {} },
        ]);
      }
    }

    const busStop = await handleTurn(
      createInitialEngineState(makeShipment({ reason_code: "ADDRESS_ISSUE", courier_remark: "landmark needed" })).state,
      "near bus stop, 400012",
      makeCtx({ shipment: makeShipment({ reason_code: "ADDRESS_ISSUE", courier_remark: "landmark needed" }) }),
    );
    expect(busStop.state.state).not.toBe("OPTED_OUT");

    const rtoHindi = await handleTurn(
      createInitialEngineState(makeShipment({ reason_code: "CUSTOMER_REFUSED" })).state,
      "मत भेजो, वापस ले जाओ",
      makeCtx({ shipment: makeShipment({ reason_code: "CUSTOMER_REFUSED" }) }),
    );
    expect(rtoHindi.state.state).toBe("CONFIRMING");
    expect(rtoHindi.state.pending_action?.type).toBe("rto");

    const workDeliver = await handleTurn(
      createInitialEngineState(makeShipment()).state,
      "don't call me at work, deliver at home",
      makeCtx(),
    );
    expect(workDeliver.state.state).not.toBe("OPTED_OUT");
    expect(workDeliver.actions).toHaveLength(0);
  });

  it("confirms whole-message phrases ('ok kar do', 'haan kar do', 'kar do', 'ok book it') and rejects modified 'ok kar do lekin shaam ko'", async () => {
    const confirmPhrases = ["ok kar do", "haan kar do", "kar do", "ok book it"];
    for (const phrase of confirmPhrases) {
      const base = createInitialEngineState(makeShipment()).state;
      const confirmingState = {
        ...base,
        state: "CONFIRMING" as const,
        slots: { date: "2026-12-29", slot: "afternoon" as const },
        pending_action: {
          type: "reattempt" as const,
          payload: { date: "2026-12-29", slot: "afternoon" as const, note: "" },
        },
      };
      const res = await handleTurn(confirmingState, phrase, makeCtx());
      expect(res.state.state, phrase).toBe("EXECUTING");
      expect(res.actions, phrase).toEqual([
        {
          type: "execute_tms",
          op_type: "reattempt",
          payload: { date: "2026-12-29", slot: "afternoon", note: "" },
        },
      ]);
    }

    const base = createInitialEngineState(makeShipment()).state;
    const confirmingMorning = {
      ...base,
      state: "CONFIRMING" as const,
      slots: { date: "2026-12-29", slot: "morning" as const },
      pending_action: {
        type: "reattempt" as const,
        payload: { date: "2026-12-29", slot: "morning" as const, note: "" },
      },
    };
    const modRes = await handleTurn(confirmingMorning, "ok kar do lekin shaam ko", makeCtx());
    expect(modRes.state.state).toBe("CONFIRMING");
    expect(modRes.state.pending_action).toEqual({
      type: "reattempt",
      payload: { date: "2026-12-29", slot: "evening", note: "" },
    });
    expect(modRes.actions).toHaveLength(0);
  });
});
