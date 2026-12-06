"""Enable the NestHub service on an existing Roborock integration."""

from homeassistant import config_entries

from . import DOMAIN, NAME


class NestHubRoborockFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Set up the service without a separate Roborock login."""

    async def async_step_user(self, user_input=None):
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        return self.async_create_entry(title=NAME, data={})
