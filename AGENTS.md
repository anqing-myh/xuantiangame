# Repository Guidelines

## Project Structure & Module Organization

`src/server.js` serves the homepage, assets and likes API. `src/accounts.js` handles accounts and SSO, `src/account-store.js` owns SQLite, `src/account-security.js` handles credentials, and `src/game-records.js` stores results. `public/` contains browser code, `assets/` images, `scripts/manage-auth.js` client management and backups, `tests/` HTTP integration tests, and `docs/` deployment and integration instructions.

## Build, Test, and Development Commands

Node.js 22.16 or newer is required. There are no third-party dependencies or build steps. Run `npm run dev` for development, `npm start` for production, `npm test` for tests, and `npm run auth:manage -- clients` to inspect configured clients. On Windows PowerShell use `npm.cmd` if execution policy blocks npm.ps1. Document environment variables and deployment instructions in README.md and docs.

## Coding Style & Naming Conventions

Follow the idiomatic style of the selected language. Use consistent indentation within each file, descriptive names, and small modules with clear responsibilities. Configure a formatter and linter when the language and toolchain are established; commit their configuration. Avoid unrelated formatting changes in functional patches.

## Testing Guidelines

Use Node's built-in test runner. Add meaningful HTTP integration tests for new behavior and regressions. Every test must explicitly override production database paths with isolated temporary files. Cover authorization boundaries, token replay and expiry, account recovery, concurrent operations, and idempotent match reporting when relevant.

## Commit & Pull Request Guidelines

Use concise imperative commit subjects. Keep commits focused. Pull requests should describe changed behavior, purpose, validation, and relevant issues. Include screenshots for visible interface changes when available.

## Security & Configuration

Keep secrets, SQLite files, WAL files, backups, and local configuration out of version control. Document variables using placeholders. Passwords use salted scrypt. Browser writes require CSRF and Origin validation. Game secrets and tokens stay on game backends. Match records and ratings require atomic, authenticated, idempotent writes. Use SQLite's backup API for live databases. Never run tests against production data.
