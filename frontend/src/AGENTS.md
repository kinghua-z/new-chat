# Frontend Core Source

Application entry, routing, global styles. Subdirectories have their own AGENTS.md.

## File Responsibilities

| File | Description |
|------|-------------|
| main.tsx | Entry: ReactDOM.createRoot, mounts App |
| App.tsx | Route definitions (react-router-dom v6): all page routes + auth guards |
| index.css | Tailwind directives (`@tailwind base/components/utilities`) + global style overrides |

## Route Registration

In `App.tsx`:
1. `import { NewPage } from "./pages/NewPage"`
2. Add `<Route path="/new" element={<NewPage />} />` inside `<Routes>`
3. Wrap authenticated pages with `<ProtectedRoute>`

## NEVER

- Do not write business logic in main.tsx
- Do not bypass react-router to directly manipulate window.location
- Do not set component styles in index.css (use Tailwind classes)