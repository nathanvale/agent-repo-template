# no-chained-type-assertions

A chain of type assertions such as `value as unknown as T`.

## Why

Each assertion in a chain tells the compiler to stop checking, so the final type is a claim with no evidence behind it. The code compiles and then fails at runtime when the value is not what the chain said.

## Bad

```ts
function label(value: number) {
  return value as unknown as string;
}
```

## Good

```ts
function label(value: number) {
  return String(value);
}
```
