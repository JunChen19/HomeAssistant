"""Configure the NestHub DeepSeek conversation agent."""

from typing import Any

from homeassistant import config_entries
from homeassistant.const import CONF_API_KEY
from homeassistant.core import callback, valid_entity_id
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    EntitySelector,
    EntitySelectorConfig,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)
import voluptuous as vol

from .client import DeepSeekAuthError, DeepSeekClient, DeepSeekError
from .const import CONF_READ_ENTITIES, CONF_SCRIPTS, DOMAIN, READ_DOMAINS

_TITLE = "栖家 · DeepSeek 语音"
_KEY_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_API_KEY): TextSelector(
            TextSelectorConfig(type=TextSelectorType.PASSWORD, autocomplete="off")
        )
    }
)
_OPTIONS_SCHEMA = vol.Schema(
    {
        vol.Optional(CONF_SCRIPTS, default=list): EntitySelector(
            EntitySelectorConfig(domain="script", multiple=True)
        ),
        vol.Optional(CONF_READ_ENTITIES, default=list): EntitySelector(
            EntitySelectorConfig(domain=list(READ_DOMAINS), multiple=True)
        ),
    }
)


class NestHubVoiceConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Set up one DeepSeek conversation agent and replace its API key."""

    @staticmethod
    @callback
    def async_get_options_flow(
        config_entry: config_entries.ConfigEntry,
    ) -> config_entries.OptionsFlow:
        """Return the script and sensor selection flow."""
        return NestHubVoiceOptionsFlow()

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Set up the integration using a user-entered API key."""
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        return await self._async_key_form("user", user_input)

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Replace the stored API key without exposing its current value."""
        return await self._async_key_form("reconfigure", user_input)

    async def _async_key_form(
        self, step_id: str, user_input: dict[str, Any] | None
    ) -> config_entries.ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            api_key = user_input[CONF_API_KEY].strip()
            if (
                not api_key
                or not api_key.isascii()
                or not api_key.isprintable()
                or " " in api_key
            ):
                errors[CONF_API_KEY] = "invalid_auth"
            else:
                client = DeepSeekClient(async_get_clientsession(self.hass), api_key)
                try:
                    await client.async_validate()
                except DeepSeekAuthError:
                    errors[CONF_API_KEY] = "invalid_auth"
                except DeepSeekError:
                    errors["base"] = "cannot_connect"
                else:
                    data = {CONF_API_KEY: api_key}
                    if step_id == "reconfigure":
                        return self.async_update_reload_and_abort(
                            self._get_reconfigure_entry(), data_updates=data
                        )
                    return self.async_create_entry(title=_TITLE, data=data)
        return self.async_show_form(
            step_id=step_id, data_schema=_KEY_SCHEMA, errors=errors, last_step=True
        )


class NestHubVoiceOptionsFlow(config_entries.OptionsFlow):
    """Choose which entities can be used through the cloud agent."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Save the explicitly selected script and sensor IDs."""
        errors: dict[str, str] = {}
        if user_input is not None:
            data: dict[str, list[str]] = {}
            for key, domains in (
                (CONF_SCRIPTS, ("script",)),
                (CONF_READ_ENTITIES, READ_DOMAINS),
            ):
                selected = user_input.get(key, [])
                if any(
                    not valid_entity_id(entity_id)
                    or entity_id.partition(".")[0] not in domains
                    for entity_id in selected
                ):
                    errors[key] = "invalid_entities"
                else:
                    data[key] = list(dict.fromkeys(selected))
            if not errors:
                return self.async_create_entry(title="", data=data)
        return self.async_show_form(
            step_id="init",
            data_schema=self.add_suggested_values_to_schema(
                _OPTIONS_SCHEMA, self.config_entry.options
            ),
            errors=errors,
            last_step=True,
        )
