import { fileURLToPath } from "node:url";
import { processError, runJsonProcess } from "./json-process-runner.js";

const MANIFEST = fileURLToPath(new URL("../rust/Cargo.toml", import.meta.url));

export async function executeRustMetrics(source) {
  const binary = process.env.XZARVON_RUST_BIN;
  const command = binary || process.env.CARGO || "cargo";
  const args = binary ? [] : ["run", "--quiet", "--manifest-path", MANIFEST];
  let result;
  try {
    result = await runJsonProcess({ command, args, input: source, timeoutMs: 60000 });
  } catch (error) {
    if (error.code === "PROCESS_UNAVAILABLE") {
      throw processError("Rust/Cargo is required for code.rust_metrics. Install it or set XZARVON_RUST_BIN.", "RUST_UNAVAILABLE", 503);
    }
    throw error;
  }
  if (!result || !Number.isInteger(result.lines) || !Number.isInteger(result.characters) || !Number.isInteger(result.words) || !Number.isInteger(result.functions)) {
    throw processError("The Rust metrics adapter returned an invalid response.", "RUST_INVALID_RESPONSE");
  }
  return {
    valid: true,
    stats: {
      lines: result.lines,
      characters: result.characters,
      words: result.words,
      functions: result.functions,
    },
    symbols: [],
    diagnostics: [],
  };
}
