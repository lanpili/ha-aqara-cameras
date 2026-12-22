"""One hidden microphone endpoint, independent of all live video entities."""

import asyncio
import ipaddress
import logging
import re
import secrets
import time
from dataclasses import dataclass, field

import probatio as p
from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription
from aiortc.sdp import SessionDescription, candidate_from_sdp
from av import AudioResampler
from homeassistant.components import websocket_api as ws
from homeassistant.components.camera import PLATFORM_SCHEMA as BASE
from homeassistant.components.camera import (
    Camera,
    CameraEntityCapabilities,
    CameraEntityFeature,
    WebRTCAnswer,
)
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from .ingress import relay

DOMAIN = "aqara_cameras"
SLUG = re.compile(r"cam-[a-f0-9]{14}")
PLATFORM_SCHEMA = BASE.extend({p.Optional("diagnostic", default=True): cv.boolean})


def allowed_ip(host):
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    if getattr(addr, "ipv4_mapped", None):
        addr = addr.ipv4_mapped
    return not (
        addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_unspecified
        or addr.is_reserved
        or "%" in host
    )


@dataclass
class Call:
    front: object
    slug: str
    lease: str = field(default_factory=lambda: secrets.token_hex(20))
    start: float = field(default_factory=time.monotonic)
    sid: str | None = None
    app: object = None
    pc: object = None
    task: asyncio.Task | None = None
    bound: bool = False
    encoded: bool = False
    deadline: float = 0
    timer: asyncio.TimerHandle | None = None
    candidates: list = field(default_factory=list)
    count: int = 0
    track: object = None
    ready: bool = False

    def valid(self):
        now = time.monotonic()
        return (
            now < min(self.start + 120, self.deadline)
            and self.front.user.is_active
            and self.front.user.is_admin
        )


async def async_setup_platform(hass, config, async_add_entities, discovery_info=None):
    if DOMAIN in hass.data:
        raise ValueError("Configure Aqara Cameras only once")
    endpoint = Receiver(config["diagnostic"])
    hass.data[DOMAIN] = endpoint
    ws.async_register_command(hass, command)
    async_add_entities([endpoint])
    hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, endpoint.shutdown)


@ws.websocket_command(
    {
        p.Required("type"): DOMAIN + "/native",
        p.Required("op"): p.In(["arm", "bind", "ping", "stop"]),
        p.Optional("slug"): str,
        p.Optional("lease"): str,
        p.Optional("session_id"): str,
    }
)
@ws.require_admin
@callback
def command(hass, connection, msg):
    cam = hass.data.get(DOMAIN)
    result = (
        cam.control(connection, msg)
        if cam and cam.entity_id and cam.hass is hass
        else None
    )
    if result is None:
        connection.send_error(
            msg["id"], "unavailable", "Native audio unavailable or busy"
        )
        return
    connection.send_result(msg["id"], result)


class Receiver(Camera):
    _attr_name = "Aqara Cameras Microphone"
    _attr_unique_id = "aqara_cameras_native_audio"
    _attr_entity_registry_visible_default = False
    _attr_supported_features = CameraEntityFeature.STREAM
    _attr_camera_entity_capabilities = CameraEntityCapabilities(two_way_audio=True)

    def __init__(self, probe):
        super().__init__()
        self.probe = probe
        self.active = None
        self.closed = False

    @callback
    def shutdown(self, event=None):
        self.closed = True
        if self.active:
            self.drop(self.active)

    async def async_will_remove_from_hass(self):
        self.shutdown()
        await super().async_will_remove_from_hass()

    def expire(self, c, seconds):
        if c.timer:
            c.timer.cancel()
        c.deadline = min(c.start + 120, time.monotonic() + seconds)
        c.timer = asyncio.get_running_loop().call_later(
            max(0, c.deadline - time.monotonic()), self.drop, c
        )

    @callback
    def drop(self, c, disconnect=False):
        if c is not self.active:
            return
        self.active = None
        if not disconnect:
            c.front.subscriptions.pop((DOMAIN, c.lease), None)
        if c.timer:
            c.timer.cancel()
        if c.task and c.task is not asyncio.current_task():
            c.task.cancel()
        if c.pc:
            self.hass.async_create_task(c.pc.close())

    def control(self, front, msg):
        op = msg["op"]
        c = self.active
        if c and (not c.valid() or not self.camera_capabilities.two_way_audio):
            self.drop(c)
            c = None
        if op == "arm":
            if (
                self.closed
                or c
                or not self.camera_capabilities.two_way_audio
                or not SLUG.fullmatch(msg.get("slug", ""))
            ):
                return None
            self.active = c = Call(front, msg["slug"])
            # HA removes the key itself on websocket teardown.
            front.subscriptions[(DOMAIN, c.lease)] = lambda: self.drop(
                c, disconnect=True
            )
            self.expire(c, 28)
            return {"lease": c.lease, "entity_id": self.entity_id, "probe": self.probe}
        if not c or c.front is not front or c.lease != msg.get("lease"):
            return None
        if op == "stop":
            self.drop(c)
            return {}
        if op == "bind":
            if (
                c.bound
                or not c.sid
                or c.sid != msg.get("session_id")
                or not c.pc
                or not c.ready
                or c.pc.connectionState in ("closed", "failed")
            ):
                return None
            c.bound = True
            c.task = self.hass.async_create_background_task(
                self.forward(c), "Aqara audio"
            )
        if not c.bound:
            return None
        self.expire(c, 5)
        return {"encoded": c.encoded, "probe": self.probe}

    async def async_handle_async_webrtc_offer(
        self, offer_sdp, session_id, send_message
    ):
        c = self.active
        conn = ws.current_connection.get()
        if not c or not self.allowed(c, conn) or c.sid or len(offer_sdp) > 32768:
            raise HomeAssistantError("No microphone lease")
        c.sid = session_id
        c.app = conn
        try:
            parsed = SessionDescription.parse(offer_sdp)
            (media,) = parsed.media
            if (
                media.kind != "audio"
                or media.direction != "sendonly"
                or media.ice_candidates
            ):
                raise ValueError
            pc = c.pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))

            @pc.on("connectionstatechange")
            def changed():
                if pc.connectionState in ("closed", "failed", "disconnected"):
                    self.drop(c)

            async with asyncio.timeout(7):
                await pc.setRemoteDescription(
                    RTCSessionDescription(sdp=offer_sdp, type="offer")
                )
                (tr,) = pc.getTransceivers()
                tr.direction = "recvonly"
                c.track = tr.receiver.track
                if not c.track:
                    raise ValueError
                await pc.setLocalDescription(await pc.createAnswer())
                if self.active is not c:
                    raise ValueError
                c.ready = True
                for candidate in c.candidates:
                    await pc.addIceCandidate(candidate)
                c.candidates.clear()
                if self.active is c:
                    send_message(WebRTCAnswer(pc.localDescription.sdp))
        except asyncio.CancelledError:
            self.drop(c)
            raise
        except Exception as err:  # noqa: BLE001 - sanitize third-party failures at HA boundary
            logging.getLogger(__name__).debug(
                "Native negotiation ended: %s", type(err).__name__
            )
            self.drop(c)
            raise HomeAssistantError("Microphone negotiation failed") from None

    def allowed(self, c, conn):
        return bool(
            conn
            and conn.user
            and conn.user.is_active
            and conn.user.is_admin
            and conn.user.id == c.front.user.id
            and c.valid()
            and self.camera_capabilities.two_way_audio
        )

    async def async_on_webrtc_candidate(self, session_id, candidate):
        c = self.active
        conn = ws.current_connection.get()
        if (
            not c
            or conn is not c.app
            or c.sid != session_id
            or not self.allowed(c, conn)
        ):
            raise HomeAssistantError("Not the active session")
        c.count += 1
        if c.count > 48 or len(candidate.candidate) > 1024:
            self.drop(c)
            raise HomeAssistantError("Too many candidates")
        if not candidate.candidate:
            return
        try:
            value = candidate_from_sdp(candidate.candidate.removeprefix("candidate:"))
            if (
                value.protocol.lower() != "udp"
                or value.component != 1
                or not 1024 <= value.port <= 65535
                or not allowed_ip(value.ip)
            ):
                return
            value.sdpMid = candidate.sdp_mid
            value.sdpMLineIndex = candidate.sdp_m_line_index
            if c.ready:
                await c.pc.addIceCandidate(value)
            else:
                c.candidates.append(value)
        except (ValueError, IndexError, AssertionError):
            return

    @callback
    def close_webrtc_session(self, session_id):
        if (c := self.active) and c.sid == session_id:
            self.drop(c)

    async def frames(self, c):
        conv = AudioResampler(format="s16", layout="mono", rate=48000, frame_size=960)
        while self.active is c and c.valid():
            async with asyncio.timeout(2.4):
                f = await c.track.recv()
            if self.active is not c or not c.bound or not self.allowed(c, c.app):
                return
            for a in conv.resample(f):
                yield bytes(a.planes[0])[: a.samples * 2]

    async def forward(self, c):
        try:
            async with relay(self.hass, c.front.user.id, c.slug, self.probe) as sock:

                async def listen():
                    while True:
                        async with asyncio.timeout(4):
                            d = await sock.receive_json()
                        if d.get("probe") is not self.probe or d.get("state") not in (
                            "ack",
                            "encoded",
                        ):
                            raise ValueError
                        if d["state"] == "encoded":
                            c.encoded = True

                async with asyncio.TaskGroup() as tg:
                    listener = tg.create_task(listen())
                    async for buf in self.frames(c):
                        async with asyncio.timeout(1):
                            await sock.send_bytes(buf)
                    listener.cancel()
        except Exception as err:  # noqa: BLE001 - sanitize third-party failures at HA boundary
            # Never log an Ingress URL, SDP or authorization data. The client observes lease loss.
            logging.getLogger(__name__).debug(
                "Native relay ended: %s", type(err).__name__
            )
        finally:
            self.drop(c)
