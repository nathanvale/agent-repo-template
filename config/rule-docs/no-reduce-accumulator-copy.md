# no-reduce-accumulator-copy

Copying the `reduce` accumulator on every step with `Object.assign`, `Array.from` or an array copy method such as `concat`.

## Why

Each step copies everything gathered so far, so the work grows with the square of the input size. A large input turns a short loop into a stall.

## Bad

```ts
const items = ["a", "b"];
const total = items.reduce<string[]>((acc, item) => acc.concat([item]), []);
```

## Good

```ts
const items = ["a", "b"];
const total = items.reduce<string[]>((acc, item) => {
  acc.push(item);
  return acc;
}, []);
```
