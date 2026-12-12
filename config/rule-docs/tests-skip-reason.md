# tests-skip-reason

A `test.skip`, `test.skipIf`, `test.todo`, `test.todoIf`, `describe.skip` or `describe.skipIf` (and the same forms on `it`) whose title does not end with `[skip: <reason>]`.

## Why

A skipped or todo test is invisible after the run. With its reason in the title, the Test run lists each skipped test and why, and a reader can tell a test that waits on a machine from one that was forgotten. The rule reads the source, so it fires on every machine, whether or not the skip condition holds there. A reason on a skipped `describe` covers the tests inside it, skipped or not.

The rule follows `test` through an alias, a renamed import and a computed member. It does not follow a skip method taken out of `test` by destructuring, or a chained form such as `test.skip.each`.

## Bad

```ts
test.skipIf(withoutMkfifo)("a FIFO at the report path is refused", () => {});
```

## Good

```ts
test.skipIf(withoutMkfifo)(
  "a FIFO at the report path is refused [skip: mkfifo is missing]",
  () => {},
);
```
