# PlanBridge

**Retirement contribution reconciliation & exception management**

An independent, AI-assisted full-stack portfolio prototype for an institutional retirement plan operations team. PlanBridge turns a fictional payroll contribution file into validated records, routes discrepancies, and produces a reconciliation report and audit trail. It is not affiliated with any employer, is not a production financial system, and performs no actual transactions. All institutions, employee records and plan-specific match configurations are invented.

![PlanBridge dashboard with fictional data](docs/dashboard.png)

## 1. Run it

Requires Node.js 24+ and npm. No cloud account, API key, or tenant is required.

```bash
npm ci
npm run dev
```

Open **http://localhost:5173** and choose a demo role. The backend starts at port 3001. The default database is embedded PostgreSQL (PGlite/WASM), persisted in `data/planbridge`. Stop the local servers with Ctrl+C. To reset only the demo data, stop the server and move the ignored `data/planbridge` directory aside; a new snapshot is seeded on restart.

Production-style local build:

```bash
npm run build
npm start
# http://localhost:3001
```

Optional standalone PostgreSQL: start `docker compose up -d`, copy `.env.example` to `.env`, and enable its example DATABASE_URL. The server uses the same SQL schema via the `pg` adapter. Do not point this demo at a production database. Demo passwords in Compose are local placeholders, not production credentials.

### 2-minute demo

1. Choose **Payroll analyst**. The initial November 2026 batch has 100 fictional enrolled participants, 100 submitted rows (6 missing and 6 duplicated), 70 matching participant cases and 30 exceptions.
2. Click **Open**, select a case, and inspect the expected and originally submitted amounts, rule flags and queue.
3. Propose a corrected record (the expected amounts are prefilled), enter the evidence rationale, and submit it. Invalid amounts are rejected again on the server.
4. Switch to **Independent reviewer**, open **In review**, examine the proposal, then approve or return it with a rationale.
5. Observe the updated summary and status timeline. Export the reconciliation CSV. Unresolved entries never get a reconciled amount.
6. Download the sample CSV. Reimporting the identical normalized dataset opens the existing batch; change a record and import to create a separate reconciliation snapshot. Import and review actions require their designated demo roles.

## 2. Domain model and rules

A 403(b) is a U.S. retirement plan for eligible groups, including employees at public schools and certain tax-exempt organizations (501(c)(3) identifies a category of tax-exempt organization; it is not the plan type). Public references: [IRS 403(b) FAQ](https://www.irs.gov/retirement-plans/retirement-plans-faqs-regarding-403b-tax-sheltered-annuity-plans), [IRS Publication 571, 2026](https://www.irs.gov/publications/p571), and [TIAA's public retirement plan services](https://www.tiaa.org/public/plansponsors/retirement-plan-management). The demo derives the general business concepts from these public sources, not any company's internal system or rules.

**Synthetic plans** — North Valley University (100% match up to 5% of pay, Roth available); Lakeview Community College (50% match up to 6% of pay, Roth available); East Arbor Research Institute (100% up to 4%, no Roth). These are deliberately invented policies, not TIAA product terms or legal recommendations.

**Frozen snapshot:** November 2026. Participants have a monthly eligible compensation figure, election rates, assumed annual includible compensation, YTD elective deferrals and total additions independently loaded before the batch, and a fictional plan enrollment. All figures are in integer USD cents; basis points store percentages.

The engine derives employee pre-tax and Roth contributions from elections, applies the remaining simplified base limit (2026 $24,500 combined, not $24,500 each), checks annual additions against the lesser of $72,000 and assumed annual includible compensation, and computes the plan-specific employer match. When headroom is limited, the demo gives pre-tax priority, then Roth, then match; that ordering is a **demo policy**. Plan-specific formulas and eligibility are independent from the uploaded file, so a file is not validating itself.

Potential exceptions: missing required record, unknown participant ID, duplicate employee-period records, wrong plan, negative amounts, ineligible participant, Roth not offered, limit breaches, election mismatch or employer match mismatch. Flag categories can overlap. Zero expected and absent is not missing. Unknown identity records can be excluded with reviewer approval, not silently assigned an identity. No real tax, eligibility, catch-up, multi-employer or adjustment handling; educational only.

## 3. End-to-end architecture

```mermaid
flowchart LR
    UI["React + TypeScript dashboard"] -->|"REST / JSON and CSV"| API["Express API + Zod"]
    API --> AUTH["Demo role / session checks"]
    API --> CSV["Papa Parse + integer-cent parsing"]
    CSV --> ENG["Deterministic contribution rules"]
    AUTH --> WF["Correction / reviewer workflow"]
    ENG --> DB[("PostgreSQL / PGlite")]
    WF --> DB
    DB --> REPORT["Paginated queries, metrics, audit, CSV"]
    REPORT --> UI
```

| Where | Responsibility / why |
| --- | --- |
| `src/main.tsx` | React UI; TanStack Query caches server data and invalidates after mutations. TanStack Table renders the server-paginated records; filters, roles and drawer state remain local. |
| `src/styles.css` | Responsive UI, semantic tables, status and keyboard-focus treatments. |
| `server/app.ts` | REST boundary, Zod request validation, cookie-backed demo roles, filtering, metrics, transactional correction and approval handlers. |
| `server/csv.ts` | CSV schema, row errors, precise string-to-cent parsing, and safe CSV export with formula escaping. |
| `shared/domain.ts` | Fictional plans and seed generator, business calculations and machine-readable exception flags. Pure functions, shared types, independently testable. |
| `server/db.ts` | SQL persistence, constraints and indexes, transactions, normalized batch identity and audit events. PGlite locally, optional external PostgreSQL via pg. Direct SQL was chosen instead of an ORM to make grouped reporting and transaction locking explicit. |
| `tests/` | Pure rule tests, API workflow tests using embedded PostgreSQL, Playwright browser scenario. |

**Data flow:** React posts CSV and filename. Express checks the demo session and parses headers/rows. A SHA-256 fingerprint of the normalized sorted rows and period is unique, so exact replay does not create another batch. One DB transaction persists the batch and its cases and initial audit events; a failure rolls back. The engine matches against independently seeded roster data. Dashboard API calculates counts and accepted sums in SQL, pages and filters records; it doesn't download all data into React.

**Data model**: Participant (fictional snapshot) → Batch (source file metadata + fingerprint) → Case (one per participant per batch, original rows, expected row, flags, status, proposed correction, revision) → Audit (chronological append-only workflow events). Unknown participants are retained as exceptions. SQL has foreign keys, unique batch fingerprints, unique case employee per batch and status constraints.

**Workflow state machine**:
```
MATCHED                              (no correction)
OPEN → SUBMITTED → RESOLVED           (independent approval)
  ↑        |
  └── RETURNED ── (back to OPEN)
```
Payroll submits a proposal with rationale. An independent demo reviewer approves or returns it. Approve does not overwrite original receipt; status and proposal determine the reconciled amount. Transactions lock the case row and verify the observed revision to prevent stale or double updates. Audit is append-only through the API, not tamper-proof storage.

## 4. Main API and quality checks

| Endpoint | Purpose |
| --- | --- |
| POST /api/session | Start a cookie-backed simulated role session |
| GET /api/batches / GET /api/plans | Batch list and fictional plan catalogue |
| POST /api/batches | Import CSV; validate and create or return batch |
| GET /api/dashboard | Server-side filters, metrics and pagination |
| GET /api/cases/:id | Original/expected/proposed records and audit trail |
| POST /api/cases/:id/submit | Payroll-only corrected record and rationale |
| POST /api/cases/:id/review | Reviewer-only approve/return |
| GET /api/batches/:id/report | Export full CSV with unresolved amounts blank |
| GET /api/sample | Download synthetic input data |

```bash
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

Tests cover the 70/30 seed, employer matching, limits, missing/unknown/duplicate/negative/wrong-plan cases, malformed CSV, HTTP role boundaries, replay, invalid correction, independent approval, revision conflicts, audit history and report output. The browser scenario covers login, filtering, submission and approval. GitHub Actions configuration runs build/tests/browser scenario where workflow permissions allow.

## 5. Interview quick sheet

**30-second overview:** “PlanBridge is an independent retirement-operations prototype. I wanted to explore how payroll contribution data can be validated and reconciled against a separate enrollment snapshot. It has a typed React UI, REST API, deterministic rules in TypeScript, PostgreSQL persistence, reviewer workflows, and an audit trail. I used synthetic records and public IRS concepts instead of employer data.”

- **Why TypeScript and Zod?** TypeScript helps during development; Zod checks unknown data at runtime before handling it. The domain-specific validation is separate from parsing so changing a rule doesn't require changing UI.
- **How is money handled?** Decimal text becomes exact integer cents, percentages are basis points, and the engine rounds at explicitly chosen steps. No binary floating-point accumulation of dollars.
- **Why a database?** Constraints, indexing, transactional writes, pagination, audit persistence and grouped reporting. Embedded PostgreSQL removes setup friction; real PostgreSQL is an optional deployment mode.
- **How is import idempotent?** Unique SHA-256 fingerprint of normalized batch rows. Reordered rows normalize to the same fingerprint. A different dataset is a new independent snapshot; not a real replacement/remittance pipeline.
- **How do roles work?** API reads an opaque session cookie, checks the simulated actor's permission and state before writing. No reliance on disabled UI buttons. Role selection is deliberately open for demo use; it is not enterprise authentication.
- **How does it handle concurrency?** The update transaction locks the case and checks its revision number. A stale second request gets HTTP 409, and an audit event is committed with the state change.
- **How would it scale?** Use streaming ingestion and staging/bulk INSERT, queues for large batches, composite indexes tuned from query plans, and a stronger identity/authorization model. The current demo moves data through one bounded transaction; no production throughput claims.
- **What would you improve?** Real OIDC/RBAC, secure signed documents, effective-dated elections, catch-up and plan-specific policy engine, row-level multi-tenant partitioning, formal adjustment and settlement ledgers, observability and backup/recovery tested in a production-like environment.

**Ownership note:** This is an AI-assisted personal prototype, not work delivered for an employer. Review the source and run tests; describe the design decisions and actual modifications you can explain. The 100 synthetic participants illustrate behavior, not measured real customer impact or a complete regulatory implementation.
