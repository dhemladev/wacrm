"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Clock, Loader2, Plus, Smile, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DAYS, normaliseWeekly, type Day, type Interval } from "@/lib/support/hours";

interface Settings {
  timezone: string;
  hours_enabled: boolean;
  weekly: Partial<Record<Day, Interval[]>>;
  holidays: string[];
  away_enabled: boolean;
  away_message: string;
  away_cooldown_hours: number;
  sla_enabled: boolean;
  sla_notify_admins: boolean;
  csat_enabled: boolean;
  csat_question: string;
}

const DEFAULTS: Settings = {
  timezone: "Asia/Kolkata",
  hours_enabled: false,
  weekly: {
    mon: [{ open: "09:30", close: "18:30" }],
    tue: [{ open: "09:30", close: "18:30" }],
    wed: [{ open: "09:30", close: "18:30" }],
    thu: [{ open: "09:30", close: "18:30" }],
    fri: [{ open: "09:30", close: "18:30" }],
    sat: [{ open: "10:00", close: "14:00" }],
    sun: [],
  },
  holidays: [],
  away_enabled: false,
  away_message: "Thanks for your message! We are closed right now and will reply as soon as we are back.",
  away_cooldown_hours: 12,
  sla_enabled: false,
  sla_notify_admins: true,
  csat_enabled: false,
  csat_question: "How did we do? Please rate your chat with us.",
};

const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"];

/** Telesure R5: business hours + away message, SLA alerts, CSAT. */
export function SupportSettings() {
  const t = useTranslations("Settings.support");
  const { accountId, canEditSettings } = useAuth();
  const [s, setS] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [holiday, setHoliday] = useState("");

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    createClient()
      .from("account_support_settings")
      .select("timezone, hours_enabled, weekly, holidays, away_enabled, away_message, away_cooldown_hours, sla_enabled, sla_notify_admins, csat_enabled, csat_question")
      .eq("account_id", accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (!alive) return;
        setS(data ? { ...DEFAULTS, ...(data as Settings), weekly: normaliseWeekly((data as Settings).weekly) } : DEFAULTS);
      });
    return () => {
      alive = false;
    };
  }, [accountId]);

  if (!s) return <Loader2 className="mt-6 size-4 animate-spin text-muted-foreground" />;
  const disabled = !canEditSettings;
  const patch = (p: Partial<Settings>) => setS({ ...s, ...p });
  const setDay = (d: Day, list: Interval[]) => patch({ weekly: { ...s.weekly, [d]: list } });

  async function save() {
    if (!accountId || !s) return;
    if (!s.away_message.trim() || !s.csat_question.trim()) {
      toast.error(t("emptyText"));
      return;
    }
    setSaving(true);
    const { error } = await createClient()
      .from("account_support_settings")
      .upsert({
        account_id: accountId,
        ...s,
        weekly: normaliseWeekly(s.weekly),
        away_cooldown_hours: Math.min(168, Math.max(1, Math.round(s.away_cooldown_hours || 12))),
        updated_at: new Date().toISOString(),
      });
    setSaving(false);
    if (error) toast.error(t("saveFailed"));
    else toast.success(t("saved"));
  }

  return (
    <div className="mt-6 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Clock className="size-4 text-primary" />
            {t("hoursTitle")}
          </CardTitle>
          <CardDescription>{t("hoursDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <label className="flex items-center justify-between gap-3">
            <span>{t("hoursEnabled")}</span>
            <Switch checked={s.hours_enabled} onCheckedChange={(v) => patch({ hours_enabled: v })} disabled={disabled} />
          </label>
          {s.hours_enabled && (
            <>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">{t("timezone")}</span>
                <select
                  value={s.timezone}
                  onChange={(e) => patch({ timezone: e.target.value })}
                  disabled={disabled}
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                >
                  {[...new Set([s.timezone, ...ZONES])].map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                {DAYS.map((d) => {
                  const list = s.weekly[d] ?? [];
                  return (
                    <div key={d} className="flex flex-wrap items-center gap-2">
                      <span className="w-12 text-muted-foreground">{t(`days.${d}`)}</span>
                      {list.length === 0 && <span className="text-xs text-muted-foreground">{t("closed")}</span>}
                      {list.map((i, idx) => (
                        <span key={idx} className="flex items-center gap-1">
                          <Input
                            type="time"
                            value={i.open}
                            disabled={disabled}
                            onChange={(e) => setDay(d, list.map((x, j) => (j === idx ? { ...x, open: e.target.value } : x)))}
                            className="h-8 w-28"
                          />
                          –
                          <Input
                            type="time"
                            value={i.close === "24:00" ? "23:59" : i.close}
                            disabled={disabled}
                            onChange={(e) => setDay(d, list.map((x, j) => (j === idx ? { ...x, close: e.target.value } : x)))}
                            className="h-8 w-28"
                          />
                          {!disabled && (
                            <Button size="icon" variant="ghost" onClick={() => setDay(d, list.filter((_, j) => j !== idx))} aria-label={t("remove")}>
                              <Trash2 className="size-3.5" />
                            </Button>
                          )}
                        </span>
                      ))}
                      {!disabled && list.length < 3 && (
                        <Button size="sm" variant="ghost" onClick={() => setDay(d, [...list, { open: "09:30", close: "18:30" }])}>
                          <Plus className="size-3.5" />
                          {t("addHours")}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="space-y-2">
                <p className="text-muted-foreground">{t("holidays")}</p>
                <div className="flex flex-wrap gap-1.5">
                  {s.holidays.map((h) => (
                    <button
                      key={h}
                      type="button"
                      disabled={disabled}
                      onClick={() => patch({ holidays: s.holidays.filter((x) => x !== h) })}
                      className="rounded-full border border-border px-2 py-0.5 text-xs"
                      title={t("remove")}
                    >
                      {h} ×
                    </button>
                  ))}
                </div>
                {!disabled && (
                  <div className="flex gap-2">
                    <Input type="date" value={holiday} onChange={(e) => setHoliday(e.target.value)} className="h-8 w-44" />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!holiday || s.holidays.includes(holiday)}
                      onClick={() => {
                        patch({ holidays: [...s.holidays, holiday].sort() });
                        setHoliday("");
                      }}
                    >
                      {t("addHoliday")}
                    </Button>
                  </div>
                )}
              </div>
              <label className="flex items-center justify-between gap-3 border-t border-border pt-3">
                <span>{t("awayEnabled")}</span>
                <Switch checked={s.away_enabled} onCheckedChange={(v) => patch({ away_enabled: v })} disabled={disabled} />
              </label>
              {s.away_enabled && (
                <>
                  <textarea
                    value={s.away_message}
                    onChange={(e) => patch({ away_message: e.target.value.slice(0, 1000) })}
                    disabled={disabled}
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  />
                  <div className="flex items-center gap-2 text-muted-foreground">
                    {t("awayCooldown")}
                    <Input
                      type="number"
                      min={1}
                      max={168}
                      value={s.away_cooldown_hours}
                      disabled={disabled}
                      onChange={(e) => patch({ away_cooldown_hours: Number(e.target.value) })}
                      className="h-8 w-20"
                    />
                    {t("hours")}
                  </div>
                  <p className="text-xs text-muted-foreground">{t("awayHint")}</p>
                </>
              )}
              <p className="text-xs text-muted-foreground">{t("conditionHint")}</p>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{t("slaTitle")}</CardTitle>
          <CardDescription>{t("slaDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <label className="flex items-center justify-between gap-3">
            <span>{t("slaEnabled")}</span>
            <Switch checked={s.sla_enabled} onCheckedChange={(v) => patch({ sla_enabled: v })} disabled={disabled} />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>{t("slaAdmins")}</span>
            <Switch checked={s.sla_notify_admins} onCheckedChange={(v) => patch({ sla_notify_admins: v })} disabled={disabled || !s.sla_enabled} />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Smile className="size-4 text-primary" />
            {t("csatTitle")}
          </CardTitle>
          <CardDescription>{t("csatDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <label className="flex items-center justify-between gap-3">
            <span>{t("csatEnabled")}</span>
            <Switch checked={s.csat_enabled} onCheckedChange={(v) => patch({ csat_enabled: v })} disabled={disabled} />
          </label>
          {s.csat_enabled && (
            <Input
              value={s.csat_question}
              onChange={(e) => patch({ csat_question: e.target.value.slice(0, 500) })}
              disabled={disabled}
            />
          )}
        </CardContent>
      </Card>

      {canEditSettings && (
        <Button onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          {t("save")}
        </Button>
      )}
    </div>
  );
}
