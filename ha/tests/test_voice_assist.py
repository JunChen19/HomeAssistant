"""Text-only smoke test against Home Assistant Core 2026.11.3.

Run with the HA conversation and assist_pipeline requirements installed:
    python -X utf8 -m unittest discover -s ha/tests -p test_voice_assist.py
"""

import shutil
from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from homeassistant import loader
from homeassistant.bootstrap import async_from_config_dict
from homeassistant.components.assist_pipeline.pipeline import (
    AudioSettings,
    Pipeline,
    PipelineEventType,
    PipelineInput,
    PipelineRun,
    PipelineStage,
)
from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.chat_session import async_get_chat_session


class NestHubVoiceAssistTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temporary = TemporaryDirectory(prefix="nesthub-voice-test-")
        self.addCleanup(temporary.cleanup)
        component = (
            Path(__file__).resolve().parents[1] / "custom_components" / "nesthub_voice"
        )
        shutil.copytree(
            component, Path(temporary.name) / "custom_components" / "nesthub_voice"
        )
        self.hass = HomeAssistant(temporary.name)
        loader.async_setup(self.hass)
        self.hass.config.skip_pip = True
        self.addAsyncCleanup(self.hass.async_stop, force=True)
        with socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        self.assertIsNotNone(
            await async_from_config_dict(
                {
                    "http": {"server_host": "127.0.0.1", "server_port": port},
                    "assist_pipeline": {},
                    "input_boolean": {"voice_test_switch": {"name": "示例开关"}},
                    "automation": [
                        {
                            "alias": "语音测试本地触发器",
                            "triggers": [
                                {"trigger": "conversation", "command": "播报本地测试"}
                            ],
                            "actions": [
                                {"set_conversation_response": "本地命令完成。"}
                            ],
                        }
                    ],
                    "script": {
                        "voice_test_allowed": {
                            "alias": "测试扫地机回充",
                            "sequence": [
                                {
                                    "variables": {
                                        "result": {
                                            "status": "accepted",
                                            "message": "已发送测试回充指令。",
                                        }
                                    }
                                },
                                {"stop": "已发送", "response_variable": "result"},
                            ],
                        },
                        "voice_test_private": {
                            "alias": "未开放的测试脚本",
                            "sequence": [{"stop": "已结束"}],
                        },
                    },
                },
                self.hass,
            )
        )
        await self.hass.async_start()
        self.assertTrue(self.hass.services.has_service("script", "voice_test_allowed"))
        self.assertTrue(self.hass.services.has_service("script", "voice_test_private"))
        async_expose_entity(
            self.hass, "conversation", "input_boolean.voice_test_switch", True
        )
        er.async_get(self.hass).async_update_entity(
            "script.voice_test_allowed", new_entity_id="script.voice_test_dock"
        )
        await self.hass.async_block_till_done()

        integration = await loader.async_get_integration(self.hass, "nesthub_voice")
        client = await integration.async_get_platform("client")
        self.tool_call = client.ToolCall
        self.provider_error = client.DeepSeekError
        with patch.object(client.DeepSeekClient, "async_validate", autospec=True):
            flow = await self.hass.config_entries.flow.async_init(
                "nesthub_voice", context={"source": SOURCE_USER}
            )
            self.assertEqual(flow["type"], FlowResultType.FORM)
            result = await self.hass.config_entries.flow.async_configure(
                flow["flow_id"], {"api_key": "test-key"}
            )
        self.assertEqual(result["type"], FlowResultType.CREATE_ENTRY)
        entry = result["result"]
        self.entry = entry
        self.assertEqual(entry.state, ConfigEntryState.LOADED)
        options = await self.hass.config_entries.options.async_init(entry.entry_id)
        result = await self.hass.config_entries.options.async_configure(
            options["flow_id"],
            {
                "scripts": ["script.voice_test_dock"],
                "read_entities": ["sensor.voice_test_washer"],
            },
        )
        self.assertEqual(result["type"], FlowResultType.CREATE_ENTRY)
        await self.hass.async_block_till_done()

        self.hass.states.async_set(
            "sensor.voice_test_washer",
            "12",
            {"friendly_name": "洗衣机剩余时间", "unit_of_measurement": "分钟"},
        )
        (agent_id,) = [
            state.entity_id
            for state in self.hass.states.async_all("conversation")
            if state.name == "栖家 · DeepSeek 语音"
        ]
        self.pipeline = Pipeline(
            name="栖家语音测试",
            language="zh-CN",
            conversation_engine=agent_id,
            conversation_language="zh-CN",
            stt_engine=None,
            stt_language=None,
            tts_engine=None,
            tts_language=None,
            tts_voice=None,
            wake_word_entity=None,
            wake_word_id=None,
            prefer_local_intents=True,
        )
        self.addCleanup(patch.stopall)
        self.choose = patch.object(
            client.DeepSeekClient, "async_choose", autospec=True
        ).start()
        self.scripts_started = []

        @callback
        def track_script_start(event):
            self.scripts_started.append(event.data["entity_id"])

        self.hass.bus.async_listen("script_started", track_script_start)

    async def ask(self, sentence):
        events = []
        context = Context()
        run = PipelineRun(
            self.hass,
            context,
            self.pipeline,
            PipelineStage.INTENT,
            PipelineStage.INTENT,
            events.append,
            audio_settings=AudioSettings(is_vad_enabled=False),
        )
        with async_get_chat_session(self.hass, None, context=context) as session:
            await PipelineInput(
                run=run, session=session, intent_input=sentence
            ).execute(validate=True)
        self.assertFalse(
            [event.data for event in events if event.type == PipelineEventType.ERROR]
        )
        (result,) = [
            event.data for event in events if event.type == PipelineEventType.INTENT_END
        ]
        return result["processed_locally"], result["intent_output"]

    async def hear(self, sentence):
        processed_locally, output = await self.ask(sentence)
        return processed_locally, output["response"]["speech"]["plain"]["speech"]

    async def test_local_command_cloud_fallback_and_allowlist(self):
        self.choose.side_effect = self.provider_error
        self.assertEqual(await self.hear("播报本地测试"), (True, "本地命令完成。"))
        processed_locally, _ = await self.ask("打开示例开关")
        self.assertTrue(processed_locally)
        self.assertEqual(
            self.hass.states.get("input_boolean.voice_test_switch").state, "on"
        )
        self.choose.assert_not_awaited()
        self.assertIn("暂时无法连接", (await self.hear("云端测试语句"))[1])
        self.choose.side_effect = None

        dock = self.tool_call("run_script", {"entity_id": "script.voice_test_dock"})
        self.choose.return_value = [dock]
        self.assertEqual(
            await self.hear("让清扫机器人回它的充电位置吧"),
            (False, "已发送测试回充指令。"),
        )
        self.assertEqual(self.scripts_started, ["script.voice_test_dock"])

        private = self.tool_call(
            "run_script", {"entity_id": "script.voice_test_private"}
        )
        self.choose.return_value = [private]
        self.assertIn("没有找到", (await self.hear("帮我运行未开放的设置"))[1])
        self.choose.return_value = [dock, private]
        self.assertIn("一次只能执行一个", (await self.hear("同时处理两件事"))[1])
        self.assertEqual(self.scripts_started, ["script.voice_test_dock"])

        self.choose.return_value = [
            self.tool_call("read_state", {"entity_id": "sensor.voice_test_washer"})
        ]
        self.assertEqual(
            await self.hear("衣服还得等多久才好"), (False, "洗衣机剩余时间，12 分钟。")
        )
        self.hass.states.async_set(
            "sensor.voice_test_washer",
            "unavailable",
            {"friendly_name": "洗衣机剩余时间"},
        )
        self.assertIn("当前状态未知", (await self.hear("衣服还得等多久才好"))[1])

        self.choose.return_value = [
            self.tool_call("clarify", {"question": "请问是哪台设备"})
        ]
        _, output = await self.ask("把那个关掉")
        self.assertTrue(output["continue_conversation"])
        self.assertEqual(
            output["response"]["speech"]["plain"]["speech"], "请问是哪台设备？"
        )

        async def revoke_and_choose(*_args):
            self.hass.config_entries.async_update_entry(self.entry, options={})
            return [dock]

        self.choose.side_effect = revoke_and_choose
        self.assertIn("没有找到", (await self.hear("让扫地机回基座吧"))[1])
        self.assertEqual(self.scripts_started, ["script.voice_test_dock"])
