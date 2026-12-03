# no-host-path-literal

A string that starts with a host folder such as `/tmp`, `/private`, `/usr`, `/Users` or `/home`.

## Why

Those folders exist on one operating system and not another, so the code works on one machine and fails on the next. Scratch folders should come from the test helper, which respects the chosen filesystem.

## Bad

```ts
const folder = "/tmp/work";
```

## Good

```ts
const folder = testFolder("work-");
```
