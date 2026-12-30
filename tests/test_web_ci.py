"""Exercise the workflow planner and native cache boundaries without contacting GitHub."""
from __future__ import annotations

import fnmatch
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / ".github/scripts/ci-plan.py"
CI = ROOT / ".github/workflows/ci.yml"
CHECKS = {"full", "deploy", "python", "frontend", "browser", "port", "docs"}


def selected(*paths: str) -> set[str]:
    """Run the same CLI as CI and return only enabled checks for the supplied repo paths."""
    # Never write into the parent job's step outputs or consume the real event payload.
    result = subprocess.run(
        [sys.executable, str(PLAN), "--paths", *paths],
        cwd=ROOT,
        env={key: value for key, value in os.environ.items() if not key.startswith("GITHUB_")},
        capture_output=True,
        text=True,
        check=True,
    )
    plan = json.loads(result.stdout)
    assert plan.keys() == CHECKS
    assert all(isinstance(value, bool) for value in plan.values())
    return {key for key, enabled in plan.items() if enabled}


@pytest.mark.parametrize(("path", "checks"), [
    ("client/src/main.tsx", {"frontend", "browser", "deploy"}),
    ("client/src/browser-host/host.ts", {"frontend", "browser", "port", "deploy"}),
    ("client/tests/pages.test.ts", {"frontend"}),
    ("port/engine/src/index.mjs", {"browser", "port", "deploy"}),
    ("port/engine/src/binding.cpp", {"browser", "port", "deploy"}),
    ("port/runtime/worker.js", {"browser", "port", "deploy"}),
    ("port/runtime/smoke-assets.mjs", {"browser", "port"}),
    ("port/pages.test.mjs", {"browser", "port"}),
    ("port/engine/tests/model-smoke.mjs", {"browser", "port"}),
    ("web-adapters/remote-io/controller.ts", {"browser", "port", "frontend", "deploy"}),
    ("web-adapters/remote-io/tests/remote-io.test.cjs", {"browser", "port"}),
    ("README.md", {"docs", "browser", "deploy"}),
    ("README.en.md", {"docs", "browser", "deploy"}),
    ("port/README.md", {"docs"}),
    ("docs/en-us/develop/testing-and-ci.md", {"docs"}),
    ("tests/test_web_ci.py", {"python"}),
    ("scripts/release.py", {"python"}),
    ("changelog.d/ci.opt.md", set()),
])
def test_changed_paths_select_only_required_work(path: str, checks: set[str]) -> None:
    """A test-only change must not deploy, but a README shipped in the app must deploy."""
    assert selected(path) == checks


@pytest.mark.parametrize("path", [
    "src/maapetit/agent/main.py", "tasks/example.json", "options/Runtime.json",
    "resource/model/fish/fish_det.onnx", "interface.json", ".github/scripts/ci-plan.py",
    ".github/workflows/deploy-pages.yml", "unrecognized-build-input",
])
def test_shared_inputs_and_unknown_paths_fail_safe(path: str) -> None:
    """Select all checks when a reliable subset cannot be determined."""
    assert selected(path) == CHECKS


def test_mixed_change_plan_is_order_independent() -> None:
    """A single push can include independent test, UI, and browser changes."""
    paths = ("client/src/main.tsx", "tests/test_web_ci.py", "port/pages.test.mjs")
    expected = {"frontend", "browser", "port", "python", "deploy"}
    assert selected(*paths) == expected
    assert selected(*reversed(paths)) == expected
    assert selected() == CHECKS


def test_wasm_key_tracks_native_inputs_without_runtime_modules() -> None:
    """Match real hashFiles patterns against native inputs and separately packaged modules."""
    # Exercise glob coverage instead of fixing the order, quoting or layout of the expression.
    calls = re.findall(r"\bhashFiles\s*\(([^()]*)\)", CI.read_text(encoding="utf-8"))
    patterns = [re.findall(r"""['"]([^'"]+)['"]""", call) for call in calls]
    sources = "port/engine/src/"
    native = [
        sources + "binding.cpp", sources + "platform/include/fastdeploy/runtime/backends/ort/ort_backend.h",
        "port/engine/vendor/maa-framework/source/MaaFramework/Resource/BrowserNNResMgr.cpp",
        "port/engine/scripts/build.py", "port/engine/scripts/build-opencv.sh", "port/install.sh",
    ]
    modules = [path.relative_to(ROOT).as_posix() for path in (ROOT / sources).rglob("*.mjs")]
    assert sources + "index.mjs" in modules
    matches = [
        globs for globs in patterns
        if all(any(fnmatch.fnmatchcase(file, glob) for glob in globs) for file in native)
    ]
    assert matches, "No binary cache key covers all native build inputs"
    for globs in matches:
        assert not [file for file in modules if any(fnmatch.fnmatchcase(file, glob) for glob in globs)]


def test_ci_diff_includes_both_sides_of_moves_and_recovers_from_skipped_push(tmp_path: Path) -> None:
    """Exercise the event entry point on a temporary repo, including last-success checks."""
    repo = tmp_path / "source"
    repo.mkdir()
    env = {key: value for key, value in os.environ.items() if not key.startswith(("GITHUB_", "GIT_"))}
    env.update(
        GIT_CONFIG_GLOBAL=os.devnull,
        GIT_CONFIG_NOSYSTEM="1",
        GIT_AUTHOR_NAME="CI fixture",
        GIT_AUTHOR_EMAIL="ci@example.invalid",
        GIT_COMMITTER_NAME="CI fixture",
        GIT_COMMITTER_EMAIL="ci@example.invalid",
        GITHUB_STEP_SUMMARY=str(tmp_path / "summary"),
        GIT_ALLOW_PROTOCOL="file",
    )

    def git(*args: str, cwd: Path = repo) -> str:
        """Execute a Git command confined to the temporary test fixture."""
        return subprocess.check_output(["git", *args], cwd=cwd, env=env, text=True).strip()

    git("init", "-q", "--initial-branch=main")
    source = repo / "client" / "src" / "old name.ts"
    renamed = repo / "docs" / "example.ts"
    source.parent.mkdir(parents=True)
    source.write_text("export const x = 0;\n", encoding="utf-8")
    git("add", ".")
    git("commit", "-qm", "test: 添加临时前端样例")
    base = git("rev-parse", "HEAD")
    renamed.parent.mkdir()
    source.rename(renamed)
    git("add", "-A")
    git("commit", "-qm", "test: 移动临时样例")

    def from_event(cwd: Path = repo, **inputs: str) -> set[str]:
        """Collect only planner outputs enabled for the given simulated event."""
        output = tmp_path / "outputs"
        output.write_text("", encoding="utf-8")
        subprocess.run(
            [sys.executable, str(PLAN)], cwd=cwd, check=True,
            env={**env, "GITHUB_OUTPUT": str(output), "BASE_SHA": base, "WEB_ONLY": "false", **inputs},
        )
        return {line.split("=", 1)[0] for line in output.read_text().splitlines() if line.endswith("=true")}

    expected = {"frontend", "browser", "docs", "deploy"}
    assert from_event(GITHUB_EVENT_NAME="pull_request") == expected
    assert from_event(GITHUB_EVENT_NAME="push", LAST_SUCCESS=base) == expected
    assert from_event(GITHUB_EVENT_NAME="push", LAST_SUCCESS="") == CHECKS
    assert from_event(GITHUB_EVENT_NAME="push", LAST_SUCCESS=git("rev-parse", "HEAD")) == CHECKS
    assert from_event(GITHUB_EVENT_NAME="pull_request", BASE_SHA="0" * 40) == CHECKS
    assert from_event(GITHUB_EVENT_NAME="schedule", BASE_SHA="") == CHECKS
    assert from_event(GITHUB_EVENT_NAME="workflow_dispatch", WEB_ONLY="true") == {"frontend", "browser", "port"}

    # A depth-two checkout lacks the start of this two-commit push. It must fetch
    # only the verified base, or run everything if that fetch is unavailable.
    renamed.write_text("export const x = 1;\n", encoding="utf-8")
    git("commit", "-qam", "test: 更新临时文档样例")
    previous = git("rev-parse", "HEAD")
    shallow = tmp_path / "shallow"
    git("clone", "-q", "--depth=2", repo.as_uri(), str(shallow))
    assert base not in git("rev-list", "--all", cwd=shallow).splitlines()
    assert from_event(shallow, GITHUB_EVENT_NAME="push", LAST_SUCCESS=base, GIT_ALLOW_PROTOCOL="none") == CHECKS
    assert from_event(shallow, GITHUB_EVENT_NAME="push", LAST_SUCCESS=base) == expected
    assert git("cat-file", "-t", base, cwd=shallow) == "commit"
    assert git("rev-parse", "--is-shallow-repository", cwd=shallow) == "true"

    # A PR merge ref includes both parents. Comparing against its base must pick
    # only the PR change, even if the base branch advanced after the fork.
    git("switch", "-qc", "topic", base)
    test = repo / "client" / "tests" / "example.test.ts"
    test.parent.mkdir()
    test.write_text("export {};\n", encoding="utf-8")
    git("add", ".")
    git("commit", "-qm", "test: 添加临时测试样例")
    git("switch", "-q", "main")
    git("merge", "-q", "--no-ff", "-m", "test: 合并临时测试样例", "topic")
    merge = tmp_path / "merge"
    git("clone", "-q", "--depth=2", repo.as_uri(), str(merge))
    assert git("rev-parse", "HEAD^1", cwd=merge) == previous
    assert from_event(merge, GITHUB_EVENT_NAME="pull_request", BASE_SHA=previous, GIT_ALLOW_PROTOCOL="none") == {"frontend"}
