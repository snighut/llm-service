#!/usr/bin/env python3
"""Fast, offline preToolUse heuristic. No arguments or input are ever echoed."""

import json
from pathlib import PurePosixPath
import re
import sys


RELEVANT = re.compile(r"(?i)(?:.*[._-])?(?:bash|powershell|view|read|read_file|execute_command)$")
READ_TOOL = re.compile(r"(?i)(?:.*[._-])?(?:view|read|read_file)$")
DENY = "Potential credential disclosure blocked. Use a non-disclosing validation workflow."
ASK = "Credential retrieval needs explicit approval and a non-disclosing handling plan."
INVALID = "Tool input could not be checked safely. Correct the input before continuing."


def private_file(path):
    normalized = path.replace("\\", "/").rstrip("/")
    if re.match(r"^[a-z][a-z0-9+.-]*://", normalized, re.I):
        if not normalized.lower().startswith("file://"):
            return False
        normalized = normalized[7:]
    name = PurePosixPath(normalized).name.lower()
    if name.endswith(".pub") or name in (".env.example", ".env.sample", ".env.template"):
        return False
    return (
        name == ".env" or name.startswith(".env.")
        or name in ("id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
                    ".git-credentials", ".netrc", ".npmrc", ".pypirc",
                    "credentials", "credentials.json", "credentials.yaml",
                    "credentials.yml", "credential", "kubeconfig", "auth.json",
                    "api-key", "api_key", "password", "token")
        or name.endswith(("-password", "_password", "-api-key", "_api_key"))
        or name.endswith((".pem", ".key", ".p12", ".pfx"))
        or "/.kube/config" in normalized.lower()
        or normalized.lower().startswith("/proc/") and name == "environ"
    )


def decide(payload):
    if not isinstance(payload, dict):
        return "deny", INVALID
    name = payload.get("toolName", payload.get("tool_name"))
    if not isinstance(name, str):
        return "deny", INVALID
    if not RELEVANT.fullmatch(name):
        return None
    args = payload.get("toolArgs", payload.get("tool_input"))
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except (ValueError, TypeError):
            return "deny", INVALID
    if not isinstance(args, dict):
        return "deny", INVALID
    if READ_TOOL.fullmatch(name):
        path = args.get("path", args.get("file_path", args.get("filePath")))
        if not isinstance(path, str) or not path:
            return "deny", INVALID
        return ("deny", DENY) if private_file(path) else None
    command = args.get("command", args.get("script", args.get("code")))
    if not isinstance(command, str) or not command:
        return "deny", INVALID
    # Text matching is deliberately conservative, not a shell/PowerShell parser.
    dumps = (
        r"\bprintenv\b",
        r"(?:^|[;|&\n])\s*(?:sudo\s+)?env(?:\s+-[^\s;|&]+)*\s*(?:$|[;|&\n])",
        r"\bset\s+-[a-zA-Z]*x",
        r"\bset\s+-o\s+xtrace\b",
        r"(?:^|[;|&\n])\s*(?:set|export\s+-p|declare\s+-p)\s*(?:$|[;|&\n])",
        r"\b(?:bash|sh|zsh)\s+-[a-zA-Z]*x",
        r"\bset-psdebug\b.*-trace",
        r"\b(?:get-childitem|gci|dir|ls)\b[^\n;]*\benv:",
        r"\[environment\]::getenvironmentvariables\s*\(",
        r"\b(?:os\.environ\.items|dict\s*\(\s*os\.environ|process\.env\s*[),])",
        r"\b(?:print|pprint)\s*\([^)]*os\.environ",
        r"\b(?:echo|printf|write-output|write-host)\b[^\n;]*"
        r"(?:\$(?:env:)?(?:[a-z0-9_]*(?:token|secret|password|credential|api_key))\b)",
        r"\bkubectl\b[^\n;]*\bget\s+secrets?\b[^\n;]*(?:-o\b|--output)",
    )
    if any(re.search(pattern, command, re.I) for pattern in dumps):
        return "deny", DENY
    # Refuse raw file readers targeting recognizable private filenames.
    if re.search(r"\b(?:cat|head|tail|less|more|sed|awk|read|read_text|read_bytes|open|type|get-content|gc)\b", command, re.I):
        tokens = re.findall(r"""[^\s"'`;|&<>()]+""", command)
        if any(private_file(token) for token in tokens):
            return "deny", DENY
    retrieval = (
        r"\bkubectl\b[^\n;]*\bget\s+secrets?\b",
        r"\b(?:vault|op|bw)\s+(?:kv\s+get|read|item\s+get|get)\b",
        r"\bsecurity\s+find-(?:generic|internet)-password\b",
        r"\baws\s+(?:secretsmanager|ssm)\s+(?:get-secret-value|get-parameters?(?:-by-path)?)\b",
        r"\bgcloud\s+secrets\s+versions\s+access\b",
        r"\baz\s+keyvault\s+secret\b",
        r"\bgit\s+credential(?:-[a-z-]+)?\s+(?:fill|get)\b",
        r"\b(?:get_secret(?:_value)?|access_secret_version|get_password|get_credential)\s*\(",
        r"\b(?:secretsmanager|secretmanager|SecretClient|DefaultAzureCredential)\b",
        r"\b(?:getenv|os\.environ|process\.env|Get-Secret|Get-AzKeyVaultSecret)\b",
    )
    if any(re.search(pattern, command, re.I) for pattern in retrieval):
        return "ask", ASK
    return None


def main():
    try:
        # A local size cap keeps an unexpectedly large hook event fast/fail-closed.
        raw = sys.stdin.buffer.read(1024 * 1024 + 1)
        result = ("deny", INVALID) if len(raw) > 1024 * 1024 else decide(json.loads(raw))
    except Exception:
        result = ("deny", INVALID)
    if result:
        print(json.dumps({"permissionDecision": result[0], "permissionDecisionReason": result[1]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
