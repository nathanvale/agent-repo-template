# no-widen-then-assert

A local `const` that is widened to a broad type (such as `unknown`) and then asserted back to a narrower type.

## Why

The value was precisely typed at creation, so widening it throws that knowledge away and the assertion rebuilds it by guesswork. If the value changes later, the assertion keeps compiling while it is wrong.

## Bad

```ts
const value: unknown = { name: "a" };
const named = value as { name: string };
```

## Good

```ts
const named = { name: "a" };
```
