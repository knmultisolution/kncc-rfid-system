import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { NAV_ROLES } from "@/types";
import { getPermissionForPath } from "@/lib/permissions";

const PUBLIC_PATHS = ["/login", "/register", "/forgot-password", "/reset-password"];

export async function middleware(request: NextRequest) {
  const { response, supabase, user } = await updateSession(request);
  const path = request.nextUrl.pathname;

  if (path === "/") {
    return NextResponse.redirect(new URL(user ? "/dashboard" : "/login", request.url));
  }

  const isPublic = PUBLIC_PATHS.some((p) => path.startsWith(p));

  if (!user) {
    if (isPublic) return response;
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Authenticated: fetch profile once to decide status/role gating.
  const { data: profile } = await supabase
    .from("profiles")
    .select("status, role")
    .eq("id", user.id)
    .maybeSingle();

  if (path.startsWith("/reset-password")) return response;

  if (isPublic) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  if (!profile || profile.status !== "approved" || !profile.role) {
    if (path === "/pending-approval") return response;
    return NextResponse.redirect(new URL("/pending-approval", request.url));
  }

  if (path === "/pending-approval") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  // Mandatory TOTP MFA for Super Admins. A verified factor is not enough on
  // its own: the current session must also be elevated to AAL2.
  if (profile.role === "super_admin") {
    const [{ data: factors }, { data: assurance }] = await Promise.all([
      supabase.auth.mfa.listFactors(),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    ]);
    const hasVerifiedTotp = (factors?.totp ?? []).some((factor: any) => factor.status === "verified");
    const hasAal2Session = assurance?.currentLevel === "aal2";
    if (path !== "/security/mfa" && (!hasVerifiedTotp || !hasAal2Session)) {
      return NextResponse.redirect(new URL("/security/mfa", request.url));
    }
    if (path === "/security/mfa" && hasVerifiedTotp && hasAal2Session) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  } else if (path.startsWith("/security/mfa")) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  // Dynamic module permission gating. Existing database row-level policies continue
  // to enforce assigned class/grade scope and protected write operations.
  const permissionKey = getPermissionForPath(path);
  let permissionHandled = false;

  if (permissionKey && profile.role === "super_admin") {
    permissionHandled = true; // Super Admin cannot lock themselves out.
  } else if (permissionKey) {
    const { data: permission, error: permissionError } = await supabase
      .from("role_permissions")
      .select("enabled")
      .eq("role", profile.role)
      .eq("permission_key", permissionKey)
      .maybeSingle();

    if (!permissionError && permission) {
      permissionHandled = true;
      if (!permission.enabled) {
        return NextResponse.redirect(new URL("/dashboard", request.url));
      }
    }
  }

  // Compatibility fallback before the role_permissions migration is applied.
  if (!permissionHandled) {
    const matchedRule = Object.entries(NAV_ROLES)
      .sort(([a], [b]) => b.length - a.length)
      .find(([prefix]) => path === prefix || path.startsWith(prefix + "/"));
    if (matchedRule) {
      const [, allowedRoles] = matchedRule;
      if (!allowedRoles.includes(profile.role)) {
        return NextResponse.redirect(new URL("/dashboard", request.url));
      }
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/device|api/cron|api/admin/attendance/generate-absences|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot)$).*)",
  ],
};
