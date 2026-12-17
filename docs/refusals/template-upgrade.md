# Template upgrade refusals

`bun run upgrade` plans, applies, or recovers a Template upgrade in a generated repository.

## Moved path reader

A repository file still names a recorded hits path that the Template upgrade moved to a new location.

Update the file to read the new path named in the refusal, then run the check again.
