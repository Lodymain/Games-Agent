import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const PYTHON_SCRIPT = fileURLToPath(new URL("./python_ast.py", import.meta.url));
const PYTHON_TIMEOUT_MS = 5000;
const MAX_STDOUT_CHARACTERS = 256 * 1024;

function pythonError(message, code, statusCode = 502) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function runPythonAst(source) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(process.env.PYTHON || "python3", ["-I", PYTHON_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      reject(pythonError("Python 3 is required for code.python_ast.", "PYTHON_UNAVAILABLE", 503));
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
      finish(pythonError("Python analysis timed out.", "PYTHON_TIMEOUT"));
    }, PYTHON_TIMEOUT_MS);
    timeout.unref?.();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > MAX_STDOUT_CHARACTERS) {
        child.kill("SIGKILL");
        finish(pythonError("Python analysis returned too much data.", "PYTHON_OUTPUT_LIMIT"));
      }
    });
    child.stderr.resume();
    child.on("error", () => {
      finish(pythonError("Python 3 is required for code.python_ast.", "PYTHON_UNAVAILABLE", 503));
    });
    child.on("close", (code) => {
      if (finished) return;
      if (code !== 0) {
        finish(pythonError("Python analysis failed. Check the Python 3 installation.", "PYTHON_ANALYSIS_FAILED"));
        return;
      }
      try {
        const result = JSON.parse(stdout);
        if (!result || typeof result.valid !== "boolean" || !result.stats) throw new Error("Invalid result");
        finish(null, result);
      } catch {
        finish(pythonError("Python analysis returned an invalid response.", "PYTHON_INVALID_RESPONSE"));
      }
    });
    child.stdin.on("error", () => {
      // The child error/close handlers provide the sanitized public error.
    });
    try {
      child.stdin.end(source);
    } catch {
      child.kill("SIGKILL");
      finish(pythonError("Could not send source to Python analysis.", "PYTHON_INPUT_FAILED"));
    }
  });
}
