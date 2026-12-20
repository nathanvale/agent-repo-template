---
"bun-typescript-template": patch
---

The names check no longer learns words from generated files. A committed mise lock folder used to make its path words (such as a package name inside `.mise/locks/`) known, so a later file with that word in its name passed unjudged; a lock file moved out of a lock folder also kept its name unjudged. Both are now judged like any other new name, and a nested lock folder (`packages/cli/.mise/locks`) has its own test.

Action: none. Template upgrade brings the changed scripts.
