# Alibi for coding agents

Check whether an API change altered observed database writes or reads even when its HTTP status stayed the same. This local developer preview includes an Agent Skill, JSON CLI and stdio MCP server under MIT.

## Install

Use Node 20+ and the [matching Alibi source](https://github.com/valid22/alibi-ai/tree/skills). Extract the alibi directory into your client's skills directory, such as ~/.agents/skills/alibi for Codex, .claude/skills/alibi for Claude Code or .cursor/skills/alibi for Cursor. Restart skill discovery. Run the CLI directly from the extracted directory.

```sh
node scripts/cli.mjs --help
node scripts/cli.mjs list-projects
export ALIBI_PROJECT_ID=demo-coffee
node scripts/cli.mjs doctor
node scripts/cli.mjs list-cases
```

For MCP, run `npm ci --ignore-scripts` inside the extracted directory. Alternatively install the supplied npm tarball in a tools directory with `npm install --ignore-scripts /path/to/alibi-ai-agent-0.1.0.tgz` and use node_modules/.bin/alibi and node_modules/.bin/alibi-mcp. No registry publication is required.

Example MCP configuration for clients using JSON, with a host control plane on port 4100

```json
{
  "mcpServers": {
    "alibi": {
      "command": "node",
      "args": ["/absolute/path/to/alibi/scripts/mcp.mjs"],
      "env": {"ALIBI_PROJECT_ID": "demo-coffee"}
    }
  }
}
```

For Codex use this entry in config.toml

```toml
[mcp_servers.alibi]
command = "node"
args = ["/absolute/path/to/alibi/scripts/mcp.mjs"]
env_vars = ["ALIBI_PROJECT_ID", "ALIBI_CONTROL_PLANE_URL", "ALIBI_API_KEY", "ALIBI_ALLOW_WRITES", "ALIBI_TARGET_URL"]
```

## Permissions and limits

- Eight read tools are advertised by default. Set ALIBI_CONTROL_PLANE_URL to a loopback origin (default http://127.0.0.1:4100). Supply ALIBI_PROJECT_ID for project operations. See [setup](references/setup.md) to instrument a project.
- To add start, stop, save and verify, inject ALIBI_API_KEY via your client's secret settings and set ALIBI_ALLOW_WRITES=1. Set ALIBI_TARGET_URL to the test app's loopback origin for verification, e.g. http://127.0.0.1:4200. Restart MCP after configuration changes. Use a restricted test actor. Do not commit keys.
- Run `alibi verify CASE_ID` for each trusted case. Exit 0 means passed, 1 means drift and 2 means execution error or incomplete evidence. Only verify uses this gate. CLI output is JSON except help. Invoke `alibi --help` for all operations. MCP uses alibi_ plus the command with underscores and named inputs matching the CLI placeholders.
- The local server sends requests to your control plane, which calls the application. No marketplace API or telemetry is required. Reports omit raw bodies, snapshot contents and values. Names, paths, keys and field names can still be sensitive. The control plane holds raw observations. Use synthetic fixtures and a trusted local network. Keep both services private.
- Neither interface exposes approval or baseline changes. Operators may set ALIBI_FREEZE_REFERENCES=1 on the control plane after provisioning to block reference changes via its API. The demo control plane is not a security boundary against agents with shell access. Keep protected references and administration outside their control.
- Replay API cases sequentially against one worker. Strict replay sends JSON and Alibi headers and omits original headers. Browser steps, arbitrary authentication flows and full response-body equality are unsupported. Verification compares status and instrumented observations. New recordings do not automatically restore fixtures. Prepare the sandbox before driving a journey.
- To uninstall, remove the MCP entry and skill directory. Removing the client leaves recorded server data intact.

Try asking your agent to verify the checkout journey before and after a payment refactor and report any changes in observed writes.
