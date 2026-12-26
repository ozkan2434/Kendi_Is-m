import type { Migration } from '../../../packages/core/db.ts';
export const migrations: Migration[] = [{ id: '001-ilk', sql: `
CREATE TABLE agents(id text PRIMARY KEY, name text NOT NULL, paused boolean NOT NULL DEFAULT false, created_by text NOT NULL DEFAULT 'yonetici', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE tasks(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, agent text NOT NULL REFERENCES agents(id), kind text NOT NULL, title text NOT NULL, input jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','blocked','canceled')), priority int NOT NULL DEFAULT 5, attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(), parent_id bigint REFERENCES tasks(id), created_by text NOT NULL, result jsonb, error text, review text, created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, finished_at timestamptz);
CREATE INDEX ON tasks(status, run_after, priority); CREATE INDEX ON tasks(kind, created_at DESC);
CREATE TABLE task_deps(task_id bigint NOT NULL REFERENCES tasks(id), dep_id bigint NOT NULL REFERENCES tasks(id), PRIMARY KEY(task_id,dep_id));
CREATE TABLE tool_calls(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, task_id bigint NOT NULL REFERENCES tasks(id), agent text NOT NULL, tool text NOT NULL, input text NOT NULL DEFAULT '', ok boolean NOT NULL, output text NOT NULL DEFAULT '', ms int NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON tool_calls(task_id);
CREATE TABLE messages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, from_agent text NOT NULL, to_agent text NOT NULL, task_id bigint REFERENCES tasks(id), body text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE decisions(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, agent text NOT NULL, title text NOT NULL, reason text NOT NULL, data jsonb NOT NULL DEFAULT '{}', task_id bigint, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE memories(agent text NOT NULL REFERENCES agents(id), key text NOT NULL, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(agent,key));
CREATE TABLE opportunities(id text PRIMARY KEY, name text NOT NULL, model text NOT NULL, scores jsonb NOT NULL, total double precision NOT NULL, reason text NOT NULL, risk text NOT NULL, status text NOT NULL DEFAULT 'aday', at timestamptz NOT NULL DEFAULT now());
CREATE TABLE products(id text PRIMARY KEY, name text NOT NULL, opportunity_id text REFERENCES opportunities(id), url text NOT NULL, stage text NOT NULL, detail text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE backlog(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text NOT NULL UNIQUE, title text NOT NULL, why text NOT NULL, score int NOT NULL, status text NOT NULL DEFAULT 'acik', updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE snapshots(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, data jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE costs(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, day date NOT NULL DEFAULT current_date, category text NOT NULL, amount double precision NOT NULL CHECK (amount >= 0), currency text NOT NULL, note text NOT NULL DEFAULT '', recurring boolean NOT NULL DEFAULT false, source text NOT NULL DEFAULT 'elle', at timestamptz NOT NULL DEFAULT now());
CREATE TABLE security_events(fingerprint text PRIMARY KEY, severity text NOT NULL, title text NOT NULL, detail text NOT NULL, first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz);
CREATE TABLE approvals(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, agent text NOT NULL, action text NOT NULL, title text NOT NULL, detail text NOT NULL, payload jsonb NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'bekliyor' CHECK (status IN ('bekliyor','onaylandi','reddedildi')), key text UNIQUE, result text, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz);
CREATE TABLE sessions(hash text PRIMARY KEY, expires_at timestamptz NOT NULL, ip text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE panel_log(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, action text NOT NULL, detail text NOT NULL DEFAULT '', ip text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now());
` }];
