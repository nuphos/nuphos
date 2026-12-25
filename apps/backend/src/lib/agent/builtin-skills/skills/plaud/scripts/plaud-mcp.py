"""Read-only access to the hosted Plaud MCP server with the selected grant."""
import http.client
import json
import os
import sys

READS = {"get_current_user", "list_files", "get_file", "get_note", "get_transcript"}
LIMIT = 16 * 1024 * 1024


def rpc(headers, method, request_id=None, params=None):
    message = {"jsonrpc": "2.0", "method": method}
    if request_id is not None:
        message["id"] = request_id
    if params is not None:
        message["params"] = params
    # Fixed destination; never follow redirects with the bearer token.
    conn = http.client.HTTPSConnection("mcp.plaud.ai", timeout=45)
    try:
        conn.request("POST", "/mcp", json.dumps(message), headers)
        response = conn.getresponse()
        if not 200 <= response.status < 300:
            raise SystemExit(f"Plaud MCP {method} failed (HTTP {response.status})")
        if request_id is None:
            return
        if method == "initialize" and response.getheader("Mcp-Session-Id"):
            headers["Mcp-Session-Id"] = response.getheader("Mcp-Session-Id")
        if "text/event-stream" in response.getheader("Content-Type", ""):
            remaining = LIMIT
            while True:
                line = response.readline(remaining + 1)
                remaining -= len(line)
                if not line or remaining < 0:
                    raise ValueError()
                if line.startswith(b"data:"):
                    reply = json.loads(line[5:])
                    if reply.get("id") == request_id:
                        break
        else:
            raw = response.read(LIMIT + 1)
            if len(raw) > LIMIT:
                raise ValueError()
            reply = json.loads(raw)
        if reply.get("id") != request_id or reply.get("jsonrpc") != "2.0" or "error" in reply:
            raise ValueError()
        result = reply["result"]
        if result.get("isError"):
            raise SystemExit("Plaud MCP rejected the tool call. Check the tool schema and account access.")
        return result
    finally:
        conn.close()


def main():
    tool = sys.argv[1]
    if tool not in READS and tool != "tools":
        raise SystemExit("Unsupported read operation")
    args = json.load(sys.stdin) if sys.argv[2:] == ["-"] else {}
    if not isinstance(args, dict):
        raise ValueError()
    headers = {"Authorization": "Bearer " + os.environ["PLAUD_ACCESS_TOKEN"],
               "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    init = rpc(headers, "initialize", 1, {
        "protocolVersion": "2025-03-26", "capabilities": {},
        "clientInfo": {"name": "nuphos", "version": "1"}})
    version = init["protocolVersion"]
    if version not in ("2025-03-26", "2025-06-18", "2025-11-25"):
        raise ValueError()
    headers["MCP-Protocol-Version"] = version
    rpc(headers, "notifications/initialized")
    if tool == "tools":
        result = rpc(headers, "tools/list", 2)
        return {t["name"]: t.get("inputSchema") for t in result["tools"] if t["name"] in READS}
    result = rpc(headers, "tools/call", 2, {"name": tool, "arguments": args})
    return result.get("structuredContent") or result.get("content")


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception:
        sys.exit("Plaud MCP request failed. Check setup and JSON input; no response body logged.")
