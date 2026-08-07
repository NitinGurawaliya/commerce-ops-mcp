# Order Ops Investigator — Final Plan & Build Phases

> **Status: CLIENT-APPROVED — implement now**  
> DiligenceAI approved resolution boundary, safety/retries, and data/architecture (2026-08).  
> Single source of truth for product design, architecture, and build order.  
> Do not diverge without updating this file and notifying the client thread.

---

## 0. Client approval (locked)

| Area | Client verdict |
|------|----------------|
| Resolution boundary | Two named order-record actions; payment & fulfillment diagnostic/escalation-only — **aligned** |
| Safety and retries | Exact apply-time preconditions, atomic order+audit, fulfillment guard, replay — **aligned** |
| Data and architecture | PostgreSQL, defined statuses, schema-level invariants — **aligned** |
| Proceed | **Yes — implementation approved** |
| Communication | Material updates and completed submission stay in the client email thread |

---

## 1. Locked product

| Item | Decision |
|------|----------|
| Problem | Cross-system order-state mismatch (payment vs order vs fulfillment) |
| User | Ops/support agent on escalated or stuck orders |
| Product | Remotely hosted MCP — diagnosis + evidence + narrowly allowlisted apply |
| Host | Railway (app + PostgreSQL) |
| Demo client | MCP Inspector only (Loom) |
| Auth / frontend / full commerce backend | Out of scope |

### Why MCP is central (not thin lookups)

Diagnosis and guarded apply live **inside** the MCP as deterministic, testable logic — not flat `get order / payment / fulfillment` tools for the model to invent reasoning.

---

## 2. Resolution boundary (client-approved)

| System | Diagnose | Mutate via MCP |
|--------|----------|----------------|
| Payment | Yes | **Never** (diagnose / escalate only) |
| Fulfillment | Yes | **Never** (no tracking, requeue, reroute, cancel, address, post-dispatch) |
| Order SoR | Yes | **Only** the two allowlisted actions below |

### Allowlisted mutations (exactly two)

#### `reconcile_order_paid`

- **Preconditions:** `payment.status === captured` AND `order.status === pending`
- **Effect:** order → `paid` + audit event in **one `$transaction`**
- **Never:** write payment or fulfillment

#### `place_order_on_hold`

- **Exact preconditions:** `payment.status ∈ {failed, voided}` AND `order.status ∈ {processing, paid}`
- **Fulfillment guard:** if `fulfillment.status !== unfulfilled` → **escalation_only** (audit event only, **no** order-status write)
- **Else effect:** order → `on_hold` + audit in **one `$transaction`**
- **Never:** write payment or fulfillment

### Non-mutating recommendations

`escalate_payment_review` · `escalate_fulfillment_manual` · `explained_by_incident` · `no_action`

### Apply outcomes (no “committed partial mutation”)

| Outcome | Meaning |
|---------|---------|
| `applied` | Transaction committed (order + audit) |
| `idempotent_replay` | Same token already applied — return prior `outcomeJson`, no second write |
| `escalation_only` | Hold blocked by fulfillment in motion — audit/escalation only |
| `rejected` | Preconditions failed or transaction rolled back — order unchanged |

**Failure model:** If audit write fails inside the transaction, **roll back the order update**. Never leave a committed order mutation without its audit event.

**Idempotency:** Lookup prior `OrderEvent` by `token` + action type with `outcomeJson`. Replay that outcome.

**Confirmation honesty:** Tokens give expiry + idempotent replay. They do **not** protocol-enforce human review — tool descriptions require the agent to obtain explicit user approval before `confirm_and_apply`. Document this tradeoff in the final README/worklog.

---

## 3. End-to-end workflow

```mermaid
sequenceDiagram
  participant Ops as Ops + Inspector
  participant MCP as Order Ops MCP
  participant DB as PostgreSQL

  Ops->>MCP: investigate_order(orderId)
  MCP->>DB: read payment + order + fulfillment
  MCP-->>Ops: diagnosis + apply OR escalate/none

  Ops->>MCP: read resources (events / customer / incidents)
  MCP-->>Ops: evidence

  alt allowlisted apply
    Ops->>MCP: confirm_and_apply(token, action)
    MCP->>MCP: idempotent replay? / preconditions / fulfillment guard
    MCP->>DB: $transaction or escalation-only audit
    MCP-->>Ops: applied | idempotent_replay | escalation_only | rejected
  else escalate / none
    Note over Ops: no order mutation
  end
```

### Seed / demo scenarios

| ID | Case | Result |
|----|------|--------|
| A | Payment captured, order pending | `reconcile_order_paid` |
| B | Fulfilled/shipped, missing tracking | escalate only |
| C | Payment failed/voided, order processing/paid, fulfillment unfulfilled | `place_order_on_hold` |
| C2 | Same as C, fulfillment picking/shipped/… | `escalation_only` |
| D | Healthy | `no_action` |
| E | Explained by open incident | `explained_by_incident` |
| F | `Order.flakyApply` | audit fail → full rollback |

---

## 4. System architecture

```mermaid
flowchart TB
  subgraph Client
    AI[MCP Inspector]
  end

  subgraph Railway
    HTTP[Express + Streamable HTTP]
    MCP[MCP Server]
    Tools[investigate_order + confirm_and_apply]
    Res[4 resources]
    Prompt[investigate_order_ops]
    Diag[Diagnosis engine]
    Guard[Allowlist + exact preconditions + fulfillment guard]
    Apply[Atomic apply / escalation-only]
    DB[(PostgreSQL + Prisma enums)]
  end

  AI -->|/mcp| HTTP --> MCP
  MCP --> Tools & Res & Prompt
  Tools --> Diag --> DB
  Tools --> Guard --> Apply --> DB
  Res --> DB
```

| Layer | Responsibility |
|-------|----------------|
| Transport | Express + Streamable HTTP (`/mcp`, `/health`) |
| MCP surface | 2 tools, 4 resources, 1 prompt |
| Diagnosis | Deterministic cross-system rules (unit-tested) |
| Guardrails | Allowlist, exact states, fulfillment guard, refuse unknown actions |
| Apply | Order + audit only; atomic; idempotent token replay |
| Data | PostgreSQL enums, SQL checks, paid⇒captured trigger |

**Stack:** TypeScript · `@modelcontextprotocol/sdk` v1.x · Express · Zod · Prisma 6 · PostgreSQL · Vitest · MCP Inspector · Railway

---

## 5. MCP surface (final)

| Kind | Name | Role |
|------|------|------|
| Tool | `investigate_order` | Diagnosis + recommendation; token only if `kind === apply` |
| Tool | `confirm_and_apply` | Token + confirm → allowlisted apply / escalation-only / reject / replay |
| Resource | `orderops://orders/{id}` | Order + payment + fulfillment snapshot |
| Resource | `orderops://orders/{id}/events` | Timeline + audit |
| Resource | `orderops://customers/{id}` | Customer |
| Resource | `orderops://incidents/open` | Open incidents |
| Prompt | `investigate_order_ops` | Investigate → evidence → confirm/apply or escalate |

**Cut (do not build):** `get_investigation_context`, `list_anomalous_orders`, `attach_tracking`, payment mutations, fulfillment mutations.

---

## 6. Data model

### Enums (Postgres)

`OrderStatus` · `PaymentStatus` · `FulfillmentStatus` · `ApplyAction` (`reconcile_order_paid` \| `place_order_on_hold`)

### Tables

`customers` · `orders` (`flakyApply`) · `payments` (runtime read-only) · `fulfillments` (runtime read-only) · `order_events` (`token`, `outcomeJson`) · `incidents` · `resolution_tokens`

### Constraints (SQL — Prisma cannot declare `@@check` in schema)

- File: `prisma/sql/order_paid_requires_captured.sql`  
- Positive amount CHECKs on Order/Payment  
- Trigger: `paid` requires related `Payment.status = captured`  

---

## 7. Repo map

```text
comm-ops-mcp/
├── plan.md                          ← knowledge source (this file)
├── readme.md                        ← setup + product overview (keep current with build)
├── prisma/
│   ├── schema.prisma                ✅ done
│   ├── sql/order_paid_requires_captured.sql  ✅ done
│   └── seed.ts                      ⬜ Phase 3
├── src/
│   ├── index.ts                     ✅ Phase 1
│   ├── server.ts                    ✅ stub → wire in Phase 5
│   ├── transport/http.ts            ✅ Phase 1
│   ├── db/client.ts                 ✅
│   ├── domain/
│   │   ├── types.ts                 ✅
│   │   ├── apply.ts                 ✅
│   │   ├── actions/
│   │   │   ├── reconcileOrderPaid.ts ✅
│   │   │   └── placeOrderOnHold.ts   ✅
│   │   ├── diagnose.ts              ⬜ Phase 4
│   │   └── tokens.ts                ⬜ Phase 5
│   └── mcp/
│       ├── tools/                   ⬜ Phase 5
│       ├── resources/               ⬜ Phase 5
│       └── prompts/                 ⬜ Phase 5
├── tests/                           ⬜ Phase 2 ← START HERE
├── AI_WORKLOG.md                    ⬜ Phase 7
└── brief.md                         (client-facing design archive; not build source)
```

---

## 8. Build phases (execute in order)

| Phase | Status | Deliverable |
|-------|--------|-------------|
| 1 Scaffold | ✅ Done | Express `/health`, Streamable HTTP `/mcp` stub, Prisma project |
| 2 Apply tests | ⬜ **NEXT** | Vitest: idempotent replay, audit rollback, fulfillment → escalation-only |
| 3 Seed | ⬜ | Scenarios A–F / C2 + apply SQL invariants in `db:setup` |
| 4 Diagnosis | ⬜ | `diagnose.ts` + tests for all seed scenarios |
| 5 MCP wiring | ⬜ | Tools, tokens, 4 resources, prompt; local Inspector smoke |
| 6 Deploy | ⬜ | Railway + Postgres; remote MCP URL working |
| 7 Submission | ⬜ | README finalize, AI worklog, Loom, email thread deliverables |

### Phase 2 detail (start now)

Focused Vitest against Postgres:

1. Idempotent retry → same outcome, no second mutation/audit  
2. Audit-write failure (`flakyApply`) → order update rolled back  
3. Fulfillment already started → `escalation_only`, order status unchanged  
4. Wrong preconditions → `rejected` for both actions  

### Phase 3 detail

Seed A, B, C, C2, D, E, F. Run `prisma/sql/order_paid_requires_captured.sql` after push.

### Phase 4 detail

Pure `diagnose.ts`; recommendation `kind`: `apply` | `escalate` | `none`.

### Phase 5 detail

- Register `investigate_order`, `confirm_and_apply`  
- Issue/validate resolution tokens (expiry + bind order/action)  
- Register 4 resources + `investigate_order_ops`  
- Smoke with MCP Inspector locally  

### Phase 6 detail

Railway app + Postgres, `DATABASE_URL`, push/seed/trigger, remote Inspector smoke.

### Phase 7 detail

Hosted MCP URL · repo · README (setup, decisions, exclusions, token honesty) · tests · AI worklog · 4–5 min Loom (Inspector only) · update client email thread.

---

## 9. Explicitly out of scope

Frontend · auth · full commerce backend · real payment/carrier APIs · CI/CD · Cursor/Claude Desktop demo wiring · any mutate beyond the two allowlisted actions.

---

## 10. Gate checklist

| Question | Answer |
|----------|--------|
| Client approved resolution / safety / data? | **Yes — proceed** |
| Design frozen? | **Yes — this file** |
| Next implementation step | **Phase 2 — apply hardening tests** |

When in doubt, follow this `plan.md`. Material scope changes → update this file and the client thread.
