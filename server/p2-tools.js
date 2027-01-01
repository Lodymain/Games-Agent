import { canonicalize, p2Error, requireObject } from "./p2-utils.js";
import { executeP2TextTool, P2_TEXT_TOOL_REGISTRY } from "./p2-text-tools.js";
import { executeP2DataTool, P2_DATA_TOOL_REGISTRY } from "./p2-data-tools.js";
import { executeP2WorkflowTool, P2_WORKFLOW_TOOL_REGISTRY } from "./p2-workflow-tools.js";
import { executeP2MediaTool, P2_MEDIA_TOOL_REGISTRY } from "./p2-media-tools.js";
import { executeGroup1MediaTool, GROUP1_MEDIA_TOOL_REGISTRY } from "./group1-media-tools.js";
import { executeGroup1TextTool, GROUP1_TEXT_TOOL_REGISTRY } from "./group1-text-tools.js";
import { executeGroup1EventTool, GROUP1_EVENT_TOOL_REGISTRY } from "./group1-event-tools.js";
import { executeGroup1ApiTool, GROUP1_API_TOOL_REGISTRY } from "./group1-api-tools.js";
import { executeGroup1TestTool, GROUP1_TEST_TOOL_REGISTRY } from "./group1-test-generator.js";
import { executeGroup1DependencyTool, GROUP1_DEPENDENCY_TOOL_REGISTRY } from "./group1-dependency-audit.js";
import { executeGroup1CreativeTool, GROUP1_CREATIVE_TOOL_REGISTRY } from "./group1-creative-tools.js";
import { executeGroup2Tool, GROUP2_TOOL_REGISTRY } from "./group2-tools.js";

export const P2_TOOL_REGISTRY = [
  ...P2_TEXT_TOOL_REGISTRY,
  ...P2_DATA_TOOL_REGISTRY,
  ...P2_WORKFLOW_TOOL_REGISTRY,
  ...P2_MEDIA_TOOL_REGISTRY,
  ...GROUP1_MEDIA_TOOL_REGISTRY,
  ...GROUP1_TEXT_TOOL_REGISTRY,
  ...GROUP1_EVENT_TOOL_REGISTRY,
  ...GROUP1_API_TOOL_REGISTRY,
  ...GROUP1_TEST_TOOL_REGISTRY,
  ...GROUP1_DEPENDENCY_TOOL_REGISTRY,
  ...GROUP1_CREATIVE_TOOL_REGISTRY,
  ...GROUP2_TOOL_REGISTRY,
];

const executors = new Map([
  [P2_TEXT_TOOL_REGISTRY, executeP2TextTool],
  [P2_DATA_TOOL_REGISTRY, executeP2DataTool],
  [P2_WORKFLOW_TOOL_REGISTRY, executeP2WorkflowTool],
  [P2_MEDIA_TOOL_REGISTRY, executeP2MediaTool],
  [GROUP1_MEDIA_TOOL_REGISTRY, executeGroup1MediaTool],
  [GROUP1_TEXT_TOOL_REGISTRY, executeGroup1TextTool],
  [GROUP1_EVENT_TOOL_REGISTRY, executeGroup1EventTool],
  [GROUP1_API_TOOL_REGISTRY, executeGroup1ApiTool],
  [GROUP1_TEST_TOOL_REGISTRY, executeGroup1TestTool],
  [GROUP1_DEPENDENCY_TOOL_REGISTRY, executeGroup1DependencyTool],
  [GROUP1_CREATIVE_TOOL_REGISTRY, executeGroup1CreativeTool],
  [GROUP2_TOOL_REGISTRY, executeGroup2Tool],
]);

const MAX_INPUT_JSON = 1000000;
const MAX_OUTPUT_JSON = 100000;

export async function executeP2Tool(name, args = {}, context = {}) {
  requireObject(args);
  const input = canonicalize(args);
  if (JSON.stringify(input).length > MAX_INPUT_JSON) throw p2Error("P2 arguments exceed 1000000 JSON characters.", "P2_INPUT_TOO_LARGE", 413);
  for (const [registry, execute] of executors) {
    if (registry.some((tool) => tool.name === name)) {
      const result = await execute(name, input, context);
      const output = canonicalize(result);
      if (JSON.stringify(output).length > MAX_OUTPUT_JSON) {
        throw p2Error("P2 result exceeds 100000 JSON characters; request a smaller bounded result.", "P2_OUTPUT_TOO_LARGE", 413);
      }
      return output;
    }
  }
  throw new Error(`Unknown P2 tool: ${name}`);
}
