const MAX_SYMBOLS = 80;
const MAX_DIAGNOSTICS = 20;
let typescriptPromise;

async function loadTypeScript() {
  if (!typescriptPromise) {
    typescriptPromise = import("typescript").then((module) => module.default || module);
  }
  return typescriptPromise;
}

function codeError(message, code, statusCode = 502) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function lineCount(source) {
  if (!source) return 0;
  const lines = source.split(/\r\n|\r|\n/).length;
  return /[\r\n]$/.test(source) ? lines - 1 : lines;
}

function scriptKind(ts, language) {
  switch (language) {
    case "javascript": return ts.ScriptKind.JS;
    case "jsx": return ts.ScriptKind.JSX;
    case "tsx": return ts.ScriptKind.TSX;
    default: return ts.ScriptKind.TS;
  }
}

function symbolKind(ts, node) {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) return "import";
  return null;
}

function symbolName(ts, node, sourceFile, kind) {
  if (kind === "import" && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text.slice(0, 160);
  }
  if (node.name) {
    try {
      return node.name.getText(sourceFile).slice(0, 160);
    } catch {
      return "<unknown>";
    }
  }
  return kind === "function" ? "<anonymous>" : "<unknown>";
}

function diagnosticInfo(ts, diagnostic) {
  let line = 0;
  let column = 0;
  if (diagnostic.file && diagnostic.start !== undefined) {
    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    line = position.line + 1;
    column = position.character + 1;
  }
  return {
    line,
    column,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").slice(0, 300),
  };
}

export async function analyzeJavaScriptLike(source, options = {}) {
  let ts;
  try {
    ts = await loadTypeScript();
  } catch {
    throw codeError("The TypeScript parser is not installed.", "TYPESCRIPT_UNAVAILABLE", 503);
  }

  const language = options.language || "typescript";
  const filename = options.filename || `source.${language === "javascript" ? "js" : language === "jsx" ? "jsx" : language === "tsx" ? "tsx" : "ts"}`;
  const kind = scriptKind(ts, language);
  let sourceFile;
  let diagnostics;
  try {
    sourceFile = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, kind);
    const transpiled = ts.transpileModule(source, {
      fileName: filename,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        allowJs: true,
        checkJs: false,
        ...(kind === ts.ScriptKind.JSX || kind === ts.ScriptKind.TSX ? { jsx: ts.JsxEmit.ReactJSX } : {}),
      },
    });
    diagnostics = transpiled.diagnostics || [];
  } catch {
    throw codeError("The JavaScript/TypeScript source could not be parsed.", "TYPESCRIPT_PARSE_FAILED");
  }

  const stats = {
    lines: lineCount(source),
    characters: source.length,
    functions: 0,
    classes: 0,
    imports: 0,
    statements: 0,
  };
  const symbols = [];
  const includeSymbols = options.includeSymbols !== false;

  function visit(node) {
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)) stats.functions += 1;
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) stats.classes += 1;
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) stats.imports += 1;
    if (
      ts.isExpressionStatement(node) ||
      ts.isVariableStatement(node) ||
      ts.isReturnStatement(node) ||
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isTryStatement(node) ||
      ts.isThrowStatement(node)
    ) stats.statements += 1;

    const kind = symbolKind(ts, node);
    if (kind && includeSymbols && symbols.length < MAX_SYMBOLS) {
      let line = 0;
      try {
        line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      } catch {
        line = 0;
      }
      symbols.push({ kind, name: symbolName(ts, node, sourceFile, kind), line });
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  return {
    valid: diagnostics.length === 0,
    stats,
    symbols,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS).map((diagnostic) => diagnosticInfo(ts, diagnostic)),
  };
}
