import { rmSync } from "node:fs";
import {
  HOSTED_CHECK_WORKFLOW_FILE,
  readWorkflowChecks,
} from "../../src/repository-settings/workflow-checks.ts";
import { write } from "./fixture-files.ts";
import { testFolder } from "./test-folder.ts";

export function workflowChecks(workflowText: string): readonly string[] {
  const root = testFolder("workflow-checks-");
  try {
    write(root, HOSTED_CHECK_WORKFLOW_FILE, workflowText);
    return readWorkflowChecks(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}
