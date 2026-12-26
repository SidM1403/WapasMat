import { NextResponse } from "next/server";
import { checkDbHealth } from "@/db/client";
import { extractSafeErrorFields, log } from "@/server/log";
import pkg from "../../../../package.json";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    await checkDbHealth();
    return NextResponse.json(
      {
        ok: true,
        db: "ok",
        version: pkg.version,
      },
      { status: 200 },
    );
  } catch (err) {
    log.error("health_check_failed", {
      ok: false,
      ms: Date.now() - started,
      ...extractSafeErrorFields(err),
    });
    return NextResponse.json(
      {
        ok: false,
        db: "error",
        version: pkg.version,
      },
      { status: 503 },
    );
  }
}
