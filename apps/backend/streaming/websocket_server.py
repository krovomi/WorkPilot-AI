"""
WebSocket Server for Streaming Development Mode.

Provides real-time event broadcasting to frontend clients.
"""

import asyncio
import json
import logging
import os
import socket
import time
from http import HTTPStatus
from typing import Any
from urllib.parse import unquote

import psutil
import websockets
from websockets.asyncio.server import ServerConnection as WebSocketServerProtocol

from .project_room import ProjectRooms
from .streaming_manager import get_streaming_manager

logger = logging.getLogger(__name__)

# WebSocket close code used when authentication fails in server mode.
WS_CLOSE_UNAUTHORIZED = 4401
# Close code for a valid token that is not entitled to the channel it asked for.
WS_CLOSE_FORBIDDEN = 4403
#: Server mode: how often a person's connection checks again that they may
#: still read its channel (an account deactivated, a member removed from the
#: project or the organization), seconds.
GRANT_RECHECK_SECONDS = 60.0

_TRUTHY = {"1", "true", "yes", "on"}


def _server_mode_enabled() -> bool:
    """True when multi-user server mode is active (lazy, never raises).

    Fails closed: when server mode was asked for but its settings cannot be
    built (a missing JWT secret, say), the server still behaves as a server
    and refuses every connection, since no token can be checked. Falling back
    to local mode would serve every channel to anyone who can reach the port.
    """
    try:
        from server.config import get_settings

        return get_settings().server_mode
    except Exception:
        return os.environ.get("WORKPILOT_SERVER_MODE", "").strip().lower() in _TRUTHY


def _validate_ws_token(token: str) -> dict | None:
    """Validate a WorkPilot access token for a WS connection -> claims or None."""
    try:
        from server.auth.jwt_tokens import TokenError, decode_access_token

        try:
            return decode_access_token(token)
        except TokenError:
            return None
    except Exception:
        return None


def _is_port_available(port: int) -> bool:
    """Check if port is available."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        result = sock.connect_ex(("localhost", port))
        return result != 0
    finally:
        sock.close()


def _should_kill_process(
    pid: int, name: str, cmdline: list, create_time: float, port: int
) -> tuple[bool, str]:
    """Determine if a process should be killed."""
    current_pid = os.getpid()

    # NEVER kill our own process
    if pid == current_pid:
        return False, "Skipping our own process"

    process_age = time.time() - create_time
    cmdline_str = " ".join(cmdline).lower()

    # Check for stale WebSocket server processes
    is_stale_websocket = (
        "websocket_server.py" in cmdline_str
        and process_age > 30
        and "workpilot" not in cmdline_str.lower()
    )

    # Check for orphaned processes
    is_orphaned = (
        name.lower().startswith("python")
        and process_age > 300  # 5 minutes
        and port == 8765
    )

    if is_stale_websocket:
        return True, f"Killing stale WebSocket process (age: {process_age:.1f}s)"
    elif is_orphaned:
        return True, f"Killing orphaned process (age: {process_age:.1f}s)"
    else:
        return False, f"Preserving active process (age: {process_age:.1f}s)"


def _kill_process_safely(proc: psutil.Process, pid: int, name: str) -> None:
    """Kill a process safely with graceful termination."""
    logger.info(f"Terminating process {pid} ({name})")
    proc.terminate()

    # Wait for graceful termination — use psutil.wait so we actually reap
    # the child instead of polling and leaving a zombie behind.
    try:
        proc.wait(timeout=1)
        return
    except psutil.TimeoutExpired:
        pass
    except psutil.NoSuchProcess:
        return

    # Force kill if still running
    if proc.is_running():
        logger.warning(f"Force killing process {pid}")
        proc.kill()
        try:
            proc.wait(timeout=2)
        except (psutil.TimeoutExpired, psutil.NoSuchProcess):
            pass


def _is_target_connection(conn, port: int) -> bool:
    """Check if connection matches our target port and IP criteria."""
    return (
        conn.status == "LISTEN"
        and conn.laddr.port == port
        and (
            conn.laddr.ip == "127.0.0.1"
            or conn.laddr.ip == "0.0.0.0"
            or conn.laddr.ip == "::1"
        )
    )


def _process_single_process(proc, port: int) -> bool:
    """Process a single process and return True if it was killed.

    Only processes actually LISTENing on ``port`` are candidates. The
    connection loop used to end in a bare ``continue``, so every process on
    the machine fell through to the kill decision below — and
    ``_should_kill_process``'s "orphaned" rule (any python process older than
    5 minutes when port == 8765) then terminated unrelated interpreters.
    """
    try:
        if not any(_is_target_connection(conn, port) for conn in proc.connections()):
            return False

        pid = proc.info["pid"]
        name = proc.info["name"]
        cmdline = proc.info.get("cmdline", [])
        create_time = proc.info.get("create_time", 0)

        should_kill, reason = _should_kill_process(
            pid, name, cmdline, create_time, port
        )
        logger.info(f"Process {pid} ({name}): {reason}")

        if should_kill:
            _kill_process_safely(proc, pid, name)
            return True
        return False

    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return False


def _handle_post_kill_cleanup(port: int) -> bool:
    """Handle cleanup after killing processes."""
    # Wait for processes to fully terminate
    time.sleep(2)

    if not _is_port_available(port):
        logger.error(f"Port {port} is still occupied after killing stale processes")
        return False
    else:
        logger.info(f"Port {port} is now available after cleaning stale processes")
        return True


def kill_processes_on_port(port: int) -> bool:
    """Kill only stale WebSocket server processes, preserving active live coding sessions."""
    try:
        if _is_port_available(port):
            logger.info(f"Port {port} is already available")
            return True

        logger.warning(f"Port {port} is occupied, checking for stale processes...")

        killed_any = False

        for proc in psutil.process_iter(["pid", "name", "cmdline", "create_time"]):
            if _process_single_process(proc, port):
                killed_any = True

        if killed_any:
            return _handle_post_kill_cleanup(port)
        else:
            logger.info(
                f"No stale processes found on port {port}, preserving existing processes"
            )
            return True

    except Exception as e:
        logger.error(f"Error checking processes on port {port}: {e}")
        return False


class StreamingWebSocketServer:
    """
    WebSocket server for streaming development sessions.

    Handles client connections and message routing for the streaming mode.
    """

    def __init__(self, host: str = "localhost", port: int = 8765):
        self.host = host
        self.port = port
        self.streaming_manager = get_streaming_manager()
        self._server = None
        self._clients: dict[str, set[Any]] = {}
        # Server mode: who is on each project, and its team chat.
        self._rooms = ProjectRooms()
        self._connection_paths: dict[int, str] = {}  # Store path by connection ID

    async def start(self):
        """Start the WebSocket server."""
        # Try to kill processes using the port if it's occupied
        if not kill_processes_on_port(self.port):
            logger.error(
                f"Could not free port {self.port}, WebSocket server will not start"
            )
            return

        try:
            # In websockets v16, we need to use a different approach
            # The handler receives only the websocket connection
            self._server = await websockets.serve(
                self._handle_client,
                self.host,
                self.port,
                # Add error handling at the server level
                process_request=self._process_request,
                # Set reasonable limits to prevent abuse
                max_size=10_000_000,  # 10MB max message size
                ping_interval=20,  # Send ping every 20 seconds
                ping_timeout=10,  # Wait 10 seconds for pong response
                close_timeout=10,  # Wait 10 seconds for close handshake
            )
            logger.info(
                f"Streaming WebSocket server started on ws://{self.host}:{self.port}"
            )
        except Exception as e:
            logger.error(f"Failed to start WebSocket server: {e}")
            # Don't re-raise, just log and continue without WebSocket support

    async def stop(self):
        """Stop the WebSocket server."""
        if self._server:
            self._server.close()
            await self._server.wait_closed()
            logger.info("Streaming WebSocket server stopped")

    # Origins allowed to connect to the streaming WebSocket. Bound to
    # localhost by default (see __init__), but a malicious page in any
    # browser the user opens can still attempt cross-origin WS to localhost
    # and subscribe to live coding sessions, exfiltrating file paths /
    # command output / agent thinking. Restrict to known dev/prod URLs.
    _ALLOWED_ORIGINS = frozenset(
        os.environ.get(
            "WORKPILOT_WS_ALLOWED_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173,"
            "http://localhost:3000,http://127.0.0.1:3000,"
            "file://",
        ).split(",")
    )

    def _process_request(self, connection, request):
        """Refuse a handshake whose `Origin` header is not on the allowlist.

        A connection without an `Origin` (the agents, the API) is accepted.
        """
        origin = request.headers.get("Origin") or ""
        if origin and origin not in self._ALLOWED_ORIGINS:
            logger.warning(
                "Rejecting WebSocket connection from disallowed origin: %s",
                origin,
            )
            return connection.respond(HTTPStatus.FORBIDDEN, "forbidden origin\n")
        return None

    def _extract_websocket_path(self, websocket: WebSocketServerProtocol) -> str:
        """Extract path from websocket connection.

        The asyncio server keeps it on the handshake's request. Missing it,
        every connection fell back to the default path: in server mode no
        channel was named, so the app was refused every channel, and the
        ``?token=`` of the API and of runs was never read, so none of their
        events was published.
        """
        path = getattr(getattr(websocket, "request", None), "path", None)
        return path if isinstance(path, str) else "/stream/default"

    def _extract_session_id(self, path: str, websocket: WebSocketServerProtocol) -> str:
        """Extract session ID from path and websocket."""
        path = path.split("?", 1)[0]  # drop ?token=... and any other query args
        connection_id = id(websocket)
        session_id = f"session-{connection_id}"

        # Try to extract a more meaningful session ID if possible
        if path != "/stream/default":
            path_parts = path.strip("/").split("/")
            if len(path_parts) >= 2 and path_parts[0] == "stream":
                # The apps percent-encode the channel's name in the path
                # (`project%3A<id>`), as a URL segment must: decode it, or
                # every live board and team room would be refused.
                session_id = unquote(path_parts[1])

        return session_id

    async def _setup_session(self, session_id: str) -> None:
        """Setup streaming session if it doesn't exist."""
        session_info = self.streaming_manager.get_session_info(session_id)
        if not session_info:
            await self.streaming_manager.start_session(
                session_id,
                {
                    "session_id": session_id,
                    "task": "Live Coding Session",
                    "project_path": "unknown",
                    "auto_created": True,
                    "status": "watching",
                },
            )
            logger.info(f"Auto-created session {session_id} for client connection")

    def _register_client(
        self, session_id: str, websocket: WebSocketServerProtocol
    ) -> None:
        """Register client with session and streaming manager."""
        if session_id not in self._clients:
            self._clients[session_id] = set()
        self._clients[session_id].add(websocket)
        self.streaming_manager.subscribe(session_id, websocket)
        logger.info(f"Client connected to session {session_id}")

    async def _send_welcome_message(
        self, session_id: str, websocket: WebSocketServerProtocol, session_info
    ) -> None:
        """Send welcome message to client."""
        try:
            welcome_event = {
                "event_type": "session_start",
                "timestamp": time.time(),
                "data": {
                    "session_id": session_id,
                    "message": "Connected to streaming session",
                    "auto_created": session_info is None,
                },
                "session_id": session_id,
            }
            await websocket.send(json.dumps(welcome_event))
        except Exception as e:
            logger.warning(f"Failed to send welcome message: {e}")

    def _cleanup_client(
        self, session_id: str, websocket: WebSocketServerProtocol
    ) -> None:
        """Clean up client connection.

        Tolerate the case where the session_id was never registered (e.g.,
        an exception during `_setup_session` reaches the `finally` cleanup
        before `_register_client` ran). Previously raised KeyError, which
        masked the original setup error.
        """
        clients = self._clients.get(session_id)
        if clients is not None:
            clients.discard(websocket)
        self._rooms.leave_soon(session_id, websocket)
        self.streaming_manager.unsubscribe(session_id, websocket)
        logger.info(f"Client cleanup completed for session {session_id}")

    async def _handle_client(self, websocket: WebSocketServerProtocol):
        """Handle a client connection."""
        # Use a mutable container for session_id so _handle_message can update it
        # when init_session changes the session. A plain string variable would not
        # be updated by the child method due to Python scoping rules.
        ctx = {"session_id": None}

        watch: asyncio.Task | None = None
        try:
            await self._setup_client_connection(websocket, ctx)
            if ctx.get("session_id") is None:
                return  # connection was rejected (auth failure)
            if self._held_by_person(ctx):
                watch = asyncio.create_task(self._recheck_grant(websocket, ctx))
            await self._handle_client_messages(websocket, ctx)
        except Exception as e:
            logger.error(f"Critical error in _handle_client: {e}")
        finally:
            if watch is not None:
                watch.cancel()
            if ctx.get("session_id"):
                self._cleanup_client(ctx["session_id"], websocket)

    @staticmethod
    def _held_by_person(ctx: dict) -> bool:
        """Server mode: the connection is a person's, not the API's or a run's."""
        claims = ctx.get("claims")
        subject = str((claims or {}).get("sub") or "")
        return bool(subject) and not subject.startswith("service:")

    async def _recheck_grant(
        self, websocket: WebSocketServerProtocol, ctx: dict
    ) -> None:
        """Close the connection once its person may no longer read its channel.

        The channel was granted when the connection opened, and a connection
        lasts for hours: the grant is asked again at each interval, as the
        REST routes ask on each request, and a refusal ends the connection.
        """
        while True:
            await asyncio.sleep(GRANT_RECHECK_SECONDS)
            grant = await self._authorize_channel(ctx, ctx["session_id"])
            if grant is None:
                logger.warning(
                    "Closing WS channel %s: %s may no longer read it",
                    ctx["session_id"],
                    ctx["claims"].get("sub"),
                )
                await websocket.close(
                    code=WS_CLOSE_FORBIDDEN, reason="channel not allowed"
                )
                return
            ctx["grant"] = grant

    @staticmethod
    def _request_headers(websocket) -> Any:
        """The handshake's headers."""
        headers = getattr(getattr(websocket, "request", None), "headers", None)
        return headers if hasattr(headers, "get") else None

    def _authenticate_connection(
        self, path: str, ctx: dict, headers: Any = None
    ) -> bool:
        """Server mode: require a valid access token.

        The token comes in an ``Authorization: Bearer`` header, which the
        desktop app sends so that it never appears in a URL a proxy logs, or
        else as ``?token=`` (the API's and the runs' own local connections).
        The organization comes in ``X-WorkPilot-Org`` or ``?org=``.

        Stores the user claims in ctx["user"] for event attribution.
        Local mode: no-op, anonymous ctx. Returns False when the connection
        must be rejected.
        """
        if not _server_mode_enabled():
            ctx["user"] = None
            return True

        from urllib.parse import parse_qs, urlparse

        query = parse_qs(urlparse(path).query)
        token = None
        org = None
        if headers is not None:
            bearer = str(headers.get("Authorization") or "")
            if bearer[:7].lower() == "bearer ":
                token = bearer[7:].strip() or None
            org = headers.get("X-WorkPilot-Org") or None
        if token is None:
            token_values = query.get("token", [])
            token = token_values[0] if token_values else None
        claims = _validate_ws_token(token) if token else None
        if claims is None:
            return False
        ctx["claims"] = claims
        if org is None:
            org_values = query.get("org", [])
            org = org_values[0] if org_values else None
        ctx["org_hint"] = org
        ctx["user"] = {
            "id": claims.get("sub"),
            "name": claims.get("name", ""),
            "email": claims.get("email", ""),
            "role": claims.get("role", "member"),
        }
        return True

    async def _setup_client_connection(
        self, websocket: WebSocketServerProtocol, ctx: dict
    ):
        """Setup initial client connection and session."""
        # Extract path and session ID
        path = self._extract_websocket_path(websocket)

        headers = self._request_headers(websocket)
        if not self._authenticate_connection(path, ctx, headers):
            logger.warning(
                "Rejecting unauthenticated WS connection from %s",
                getattr(websocket, "remote_address", "?"),
            )
            await websocket.close(
                code=WS_CLOSE_UNAUTHORIZED, reason="authentication required"
            )
            return

        session_id = self._extract_session_id(path, websocket)
        if ctx.get("claims") is not None:
            grant = await self._authorize_channel(ctx, session_id)
            if grant is None:
                logger.warning(
                    "Refusing WS channel %s to %s", session_id, ctx["claims"].get("sub")
                )
                await websocket.close(
                    code=WS_CLOSE_FORBIDDEN, reason="channel not allowed"
                )
                return
            ctx["grant"] = grant
        ctx["session_id"] = session_id
        logger.info(
            f"New connection for session {ctx['session_id']} from {websocket.remote_address}"
        )

        # Setup session if needed
        await self._setup_session(ctx["session_id"])

        # Register client
        self._register_client(ctx["session_id"], websocket)

        # Send welcome message
        session_info = self.streaming_manager.get_session_info(ctx["session_id"])
        await self._send_welcome_message(ctx["session_id"], websocket, session_info)
        await self._rooms.enter(ctx, websocket)

    async def _authorize_channel(self, ctx: dict, channel: str):
        """Server mode: the grant this connection's token has on `channel`.

        ``None`` refuses it. A database or settings failure refuses it too;
        anything else propagates and the connection is dropped unregistered.
        """
        try:
            from server.authz.ws_channels import authorize_channel
            from server.db.engine import get_session_factory
            from sqlalchemy.exc import SQLAlchemyError
        except ImportError as e:
            logger.warning("WS channel check unavailable: %s", e)
            return None
        try:
            async with get_session_factory()() as db:
                return await authorize_channel(
                    db, ctx["claims"], channel, org_hint=ctx.get("org_hint")
                )
        except (SQLAlchemyError, OSError, RuntimeError, ValueError) as e:
            logger.warning("WS channel check failed: %s", type(e).__name__)
            return None

    def _may(self, ctx: dict, what: str) -> bool:
        """Local mode: always. Server mode: what this connection's grant allows."""
        if ctx.get("claims") is None:
            return True
        grant = ctx.get("grant")
        return bool(grant is not None and getattr(grant, what, False))

    async def _handle_client_messages(
        self, websocket: WebSocketServerProtocol, ctx: dict
    ):
        """Handle incoming messages from client."""
        try:
            async for message in websocket:
                await self._handle_message(ctx, websocket, message)
        except websockets.exceptions.ConnectionClosed as e:
            logger.info(f"Client left session {ctx['session_id']}: {e}")

    async def _handle_message(
        self, ctx: dict, websocket: WebSocketServerProtocol, message: str
    ):
        """Handle incoming message from client.

        Args:
            ctx: Mutable dict with 'session_id' key — updated by init_session so
                 subsequent messages use the correct session.
        """
        try:
            data = json.loads(message)
            # Reject non-object payloads early — `data.get(...)` below would
            # raise AttributeError on a JSON string/array/number, producing
            # error-level log spam (and no rate limit).
            if not isinstance(data, dict):
                logger.debug("Ignoring non-object WS message: %r", type(data).__name__)
                return
            msg_type = data.get("type")
            session_id = ctx["session_id"]

            # Route message to appropriate handler
            if msg_type == "init_session":
                await self._handle_init_session(ctx, websocket, data)
            elif msg_type == "agent_event":
                if self._may(ctx, "can_publish"):
                    await self._handle_agent_event(session_id, data, websocket, ctx)
            elif msg_type == "chat_message":
                if self._rooms.is_room(ctx, websocket):
                    await self._rooms.chat(
                        ctx, websocket, data, allowed=self._may(ctx, "can_interact")
                    )
                elif self._may(ctx, "can_interact"):
                    await self._handle_chat_message(session_id, data, ctx)
            elif msg_type == "control":
                if self._may(ctx, "can_interact"):
                    await self._handle_control(session_id, data.get("action"))
            # Unknown message types are ignored gracefully

        except json.JSONDecodeError:
            # Don't echo the full message back to logs — it can be large.
            logger.debug("Invalid JSON message dropped (size=%d)", len(message))
        except Exception as e:
            logger.error(f"Error handling message: {e}")

    async def _handle_init_session(
        self, ctx: dict, websocket: WebSocketServerProtocol, data: dict
    ):
        """Handle session initialization message."""
        actual_session_id = data.get("session_id")
        current_session_id = ctx["session_id"]

        if not actual_session_id or actual_session_id == current_session_id:
            return
        if ctx.get("claims") is not None:
            # Server mode: switching channel is opening a channel, and is
            # checked the same way as the one in the URL.
            grant = await self._authorize_channel(ctx, str(actual_session_id))
            if grant is None:
                logger.warning(
                    "Refusing WS channel switch to %s for %s",
                    actual_session_id,
                    ctx["claims"].get("sub"),
                )
                return
            ctx["grant"] = grant

        logger.info(
            f"Client requested session change: {current_session_id} -> {actual_session_id}"
        )

        await self._move_client_to_session(
            ctx, websocket, current_session_id, actual_session_id
        )
        await self._send_session_confirmation(websocket, actual_session_id)

    async def _move_client_to_session(
        self,
        ctx: dict,
        websocket: WebSocketServerProtocol,
        old_session_id: str,
        new_session_id: str,
    ):
        """Move client from old session to new session."""
        # Remove from old session
        if old_session_id in self._clients:
            self._clients[old_session_id].discard(websocket)
        self.streaming_manager.unsubscribe(old_session_id, websocket)
        await self._rooms.leave(old_session_id, websocket)
        logger.info(f"Unsubscribed from old session: {old_session_id}")

        # Update context
        ctx["session_id"] = new_session_id

        # Ensure new session exists
        await self._ensure_session_exists(new_session_id)

        # Register with new session
        if new_session_id not in self._clients:
            self._clients[new_session_id] = set()
        self._clients[new_session_id].add(websocket)
        self.streaming_manager.subscribe(new_session_id, websocket)
        await self._rooms.enter(ctx, websocket)
        logger.info(f"Subscribed to new session: {new_session_id}")

    async def _ensure_session_exists(self, session_id: str):
        """Create session if it doesn't exist."""
        session_info = self.streaming_manager.get_session_info(session_id)
        if not session_info:
            await self.streaming_manager.start_session(
                session_id,
                {
                    "session_id": session_id,
                    "task": "Live Coding Session",
                    "project_path": "unknown",
                    "auto_created": True,
                    "status": "watching",
                },
            )
            logger.info(f"Auto-created session {session_id}")

    async def _send_session_confirmation(
        self, websocket: WebSocketServerProtocol, session_id: str
    ):
        """Send session confirmation message to client."""
        confirmation = {
            "event_type": "session_confirmed",
            "timestamp": time.time(),
            "data": {
                "session_id": session_id,
                "message": f"Connected to session {session_id}",
            },
            "session_id": session_id,
        }
        await websocket.send(json.dumps(confirmation))
        logger.info(f"Sent confirmation for session: {session_id}")

    async def _handle_agent_event(
        self,
        session_id: str,
        data: dict,
        websocket: WebSocketServerProtocol,
        ctx: dict | None = None,
    ):
        """Handle agent event message."""
        event_data = data.get("event")
        if not event_data:
            return

        from .streaming_manager import EventType, StreamingEvent

        # Local mode: the event names its session. Server mode: a connection
        # publishes on the one channel it was authorized for, whatever the
        # event says.
        if (ctx or {}).get("claims") is not None:
            event_session = session_id
        else:
            event_session = event_data.get("session_id", session_id)
        try:
            payload = event_data.get("data", {})
            # Server mode: stamp the authenticated sender on the event so
            # every client can show who did what. The token-derived identity
            # always wins over anything the sender wrote in the payload.
            user = (ctx or {}).get("user")
            if user and isinstance(payload, dict):
                payload = {
                    **payload,
                    "user_id": user["id"],
                    "user_name": user["name"],
                }
            event = StreamingEvent(
                event_type=EventType(event_data.get("event_type", "agent_thinking")),
                timestamp=event_data.get("timestamp", time.time()),
                data=payload,
                session_id=event_session,
            )
            logger.info(
                f"Broadcasting agent event '{event_data.get('event_type')}' to session {event_session} ({len(self._clients.get(event_session, set()))} subscribers)"
            )
            await self._broadcast_to_subscribers(
                event_session, event, exclude=websocket
            )
        except (ValueError, KeyError) as e:
            logger.warning(f"Invalid agent event: {e}")

    async def _handle_chat_message(
        self, session_id: str, data: dict, ctx: dict | None = None
    ):
        """Handle chat message."""
        user = (ctx or {}).get("user")
        await self.streaming_manager.emit_chat_message(
            session_id=session_id,
            message=data.get("message", ""),
            author=(user or {}).get("name") or "User",
            author_type="user",
        )

    async def _broadcast_to_subscribers(self, session_id: str, event, exclude=None):
        """Broadcast an event to all subscribers of a session, optionally excluding the sender."""
        subscribers = self._clients.get(session_id, set())
        event_json = json.dumps(event.to_dict())
        disconnected = set()

        for ws in subscribers:
            if ws is exclude:
                continue
            try:
                await ws.send(event_json)
            except Exception as e:
                logger.warning(f"Failed to send event to subscriber: {e}")
                disconnected.add(ws)

        for ws in disconnected:
            subscribers.discard(ws)
            self.streaming_manager.unsubscribe(session_id, ws)

    async def _handle_control(self, session_id: str, action: str):
        """Handle control commands."""
        if action == "toggle_pause":
            # Get current session status
            session_info = self.streaming_manager.get_session_info(session_id)

            if not session_info:
                logger.warning(f"Session not found: {session_id}")
                return

            # Toggle pause/resume based on current status
            if session_info.get("status") == "paused":
                await self.streaming_manager.resume_session(session_id)
                logger.info(f"Session resumed: {session_id}")
            else:
                await self.streaming_manager.pause_session(session_id)
                logger.info(f"Session paused: {session_id}")

        elif action == "stop":
            # Stop the session
            await self.streaming_manager.end_session(session_id)
            logger.info(f"Stop requested for session {session_id}")

    def get_active_sessions(self):
        """Get list of active streaming sessions."""
        return self.streaming_manager.get_active_sessions()


# Global server instance
_websocket_server: StreamingWebSocketServer | None = None


def get_websocket_server() -> StreamingWebSocketServer:
    """Get or create the global WebSocket server instance."""
    global _websocket_server
    if _websocket_server is None:
        _websocket_server = StreamingWebSocketServer()
    return _websocket_server


async def start_streaming_server():
    """Start the streaming WebSocket server."""
    server = get_websocket_server()
    await server.start()


async def stop_streaming_server():
    """Stop the streaming WebSocket server."""
    server = get_websocket_server()
    await server.stop()
