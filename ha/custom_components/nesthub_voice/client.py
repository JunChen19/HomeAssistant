"""Call the official DeepSeek API without forwarding Home Assistant credentials."""

import json
from dataclasses import dataclass

from aiohttp import ClientError, ClientSession, ClientTimeout

from .const import MODEL

API_URL = "https://api.deepseek.com"
TIMEOUT = ClientTimeout(total=10)


class DeepSeekError(Exception):
    """The provider returned an unusable result or could not be reached."""


class DeepSeekAuthError(DeepSeekError):
    """The provider rejected the API key."""


@dataclass(frozen=True)
class ToolCall:
    """An untrusted tool request returned by DeepSeek."""

    name: str
    arguments: dict


class DeepSeekClient:
    """Use a fixed HTTPS endpoint and a bounded request timeout."""

    def __init__(self, session: ClientSession, api_key: str) -> None:
        self._session = session
        self._api_key = api_key

    async def _async_request(self, method: str, path: str, **kwargs) -> dict:
        try:
            async with self._session.request(
                method,
                f"{API_URL}{path}",
                headers={"Authorization": f"Bearer {self._api_key}"},
                timeout=TIMEOUT,
                allow_redirects=False,
                **kwargs,
            ) as response:
                if response.status in (401, 403):
                    raise DeepSeekAuthError
                if response.status != 200:
                    raise DeepSeekError
                data = await response.json()
        except (ClientError, TimeoutError, ValueError):
            raise DeepSeekError from None

        if not isinstance(data, dict):
            raise DeepSeekError
        return data

    async def async_validate(self) -> None:
        """Check credentials against the model list without sending voice data."""
        data = await self._async_request("GET", "/models")
        if not isinstance(data.get("data"), list):
            raise DeepSeekError

    async def async_choose(self, messages: list[dict], tools: list[dict]) -> list[ToolCall]:
        """Return only structured tool calls, ignoring free-form claims of execution."""
        response = await self._async_request(
            "POST",
            "/chat/completions",
            json={
                "model": MODEL,
                "messages": messages,
                "tools": tools,
                "tool_choice": "auto",
                "thinking": {"type": "disabled"},
                "max_tokens": 256,
            },
        )
        try:
            choice = response["choices"][0]
            if choice["finish_reason"] != "tool_calls":
                return []
            calls = []
            for item in choice["message"]["tool_calls"]:
                function = item["function"]
                name = function["name"]
                arguments = json.loads(function["arguments"])
                if (
                    item["type"] != "function"
                    or not isinstance(name, str)
                    or not isinstance(arguments, dict)
                ):
                    raise DeepSeekError
                calls.append(ToolCall(name, arguments))
        except (KeyError, IndexError, TypeError, ValueError):
            raise DeepSeekError from None
        return calls
