"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { Check, Loader2, Lock, RotateCcw, Save, ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { createClient } from "@/lib/supabase/client";
import { PERMISSION_DEFINITIONS, ROLE_OPTIONS, defaultPermissionEnabled, type PermissionKey } from "@/lib/permissions";
import type { UserRole } from "@/types";

type RolePermissionRow = { role: UserRole; permission_key: PermissionKey; enabled: boolean; updated_at?: string };
type Matrix = Record<UserRole, Record<PermissionKey, boolean>>;

function defaultMatrix(): Matrix {
  const matrix = {} as Matrix;
  for (const role of ROLE_OPTIONS.map((item) => item.value)) {
    matrix[role] = {} as Record<PermissionKey, boolean>;
    for (const permission of PERMISSION_DEFINITIONS) {
      matrix[role][permission.key] = defaultPermissionEnabled(role, permission.key);
    }
  }
  return matrix;
}

export function RolePermissionEditor() {
  const supabase = createClient();
  const [matrix, setMatrix] = useState<Matrix>(() => defaultMatrix());
  const [initialMatrix, setInitialMatrix] = useState<Matrix>(() => defaultMatrix());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [available, setAvailable] = useState(true);

  async function load() {
    setLoading(true);
    const { data, error } = await supabase.from("role_permissions").select("role, permission_key, enabled");
    if (error) {
      setAvailable(false);
      if (error.code === "42P01" || error.message.toLowerCase().includes("role_permissions")) {
        toast.error("Run the custom role permissions SQL migration first.");
      } else {
        toast.error(`Could not load permissions: ${error.message}`);
      }
      const defaults = defaultMatrix();
      setMatrix(defaults);
      setInitialMatrix(defaults);
      setLoading(false);
      return;
    }

    setAvailable(true);
    const next = defaultMatrix();
    (data as RolePermissionRow[] | null)?.forEach((row) => {
      if (next[row.role] && row.permission_key in next[row.role]) {
        next[row.role][row.permission_key] = row.enabled;
      }
    });
    setMatrix(next);
    setInitialMatrix(next);
    setLoading(false);
  }

  useEffect(() => {
    void load();
    // load is intentionally called once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dirty = useMemo(() => JSON.stringify(matrix) !== JSON.stringify(initialMatrix), [matrix, initialMatrix]);
  const groups = useMemo(() => [...new Set(PERMISSION_DEFINITIONS.map((item) => item.category))], []);

  function toggle(role: UserRole, key: PermissionKey, checked: boolean) {
    setMatrix((current) => ({ ...current, [role]: { ...current[role], [key]: checked } }));
  }

  function resetDefaults() {
    setMatrix(defaultMatrix());
    toast("Default permissions restored. Save to apply.");
  }

  async function save() {
    if (!available) {
      toast.error("Apply the role permissions SQL migration before saving.");
      return;
    }
    setSaving(true);
    const { data: userData } = await supabase.auth.getUser();
    const changes = ROLE_OPTIONS.flatMap(({ value: role }) =>
      PERMISSION_DEFINITIONS.map((permission) => ({
        role,
        permission_key: permission.key,
        enabled: role === "super_admin" ? true : matrix[role][permission.key],
        updated_by: userData.user?.id ?? null,
        updated_at: new Date().toISOString(),
      }))
    );
    const { error } = await supabase.from("role_permissions").upsert(changes, { onConflict: "role,permission_key" });
    setSaving(false);
    if (error) {
      toast.error(`Could not save permissions: ${error.message}`);
      return;
    }
    const saved = { ...matrix, super_admin: { ...matrix.super_admin } };
    for (const permission of PERMISSION_DEFINITIONS) saved.super_admin[permission.key] = true;
    setMatrix(saved);
    setInitialMatrix(saved);
    toast.success("Role permissions saved successfully.");
  }

  if (loading) {
    return <div className="card mb-6 flex items-center justify-center gap-3 p-8 text-sm text-slate-500"><Loader2 className="h-5 w-5 animate-spin text-brand-600" /> Loading role permissions…</div>;
  }

  return (
    <section className="card mb-6 overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-slate-200 bg-gradient-to-r from-navy-950 to-navy-800 px-5 py-5 text-white dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-white/10 p-2.5 ring-1 ring-white/15"><ShieldCheck className="h-5 w-5 text-brand-300" /></div>
          <div>
            <h2 className="text-base font-semibold">Custom role permissions</h2>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-300">Choose which modules each role can open. Existing class/grade data scope and database security rules remain enforced.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={resetDefaults} className="btn border border-white/20 bg-white/10 text-white hover:bg-white/15" disabled={saving}>
            <RotateCcw className="h-4 w-4" /> Defaults
          </button>
          <button type="button" onClick={save} className="btn bg-brand-500 text-navy-950 hover:bg-brand-400 disabled:opacity-60" disabled={!dirty || saving || !available}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes
          </button>
        </div>
      </div>

      {!available && (
        <div className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          The permissions table is not available yet. Run <code>supabase/migration_2026_12_03_custom_role_permissions.sql</code>, then reload this page.
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-[920px] w-full text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900/70 dark:text-slate-400">
            <tr>
              <th className="sticky left-0 z-10 bg-slate-50 px-5 py-3 text-left dark:bg-slate-900">Feature</th>
              {ROLE_OPTIONS.map((role) => <th key={role.value} className="px-4 py-3 text-center">{role.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group}>
                <tr key={`${group}-heading`} className="bg-slate-50/70 dark:bg-slate-800/40">
                  <td colSpan={ROLE_OPTIONS.length + 1} className="px-5 py-2 text-[11px] font-bold uppercase tracking-wider text-navy-700 dark:text-brand-300">{group}</td>
                </tr>
                {PERMISSION_DEFINITIONS.filter((item) => item.category === group).map((permission) => (
                  <tr key={permission.key} className="border-t border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/30">
                    <td className="sticky left-0 z-[1] bg-white px-5 py-3 dark:bg-slate-950">
                      <p className="font-medium text-slate-800 dark:text-slate-100">{permission.label}</p>
                      <p className="mt-0.5 max-w-sm text-xs text-slate-400">{permission.description}</p>
                    </td>
                    {ROLE_OPTIONS.map((role) => {
                      const locked = role.value === "super_admin" || (permission.superAdminOnly && role.value !== "super_admin");
                      const enabled = role.value === "super_admin" ? true : matrix[role.value][permission.key];
                      return (
                        <td key={`${permission.key}-${role.value}`} className="px-4 py-3 text-center">
                          <label className={`inline-flex items-center justify-center ${locked ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`} title={locked ? (role.value === "super_admin" ? "Super Admin always has full access" : "This action is protected by the current database security policy") : `Toggle ${permission.label} for ${role.label}`}>
                            <input
                              type="checkbox"
                              className="peer sr-only"
                              checked={enabled}
                              disabled={locked || !available}
                              onChange={(event) => toggle(role.value, permission.key, event.target.checked)}
                              aria-label={`${permission.label} for ${role.label}`}
                            />
                            <span className={`relative h-6 w-11 rounded-full transition-colors duration-200 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-500 ${enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-700"}`}>
                              <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${enabled ? "translate-x-5" : "translate-x-0"}`} />
                            </span>
                            {locked && <span className="ml-1.5 text-slate-400"><Lock className="h-3.5 w-3.5" /></span>}
                          </label>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 sm:flex-row sm:items-center sm:justify-between">
        <p><Lock className="mr-1 inline h-3.5 w-3.5" /> Super Admin always retains full access. Protected write operations remain Super Admin-only.</p>
        <p className="inline-flex items-center gap-1">{dirty ? <><span className="h-2 w-2 rounded-full bg-amber-500" /> Unsaved changes</> : <><Check className="h-3.5 w-3.5 text-emerald-500" /> All changes saved</>}</p>
      </div>
    </section>
  );
}
