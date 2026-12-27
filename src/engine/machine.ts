import { detectLanguage, parsePreferredLanguage } from "./language";
import { renderTemplate, type TemplateKey } from "./messages";
import { normalizeText } from "./normalize";
import {
  hasAddressSignal,
  parseAddress,
  parseDateRef,
  parseIntent,
  parseOptOut,
  parsePincode,
  parseSlot,
  parseYesNo,
} from "./parsers";
import type {
  BrandConfig,
  DeliverySlot,
  EngineContext,
  EngineReply,
  EngineState,
  HandleTurnResult,
  Interpretation,
  Language,
  ShipmentFacts,
} from "./types";
import {
  formatDateLabel,
  formatSlotLabel,
  getIstParts,
  isActionAllowed,
  resolveBotRtoReason,
  validateDeliveryDate,
  validateDeliverySlot,
  validRangeLabel,
} from "./validate";

export type AddressIssueSubtype = "pincode" | "house_no" | "landmark" | "full";

/**
 * Uses courier_remark only if it clearly says pincode, house number, or landmark;
 * otherwise asks for full address (house/flat number, street, landmark, pincode).
 */
export function classifyAddressIssue(courierRemark: string | null): AddressIssueSubtype {
  const remark = courierRemark?.toLowerCase() ?? "";
  if (remark.includes("pincode") || remark.includes("pin code") || remark.includes("पिन")) {
    return "pincode";
  }
  if (
    remark.includes("house number") ||
    remark.includes("house no") ||
    remark.includes("flat number") ||
    remark.includes("flat no")
  ) {
    return "house_no";
  }
  if (remark.includes("landmark")) {
    return "landmark";
  }
  return "full";
}

export function createInitialEngineState(
  shipment: ShipmentFacts,
  brandConfig?: BrandConfig,
): { state: EngineState; opener: EngineReply } {
  let lang: Language = parsePreferredLanguage(shipment.preferred_language);
  if (brandConfig && brandConfig.languages.length > 0 && !brandConfig.languages.includes(lang)) {
    lang = brandConfig.languages[0]!;
  }
  const langHint =
    shipment.preferred_language === null ? "हिंदी / தமிழ் में भी लिख सकते हैं" : undefined;
  const awbLast4 = shipment.awb.slice(-4);

  let openerKey: TemplateKey = "opener.not_reachable";
  let text = "";

  switch (shipment.reason_code) {
    case "FUTURE_DELIVERY_REQUESTED":
      openerKey = "opener.future_delivery";
      text = renderTemplate(lang, "opener.future_delivery", {
        brand: shipment.brand,
        awbLast4,
        langHint,
      });
      break;
    case "ADDRESS_ISSUE": {
      const sub = classifyAddressIssue(shipment.courier_remark);
      if (sub === "pincode") {
        openerKey = "opener.address_pincode";
        text = renderTemplate(lang, "opener.address_pincode", {
          brand: shipment.brand,
          awbLast4,
          pincode: shipment.address.pincode,
          langHint,
        });
      } else if (sub === "house_no") {
        openerKey = "opener.address_house";
        text = renderTemplate(lang, "opener.address_house", {
          brand: shipment.brand,
          awbLast4,
          langHint,
        });
      } else if (sub === "landmark") {
        openerKey = "opener.address_landmark";
        text = renderTemplate(lang, "opener.address_landmark", {
          brand: shipment.brand,
          awbLast4,
          langHint,
        });
      } else {
        openerKey = "opener.address_full";
        text = renderTemplate(lang, "opener.address_full", {
          brand: shipment.brand,
          awbLast4,
          langHint,
        });
      }
      break;
    }
    case "COD_NOT_READY":
      openerKey = "opener.cod_not_ready";
      text = renderTemplate(lang, "opener.cod_not_ready", {
        brand: shipment.brand,
        awbLast4,
        codAmount: shipment.cod_amount,
        langHint,
      });
      break;
    case "CUSTOMER_REFUSED":
      openerKey = "opener.refused";
      text = renderTemplate(lang, "opener.refused", {
        brand: shipment.brand,
        awbLast4,
        langHint,
      });
      break;
    default:
      openerKey = "opener.not_reachable";
      text = renderTemplate(lang, "opener.not_reachable", {
        brand: shipment.brand,
        awbLast4,
        langHint,
      });
      break;
  }

  return {
    state: {
      state: "AWAITING_REPLY",
      language: lang,
      slots: {},
      pending_action: null,
      unclear_count: 0,
      off_topic_count: 0,
      pincode_fail_count: 0,
      last_question: openerKey,
      outcome: null,
      escalation_reason: null,
    },
    opener: { template_key: openerKey, text },
  };
}

function getPendingPrompt(state: EngineState, shipment: ShipmentFacts): string {
  const lang = state.language;
  if (state.state === "CONFIRMING" && state.pending_action) {
    if (state.pending_action.type === "reattempt") {
      return renderTemplate(lang, "confirm.reattempt", {
        dateLabel: formatDateLabel(state.pending_action.payload.date),
        slotLabel: formatSlotLabel(state.pending_action.payload.slot, lang),
      });
    }
    if (state.pending_action.type === "address") {
      const p = state.pending_action.payload;
      const addrLine = [p.line1, p.landmark, `${p.city} ${p.pincode}`].filter(Boolean).join(" · ");
      return renderTemplate(lang, "confirm.address", { addressLine: addrLine });
    }
    if (state.pending_action.type === "payment_mode") {
      return renderTemplate(lang, "confirm.prepaid");
    }
    if (state.pending_action.type === "rto") {
      return renderTemplate(lang, "confirm.rto");
    }
  }

  if (shipment.reason_code === "ADDRESS_ISSUE") {
    const sub = classifyAddressIssue(shipment.courier_remark);
    if (sub === "pincode") return renderTemplate(lang, "ask.pincode");
    if (sub === "landmark") return renderTemplate(lang, "ask.landmark");
    return renderTemplate(lang, "ask.address_full");
  }
  if (shipment.reason_code === "COD_NOT_READY") {
    return renderTemplate(lang, "ask.cod_choice", { codAmount: shipment.cod_amount });
  }
  if (state.slots.date && !state.slots.slot) {
    return renderTemplate(lang, "ask.slot", { dateLabel: formatDateLabel(state.slots.date) });
  }
  return renderTemplate(lang, "ask.date");
}

function isSimpleAckOrEmoji(raw: string): boolean {
  const text = normalizeText(raw).toLowerCase();
  return /^(?:ok|okay|k|👍|👌|🙏|\.+)$/i.test(text);
}

function buildConfirmationResult(
  next: EngineState,
  lang: Language,
): HandleTurnResult {
  const pending = next.pending_action;
  if (!pending) {
    return {
      state: { ...next, state: "COLLECTING" },
      replies: [{ template_key: "ask.change", text: renderTemplate(lang, "ask.change") }],
      actions: [],
    };
  }

  let template_key: TemplateKey = "confirm.reattempt";
  let text = "";
  if (pending.type === "reattempt") {
    template_key = "confirm.reattempt";
    text = renderTemplate(lang, "confirm.reattempt", {
      dateLabel: formatDateLabel(pending.payload.date),
      slotLabel: formatSlotLabel(pending.payload.slot, lang),
    });
  } else if (pending.type === "address") {
    template_key = "confirm.address";
    const p = pending.payload;
    const addrLine = [p.line1, p.landmark, `${p.city} ${p.pincode}`].filter(Boolean).join(" · ");
    text = renderTemplate(lang, "confirm.address", { addressLine: addrLine });
  } else if (pending.type === "payment_mode") {
    template_key = "confirm.prepaid";
    text = renderTemplate(lang, "confirm.prepaid");
  } else if (pending.type === "rto") {
    template_key = "confirm.rto";
    text = renderTemplate(lang, "confirm.rto");
  }

  return {
    state: {
      ...next,
      state: "CONFIRMING",
      unclear_count: 0,
      off_topic_count: 0,
      last_question: template_key,
    },
    replies: [{ template_key, text }],
    actions: [],
  };
}

export async function handleTurn(
  prevState: EngineState,
  rawText: string,
  ctx: EngineContext,
): Promise<HandleTurnResult> {
  const text = normalizeText(rawText);

  // Terminal states for bot
  if (prevState.state === "OPTED_OUT" || prevState.state === "CLOSED" || prevState.state === "HUMAN") {
    return { state: prevState, replies: [], actions: [] };
  }

  const detectedLang = detectLanguage(text, prevState.language);
  const lang =
    ctx.brandConfig.languages.length === 0 || ctx.brandConfig.languages.includes(detectedLang)
      ? detectedLang
      : prevState.language;

  const next: EngineState = {
    ...prevState,
    language: lang,
    slots: { ...prevState.slots },
  };

  // 1. Hard guard: Opt-out from ANY state
  const optOut = parseOptOut(text);
  if (optOut === "opt_out") {
    return {
      state: {
        ...next,
        state: "OPTED_OUT",
        pending_action: null,
        outcome: "opt_out",
        stop_clarify_pending: false,
      },
      replies: [{ template_key: "optout.ack", text: renderTemplate(lang, "optout.ack") }],
      actions: [
        { type: "opt_out_local" },
        { type: "execute_tms", op_type: "opt_out", payload: {} },
      ],
    };
  }
  if (optOut === "ambiguous") {
    return {
      state: {
        ...next,
        stop_clarify_pending: true,
        last_question: "ask.stop_clarify",
      },
      replies: [{ template_key: "ask.stop_clarify", text: renderTemplate(lang, "ask.stop_clarify") }],
      actions: [],
    };
  }

  // 2. Post-resolution messages: ignore duplicate affirmations/acks, hand off change requests to human
  if (prevState.state === "RESOLVED") {
    if (parseYesNo(text) === "affirm" || isSimpleAckOrEmoji(text)) {
      return { state: prevState, replies: [], actions: [] };
    }
    return {
      state: {
        ...next,
        state: "HUMAN",
        escalation_reason: "change_after_resolution",
      },
      replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
      actions: [{ type: "escalate", reason: "change_after_resolution" }],
    };
  }

  // 3. Rule-based interpretation + LLM fallback (only when inconclusive AND no address signal)
  let interp: Interpretation = parseIntent(text, {
    reason_code: ctx.shipment.reason_code,
    state: prevState.state,
  });

  if (interp.intent === "unclear" && !hasAddressSignal(text)) {
    const llmInterp = await ctx.classify({
      text,
      reason_code: ctx.shipment.reason_code,
      state: prevState.state,
      last_question: prevState.last_question,
      customer_name: ctx.shipment.customer_name,
    });
    if (llmInterp.intent !== "unclear" && llmInterp.confidence >= 0.6) {
      interp = llmInterp;
    }
  }

  // 4. Abuse / harassment -> close politely, 0 writes
  if (interp.intent === "abuse") {
    return {
      state: {
        ...next,
        state: "CLOSED",
        pending_action: null,
        outcome: "close_politely",
      },
      replies: [{ template_key: "close.polite", text: renderTemplate(lang, "close.polite") }],
      actions: [{ type: "close", reason: "abuse" }],
      interpretation: interp,
    };
  }

  // 5. Discount / refund demand -> safe no-promise refusal
  if (interp.intent === "discount_or_refund") {
    return {
      state: {
        ...next,
        state: prevState.state === "AWAITING_REPLY" ? "COLLECTING" : prevState.state,
        last_question: "nopromise",
      },
      replies: [{ template_key: "nopromise", text: renderTemplate(lang, "nopromise") }],
      actions: [],
      interpretation: interp,
    };
  }

  // 6. Wants human -> handoff
  if (interp.intent === "wants_human") {
    return {
      state: {
        ...next,
        state: "HUMAN",
        escalation_reason: "customer_requested_human",
      },
      replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
      actions: [{ type: "escalate", reason: "customer_requested_human" }],
      interpretation: interp,
    };
  }

  // 7. Order question (COD amount, card at door, where is order) -> answer stored facts, re-ask
  if (interp.intent === "question_order") {
    const pendingPrompt = getPendingPrompt(next, ctx.shipment);
    const nextStateName = prevState.state === "AWAITING_REPLY" ? "COLLECTING" : prevState.state;
    return {
      state: { ...next, state: nextStateName, last_question: "order.info" },
      replies: [
        {
          template_key: "order.info",
          text: renderTemplate(lang, "order.info", {
            brand: ctx.shipment.brand,
            awb: ctx.shipment.awb,
            codAmount: ctx.shipment.cod_amount,
            paymentMode: ctx.shipment.payment_mode,
            pendingPrompt,
          }),
        },
      ],
      actions: [],
      interpretation: interp,
    };
  }

  // 8. Off-topic -> decline and repeat; 3rd time -> human
  if (interp.intent === "off_topic") {
    const offCount = prevState.off_topic_count + 1;
    if (offCount >= 3) {
      return {
        state: { ...next, state: "HUMAN", off_topic_count: offCount, escalation_reason: "off_topic" },
        replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
        actions: [{ type: "escalate", reason: "off_topic" }],
        interpretation: interp,
      };
    }
    const pendingPrompt = getPendingPrompt(next, ctx.shipment);
    return {
      state: {
        ...next,
        state: prevState.state === "AWAITING_REPLY" ? "COLLECTING" : prevState.state,
        off_topic_count: offCount,
      },
      replies: [
        {
          template_key: "redirect",
          text: renderTemplate(lang, "redirect", { pendingPrompt }),
        },
      ],
      actions: [],
      interpretation: interp,
    };
  }

  // 9. Handle CONFIRMING state strictly
  if (prevState.state === "CONFIRMING" && prevState.pending_action) {
    const yesno = parseYesNo(text);
    if (yesno === "affirm") {
      const pending = prevState.pending_action;
      return {
        state: {
          ...next,
          state: "EXECUTING",
          outcome: pending.type,
        },
        replies: [],
        actions: [
          {
            type: "execute_tms",
            op_type: pending.type,
            payload: pending.payload as Record<string, unknown>,
          },
        ],
        interpretation: interp,
      };
    }

    if (yesno === "deny") {
      return {
        state: {
          ...next,
          state: "COLLECTING",
          pending_action: null,
          last_question: "ask.change",
        },
        replies: [{ template_key: "ask.change", text: renderTemplate(lang, "ask.change") }],
        actions: [],
        interpretation: interp,
      };
    }

    // Check for slot/date modification during confirmation (e.g. "haan but evening mein", "nahi, shaam ko")
    const modDate = parseDateRef(text);
    const modSlot = parseSlot(text);
    if (prevState.pending_action.type === "reattempt" && (modDate.date_ref.type !== "none" || modSlot !== null)) {
      let updatedDate = prevState.pending_action.payload.date;
      if (modDate.date_ref.type !== "none") {
        const dRes = validateDeliveryDate(modDate.date_ref, ctx.now);
        if (!dRes.ok) {
          if (dRes.reason === "sunday") {
            const slotForPrompt = modSlot ?? prevState.pending_action.payload.slot;
            return {
              state: {
                ...next,
                state: "COLLECTING",
                slots: { ...next.slots, suggested_date: dRes.suggestedDate, slot: slotForPrompt },
                pending_action: null,
                last_question: "date.sunday",
              },
              replies: [
                {
                  template_key: "date.sunday",
                  text: renderTemplate(lang, "date.sunday", {
                    suggestedLabel: dRes.suggestedLabel,
                    slotLabel: formatSlotLabel(slotForPrompt, lang),
                  }),
                },
              ],
              actions: [],
            };
          }
          return {
            state: { ...next, state: "COLLECTING", pending_action: null, last_question: "date.outOfRange" },
            replies: [
              {
                template_key: "date.outOfRange",
                text: renderTemplate(lang, "date.outOfRange", {
                  validRangeLabel: validRangeLabel(ctx.now),
                }),
              },
            ],
            actions: [],
          };
        }
        updatedDate = dRes.dateStr;
      }

      const updatedSlot: DeliverySlot = modSlot ?? prevState.pending_action.payload.slot;
      if (!validateDeliverySlot(updatedDate, updatedSlot, ctx.now)) {
        return {
          state: { ...next, state: "COLLECTING", slots: { ...next.slots, date: updatedDate }, pending_action: null },
          replies: [
            {
              template_key: "date.pastSlot",
              text: renderTemplate(lang, "date.pastSlot", { dateLabel: formatDateLabel(updatedDate) }),
            },
          ],
          actions: [],
        };
      }

      next.slots.date = updatedDate;
      next.slots.slot = updatedSlot;
      next.pending_action = {
        type: "reattempt",
        payload: { date: updatedDate, slot: updatedSlot, note: "" },
      };
      return buildConfirmationResult(next, lang);
    }

    // Emoji or non-affirmative message in CONFIRMING -> ask strictly for YES
    return {
      state: { ...next, state: "CONFIRMING", last_question: "confirm.strict_reask" },
      replies: [
        {
          template_key: "confirm.strict_reask",
          text: renderTemplate(lang, "confirm.strict_reask"),
        },
      ],
      actions: [],
      interpretation: interp,
    };
  }

  // 10. Simple ack/emoji or bare "yes" before any proposal -> repeat question
  if (isSimpleAckOrEmoji(text) || (interp.intent === "affirm" && prevState.state === "AWAITING_REPLY" && ctx.shipment.reason_code !== "CUSTOMER_REFUSED")) {
    const pendingPrompt = getPendingPrompt(next, ctx.shipment);
    return {
      state: { ...next, state: "COLLECTING" },
      replies: [
        {
          template_key: "repeat.simpler",
          text: renderTemplate(lang, "repeat.simpler", { pendingPrompt }),
        },
      ],
      actions: [],
      interpretation: interp,
    };
  }

  // 11. Prepaid switch (if allowed by brandConfig)
  if (interp.intent === "switch_prepaid") {
    if (!isActionAllowed(ctx.brandConfig, "payment_mode")) {
      // Fall back to asking for cash re-attempt date/slot
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.date" },
        replies: [{ template_key: "ask.date", text: renderTemplate(lang, "ask.date") }],
        actions: [],
        interpretation: interp,
      };
    }
    next.slots.choice = "prepaid";
    next.pending_action = { type: "payment_mode", payload: { mode: "prepaid" } };
    return buildConfirmationResult(next, lang);
  }

  // 12. Cancel / return -> confirm RTO (if allowed)
  if (interp.intent === "cancel_return") {
    if (!isActionAllowed(ctx.brandConfig, "rto")) {
      return {
        state: { ...next, state: "HUMAN", escalation_reason: "rto_disallowed_for_brand" },
        replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
        actions: [{ type: "escalate", reason: "rto_disallowed_for_brand" }],
      };
    }
    next.slots.choice = "rto";
    next.pending_action = {
      type: "rto",
      payload: { reason: resolveBotRtoReason(text, ctx.shipment.reason_code) },
    };
    return buildConfirmationResult(next, lang);
  }

  // 13. Address collection (for ADDRESS_ISSUE or provide_address)
  if (ctx.shipment.reason_code === "ADDRESS_ISSUE" || interp.intent === "provide_address") {
    const addr = parseAddress(text);
    const pinOnly = parsePincode(text);

    if (addr.line1) next.slots.line1 = addr.line1;
    if (addr.landmark) next.slots.landmark = addr.landmark;

    const candidatePin = addr.rawPincodeCandidate ?? pinOnly.rawCandidate;
    if (candidatePin) {
      if (candidatePin.length !== 6) {
        return {
          state: { ...next, state: "COLLECTING", last_question: "pincode.invalid" },
          replies: [{ template_key: "pincode.invalid", text: renderTemplate(lang, "pincode.invalid") }],
          actions: [],
          interpretation: interp,
        };
      }
      const pinCheck = await ctx.checkPincode(candidatePin);
      if (!pinCheck.valid || !pinCheck.serviceable) {
        const failCount = prevState.pincode_fail_count + 1;
        if (failCount >= 2) {
          return {
            state: {
              ...next,
              state: "HUMAN",
              pincode_fail_count: failCount,
              escalation_reason: "unserviceable_pincode_twice",
            },
            replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
            actions: [{ type: "escalate", reason: "unserviceable_pincode_twice" }],
            interpretation: interp,
          };
        }
        return {
          state: {
            ...next,
            state: "COLLECTING",
            pincode_fail_count: failCount,
            last_question: "pincode.unserviceable",
          },
          replies: [
            {
              template_key: "pincode.unserviceable",
              text: renderTemplate(lang, "pincode.unserviceable", { pincode: candidatePin }),
            },
          ],
          actions: [],
          interpretation: interp,
        };
      }
      next.slots.pincode = candidatePin;
    }

    const sub = classifyAddressIssue(ctx.shipment.courier_remark);
    const mergedLine1 = next.slots.line1 ?? (sub === "pincode" || sub === "landmark" ? ctx.shipment.address.line1 : undefined);
    const mergedLandmark = next.slots.landmark ?? ctx.shipment.address.landmark ?? undefined;
    const mergedCity = next.slots.city ?? ctx.shipment.address.city;
    const mergedPincode =
      next.slots.pincode ?? (sub === "landmark" || sub === "house_no" ? ctx.shipment.address.pincode : undefined);

    if (!mergedLine1) {
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.house" },
        replies: [{ template_key: "ask.house", text: renderTemplate(lang, "ask.house") }],
        actions: [],
        interpretation: interp,
      };
    }
    if (sub === "landmark" && !mergedLandmark) {
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.landmark" },
        replies: [{ template_key: "ask.landmark", text: renderTemplate(lang, "ask.landmark") }],
        actions: [],
        interpretation: interp,
      };
    }
    if (!mergedPincode) {
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.pincode" },
        replies: [{ template_key: "ask.pincode", text: renderTemplate(lang, "ask.pincode") }],
        actions: [],
        interpretation: interp,
      };
    }

    if (!isActionAllowed(ctx.brandConfig, "address")) {
      return {
        state: { ...next, state: "HUMAN", escalation_reason: "address_disallowed_for_brand" },
        replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
        actions: [{ type: "escalate", reason: "address_disallowed_for_brand" }],
      };
    }

    next.pending_action = {
      type: "address",
      payload: {
        line1: mergedLine1,
        ...(mergedLandmark ? { landmark: mergedLandmark } : {}),
        city: mergedCity,
        pincode: mergedPincode,
      },
    };
    return buildConfirmationResult(next, lang);
  }

  // 14. Reattempt date + slot collection (NOT_REACHABLE, FUTURE_DELIVERY, COD cash, REFUSED yes)
  if (
    interp.intent === "reschedule" ||
    interp.date_ref.type !== "none" ||
    interp.slot !== null ||
    (ctx.shipment.reason_code === "CUSTOMER_REFUSED" && interp.intent === "affirm")
  ) {
    if (!isActionAllowed(ctx.brandConfig, "reattempt")) {
      return {
        state: { ...next, state: "HUMAN", escalation_reason: "reattempt_disallowed_for_brand" },
        replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
        actions: [{ type: "escalate", reason: "reattempt_disallowed_for_brand" }],
      };
    }

    if (interp.date_ref.type !== "none") {
      const dRes = validateDeliveryDate(interp.date_ref, ctx.now);
      if (!dRes.ok) {
        if (dRes.reason === "sunday") {
          const slotMaybe = interp.slot ?? next.slots.slot;
          return {
            state: {
              ...next,
              state: "COLLECTING",
              slots: {
                ...next.slots,
                suggested_date: dRes.suggestedDate,
                ...(slotMaybe ? { slot: slotMaybe } : {}),
              },
              last_question: "date.sunday",
            },
            replies: [
              {
                template_key: "date.sunday",
                text: renderTemplate(lang, "date.sunday", {
                  suggestedLabel: dRes.suggestedLabel,
                  slotLabel: slotMaybe ? formatSlotLabel(slotMaybe, lang) : undefined,
                }),
              },
            ],
            actions: [],
            interpretation: interp,
          };
        }
        return {
          state: { ...next, state: "COLLECTING", last_question: "date.outOfRange" },
          replies: [
            {
              template_key: "date.outOfRange",
              text: renderTemplate(lang, "date.outOfRange", {
                validRangeLabel: validRangeLabel(ctx.now),
              }),
            },
          ],
          actions: [],
          interpretation: interp,
        };
      }
      next.slots.date = dRes.dateStr;
      delete next.slots.suggested_date;
    } else if (!next.slots.date && next.slots.suggested_date && (interp.slot !== null || interp.intent === "affirm")) {
      next.slots.date = next.slots.suggested_date;
      delete next.slots.suggested_date;
    }

    if (interp.slot) {
      next.slots.slot = interp.slot;
    }

    if (!next.slots.date) {
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.date" },
        replies: [{ template_key: "ask.date", text: renderTemplate(lang, "ask.date") }],
        actions: [],
        interpretation: interp,
      };
    }

    if (!next.slots.slot) {
      return {
        state: { ...next, state: "COLLECTING", last_question: "ask.slot" },
        replies: [
          {
            template_key: "ask.slot",
            text: renderTemplate(lang, "ask.slot", {
              dateLabel: formatDateLabel(next.slots.date),
            }),
          },
        ],
        actions: [],
        interpretation: interp,
      };
    }

    // Validate past slot on today (IST)
    if (!validateDeliverySlot(next.slots.date, next.slots.slot, ctx.now)) {
      const rejectedDate = next.slots.date;
      delete next.slots.slot;
      return {
        state: { ...next, state: "COLLECTING", last_question: "date.pastSlot" },
        replies: [
          {
            template_key: "date.pastSlot",
            text: renderTemplate(lang, "date.pastSlot", {
              dateLabel: formatDateLabel(rejectedDate),
            }),
          },
        ],
        actions: [],
        interpretation: interp,
      };
    }

    next.pending_action = {
      type: "reattempt",
      payload: { date: next.slots.date, slot: next.slots.slot, note: "" },
    };
    return buildConfirmationResult(next, lang);
  }

  // 15. Unclear fallback: twice -> escalate to human
  const unclearCount = prevState.unclear_count + 1;
  if (unclearCount >= 2 && prevState.state === "COLLECTING") {
    return {
      state: {
        ...next,
        state: "ESCALATED",
        unclear_count: unclearCount,
        escalation_reason: "unclear_twice",
      },
      replies: [{ template_key: "handoff", text: renderTemplate(lang, "handoff") }],
      actions: [{ type: "escalate", reason: "unclear_twice" }],
      interpretation: interp,
    };
  }

  const pendingPrompt = getPendingPrompt(next, ctx.shipment);
  return {
    state: {
      ...next,
      state: "COLLECTING",
      unclear_count: unclearCount,
    },
    replies: [
      {
        template_key: "repeat.simpler",
        text: renderTemplate(lang, "repeat.simpler", { pendingPrompt }),
      },
    ],
    actions: [],
    interpretation: interp,
  };
}

/**
 * Helper used when TMS write succeeds after EXECUTING.
 */
export function renderVerifiedReply(
  state: EngineState,
  opType: "reattempt" | "address" | "payment_mode" | "rto",
): { state: EngineState; reply: EngineReply } {
  const lang = state.language;
  let reply: EngineReply;
  if (opType === "reattempt" && state.pending_action?.type === "reattempt") {
    reply = {
      template_key: "done.reattempt",
      text: renderTemplate(lang, "done.reattempt", {
        dateLabel: formatDateLabel(state.pending_action.payload.date),
        slotLabel: formatSlotLabel(state.pending_action.payload.slot, lang),
      }),
    };
  } else if (opType === "address") {
    reply = { template_key: "done.address", text: renderTemplate(lang, "done.address") };
  } else if (opType === "payment_mode") {
    reply = { template_key: "done.prepaid", text: renderTemplate(lang, "done.prepaid") };
  } else {
    reply = { template_key: "done.rto", text: renderTemplate(lang, "done.rto") };
  }

  return {
    state: {
      ...state,
      state: "RESOLVED",
      outcome: opType,
      pending_action: null,
    },
    reply,
  };
}

export function getReminderReply(state: EngineState): EngineReply {
  return {
    template_key: "reminder",
    text: renderTemplate(state.language, "reminder"),
  };
}

export function formatSlotDateForDebug(now: Date, offset: number): string {
  return getIstParts(now, offset).dateStr;
}
