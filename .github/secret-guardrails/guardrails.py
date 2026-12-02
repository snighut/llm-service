#!/usr/bin/env python3
"""Portable, fail-closed Git hooks. Child diagnostics are intentionally private."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid


EVENTS = (
    "applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit "
    "prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge "
    "pre-push pre-receive update proc-receive post-receive post-update "
    "reference-transaction push-to-checkout pre-auto-gc post-rewrite "
    "sendemail-validate fsmonitor-watchman p4-changelist p4-prepare-changelist "
    "p4-post-changelist p4-pre-submit post-index-change"
).split()
# These protocols require stdout to reach Git. Refuse adoption rather than leak
# arbitrary child output or silently break the protocol.
PROTOCOL_EVENTS = ("fsmonitor-watchman", "proc-receive")
FILES = ("guardrails.py", "gitleaks.toml", "empty.gitleaksignore")
OID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})\Z")
SCHEMA = 1


class Blocked(Exception):
    """Only fixed, non-sensitive messages may be used here."""


def run(argv, *, cwd=None, data=None, env=None, ok=(0,)):
    try:
        result = subprocess.run(
            [str(a) for a in argv], cwd=cwd, input=data, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
        )
    except (OSError, ValueError):
        raise Blocked("A required child process could not run.") from None
    if result.returncode not in ok:
        raise Blocked("A required child process failed; its output was withheld.")
    return result


def git(repo, *args, data=None, ok=(0,), env=None):
    return run(
        ["git", "-c", "core.quotePath=true", "-c", "core.fsmonitor=false",
         "-c", "core.untrackedCache=false", "-C", str(repo), *args],
        data=data, ok=ok, env=env,
    )


def text(result):
    return result.stdout.decode("utf-8", "surrogateescape").rstrip("\n")


def repository(path):
    path = Path(path).absolute()
    git(path, "rev-parse", "--git-dir")
    return path


def common_dir(repo):
    value = Path(text(git(repo, "rev-parse", "--git-common-dir")))
    return (repo / value).resolve()


def worktree_dir(repo):
    value = Path(text(git(repo, "rev-parse", "--git-dir")))
    return (repo / value).resolve()


def config(repo, *scope):
    result = git(repo, "config", "--includes", *scope, "--get-all", "core.hooksPath", ok=(0, 1))
    values = result.stdout.decode("utf-8", "surrogateescape").splitlines()
    if scope and len(values) > 1:
        raise Blocked("Multiple hooksPath values require manual reconciliation.")
    return values[-1] if values else None


def hook_path(value, repo):
    value = os.path.expanduser(value)
    if "\n" in value or "%(" in value:
        raise Blocked("This hooksPath syntax needs manual reconciliation.")
    return (repo / value).absolute()


def data_home():
    base = os.environ.get("XDG_DATA_HOME")
    path = Path(base) if base else Path.home() / ".local" / "share"
    if not path.is_absolute():
        raise Blocked("XDG_DATA_HOME must be absolute.")
    return path / "agent-guardrails"


def owned_directory(path):
    if path.is_symlink() or not path.is_dir():
        raise Blocked("The installation directory is not a private directory.")
    info = path.stat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o022:
        raise Blocked("The installation directory must be user-owned and not shared-writable.")


def write_new(path, content, mode=0o600):
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "wb") as stream:
        stream.write(content)


def atomic_json(path, value):
    pending = path.with_name(path.name + "." + uuid.uuid4().hex)
    try:
        write_new(pending, (json.dumps(value, indent=2) + "\n").encode())
        os.replace(str(pending), str(path))
    finally:
        if pending.exists():
            pending.unlink()


def load_state(root):
    owned_directory(root)
    try:
        state = json.loads((root / "state.json").read_text())
    except (OSError, ValueError):
        raise Blocked("Installation state is unavailable or invalid.") from None
    if state.get("schema") != SCHEMA:
        raise Blocked("Unsupported installation state.")
    return state


def wrapper(root, event):
    # Shell quoting is restricted to public executable/configuration paths.
    import shlex
    return (
        "#!/bin/sh\nexec " + shlex.quote(sys.executable) + " "
        + shlex.quote(str(root / "bundle" / "guardrails.py"))
        + " hook --state " + shlex.quote(str(root)) + " "
        + event + ' "$@"\n'
    ).encode()


def expected_artifacts(root):
    bundle = root / "bundle"
    for filename in FILES:
        yield bundle / filename
    for event in EVENTS:
        yield root / "hooks" / event


def assert_integrity(root, state):
    owned_directory(root / "bundle")
    owned_directory(root / "hooks")
    for path in expected_artifacts(root):
        if path.is_symlink() or not path.is_file():
            raise Blocked("An installed guardrail file is missing or replaced.")
        if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o022:
            raise Blocked("An installed guardrail file has unsafe ownership or permissions.")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != state["hashes"].get(str(path.relative_to(root))):
            raise Blocked("Installed guardrail files changed; reconcile explicitly.")


def chain_directories(repo, state):
    directories = [common_dir(repo) / "hooks"]
    if state["original_global"] is not None:
        directories.append(hook_path(state["original_global"], repo))
    record = state["repos"].get(str(common_dir(repo)))
    if record:
        for value in record["original_paths"]:
            directories.append(hook_path(value, repo))
    for value in state.get("worktrees", {}).get(str(worktree_dir(repo)), []):
        directories.append(hook_path(value, repo))
    unique = []
    for path in directories:
        resolved = path.resolve()
        if resolved not in unique:
            unique.append(resolved)
    return unique


def refuse_protocol_hooks(repo, state):
    for directory in chain_directories(repo, state):
        for event in PROTOCOL_EVENTS:
            path = directory / event
            if path.is_file() and os.access(str(path), os.X_OK):
                raise Blocked("A stdout-protocol hook needs manual integration; installation was refused.")


def effective_covered(repo, root):
    effective = config(repo)
    return effective is not None and hook_path(effective, repo).resolve() == (root / "hooks").resolve()


def install(args):
    root = Path(args.directory).absolute() if args.directory else data_home()
    source = Path(__file__).resolve().parent
    repos = [repository(p) for p in args.repo]
    cwd = Path.cwd()
    conditional = git(cwd, "config", "--global", "--includes", "--name-only",
                      "--get-regexp", r"^includeif\.", ok=(0, 1))
    if conditional.stdout:
        raise Blocked("Conditional global includes need manual integration before installation.")
    if root.exists():
        state = load_state(root)
        assert_integrity(root, state)
        if config(cwd, "--global") != str(root / "hooks"):
            raise Blocked("Global hooksPath changed; reconcile explicitly before reinstalling.")
        for filename in FILES:
            if (source / filename).read_bytes() != (root / "bundle" / filename).read_bytes():
                raise Blocked("Bundle updates require a reviewed new installation directory.")
    else:
        original = config(cwd, "--global")
        if original is not None and not args.chain_existing:
            raise Blocked("Existing global hooksPath found; review and use --chain-existing.")
        state = {"schema": SCHEMA, "original_global": original, "repos": {},
                 "worktrees": {}, "hashes": {}}
    # Preflight all requested repositories before writing any configuration.
    edits = []
    for repo in repos:
        key = str(common_dir(repo))
        record = state["repos"].get(key, {"original_paths": []})
        record = {"original_paths": list(record["original_paths"])}
        has_worktree_config = text(git(repo, "config", "--bool", "--get",
                                       "extensions.worktreeConfig", ok=(0, 1))) == "true"
        scopes = ("--local", "--worktree") if has_worktree_config else ("--local",)
        for scope in scopes:
            value = config(repo, scope)
            if value is not None and hook_path(value, repo).resolve() != (root / "hooks").resolve():
                if not args.chain_existing:
                    raise Blocked("Repository override found; review and use --chain-existing.")
                if scope == "--local":
                    if value not in record["original_paths"]:
                        record["original_paths"].append(value)
                else:
                    originals = state["worktrees"].setdefault(str(worktree_dir(repo)), [])
                    if value not in originals:
                        originals.append(value)
                edits.append((repo, scope))
        state["repos"][key] = record
        refuse_protocol_hooks(repo, state)
    if not root.exists():
        root.mkdir(parents=True, mode=0o700)
        owned_directory(root)
        (root / "bundle").mkdir(mode=0o700)
        (root / "hooks").mkdir(mode=0o700)
        for filename in FILES:
            write_new(root / "bundle" / filename, (source / filename).read_bytes())
        for event in EVENTS:
            write_new(root / "hooks" / event, wrapper(root, event), 0o700)
        state["hashes"] = {
            str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in expected_artifacts(root)
        }
    atomic_json(root / "state.json", state)
    # Write an explicit override; never delete existing hooks or other settings.
    git(cwd, "config", "--global", "--replace-all", "core.hooksPath", str(root / "hooks"))
    for repo, scope in edits:
        git(repo, "config", scope, "--replace-all", "core.hooksPath", str(root / "hooks"))
    print("Installed. Original hook paths were recorded for chaining; run doctor in each repository.")
    return 0


def doctor(args):
    root = Path(args.directory).absolute() if args.directory else data_home()
    state = load_state(root)
    assert_integrity(root, state)
    if config(Path.cwd(), "--global") != str(root / "hooks"):
        raise Blocked("Global hook coverage was overridden.")
    scanner_ready(root / "bundle")
    for path in args.repo or [str(Path.cwd())]:
        repo = repository(path)
        if not effective_covered(repo, root):
            raise Blocked("A repository, worktree, conditional, or environment hook override bypasses coverage.")
        refuse_protocol_hooks(repo, state)
    print("Doctor passed for the explicitly checked contexts only; other repositories may override hooks.")
    return 0


def clean_scanner_env():
    # Preserve ordinary process configuration, not scanner/repository overrides.
    return {
        key: value for key, value in os.environ.items()
        if not key.startswith(("GITLEAKS_", "GIT_"))
    }


def scanner_ready(bundle):
    if (bundle / ".gitleaksignore").exists():
        raise Blocked("The trusted scanner directory contains an unexpected suppression file.")
    result = run(["gitleaks", "version", "--redact=100"], cwd=bundle, env=clean_scanner_env())
    if result.stdout.strip() not in (b"8.30.1", b"v8.30.1"):
        raise Blocked("This bundle requires the reviewed Gitleaks version 8.30.1.")


def scan_blob(content, bundle):
    # No report is requested. Both byte streams remain in process memory, even
    # when a broken scanner emits unredacted input or a raw exception.
    result = run([
        "gitleaks", "stdin", "--config", bundle / "gitleaks.toml",
        "--gitleaks-ignore-path", bundle / "empty.gitleaksignore",
        "--ignore-gitleaks-allow", "--redact=100", "--no-banner", "--no-color",
        "--exit-code=23",
    ], cwd=bundle, data=content, env=clean_scanner_env(), ok=tuple(range(256)))
    if result.returncode == 23:
        raise Blocked("Secret scan blocked content. Scanner details were withheld; remediate without bypassing.")
    if result.returncode:
        raise Blocked("Secret scanner failed; content was blocked and child diagnostics withheld.")


def index_blobs(repo, changed=True):
    if changed:
        names = git(repo, "diff", "--cached", "--name-only", "-z", "--no-renames",
                    "--no-ext-diff", "--no-textconv", "--diff-filter=ACMT", "--").stdout
        paths = set(names.split(b"\0")[:-1])
    else:
        paths = None
    entries = git(repo, "ls-files", "--stage", "-z").stdout.split(b"\0")
    for entry in entries:
        if not entry:
            continue
        header, name = entry.split(b"\t", 1)
        mode, oid, stage = header.split()
        if stage != b"0":
            raise Blocked("Unmerged index entries cannot be scanned safely.")
        if (paths is None or name in paths) and mode != b"160000":
            yield oid.decode("ascii")


def resolve_commit(repo, oid):
    if not OID.fullmatch(oid) or set(oid) == {"0"}:
        raise Blocked("A nondeletion commit range could not be resolved.")
    return text(git(repo, "rev-parse", "--verify", oid + "^{commit}"))


def ensure_complete(repo):
    if text(git(repo, "rev-parse", "--is-shallow-repository")) != "false":
        raise Blocked("Shallow history is not accepted; fetch complete history and retry.")
    if git(repo, "replace", "-l").stdout:
        raise Blocked("Replacement objects are not accepted for history scans.")
    grafts = common_dir(repo) / "info" / "grafts"
    if grafts.exists() and grafts.read_bytes().strip():
        raise Blocked("History grafts are not accepted for history scans.")


def outgoing(repo, head, bases):
    ensure_complete(repo)
    head = resolve_commit(repo, head)
    bases = [resolve_commit(repo, base) for base in bases]
    return text(git(repo, "rev-list", "--topo-order", head, *["^" + b for b in bases], "--")).splitlines()


def commit_blobs(repo, commits):
    for commit in commits:
        # -m includes merge resolutions against every parent; --root includes
        # initial commits. Read tree object IDs, never worktree bytes or textconv.
        diff = git(repo, "diff-tree", "--root", "-m", "-r", "--raw", "-z",
                   "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv",
                   "--diff-filter=ACMT", commit, "--").stdout.split(b"\0")
        for index in range(0, len(diff) - 1, 2):
            fields = diff[index].split()
            if len(fields) != 5 or not fields[0].startswith(b":"):
                raise Blocked("Commit changes could not be parsed safely.")
            if fields[1] != b"160000":
                yield fields[3].decode("ascii")


def scan_objects(repo, objects, bundle, exact=None):
    seen = set()
    for oid in objects:
        if oid in seen:
            continue
        seen.add(oid)
        content = git(repo, "cat-file", "blob", oid).stdout
        if exact is not None:
            if any(value in content for value in exact):
                raise Blocked("An exact plaintext or base64 credential match was found; details withheld.")
        else:
            scan_blob(content, bundle)


def push_commits(repo, payload, remote):
    try:
        lines = [line.split() for line in payload.decode("ascii").splitlines()]
    except UnicodeError:
        raise Blocked("Push updates could not be parsed safely.") from None
    for fields in lines:
        if len(fields) != 4 or not OID.fullmatch(fields[1]) or not OID.fullmatch(fields[3]):
            raise Blocked("Push updates could not be parsed safely.")
    commits = []
    remote_bases = None
    for _, head, _, base in lines:
        if set(head) == {"0"}:
            continue
        if set(base) != {"0"}:
            bases = [base]
        else:
            if remote_bases is None:
                # Cached remote-tracking refs can be stale and are not proof of
                # remote reachability. Refuse credential-bearing URL arguments.
                if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_./-]*", remote):
                    raise Blocked("New branches require a named remote; URL pushes need manual integration.")
                advertised = git(repo, "ls-remote", "--heads", "--", remote).stdout.splitlines()
                remote_bases = []
                for line in advertised:
                    parts = line.split()
                    if len(parts) != 2:
                        raise Blocked("Remote history could not be resolved.")
                    remote_bases.append(resolve_commit(repo, parts[0].decode("ascii")))
            bases = remote_bases
        commits.extend(outgoing(repo, head, bases))
    return list(dict.fromkeys(commits))


def stdin_bytes():
    return sys.stdin.buffer.read()


def invoke_hook(args):
    root = Path(args.state).absolute()
    state = load_state(root)
    assert_integrity(root, state)
    repo = repository(Path.cwd())
    if not effective_covered(repo, root):
        raise Blocked("Hook coverage was overridden.")
    refuse_protocol_hooks(repo, state)
    payload = b"" if sys.stdin.isatty() else stdin_bytes()
    blocked = False
    # Run formatters/index-mutating hooks first, so the final scan covers the
    # staged bytes that will actually be committed.
    for directory in chain_directories(repo, state):
        path = directory / args.event
        if path.is_file() and os.access(str(path), os.X_OK):
            if path.resolve() == (root / "hooks" / args.event).resolve():
                raise Blocked("A hook-chain recursion was detected.")
            result = run([path, *args.arguments], cwd=repo, data=payload, ok=tuple(range(256)))
            if result.returncode:
                print("An existing hook failed; its output was withheld.", file=sys.stderr)
                blocked = True
    if args.event in ("pre-commit", "pre-push"):
        try:
            bundle = root / "bundle"
            scanner_ready(bundle)
            if args.event == "pre-commit":
                objects = index_blobs(repo)
            else:
                if len(args.arguments) != 2:
                    raise Blocked("Push context is incomplete.")
                objects = commit_blobs(repo, push_commits(repo, payload, args.arguments[0]))
            scan_objects(repo, objects, bundle)
        except Blocked as error:
            print(str(error), file=sys.stderr)
            blocked = True
    return 1 if blocked else 0


def scan_command(args):
    repo = repository(args.repo)
    bundle = Path(__file__).resolve().parent
    exact = None
    if args.command == "verify-exact":
        value = stdin_bytes()
        if not value:
            raise Blocked("Exact verification requires nonempty credential bytes on private stdin.")
        exact = (value, base64.b64encode(value))
    else:
        scanner_ready(bundle)
    if args.staged:
        objects = index_blobs(repo)
    elif args.head:
        if args.base is None:
            raise Blocked("Specify an explicit base (all-zero for an initial history).")
        bases = [] if OID.fullmatch(args.base) and set(args.base) == {"0"} else [args.base]
        objects = commit_blobs(repo, outgoing(repo, args.head, bases))
    elif args.all_history:
        ensure_complete(repo)
        commits = text(git(repo, "rev-list", "--all", "--")).splitlines()
        objects = commit_blobs(repo, commits)
    elif exact is not None:
        objects = index_blobs(repo, changed=False)
    else:
        raise Blocked("Select staged content or an explicit commit range.")
    scan_objects(repo, objects, bundle, exact=exact)
    print("Exact verification passed." if exact else "Secret scan passed.")
    return 0


def main(argv=None):
    class PrivateParser(argparse.ArgumentParser):
        def error(self, message):
            raise Blocked("Invalid guardrail arguments; values withheld.")

    parser = PrivateParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("install", "doctor"):
        sub = commands.add_parser(command)
        sub.add_argument("--directory", help="absolute user-owned installation directory")
        sub.add_argument("--repo", action="append", default=[])
        if command == "install":
            sub.add_argument("--chain-existing", action="store_true")
    hook = commands.add_parser("hook")
    hook.add_argument("--state", required=True)
    hook.add_argument("event", choices=EVENTS)
    hook.add_argument("arguments", nargs=argparse.REMAINDER)
    for command in ("scan", "verify-exact"):
        sub = commands.add_parser(command)
        sub.add_argument("--repo", default=".")
        sub.add_argument("--base")
        group = sub.add_mutually_exclusive_group()
        group.add_argument("--staged", action="store_true")
        group.add_argument("--head")
        group.add_argument("--all-history", action="store_true")
    try:
        args = parser.parse_args(argv)
        if args.command == "install":
            return install(args)
        if args.command == "doctor":
            return doctor(args)
        if args.command == "hook":
            return invoke_hook(args)
        return scan_command(args)
    except Blocked as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception:
        # Never render an exception from a subprocess, parser, filesystem path,
        # JSON payload, or credential-bearing SDK/transport operation.
        print("Guardrail blocked the operation. Configuration, history, scanner, or hooks need attention; private details withheld.",
              file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Guardrail interrupted; operation blocked.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
