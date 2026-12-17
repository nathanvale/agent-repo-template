# no-swallowed-catch

A `catch` clause with no binding and no `throw`, or a promise `.catch()` callback with no parameter.

## Why

Swallowing an error without inspecting it turns permission errors, corrupt files and bugs into ordinary fallback values. Binding the error lets the code check the expected error code or return a tagged failure for the caller to handle.

## Bad

```ts
try {
  return readFileSync(path, "utf8");
} catch {
  return undefined;
}

await cleanup().catch(() => {});
```

## Good

```ts
try {
  return readFileSync(path, "utf8");
} catch (error) {
  if (
    error instanceof Error &&
    Object.hasOwn(error, "code") &&
    Reflect.get(error, "code") === "ENOENT"
  ) {
    return undefined;
  }
  throw error;
}
```
