"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Wand2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

interface Run {
  id: string;
  action: string;
  ok: boolean;
  summary: string | null;
  created_at: string;
}

/**
 * Telesure R6: what the AI agent did in this chat (looked up an order,
 * saved a lead, handed off…). Shows the last few actions, newest first.
 * `refreshKey` changes when new messages arrive.
 */
export function AiActionRuns({ conversationId, refreshKey }: { conversationId: string; refreshKey: number }) {
  const t = useTranslations("Inbox.aiActions");
  const [runs, setRuns] = useState<Run[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data } = await createClient()
        .from("ai_action_runs")
        .select("id, action, ok, summary, created_at")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(3);
      if (alive) setRuns((data as Run[] | null) ?? []);
    })();
    return () => {
      alive = false;
    };
  }, [conversationId, refreshKey]);

  if (runs.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground sm:px-4">
      <span className="flex items-center gap-1 font-medium text-foreground">
        <Wand2 className="h-3 w-3 text-primary" />
        {t("title")}
      </span>
      {runs.map((r) => (
        <span key={r.id} className={cn("truncate", !r.ok && "text-amber-400")} title={new Date(r.created_at).toLocaleString()}>
          {r.summary || r.action}
        </span>
      ))}
    </div>
  );
}
