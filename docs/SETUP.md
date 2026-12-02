# Setup

Verified local Node.js environment on Windows as of 23 October 2026: **Node.js v24.22.1 and npm 11.19.1**. Python 3.12 and the local XAMPP MySQL-compatible database remain the existing setup. Use the verified Node.js 24 environment for local reproduction; compatibility with other supported releases requires their own testing. Required packages are declared in `server/package.json` and pinned Python requirements in `server/requirements.txt`.

After the runtime update, the user reported `npm audit` with zero vulnerabilities and `npm test` with 227 passed, zero failed and zero skipped. The follow-up review independently confirmed the installed runtime versions, a valid installed direct dependency tree, compatible Node engine ranges for all locked dependencies, and successful loading of bcrypt, Express, mysql2 and Nodemailer. No dependency reinstall, package/lockfile changes or application changes were needed. These checks concern the local Windows environment; they do not establish the deployed Azure runtime version. See the [maintenance follow-up](../server/security-reports/20261023/REPORT.md#local-runtime-follow-up).

## Local installation

1. Start MariaDB. For a fresh development install, create an empty local database and import the [normalized schema template](../server/setup/schema.sql.example) into it. The template includes the seven pilot barangay references. For an existing installation, follow the [database guidance](DATABASE.md) for its private backup and migration workflow. See the [localhost study setup](../local-study/) to run the 47-month forecast preview.
2. Keep the complete project folder, including the root `assets/` directory. The API imports shared files from it. Open a terminal in `proposal/server` and run `npm ci` to install the locked dependencies.
3. On a fresh installation, copy `.env.example` to `.env` and set the database host, port, username, password and database name for that local database. Preserve any existing configuration. Keep credentials private.
4. For the local Predictions experience matching Azure, set `HOST=127.0.0.1`, `SERVE_FRONTEND=true`, `ENABLE_EXPERIMENTAL_CMP=true` and `ENABLE_SAVED_PREDICTION_EXTRAS=true` in the existing private `server/.env`, preserving other settings. From `server/`, run `npm start` and open `http://localhost:3000/` (or the configured port). MHO and BHW share the saved SARIMA + conditional-pooled COM-Poisson presentation; BHW remains limited to its assigned barangay. These local opt-ins do not publish a new operational model.
5. Check `/healthz` for an HTTP 200 response, then sign in with a local test account and open a role page that reads records. The first check verifies HTTP serving. The second verifies database access.

The MHO Predictions page serves saved SARIMA results through Node.js. Python is needed only for separate research scripts that declare it as a dependency. If you use a separate frontend server, omit `SERVE_FRONTEND=true` and serve the project root. Set `window.HEALTH_INTEL_API_ORIGIN` before `assets/js/shared/api-session.js` if the API address differs from `http://localhost:3000`.
## Private configuration

For a future shared host, use [deployment preparation](deployment_guide.md) and its reviewed templates. `npm run deploy:check` performs a read-only production configuration/tool check; it does not establish public deployment readiness. MHO exports remain review copies until the [MHO report review](MHO_REPORT_REVIEW.md) is completed.

`.env.example` lists DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, PORT, JWT_SECRET and SMTP settings. Existing process environment variables take priority over `.env`.

Set a strong, stable JWT_SECRET for a shared deployment. Local development otherwise uses the ignored `server/.local-jwt-secret`. Changing this key invalidates sessions and pending reset codes. Password changes and resets also invalidate existing login sessions; sign in again.

SMTP_SERVICE or SMTP_HOST, SMTP_USER and SMTP_PASSWORD enable email. Gmail requires appropriate account authentication, such as an app password. Keep any account credentials out of commits and shared reports. Real delivery depends on the account, network and hosting provider; local tests mock email and do not verify inbox delivery.

Approval reports whether email was sent, failed or was not configured. If approval succeeds but email fails, the approved account remains approved. Recovery codes expire after 15 minutes, are single-use and allow at most five incorrect code attempts. Request and submission rate limits also apply. Legacy plaintext reset codes are no longer accepted.

## Aggregate forecasting data

From `server`:

```text
npm run data:review
npm run data:prepare -- --input PATH_TO_CSV --source-type real --source-ref "MHO report identifier" --aliases PATH_TO_REVIEW_CSV
```

CSV requires Date, Barangay, Disease, Cases; optional ReportingStatus is complete, partial or unknown. Dates can be YYYY-MM or YYYY-MM-DD. Counts must be nonnegative integers. Use the seven exact barangay names returned by the database.

Run real, synthetic and unverified source batches separately. Source declarations and file fingerprints support traceability; verify authenticity against your source documents. Reviewed alias mappings require Decision=approved, Reviewer, ReviewDate and an active canonical disease. Existing database disease names are not renamed. Injury/bite categories are held outside disease forecasting. Possible overlapping totals are held for review. Missing reports remain blank, never silently zero.

Every run creates a new output folder under `analysis/data_preparation` unless --output is supplied. It contains previews, coverage, review items and provenance. These are read-only preparation tools and do not feed the current forecast automatically.

## QA fixes and verification

### Portal utility stylesheets

MHO, BHW, Admin and Superadmin load bundled Tailwind CSS instead of compiling utilities in each user's browser. The original classes, colors and dark-mode settings remain in use. After changing Tailwind classes in a portal or its scripts, rebuild from the `proposal` directory:

```text
npm --prefix tools/styles ci --ignore-scripts --no-audit --no-fund
npm --prefix tools/styles run build:mho
npm --prefix tools/styles run build:portals
```

`build:mho` builds MHO; `build:portals` builds BHW, Admin and Superadmin. Admin's former inline Tailwind utility rules are maintained in `tools/styles/admin.css`. Include each generated `assets/css/<role>/<role>-utilities.css` when deploying and update its cache version in the corresponding HTML when rebuilding. Hosting needs no CSS build process. The login page retains its existing style loading.

The BHW patient table shows loading feedback, retains the previous list during same-view refreshes, and exposes Retry after a failed or timed-out request (20 seconds). Switching between active and archived records clears the old view; late responses cannot replace the newer view. Repeated navigation can share a pending request, while refreshes after saving request fresh data. Failed reads do not mean zero patients.

Run `npm test` from `server` while MySQL is running. The integration suites restore disposable databases, mock email delivery, and compare original database records before and after their checks. The database user needs permission to create/drop test schemas. Never run tests against a public/shared production database account.

Registration allocates the final system ID at save time; the form preview is not a reservation. Normalized emails and disease names are unique, including archived disease names. On another installation with an older schema, run `node scripts/apply-qa-constraints.js --backup PRIVATE_NEW_SQL_PATH` from `server/` once. The command saves a private SQL backup and adds generated normalization columns and unique indexes. Existing duplicates stop the migration for review; it never merges or deletes them. This local installation has already been migrated.

BHW monthly exports use `date_recorded` and the selected month/year. Explicit historical exports include archived records from that period; the operational patient list excludes them. MHO monthly reports also include historical archived cases and use the registry category, with unmatched names marked Unclassified. The weekly report selector uses a year and ISO Monday–Sunday week; some years have no week 53. MHO must still review the surveillance calendar and official report template before institutional use.

Status updates append timestamped follow-up notes and preserve earlier remarks. Case/disease archive and restore, registry creation, and account status actions write their audit entry in the same transaction. The audit table remains an application log, not an immutable ledger.

Both heatmaps refresh on view entry, after successful case changes, when returning to a visible tab, and every 30 seconds while the map is visible. Refresh map also provides a manual retry. Failed refreshes retain the last loaded totals with a visible failure message. The barangay popup groups active, non-archived High Risk cases by their recorded disease/case category; it shows counts, not patient identities. High Risk is the recorded case severity, not a rating of the disease or an outbreak finding.

The BHW heatmap shows **aggregate active-case totals for all seven barangays**, matching the MHO map. BHW patient lists, resident dossiers, corrections and status changes remain limited to the assigned barangay. The map shows no patient names or records from other barangays. Circle color is the highest recorded severity among active cases, not proof of an outbreak. A zero means no active case was recorded; it does not establish complete reporting.

The BHW encoding form displays birthdate as `MM/DD/YYYY`, validates the actual calendar date, and converts it to ISO `YYYY-MM-DD` for the unchanged API/database. The case-date picker remains browser-native. The form shows the BHW's assigned barangay and asks for a purok/zone *within it*. Purok values already live in `health_cases` and `residents`; report filter choices now come from recorded locations for that BHW's barangay, and the selected purok limits the surveillance case-list PDF. This PDF is a recorded case list for review, not a certified DOH submission.

The encoding disease picker includes active registry names and a Condition not listed option. It is not limited to the ten categories being considered for forecasting. Unlisted conditions require their reported wording and source, and save for MHO classification review. See DISEASE_REGISTRY.md for the workflow, one-time additive migration and recovery instructions. Existing case strings are not renamed automatically. The patient-list **Case details** action shows recorded information for legacy cases with no resident-profile link without guessing identity; linked cases retain their resident dossier action. Recorded severity is an entered case label used by the map and breakdown, not an automatic diagnosis or care instruction.

The ten most frequent case labels in the current 2023–2025 demonstration records can be added to a fresh registry with `cd server` then `node scripts/seed-top10-registry.js`. The seed is repeatable: it skips names already present, keeps archived entries archived, and writes an audit entry for additions. These are recorded case labels, not ten clinically validated diseases; several are symptoms or broad case groups. The Admin should review their classification before using the registry as an official clinical taxonomy. The seed does not rename or alter historical case rows.

Restart the backend after updating code and refresh browser tabs. The QA file rollback is `../.rollback/20260927-qa-fixes/Undo-QA-Fixes.ps1`; use `-CheckOnly` to validate it first. It refuses to overwrite subsequent edits. File rollback keeps the additive database protections; ask for a reviewed schema rollback if needed rather than restoring a whole database over newer records.

## Google registration verification

The Google popup provides a Firebase ID token. Both `/api/check-email` and `/api/register` require `firebase_id_token`, with a verified Google email matching the submitted email. The backend checks Google's RS256 signature, Firebase project, issuer, expiry, issue/authentication times and provider using the existing JWT dependency. Successful registration still creates a pending account requiring approval.

`FIREBASE_PROJECT_ID` defaults to `health-intel-2a0ed`, matching the current frontend Firebase configuration. If changing projects, update both settings. The backend must reach Google's fixed public certificate endpoint over HTTPS. Public keys are cached according to their expiry; certificate failure rejects verification temporarily rather than accepting unverified registration. No service-account private key is required. This implementation does not query Firebase for revoked tokens or disabled Firebase users. Local account approval/suspension and existing session checks still apply.

Verification follows [Firebase's ID-token verification requirements](https://firebase.google.com/docs/auth/admin/verify-id-tokens). Use HTTPS for a shared deployment and configure its domain in Firebase. Tests use disposable signing keys, accounts and mocked email; they do not establish private Google popup or real inbox delivery. The production verifier never imports the test fixture.

## Reviewed case corrections

Patient Records now offers **Correct** for active records to BHWs within their assigned barangay and Admins. MHO and Superadmin cannot edit clinical records. Review the source before changing the case date, disease or recorded severity, then enter a reason. The same transaction saves previous values, new values, reason and actor in the audit trail. Identity, resident links, status and remarks are preserved.

The MHO sidebar has **Walk-in Patients** for patients presenting at the Municipal Health Office. The MHO must select the resident's actual barangay and enter the same required case details as a BHW; the new case starts Active. The server checks valid dates, disease category, severity, duplicates and barangay, links or creates the resident, and records the MHO actor and audit entry in one transaction. Recent entries show only cases encoded by that MHO account. The MHO does not gain correction, status-update, archive or BHW patient-list permissions; the assigned BHW or Admin handles subsequent corrections according to existing rules.

The form refuses future/impossible dates, dates before a known birthdate, unknown correction categories, changes to archived categories, potential duplicate cases and simultaneous stale edits. Known birthdates recalculate age at the corrected case date. Missing birthdates preserve the stored age. Historical records without a resident link or complete name/birthdate can receive a severity correction, but date/disease corrections require source/profile review first. Archived cases must be restored before correction. No bulk correction or resident matching is performed.

This batch's file rollback is `../.rollback/20260927-verification-corrections/Undo-Workflow-Fixes.ps1`. Run with `-CheckOnly` first. It preserves database records and refuses to overwrite later edits. Undoing files does not reverse any subsequently saved case corrections; review those individually using their audit entry.

## Create a local Superadmin

Start MySQL in XAMPP. Open PowerShell and run these commands from the project folder.

```powershell
cd "C:\Users\User\Downloads\Final proj\proposal\server"
npm.cmd run superadmin:create
```

Enter the person's first name, last name, and a recovery email that belongs to them. Choose and confirm a password in the hidden prompts. Check the displayed local database name, then type `CREATE` to save. Sign in at http://localhost:3000/ with the printed Superadmin ID and your chosen password. Run `npm.cmd start` from the same folder if the site is stopped.

The command uses the same local database settings as Health-Intel. It refuses duplicate emails and allocates the next Superadmin ID. If you already have an account and have lost the password, use the login page's password recovery when email delivery is configured.
