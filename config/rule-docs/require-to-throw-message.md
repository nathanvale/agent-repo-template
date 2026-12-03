# require-to-throw-message

`.toThrow()` or `.toThrowError()` with no message, or with an empty one.

## Why

A bare `toThrow()` passes for any error, including a typo or a crash somewhere else. Naming the message ties the test to the failure it is about.

## Bad

```ts
expect(() => parse("")).toThrow();
```

## Good

```ts
expect(() => parse("")).toThrow("Input is empty.");
```
