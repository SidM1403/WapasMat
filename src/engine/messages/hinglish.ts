import type { MessageTemplateSet } from "./types";

export const hinglishMessages: MessageTemplateSet = {
  "opener.not_reachable": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) ke liye aapse sampark nahi ho paya. Delivery kis din aur kis time (subah, dopahar, ya shaam) dobara bhejein?`,
  "opener.future_delivery": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) ki delivery kis din aur kis time (subah, dopahar, ya shaam) bhejein?`,
  "opener.address_pincode": ({ brand, awbLast4, pincode }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) mein pincode (${pincode}) ki wajah se delivery nahi ho payi. Kripya sahi 6-digit pincode bhejein aur address confirm karein.`,
  "opener.address_house": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) ka house/flat number adhoora tha. Kripya house/flat number, gali, landmark aur 6-digit pincode bhejein.`,
  "opener.address_landmark": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) ka address nahi mil paya. Kripya paas ka koi landmark bhejein.`,
  "opener.address_full": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) mein address ki dikkat thi. Kripya house/flat number, street, paas ka landmark aur 6-digit pincode bhejein.`,
  "opener.cod_not_ready": ({ brand, awbLast4, codAmount }) =>
    `Namaste, aapke ${brand} COD order (...${awbLast4}, Rs ${codAmount}) par cash ready na hone se delivery nahi ho payi. Kya aap online (prepaid) pay karenge, ya cash delivery ke liye naya din aur time batayenge?`,
  "opener.refused": ({ brand, awbLast4 }) =>
    `Namaste, aapke ${brand} order (...${awbLast4}) ko door par refuse mark kiya gaya hai. Kya aapko yeh order abhi bhi chahiye, ya hum return (RTO) kar dein?`,
  "ask.date": () =>
    "Delivery kis din bhejein (aaj ya agle 3 dino mein, Sunday chhod kar)?",
  "ask.slot": ({ dateLabel }) =>
    `${dateLabel} theek hai. Kaunsa time slot sahi rahega: subah, dopahar, ya shaam?`,
  "ask.house": () => "Kripya apna house/flat number aur street batayein.",
  "ask.landmark": () => "Kripya paas ka koi landmark batayein.",
  "ask.pincode": () => "Kripya 6-digit pincode bhejein.",
  "ask.address_full": () =>
    "Kripya house/flat number, street, paas ka landmark aur 6-digit pincode bhejein.",
  "ask.cod_choice": ({ codAmount }) =>
    `Aap yeh Rs ${codAmount} order online prepaid mein badal sakte hain (system payment link bhejega; payment poora hone par hi complete hoga), ya cash delivery ka din/slot chun sakte hain. Kya pasand karenge?`,
  "ask.change": () => "Theek hai, aap kya badalna chahte hain?",
  "ask.stop_clarify": () =>
    "Kripya batayein: agar saare messages band karne hain toh STOP likhein, warna delivery ka din batayein.",
  "pincode.invalid": () => "Sahi Indian pincode 6 digits ka hota hai. Kripya 6-digit pincode bhejein.",
  "pincode.unserviceable": ({ pincode }) =>
    `Maaf kijiye, pincode ${pincode} par service available nahi hai. Koi doosra 6-digit pincode bhejein.`,
  "date.sunday": ({ suggestedLabel, slotLabel }) =>
    `Sunday ko delivery nahi hoti. Kya ${suggestedLabel}${slotLabel ? ` (${slotLabel})` : ""} chalega?`,
  "date.outOfRange": ({ validRangeLabel }) =>
    `Hum sirf agle 3 dino (${validRangeLabel}, Sunday chhod kar) mein hi schedule kar sakte hain. Kaunsa din chalega?`,
  "date.pastSlot": ({ dateLabel }) =>
    `${dateLabel} ke liye woh slot nikal chuka hai. Kripya baad ka slot ya agla din chunein.`,
  "confirm.reattempt": ({ dateLabel, slotLabel }) =>
    `${dateLabel}, ${slotLabel} ko re-attempt schedule karein? Confirm karne ke liye HAAN likhein.`,
  "confirm.address": ({ addressLine }) =>
    `Naya address confirm karein: ${addressLine}. Update karne ke liye HAAN likhein.`,
  "confirm.prepaid": () =>
    "Kya main is order ko prepaid mein badal doon? Payment link hamare system se bheja jayega (payment karne ke baad hi poora hoga). Confirm karne ke liye HAAN likhein.",
  "confirm.rto": () =>
    "Kya yeh order wapas bhej dein (RTO)? Confirm karne ke liye HAAN likhein.",
  "confirm.strict_reask": () =>
    "Confirm karne ke liye kripya HAAN likhein, ya batayein kya badalna hai.",
  "done.reattempt": ({ dateLabel, slotLabel }) =>
    `Ho gaya. ${dateLabel}, ${slotLabel} ko re-attempt book ho gaya hai.`,
  "done.address": () => "Ho gaya. Aapka naya address courier system mein update ho gaya hai.",
  "done.prepaid": () =>
    "Ho gaya. Order prepaid mein badal diya gaya hai aur hamara system payment link bhejega. Payment poora hone ke baad hi confirm hoga.",
  "done.rto": () => "Ho gaya. Aapka parcel wapas bhejne ka request darj ho gaya hai.",
  "pending.verifying": () =>
    "Mil gaya. Hum courier system se confirm kar rahe hain, thodi der mein update denge.",
  reminder: () =>
    "Reminder: kripya apni delivery update ke liye reply karein taaki hum courier ko bata sakein.",
  "close.polite": () =>
    "Samajh gaye, hum aapko aage pareshan nahi karenge. Zaroorat ho toh hamare desk se sampark kar sakte hain.",
  "optout.ack": () =>
    "Aapko opt-out kar diya gaya hai. Ab hamari taraf se koi message nahi aayega.",
  redirect: ({ pendingPrompt }) =>
    `Main sirf aapki delivery ke baare mein madad kar sakta hoon. ${pendingPrompt}`,
  nopromise: () =>
    "Maaf kijiye, main discount, refund ya charge maafi nahi de sakta. Main re-delivery ya return arrange kar sakta hoon. Aap kya chahenge?",
  handoff: () =>
    "Maine yeh hamari support team ko bhej diya hai, jald hi aapse sampark kiya jayega.",
  "order.info": ({ brand, awb, codAmount, paymentMode, pendingPrompt }) =>
    `Order ${awb} (${brand}), rashi Rs ${codAmount} (${paymentMode}). ${pendingPrompt}`,
  "repeat.simpler": ({ pendingPrompt }) => pendingPrompt,
};
