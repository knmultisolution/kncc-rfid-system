"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, Radio, Users, CreditCard, GraduationCap, Layers, BookOpen,
  UserCog, ShieldCheck, ClipboardList, FileBarChart, Cpu, CloudOff,
  MessageSquare, History, Settings, UserPlus, X,
} from "lucide-react";
import type { UserRole } from "@/types";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { defaultPermissionEnabled, type PermissionKey } from "@/lib/permissions";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles: UserRole[];
  permission: PermissionKey;
}

const ALL_ROLES: UserRole[] = ["super_admin", "principal", "sectional_head", "teacher"];
const ADMIN: UserRole[] = ["super_admin"];

const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: "Overview", items: [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: ALL_ROLES, permission: "dashboard.view" },
    { href: "/live-attendance", label: "Live Attendance", icon: Radio, roles: ALL_ROLES, permission: "live_attendance.view" },
  ] },
  { title: "Academics", items: [
    { href: "/students", label: "Students", icon: Users, roles: ALL_ROLES, permission: "students.view" },
    { href: "/rfid-cards", label: "RFID Cards", icon: CreditCard, roles: ADMIN, permission: "rfid_cards.manage" },
    { href: "/grades", label: "Grades", icon: GraduationCap, roles: ADMIN, permission: "academics.manage" },
    { href: "/divisions", label: "Divisions", icon: Layers, roles: ADMIN, permission: "academics.manage" },
    { href: "/classes", label: "Classes", icon: BookOpen, roles: ADMIN, permission: "academics.manage" },
  ] },
  { title: "Attendance", items: [
    { href: "/attendance", label: "Attendance", icon: ClipboardList, roles: ALL_ROLES, permission: "attendance.view" },
    { href: "/reports", label: "Reports", icon: FileBarChart, roles: ALL_ROLES, permission: "reports.view" },
    { href: "/comments", label: "Comments", icon: MessageSquare, roles: ALL_ROLES, permission: "comments.view" },
  ] },
  { title: "Devices", items: [
    { href: "/rfid-devices", label: "RFID Devices", icon: Cpu, roles: ADMIN, permission: "rfid_devices.manage" },
    { href: "/offline-sync", label: "Offline Sync", icon: CloudOff, roles: ADMIN, permission: "offline_sync.manage" },
  ] },
  { title: "Administration", items: [
    { href: "/users", label: "Users", icon: UserCog, roles: ADMIN, permission: "users.manage" },
    { href: "/admin/access-requests", label: "Access Requests", icon: UserPlus, roles: ADMIN, permission: "access_requests.manage" },
    { href: "/roles-permissions", label: "Roles & Permissions", icon: ShieldCheck, roles: ADMIN, permission: "roles_permissions.manage" },
    { href: "/audit-logs", label: "Audit Logs", icon: History, roles: ADMIN, permission: "audit_logs.view" },
    { href: "/settings", label: "Settings", icon: Settings, roles: ADMIN, permission: "settings.manage" },
  ] },
];

type PermissionState = Record<string, boolean>;

export function Sidebar({ role, open, onClose }: { role: UserRole; open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const [permissions, setPermissions] = useState<PermissionState | null>(null);

  useEffect(() => {
    let active = true;
    async function loadPermissions() {
      if (role === "super_admin") {
        setPermissions({});
        return;
      }
      const supabase = createClient();
      const { data, error } = await supabase.from("role_permissions").select("permission_key, enabled").eq("role", role);
      if (!active) return;
      if (error || !data || data.length === 0) {
        setPermissions(null);
        return;
      }
      setPermissions(Object.fromEntries(data.map((row) => [row.permission_key, row.enabled])));
    }
    void loadPermissions();
    return () => { active = false; };
  }, [role]);

  function hasPermission(item: NavItem) {
    if (role === "super_admin") return true;
    if (permissions && Object.prototype.hasOwnProperty.call(permissions, item.permission)) return permissions[item.permission];
    return item.roles.includes(role) && defaultPermissionEnabled(role, item.permission);
  }

  return (
    <>
      {open && <button className="fixed inset-0 z-40 cursor-default bg-slate-950/55 backdrop-blur-[2px] lg:hidden" onClick={onClose} aria-label="Close navigation" />}
      <aside className={cn(
        "fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-slate-200/80 bg-white shadow-xl shadow-slate-900/5 transition-transform duration-300 dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0 lg:shadow-none",
        open ? "translate-x-0" : "-translate-x-full"
      )}>
        <div className="relative flex items-center justify-between overflow-hidden border-b border-white/10 bg-gradient-to-br from-navy-950 via-navy-900 to-navy-800 px-5 py-5">
          <div className="pointer-events-none absolute -right-8 -top-12 h-36 w-36 rounded-full border border-brand-300/10" />
          <div className="pointer-events-none absolute -right-2 -top-7 h-24 w-24 rounded-full border border-brand-300/10" />
          <Link href="/dashboard" className="relative flex items-center gap-3" onClick={onClose}>
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white p-1.5 shadow-lg ring-2 ring-brand-400/80">
              <Image src="/school-logo.png" alt="KN/Kilinochchi Central College crest" width={34} height={34} className="h-full w-full object-contain" priority />
            </div>
            <div className="leading-tight">
              <p className="text-sm font-bold tracking-wide text-white">KNCC RFID</p>
              <p className="mt-1 text-[10px] font-medium tracking-wide text-brand-200">KILINOCHCHI CENTRAL COLLEGE</p>
            </div>
          </Link>
          <button onClick={onClose} className="relative rounded-lg p-1.5 text-slate-300 transition hover:bg-white/10 hover:text-white lg:hidden" aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter((item) => item.roles.includes(role) && hasPermission(item));
            if (items.length === 0) return null;
            return (
              <div key={section.title}>
                <p className="px-3 pb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500">{section.title}</p>
                <div className="space-y-1">
                  {items.map((item) => {
                    const active = pathname === item.href || pathname.startsWith(item.href + "/");
                    const Icon = item.icon;
                    return (
                      <Link key={item.href} href={item.href} onClick={onClose}
                        className={cn(
                          "group relative flex items-center gap-3 overflow-hidden rounded-xl px-3 py-2.5 text-[13px] font-semibold transition-all duration-200",
                          active
                            ? "bg-brand-50 text-navy-900 shadow-sm ring-1 ring-brand-200/70 dark:bg-brand-950/45 dark:text-brand-200 dark:ring-brand-900/70"
                            : "text-slate-600 hover:translate-x-0.5 hover:bg-slate-100 hover:text-navy-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                        )}
                      >
                        {active && <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-brand-500" />}
                        <Icon className={cn("h-[18px] w-[18px] shrink-0 transition-colors", active ? "text-brand-700 dark:text-brand-300" : "text-slate-400 group-hover:text-navy-700 dark:group-hover:text-brand-300")} />
                        <span>{item.label}</span>
                        {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-brand-500" />}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          <p className="text-[10px] font-medium tracking-wide text-slate-400">KNCC ATTENDANCE MANAGEMENT</p>
          <p className="mt-0.5 text-[10px] text-slate-400">Secure · Reliable · Connected</p>
        </div>
      </aside>
    </>
  );
}
