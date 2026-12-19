# Repository settings glossary

This glossary owns the words of the repository settings command and drift check.

**Repository settings**:
The single definition (`repository-settings.json`) of a repository's GitHub
settings, default-branch ruleset, Actions permissions and retention, issue
labels, together
with the front-door command (`repo-settings`) that plans, applies and explains
them. Visibility, description, topics, secrets and third-party apps are outside
its scope.

**Settings definition**:
The JSON file (`repository-settings.json`) kept in the template and copied into
generated repositories that records the wanted GitHub repository settings,
default-branch ruleset, Actions policy, labels and manual checklist.

**Settings drift**:
A difference between a repository's live GitHub settings and its normalised
settings definition, reported by `--plan` and warned on by the Doctor without
writing.

**Ruleset**:
A GitHub repository branch ruleset matched by name (excluding organisation
rulesets) and normalised before comparison.

**Candidate ruleset**:
A repository ruleset under another name whose target and conditions match the
settings definition's ruleset. When no ruleset has the wanted name,
`repo-settings` refuses on a candidate ruleset instead of adopting it or
creating a second ruleset beside it; renaming the candidate to the wanted name
lets the next run update it.

**Managed label**:
An issue label declared in the settings definition's `labels` list, matched to
a live label by name without case. `--apply` creates a missing managed label
and corrects its name case, colour and description; a live label the list does
not declare is an unmanaged label, kept unless `--allow-remove-unmanaged-labels`
is passed.

**Rule suite**:
A GitHub rule-suite evaluation record returned by the rule-suites API, read by
`--explain` to show which rule, ruleset and ref refused a push or merge.

**Settings read-back**:
The mandatory re-read and re-comparison after `--apply` writes to GitHub; any
remaining difference fails the apply rather than assuming writes are
idempotent.

**Manual checklist**:
The list of web-only GitHub settings (such as the Copilot coding agent firewall
and MCP servers) that `--plan` prints because no REST endpoint manages them.

**Vulnerability alerts**:
The GitHub repository security setting (`GET /repos/{owner}/{repo}/vulnerability-alerts`)
that reports vulnerable dependencies and must be enabled before automated
security fixes can be turned on; secret scanning and push protection are
separate repository fields.
