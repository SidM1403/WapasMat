import { NextResponse } from "next/server";
import { checkDbHealth } from "@/db/client";
import { log } from "@/server/log";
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
    const code = err instanceof Error ? err.name : "DB_ERROR";
    log.error("health_check_failed", {
      ok: false,
      ms: Date.now() - started,
      errorCode: code,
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
