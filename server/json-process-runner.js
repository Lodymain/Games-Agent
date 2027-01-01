import { spawn } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_OUTPUT_CHARACTERS = 256 * 1024;
const MAX_INPUT_CHARACTERS = 1024 * 1024;

export function processError(message, code, statusCode = 502) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function runJsonProcess({
  command,
  args = [],
  input,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  maxOutputCharacters = MAX_OUTPUT_CHARACTERS,
}) {
  return new Promise((resolve, reject) => {
    const inputText = typeof input === "string" ? input : JSON.stringify(input);
    if (inputText.length > MAX_INPUT_CHARACTERS) {
      reject(processError("Process input is too large.", "PROCESS_INPUT_TOO_LARGE", 413));
      return;
    }

    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env });
    } catch {
      reject(processError("The isolated process could not be started.", "PROCESS_UNAVAILABLE", 503));
      return;
    }

    let stdout = "";
    let finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(value);
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish(processError("Isolated process timed out.", "PROCESS_TIMEOUT"));
    }, timeoutMs);
    timeout.unref?.();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > maxOutputCharacters) {
        child.kill("SIGKILL");
        finish(processError("Isolated process returned too much data.", "PROCESS_OUTPUT_LIMIT"));
      }
    });
    child.stderr.resume();
    child.on("error", () => {
      finish(processError("The isolated process is unavailable.", "PROCESS_UNAVAILABLE", 503));
    });
    child.on("close", () => {
      if (finished) return;
      try {
        finish(null, JSON.parse(stdout));
      } catch {
        finish(processError("The isolated process returned an invalid response.", "PROCESS_INVALID_RESPONSE"));
      }
    });
    child.stdin.on("error", () => {
      // The child error/close handlers provide the sanitized public error.
    });
    try {
      child.stdin.end(inputText);
    } catch {
      child.kill("SIGKILL");
      finish(processError("Could not send input to the isolated process.", "PROCESS_INPUT_FAILED"));
    }
  });
}
