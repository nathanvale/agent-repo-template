# Agent docs glossary

This file holds the words for Copilot agent review and setup and for the agents' issue work; `GLOSSARY-MAP.md` lists every glossary.

## Language

**Copilot instructions**:
The repository-wide (`.github/copilot-instructions.md`) and path-scoped
(`.github/instructions/*.instructions.md`) Markdown files that tell GitHub Copilot
code review which ticket, spec, coding standards and bug classes to check on a
pull request. Distinct from `AGENTS.md`, which targets coding agents in
general.
_Avoid_: copilot rules, review prompt (for Copilot instructions)

**Copilot setup**:
The `.github/workflows/copilot-setup-steps.yml` workflow whose
`copilot-setup-steps` job prepares the GitHub Actions environment (checkout,
pinned Bun, frozen-lockfile install, and in the template only the kernel
sibling) before a Copilot agent session starts. Distinct from Hosted check,
which runs the repository's check command on pull requests and pushes.
_Avoid_: copilot workflow, agent setup workflow (for Copilot setup)

**Triage label**:
A GitHub label naming one of the triage roles the engineering skills use.
Distinct from a category label (`bug`, `enhancement`) and from a `wayfinder:`
label.
_Avoid_: status label, triage tag (for Triage label)

**Support issue**:
A GitHub issue that records a defect, weak test, stale doc or missing gate met
outside a task, filed in the repository that owns the fault.
_Avoid_: support ticket, bug report (for Support issue)
