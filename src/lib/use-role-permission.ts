"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { defaultPermissionEnabled, type PermissionKey } from "@/lib/permissions";
import type { UserRole } from "@/types";

/** Client-side UI helper only. Route middleware and Supabase RLS remain the security boundary. */
export function useRolePermission(permissionKey: PermissionKey) {
  const [allowed, setAllowed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    async function check() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { if (active) setReady(true); return; }
      const { data: profile } = await supabase.from("profiles").select("role, status").eq("id", user.id).maybeSingle();
      if (!profile || profile.status !== "approved" || !profile.role) { if (active) setReady(true); return; }
      const role = profile.role as UserRole;
      if (role === "super_admin") { if (active) { setAllowed(true); setReady(true); } return; }
      const { data: permission, error } = await supabase.from("role_permissions").select("enabled").eq("role", role).eq("permission_key", permissionKey).maybeSingle();
      if (!active) return;
      setAllowed(!error && permission ? Boolean(permission.enabled) : defaultPermissionEnabled(role, permissionKey));
      setReady(true);
    }
    void check();
    return () => { active = false; };
  }, [permissionKey]);

  return { allowed, ready };
}
