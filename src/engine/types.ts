export type Language = "en" | "hinglish" | "hi" | "ta";

export type DeliverySlot = "morning" | "afternoon" | "evening";

export type ReasonCode =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "FUTURE_DELIVERY_REQUESTED"
  | "CUSTOMER_REFUSED"
  | "COD_NOT_READY";

export type ConversationStateName =
  | "AWAITING_REPLY"
  | "COLLECTING"
  | "CONFIRMING"
  | "EXECUTING"
  | "RESOLVED"
  | "ESCALATED"
  | "CLOSED"
  | "OPTED_OUT"
  | "HUMAN";

export type IntentType =
  | "reschedule"
  | "provide_address"
  | "switch_prepaid"
  | "cancel_return"
  | "affirm"
  | "deny"
  | "opt_out"
  | "abuse"
  | "discount_or_refund"
  | "off_topic"
  | "wants_human"
  | "question_order"
  | "unclear";

export type DateRefType = "today" | "tomorrow" | "day_after" | "weekday" | "date" | "none";

export interface DateRef {
  type: DateRefType;
  value: string | null;
}

export interface Interpretation {
  intent: IntentType;
  date_ref: DateRef;
  slot: DeliverySlot | null;
  negated_values: string[];
  confidence: number;
  source: "rules" | "llm";
}

export interface ConversationSlots {
  date?: string;
  slot?: DeliverySlot;
  suggested_date?: string;
  line1?: string;
  landmark?: string | null;
  city?: string;
  pincode?: string;
  choice?: "prepaid" | "cod_reattempt" | "rto";
}

export type PendingAction =
  | {
      type: "reattempt";
      payload: { date: string; slot: DeliverySlot; note: string };
    }
  | {
      type: "address";
      payload: { line1: string; landmark?: string; city: string; pincode: string };
    }
  | {
      type: "payment_mode";
      payload: { mode: "prepaid" };
    }
  | {
      type: "rto";
      payload: { reason: string };
    };

export interface EngineState {
  state: ConversationStateName;
  language: Language;
  slots: ConversationSlots;
  pending_action: PendingAction | null;
  unclear_count: number;
  off_topic_count: number;
  pincode_fail_count: number;
  last_question: string | null;
  outcome: string | null;
  escalation_reason: string | null;
  stop_clarify_pending?: boolean;
}

export interface ShipmentFacts {
  awb: string;
  brand: string;
  customer_name: string | null;
  reason_code: string;
  courier_remark: string | null;
  preferred_language: string | null;
  payment_mode: string;
  cod_amount: number;
  address: {
    line1: string;
    landmark?: string | null;
    city: string;
    pincode: string;
  };
  items: Array<{ sku: string; name: string; qty: number }>;
}

export interface BrandConfig {
  brand: string;
  tone: string;
  allowed_actions: Array<"reattempt" | "address" | "payment_mode" | "rto">;
  languages: Language[];
}

export interface PincodeLookupResult {
  valid: boolean;
  serviceable: boolean;
}

export interface ClassifyInput {
  text: string;
  reason_code: string;
  state: ConversationStateName;
  last_question: string | null;
  customer_name?: string | null;
}

export interface EngineContext {
  now: Date;
  brandConfig: BrandConfig;
  shipment: ShipmentFacts;
  checkPincode: (pincode: string) => Promise<PincodeLookupResult>;
  classify: (input: ClassifyInput) => Promise<Interpretation>;
}

export interface EngineReply {
  template_key: string;
  text: string;
}

export type EngineAction =
  | {
      type: "execute_tms";
      op_type: "reattempt" | "address" | "payment_mode" | "rto" | "opt_out";
      payload: Record<string, unknown>;
    }
  | { type: "opt_out_local" }
  | { type: "escalate"; reason: string }
  | { type: "close"; reason: string };

export interface HandleTurnResult {
  state: EngineState;
  replies: EngineReply[];
  actions: EngineAction[];
  interpretation?: Interpretation;
}
