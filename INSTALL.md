# Install from GitHub

XZARVON is not published on npm. Install it directly from this repository.

## Requirements

- Node.js 20.19 or newer
- Python 3 (for `memory.*`, `knowledge.*`, `db.sqlite`, `code.python_ast`)
- Optional: Rust/Cargo (only for `code.rust_metrics`)

## Install

```bash
git clone https://github.com/Lodymain/XZARVON.git
cd XZARVON
npm install
npm test
```

## Connect to Claude Desktop

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`), using the absolute path of your clone:

```json
{
  "mcpServers": {
    "xzarvon": {
      "command": "node",
      "args": ["/absolute/path/to/XZARVON/mcp/server.js"]
    }
  }
}
```

Restart Claude Desktop. The tools appear in the tools menu.

## Connect to Claude Code

```bash
claude mcp add xzarvon -- node /absolute/path/to/XZARVON/mcp/server.js
```

## Security notes

- The MCP server uses stdio and runs only on your machine.
- `npm start` (browser studio and HTTP API) listens on all interfaces and has no authentication. Run it only on a trusted network.
- Set `XZARVON_WORKSPACE_DIR` only to a directory you own. Without it, the workspace file tools stay disabled.
