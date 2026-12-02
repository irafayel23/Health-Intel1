# HEALTH-INTEL

Municipal health recording, descriptive analytics, barangay maps and demonstration forecasts for seven configured barangays in Murcia.

## Start here

- [47-month study datasets](datasets/study-47-months/)
- [Run the localhost study preview and install from GitHub](local-study/)

- [Setup and private configuration](docs/SETUP.md)
- [Current architecture](docs/ARCHITECTURE.md)
- [Active database schema](docs/DATABASE.md)
- [Disease encoding, MHO review and recovery](docs/DISEASE_REGISTRY.md)
- [Admin audit and Superadmin Master Ledger](docs/AUDIT_LEDGER.md)
- [Git exclusions and historical credential finding](docs/GIT_REVIEW.md)
- [Verification](docs/TESTING_GUIDE.md)
- [Phase 2 changes and undo](analysis/phase_two/CHANGES.txt)

The active backend is `server/server.js`; automated checks live in `server/tests/`. From `server/`, run `npm ci`, then `npm start` for the API or `npm test` while MySQL is running. The connected portals are BHW, MHO, Admin and Superadmin. Disconnected registration/municipal prototypes and unused frontend files are preserved in [the legacy archive](legacy/README.md).

Backend endpoints live in `server/routes/`, operations and validation in `server/services/`, authorization in `server/middleware/`, configuration in `server/config/`, and maintenance commands in `server/scripts/`. Existing CSV files are grouped in `server/data/`. Private `.env`, the local JWT secret, Node dependencies and the Python environment stay under `server/`.

Registration, account status, disease registry and case lifecycle now have separate service modules. Shared transaction and validation/error helpers replace the former mixed `qa-fixes.js`; API behavior and database schema are preserved. Service ownership and code-only rollback checkpoints are documented in `docs/ARCHITECTURE.md`.

All route files now delegate database queries/transactions to services for encoding, resident/case records, maps, accounts, analytics, review, reports and backup auditing. Routes retain HTTP handling, rate limits and delivery/process control. As of October 8, 2026, the full suite passed 107 checks, including audit rollback, authentication activity, report export scope, ledger filters, deployment isolation and patient-loading recovery. See [the latest local update](docs/PORTAL_LOADING_UPDATE_20261008.md) for browser checks and limitations.

Connected page behavior is split into feature scripts in `assets/js/admin/`, `bhw/`, `mho/`, `index/` and `superadmin/`. Reused browser helpers live in `assets/js/shared/`. Styles follow role folders under `assets/css/`, with common styles in `shared/`. Unused older styles and local library copies live under the separate `legacy/` archive. Each HTML page defines its required script order. See [architecture and recovery instructions](docs/ARCHITECTURE.md) before changing paths or undoing a refactor. Generated portal CSS is included so the frontend runs without a build; after changing Tailwind classes, rebuild the affected CSS using [the setup commands](docs/SETUP.md#portal-utility-stylesheets).

MHO Predictions displays saved next-month SARIMA estimates by disease and barangay. The page uses a demonstration dataset with ITR-derived records and generated monthly counts. The historical score measures how many available test predictions met the proposed error limit. See the [current Predictions dataset notes](datasets/CURRENT_PREDICTIONS_DATASET.md).
