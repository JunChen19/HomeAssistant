"""Opt in using the existing Petkit integration."""

from homeassistant import config_entries

from . import DOMAIN, NAME


class NestHubPetkitFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Set up the helper without collecting Petkit account information."""

    async def async_step_user(self, user_input=None):
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        return self.async_create_entry(title=NAME, data={})
