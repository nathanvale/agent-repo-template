import {
  domainDocsBlockName,
  issueTrackerBlockName,
  pullRequestRulesBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
} from "../../scripts/check-standards-block.ts";

export const AGENT_DOC_BLOCKS: ReadonlyMap<string, string> = new Map([
  ["docs/agents/issue-tracker.md", issueTrackerBlockName],
  ["docs/agents/support-tracker.md", supportTrackerBlockName],
  ["docs/agents/triage-labels.md", triageLabelsBlockName],
  ["docs/agents/domain.md", domainDocsBlockName],
  ["docs/agents/pull-requests.md", pullRequestRulesBlockName],
]);
