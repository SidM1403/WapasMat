/**
 * Registers the primary tenant's TMS webhook URL without printing API keys or the webhook secret.
 * Usage: pnpm exec tsx scripts/register-webhook.ts [--url=https://wapasmat.vercel.app]
 */

import * as dotenv from "dotenv";
import { closeDb, getDb } from "../src/db/client";
import { decryptSecret } from "../src/server/crypto";
import { getEnv } from "../src/server/env";
import { log } from "../src/server/log";
import { HttpTmsClient } from "../src/tms/client";
import { ensurePrimaryTenant } from "../src/tms/sync";

dotenv.config({ path: ".env.local" });
dotenv.config();

function resolveAppUrl(defaultUrl: string): string {
  const arg = process.argv.find((a) => a.startsWith("--url="));
  const raw = arg ? arg.slice("--url=".length) : defaultUrl;
  return raw.replace(/\/+$/, "");
}

async function main(): Promise<void> {
  const env = getEnv();
  if (!env.TMS_API_KEY) {
    throw new Error("TMS_API_KEY is required in environment to register primary webhook");
  }

  const db = getDb();
  const tenant = await ensurePrimaryTenant(db, {
    tmsApiKey: env.TMS_API_KEY,
    appEncKey: env.APP_ENC_KEY,
  });

  if (!tenant || !tenant.webhookSecret) {
    throw new Error("Failed to ensure primary tenant with webhookSecret");
  }

  const appUrl = resolveAppUrl(env.APP_URL || "https://wapasmat.vercel.app");
  const webhookUrl = `${appUrl}/api/webhooks/tms/${tenant.webhookSecret}`;
  const apiKey = decryptSecret(tenant.apiKeyEnc, env.APP_ENC_KEY);

  const tms = new HttpTmsClient({ db });
  const res = await tms.registerWebhook(
    { tenantId: tenant.id, apiKey, kind: "write" },
    webhookUrl,
  );

  log.info("tms_webhook_registered", {
    tenantId: tenant.id,
    httpStatus: res.meta.status,
    ms: res.meta.ms,
    ok: true,
  });

  console.log(
    JSON.stringify({
      ok: true,
      tenantId: tenant.id,
      status: res.meta.status,
      ms: res.meta.ms,
    }),
  );
}

main()
  .catch((err) => {
    console.error("Webhook registration failed:", err instanceof Error ? err.name : "ERROR");
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
