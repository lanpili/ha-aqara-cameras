"""Run on an isolated Core, using only synthetic media and loopback peers."""

import asyncio
import logging
import os
import tempfile
import unittest
from types import SimpleNamespace

logging.getLogger("homeassistant.components.camera.img_util").disabled = True
import array
import itertools
import math
import time
from fractions import Fraction
from unittest.mock import patch

import probatio as p
from aiortc import (
    AudioStreamTrack,
    RTCConfiguration,
    RTCPeerConnection,
    RTCSessionDescription,
)
from av import AudioFrame
from custom_components.aqara_cameras import camera as mod
from homeassistant import bootstrap, config_entries, core, loader, setup
from homeassistant.components import websocket_api
from homeassistant.components.camera import webrtc as rtc
from homeassistant.components.camera.const import DATA_COMPONENT
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.components.labs.models import LabsData, LabsStoreData
from homeassistant.components.web_rtc import DATA_ICE_SERVERS
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.entity_component import EntityComponent


class Tone(AudioStreamTrack):
    def __init__(self, freq):
        super().__init__()
        self.i = 0
        self.freq = freq
        self.start = None

    async def recv(self):
        if self.start is None:
            self.start = time.monotonic()
        await asyncio.sleep(max(0, self.start + self.i / 48000 - time.monotonic()))
        f = AudioFrame(format="s16", layout="mono", samples=960)
        f.planes[0].update(
            array.array(
                "h",
                [
                    int(5000 * math.sin(math.tau * self.freq * i / 48000))
                    for i in range(self.i, self.i + 960)
                ],
            ).tobytes()
        )
        f.pts = self.i
        f.sample_rate = 48000
        f.time_base = Fraction(1, 48000)
        self.i += 960
        return f


class Client:
    def __init__(self, user="admin", admin=True):
        self.user = SimpleNamespace(is_admin=admin, id=user, is_active=True)
        self.subscriptions = {}
        self.out = asyncio.Queue()
        self.refresh_token_id = "test-client"

    def send_message(self, msg):
        self.out.put_nowait(msg)

    def send_result(self, i, result):
        self.send_message({"result": result, "success": True})

    def send_error(self, i, code, message):
        self.out.put_nowait(ValueError(code))

    def async_handle_exception(self, msg, exc):
        self.out.put_nowait(exc)

    async def get(self):
        out = await asyncio.wait_for(self.out.get(), 4)
        if isinstance(out, Exception):
            raise out
        return out

    def invoke(self, h, fn, i, **kw):
        token = websocket_api.current_connection.set(self)
        try:
            fn(
                h,
                self,
                p.Schema(fn._ws_schema)({"id": i, "type": fn._ws_command, **kw}),
            )
        finally:
            websocket_api.current_connection.reset(token)


class Native(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        h = self.h = core.HomeAssistant(tmp.name)
        h.config.skip_pip = True
        loader.async_setup(h)
        h.config_entries = config_entries.ConfigEntries(h, {})
        await loader.async_get_custom_components(h)
        assert await bootstrap.async_load_base_functionality(h)
        assert await setup.async_setup_component(h, "homeassistant", {})
        h.data[DATA_COMPONENT] = EntityComponent(logging.getLogger("test"), "camera", h)
        h.data[DATA_ICE_SERVERS] = set()
        h.data[LABS_DATA] = LabsData(
            None, LabsStoreData(preview_feature_status={("camera", "two_way_audio")})
        )
        self.front = Client()
        self.app = Client()
        self.slug = "cam-" + "a" * 14
        self.other = Client("other")
        self.guest = Client("guest", False)
        found = []
        await mod.async_setup_platform(
            h, mod.PLATFORM_SCHEMA({"platform": "aqara_cameras"}), found.extend
        )
        (self.cam,) = found
        self.cam.hass = h
        self.cam.entity_id = "camera.probe"
        h.data[DATA_COMPONENT]._entities[self.cam.entity_id] = self.cam
        self.cmd = h.data["websocket_api"]["aqara_cameras/native"][0]

    async def asyncTearDown(self):
        await self.cam.async_will_remove_from_hass()

    async def call(self, client, op, **kw):
        client.invoke(self.h, self.cmd, 10, op=op, **kw)
        return (await client.get())["result"]

    async def test_lease(self):
        with self.assertRaises(Unauthorized):
            await self.call(self.guest, "arm", slug=self.slug)
        with self.assertRaises((ValueError, p.Invalid)):
            await self.call(self.front, "arm", slug="invalid")
        a = await self.call(self.front, "arm", slug=self.slug)
        self.assertTrue(a["probe"])
        self.assertEqual(a["entity_id"], self.cam.entity_id)
        with self.assertRaises(ValueError):
            await self.call(self.other, "arm", slug=self.slug)
        for bad in [self.other, self.app]:
            with self.assertRaises(ValueError):
                await self.call(bad, "stop", lease=a["lease"])
        await self.call(self.front, "stop", lease=a["lease"])
        with self.assertRaises(ValueError):
            await self.call(self.front, "ping", lease=a["lease"])
        self.h.data[LABS_DATA].data.preview_feature_status.clear()
        with self.assertRaises(ValueError):
            await self.call(self.front, "arm", slug=self.slug)

    async def negotiate(self):
        self.pc = pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        self.addAsyncCleanup(pc.close)
        pc.addTransceiver(Tone(440), direction="sendonly")
        await pc.setLocalDescription(await pc.createOffer())
        lines = pc.localDescription.sdp.splitlines()
        sdp = (
            "\r\n".join(
                x
                for x in lines
                if not x.startswith(("a=candidate:", "a=end-of-candidates"))
            )
            + "\r\n"
        )
        self.app.invoke(
            self.h, rtc.ws_webrtc_offer, 2, entity_id=self.cam.entity_id, offer=sdp
        )
        self.assertTrue((await self.app.get())["success"])
        sid = (await self.app.get())["event"]["session_id"]
        a = await self.app.get()
        self.assertIn("answer", a["event"])
        await pc.setRemoteDescription(
            RTCSessionDescription(sdp=a["event"]["answer"], type="answer")
        )
        cand = next(x[2:] for x in lines if x.startswith("a=candidate:"))
        self.app.invoke(
            self.h,
            rtc.ws_candidate,
            3,
            entity_id=self.cam.entity_id,
            session_id=sid,
            candidate={"candidate": cand, "sdpMid": "0", "sdpMLineIndex": 0},
        )
        self.assertTrue((await self.app.get())["success"])
        async with asyncio.timeout(3):
            while pc.connectionState != "connected":
                await asyncio.sleep(0.02)
        return sid

    async def test_audio(self):
        with (
            patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]),
            patch.object(mod, "allowed_ip", return_value=True, create=True),
        ):
            grant = await self.call(self.front, "arm", slug=self.slug)
            lease = grant["lease"]
            sid = await self.negotiate()
            c = self.cam.active
            with self.assertRaises(ValueError):
                await self.call(self.front, "bind", lease=lease, session_id="wrong")
            self.assertFalse(c.bound)
            self.assertIsNone(c.task)
            audio = array.array("h")

            async def collect(c):
                async for buf in self.cam.frames(c):
                    audio.frombytes(buf)
                    if len(audio) >= 24000:
                        c.encoded = True

            with patch.object(self.cam, "forward", side_effect=collect, create=True):
                await self.call(self.front, "bind", lease=lease, session_id=sid)
                async with asyncio.timeout(3):
                    while not (await self.call(self.front, "ping", lease=lease))[
                        "encoded"
                    ]:
                        await asyncio.sleep(0.04)
                sample = audio[-24000:]
                self.assertAlmostEqual(
                    sum(x <= 0 < y for x, y in itertools.pairwise(sample)), 220, delta=6
                )
                self.app.subscriptions.pop(2)()
                await asyncio.sleep(0.15)
                self.assertIsNone(self.cam.active)
                self.assertEqual(c.pc.connectionState, "closed")
                self.assertTrue(c.task.cancelled())

    async def test_route(self):
        from aiohttp import ClientSession, DummyCookieJar, web
        from custom_components.aqara_cameras import ingress
        from homeassistant.components.hassio.handler import HassIO, SupervisorConnection
        from yarl import URL

        seen = []
        pcm = []

        async def handle(req):
            path = req.path
            seen.append(path)
            if path == "/addons/c894fc29_aqara_cameras/info":
                return web.json_response(
                    {
                        "data": {
                            "state": "started",
                            "ingress_url": "/api/hassio_ingress/dummy",
                        }
                    }
                )
            if path == "/ingress/session":
                self.assertEqual((await req.json())["user_id"], "admin")
                return web.json_response({"data": {"session": "test"}})
            self.assertEqual(req.cookies.get("ingress_session"), "test")
            self.assertNotIn("Authorization", req.headers)
            if path == "/ingress/dummy/state":
                return web.json_response(
                    {
                        "csrf": "stub",
                        "rows": [
                            {
                                "slug": self.slug,
                                "status": "video",
                                "talkback": True,
                                "enabled": True,
                                "present": True,
                            }
                        ],
                    }
                )
            if path == "/ingress/dummy/voice/check":
                self.assertEqual(req.headers["X-Camera-Route"], self.slug)
                self.assertEqual(req.headers["X-Camera-Csrf"], "stub")
                return web.json_response({"ticket": "a" * 48})
            self.assertEqual(path, "/ingress/dummy/voice/stream")
            sock = web.WebSocketResponse()
            await sock.prepare(req)
            self.assertEqual(
                await sock.receive_json(), {"rate": 48000, "ticket": "a" * 48}
            )
            await sock.send_json({"state": "ready", "probe": True})
            async for msg in sock:
                if msg.type == web.WSMsgType.BINARY:
                    pcm.append(msg.data)
                    if len(pcm) == 8:
                        await sock.send_json({"state": "encoded", "probe": True})
            return sock

        server = web.Application()
        server.router.add_route("*", "/{path:.*}", handle)
        runner = web.AppRunner(server)
        await runner.setup()
        self.addAsyncCleanup(runner.cleanup)
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        async with ClientSession(cookie_jar=DummyCookieJar()) as client:
            conn = SupervisorConnection(
                client, URL("http://127.0.0.1:" + str(runner.addresses[0][1]))
            )
            with (
                patch.object(ingress, "get_supervisor_connection", return_value=conn),
                patch.object(
                    ingress,
                    "get_supervisor_passthrough_client",
                    return_value=HassIO(conn),
                ),
                patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]),
                patch.object(mod, "allowed_ip", return_value=True),
                patch.dict(os.environ, {"SUPERVISOR_TOKEN": "fixture"}),
            ):
                g = await self.call(self.front, "arm", slug=self.slug)
                sid = await self.negotiate()
                self.assertEqual(seen, [])
                await self.call(self.front, "bind", lease=g["lease"], session_id=sid)
                c = self.cam.active
                async with asyncio.timeout(4):
                    while not (await self.call(self.front, "ping", lease=g["lease"]))[
                        "encoded"
                    ]:
                        await asyncio.sleep(0.05)
                self.assertTrue(any(any(x) for x in pcm))
                self.assertNotIn("/ingress/dummy/voice/ticket", seen)
                self.assertTrue(all(len(x) == 1920 for x in pcm))
                self.cam.expire(c, 0.03)
                await asyncio.sleep(0.2)
                self.assertIsNone(self.cam.active)
                self.assertTrue(c.task.done())

    async def test_drop_on_front_disconnect(self):
        await self.call(self.front, "arm", slug=self.slug)
        self.assertTrue(self.front.subscriptions)
        for key, unsub in list(self.front.subscriptions.items()):
            unsub()
            del self.front.subscriptions[key]
        self.assertIsNone(self.cam.active)
        await self.call(self.front, "arm", slug=self.slug)
        self.cam.shutdown()
        self.assertFalse(self.front.subscriptions)

    async def test_bad_candidates(self):
        for v in [
            "localhost",
            "127.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "0.0.0.0",
            "fe80::abcd",
            "224.0.0.1",
            "169.254.1.2",
            "not-a-candidate",
        ]:
            self.assertFalse(mod.allowed_ip(v))


if __name__ == "__main__":
    unittest.main(verbosity=2)
