import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = join(process.cwd(), "supabase", "migrations");

const migrations = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));

const tablesWithoutDomainData = new Set([
  "profiles",
  "account_invitations",
  "member_presence",
  "pending_message_statuses",
  // Telesure fork (migration 900): every account gets a subscription row
  // at creation, so it can't signal "this account holds data". It
  // cascades away with an empty account a joining user leaves behind.
  "account_subscriptions",
  // Telesure fork (migration 902): wallet bookkeeping. A personal
  // account with charges would also hold messages/contacts, which the
  // function already checks; the wallet rows themselves can't exist
  // without those, so they add no separate "has data" signal.
  "account_wallets",
  "wallet_transactions",
  "message_charges",
  // Telesure fork (migration 903): payment records for a client account;
  // a personal account left behind by a joining user has none.
  "payment_orders",
  // Telesure fork (migration 904): billing details and tax invoices of a
  // client account; tied to its payments, like payment_orders.
  "account_billing_profiles",
  "invoices",
  // Telesure fork (migration 905): saved audience filters. A segment only
  // points at tags, custom fields and broadcasts (already checked), so a
  // personal account with nothing else has nothing a segment could reach.
  "contact_segments",
  // Telesure fork (migration 906): short-link click records. Only ever
  // written when a template is sent, so an account without messages
  // (already checked) has none.
  "tracked_links",
  // Telesure fork (migration 908): store integrations. A connection is
  // settings that can be re-created by reconnecting the store (its keys
  // live in Shopify/WooCommerce); orders and checkouts are copies of
  // store data that point at contacts, which the function already checks.
  "store_connections",
  "store_orders",
  "store_checkouts",
  // Telesure fork (migration 909): WhatsApp Forms. A form is a
  // definition that can be rebuilt; its responses point at contacts and
  // conversations, which the function already checks.
  "whatsapp_forms",
  "form_responses",
  // Telesure fork (migration 910): ad conversion settings and the queue
  // of events for Meta. Events only exist for contacts and deals, which
  // the function already checks.
  "ad_conversion_settings",
  "conversion_events",
  // Telesure fork (migration 911): the webhook outbox is a short-lived
  // delivery queue, and incoming webhooks are settings that can be
  // re-created; neither holds customer data of its own.
  "webhook_outbox",
  "inbound_webhooks",
  // Telesure fork (migration 912): CRM connections, their keys, record
  // links and the sync queue are integration settings and caches; the
  // data itself lives in the client's CRM.
  "crm_connections",
  "crm_connection_secrets",
  "crm_links",
  "crm_sync_queue",
  // Telesure fork (migration 914): push devices and alert switches belong
  // to the person, not the workspace; a new device re-subscribes.
  "push_subscriptions",
  "notification_preferences",
  // Telesure fork (migration 915): support settings are re-created on
  // first save; ratings belong to the account's own conversations.
  "account_support_settings",
  "conversation_ratings",
  // Telesure fork (migration 916): custom roles are workspace settings
  // (a joining member gets none); the audit log stays with the workspace.
  "account_roles",
  "audit_log",
  // Telesure fork (migration 918): WABA move history stays with the workspace.
  "whatsapp_moves",
  // Telesure fork (migration 919): teams are workspace settings, not data.
  "teams",
  "team_members",
  // Telesure fork (migration 920): online time follows the workspace.
  "agent_online_seconds",
  // Telesure fork (migration 921): AI sources/actions are workspace settings.
  "ai_knowledge_sources",
  "ai_actions",
  "ai_action_runs",
  // Telesure fork (migration 922): connect attempts are a support log.
  "embedded_signup_attempts",
  // Telesure fork (migration 925): drip sequences are workspace settings and history.
  "sequences",
  "sequence_steps",
  "sequence_enrollments",
  "sequence_sends",
  // Telesure fork (migration 926): WhatsApp links / widget and their clicks.
  "wa_links",
  "wa_link_clicks",
  // Telesure fork (migration 929): Coexistence webhook capture (server-only, short-lived).
  "coexistence_events",
]);

function accountScopedTables(): Set<string> {
  const tables = new Set<string>();
  const accountForeignKey = /\baccount_id\s+uuid\b[^,;]*references\s+(?:public\.)?accounts\s*\(\s*id\s*\)/i;
  const tableName = /(?:create\s+table(?:\s+if\s+not\s+exists)?|alter\s+table)\s+(?:public\.)?(\w+)/i;
  for (const { sql } of migrations) {
    for (const statement of sql.split(";")) {
      if (!accountForeignKey.test(statement)) continue;
      const match = statement.match(tableName);
      if (match) tables.add(match[1].toLowerCase());
    }
  }
  return tables;
}

function latestFunctionBody(functionName: string): string {
  const header = new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${functionName}\\s*\\(`, "i");
  const latest = migrations.filter(({ sql }) => header.test(sql)).at(-1);
  if (!latest) throw new Error(`${functionName} is not defined in any migration`);
  const start = latest.sql.search(header);
  const bodyStart = latest.sql.indexOf("$$", start);
  const bodyEnd = latest.sql.indexOf("$$", bodyStart + 2);
  return latest.sql.slice(bodyStart + 2, bodyEnd);
}

describe("redeem_invitation migration", () => {
  const body = latestFunctionBody("redeem_invitation");

  it("finds the account-scoped tables it is meant to guard", () => {
    const tables = accountScopedTables();
    expect(tables).toContain("contacts");
    expect(tables).toContain("api_keys");
    expect(tables).toContain("quick_replies");
  });

  it("checks every account-scoped table for data before deleting the old account", () => {
    const missing = [...accountScopedTables()]
      .filter((table) => !tablesWithoutDomainData.has(table))
      .filter((table) => !new RegExp(`from\\s+${table}\\s+where\\s+account_id\\s*=\\s*v_old_account_id`, "i").test(body));
    expect(missing).toEqual([]);
  });

  it("refuses when the old account has other members", () => {
    expect(body).toMatch(/from\s+profiles\s+where\s+account_id\s*=\s*v_old_account_id\s+and\s+user_id\s*<>\s*v_caller_id/i);
  });
});

describe("member RPC migrations", () => {
  it.each(["set_member_role", "remove_account_member", "transfer_account_ownership"])(
    "%s locks the caller and target profiles in user_id order",
    (functionName) => {
      expect(latestFunctionBody(functionName)).toMatch(
        /from\s+profiles\s+where\s+user_id\s+in\s*\(\s*auth\.uid\(\),\s*p_\w+\s*\)\s+order\s+by\s+user_id\s+for\s+update/i,
      );
    },
  );
});
