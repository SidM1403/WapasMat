import type { Language } from "../types";
import { enMessages } from "./en";
import { hiMessages } from "./hi";
import { hinglishMessages } from "./hinglish";
import { taMessages } from "./ta";
import type { MessageTemplateSet, TemplateKey } from "./types";

export const MESSAGE_CATALOGS: Record<Language, MessageTemplateSet> = {
  en: enMessages,
  hinglish: hinglishMessages,
  hi: hiMessages,
  ta: taMessages,
};

export function renderTemplate<K extends TemplateKey>(
  lang: Language,
  key: K,
  ...args: Parameters<MessageTemplateSet[K]>
): string {
  const catalog = MESSAGE_CATALOGS[lang] ?? MESSAGE_CATALOGS.en;
  const fn = catalog[key] as (...a: Parameters<MessageTemplateSet[K]>) => string;
  return fn(...args);
}

export type { MessageTemplateSet, TemplateKey } from "./types";
