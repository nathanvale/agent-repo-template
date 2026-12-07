# no-loose-source-with-subjects

A source file placed directly in `src/` once subject folders exist (by default only `cli.ts` and `commands.ts` stay there; extra exempt names can be listed in the rule's `exemptFiles` option).

## Why

Loose files next to subject folders make the layout unclear, so new code lands wherever it is convenient. One folder per subject keeps each area findable.

## Bad

A file at `src/format-name.ts`:

```ts
export function formatName(name: string) {
  return name.trim();
}
```

## Good

The same file at `src/shared/format-name.ts`:

```ts
export function formatName(name: string) {
  return name.trim();
}
```
