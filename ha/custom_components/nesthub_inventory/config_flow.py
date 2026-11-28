"""Enable NestHub's local Xiaomi inventory endpoint."""
from homeassistant import config_entries


class NestHubInventoryFlow(config_entries.ConfigFlow, domain="nesthub_inventory"):
    async def async_step_user(self, user_input=None):
        await self.async_set_unique_id("nesthub_inventory")
        self._abort_if_unique_id_configured()
        return self.async_create_entry(title="栖家 · 米家设备清单", data={})
