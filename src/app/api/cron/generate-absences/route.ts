import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Vercel Cron: configured for 08:35 Asia/Colombo (03:05 UTC). */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  }

  const authorization = request.headers.get("authorization");
  if (authorization !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc("generate_daily_absences", { p_attendance_date: null });
  if (error) {
    console.error("[absence-cron] generation failed", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    generated_absences: Number(data ?? 0),
    timezone: "Asia/Colombo",
    ran_at: new Date().toISOString(),
  });
}
