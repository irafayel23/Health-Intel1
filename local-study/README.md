# Run Health-Intel from GitHub

Use the repository root for the Azure application source. Use the [localhost study package](health-intel-local.zip) to reproduce the December 2026 study preview, including the saved 47-month SARIMA and COM-Poisson evidence.

[The October and November study CSVs are also available directly in this repository.](../datasets/)

## Install on a new development machine

1. For the study preview, extract the ZIP to a new development folder. For the Azure application source, use the normal checkout of `main`.
2. Install Node.js 24 and start a local MariaDB server. Create a new empty database, then import the [schema template](schema.sql.example) into that database using your MariaDB client. The extracted ZIP also has a copy at `server/setup/schema.sql.example`. The schema contains the seven pilot barangay references and no patient or staff records.
3. In `server/`, run `npm ci`. Copy `.env.example` to `.env` and configure the local database connection. Set `HOST=127.0.0.1` and `SERVE_FRONTEND=true`. See the [setup guide](../docs/SETUP.md) for environment details.
4. Run `npm run superadmin:create` from an interactive terminal to create the initial local account, then run `npm start`. Check `http://127.0.0.1:3000/readyz` using your configured port.
5. For the localhost preview, set up an Admin account through the normal account workflow. In **Admin → Data & Predictions → Predictive Analytics**, review, approve, and publish the study version for the local portals. With a December 2026 reference, it shows January–March 2027 at horizons 2–4. Publication approvals are stored in the database for that installation.

The package starts from the actual localhost source snapshot `f16b81c` and includes the verified forecast files it loads from `server/data/operational-predictions/study-preview/`. It includes the empty schema above. Private connection credentials, real accounts, and live records belong to each installation. The saved study outputs require no training to display.
