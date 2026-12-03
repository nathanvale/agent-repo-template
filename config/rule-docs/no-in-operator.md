# no-in-operator

The `in` operator, `Reflect.has` and `for...in` on a key the type does not declare.

## Why

`in` also finds inherited members such as `toString`, so a payload passes a check for a key it never had. Checking own data and reading the value into `unknown` keeps untrusted input honest.

## Bad

```ts
function hasId(payload: object) {
  return "id" in payload;
}
```

## Good

```ts
function readId(payload: object): unknown {
  return Object.hasOwn(payload, "id") ? Reflect.get(payload, "id") : undefined;
}
```
