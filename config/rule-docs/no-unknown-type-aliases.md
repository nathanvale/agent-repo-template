# no-unknown-type-aliases

A `type` alias whose resolved type is `unknown` (or a union containing it).

## Why

An alias named like a real type hides `unknown` behind a friendly name, so callers stop seeing that the value is unchecked. `unknown` should stay visible where input is parsed.

## Bad

```ts
type Payload = unknown;
```

## Good

```ts
type Payload = { id: string };
```
