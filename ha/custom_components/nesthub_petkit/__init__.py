"""Read original Petkit highlights through an enabled Home Assistant account."""

from asyncio import timeout
from dataclasses import dataclass, field
from datetime import datetime
from importlib.metadata import PackageNotFoundError, version
from time import time

import aiohttp
import probatio as vol
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ConfigEntryError, ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv, device_registry as dr, entity_registry as er
from pypetkitapi.client import PetKitClient
from pypetkitapi.containers import SessionInfo
from pypetkitapi.feeder_container import Feeder

from . import highlights, storage

DOMAIN = "nesthub_petkit"
NAME = "栖家 · 小佩每日精彩"
LIST_SERVICE = "list_highlights"
DOWNLOAD_SERVICE = "download_highlights"
PETKIT = "petkit"
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
SCHEMA = vol.Schema({vol.Required(ATTR_ENTITY_ID): cv.entity_id})


def _date(value):
    if not storage.valid_day(value):
        raise vol.Invalid("请选择有效的北京时间日期。")
    return value


def _numeric_id(value):
    if not isinstance(value, str) or highlights.device_number(value) is None:
        raise vol.Invalid("请选择有效的目标设备。")
    return value


DOWNLOAD_SCHEMA = SCHEMA.extend({vol.Required("day"): _date, vol.Required("expected_device_id"): _numeric_id})


@dataclass(frozen=True)
class _Binding:
    device_id: str
    owner_id: str = field(repr=False)
    account_id: str = field(repr=False)
    config_entry: object = field(repr=False)
    client: object = field(repr=False)
    session_id: str = field(repr=False)


async def _check_permissions(hass, context, entity_id):
    if context.user_id is not None:
        user = await hass.auth.async_get_user(context.user_id)
        if user is not None and user.is_active and user.permissions.check_entity(entity_id, POLICY_READ):
            return
    raise Unauthorized(context=context, permission=POLICY_READ)


def _binding(hass, entity_id):
    camera = er.async_get(hass).async_get(entity_id)
    if (not entity_id.startswith("camera.") or camera is None or camera.platform != PETKIT
            or camera.translation_key != "camera" or camera.disabled_by is not None
            or camera.device_id is None or camera.config_entry_id is None):
        raise ServiceValidationError("请选择已注册的小佩双子星相机。")
    entry = hass.config_entries.async_get_entry(camera.config_entry_id)
    device = dr.async_get(hass).async_get(camera.device_id)
    if (entry is None or entry.domain != PETKIT or entry.state is not ConfigEntryState.LOADED
            or device is None or device.model_id != "D4SH"):
        raise ServiceValidationError("无法确认此小佩相机与现有集成的绑定。")
    client = getattr(getattr(entry, "runtime_data", None), "client", None)
    if (not isinstance(client, PetKitClient) or client.region not in ("cn", "china")
            or client.req.base_url.rstrip("/") != highlights.CHINA_GATEWAY):
        raise ServiceValidationError("此小佩集成暂不支持栖家精彩查询。")
    session = client._session
    if (not isinstance(session, SessionInfo) or not session.id
            or (session.region is not None and session.region.lower() not in ("cn", "china"))
            or highlights.device_number(session.user_id) is None):
        raise ServiceValidationError("小佩集成当前缺少有效的中国区会话。")
    try:
        created = datetime.fromisoformat(session.created_at)
        expires = created.timestamp() + session.expires_in if created.tzinfo else 0
    except (ValueError, OverflowError, TypeError):
        expires = 0
    if expires <= time():
        raise ServiceValidationError("小佩集成会话已过期，请等待其恢复连接。")

    bindings = []
    for key, candidate in client.petkit_entities.items():
        if not isinstance(candidate, Feeder) or candidate.device_nfo is None or candidate.user is None:
            continue
        device_id = highlights.device_number(key)
        owner_id = highlights.device_number(candidate.user.id)
        if (device_id is not None and owner_id is not None and candidate.device_nfo.device_type == "d4sh"
                and highlights.device_number(candidate.id) == device_id
                and highlights.device_number(candidate.device_nfo.device_id) == device_id
                and (PETKIT, candidate.sn) in device.identifiers
                and device.serial_number == candidate.sn
                and camera.unique_id == f"d4sh_{candidate.sn}_camera"):
            bindings.append(_Binding(device_id, owner_id, session.user_id, entry, client, session.id))
    if len(bindings) != 1:
        raise ServiceValidationError("无法唯一确认小佩相机的设备和所属账号。")
    return bindings[0]


def _same_binding(hass, entity_id, initial):
    if _binding(hass, entity_id) != initial:
        raise ServiceValidationError("小佩设备或连接已有变化，请刷新后重试。")


async def _read_available(binding):
    data = await highlights.query(binding.device_id, binding.owner_id, binding.session_id)
    return highlights.available_days(data, binding.device_id, binding.owner_id, time())


def _supported_sdk():
    try:
        return version("pypetkitapi") == "1.31.2"
    except PackageNotFoundError:
        return False


async def async_setup_entry(hass, entry):
    """Opt in to manual query and transfer only."""
    if not await hass.async_add_executor_job(_supported_sdk):
        raise ConfigEntryError("当前小佩集成 SDK 版本暂不支持栖家精彩同步。")
    writing = False

    async def list_highlights(call):
        entity_id = call.data[ATTR_ENTITY_ID]
        await _check_permissions(hass, call.context, entity_id)
        binding = _binding(hass, entity_id)
        try:
            async with timeout(8):
                days = await _read_available(binding)
        except (highlights.ReadError, TimeoutError, ValueError, OSError, aiohttp.ClientError):
            raise ServiceValidationError("暂时无法读取小佩每日精彩。") from None
        await _check_permissions(hass, call.context, entity_id)
        _same_binding(hass, entity_id, binding)
        return {"device_id": binding.device_id, "items": [
            {"day": day, "status": days[day].status} for day in sorted(days, reverse=True)
        ]}

    async def download_highlights(call):
        nonlocal writing
        entity_id = call.data[ATTR_ENTITY_ID]
        day = call.data["day"]
        await _check_permissions(hass, call.context, entity_id)
        binding = _binding(hass, entity_id)
        if binding.device_id != call.data["expected_device_id"]:
            raise ServiceValidationError("小佩设备已有变化，请刷新后重试。")
        result = {"device_id": binding.device_id, "day": day, "status": "failed"}
        if writing:
            return result
        writing = True
        try:
            async with timeout(24):
                days = await _read_available(binding)
                await _check_permissions(hass, call.context, entity_id)
                _same_binding(hass, entity_id, binding)
                if await hass.async_add_executor_job(storage.has_original, storage.MEDIA_ROOT, binding.device_id, day):
                    result["status"] = "exists"
                    return result
                selected = days.get(day)
                if selected is None or selected.url is None:
                    result["status"] = selected.status if selected else "unavailable"
                    return result
                parts = await highlights.download(selected.url)
            await _check_permissions(hass, call.context, entity_id)
            _same_binding(hass, entity_id, binding)
            result["status"] = await hass.async_add_executor_job(
                storage.save_original, storage.MEDIA_ROOT, binding.device_id, day, parts,
            )
        except (highlights.ReadError, TimeoutError, ValueError, OSError, aiohttp.ClientError):
            pass
        finally:
            writing = False
        return result

    hass.services.async_register(DOMAIN, LIST_SERVICE, list_highlights, schema=SCHEMA, supports_response=SupportsResponse.ONLY)
    hass.services.async_register(DOMAIN, DOWNLOAD_SERVICE, download_highlights, schema=DOWNLOAD_SCHEMA, supports_response=SupportsResponse.ONLY)
    return True


async def async_unload_entry(hass, entry):
    """Remove the helper actions when it is disabled."""
    hass.services.async_remove(DOMAIN, LIST_SERVICE)
    hass.services.async_remove(DOMAIN, DOWNLOAD_SERVICE)
    return True
