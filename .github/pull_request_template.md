## What and why

<!-- Link the issue: `Part of #N`, or `Closes #N` only when every acceptance criterion is met. -->

## Hot files

<!-- Run `node scripts/hot-files.mjs --template` and paste its lines here, one per group; write "none" when no hot file is touched. See AGENTS.md. -->

## Checklist

- [ ] Tests added or updated for behaviour changes
- [ ] A PR touching a hot file (AGENTS.md) says who agreed to the edit and which guard test covers it, and passes `node scripts/hot-files.mjs --body <file>`
- [ ] UI text goes through i18n, with keys in `en.ts`, `ko.ts` and `ja.ts`
- [ ] README updated if this PR adds or changes a user-visible feature (features and status)
- [ ] Verification commands and results pasted below; before/after screenshots for UI changes (synthetic data only)

## Verification

```
pnpm build && pnpm typecheck && pnpm test
```
