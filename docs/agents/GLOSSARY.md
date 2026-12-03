# Agent docs glossary

This file holds the words for Copilot agent review and setup; `GLOSSARY-MAP.md` lists every glossary.

## Language

**Copilot instructions**:
The repository-wide (`.github/copilot-instructions.md`) and path-scoped
(`.github/instructions/*.instructions.md`) Markdown files that tell GitHub Copilot
code review which ticket, spec, coding standards and bug classes to check on a
pull request. Bootstrap copies them from `generated-repository/github-templates/`
into every generated repository. Distinct from `AGENTS.md`, which targets coding
agents in general.
_Avoid_: copilot rules, review prompt (for Copilot instructions)

**Copilot setup**:
The `.github/workflows/copilot-setup-steps.yml` workflow whose
`copilot-setup-steps` job prepares the GitHub Actions environment (checkout,
pinned Bun, frozen-lockfile install, and in the template only the kernel
sibling) before a Copilot agent session starts. Bootstrap copies the
generated-repository version without the kernel sibling from
`generated-repository/copilot-setup/` into `.github/workflows/`. Distinct from
Hosted check, which runs the repository's check command on pull requests and
pushes.
_Avoid_: copilot workflow, agent setup workflow (for Copilot setup)
