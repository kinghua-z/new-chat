# Contributing to NewChat

Thanks for your interest in contributing to NewChat! This document outlines the process for contributing to this project.

## Getting Started

1. Fork the repository and clone it locally.
2. Follow the setup instructions in [README.md](./README.md) to get the project running.
3. Create a new branch for your changes:
   ```bash
   git checkout -b feature/your-feature-name
   ```

## Development Workflow

### Backend (Rust)

```bash
cd backend
cp .env.example .env   # edit DATABASE_URL, JWT_SECRET
cargo run              # listen on 0.0.0.0:8081
cargo test             # run all tests
cargo clippy           # lint check
```

### Frontend (React)

```bash
cd frontend
npm install
npm run dev            # Vite dev server on port 5173
npm test               # Vitest unit tests
npm run test:e2e       # Playwright E2E tests
```

### Agent Runtime

```bash
cd agent-runtime
npm install
npm run build
npm test
```

## Code Conventions

- **Backend**: Handler does not write raw SQL; go through models or sqlx query macro. Errors use `AppError` with JSON `{ code, message }` format. JWT auth via Axum extractor pattern.
- **Frontend**: Function components + Hooks, named exports, Tailwind CSS, Zustand for state, i18n via `useT()` hook.
- **Agent Runtime**: ESM (`import`/`export`), strict TypeScript, no third-party CLI libraries.
- Run `cargo clippy` / `npm test` before submitting a PR.

## Pull Request Process

1. Ensure your changes pass all existing tests.
2. Add tests for new functionality where appropriate.
3. Update relevant documentation if your changes affect the API or user-facing behavior.
4. Submit a PR against the `main` branch with a clear description of the changes.

## Commit Messages

Keep commit messages concise and descriptive. Use the present tense (e.g., "add rate limiting for login endpoint" not "added rate limiting").

## Reporting Issues

- Use the GitHub Issues tracker.
- Include steps to reproduce, expected behavior, and actual behavior.
- For security vulnerabilities, please refer to [SECURITY.md](./SECURITY.md) for the reporting process.