"""The fake forges alone, for the desktop app's end-to-end specs.

The desktop views call ``https://api.github.com`` and the GitLab instance a
project names, from the app's main process, as they do for a person. The spec
starts the app with this proxy as its ``HTTPS_PROXY`` and its authority as an
extra trusted certificate (``e2e/fake-backend/forges.ts``): the URLs in the
app's code stay the real ones.

Prints one JSON line (the proxy's URL, the authority's file, the forges'
repository names), then serves until its standard input closes.
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from tests.server_e2e.fake_forge import (
    GITHUB_REPO,
    GITLAB_HOST,
    GITLAB_PROJECT,
    FakeForge,
)


def main() -> int:
    with (
        tempfile.TemporaryDirectory(prefix="wp-e2e-forges-") as root,
        FakeForge(Path(root)) as forges,
    ):
        print(
            json.dumps(
                {
                    "url": forges.url,
                    "caFile": str(forges.ca_file),
                    "githubRepo": GITHUB_REPO,
                    "gitlabHost": GITLAB_HOST,
                    "gitlabProject": GITLAB_PROJECT,
                }
            ),
            flush=True,
        )
        sys.stdin.read()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
