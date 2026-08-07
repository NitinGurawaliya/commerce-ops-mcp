# Order Ops Investigator

Remotely hosted **MCP server** for ecommerce ops: diagnose cross-system order mismatches (payment vs order vs fulfillment), pull evidence, and apply **only** two allowlisted order-record fixes under atomic + idempotent guardrails.

**Client status:** DiligenceAI approved the resolution boundary, safety/retries, and PostgreSQL architecture — **implementation in progress**.

> Full design + build phases: see [`plan.md`](./plan.md) (single knowledge source).

---

## What it does

1. **`investigate_order`** — Deterministic diagnosis across payment, order, and fulfillment (not raw lookups for the model to reinterpret).
2. **Resources** — Event timeline, customer profile, open incidents.
3. **`confirm_and_apply`** — After human confirmation in conversation: only `reconcile_order_paid` or `place_order_on_hold`, with exact preconditions, atomic order+audit transaction, fulfillment guard, and idempotent token replay.

Payment and fulfillment stay **diagnostic / escalation-only** — never mutated by the MCP.

---

## Stack

| Piece | Choice |
|-------|--------|
| Language | TypeScript |
| MCP | `@modelcontextprotocol/sdk` v1.x, Streamable HTTP |
| HTTP | Express |
| Validation | Zod |
| Data | Prisma 6 + **PostgreSQL** (enums + SQL invariants) |
| Tests | Vitest |
| Demo | MCP Inspector |
| Host | Railway |

---

## Resolution boundary (approved)

| System | MCP may mutate? |
|--------|-----------------|
| Payment | No |
| Fulfillment | No |
| Order record | Only `reconcile_order_paid` and `place_order_on_hold` |

- **Atomic:** order status update + audit event in one `$transaction` (audit fail → full rollback).
- **Idempotent:** same token returns prior outcome — no second mutation/audit.
- **Hold guard:** if fulfillment ≠ `unfulfilled`, downgrade to escalation-only (no order hold).

---

## MCP surface

| Kind | Name |
|------|------|
| Tool | `investigate_order` |
| Tool | `confirm_and_apply` |
| Resource | `orderops://orders/{id}` |
| Resource | `orderops://orders/{id}/events` |
| Resource | `orderops://customers/{id}` |
| Resource | `orderops://incidents/open` |
| Prompt | `investigate_order_ops` |

---

## Build status

| Phase | Status |
|-------|--------|
| 1 Scaffold (HTTP + MCP stub) | Done |
| 2 Apply hardening tests | **Next** |
| 3 Seed scenarios | Pending |
| 4 Diagnosis engine | Pending |
| 5 MCP tools / resources / prompt | Pending |
| 6 Railway + Postgres deploy | Pending |
| 7 Submission (Loom, worklog, finalize README) | Pending |

Details and acceptance criteria: [`plan.md`](./plan.md) §8.

---

## Local setup (current)

```bash
npm install
cp .env.example .env   # or edit .env — set DATABASE_URL to Postgres
npx prisma generate
npx prisma db push
# after push, apply SQL invariants:
#   psql "$DATABASE_URL" -f prisma/sql/order_paid_requires_captured.sql
npm run start
```

- Health: `GET http://127.0.0.1:3000/health`
- MCP: `POST http://127.0.0.1:3000/mcp` (Streamable HTTP; connect MCP Inspector here)

```env
DATABASE_URL="postgresql://USER:PASS@localhost:5432/order_ops?schema=public"
PORT=3000
HOST=127.0.0.1
```

---

## Out of scope

Frontend · auth · full commerce backend · real payment/carrier APIs · CI/CD · mutating payment or fulfillment.

---

## Submission (Phase 7 — TBD)

Will include: hosted MCP URL, repo, this README (finalized), focused tests, AI worklog, 4–5 min Loom via MCP Inspector. Material updates go in the DiligenceAI email thread.
