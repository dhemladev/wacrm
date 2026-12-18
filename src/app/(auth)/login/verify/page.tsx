"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BrandMark } from "@/components/brand-mark";
import { safeNextPath } from "@/lib/auth/safe-next";

/** Telesure R5: second step of sign-in for users with two-factor login. */
function VerifyForm() {
  const t = useTranslations("Auth.verify2fa");
  const router = useRouter();
  const next = safeNextPath(useSearchParams().get("next"));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
    const factor = factors?.totp?.find((f) => f.status === "verified");
    if (listErr || !factor) {
      setBusy(false);
      setError(t("noFactor"));
      return;
    }
    const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: code.replace(/\s/g, ""),
    });
    if (verifyErr) {
      setBusy(false);
      setError(t("wrongCode"));
      return;
    }
    router.replace(next);
    router.refresh();
  }

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/login");
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="space-y-2 text-center">
        <BrandMark className="mx-auto" />
        <CardTitle className="flex items-center justify-center gap-2">
          <ShieldCheck className="size-5 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={verify} className="space-y-3">
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={8}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-label={t("codeLabel")}
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
          <Button type="submit" className="w-full" disabled={busy || code.replace(/\s/g, "").length < 6}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {t("verify")}
          </Button>
          <button type="button" onClick={() => void signOut()} className="w-full text-center text-xs text-muted-foreground hover:text-foreground">
            {t("signOut")}
          </button>
        </form>
      </CardContent>
    </Card>
  );
}

export default function VerifyTwoFactorPage() {
  return (
    <Suspense>
      <VerifyForm />
    </Suspense>
  );
}
