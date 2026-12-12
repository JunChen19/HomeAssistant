"""Exercise the opt-in Petkit service against HA Core and offline fixtures."""

import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import quote

import aiohttp
from homeassistant.components.api import APIDomainServicesView
from homeassistant.components.http.const import KEY_HASS_USER
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ConfigEntryError, ServiceValidationError, Unauthorized
from homeassistant.helpers.http import KEY_HASS
from pypetkitapi.client import PetKitClient
from pypetkitapi.containers import SessionInfo, UserDevice
from pypetkitapi.feeder_container import Feeder

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ha"))
from custom_components import nesthub_petkit as helper
from custom_components.nesthub_petkit import highlights, storage

NOW = int(datetime(2026, 12, 14, 1, tzinfo=timezone.utc).timestamp())
START = int(datetime(2026, 12, 13, 16, 5, tzinfo=timezone.utc).timestamp())
DAY = "2026-12-14"
ENTITY = "camera.demo_petkit"
DEVICE = "101"
OWNER = "56"
SIGNATURE = quote("+" * 27 + "=", safe="")
SIGNED = (
    "http://demo-bucket.oss-cn-hangzhou.aliyuncs.com/demo%2Boriginal.mp4"
    f"?OSSAccessKeyId=exampleKeyId&Expires={NOW + 3600}&Signature={SIGNATURE}"
)


def row(**changes):
    return {"deviceId": int(DEVICE), "userId": int(OWNER), "startTime": START, "createdAt": START + 10,
            "expired": NOW + 7200, "disabled": 0, "videoUrl": SIGNED, **changes}


def make_mp4():
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise unittest.SkipTest("FFmpeg is required for the playable MP4 fixture")
    return subprocess.check_output([
        ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=128x72:r=10", "-t", "0.4",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
    ])


class ServiceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.hass = HomeAssistant(temporary.name)
        self.addAsyncCleanup(self.hass.async_block_till_done)
        self.media = Path(temporary.name) / "media"
        self.media.mkdir()
        self.context = Context(user_id="example-supervisor-user")
        self.allowed = Mock(return_value=True)
        self.user = SimpleNamespace(id=self.context.user_id, is_active=True, is_admin=True, system_generated=True,
                                    permissions=SimpleNamespace(check_entity=self.allowed))
        self.hass.auth = SimpleNamespace(async_get_user=AsyncMock(return_value=self.user))
        self.client = PetKitClient("demo", "not-a-real-password", "cn", "Asia/Shanghai")
        self.client.req.base_url = highlights.CHINA_GATEWAY
        self.client._session = SessionInfo.model_validate({
            "id": "synthetic-session-secret", "userId": "19", "region": "CN", "expiresIn": 3600,
            "createdAt": datetime.fromtimestamp(NOW - 30, timezone.utc).isoformat(),
        })
        self.feeder = Feeder.model_validate({
            "id": int(DEVICE), "firmware": "0.0.1", "hardware": 1, "sn": "DEMO-SERIAL", "user": {"id": int(OWNER)},
            "device_nfo": {"deviceType": "d4sh", "deviceId": int(DEVICE), "groupId": 1,
                           "uniqueId": "DEMO", "createdAt": NOW, "type": 25, "typeCode": 25},
        })
        self.client.petkit_entities = {int(DEVICE): self.feeder}
        self.device = SimpleNamespace(model_id="D4SH", identifiers={("petkit", "DEMO-SERIAL")}, serial_number="DEMO-SERIAL")
        self.entry = SimpleNamespace(domain="petkit", state=ConfigEntryState.LOADED, runtime_data=SimpleNamespace(client=self.client))
        self.camera = SimpleNamespace(platform="petkit", translation_key="camera", disabled_by=None, device_id="registry-device",
                                      config_entry_id="registry-account", unique_id="d4sh_DEMO-SERIAL_camera")
        self.hass.config_entries = SimpleNamespace(async_get_entry=Mock(return_value=self.entry))
        self.enterContext(patch.object(helper.er, "async_get", return_value=SimpleNamespace(async_get=Mock(return_value=self.camera))))
        self.enterContext(patch.object(helper.dr, "async_get", return_value=SimpleNamespace(async_get=Mock(return_value=self.device))))
        self.enterContext(patch.object(helper, "time", return_value=NOW))
        self.enterContext(patch.object(storage, "MEDIA_ROOT", str(self.media)))
        self.query = self.enterContext(patch.object(highlights, "query", AsyncMock(return_value={"items": [row()]})))
        self.transfer = self.enterContext(patch.object(highlights, "download", AsyncMock()))
        self.relogin = self.enterContext(patch.object(self.client, "login", AsyncMock(side_effect=AssertionError("unexpected login"))))
        await helper.async_setup_entry(self.hass, SimpleNamespace())

    def request(self, data, *, has_response=True, user=None):
        class Request(dict):
            async def text(self):
                return json.dumps(data)
        request = Request({KEY_HASS_USER: self.user if user is None else user})
        request.app = {KEY_HASS: self.hass}
        request.query = {"return_response": ""} if has_response else {}
        return request

    async def call(self, service, *, context=None, **extra):
        data = {"entity_id": ENTITY, **extra}
        return await self.hass.services.async_call(helper.DOMAIN, service, data, blocking=True,
                                                   context=context or self.context, return_response=True)

    async def sync(self, **overrides):
        return await self.call(helper.DOWNLOAD_SERVICE, **{"day": DAY, "expected_device_id": DEVICE, **overrides})

    async def test_real_rest_return_response_and_scoped_only_output(self):
        self.query.return_value = {"items": [
            row(), row(deviceId=202), row(userId=77), row(videoUrl="https://example.invalid/redacted.mp4", startTime=START - 86400),
            row(videoUrl=None, startTime=START - 2*86400), row(expired=NOW - 1, startTime=START - 3*86400),
        ]}
        http = APIDomainServicesView()
        self.assertEqual((await http.post(self.request({"entity_id": ENTITY}, has_response=False), helper.DOMAIN, helper.LIST_SERVICE)).status, 400)
        response = await http.post(self.request({"entity_id": ENTITY}), helper.DOMAIN, helper.LIST_SERVICE)
        self.assertEqual(response.status, 200)
        result = json.loads(response.body)["service_response"]
        self.assertEqual(result, {"device_id": DEVICE, "items": [
            {"day": DAY, "status": "ready"}, {"day": "2026-12-13", "status": "unsupported"},
            {"day": "2026-12-12", "status": "unavailable"}, {"day": "2026-12-11", "status": "expired"},
        ]})
        self.query.assert_awaited_once_with(DEVICE, OWNER, "synthetic-session-secret")
        self.transfer.assert_not_called()
        self.relogin.assert_not_called()

    async def test_denies_missing_inactive_or_unauthorized_users_before_any_read(self):
        with self.assertRaises(Unauthorized):
            await self.call(helper.LIST_SERVICE, context=Context())
        self.user.is_active = False
        with self.assertRaises(Unauthorized):
            await self.call(helper.LIST_SERVICE)
        self.user.is_active = True
        self.allowed.return_value = False
        with self.assertRaises(Unauthorized):
            await self.call(helper.LIST_SERVICE)
        self.query.assert_not_called()

    async def test_rejects_spoofed_camera_wrong_entry_owner_and_expired_session(self):
        for item, name, invalid in [
            (self.camera, "platform", "other"), (self.camera, "unique_id", "d4sh_OTHER_camera"),
            (self.camera, "disabled_by", "user"), (self.device, "model_id", "D4SH2"),
            (self.entry, "domain", "foreign"), (self.entry, "state", ConfigEntryState.NOT_LOADED),
            (self.feeder, "user", UserDevice(id=None)), (self.feeder, "id", 999),
            (self.client, "region", "us"), (self.client.req, "base_url", "https://example.invalid"),
            (self.client._session, "created_at", "2026-12-13T23:59:00"),
            (self.client._session, "created_at", "2026-12-01T00:00:00+08:00"),
        ]:
            with self.subTest(field=name), patch.object(item, name, invalid), self.assertRaises(ServiceValidationError):
                await self.call(helper.LIST_SERVICE)
        self.query.assert_not_called()
        self.relogin.assert_not_called()

    async def test_expected_device_and_day_prevent_unintended_transfer(self):
        with self.assertRaises(ServiceValidationError):
            await self.sync(expected_device_id="404")
        self.query.assert_not_called()
        self.assertEqual((await self.sync(day="2026-12-12"))["status"], "unavailable")
        self.transfer.assert_not_called()

    async def test_saves_valid_original_and_never_overwrites(self):
        content = make_mp4()
        self.transfer.return_value = [content[:31], content[31:]]
        result = await self.sync()
        self.assertEqual(result, {"device_id": DEVICE, "day": DAY, "status": "saved"})
        target = self.media / "petkit-vlog" / DEVICE / f"{DAY}.mp4"
        self.assertEqual(target.read_bytes(), content)
        self.assertEqual((await self.sync())["status"], "exists")
        self.transfer.assert_awaited_once_with(SIGNED.replace("http://", "https://", 1))
        self.assertEqual(list(target.parent.iterdir()), [target])

    async def test_does_not_save_media_on_binding_change_and_rejects_concurrent_download(self):
        transfer_started = asyncio.Event()
        transfer_release = asyncio.Event()

        async def hold(_):
            transfer_started.set()
            await transfer_release.wait()
            return [b"fixture never persisted"]

        self.transfer.side_effect = hold
        task = asyncio.create_task(self.sync())
        await transfer_started.wait()
        self.assertEqual((await self.sync())["status"], "failed")
        self.client._session.id = "another-session"
        transfer_release.set()
        with self.assertRaises(ServiceValidationError):
            await task
        self.assertFalse(any(self.media.iterdir()))
        self.transfer.assert_awaited_once()

    async def test_scrubs_upstream_and_file_errors(self):
        self.query.side_effect = aiohttp.InvalidURL("https://example.invalid/private?t=sensitive")
        with self.assertRaises(ServiceValidationError) as error:
            await self.call(helper.LIST_SERVICE)
        self.assertNotIn("sensitive", str(error.exception))
        self.assertTrue(error.exception.__suppress_context__)
        self.query.side_effect = None
        self.transfer.side_effect = aiohttp.InvalidURL(SIGNED)
        self.assertEqual((await self.sync())["status"], "failed")
        self.assertFalse(any(self.media.iterdir()))

    async def test_unload_and_incompatible_sdk(self):
        await helper.async_unload_entry(self.hass, SimpleNamespace())
        self.assertFalse(self.hass.services.has_service(helper.DOMAIN, helper.LIST_SERVICE))
        self.assertFalse(self.hass.services.has_service(helper.DOMAIN, helper.DOWNLOAD_SERVICE))
        with patch.object(helper, "version", return_value="99.9.9"), self.assertRaises(ConfigEntryError):
            await helper.async_setup_entry(self.hass, SimpleNamespace())

    async def test_one_timeout_covers_both_lookup_and_transfer(self):
        async def slow_lookup(*_):
            await asyncio.sleep(.035)
            return {"items": [row()]}

        async def slow_transfer(_):
            await asyncio.sleep(.035)
            return [b"never written"]

        self.query.side_effect = slow_lookup
        self.transfer.side_effect = slow_transfer
        with patch.object(helper, "timeout", side_effect=lambda _: asyncio.timeout(.055)) as budget:
            self.assertEqual((await self.sync())["status"], "failed")
        budget.assert_called_once_with(24)
        self.transfer.assert_awaited_once()
        self.assertFalse(any(self.media.iterdir()))


class MediaTest(unittest.IsolatedAsyncioTestCase):
    def test_strict_host_port_and_signature_validation(self):
        self.assertEqual(highlights.signed_mp4(SIGNED, NOW), (SIGNED.replace("http://", "https://", 1), False))
        self.assertEqual(highlights.signed_mp4(SIGNED, NOW + 3601), (None, True))
        invalid = [
            SIGNED.replace(".aliyuncs.com", ".aliyuncs.com.example.invalid"),
            SIGNED.replace(".aliyuncs.com", "-internal.aliyuncs.com"),
            SIGNED.replace("cn-hangzhou", "cn-unrecognized"),
            SIGNED.replace(".aliyuncs.com", ".aliyuncs.com:444"),
            SIGNED.replace("//demo-bucket", "//user:password@demo-bucket"),
            SIGNED.replace(".mp4", ".m3u8"), SIGNED.replace("/demo", "/%2e%2e/demo"),
            SIGNED.replace("%2B", "%0a", 1), SIGNED + "&Expires=123", SIGNED + "&uploadId=1",
            SIGNED.replace(SIGNATURE, "fake"), SIGNED.replace("http:", "ftp:"),
        ]
        for target in invalid:
            with self.subTest(target=target):
                self.assertEqual(highlights.signed_mp4(target, NOW), (None, False))
        scope = quote("exampleKeyId/20261214/cn-hangzhou/oss/aliyun_v4_request", safe="")
        v4 = ("https://demo-bucket.oss-cn-hangzhou.aliyuncs.com/demo.mp4?x-oss-signature-version=OSS4-HMAC-SHA256"
              f"&x-oss-credential={scope}&x-oss-date=20261214T010000Z&x-oss-expires=3600&x-oss-signature=" + "d" * 64)
        self.assertEqual(highlights.signed_mp4(v4, NOW)[0], v4)
        self.assertIsNone(highlights.signed_mp4(v4.replace("cn-hangzhou", "cn-shanghai", 1), NOW)[0])

    def test_rejects_actual_non_public_dns_socket_targets(self):
        for host in ("127.0.0.1", "10.0.0.2", "100.64.0.1", "169.254.169.254", "224.0.0.1", "192.0.2.1"):
            with self.subTest(host=host), self.assertRaises(OSError):
                highlights._public_socket((socket.AF_INET, socket.SOCK_STREAM, 0, "", (host, 443)))
        for host in ("::1", "::ffff:127.0.0.1", "fd00::1", "2002:0808:0808::1"):
            with self.subTest(host=host), self.assertRaises(OSError):
                highlights._public_socket((socket.AF_INET6, socket.SOCK_STREAM, 0, "", (host, 443, 0, 0)))

    async def test_media_http_never_redirects_or_uses_account_headers(self):
        async def content(_):
            yield b"abcd"
        response = SimpleNamespace(status=200, content_length=4, content_type="video/mp4",
                                   content=SimpleNamespace(iter_chunked=content), headers={})
        manager = AsyncMock()
        manager.__aenter__.return_value = response
        http = AsyncMock()
        http.__aenter__.return_value.get = Mock(return_value=manager)
        raw_signed = SIGNED.replace("http://", "https://", 1)
        with patch.object(highlights, "_private_http", return_value=http):
            self.assertEqual(await highlights.download(raw_signed), [b"abcd"])
            args, kw = http.__aenter__.return_value.get.call_args
            self.assertEqual(str(args[0]), raw_signed)
            self.assertEqual(kw, {"allow_redirects": False, "headers": {"Accept-Encoding": "identity"}})
            for field, change in [("status", 302), ("status", 206), ("content_type", "text/html"),
                                  ("content_length", highlights.MAX_VIDEO + 1), ("content_length", 3), ("content_length", 5),
                                  ("headers", {"Content-Encoding": "gzip"})]:
                with self.subTest(field=field, change=change), patch.object(response, field, change), self.assertRaises(highlights.ReadError):
                    await highlights.download(raw_signed)

    async def test_official_mime_and_wrapper_follow_sdk_success_handling(self):
        async def content(_):
            yield json.dumps(body).encode()
        body = {highlights.RES_KEY: {"items": []}}
        response = SimpleNamespace(status=200, content_type="application/json", content=SimpleNamespace(iter_chunked=content))
        manager = AsyncMock()
        manager.__aenter__.return_value = response
        http = AsyncMock()
        http.__aenter__.return_value.post = Mock(return_value=manager)
        with patch.object(highlights, "_private_http", return_value=http):
            self.assertEqual(await highlights.query(DEVICE, OWNER, "demo-auth"), {"items": []})
            args, kw = http.__aenter__.return_value.post.call_args
            self.assertEqual(args[0], highlights.CHINA_GATEWAY + "/d4sh/getHighlight")
            self.assertEqual(kw["data"], {"deviceId": DEVICE, "userId": OWNER, "more": "1"})
            self.assertEqual(kw["headers"]["F-Session"], "demo-auth")
            self.assertFalse(kw["allow_redirects"])
            with patch.object(response, "content_type", "text/plain"), self.assertRaises(highlights.ReadError):
                await highlights.query(DEVICE, OWNER, "demo-auth")
            body[highlights.ERR_KEY] = {"msg": "sensitive detail"}
            with self.assertRaises(highlights.ReadError):
                await highlights.query(DEVICE, OWNER, "demo-auth")

    def test_symlinks_and_failed_media_have_no_residue(self):
        with TemporaryDirectory() as root:
            root = Path(root)
            original = make_mp4()
            path = root / "petkit-vlog"
            elsewhere = root / "other"
            elsewhere.mkdir()
            path.symlink_to(elsewhere, target_is_directory=True)
            with self.assertRaises(OSError):
                storage.save_original(root, DEVICE, DAY, [original])
            self.assertFalse(any(elsewhere.iterdir()))
            path.unlink()
            self.assertEqual(storage.save_original(root, DEVICE, DAY, [original[:35]]), "failed")
            folder = path / DEVICE
            self.assertEqual(list(folder.iterdir()), [])
            target = folder / f"{DAY}.mp4"
            target.symlink_to(elsewhere / "missing.mp4")
            with self.assertRaises(OSError):
                storage.save_original(root, DEVICE, DAY, [original])
            self.assertTrue(target.is_symlink())
            self.assertFalse(any(elsewhere.iterdir()))
