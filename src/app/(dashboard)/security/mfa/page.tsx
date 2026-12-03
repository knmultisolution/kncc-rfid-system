"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { ShieldCheck, Smartphone, Loader2, LockKeyhole, RefreshCw } from "lucide-react";
import toast from "react-hot-toast";

export default function SuperAdminMfaPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [factorId, setFactorId] = useState("");
  const [qrCode, setQrCode] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<"setup" | "verify">("setup");

  useEffect(() => {
    let active = true;
    async function load() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace("/login"); return; }
      const { data: profile } = await supabase.from("profiles").select("role, status").eq("id", user.id).maybeSingle();
      if (profile?.role !== "super_admin" || profile.status !== "approved") { router.replace("/dashboard"); return; }
      const [{ data: assurance }, { data: factors, error }] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);
      if (!active) return;
      if (assurance?.currentLevel === "aal2") { router.replace("/dashboard"); return; }
      if (error) {
        toast.error(error.message);
        setLoading(false);
        return;
      }
      const totp = factors?.totp ?? [];
      const usable = totp.find((factor: any) => factor.status === "verified") ?? totp.find((factor: any) => factor.status === "unverified");
      if (usable) {
        setFactorId(usable.id);
        setStage("verify");
      }
      setLoading(false);
    }
    void load();
    return () => { active = false; };
  }, [router]);

  async function beginSetup() {
    setWorking(true);
    const supabase = createClient();
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "KNCC Super Admin Authenticator" });
    setWorking(false);
    if (error || !data) {
      toast.error(error?.message || "Could not start authenticator setup.");
      return;
    }
    setFactorId(data.id);
    setQrCode(data.totp.qr_code);
    setSecret(data.totp.secret);
    setStage("verify");
    toast.success("Authenticator setup started. Scan the QR code.");
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault();
    if (!factorId || !/^\d{6}$/.test(code)) {
      toast.error("Enter the 6-digit authenticator code.");
      return;
    }
    setWorking(true);
    const supabase = createClient();
    const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId });
    if (challengeError || !challenge) {
      setWorking(false);
      toast.error(challengeError?.message || "Could not verify the authenticator challenge.");
      return;
    }
    const { error } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
    setWorking(false);
    if (error) {
      toast.error(error.message || "The code is not valid. Try the newest code from your authenticator.");
      return;
    }
    toast.success("Super Admin two-factor authentication is enabled.");
    router.replace("/dashboard");
    router.refresh();
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-xl items-center px-3 py-8">
      <section className="card w-full p-5 sm:p-8">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-300">
          <ShieldCheck className="h-7 w-7" />
        </div>
        <h1 className="text-center text-xl font-bold text-slate-900 dark:text-white">Secure Super Admin Account</h1>
        <p className="mt-2 text-center text-sm text-slate-500">Two-factor authentication is mandatory for every Super Admin account. Use an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password.</p>

        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-7 w-7 animate-spin text-brand-600" /></div>
        ) : stage === "setup" ? (
          <div className="mt-6 rounded-xl border border-brand-200 bg-brand-50/70 p-4 dark:border-brand-900 dark:bg-brand-950/20">
            <div className="flex items-center gap-3"><Smartphone className="h-5 w-5 text-brand-700 dark:text-brand-300" /><p className="text-sm font-semibold">Step 1 – Connect an authenticator app</p></div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Install an authenticator app on your phone. Then select the button below to create your secure KNCC account code.</p>
            <button className="btn-primary mt-4 w-full" onClick={() => void beginSetup()} disabled={working}>
              {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />} Enable two-factor authentication
            </button>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            {qrCode && (
              <div className="rounded-xl border border-slate-200 p-4 text-center dark:border-slate-700">
                <p className="mb-3 text-sm font-semibold">Step 1 – Scan this QR code</p>
                <div className="mx-auto flex h-52 w-52 items-center justify-center overflow-hidden rounded-lg bg-white p-2">
                  {/* Supabase returns a data URI for its TOTP QR code. */}
                  <img src={qrCode} alt="Authenticator setup QR code" className="h-full w-full object-contain" />
                </div>
                {secret && <div className="mt-3 text-left"><p className="text-xs text-slate-500">Manual setup key</p><p className="mt-1 break-all rounded-lg bg-slate-100 p-3 font-mono text-sm text-slate-800 dark:bg-slate-800 dark:text-slate-100">{secret}</p></div>}
              </div>
            )}
            <form onSubmit={verifyCode} className="space-y-3">
              <div>
                <label className="label">Step {qrCode ? "2" : "1"} – Enter the 6-digit code</label>
                <input className="input text-center font-mono text-xl tracking-[0.45em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={working || code.length !== 6}>
                {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Verify and secure account
              </button>
            </form>
            {!qrCode && <p className="text-center text-xs text-slate-500">Use the current code displayed in your registered authenticator app.</p>}
            <button type="button" className="btn-ghost w-full" onClick={() => { setStage("setup"); setQrCode(""); setSecret(""); setFactorId(""); setCode(""); }}>
              <RefreshCw className="h-4 w-4" /> Start setup again
            </button>
          </div>
        )}
        <p className="mt-6 text-center text-xs text-slate-400">Only the verified Super Admin can access protected administration screens. Keep your authenticator app and recovery method secure.</p>
      </section>
    </div>
  );
}
