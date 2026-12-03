# no-accumulating-spread

Spreading an accumulator (`[...acc]` or `{ ...acc }`) inside `reduce` or inside a loop. Originally ported from oxc's rule of the same name: <https://oxc.rs/docs/guide/usage/linter/rules/oxc/no-accumulating-spread.html>

## Why

Each spread copies everything gathered so far, so the work grows with the square of the input size. A large input turns a quick loop into a stall.

## Bad

```ts
const items = ["a", "b"];
const total = items.reduce<string[]>((acc, item) => [...acc, item], []);
```

## Good

```ts
const items = ["a", "b"];
const total = items.reduce<string[]>((acc, item) => {
  acc.push(item);
  return acc;
}, []);
```
