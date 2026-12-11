#!/usr/bin/env python3
"""
Secret Scanning Script for WorkPilot AI Framework
================================================

Scans staged git files for potential secrets before commit.
Designed to prevent accidental exposure of API keys, tokens, and credentials.
`.husky/pre-commit` runs it on every commit to this repository; staged files
are read from the index, so what is scanned is what the commit holds.

Usage (from the repository root):
    python apps/backend/security/scan_secrets.py [--staged-only] [--all-files] [--path PATH]

A line carrying `pragma: allowlist secret` is not reported; a regex in
`.secretsignore` at the root skips every path it matches.

Exit codes:
    0 - No secrets detected
    1 - Potential secrets found (commit should be blocked)
    2 - Error occurred during scanning
"""

import argparse
import os
import re
import subprocess
import sys
import traceback
from dataclasses import dataclass
from pathlib import Path


def safe_git_env() -> dict[str, str]:
    """This process's environment, with git starting with no hook and no file
    system monitor: the settings of ``foundation.git_executable.safe_git_env``,
    written again here because this script also runs alone, from the
    pre-commit hook, and the security unit does not import ``foundation``
    (``tests/test_import_contracts.py``). ``tests/test_git_safe_env.py`` keeps
    the two the same."""
    env = dict(os.environ)
    try:
        count = max(int(env.get("GIT_CONFIG_COUNT", "0")), 0)
    except ValueError:
        count = 0
    no_hooks = r"\\.\NUL" if os.name == "nt" else "/dev/null"
    for key, value in (("core.hooksPath", no_hooks), ("core.fsmonitor", "false")):
        env[f"GIT_CONFIG_KEY_{count}"] = key
        env[f"GIT_CONFIG_VALUE_{count}"] = value
        count += 1
    env["GIT_CONFIG_COUNT"] = str(count)
    return env


# =============================================================================
# SECRET PATTERNS
# =============================================================================

# Generic high-entropy patterns that match common API key formats
GENERIC_PATTERNS = [
    # Generic API key patterns (32+ char alphanumeric strings assigned to variables)
    (
        r'(?:api[_-]?key|apikey|api_secret|secret[_-]?key)\s*[:=]\s*["\']([a-zA-Z0-9_-]{32,})["\']',
        "Generic API key assignment",
    ),
    # Generic token patterns
    (
        r'(?:access[_-]?token|auth[_-]?token|bearer[_-]?token|token)\s*[:=]\s*["\']([a-zA-Z0-9_-]{32,})["\']',
        "Generic access token",
    ),
    # Password patterns. A bare `pass` must start a word or a camelCase hump:
    # `db_pass` and `dbPass` are passwords, `INTERFACE_BYPASS` and `compass`
    # are not. `password` keeps matching inside `dbPassword`.
    (
        r"(?:password|passwd|pwd|(?<![a-z])pass|(?<=(?-i:[a-z]))(?-i:P)ass)"
        r'\s*[:=]\s*["\']([^"\']{8,})["\']',
        "Password assignment",
    ),
    # Generic secret patterns
    (
        r'(?:secret|client_secret|app_secret)\s*[:=]\s*["\']([a-zA-Z0-9_/+=]{16,})["\']',
        "Secret assignment",
    ),
    # Bearer tokens in headers
    (r'["\']?[Bb]earer\s+([a-zA-Z0-9_-]{20,})["\']?', "Bearer token"),
    # Base64-encoded secrets (longer than typical, may be credentials). A quoted
    # run of hex is a digest — the SHA-256 of a lockfile, a vendor manifest, a
    # download checksum — not base64: every one of them used to match.
    (
        r'["\'](?![0-9a-f]+["\'])[A-Za-z0-9+/]{64,}={0,2}["\']',
        "Potential base64-encoded secret",
    ),
    # A hex secret is told from a digest by the word that names it — the only
    # thing that flagged `"jwtSecret": "<hex>"` was the base64 pattern above.
    (
        r"(?:secret|token|api[_-]?key|passw(?:or)?d|private[_-]?key)[^\n]{0,30}?"
        r'["\'][0-9a-f]{32,}["\']',
        "Hex-encoded secret",
    ),
]

# Service-specific patterns (known formats)
SERVICE_PATTERNS = [
    # OpenAI / Anthropic style keys
    (r"sk-[a-zA-Z0-9]{20,}", "OpenAI/Anthropic-style API key"),
    (r"sk-ant-[a-zA-Z0-9-]{20,}", "Anthropic API key"),
    (r"sk-proj-[a-zA-Z0-9-]{20,}", "OpenAI project API key"),
    # AWS
    (r"AKIA[0-9A-Z]{16}", "AWS Access Key ID"),
    (
        r'(?:aws_secret_access_key|aws_secret)\s*[:=]\s*["\']?([a-zA-Z0-9/+=]{40})["\']?',
        "AWS Secret Access Key",
    ),
    # Google Cloud
    (r"AIza[0-9A-Za-z_-]{35}", "Google API Key"),
    (r'"type"\s*:\s*"service_account"', "Google Service Account JSON"),
    # GitHub
    (r"ghp_[a-zA-Z0-9]{36}", "GitHub Personal Access Token"),
    (r"github_pat_[a-zA-Z0-9_]{22,}", "GitHub Fine-grained PAT"),
    (r"gho_[a-zA-Z0-9]{36}", "GitHub OAuth Token"),
    (r"ghs_[a-zA-Z0-9]{36}", "GitHub App Installation Token"),
    (r"ghr_[a-zA-Z0-9]{36}", "GitHub Refresh Token"),
    # Stripe
    (r"sk_live_[0-9a-zA-Z]{24,}", "Stripe Live Secret Key"),
    (r"sk_test_[0-9a-zA-Z]{24,}", "Stripe Test Secret Key"),
    (r"pk_live_[0-9a-zA-Z]{24,}", "Stripe Live Publishable Key"),
    (r"rk_live_[0-9a-zA-Z]{24,}", "Stripe Restricted Key"),
    # Slack
    (r"xox[baprs]-[0-9a-zA-Z-]{10,}", "Slack Token"),
    (r"https://hooks\.slack\.com/services/[A-Z0-9/]+", "Slack Webhook URL"),
    # Discord
    (r"[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27}", "Discord Bot Token"),
    (r"https://discord(?:app)?\.com/api/webhooks/\d+/[\w-]+", "Discord Webhook URL"),
    # Twilio — a whole token with an uppercase prefix. Patterns run with
    # IGNORECASE, and `ac` followed by 32 hex digits occurs inside most
    # SHA-256 digests and many git SHAs.
    (r"\b(?-i:SK[a-f0-9]{32})\b", "Twilio API Key"),
    (r"\b(?-i:AC[a-f0-9]{32})\b", "Twilio Account SID"),
    # SendGrid
    (r"SG\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43}", "SendGrid API Key"),
    # Mailchimp
    (r"[a-f0-9]{32}-us\d+", "Mailchimp API Key"),
    # NPM
    (r"npm_[a-zA-Z0-9]{36}", "NPM Access Token"),
    # PyPI
    (r"pypi-[a-zA-Z0-9]{60,}", "PyPI API Token"),
    # Supabase/JWT
    (r"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{50,}", "Supabase/JWT Token"),
    # Linear
    (r"lin_api_[a-zA-Z0-9]{40,}", "Linear API Key"),
    # Vercel — require a context word nearby. The bare "24+_+28+ alnum"
    # shape matches countless test fixtures, base64 blobs, and minified JS.
    (
        r"(?i)vercel[^\n]{0,40}[\"' :=]([a-zA-Z0-9]{24}_[a-zA-Z0-9]{28,})",
        "Potential Vercel Token",
    ),
    # Heroku — require a context word. UUID alone causes massive false-positive
    # noise (every test fixture, migration ID, and sample JSON triggers an
    # alert), which leads users to broaden .secretsignore and miss real secrets.
    (
        r"(?i)heroku[^\n]{0,40}[\"' :=]([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})",
        "Heroku API Key",
    ),
    # Doppler
    (r"dp\.pt\.[a-zA-Z0-9]{40,}", "Doppler Service Token"),
]

# Private key patterns
PRIVATE_KEY_PATTERNS = [
    (r"-----BEGIN\s+(RSA\s+)?PRIVATE\s+KEY-----", "RSA Private Key"),
    (r"-----BEGIN\s+OPENSSH\s+PRIVATE\s+KEY-----", "OpenSSH Private Key"),
    (r"-----BEGIN\s+DSA\s+PRIVATE\s+KEY-----", "DSA Private Key"),
    (r"-----BEGIN\s+EC\s+PRIVATE\s+KEY-----", "EC Private Key"),
    (r"-----BEGIN\s+PGP\s+PRIVATE\s+KEY\s+BLOCK-----", "PGP Private Key"),
    (r"-----BEGIN\s+CERTIFICATE-----", "Certificate (may contain private key)"),
]

# Database connection strings with embedded credentials
DATABASE_PATTERNS = [
    (
        r'mongodb(?:\+srv)?://[^"\s:]+:[^@"\s]+@[^\s"]+',
        "MongoDB Connection String with credentials",
    ),
    (
        r'postgres(?:ql)?://[^"\s:]+:[^@"\s]+@[^\s"]+',
        "PostgreSQL Connection String with credentials",
    ),
    (r'mysql://[^"\s:]+:[^@"\s]+@[^\s"]+', "MySQL Connection String with credentials"),
    (r'redis://[^"\s:]+:[^@"\s]+@[^\s"]+', "Redis Connection String with credentials"),
    (
        r'amqp://[^"\s:]+:[^@"\s]+@[^\s"]+',
        "RabbitMQ Connection String with credentials",
    ),
    (
        r'(?:mssql|sqlserver)://[^"\s:]+:[^@"\s]+@[^\s"]+',
        "SQL Server Connection String with credentials",
    ),
]

# Connection strings in the `Key=Value;` shape — ADO.NET, Azure Storage, Service
# Bus, Event Hubs. Unquoted, which is why the generic "Password assignment"
# pattern above never saw them, and the shape an `appsettings.json` or a
# screenshot of the Azure portal carries.
CONNECTION_STRING_PATTERNS = [
    (
        r"(?:Server|Data Source|Host|Address|Addr)\s*=[^;\n]*;[^\n]*?"
        r"(?:Password|Pwd)\s*=\s*[^;\"'\s]{3,}",
        "Connection string with password",
    ),
    (r"AccountKey\s*=\s*[A-Za-z0-9+/]{20,}={0,2}", "Azure Storage account key"),
    (
        r"SharedAccessKey\s*=\s*[A-Za-z0-9+/]{20,}={0,2}",
        "Azure shared access key",
    ),
    (
        r"eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
        "JSON Web Token",
    ),
]

# Combine all patterns
ALL_PATTERNS = (
    GENERIC_PATTERNS
    + SERVICE_PATTERNS
    + PRIVATE_KEY_PATTERNS
    + DATABASE_PATTERNS
    + CONNECTION_STRING_PATTERNS
)


# =============================================================================
# DATA CLASSES
# =============================================================================


@dataclass
class SecretMatch:
    """A potential secret found in a file."""

    file_path: str
    line_number: int
    pattern_name: str
    matched_text: str
    line_content: str


# =============================================================================
# IGNORE LIST
# =============================================================================

# Files/directories to always skip
DEFAULT_IGNORE_PATTERNS = [
    r"\.git/",
    r"node_modules/",
    r"\.venv/",
    r"venv/",
    r"__pycache__/",
    r"\.pyc$",
    r"dist/",
    r"build/",
    r"\.egg-info/",
    r"\.example$",
    r"\.sample$",
    r"\.template$",
    # Skip markdown files by default to reduce noise in documentation
    r"\.md$",
    r"\.rst$",
    r"\.txt$",
    r"package-lock\.json$",
    r"yarn\.lock$",
    r"pnpm-lock\.yaml$",
    r"Cargo\.lock$",
    r"poetry\.lock$",
]

# Binary file extensions to skip
BINARY_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".ico",
    ".webp",
    ".svg",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".otf",
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".zip",
    ".tar",
    ".gz",
    ".bz2",
    ".7z",
    ".rar",
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".mp3",
    ".mp4",
    ".wav",
    ".avi",
    ".mov",
    ".pyc",
    ".pyo",
    ".class",
    ".o",
}

# False positive patterns to filter out.
#
# These match the LINE containing the candidate secret. Be conservative —
# overly generic words like "example", "sample", or "test" appear on millions
# of lines of legitimate code, so matching them as bare substrings causes real
# secrets to be silently dropped. Anchor to placeholder-shaped contexts only.
FALSE_POSITIVE_PATTERNS = [
    r"process\.env\.",  # Environment variable references
    r"os\.environ",  # Python env references
    r"ENV\[",  # Ruby/other env references
    r"\$\{[A-Z_]+\}",  # Shell variable substitution
    r"your[-_]?(api[-_]?)?key",  # Placeholder values
    r"\bxxx+\b",  # Placeholder, anchored
    r"\bplaceholder\b",  # Placeholder, anchored
    r"example[-_](?:api[-_])?key",  # `example_key`, `example-api-key`
    r"sample[-_](?:api[-_])?key",  # `sample_key`, `sample-api-key`
    r"test[-_](?:api[-_])?key",  # `test_key`, `test-api-key`
    r"<[A-Z_]+>",  # Placeholder like <API_KEY>
    r"\bTODO\b",  # Comment markers, anchored to avoid matching `todo` in identifiers
    r"\bFIXME\b",
    r"\bCHANGEME\b",
    r"INSERT[-_]?YOUR",
    r"REPLACE[-_]?WITH",
    # Inline opt-out for one line, in detect-secrets' spelling. Narrower than a
    # .secretsignore entry, which blinds the whole file.
    r"pragma:\s*allowlist[ -]secret",
]


# =============================================================================
# CORE FUNCTIONS
# =============================================================================


def load_secretsignore(project_dir: Path) -> list[str]:
    """Load custom ignore patterns from .secretsignore file."""
    ignore_file = project_dir / ".secretsignore"
    if not ignore_file.exists():
        return []

    patterns = []
    try:
        content = ignore_file.read_text(encoding="utf-8")
        for line in content.splitlines():
            line = line.strip()
            # Skip comments and empty lines
            if line and not line.startswith("#"):
                patterns.append(line)
    except OSError:
        pass

    return patterns


def should_skip_file(file_path: str, custom_ignores: list[str]) -> bool:
    """Check if a file should be skipped based on ignore patterns."""
    path = Path(file_path)

    # Check binary extensions
    if path.suffix.lower() in BINARY_EXTENSIONS:
        return True

    # Check default ignore patterns
    for pattern in DEFAULT_IGNORE_PATTERNS:
        if re.search(pattern, file_path):
            return True

    # Check custom ignore patterns
    for pattern in custom_ignores:
        if re.search(pattern, file_path):
            return True

    return False


def is_false_positive(line: str, matched_text: str) -> bool:
    """Check if a match is likely a false positive."""
    line_lower = line.lower()

    for pattern in FALSE_POSITIVE_PATTERNS:
        if re.search(pattern, line_lower):
            return True

    # Check if it's just a variable name or type hint
    if re.match(r"^[a-z_]+:\s*str\s*$", line.strip(), re.IGNORECASE):
        return True

    # Check if it's in a comment
    stripped = line.strip()
    if (
        stripped.startswith("#")
        or stripped.startswith("//")
        or stripped.startswith("*")
    ):
        # But still flag if there's an actual long key-like string
        if not re.search(r"[a-zA-Z0-9_-]{40,}", matched_text):
            return True

    return False


def mask_secret(text: str, visible_chars: int = 0) -> str:
    """Return a fully redacted preview of a secret.

    Only the length is reported; characters are never echoed. Echoing any
    portion of a credential to logs / JSON / stdout is itself a leak.
    """
    return f"<redacted, {len(text)} chars>"


def scan_content(content: str, file_path: str) -> list[SecretMatch]:
    """Scan file content for potential secrets."""
    matches = []
    lines = content.splitlines()

    for line_num, line in enumerate(lines, 1):
        for pattern, pattern_name in ALL_PATTERNS:
            try:
                for match in re.finditer(pattern, line, re.IGNORECASE):
                    matched_text = match.group(0)

                    # Skip false positives
                    if is_false_positive(line, matched_text):
                        continue

                    matches.append(
                        SecretMatch(
                            file_path=file_path,
                            line_number=line_num,
                            pattern_name=pattern_name,
                            matched_text=matched_text,
                            line_content=line.strip()[:100],  # Truncate long lines
                        )
                    )
            except re.error:
                # Invalid regex, skip
                continue

    return matches


def get_staged_files(project_dir: Path | None = None) -> list[str]:
    """Get list of staged files from git (excluding deleted files).

    Renamed files count (`R`): a file moved and edited in the same commit is
    new content. `-z` keeps a non-ASCII path as is — without it git quotes it,
    and the quoted name matches no file.
    """
    return _changed_files(["--cached"], project_dir)


def get_unstaged_files(project_dir: Path | None = None) -> list[str]:
    """Tracked files changed in the working tree and not staged yet: what a
    `git commit -a` stages on its way."""
    return _changed_files([], project_dir)


def _changed_files(scope: list[str], project_dir: Path | None) -> list[str]:
    try:
        result = subprocess.run(
            ["git", "diff", *scope, "--name-only", "--diff-filter=ACMR", "-z"],
            capture_output=True,
            encoding="utf-8",
            errors="surrogateescape",
            check=True,
            cwd=project_dir,
            env=safe_git_env(),
        )
        return [f for f in result.stdout.split("\0") if f]
    except (OSError, subprocess.CalledProcessError):
        return []


def read_staged_blobs(files: list[str], project_dir: Path) -> dict[str, str]:
    """Each file as it will be committed: its blob in the index.

    The working tree can differ — a hunk staged and then edited away, a partial
    `git add -p` — and a pre-commit scan of the working tree passes the secret
    that is actually in the commit. One `git cat-file --batch` for all files.
    A path git cannot resolve (a submodule) is left out.
    """
    names = [f for f in files if "\n" not in f]
    if not names:
        return {}
    try:
        output = subprocess.run(
            ["git", "cat-file", "--batch"],
            input="".join(f":{name}\n" for name in names).encode(
                "utf-8", "surrogateescape"
            ),
            capture_output=True,
            cwd=project_dir,
            env=safe_git_env(),
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return {}

    blobs: dict[str, str] = {}
    pos = 0
    for name in names:
        end = output.find(b"\n", pos)
        if end < 0:
            break
        header = output[pos:end].split()
        pos = end + 1
        # "<oid> <type> <size>", or "<object> missing"
        if len(header) != 3 or not header[2].isdigit():
            continue
        size = int(header[2])
        if header[1] == b"blob":
            blobs[name] = output[pos : pos + size].decode("utf-8", errors="ignore")
        pos += size + 1
    return blobs


def get_all_tracked_files(project_dir: Path | None = None) -> list[str]:
    """Get all tracked files of the repository at `project_dir` (default: cwd)."""
    try:
        result = subprocess.run(
            ["git", "ls-files"],
            capture_output=True,
            text=True,
            check=True,
            cwd=project_dir,
            env=safe_git_env(),
        )
        files = [f.strip() for f in result.stdout.splitlines() if f.strip()]
        return files
    except (OSError, subprocess.CalledProcessError):
        return []


def scan_files(
    files: list[str],
    project_dir: Path | None = None,
    staged: bool = False,
) -> list[SecretMatch]:
    """Scan a list of files for secrets.

    With `staged`, read each file from the index rather than the working tree.
    """
    if project_dir is None:
        project_dir = Path.cwd()

    custom_ignores = load_secretsignore(project_dir)
    files = [f for f in files if not should_skip_file(f, custom_ignores)]
    all_matches = []

    if staged:
        for file_path, content in read_staged_blobs(files, project_dir).items():
            all_matches.extend(scan_content(content, file_path))
        return all_matches

    for file_path in files:
        full_path = project_dir / file_path

        # Skip if file doesn't exist or is a directory
        if not full_path.exists() or full_path.is_dir():
            continue

        try:
            content = full_path.read_text(encoding="utf-8", errors="ignore")
            matches = scan_content(content, file_path)
            all_matches.extend(matches)
        except (OSError, UnicodeDecodeError):
            # Skip files that can't be read
            continue

    return all_matches


# =============================================================================
# OUTPUT FORMATTING
# =============================================================================

# ANSI color codes
RED = "\033[0;31m"
GREEN = "\033[0;32m"
YELLOW = "\033[1;33m"
CYAN = "\033[0;36m"
NC = "\033[0m"  # No Color


def print_results(matches: list[SecretMatch]) -> None:
    """Print scan results in a formatted way."""
    if not matches:
        print(f"{GREEN}No secrets detected. Commit allowed.{NC}")
        return

    print(f"{RED}POTENTIAL SECRETS DETECTED!{NC}")
    print(f"{RED}{'=' * 60}{NC}")

    # Group by file
    files_with_matches: dict[str, list[SecretMatch]] = {}
    for match in matches:
        if match.file_path not in files_with_matches:
            files_with_matches[match.file_path] = []
        files_with_matches[match.file_path].append(match)

    for file_path, file_matches in files_with_matches.items():
        print(f"\n{YELLOW}File: {file_path}{NC}")
        for match in file_matches:
            print(f"  Line {match.line_number}: [{match.pattern_name}]")
            print(f"    {CYAN}[REDACTED: secret value not displayed]{NC}")

    print(f"\n{RED}{'=' * 60}{NC}")
    print(f"\n{YELLOW}If these are false positives, you can:{NC}")
    print("  1. End the line with `# pragma: allowlist secret`")
    print("  2. Add a path regex to .secretsignore (create if needed)")
    print("  3. Use environment variables instead of hardcoded values")
    print()
    print(f"{RED}Commit blocked to protect against leaking secrets.{NC}")


def print_json_results(matches: list[SecretMatch]) -> None:
    """Print scan results as JSON (for programmatic use)."""
    import json

    results = {
        "secrets_found": len(matches) > 0,
        "count": len(matches),
        "matches": [
            {
                "file": m.file_path,
                "line": m.line_number,
                "type": m.pattern_name,
                "preview": "[REDACTED]",
            }
            for m in matches
        ],
    }
    print(json.dumps(results, indent=2))


# =============================================================================
# MAIN
# =============================================================================


def main() -> int:
    """Main entry point."""
    parser = argparse.ArgumentParser(
        description="Scan files for potential secrets before commit"
    )
    parser.add_argument(
        "--staged-only",
        "-s",
        action="store_true",
        default=True,
        help="Only scan staged files (default)",
    )
    parser.add_argument(
        "--all-files", "-a", action="store_true", help="Scan all tracked files"
    )
    parser.add_argument(
        "--path",
        "-p",
        type=str,
        help="Scan a file or directory inside the project (the current directory)",
    )
    parser.add_argument("--json", action="store_true", help="Output results as JSON")
    parser.add_argument(
        "--quiet", "-q", action="store_true", help="Only output if secrets are found"
    )

    args = parser.parse_args()

    project_dir = Path.cwd()

    # Determine which files to scan
    if args.path:
        # Resolved (symlinks included), then checked against the resolved root:
        # a relative path, `..` or a link out of the project is judged by where
        # it lands. Files are named relative to the root, with `/`, as git names
        # them, so .secretsignore matches them the same way on every OS.
        root = project_dir.resolve()
        path = Path(args.path).resolve()
        if not path.is_relative_to(root):
            print(
                f"{RED}Error: Path outside the project ({root}): {args.path}{NC}",
                file=sys.stderr,
            )
            return 2
        if path.is_file():
            files = [path.relative_to(root).as_posix()]
        elif path.is_dir():
            files = [
                f.relative_to(root).as_posix() for f in path.rglob("*") if f.is_file()
            ]
        else:
            print(f"{RED}Error: Path not found: {args.path}{NC}", file=sys.stderr)
            return 2
    elif args.all_files:
        files = get_all_tracked_files()
    else:
        files = get_staged_files()
    staged = not args.path and not args.all_files

    if not files:
        if not args.quiet:
            print(f"{GREEN}No files to scan.{NC}")
        return 0

    if not args.quiet and not args.json:
        print(f"Scanning {len(files)} file(s) for secrets...")

    # Scan files — staged ones as they sit in the index, what the commit holds
    matches = scan_files(files, project_dir, staged=staged)

    # Output results
    if args.json:
        print_json_results(matches)
    elif matches or not args.quiet:
        print_results(matches)

    # Return exit code
    return 1 if matches else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        # A crash is neither a clean scan (0) nor a finding (1): exit 2, as
        # documented, so the hook and CI see a scan that did not happen.
        traceback.print_exc()
        sys.exit(2)
