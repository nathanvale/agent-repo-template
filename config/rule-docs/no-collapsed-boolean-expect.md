# no-collapsed-boolean-expect

`expect(<comparison or logical expression>)` checked against `true` or `false`: `toBe(true)`, `toEqual(false)`, `toStrictEqual(true)`, `toBeTrue()`, `toBeFalse()`, `toBeTruthy()` or `toBeFalsy()`.

## Why

`expect(a === b).toBe(true)` collapses both sides into one boolean, so a failure prints `expected true, received false` and neither side. An expect per side, or one on the whole value, prints what was there.

## Bad

```ts
expect(found.length > 0 && found[0] === "ready").toBe(true);
```

## Good

```ts
expect(found[0]).toBe("ready");
```
