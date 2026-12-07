"""`/ws` (plan §3.2): the live session's events and poses, for every browser that is watching.

    server → hello                                   (session_epoch, run_id, last_seq, server_mono_ns)
    client → since {run_id, since}                   the records it already holds
    server → backlog… then event… / run / end        or resync: read the rest from disk, then `since` again
    client → ping {client_ms}  every 2 s   server → echo {client_ms, server_mono_ns}
    server → binary pose frames, latest-only         (synergia.runs.recorder's format)

The messages are typed in `schemas.py` (WsServerMessage, WsClientMessage) and published in the OpenAPI
document through `GET /api/ws/schema`, so the browser's types come from the same place as REST's."""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, WebSocket
from pydantic import TypeAdapter, ValidationError
from starlette.websockets import WebSocketDisconnect

from .hub import CLOSE_OVERFLOW, PROTOCOL, Client, EventHub
from .schemas import WsClientMessage, WsPing, WsProtocol, WsSince

router = APIRouter(tags=["live"])
_client_message: TypeAdapter = TypeAdapter(WsClientMessage)
CLOSE_CODES = {str(CLOSE_OVERFLOW): "The client fell more than the server's queue behind: reconnect and send "
                                    "`since` with the last seq you hold."}


@router.get("/api/ws/schema", response_model=WsProtocol)
def ws_schema() -> dict:
    """The /ws protocol: every message either side sends, typed. The lists are empty; the schema is the point."""
    return {"protocol": PROTOCOL, "server": [], "client": [], "close_codes": CLOSE_CODES}


async def _send(ws: WebSocket, c: Client) -> None:
    """Events in order, then the newest pose; closes the socket when the client overflowed."""
    while True:
        if c.overflowed:
            await ws.close(code=CLOSE_OVERFLOW, reason="overflow")
            return
        if c.out:
            await ws.send_text(c.out.popleft())
        elif c.pose is not None:
            frame, c.pose = c.pose, None
            await ws.send_bytes(frame)
        else:
            c.wake.clear()
            await c.wake.wait()


@router.websocket("/ws")
async def live(ws: WebSocket) -> None:
    hub: EventHub = ws.app.state.hub
    hub.bind(asyncio.get_running_loop())
    await ws.accept()
    c = hub.connect()
    sender = asyncio.create_task(_send(ws, c))
    try:
        while not sender.done():
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            text = msg.get("text")
            try:
                m = _client_message.validate_json(text if text is not None else b"")
            except (ValidationError, ValueError) as ex:
                c.send(json.dumps({"kind": "error", "code": "bad_message",
                                   "message": f"Not a /ws client message: {str(ex).splitlines()[0]}"}))
                continue
            if isinstance(m, WsSince):
                hub.since(c, m.run_id, m.since)
            elif isinstance(m, WsPing):
                hub.ping(c, m.client_ms)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        hub.disconnect(c)
        sender.cancel()
        try:
            await sender
        except (asyncio.CancelledError, Exception):     # it ended because the socket did: nothing to report
            pass
