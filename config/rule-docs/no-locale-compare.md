# no-locale-compare

`localeCompare` and `Intl.Collator`, including when the name is built from constant strings.

## Why

They follow the runtime's collation, so the same sort gives a different order on another machine, and they can treat distinct keys as equal. A plain comparison gives a stable order everywhere.

## Bad

```ts
names.sort((a, b) => a.localeCompare(b));
```

## Good

```ts
names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
```
