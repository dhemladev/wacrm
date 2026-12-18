"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { Conversation } from "@/types";

let targetPromise: Promise<number | null> | null = null;

/** The account's reply target (minutes), fetched once per page load. */
function loadReplyTarget(): Promise<number | null> {
  targetPromise ??= (async () => {
    const { data } = await createClient().from("accounts").select("reply_target_minutes").limit(1).maybeSingle();
    const v = Number((data as { reply_target_minutes?: number } | null)?.reply_target_minutes);
    return Number.isFinite(v) && v > 0 ? v : null;
  })();
  return targetPromise;
}

/** Minutes the customer has been waiting for a reply, or null when answered. */
export function waitingMinutes(c: Pick<Conversation, "status" | "last_inbound_at" | "last_reply_at">, now: number): number | null {
  if (c.status !== "open" || !c.last_inbound_at) return null;
  const inbound = Date.parse(c.last_inbound_at);
  if (c.last_reply_at && Date.parse(c.last_reply_at) >= inbound) return null;
  return Math.max(0, Math.floor((now - inbound) / 60_000));
}

/** Telesure R5: red "waiting 2h" chip once a chat passes the reply target. */
export function WaitingChip({ conversation }: { conversation: Conversation }) {
  const t = useTranslations("Inbox.waiting");
  const [target, setTarget] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void loadReplyTarget().then((v) => alive && setTarget(v));
    const tick = () => setNow(Date.now());
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  if (target === null || now === null) return null;
  const waited = waitingMinutes(conversation, now);
  if (waited === null || waited < target) return null;
  const label = waited >= 60 ? t("hours", { count: Math.floor(waited / 60) }) : t("minutes", { count: waited });
  return (
    <span className="rounded bg-red-500/15 px-1 text-[10px] font-medium text-red-400" title={t("title")}>
      {label}
    </span>
  );
}
