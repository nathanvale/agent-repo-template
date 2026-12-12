# require-awaited-async-expect

An `expect(...).resolves` or `expect(...).rejects` chain that is neither awaited nor returned.

## Why

The chain is a promise. Left floating, the test ends before it settles and passes whatever the promise holds. bun-types types these matchers as returning `void`, so `no-floating-promises` cannot see them. Only an awaited or returned `Promise.all([...])` settles a list of them.

## Bad

```ts
expect(load()).resolves.toBe(1);
```

## Good

```ts
await expect(load()).resolves.toBe(1);
await Promise.all([expect(a).resolves.toBe(1), expect(b).rejects.toThrow("gone")]);
```
