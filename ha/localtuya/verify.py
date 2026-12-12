"""Offline smoke test against an installed Home Assistant and xZetsubou LocalTuya."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from custom_components.localtuya.binary_sensor import LocalTuyaBinarySensor
from custom_components.localtuya.config_flow import (
    dps_string_list,
    platform_schema,
    schema_suggested_values,
    strip_dps_values,
)
from custom_components.localtuya.core.helpers import templates, templates_dir
from custom_components.localtuya.humidifier import LocalTuyaHumidifier
from custom_components.localtuya.sensor import LocalTuyaSensor
from custom_components.localtuya.switch import LocalTuyaSwitch


async def verify():
    with patch.object(templates_dir, "__file__", __file__):
        filename = "airx_h8.yaml"
        assert filename in templates.list_templates()
        entities = templates.import_config(filename)

    # Exercise the actual upstream form validators, without opening a socket.
    hass = SimpleNamespace(async_add_import_executor_job=asyncio.to_thread)
    device = SimpleNamespace(
        hass=hass, connected=True, is_connecting=False, is_subdevice=False,
        set_dp=AsyncMock(),
    )
    config = dict(device_id="demo", host="demo.invalid", local_key="",
                  protocol_version="3.3", friendly_name="airx H8", entities=[])
    status = {"1": True, "5": False, "8": True, "13": 55, "14": 46, "22": 0,
              "24": "AUTO", "25": False, "29": False, "101": "Have_water2", "102": False}
    options = dps_string_list(status, {})
    classes = dict(humidifier=LocalTuyaHumidifier, switch=LocalTuyaSwitch,
                   sensor=LocalTuyaSensor, binary_sensor=LocalTuyaBinarySensor)
    result = {}
    for entry in entities:
        platform, dp = entry["platform"], entry["id"]
        schema = await platform_schema(hass, platform, options, allow_id=False)
        form = schema_suggested_values(schema, **entry)
        suggested = {key.schema: key.description["suggested_value"] for key in form.schema
                     if key.description and "suggested_value" in key.description}
        assert set(suggested) == set(entry) - {"platform", "id"}
        # HA frontend submits integral JSON numbers as 30 and 80.
        submitted = {key: int(v) if isinstance(v, float) and v.is_integer() else v
                     for key, v in suggested.items()}
        saved = strip_dps_values(form(submitted), options)
        config["entities"].append(dict(saved, platform=platform, id=dp))
        entity = classes[platform](device, config, dp)
        assert entity.unique_id == f"local_demo_{dp}" and dp not in result
        entity._status = status
        entity.status_updated()
        await entity.restore_state_when_connected()
        result[dp] = entity
    device.set_dp.assert_not_awaited()
    assert len(result) == 8
    main = result["1"]
    assert main.entity_category is None and main.is_on
    assert (main.current_humidity, main.target_humidity) == (46, 55)
    assert (main.min_humidity, main.max_humidity) == (30, 80)
    assert main.available_modes == ["auto", "low", "medium", "high", "sleep"]
    for raw, mode in zip(("AUTO", "LOW", "MIDDLE", "HIGH", "SLEEP"), main.available_modes):
        status["24"] = raw
        main.status_updated()
        assert main.mode == mode
        await main.async_set_mode(mode)
        device.set_dp.assert_awaited_with(raw, "24")
    await main.async_set_humidity(60)
    device.set_dp.assert_awaited_with(60, "13")
    for dp, name in {"1": "Humidifier", "5": "Light", "8": "Sound", "25": "Anion",
                     "29": "Child lock", "102": "UV light"}.items():
        entity = result[dp]
        assert entity.name == name and entity.is_on == status[dp]
        await entity.async_turn_off()
        device.set_dp.assert_awaited_with(False, dp)
        await entity.async_turn_on()
        device.set_dp.assert_awaited_with(True, dp)
    assert result["101"].name == "Water level"
    for level in ("No_water", "Have_water", "Have_water2", "Full_water"):
        status["101"] = level
        result["101"].status_updated()
        assert result["101"].native_value == level
    head = result["22"]
    assert head.name == "Head detached" and head.device_class == "problem"
    for fault in (1, 0):
        status["22"] = fault
        head.status_updated()
        assert head.is_on == bool(fault) and head.extra_state_attributes["raw_state"] == fault
    print("H8 template verified with LocalTuya forms, 8 entities and simulated DP reads/writes.")


if __name__ == "__main__":
    asyncio.run(verify())
