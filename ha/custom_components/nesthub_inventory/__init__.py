"""Expose the inventory allowed by the already-authorized Xiaomi integration."""
import asyncio
from time import monotonic

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.util import slugify

DOMAIN = "nesthub_inventory"
XIAOMI = "xiaomi_home"
REFRESH_SECONDS = 300


async def async_setup_entry(hass, entry):
    if DOMAIN not in hass.data:
        hass.data[DOMAIN] = {"lock": asyncio.Lock(), "cache": {}}
        websocket_api.async_register_command(hass, async_xiaomi_inventory)
    return True


def inventory_rows(region, response):
    """Export device metadata and status only, excluding account credentials."""
    rows = []
    for did, parent in response["devices"].items():
        candidates = [(did, parent)]
        candidates.extend(
            (child.get("did") or f"{did}.{suffix}", {**parent, **child})
            for suffix, child in parent.get("sub_devices", {}).items()
        )
        for device_id, data in candidates:
            rows.append({
                "id": slugify(f"{region}_{device_id}", separator="_"),
                "name": data.get("name"),
                "model": data.get("model"),
                "home": data.get("home_name"),
                "room": data.get("room_name"),
                "online": data.get("online"),
            })
    return rows


@websocket_api.websocket_command({vol.Required("type"): "nesthub/xiaomi/inventory"})
@websocket_api.require_admin
@websocket_api.async_response
async def async_xiaomi_inventory(hass, connection, msg):
    clients = hass.data.get(XIAOMI, {}).get("miot_clients", {})
    entries = [
        entry for entry in hass.config_entries.async_entries(XIAOMI)
        if entry.disabled_by is None
    ]
    if not entries:
        connection.send_result(msg["id"], {"state": "disconnected", "devices": []})
        return
    shared = hass.data[DOMAIN]
    async with shared["lock"]:
        complete = True
        rows = {}
        active_entries = {entry.entry_id for entry in entries}
        cache = shared["cache"]
        for stale in set(cache) - active_entries:
            del cache[stale]
        for entry in entries:
            client = clients.get(entry.entry_id)
            cached = cache.get(entry.entry_id)
            if cached and monotonic() - cached[0] < REFRESH_SECONDS:
                rows.update((row["id"], row) for row in cached[1])
                continue
            try:
                if client is None:
                    raise ValueError("Xiaomi integration is not available")
                async with asyncio.timeout(12):
                    response = await client.miot_http.get_devices_async()
                devices = inventory_rows(client.cloud_server, response)
                cache[entry.entry_id] = (monotonic(), devices)
                rows.update((row["id"], row) for row in devices)
            except Exception:
                complete = False
                if cached:
                    rows.update((row["id"], {**row, "online": None}) for row in cached[1])
    connection.send_result(msg["id"], {
        "state": "ok" if complete else "error",
        "devices": list(rows.values()),
    })
