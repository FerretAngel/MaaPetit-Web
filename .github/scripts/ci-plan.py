"""Select checks for a complete Git diff, falling back to all checks when uncertain."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

CHECKS = ("full", "deploy", "python", "frontend", "browser", "port", "docs")


def plan(paths: list[str]) -> dict[str, bool]:
    """Return required checks for repository-relative paths, including both sides of moves."""
    selected: set[str] = set()
    for path in paths:
        if path in ("README.md", "README.en.md"):
            selected.update(("docs", "browser", "deploy"))
        elif path in ("CHANGELOG.md", "LICENSE", "THIRD_PARTY_NOTICES.md") or path.startswith("licenses/"):
            selected.update(("browser", "deploy"))
        elif path.startswith(("docs/", "ai/")) or path in (
            "port/README.md", "port/runtime/README.md", "web-adapters/remote-io/README.md",
        ):
            selected.add("docs")
        elif path.startswith(("tests/", "scripts/", "build/", "client/src-tauri/")) or path in (
            "pyproject.toml", "uv.lock", ".python-version",
        ):
            selected.add("python")
        elif path.startswith(("changelog.d/", ".github/ISSUE_TEMPLATE/")) or path in (
            "AGENTS.md", "DESIGN.md", ".github/PULL_REQUEST_TEMPLATE.md", ".gitignore",
        ):
            continue
        elif path.startswith("client/tests/"):
            selected.add("frontend")
        elif path.startswith("client/") or path == ".node-version":
            selected.update(("frontend", "browser", "deploy"))
            if path.startswith("client/src/browser-host/") or path in (
                ".node-version", "client/package.json", "client/pnpm-lock.yaml", "client/tsconfig.json",
            ):
                selected.add("port")
        elif path.startswith(("port/", "web-adapters/")):
            selected.update(("browser", "port"))
            if "/tests/" in path or path.endswith(".test.mjs") or path.startswith("port/runtime/smoke-") or path == "port/test.sh":
                continue
            selected.add("deploy")
            if path.startswith("web-adapters/"):
                selected.add("frontend")
        else:
            # Includes project data, Python sources, CI itself and unknown inputs.
            return dict.fromkeys(CHECKS, True)
    return {key: not paths or key in selected for key in CHECKS}


def changed_paths(base: str) -> list[str]:
    """Use the local Git trees without API truncation or interpreting filenames as shell input."""
    if not re.fullmatch(r"[a-f0-9]{40}", base) or base == "0" * 40:
        return []
    try:
        # A multi-commit push can put its starting revision beyond checkout's
        # depth. Fetch just that tree, without saving credentials or walking history.
        present = subprocess.run(["git", "cat-file", "-e", f"{base}^{{commit}}"], stderr=subprocess.DEVNULL)
        if present.returncode:
            subprocess.run(
                ["git", "fetch", "--no-tags", "--no-recurse-submodules", "--depth=1", "origin", base],
                env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
                check=True,
                timeout=45,
            )
        diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--"])
        return [name.decode() for name in diff.split(b"\0") if name]
    except (OSError, subprocess.SubprocessError, UnicodeError):
        print("::warning::Cannot compare both revisions. Running the full suite.", file=sys.stderr)
        return []


def main() -> None:
    """Compute CI job outputs, or print local JSON for offline regression tests."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--paths", nargs="*")
    args = parser.parse_args()
    if args.paths is not None:
        print(json.dumps(plan(args.paths)))
        return

    base = os.getenv("BASE_SHA", "")
    if os.getenv("GITHUB_EVENT_NAME") == "push" and os.getenv("LAST_SUCCESS") != base:
        # A failed/cancelled previous run might still contain untested inputs.
        base = ""
    checks = plan(changed_paths(base))
    if os.getenv("WEB_ONLY") == "true":
        # Only available in the non-publishing manual workflow.
        checks = {key: key in ("browser", "frontend", "port") for key in CHECKS}

    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        for key, enabled in checks.items():
            print(f"{key}={str(enabled).lower()}", file=output)
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
        print("### CI plan", file=summary)
        print("Project manifest checks always run. Selected checks:", file=summary)
        for key, enabled in checks.items():
            print(f"- [{'x' if enabled else ' '}] {key}", file=summary)


if __name__ == "__main__":
    main()
