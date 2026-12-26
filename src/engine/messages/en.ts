import type { MessageTemplateSet } from "./types";

const hint = (s?: string) => (s ? ` (${s})` : "");

export const enMessages: MessageTemplateSet = {
  "opener.not_reachable": ({ brand, awbLast4, langHint }) =>
    `Hi, we could not reach you for your ${brand} order (...${awbLast4}). Which day and time slot (morning, afternoon, or evening) should we re-attempt delivery?${hint(langHint)}`,
  "opener.future_delivery": ({ brand, awbLast4, langHint }) =>
    `Hi, for your ${brand} order (...${awbLast4}), which day and time slot (morning, afternoon, or evening) would you like for re-delivery?${hint(langHint)}`,
  "opener.address_pincode": ({ brand, awbLast4, pincode, langHint }) =>
    `Hi, delivery for your ${brand} order (...${awbLast4}) failed due to a pincode issue (${pincode}). Please share the correct 6-digit pincode and confirm your address.${hint(langHint)}`,
  "opener.address_house": ({ brand, awbLast4, langHint }) =>
    `Hi, we could not deliver your ${brand} order (...${awbLast4}) because the house/flat number was missing. Please send your house/flat number, street, a landmark, and 6-digit pincode.${hint(langHint)}`,
  "opener.address_landmark": ({ brand, awbLast4, langHint }) =>
    `Hi, our courier could not locate your address for ${brand} order (...${awbLast4}). Please share a nearby landmark (and 6-digit pincode if changed).${hint(langHint)}`,
  "opener.address_full": ({ brand, awbLast4, langHint }) =>
    `Hi, we could not deliver your ${brand} order (...${awbLast4}) due to an address issue. Please share your house/flat number, street, a nearby landmark, and 6-digit pincode.${hint(langHint)}`,
  "opener.cod_not_ready": ({ brand, awbLast4, codAmount, langHint }) =>
    `Hi, your ${brand} COD order (...${awbLast4}, Rs ${codAmount}) could not be delivered as cash was not ready. Would you like to pay online (prepaid), or choose a day and slot for cash re-delivery?${hint(langHint)}`,
  "opener.refused": ({ brand, awbLast4, langHint }) =>
    `Hi, your ${brand} order (...${awbLast4}) was marked refused at the door. Do you still want this order delivered, or should we return it?${hint(langHint)}`,
  "ask.date": () =>
    "Which day should we schedule the delivery (today or within the next 3 days, excluding Sunday)?",
  "ask.slot": ({ dateLabel }) =>
    `Got it for ${dateLabel}. Which time slot works best: morning, afternoon, or evening?`,
  "ask.house": () => "Please share your house/flat number and street name.",
  "ask.landmark": () => "Please share a nearby landmark so the courier can locate your address.",
  "ask.pincode": () => "Please share your 6-digit pincode.",
  "ask.address_full": () =>
    "Please share your house/flat number, street, a nearby landmark, and 6-digit pincode.",
  "ask.cod_choice": ({ codAmount }) =>
    `You can switch this Rs ${codAmount} order to prepaid (our system sends the payment link; payment is complete only after you pay), or pick a day and slot for cash delivery. Which do you prefer?`,
  "ask.change": () => "Sure, what would you like to change?",
  "ask.stop_clarify": () =>
    "Please clarify: reply STOP if you want to opt out of all delivery messages, or tell us when to deliver.",
  "pincode.invalid": () => "A valid Indian pincode must be 6 digits. Please send the 6-digit pincode.",
  "pincode.unserviceable": ({ pincode }) =>
    `Sorry, pincode ${pincode} is not serviceable. Please share another 6-digit pincode.`,
  "date.sunday": ({ suggestedLabel, slotLabel }) =>
    `Deliveries do not run on Sunday. Would ${suggestedLabel}${slotLabel ? ` (${slotLabel})` : ""} work instead?`,
  "date.outOfRange": ({ validRangeLabel }) =>
    `We can only schedule within the next 3 days (${validRangeLabel}, excluding Sunday). Which day works?`,
  "date.pastSlot": ({ dateLabel }) =>
    `That time slot has already ended for ${dateLabel}. Please pick a later slot or another day.`,
  "confirm.reattempt": ({ dateLabel, slotLabel }) =>
    `Please confirm re-attempt on ${dateLabel}, ${slotLabel}. Reply YES to book.`,
  "confirm.address": ({ addressLine }) =>
    `Please confirm updated address: ${addressLine}. Reply YES to update.`,
  "confirm.prepaid": () =>
    "Please confirm switching this order to prepaid. Our system will send the payment link (payment is complete only after you pay). Reply YES to confirm.",
  "confirm.rto": () =>
    "Please confirm returning this order to the sender (RTO). Reply YES to confirm.",
  "confirm.strict_reask": () =>
    "Please reply YES to confirm this update, or let me know what to change.",
  "done.reattempt": ({ dateLabel, slotLabel }) =>
    `Done. Your re-attempt is booked for ${dateLabel}, ${slotLabel}.`,
  "done.address": () => "Done. Your address is updated with the courier system.",
  "done.prepaid": () =>
    "Done. Your order is switched to prepaid and our system will send the payment link. Payment is complete only after you pay.",
  "done.rto": () => "Done. Your return request has been recorded with the courier.",
  "pending.verifying": () =>
    "Received. I am confirming your update with the courier system and will update you shortly.",
  reminder: () =>
    "Quick reminder: please reply with your preferred delivery details so we can update your shipment.",
  "close.polite": () =>
    "Understood, we will not disturb you further. You can reach our support desk anytime if you need help.",
  "optout.ack": () =>
    "You have been opted out and will not receive further messages from us.",
  redirect: ({ pendingPrompt }) =>
    `I can only help with your delivery update. ${pendingPrompt}`,
  nopromise: () =>
    "I cannot offer discounts, refunds, or fee waivers. I can arrange a re-delivery or a return. Which would you like?",
  handoff: () =>
    "I have passed this to our support team, and a team member will assist you shortly.",
  "order.info": ({ brand, awb, codAmount, paymentMode, pendingPrompt }) =>
    `Order ${awb} (${brand}), amount Rs ${codAmount} (${paymentMode}). ${pendingPrompt}`,
  "repeat.simpler": ({ pendingPrompt }) => pendingPrompt,
};
