"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Menu, LogOut, ChevronDown, Sun, Moon, Monitor, Check } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { initials } from "@/lib/utils";
import { ROLE_LABELS, type Profile } from "@/types";
import { useThemePreference, type ThemePreference } from "@/components/theme/theme-provider";
import toast from "react-hot-toast";

const THEME_OPTIONS: { value: ThemePreference; label: string; description: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", description: "Follow your device setting", icon: Monitor },
  { value: "light", label: "Light", description: "Bright and clear", icon: Sun },
  { value: "dark", label: "Dark", description: "Low-light appearance", icon: Moon },
];

export function Topbar({ profile, onMenuClick }: { profile: Profile; onMenuClick: () => void }) {
  const [open, setOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const router = useRouter();
  const { theme, setTheme } = useThemePreference();

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    toast.success("Signed out");
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200/80 border-t-2 border-t-brand-500 bg-white/90 px-4 shadow-sm shadow-slate-900/[0.02] backdrop-blur-xl dark:border-slate-800 dark:bg-slate-900/90 sm:px-6">
      <button onClick={onMenuClick} className="rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-navy-800 lg:hidden dark:hover:bg-slate-800 dark:hover:text-brand-300" aria-label="Open menu">
        <Menu className="h-5 w-5" />
      </button>

      <div className="hidden lg:block">
        <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
          {new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        </p>
        <p className="text-[11px] text-slate-400">KNCC · RFID Attendance Management</p>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <div className="relative">
          <button
            type="button"
            onClick={() => { setThemeOpen((value) => !value); setOpen(false); }}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 shadow-sm transition hover:border-brand-300 hover:bg-brand-50 hover:text-navy-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-brand-700 dark:hover:bg-slate-800"
            aria-label="Choose appearance"
            aria-expanded={themeOpen}
          >
            {theme === "dark" ? <Moon className="h-4 w-4" /> : theme === "light" ? <Sun className="h-4 w-4" /> : <Monitor className="h-4 w-4" />}
            <span className="hidden sm:inline">Appearance</span>
          </button>
          {themeOpen && (
            <>
              <button className="fixed inset-0 z-10 cursor-default" onClick={() => setThemeOpen(false)} aria-label="Close appearance menu" />
              <div className="absolute right-0 z-20 mt-2 w-64 overflow-hidden rounded-2xl border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-900">
                <p className="px-3 pb-2 pt-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">Appearance</p>
                {THEME_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const active = theme === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => { setTheme(option.value); setThemeOpen(false); }}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${active ? "bg-brand-50 text-navy-900 dark:bg-brand-950/50 dark:text-brand-200" : "text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"}`}
                    >
                      <span className={`rounded-lg p-2 ${active ? "bg-brand-100 text-brand-700 dark:bg-brand-900 dark:text-brand-300" : "bg-slate-100 text-slate-500 dark:bg-slate-800"}`}><Icon className="h-4 w-4" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">{option.label}</span>
                        <span className="block text-xs text-slate-400">{option.description}</span>
                      </span>
                      {active && <Check className="h-4 w-4 text-emerald-600" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="relative">
          <button
            onClick={() => { setOpen((value) => !value); setThemeOpen(false); }}
            className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-expanded={open}
            aria-label="Open user menu"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-navy-800 to-navy-950 text-xs font-bold text-brand-200 shadow-sm ring-2 ring-brand-200/70 dark:ring-brand-900">
              {initials(profile.full_name)}
            </div>
            <div className="hidden text-left sm:block">
              <p className="text-sm font-semibold leading-tight text-slate-900 dark:text-slate-100">{profile.full_name}</p>
              <p className="mt-0.5 text-xs leading-tight text-slate-500 dark:text-slate-400">
                {profile.role ? ROLE_LABELS[profile.role] : "—"}
              </p>
            </div>
            <ChevronDown className="h-4 w-4 text-slate-400" />
          </button>

          {open && (
            <>
              <button className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} aria-label="Close user menu" />
              <div className="absolute right-0 z-20 mt-2 w-60 overflow-hidden rounded-2xl border border-slate-200 bg-white py-1 shadow-xl shadow-slate-900/10 dark:border-slate-800 dark:bg-slate-900">
                <div className="border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                  <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{profile.full_name}</p>
                  <p className="truncate text-xs text-slate-500 dark:text-slate-400">{profile.email}</p>
                  <span className="mt-2 inline-flex rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-800 dark:bg-brand-950 dark:text-brand-200">{profile.role ? ROLE_LABELS[profile.role] : "Account"}</span>
                </div>
                <button
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2 px-4 py-3 text-sm font-medium text-red-600 transition hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
