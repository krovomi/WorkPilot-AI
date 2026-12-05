"""The domain listing, profile and bundle routes, when they work and when the factory fails."""

from __future__ import annotations

from domain_agents import api as domain_api
from domain_agents.api import BuildRequest, build, list_domains, profile


def test_the_domains_and_a_profile_are_served():
    listed = list_domains()
    assert listed["success"] is True
    tags = {d["tag"] for d in listed["domains"]}
    assert "fintech" in tags

    answer = profile("fintech")
    assert answer["success"] is True
    assert answer["profile"]["tag"] == "fintech"


def test_an_unknown_domain_or_role_is_refused():
    assert profile("astrology")["success"] is False
    assert build(BuildRequest(domain="astrology", role="coder"))["success"] is False
    assert build(BuildRequest(domain="fintech", role="poet"))["success"] is False


def test_a_factory_that_breaks_is_reported_without_its_detail(monkeypatch):
    class Broken:
        def list_domains(self):
            raise RuntimeError("/home/someone/catalogue")

        def get_profile(self, _domain):
            raise RuntimeError("/home/someone/catalogue")

        def build(self, *_args):
            raise RuntimeError("/home/someone/catalogue")

    monkeypatch.setattr(domain_api, "DomainAgentFactory", Broken)
    answers = [
        list_domains(),
        profile("fintech"),
        build(BuildRequest(domain="fintech", role="coder")),
    ]
    for answer in answers:
        assert answer["success"] is False
        assert "/home/someone" not in answer["error"]
