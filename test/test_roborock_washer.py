"""Verify the NestHub service with Home Assistant and a simulated Zeo channel."""

import asyncio
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

import probatio as vol
from homeassistant.components.roborock.button import (
    RoborockButtonEntityA01,
    ZEO_BUTTON_DESCRIPTIONS,
)
from homeassistant.components.roborock.coordinator import RoborockWashingMachineUpdateCoordinator
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized
from roborock.devices.rpc.a01_channel import send_decoded_command
from roborock.mqtt.session import MqttQos
from roborock.protocols.a01_protocol import decode_rpc_response
from roborock.roborock_message import RoborockZeoProtocol as DP

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ha"))
from custom_components import nesthub_roborock as helper


class WasherServiceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.hass = HomeAssistant(directory.name)
        self.addAsyncCleanup(self.hass.async_block_till_done)
        self.entity_id = "button.demo_washer_start"
        self.context = Context(user_id="demo-user")
        self.entry = SimpleNamespace(state=ConfigEntryState.LOADED)
        self.hass.auth = SimpleNamespace(
            async_get_user=AsyncMock(return_value=SimpleNamespace(
                permissions=SimpleNamespace(check_entity=Mock(return_value=True))
            ))
        )

        self.coordinator = Mock(spec=RoborockWashingMachineUpdateCoordinator)
        self.coordinator.duid = "demo:washer"
        self.coordinator.duid_slug = "demo_washer"
        self.coordinator.device_info = {"identifiers": {("roborock", self.coordinator.duid)}}
        self.channel = SimpleNamespace(publish=AsyncMock())
        self.coordinator.api = SimpleNamespace(_channel=self.channel)
        self.coordinator.async_request_refresh = AsyncMock()
        self.snapshot = {
            DP.STATE: 1,
            DP.ERROR: 0,
            DP.MODE: 2,
            DP.PROGRAM: 1,
            DP.TEMP: 2,
            DP.RINSE_TIMES: 0,
            DP.SPIN_LEVEL: 4,
            DP.DRYING_MODE: 3,
        }
        self.coordinator.device = SimpleNamespace(product=SimpleNamespace(
            model="roborock.wm.a141",
            supported_schema_ids={*self.snapshot, DP.STEAM_VOLUME},
        ))
        description = next(item for item in ZEO_BUTTON_DESCRIPTIONS if item.key == "start")
        native_button = RoborockButtonEntityA01(self.coordinator, description)
        self.button = SimpleNamespace(
            platform="roborock",
            translation_key="start",
            unique_id=native_button.unique_id,
            disabled_by=None,
            device_id="demo-device",
            config_entry_id="demo-account",
        )
        self.device = SimpleNamespace(
            id="demo-device",
            identifiers={("roborock", self.coordinator.duid)},
        )
        integration = SimpleNamespace(
            domain="roborock",
            state=ConfigEntryState.LOADED,
            runtime_data=SimpleNamespace(a01=[self.coordinator]),
        )
        self.hass.config_entries = SimpleNamespace(async_get_entry=Mock(return_value=integration))
        self.hass.states.async_set(self.entity_id, "unknown")
        self.enterContext(patch.object(helper.er, "async_get", return_value=SimpleNamespace(
            async_get=Mock(return_value=self.button)
        )))
        self.enterContext(patch.object(helper.dr, "async_get", return_value=SimpleNamespace(
            async_get=Mock(return_value=self.device)
        )))
        self.send = self.enterContext(patch.object(helper, "send_decoded_command"))
        await helper.async_setup_entry(self.hass, self.entry)

    async def start(self):
        return await self.hass.services.async_call(
            helper.DOMAIN,
            helper.SERVICE,
            {"entity_id": self.entity_id},
            blocking=True,
            context=self.context,
        )

    async def test_native_service_bundles_fresh_params_once(self):
        async def send(channel, frame, **options):
            if DP.ID_QUERY in frame:
                return self.snapshot
            return await send_decoded_command(channel, frame, **options)

        self.send.side_effect = send
        await self.start()

        query, command = self.send.await_args_list
        self.assertEqual(self.button.unique_id, "start_demo_washer")
        self.assertEqual(query.args, (self.channel, {DP.ID_QUERY: list(self.snapshot)}))
        expected = {
            DP.START: 1,
            DP.MODE: 2,
            DP.PROGRAM: 1,
            DP.TEMP: 2,
            DP.RINSE_TIMES: 0,
            DP.SPIN_LEVEL: 4,
            DP.DRYING_MODE: 3,
        }
        self.assertEqual(command.args, (self.channel, expected))
        self.assertEqual(command.kwargs["qos"], MqttQos.AT_LEAST_ONCE)
        self.channel.publish.assert_awaited_once()
        published = self.channel.publish.await_args.args[0]
        self.assertEqual(decode_rpc_response(published), expected)
        await self.hass.async_block_till_done()
        self.coordinator.async_request_refresh.assert_awaited_once()

    async def test_rejects_running_faulted_or_unknown_snapshot(self):
        cases = ({DP.STATE: 4}, {DP.ERROR: 3}, {DP.PROGRAM: 999}, {DP.TEMP: None})
        for changed in cases:
            with self.subTest(changed=changed):
                self.send.reset_mock()
                self.send.return_value = self.snapshot | changed
                with self.assertRaises(ServiceValidationError):
                    await self.start()
                self.send.assert_awaited_once()
        self.coordinator.async_request_refresh.assert_not_awaited()

    async def test_rejects_unauthorised_or_different_native_entity(self):
        user = self.hass.auth.async_get_user.return_value
        user.permissions.check_entity.return_value = False
        with self.assertRaises(Unauthorized):
            await self.start()

        user.permissions.check_entity.return_value = True
        self.button.unique_id = "start_another_washer"
        with self.assertRaises(ServiceValidationError):
            await self.start()
        self.send.assert_not_awaited()

    async def test_refuses_untrusted_service_parameters(self):
        with self.assertRaises(vol.Invalid):
            await self.hass.services.async_call(
                helper.DOMAIN,
                helper.SERVICE,
                {"entity_id": self.entity_id, "program": 28},
                blocking=True,
                context=self.context,
            )
        self.send.assert_not_awaited()

    async def test_repeated_call_cannot_resend_after_uncertain_delivery(self):
        publishing = asyncio.Event()
        proceed = asyncio.Event()

        async def send(_channel, frame, **_options):
            if DP.ID_QUERY in frame:
                return self.snapshot
            publishing.set()
            await proceed.wait()
            raise TimeoutError

        self.send.side_effect = send
        task = asyncio.create_task(self.start())
        try:
            await asyncio.wait_for(publishing.wait(), timeout=1)
            with self.assertRaises(ServiceValidationError):
                await self.start()
        finally:
            proceed.set()
            with self.assertRaisesRegex(HomeAssistantError, "送达结果未确认"):
                await task

        with self.assertRaises(ServiceValidationError):
            await self.start()
        self.assertEqual(self.send.await_count, 2)
