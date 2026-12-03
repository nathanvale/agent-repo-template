# no-comments

A comment, unless it is a labelled one the rule allows (`Platform:`, `Interface:`, a cited accepted decision, a reasoned directive, or a `SAFETY:` note above a type cast).

## Why

A comment reads as permission, and the next agent builds on it even after the code has changed. A clearer name, a type or a test title stays true because the compiler or the tests check it.

## Bad

```ts
// number of attempts
const n = 3;
```

## Good

```ts
const retryCount = 3;
```
