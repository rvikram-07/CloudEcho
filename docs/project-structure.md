# CloudEcho — Project Structure

Directory and file reference for the existing `CloudEcho` repository (excluding generated/ignored directories such as `node_modules/`, `.wrangler/`, `.local-data/`, and `.git/`).

```text
CloudEcho/
├── .gitignore                        # Excludes secrets, dependencies, Wrangler state, local DB, artifacts
├── README.md                         # Comprehensive project overview, setup, and documentation index
├── docs/
│   ├── api.md                        # Endpoint reference for cloudecho-api
│   ├── architecture.md               # System architecture & Mermaid diagrams
│   ├── database.md                   # D1 schema, ER diagram, constraints & indexes
│   ├── production-verification.md    # Historical Dec 22, 2026 Phase 3 Step 6 verification record
│   └── project-structure.md          # This file
├── frontend/                         # Deployed to Cloudflare Pages (project: cloudecho)
│   ├── config.js                     # Public API URL selector (zero secrets)
│   ├── favicon.svg                   # CloudEcho SVG favicon
│   ├── index.html                    # Platform launcher with live API & DB health indicator
│   ├── dashboard/                    # CloudEcho Monitoring & Investigation Dashboard
│   │   ├── index.html                # Overview, Transactions, Failure Alerts & Investigation views
│   │   ├── css/
│   │   │   └── styles.css            # Responsive dark observability theme (pure CSS)
│   │   └── js/
│   │       ├── api.js                # Centralized fetch wrapper reading CLOUDECHO_CONFIG
│   │       ├── app.js                # View state, polling, filtering, timeline & investigation logic
│   │       ├── charts.js             # Pure SVG/CSS donut, volume/error & category charts
│   │       └── utils.js              # XSS-safe HTML escaping, formatting & pipeline constants
│   └── sample-app/                   # DocuFlow interactive telemetry-generating sample app
│       ├── index.html                # Document selector, 3 scenario triggers & step-by-step controls
│       ├── css/
│       │   └── styles.css            # Responsive dark-mode UI stylesheet
│       └── js/
│           └── docuflow.js           # Emits real correlated POST /api/events requests
├── scripts/
│   ├── local-dev-server.mjs          # Zero-dependency Node.js local server (unmodified Worker + SQLite)
│   └── simulate-events.mjs           # Optional CLI event generator (demo mode or X-API-Key)
└── worker/                           # Cloudflare Worker backend (cloudecho-api)
    ├── .dev.vars.example             # Example template for local INGEST_API_KEY (no real secrets)
    ├── package.json                  # Scripts (dev, test, migrations, deploy) & wrangler devDependency
    ├── package-lock.json             # Locked dependency tree
    ├── wrangler.jsonc                # cloudecho-api & cloudecho-db binding + non-secret vars
    ├── migrations/
    │   └── 0001_init.sql             # Initial D1 schema (4 tables, 9 indexes)
    ├── src/
    │   ├── auth.js                   # Timing-safe X-API-Key check & D1-backed demo rate limiting
    │   ├── config.js                 # Constants, allowed enums, workflow steps & ERROR_CAUSE_MAP
    │   ├── db.js                     # Parameterized D1 queries, batch writes & stale sweeps
    │   ├── detector.js               # Rule-based failure/interruption engine & timeline builder
    │   ├── index.js                  # Native fetch() router & error boundary
    │   ├── responses.js              # Strict CORS allowlist & security response headers
    │   └── validator.js              # Size, UUID, enum, metadata depth & query filter validation
    └── tests/
        ├── auth.test.mjs             # Auth & timing-safe comparison unit tests
        ├── detector.test.mjs         # Failure detection & timeline unit tests
        ├── integration.test.mjs      # End-to-end Worker + SQLite schema integration tests
        └── validator.test.mjs        # Input validation & filter unit tests
```
