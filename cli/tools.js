import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { executeAgentTool } from "../server/agent-tools.js";
import { P2_TOOL_REGISTRY } from "../server/p2-tools.js";
import { WORKSPACE_TOOL_REGISTRY } from "../server/workspace.js";
import { buildToolPrompt, listToolRegistry } from "../server/tool-registry.js";

function printHelp() {
  console.log(`VoiceForge creative tools CLI

Usage:
  node cli/tools.js tools [--category 3d|sprites|language|web|code|context|database|memory|data|developer|artifacts|hub|files]
  node cli/tools.js prompt [--category 3d|sprites|language|web|code|context|database|memory|data|developer|artifacts|hub|files]
  node cli/tools.js call <tool-name> [json] [--input file.json]
  node cli/tools.js call <tool-name> [json] --output file.obj|file.glb|file.png

Examples:
  node cli/tools.js call mesh.create '{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}'
  node cli/tools.js call mesh.export_glb '{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}' --output output/custom.glb
  node cli/tools.js call sprite.create '{"width":8,"height":8,"color":"#b5f36a"}' --output output/pixel.png
  node cli/tools.js call web.extract '{"url":"https://example.com","maxTokens":800}'
  node cli/tools.js call code.typescript_ast '{"source":"const answer: number = 42;"}'
  node cli/tools.js call context.json_shrink '{"value":{"empty":null,"keep":42},"removeEmpty":true}'
  node cli/tools.js call db.sqlite '{"operations":[{"sql":"select 1 as value"}]}'
  node cli/tools.js call memory.vault '{"action":"put","namespace":"demo","text":"Persistent agent memory."}'
  node cli/tools.js call memory.search '{"namespace":"demo","query":"agent memory"}'
  node cli/tools.js call data.forge '{"data":"a: 1\\n","from":"yaml","to":"json"}'
  node cli/tools.js call artifact.save '{"id":"demo","content":"hello","mimeType":"text/plain"}'
  node cli/tools.js call hub.discover '{"query":"DataForge"}'
  node cli/tools.js call hub.run '{"objective":"detect data","steps":[{"tool":"data.detect","args":{"data":"a: 1"}}]}'
  hub.run side-effecting steps require explicit authorized/allowSideEffects
  and allowTools; these flags do not prove human approval.
  node cli/tools.js tools --category files
  node cli/tools.js tools --category sprites

The call command reads JSON from an argument, --input, or stdin. Binary output
is written to --output; without --output, metadata is printed as JSON.`);
}

function parseArguments(argv) {
  const options = { json: false };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const nextValue = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${argument} requires a value.`);
      return argv[index];
    };
    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--json") options.json = true;
    else if (argument === "--category") options.category = nextValue();
    else if (argument === "--input") options.input = nextValue();
    else if (argument === "--output") options.output = nextValue();
    else if (argument.startsWith("--")) throw new Error(`Unknown option: ${argument}`);
    else positional.push(argument);
  }
  options.positional = positional;
  return options;
}

async function readStandardInput() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help || !options.positional.length) {
    printHelp();
    return;
  }
  const [command, ...rest] = options.positional;

  if (command === "tools") {
    const tools = listToolRegistry(options.category);
    if (options.json) console.log(JSON.stringify(tools, null, 2));
    else {
      for (const tool of tools) console.log(`${tool.category.padEnd(9)} ${tool.name.padEnd(22)} ${tool.description}`);
    }
    return;
  }

  if (command === "prompt") {
    const result = buildToolPrompt(options.category);
    console.log(options.json ? JSON.stringify(result, null, 2) : result.prompt);
    return;
  }

  if (command !== "call") throw new Error(`Unknown command: ${command}`);
  const [toolName, inlineJson] = rest;
  if (!toolName) throw new Error("A tool name is required.");

  let inputText = inlineJson;
  if (!inputText && options.input) inputText = await readFile(options.input, "utf8");
  if (!inputText && !process.stdin.isTTY) inputText = await readStandardInput();
  const input = inputText?.trim() ? JSON.parse(inputText) : {};
  const result = await executeAgentTool(toolName, input);

  if (options.output) {
    const outputPath = path.resolve(options.output);
    await mkdir(path.dirname(outputPath), { recursive: true });
    if (result.binary) await writeFile(outputPath, result.binary);
    else if (result.payload.text !== undefined) await writeFile(outputPath, result.payload.text);
    else await writeFile(outputPath, `${JSON.stringify(result.payload, null, 2)}\n`);
    console.log(`Wrote ${outputPath}`);
    return;
  }

  // New P2 tools always use machine-readable JSON by default. Preserve the
  // legacy CLI's plain-text and pretty-print behavior for existing tools.
  const isP2Tool = P2_TOOL_REGISTRY.some((tool) => tool.name === toolName);
  const isCompactTool = isP2Tool
    || WORKSPACE_TOOL_REGISTRY.some((tool) => tool.name === toolName)
    || toolName === "hub.run";
  if (!options.json && !isCompactTool && result.payload.text !== undefined) {
    console.log(result.payload.text);
    return;
  }
  console.log(JSON.stringify(result.payload, null, !options.json && isCompactTool ? 0 : 2));
}

main().catch((error) => {
  console.error(`VoiceForge tools CLI error: ${error.message}`);
  process.exitCode = 1;
});
