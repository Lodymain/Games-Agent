import { assertGroup2Input, assertGroup2Output } from "./group2-utils.js";
import { executeGroup2CoreTool, GROUP2_CORE_TOOL_REGISTRY } from "./group2-core-tools.js";
import { executeGroup2IoTool, GROUP2_IO_TOOL_REGISTRY } from "./group2-io-tools.js";
import { executeGroup2PlanningTool, GROUP2_PLANNING_TOOL_REGISTRY } from "./group2-planning-tools.js";
import { executeGroup2StateTool, GROUP2_STATE_TOOL_REGISTRY } from "./group2-state-tools.js";

export const GROUP2_TOOL_REGISTRY = [
  ...GROUP2_CORE_TOOL_REGISTRY,
  ...GROUP2_IO_TOOL_REGISTRY,
  ...GROUP2_PLANNING_TOOL_REGISTRY,
  ...GROUP2_STATE_TOOL_REGISTRY,
];

const executors = new Map([
  [GROUP2_CORE_TOOL_REGISTRY, executeGroup2CoreTool],
  [GROUP2_IO_TOOL_REGISTRY, executeGroup2IoTool],
  [GROUP2_PLANNING_TOOL_REGISTRY, executeGroup2PlanningTool],
  [GROUP2_STATE_TOOL_REGISTRY, executeGroup2StateTool],
]);

export async function executeGroup2Tool(name, args = {}, context = {}) {
  const input = assertGroup2Input(args);
  for (const [registry, execute] of executors) {
    if (registry.some((tool) => tool.name === name)) {
      const result = await execute(name, input, context);
      return assertGroup2Output(result);
    }
  }
  throw new Error(`Unknown Group 2 tool: ${name}`);
}
