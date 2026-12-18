// Telesure R6: report rows → CSV (pure).
import type { AgentRow, BroadcastRow } from './data';

type Stats = { count: number; median_s: number | null; p90_s: number | null };
const paise = (p: number | null | undefined) => (p === null || p === undefined ? '' : (p / 100).toFixed(2));
const minutes = (s: number | null | undefined) => (s === null || s === undefined ? '' : Math.round(s / 60));

export function reportCsvRows(tab: string, data: unknown): { header: string[]; rows: unknown[][] } {
  if (tab === 'agents') {
    return {
      header: ['Agent', 'Chats', 'Messages sent', 'Median first reply (min)', 'Closed', 'Open now', 'Ratings', 'Happy %', 'Online (h)'],
      rows: (data as AgentRow[]).map((a) => [
        a.name,
        a.chats,
        a.messages,
        minutes(a.first_reply.median_s),
        a.closed,
        a.open_now,
        a.csat_count,
        a.csat_count ? Math.round((a.csat_happy / a.csat_count) * 100) : '',
        (a.online_seconds / 3600).toFixed(1),
      ]),
    };
  }
  if (tab === 'broadcasts') {
    return {
      header: ['Broadcast', 'Template', 'Created', 'Recipients', 'Sent', 'Delivered', 'Read', 'Replied', 'Clicked', 'Failed', 'Charged (INR)', 'Estimated (INR)'],
      rows: (data as BroadcastRow[]).map((b) => [
        b.name,
        b.template_name,
        b.created_at,
        b.total,
        b.sent,
        b.delivered,
        b.read,
        b.replied,
        b.clicked,
        b.failed,
        paise(b.charged_paise),
        paise(b.estimated_paise),
      ]),
    };
  }
  if (tab === 'teams') {
    const teams = data as { name: string; routing: string; members: number; queue_now: number; open_now: number; started: number; closed: number; wait: Stats }[];
    return {
      header: ['Team', 'Rule', 'Members', 'Waiting now', 'Open now', 'Chats started', 'Closed', 'Median wait (min)', 'P90 wait (min)'],
      rows: teams.map((t) => [t.name, t.routing, t.members, t.queue_now, t.open_now, t.started, t.closed, minutes(t.wait.median_s), minutes(t.wait.p90_s)]),
    };
  }
  const c = data as { daily: { day: string; started: number; closed: number; messages_in: number }[] };
  return {
    header: ['Day', 'Chats started', 'Closed', 'Customer messages'],
    rows: c.daily.map((d) => [d.day, d.started, d.closed, d.messages_in]),
  };
}
