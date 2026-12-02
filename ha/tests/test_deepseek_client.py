"""Validate the DeepSeek protocol with an isolated HTTP server."""

import json
import unittest
from unittest.mock import patch

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer

from ha.custom_components.nesthub_voice import client


class DeepSeekClientTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests = []
        self.auth_status = 200
        self.result = self._choice('{"entity_id":"script.test_action"}')

        app = web.Application()
        app.router.add_get("/models", self._models)
        app.router.add_get("/unexpected", self._unexpected)
        app.router.add_post("/chat/completions", self._chat)
        self.server = TestServer(app)
        await self.server.start_server()
        self.addAsyncCleanup(self.server.close)
        url = str(self.server.make_url("")).rstrip("/")
        endpoint = patch.object(client, "API_URL", url)
        endpoint.start()
        self.addCleanup(endpoint.stop)
        self.session = ClientSession()
        self.addAsyncCleanup(self.session.close)
        self.client = client.DeepSeekClient(self.session, "mock-api-key")

    async def _models(self, request):
        self.requests.append((request.path, request.headers.get("Authorization")))
        if self.auth_status == 302:
            raise web.HTTPFound("/unexpected")
        return web.json_response({"data": []}, status=self.auth_status)

    async def _unexpected(self, request):
        self.requests.append((request.path, request.headers.get("Authorization")))
        return web.json_response({"data": []})

    async def _chat(self, request):
        self.requests.append((request.path, request.headers.get("Authorization"), await request.json()))
        return web.json_response(self.result)

    @staticmethod
    def _choice(arguments):
        return {
            "choices": [
                {
                    "finish_reason": "tool_calls",
                    "message": {
                        "tool_calls": [
                            {
                                "type": "function",
                                "function": {"name": "run_script", "arguments": arguments},
                            }
                        ]
                    },
                }
            ]
        }

    async def test_validation_and_structured_action(self):
        await self.client.async_validate()
        messages = [{"role": "user", "content": "把风扇调低一点"}]
        tools = [{"type": "function", "function": {"name": "run_script"}}]
        result = await self.client.async_choose(messages, tools)
        self.assertEqual(result, [client.ToolCall("run_script", {"entity_id": "script.test_action"})])
        self.assertEqual(self.requests[0], ("/models", "Bearer mock-api-key"))
        path, authorization, body = self.requests[1]
        self.assertEqual((path, authorization), ("/chat/completions", "Bearer mock-api-key"))
        self.assertEqual(body["model"], "deepseek-flash")
        self.assertEqual(body["thinking"], {"type": "disabled"})
        self.assertEqual(body["messages"], messages)
        self.assertEqual(body["tools"], tools)
        self.assertNotIn("mock-api-key", json.dumps(body))

    async def test_authentication_and_redirect_do_not_leak_data(self):
        self.auth_status = 401
        with self.assertRaises(client.DeepSeekAuthError) as error:
            await self.client.async_validate()
        self.assertNotIn("mock-api-key", str(error.exception))
        self.auth_status = 302
        with self.assertRaises(client.DeepSeekError):
            await self.client.async_validate()
        self.assertEqual([request[0] for request in self.requests], ["/models", "/models"])

    async def test_rejects_malformed_arguments_and_ignores_free_form_action_claims(self):
        for malformed in ("invalid json", "[]"):
            self.result = self._choice(malformed)
            with self.assertRaises(client.DeepSeekError):
                await self.client.async_choose([], [])
        self.result = {"choices": [{"finish_reason": "stop", "message": {"content": "操作成功"}}]}
        self.assertEqual(await self.client.async_choose([], []), [])
