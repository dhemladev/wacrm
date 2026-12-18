"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";

/** Telesure R4: send a published WhatsApp Form into this conversation. */
export function SendFormDialog({
  open,
  onOpenChange,
  conversationId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
}) {
  const t = useTranslations("Inbox.composer.form");
  const [forms, setForms] = useState<{ id: string; name: string }[] | null>(null);
  const [formId, setFormId] = useState("");
  const [body, setBody] = useState("");
  const [cta, setCta] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    createClient()
      .from("whatsapp_forms")
      .select("id, name")
      .eq("status", "published")
      .order("name")
      .then(({ data }) => {
        if (!alive) return;
        const list = (data as { id: string; name: string }[] | null) ?? [];
        setForms(list);
        setFormId((cur) => cur || list[0]?.id || "");
      });
    return () => {
      alive = false;
    };
  }, [open]);

  async function send() {
    if (!formId) return;
    setSending(true);
    try {
      const res = await fetch(`/api/forms/${formId}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, bodyText: body, cta }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? t("failed"));
      toast.success(t("sent"));
      onOpenChange(false);
      setBody("");
      setCta("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        {forms === null ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : forms.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <div className="space-y-3">
            <select
              value={formId}
              onChange={(e) => setFormId(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
            >
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("bodyPlaceholder")}
              maxLength={1024}
            />
            <Input value={cta} onChange={(e) => setCta(e.target.value)} placeholder={t("ctaPlaceholder")} maxLength={30} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button disabled={!formId || sending} onClick={() => void send()}>
            {sending && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
