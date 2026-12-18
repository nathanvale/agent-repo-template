# Bootstrap refusals

`bun run bootstrap` creates a new generated repository from the template.

When `bootstrap` exits with an uncaught error, read the cause at the start of the line, resolve the filesystem, Git, or input error it names, and run `bun run bootstrap` again.
