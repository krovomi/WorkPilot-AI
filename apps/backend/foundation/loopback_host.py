"""The desktop app's local API answers only requests addressed to this machine.

The local backend listens on 127.0.0.1 and is called by the app's main
process as ``127.0.0.1`` or ``localhost``. A request whose ``Host`` names any
other host was not addressed to it, so it is answered 421 (Misdirected
Request) before any route runs. Hosts of the origins a person opted into with
``WORKPILOT_EXTRA_CORS_ORIGINS`` are accepted too. Server mode is reached by
its public name and has its own authentication: this check is not mounted
there (``provider_api``).

A request a browser page sends says where it comes from: ``Origin`` (every
request but a plain ``GET``) and ``Sec-Fetch-Site``. The app's own callers
(the main process, the runners, the CLI) send neither. A request from a page
whose origin is not one of the API's own (the CORS list, or the API's own
address) is answered 403 before any route runs; ``Origin: null`` is no
origin of the API's.

A pure ASGI middleware with no FastAPI import, so it sits in `foundation`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Any
from urllib.parse import urlsplit

LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})

Scope = dict[str, Any]
Receive = Callable[[], Awaitable[dict[str, Any]]]
Send = Callable[[dict[str, Any]], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


def host_name(header: str) -> str:
    """The host of a ``Host`` header, lower-cased, without its port."""
    value = header.strip().lower()
    if value.startswith("["):
        end = value.find("]")
        return value[1:end] if end > 0 else ""
    if value.count(":") == 1:
        value = value.split(":", 1)[0]
    return value.rstrip(".")


def origin_hosts(origins: Iterable[str]) -> frozenset[str]:
    """The hosts named by a list of origins (``http://name:port``)."""
    hosts = set()
    for origin in origins:
        try:
            name = urlsplit(origin.strip()).hostname
        except ValueError:
            continue
        if name:
            hosts.add(name.lower().rstrip("."))
    return frozenset(hosts)


#: ``Sec-Fetch-Site`` values of a request the API's own page or no page sent.
_OWN_SITES = frozenset({"same-origin", "none"})


def _header(scope: Scope, wanted: bytes) -> str | None:
    for name, value in scope.get("headers") or ():
        if name == wanted:
            return value.decode("latin-1")
    return None


class LoopbackHostOnly:
    """Answer 421 to a request whose ``Host`` is not this machine's, 403 to
    one a page of another origin sent."""

    def __init__(
        self,
        app: ASGIApp,
        extra_origins: Iterable[str] = (),
        allowed_origins: Iterable[str] = (),
    ) -> None:
        self.app = app
        self.allowed = LOOPBACK_HOSTS | origin_hosts(extra_origins)
        self.origins = frozenset(
            o.strip().rstrip("/").lower() for o in (*allowed_origins, *extra_origins)
        )

    def addressed_here(self, scope: Scope) -> bool:
        host = _header(scope, b"host")
        # No Host at all: not a browser (every browser sends one).
        return host is None or host_name(host) in self.allowed

    def from_own_origin(self, scope: Scope) -> bool:
        """No page sent it, or a page of one of the API's own origins."""
        origin = _header(scope, b"origin")
        if origin is not None:
            value = origin.strip().rstrip("/").lower()
            if value in self.origins:
                return True
            # The API's own pages (its docs) are served from its address.
            own = urlsplit(value)
            host = (_header(scope, b"host") or "").strip().lower()
            return own.scheme in ("http", "https") and bool(host) and own.netloc == host
        site = _header(scope, b"sec-fetch-site")
        return site is None or site.strip().lower() in _OWN_SITES

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope.get("type")
        if kind not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        if not self.addressed_here(scope):
            await self._refuse(kind, send, 421, b"Misdirected request")
            return
        if not self.from_own_origin(scope):
            await self._refuse(kind, send, 403, b"Forbidden origin")
            return
        await self.app(scope, receive, send)

    @staticmethod
    async def _refuse(kind: str, send: Send, status: int, body: bytes) -> None:
        if kind == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"text/plain; charset=utf-8"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
