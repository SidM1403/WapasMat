import * as dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { closeDb, getDb } from "@/db/client";
import { agents, brandConfigs } from "@/db/schema";
import { log } from "@/server/log";

dotenv.config({ path: ".env.local" });
dotenv.config();

const DATASET_BRANDS = [
  "Bewakoof",
  "Bombay Shaving Co",
  "Lenskart Lite",
  "Mamaearth",
  "Plum",
  "Snitch",
  "Sugar Cosmetics",
  "The Souled Store",
  "Wakefit",
  "boAt",
] as const;

const DEFAULT_ALLOWED_ACTIONS = ["reattempt", "address", "payment_mode", "rto"];
const DEFAULT_LANGUAGES = ["en", "hinglish", "hi", "ta"];

async function main(): Promise<void> {
  const db = getDb();

  const demoEmail = process.env.SEED_AGENT_EMAIL || "ops@wapasmat.local";
  const demoPassword = process.env.SEED_AGENT_PASSWORD || "WapasMatDemo!2026";
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  await db
    .insert(agents)
    .values({
      email: demoEmail,
      name: "Fatima (NDR Desk)",
      passwordHash,
    })
    .onConflictDoNothing({ target: agents.email });

  for (const brand of DATASET_BRANDS) {
    await db
      .insert(brandConfigs)
      .values({
        brand,
        tone: "friendly",
        allowedActions: DEFAULT_ALLOWED_ACTIONS,
        languages: DEFAULT_LANGUAGES,
      })
      .onConflictDoNothing({ target: brandConfigs.brand });
  }

  log.info("seed_completed", { count: DATASET_BRANDS.length, ok: true });
}

main()
  .catch((err) => {
    log.error("seed_failed", {
      ok: false,
      errorCode: err instanceof Error ? err.name : "SEED_ERROR",
    });
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
