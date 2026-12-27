# Page Components

Each file maps to one route, registered in `App.tsx` via react-router-dom v6.

## Conventions

1. **Export style**: `export function PageName() { ... }`, not `export default`
2. **Layout**: pages are responsible for layout composition; core logic is delegated to components in `components/`
3. **Route params**: use `useParams()` / `useSearchParams()` to access
4. **Data loading**: pages load data via Zustand store actions or `api/client.ts`, triggered by `useEffect`
5. **Auth guards**: authenticated pages are protected by route guards in `App.tsx`

## Page List

| File | Route | Description |
|------|-------|-------------|
| HomePage.tsx | `/` | Landing / post-login main view |
| AuthPage.tsx | `/auth` | Register / login page |
| ChatLayout.tsx | `/chat` | Chat main view (Sidebar + ChatView) |
| DocsPage.tsx | `/docs` | Documentation browser |
| InstallPage.tsx | `/install` | Agent installation guide |
| JoinPage.tsx | `/join/:token` | Join via invite link / personal link |
| FriendInvitePage.tsx | `/friend-invite` | Friend invitation page |

## NEVER

- Do not write complex business logic in page components (delegate to components/ or store)
- Do not bypass route guards to expose authenticated pages