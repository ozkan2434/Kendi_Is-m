import type { Migration } from '../../../packages/core/db.ts';
// Tutarlar kuruş (bigint), oranlar baz puan (int, 10000 = %100). Her iş tablosunda org_id bulunur.
export const migrations: Migration[] = [{
  id: '001-ilk', sql: `
CREATE TABLE users(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, name text NOT NULL, password_hash text NOT NULL,
  locale text NOT NULL DEFAULT 'tr', email_verified_at timestamptz, failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE orgs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, tax_no text NOT NULL DEFAULT '', tax_office text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', email text NOT NULL DEFAULT '', iban text NOT NULL DEFAULT '',
  quote_prefix text NOT NULL DEFAULT 'TKF', quote_seq int NOT NULL DEFAULT 0, default_terms text NOT NULL DEFAULT '',
  valid_days int NOT NULL DEFAULT 7, followup_days int NOT NULL DEFAULT 2, margin_alert_bps int NOT NULL DEFAULT 300,
  plan text NOT NULL DEFAULT 'ekip', plan_status text NOT NULL DEFAULT 'trial' CHECK (plan_status IN ('trial','active','past_due','canceled')),
  trial_ends_at timestamptz NOT NULL DEFAULT now() + interval '14 days', period_end timestamptz, provider_sub text,
  is_demo boolean NOT NULL DEFAULT false, source text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE memberships(
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','sales','viewer')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,user_id));
CREATE TABLE sessions(
  hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  ip text NOT NULL DEFAULT '', ua text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL);
CREATE TABLE tokens(
  hash text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('verify','reset','invite')), user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid REFERENCES orgs(id) ON DELETE CASCADE, email text NOT NULL, role text, expires_at timestamptz NOT NULL, used_at timestamptz);
CREATE TABLE customers(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, name text NOT NULL,
  contact text NOT NULL DEFAULT '', email text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', tax_no text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '', notes text NOT NULL DEFAULT '', archived boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON customers(org_id, name);
CREATE TABLE products(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, code text NOT NULL DEFAULT '',
  name text NOT NULL, unit text NOT NULL DEFAULT 'adet', cost bigint NOT NULL DEFAULT 0, cost_currency text NOT NULL DEFAULT 'TRY',
  markup_bps int NOT NULL DEFAULT 2500, vat_rate int NOT NULL DEFAULT 20, archived boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON products(org_id, name);
CREATE TABLE quotes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, number text NOT NULL, revision int NOT NULL DEFAULT 0,
  parent_id uuid REFERENCES quotes(id) ON DELETE SET NULL, customer_id uuid NOT NULL REFERENCES customers(id), owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT '', currency text NOT NULL DEFAULT 'TRY', lang text NOT NULL DEFAULT 'tr',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','viewed','accepted','declined','expired','superseded')),
  valid_until date NOT NULL, discount_bps int NOT NULL DEFAULT 0, notes text NOT NULL DEFAULT '', terms text NOT NULL DEFAULT '',
  subtotal bigint NOT NULL DEFAULT 0, discount bigint NOT NULL DEFAULT 0, vat bigint NOT NULL DEFAULT 0, total bigint NOT NULL DEFAULT 0,
  rates jsonb NOT NULL DEFAULT '{}', sent_margin_bps int, now_margin_bps int, margin_alert boolean NOT NULL DEFAULT false,
  public_token text NOT NULL UNIQUE, sent_at timestamptz, first_viewed_at timestamptz, last_viewed_at timestamptz, view_count int NOT NULL DEFAULT 0,
  decided_at timestamptz, evidence jsonb, snooze_until date, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(org_id, number, revision));
CREATE INDEX ON quotes(org_id, status, created_at DESC);
CREATE TABLE quote_items(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), quote_id uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE, pos int NOT NULL,
  name text NOT NULL, unit text NOT NULL DEFAULT 'adet', qty double precision NOT NULL, price bigint NOT NULL, cost bigint NOT NULL DEFAULT 0,
  cost_currency text NOT NULL DEFAULT 'TRY', vat_rate int NOT NULL DEFAULT 20);
CREATE INDEX ON quote_items(quote_id, pos);
CREATE TABLE quote_events(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, quote_id uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE, kind text NOT NULL,
  actor text NOT NULL DEFAULT '', meta jsonb NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON quote_events(quote_id, at);
CREATE TABLE rates(day date NOT NULL, currency text NOT NULL, rate double precision NOT NULL CHECK (rate > 0), source text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(day,currency));
CREATE TABLE org_rates(org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, currency text NOT NULL, rate double precision NOT NULL CHECK (rate > 0),
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,currency));
CREATE TABLE orders(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, ref text NOT NULL UNIQUE, plan text NOT NULL,
  period text NOT NULL CHECK (period IN ('monthly','yearly')), net bigint NOT NULL, vat bigint NOT NULL, total bigint NOT NULL, method text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','canceled','refunded')), provider_ref text UNIQUE, paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE webhook_events(id text PRIMARY KEY, kind text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE emails(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, org_id uuid REFERENCES orgs(id) ON DELETE CASCADE, to_addr text NOT NULL, subject text NOT NULL, body text NOT NULL,
  reply_to text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')), attempts int NOT NULL DEFAULT 0,
  error text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz);
CREATE TABLE tickets(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid REFERENCES orgs(id) ON DELETE CASCADE, email text NOT NULL, kind text NOT NULL DEFAULT 'destek',
  subject text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')), created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE ticket_messages(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, author text NOT NULL, body text NOT NULL,
  at timestamptz NOT NULL DEFAULT now());
CREATE TABLE leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, name text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
  consent_at timestamptz NOT NULL DEFAULT now(), consent_text text NOT NULL, unsubscribed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE audit_logs(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, org_id uuid REFERENCES orgs(id) ON DELETE CASCADE, user_id uuid, action text NOT NULL,
  target text NOT NULL DEFAULT '', ip text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON audit_logs(org_id, at DESC);
CREATE TABLE events(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, path text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
  org_id uuid REFERENCES orgs(id) ON DELETE CASCADE, visitor text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON events(name, at);
CREATE TABLE errors(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, message text NOT NULL, stack text NOT NULL DEFAULT '', path text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now());
CREATE TABLE api_keys(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, name text NOT NULL, hash text NOT NULL UNIQUE,
  prefix text NOT NULL, last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
` }];
