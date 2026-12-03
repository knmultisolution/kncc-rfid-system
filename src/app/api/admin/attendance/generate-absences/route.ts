import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sessionClient = createClient();
  const { data: { user } } = await sessionClient.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

  const { data: profile, error: profileError } = await sessionClient
    .from("profiles")
    .select("role, status")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) return NextResponse.json({ error: profileError.message }, { status: 500 });
  if (profile?.role !== "super_admin" || profile.status !== "approved") {
    return NextResponse.json({ error: "Only an approved Super Admin can generate absences." }, { status: 403 });
  }
  const { data: assurance, error: assuranceError } = await sessionClient.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assuranceError || assurance?.currentLevel !== "aal2") {
    return NextResponse.json({ error: "Complete Super Admin two-factor verification before generating attendance." }, { status: 403 });
  }

  let body: { date?: string } = {};
  try { body = await request.json(); } catch { /* uses current Sri Lanka date */ }
  const date = body.date ?? null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "Date must use YYYY-MM-DD format." }, { status: 400 });
  }

  const adminClient = createServiceClient();
  const { data, error } = await adminClient.rpc("generate_daily_absences", { p_attendance_date: date });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({ success: true, generated_absences: Number(data ?? 0), date });
}
