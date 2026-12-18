# File size gate refusals

`check:file-size` checks that tracked files stay within the repository's file size limit.

When it exits with an uncaught Git or filesystem error, resolve the error named in the refusal and run `bun run check:file-size` again from the repository root.
