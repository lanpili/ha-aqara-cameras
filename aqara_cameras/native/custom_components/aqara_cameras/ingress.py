"""Use the same Supervisor-only ingress, worker checks and one-shot grants as the Web UI."""

import asyncio
import re
from contextlib import asynccontextmanager

from homeassistant.components.hassio.handler import (
    get_supervisor_connection,
    get_supervisor_passthrough_client,
)

APP = "c894fc29_aqara_cameras"


async def grant(hass, user_id, slug, probe):
    api = get_supervisor_passthrough_client(hass)
    con = get_supervisor_connection(hass)
    info = (await api.send_command(f"/addons/{APP}/info", method="get"))["data"]
    token = re.fullmatch(
        r"/api/hassio_ingress/([A-Za-z0-9_-]+)/?", info.get("ingress_url", "")
    )
    if not token or info["state"] != "started":
        raise ValueError
    cookie = (await api.send_command("/ingress/session", payload={"user_id": user_id}))[
        "data"
    ]["session"]
    if not re.fullmatch(r"[A-Za-z0-9_.=-]+", cookie):
        raise ValueError
    headers = {
        "Cookie": "ingress_session=" + cookie,
        "X-Hass-Source": "core.ingress",
        "X-Ingress-Path": "/api/hassio_ingress/" + token[1],
        "X-Forwarded-Prefix": "/api/hassio_ingress/" + token[1],
    }
    base = con.base_url.with_path("/ingress/" + token[1] + "/")
    async with con.session.get(
        base / "state", headers=headers, allow_redirects=False
    ) as r:
        if r.status != 200:
            raise ValueError
        state = await r.json()
    (row,) = [x for x in state["rows"] if x["slug"] == slug]
    if not (
        row["enabled"]
        and row["present"]
        and row["talkback"]
        and row["status"] == "video"
    ):
        raise ValueError
    path = "check" if probe else "ticket"
    async with con.session.post(
        base / "voice" / path,
        headers={**headers, "X-Camera-Csrf": state["csrf"], "X-Camera-Route": slug},
        json={},
        allow_redirects=False,
    ) as r:
        if r.status != 200:
            raise ValueError
        ticket = (await r.json())["ticket"]
    if not re.fullmatch("[0-9a-f]{48}", ticket):
        raise ValueError
    return con.session, base / "voice" / "stream", headers, ticket


@asynccontextmanager
async def relay(hass, user_id, slug, probe):
    sock = None
    try:
        async with asyncio.timeout(6):
            session, url, headers, ticket = await grant(hass, user_id, slug, probe)
            sock = await session.ws_connect(url, headers=headers, max_msg_size=1024)
            await sock.send_json({"ticket": ticket, "rate": 48000})
            first = await sock.receive_json()
            if first.get("state") != "ready" or first.get("probe") is not probe:
                raise ValueError
        yield sock
    finally:
        if sock:
            async with asyncio.timeout(1):
                await sock.close()
