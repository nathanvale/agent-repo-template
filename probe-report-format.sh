#!/usr/bin/env bash
mkdir -p "$RUNNER_TEMP/p" && cd "$RUNNER_TEMP/p" && echo '{}' > package.json
echo 'import {test,expect} from "bun:test"; test("ok",()=>{expect(1).toBe(1)});' > a.test.ts
echo 'import {describe} from "bun:test"; describe("d",()=>{});' > b.test.ts
echo '' > c.test.ts
echo 'import {test} from "bun:test"; import {nope} from "./x.ts"; test("t",()=>{nope()});' > d.test.ts
echo 'export const x=1;' > x.ts
for set in "./a.test.ts ./b.test.ts ./c.test.ts" "./b.test.ts" "./c.test.ts" "./d.test.ts" "./a.test.ts ./d.test.ts" "-t ok ./a.test.ts ./d.test.ts"; do
  for v in latest 1.4.5; do
    rm -f r.xml; echo "=== bun $v: $set"
    mise exec bun@$v -- bun test --reporter=junit --reporter-outfile=r.xml $set 2>&1 | tail -5 || true
    cat r.xml || true
  done
done
