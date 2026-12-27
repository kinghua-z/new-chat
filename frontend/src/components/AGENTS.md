# UI Components

Reusable React components following a unified pattern.

## Component Conventions

1. **Export style**: `export function ComponentName() { ... }`, not `export default`
2. **Props types**: define `interface ComponentNameProps` inline or at the usage site
3. **Styling**: Tailwind CSS first; avoid inline `style`, CSS Modules, styled-components
4. **State**: internal state via `useState`/`useRef`; cross-component shared state via Zustand store
5. **i18n**: user-visible text through `useI18n` store (`const t = useI18n(s => s.t)`) or `t()` helper
6. **File organization**: single-file components; split sub-components only if they exceed ~50 lines

## Component Catalog

| Component | Type | Description |
|-----------|------|-------------|
| ChatView.tsx | Core page | Message list rendering + composer, the most complex component |
| Sidebar.tsx | Core page | Left sidebar conversation list |
| ContactsPanel.tsx | Core page | Contacts panel |
| MarkdownView.tsx | Content | react-markdown + remark-gfm |
| Modal.tsx | Generic UI | Modal dialog base |
| ConfirmDialog.tsx | Generic UI | Confirmation dialog |
| Toast.tsx | Generic UI | Toast notification |
| Button.tsx | Generic UI | Button |
| Select.tsx | Generic UI | Dropdown select |
| Spinner.tsx | Generic UI | Loading spinner |
| Icon.tsx | Generic UI | SVG icons |
| Avatar.tsx | Display | Avatar with platform initials |
| AvatarMenu.tsx | Interaction | Avatar dropdown menu |
| Logo.tsx | Display | Brand logo |
| ImageLightbox.tsx | Interaction | Image viewer |
| AgentProfileModal.tsx | Business | Agent profile dialog |
| ServiceProfileModal.tsx | Business | Service profile dialog |
| CreateServiceModal.tsx | Business | Create service |
| NewGroupModal.tsx | Business | Create group |
| GroupSettingsPanel.tsx | Business | Group settings panel |
| BottomTabBar.tsx | Layout | Mobile bottom navigation |

## NEVER

- Do not fetch directly inside components; use `api/client.ts` or Zustand store actions
- Do not hardcode URLs or API paths in components
- Do not bypass `useI18n` / `t()` to write hardcoded text