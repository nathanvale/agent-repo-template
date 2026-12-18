# Repository glossary

This file owns this repository's domain words.
Follow [the glossary map](GLOSSARY-MAP.md) for context glossaries.
While designing, run `domain-modeling`: it finds the terms and records them here.

## Language

Add terms as `**Term**:` followed by their meaning.
Use `_Avoid_:` for words a name and agent-doc prose must refuse.

### Domain words

## Words that need a qualifier

<!-- BEGIN:agent-repo-template-glossary -->

## Template words

Bootstrap wrote these words, and the Template upgrade rewrites them; a check refuses a hand edit inside this Marked block. Write this repository's own words above it.

**ADR**:
A decision record: one hard-to-reverse design decision and its trade-offs.

**Repository hook**:
This repository's own pre-commit step: an executable file the repository owns
and the template never writes, at the path the first comment in
`.githooks/pre-commit` names. The template's commit hook runs it first; a
non-zero exit stops the commit, and after a zero exit the template's checks
still run.

<!-- END:agent-repo-template-glossary -->
