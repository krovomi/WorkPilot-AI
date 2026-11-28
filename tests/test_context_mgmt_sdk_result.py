"""The SDK's end-of-session result without readable usage changes nothing."""

from __future__ import annotations

from context_mgmt.sdk_usage import SdkUsageProbe


class ResultMessage:
    usage = "not reported"


def test_a_result_without_a_usage_mapping_leaves_the_totals_unset():
    probe = SdkUsageProbe(model="claude-sonnet-5-5")

    probe.update(ResultMessage())

    assert probe.last_usage is None
