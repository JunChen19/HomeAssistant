"""Start a new Zeo wash using the existing Home Assistant Roborock account."""

from asyncio import timeout
import json
from time import monotonic

import probatio as vol

from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components.roborock.coordinator import RoborockWashingMachineUpdateCoordinator
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_ENTITY_ID, STATE_UNAVAILABLE
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv, device_registry as dr, entity_registry as er
from roborock.devices.rpc.a01_channel import send_decoded_command
from roborock.devices.traits.a01.device_feature import is_dryer, supports_remote_control
from roborock.exceptions import RoborockException
from roborock.mqtt.session import MqttQos
from roborock.roborock_message import RoborockZeoProtocol as DP

from .washer import read_datapoints, start_frame

DOMAIN = "nesthub_roborock"
NAME = "栖家 · 石头洗护启动"
SERVICE = "start_washer"
ROBOROCK = "roborock"
SCHEMA = vol.Schema({vol.Required(ATTR_ENTITY_ID): cv.entity_id})
READ_TIMEOUT = 12
PUBLISH_TIMEOUT = 4
MIN_START_INTERVAL = 30


def washer_for_button(hass, entity_id):
    """Find the matching washer through the native Roborock button registry."""
    button = er.async_get(hass).async_get(entity_id)
    if (
        not entity_id.startswith("button.")
        or button is None
        or button.platform != ROBOROCK
        or button.translation_key != "start"
        or button.disabled_by is not None
        or button.device_id is None
        or button.config_entry_id is None
    ):
        raise ServiceValidationError("请选择石头洗衣机的启动按钮。")

    config = hass.config_entries.async_get_entry(button.config_entry_id)
    device = dr.async_get(hass).async_get(button.device_id)
    state = hass.states.get(entity_id)
    if (
        config is None
        or config.domain != ROBOROCK
        or config.state is not ConfigEntryState.LOADED
        or device is None
        or state is None
        or state.state == STATE_UNAVAILABLE
    ):
        raise ServiceValidationError("石头洗衣机暂不可用。")

    for coordinator in getattr(config.runtime_data, "a01", ()):
        if (
            isinstance(coordinator, RoborockWashingMachineUpdateCoordinator)
            and (ROBOROCK, coordinator.duid) in device.identifiers
            and button.unique_id == f"start_{coordinator.duid_slug}"
            and not is_dryer(coordinator.device.product.model)
        ):
            return device.id, coordinator
    raise ServiceValidationError("此石头设备不支持栖家启动洗护。")


async def async_setup_entry(hass, entry):
    """Register a targeted service that reuses the native Zeo MQTT channel."""
    pending = set()
    last_start = {}

    async def start_washer(call):
        entity_id = call.data[ATTR_ENTITY_ID]
        if call.context.user_id is not None:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None or not user.permissions.check_entity(entity_id, POLICY_CONTROL):
                raise Unauthorized(context=call.context, entity_id=entity_id, permission=POLICY_CONTROL)

        device_id, coordinator = washer_for_button(hass, entity_id)
        previous = last_start.get(device_id)
        if device_id in pending or (previous is not None and monotonic() - previous < MIN_START_INTERVAL):
            raise ServiceValidationError("已尝试启动洗护，请稍候并先确认设备状态。")

        pending.add(device_id)
        try:
            product = coordinator.device.product
            # The bundled command is not exposed by ZeoApi.set_value in python-roborock 7.26.
            channel = coordinator.api._channel
            try:
                datapoints = read_datapoints(
                    product.supported_schema_ids, supports_remote_control(product.model)
                )
                async with timeout(READ_TIMEOUT):
                    snapshot = await send_decoded_command(
                        channel, {DP.ID_QUERY: list(datapoints)}, value_encoder=json.dumps
                    )
                command = start_frame(snapshot, datapoints)
            except ValueError as error:
                raise ServiceValidationError(str(error)) from error
            except (TimeoutError, RoborockException) as error:
                raise ServiceValidationError("未能读到洗衣机的最新状态和程序，请检查设备。") from error

            if (
                entry.state is not ConfigEntryState.LOADED
                or washer_for_button(hass, entity_id) != (device_id, coordinator)
            ):
                raise ServiceValidationError("洗衣机连接已有变化，请重新确认设备状态。")

            last_start[device_id] = monotonic()
            try:
                async with timeout(PUBLISH_TIMEOUT):
                    await send_decoded_command(
                        channel, command, value_encoder=lambda value: value, qos=MqttQos.AT_LEAST_ONCE
                    )
            except (TimeoutError, RoborockException) as error:
                raise HomeAssistantError("洗护指令的送达结果未确认，请先查看设备状态。") from error
            finally:
                hass.async_create_task(coordinator.async_request_refresh())
        finally:
            pending.remove(device_id)

    hass.services.async_register(DOMAIN, SERVICE, start_washer, schema=SCHEMA)
    return True


async def async_unload_entry(hass, entry):
    """Remove the service when the helper integration is disabled."""
    hass.services.async_remove(DOMAIN, SERVICE)
    return True
