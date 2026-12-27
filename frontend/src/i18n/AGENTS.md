# Internationalization

Supports Chinese (zh) and English (en), managed via Zustand store for language switching.

## File Responsibilities

| File | Description |
|------|-------------|
| index.ts | `useI18n` Zustand store + `t()` helper; language preference stored in localStorage |
| zh.ts | Chinese translation table; `TranslationKey` type definition |
| en.ts | English translation table |

## Usage

```tsx
import { useI18n } from "../i18n";

function MyComponent() {
  const t = useI18n((s) => s.t);
  return <span>{t("Send")}</span>;
}

// Or in non-component contexts
import { t } from "../i18n";
console.log(t("Send"));
```

## Conventions

1. **Key naming**: use the English original as the key (e.g. `"Send"`, `"Create Group"`); keys match English values in the translation table
2. **New text**: update both `zh.ts` and `en.ts` simultaneously; `TranslationKey` type is defined in `zh.ts`
3. **Fallback**: when a translation is missing, return the key itself (English fallback)

## NEVER

- Do not hardcode Chinese or English text (always use `t()` or `useI18n`)
- Do not update only `zh.ts` for new text without updating `en.ts`
- Do not modify the `TranslationKey` type without updating both translation files