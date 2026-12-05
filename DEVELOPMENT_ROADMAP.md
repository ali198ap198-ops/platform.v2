# AI Platform – Development Roadmap

## 1. Project Vision

Build a secure, multi-tenant platform for workshops and service companies.
It should give them **accurate inventory and full traceability from shelf
to work order**.

The platform should help companies:
- Link every material withdrawal to a work order, a user and a time.
- Detect, review and resolve differences between expected and actual stock.
- Register withdrawals quickly and simply. Stock is never more accurate
  than the registrations behind it.
- Use AI to interpret reliable data: deviations, patterns, warnings and
  internal documentation.
- Process restricted data locally.

AI supports interpreting the data. It is not the main product, and general
AI diagnostics should not be built as the main product. Barcodes are not
required in the first version.

## 2. Current Technical Architecture

See `PROJECT_GUIDE.md`, section 2.

- Backend: FastAPI, Python, SQLAlchemy 2, PostgreSQL, Alembic, JWT, Pytest
- Frontend: React, TypeScript, Vite
- AI: local Ollama (Llama 3.1 8B, nomic-embed-text), RAG

## 3. Completed Features

### Platform
- [x] FastAPI backend
- [x] PostgreSQL integration
- [x] Database migrations
- [x] JWT authentication
- [x] User management
- [x] Role-based permissions
- [x] Multi-tenant architecture
- [x] Tenant isolation for conversations
- [x] Tenant isolation for documents
- [x] AI chat using Ollama
- [x] RAG functionality
- [x] PDF upload and extraction
- [x] Document indexing
- [x] Conversation history
- [x] Document listing and reindexing
- [x] React frontend
- [x] TypeScript validation
- [x] GitHub repository
- [x] Pull Request workflow

### Workshop
- [x] Work orders (number unique per tenant)
- [x] Parts with stock that can never become negative
- [x] Withdrawals linked to part, work order, user and time, with atomic stock updates
- [x] Stock reconciliations with expected quantities read under a row lock
- [x] Review of reconciliations by a customer admin
- [x] Part number history and aliases
- [x] Workshop frontend: overview, work orders, parts, withdrawals, receipts, reconciliations
- [x] Part picker with search on numbers, aliases and names
- [x] Tenant isolation enforced by composite foreign keys
- [x] Goods receipts (inleverans) with idempotency protection against double registration
- [x] Who registered and who reviewed each reconciliation
- [x] Confirmation before a reconciliation is approved or rejected; approval blocked when stock changed
- [x] User emails shown in every workshop list for all workshop roles

## 4. Development Priorities

### Phase 1 – Stabilization (current)
- [x] Update project documentation (`PROJECT_GUIDE.md`, this roadmap)
- [x] Guard the test database against accidental writes
- [x] Add CI (GitHub Actions): backend tests on PostgreSQL, frontend lint, test and build
- [x] Fix `npm test` on Node 22
- [x] Update `README.md` to describe the Workshop module
- [ ] Pin the supported Node version (`engines` or `.nvmrc`)
- [ ] Make a new database installable by migrations alone, which needs schema approval
- [ ] Verify complete installation from a clean environment

Note on migrations: downgrading `a7c3e5f1b2d4` (add `part_numbers`)
permanently deletes all part number history and aliases. Once the feature
is in use, a rollback must restore from a backup instead of running the
downgrade. See `PROJECT_GUIDE.md`, section 4.

### Phase 2 – Workshop at Scale
- [ ] Server-side part search with pagination and indexes, replacing the full part list in the browser
- [ ] Show part numbers and names in lists without loading every part
- [ ] Component tests for `PartPicker` and `PartNumbersPanel`
- [x] Sidebar on narrow screens: starts closed and covers the content while open
- [ ] Remove the leftover Vite template styles in `index.css` (centered, oversized headings)
- [x] Hide menu items a role cannot use (AI assistant, documents)
- [ ] Review registration speed and error states in the withdrawal flow

### Phase 2b – Inventory Corrections and Work Orders

Prioritized proposal with design and tests: `docs/next-areas-proposal.md`.

- [ ] Stock history per part (receipts, withdrawals, approved counts) from existing data
- [ ] Close work orders and block withdrawals on closed work orders (needs schema approval)
- [ ] Correct a wrong receipt or withdrawal with a reversal that refers to the original (needs a product decision and schema approval)
- [ ] Review comment on approve/reject and an optional four-eyes rule (product decision)
- [ ] Record the start stock of a part as a traceable movement

### Phase 3 – Deviation Analysis
- [ ] Reports on recurring stock deviations per part and user
- [ ] Deviations per storage location. The data model has no storage
  location yet; this needs a schema change, which requires approval,
  before it can be built
- [ ] Warnings for unusual withdrawals and repeated reconciliation differences
- [ ] AI-assisted interpretation of deviation patterns, processed locally

### Phase 4 – Security and Reliability
- [ ] Review tenant isolation across all endpoints
- [ ] Verify access control for every sensitive endpoint
- [ ] Review password and JWT handling
- [ ] Add audit logging
- [ ] Add backup and recovery procedures
- [ ] Review logging for sensitive information
- [ ] Verify local/cloud AI data boundaries
- [ ] Review file storage security
- [ ] Review production configuration

### Phase 5 – MVP Preparation
- [ ] Prepare customer installation guide
- [ ] Prepare administrator guide
- [ ] Prepare demonstration environment
- [ ] Test complete customer workflows
- [ ] Perform final security review
- [ ] Fix critical bugs
- [ ] Prepare first customer pilot

### Later
- [ ] ERP integration
- [ ] Barcode support

## 5. Development Rules

The full rules are in `PROJECT_GUIDE.md`, sections 7–9. In short:

- Never work directly on main.
- Use a separate feature branch for each task.
- Submit changes through Pull Requests. They are never merged automatically.
- Review all AI-generated code.
- Write tests for new functionality, and run tests, lint and build after changes.
- Ask before changing the database schema.
- Avoid unnecessary architectural changes.
- Never commit secrets or customer data.
- Maintain strict tenant isolation.
- Restricted customer data must not be sent to cloud AI without explicit authorization.
- Critical machine actions require human approval.

## 6. Definition of Done

See `PROJECT_GUIDE.md`, section 10.

## 7. Main Objective

Deliver a stable, secure and usable MVP for the first business customer.
Inventory accuracy and traceability come first.

Prioritize reliability, security and usability over adding unnecessary features.

---

AI Platform – Building secure and intelligent business workflows.
