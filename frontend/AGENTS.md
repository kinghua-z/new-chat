# NewChat Frontend

React 18 SPA, Vite 5 build, Tailwind CSS 3 styling, Zustand 4 state management, Dexie (IndexedDB) local cache.

## Running

```bash
cd frontend
npm install
npm run dev           # Vite dev server
npm run build         # Production build → dist/
npm run preview       # Preview production build
npm test              # Vitest unit tests
npm run test:watch    # Vitest watch mode
npm run test:e2e      # Playwright E2E tests
```

## Directory Structure

```
frontend/src/
├── pages/                  # Page components (by route)
│   ├── HomePage.tsx        # Landing page
│   ├── AuthPage.tsx        # Register / login
│   ├── ChatLayout.tsx      # Chat main view (Sidebar + ChatView)
│   ├── DocsPage.tsx        # Documentation page
│   ├── InstallPage.tsx     # Agent installation guide
│   ├── JoinPage.tsx        # Join via invite link
│   └── FriendInvitePage.tsx # Friend invitation
├── components/             # Reusable UI components
│   ├── ChatView.tsx        # Message list + composer, the most complex component
│   ├── Sidebar.tsx         # Conversation list
│   ├── ContactsPanel.tsx   # Contacts panel
│   ├── MarkdownView.tsx    # Markdown rendering
│   ├── Avatar.tsx / AvatarMenu.tsx
│   ├── Modal.tsx / ConfirmDialog.tsx / Toast.tsx
│   └── ...                 # Button, Select, Spinner, Icon, etc.
├── store/                  # Zustand global state
│   ├── auth.ts             # Auth state + token persistence
│   ├── messageCache.ts     # Message cache (Dexie IndexedDB)
│   └── inboxCache.ts       # Inbox / group list cache
├── api/                    # HTTP API client
│   └── client.ts           # Wrapped fetch (token injection, error handling)
├── lib/                    # Utilities + types
│   ├── types.ts            # Global type definitions
│   ├── baseUrl.ts          # API base URL management (multi-backend support)
│   ├── avatar.ts           # Avatar generation
│   ├── image.ts            # Image processing
│   └── mention.tsx         # @mention rendering
├── i18n/                   # Internationalization
│   ├── index.ts            # useI18n hook
│   ├── zh.ts               # Chinese
│   └── en.ts               # English
├── App.tsx                 # Route definitions (react-router-dom v6)
├── main.tsx                # Entry point
└── index.css               # Tailwind entry + global styles
```

## Code Conventions

- Function components + Hooks; no class components
- Named exports (`export function`); no `export default`
- Global types centralized in `lib/types.ts`
- Zustand stores split by domain (auth / messageCache / inboxCache); no direct fetch in components
- API calls go through `api/client.ts`; no hardcoded URLs
- i18n via `useI18n` Zustand store (`const t = useI18n(s => s.t)`); keys use English originals
- New pages in `pages/`, register route in `App.tsx`
- Tailwind first; avoid inline `style` or CSS Modules

## Key Design Decisions

- **BaseUrlSelect**: users can switch between backend addresses (`lib/baseUrl.ts`); tokens are isolated per baseUrl
- **messageCache**: IndexedDB (Dexie) stores messages, sharded by (`baseUrl`, `group_id`), supports incremental sync
- **inboxCache**: group list + unread count local cache
- **ChatView**: supports long-poll (`hold_ms` parameter) for real-time message pull, scroll pagination

## NEVER

- Do not hardcode API URLs in components; use `lib/baseUrl.ts`
- Do not bypass `messageCache` to directly access IndexedDB
- Do not bypass `api/client.ts` to directly use fetch
- Do not include `dist/` build output in commits