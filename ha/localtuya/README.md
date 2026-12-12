# 用 Local Tuya 接入 airx H8

[airx_h8.yaml](airx_h8.yaml) 适用于普通 H8，按 [H8 社区样本中的涂鸦物模型](https://bbs.hassbian.com/thread-24211-1-1.html) 编写。模板给 Home Assistant 的 [xZetsubou/hass-localtuya 2026.10.0](https://github.com/xZetsubou/hass-localtuya/releases/tag/2026.10.0) 导入。它只定义实体，不含设备地址、账号或密钥。栖家从 Home Assistant 同步这些实体。

**先核对型号和数据点。** 同名产品的固件可能不同。另一款集成 Tuya Local 的 [airx H8 配置](https://github.com/make-all/tuya-local/blob/main/custom_components/tuya_local/devices/airx_h8_humidifier.yaml) 在 [原始提交说明](https://github.com/make-all/tuya-local/pull/2710) 中测试的是 H8Pro，水位值和部分开关与普通 H8 样本不同。请勿把两份配置混用。

## 准备连接

1. 确认设备已配网，Home Assistant 能在本地网络访问它。已有可用的 Home Assistant 加湿器实体时，先尝试在栖家同步，避免重复接入同一台设备。
2. 在自己的涂鸦账号下核对设备 ID、Local Key 和数据点（DP）。可在涂鸦开发者平台关联「智能生活」或「涂鸦智能」账号，通过「查询设备物理模型」核对各 DP 的含义、读写权限、值类型、范围和枚举。已掌握有效本地密钥时，可在 Local Tuya 中禁用云服务 API。需要自动获取设备资料时，参照[上游云服务配置](https://xzetsubou.github.io/hass-localtuya/cloud_api/)。
3. 只有厂商 App 登录信息时，先确认这台设备能否关联涂鸦账号。重新配网可能改变绑定关系和 Local Key。模板不会代办配网，也无法从厂商账号推导本地密钥。请只在自己的授权界面填写凭据，不要公开配置导出、调试日志或含设备标识的截图。

## 导入模板

1. 按[安装说明](https://xzetsubou.github.io/hass-localtuya/usage/installation/) 在 HACS 中安装 **xZetsubou** 维护的 Local Tuya。若已经安装其他使用 `localtuya` 目录的分支，先备份现有配置并核对迁移方式，避免覆盖已有设备。
2. 将 [airx_h8.yaml](airx_h8.yaml) 放到 Home Assistant 配置目录下的 `custom_components/localtuya/templates/`，与上游示例模板同级。无需在 `configuration.yaml` 引用。首次安装集成后重启 Home Assistant。
3. 在「设置 → 设备与服务」添加 **Local Tuya**，已有该集成可直接点「配置 → 添加新设备」。选择对应设备或手动添加，设备名称填 `airx H8`，核对地址、设备 ID 和 Local Key。协议版本可先选自动识别。
4. 连接成功后，选「配置设备实体 → 使用已保存的模板 → airx_h8.yaml」。按[上游导入流程](https://xzetsubou.github.io/hass-localtuya/configure_add_device/#use-saved-template)核对已勾选的实体，取消本机未提供的辅助项，再逐项提交实体表单。保留下面的英文实体名称，便于栖家识别。主实体类型用 `humidifier`，类别选 `None`。
5. 确认 13、14、24 的选择和湿度上下限，模式字典的键与设备上报值大小写要完全一致。如果某个主实体属性缺失，清空相应的可选数据点及对应映射。若电源数据点含义不符，停止导入，按本机物模型重新配置。不要依靠手动补填未识别的数据点来判断设备具备某项功能。

## 核对 8 个实体

| 实体名称 | 平台 | DP | 样本含义 |
| --- | --- | --- | --- |
| Humidifier | humidifier | 1、13、14、24 | 总开关、目标湿度、当前湿度（只读）、模式 |
| Light | switch | 5 | 灯光 |
| Sound | switch | 8 | 提示音 |
| Anion | switch | 25 | 负离子 |
| Child lock | switch | 29 | 童锁 |
| UV light | switch | 102 | UV 灯 |
| Water level | sensor | 101 | 原始水位枚举，只读 |
| Head detached | binary_sensor | 22 | 机头分离故障，只读 |

- 目标湿度为 30%–80%，每次调节 5 个百分点。[上游加湿器平台](https://github.com/xZetsubou/hass-localtuya/blob/2026.10.0/custom_components/localtuya/humidifier.py) 提供上下限，未提供步长字段。直接从 Home Assistant 设置时也请使用本机允许的档位。
- 工作模式 `AUTO`、`LOW`、`MIDDLE`、`HIGH`、`SLEEP` 分别映射为 `auto`、`low`、`medium`、`high`、`sleep`。开机不一定代表正在加湿。
- 水位保留 `No_water`、`Have_water`、`Have_water2`、`Full_water`。中间两种只能确认有水，不能据此推算比例。
- 样本中的故障位图仅一位，`0` 表示正常，`1` 表示机头分离。[上游二值传感器](https://github.com/xZetsubou/hass-localtuya/blob/2026.10.0/custom_components/localtuya/binary_sensor.py) 按值匹配，未匹配的值会被当成关闭。如果本机上报多位故障、编码不同或缺少该数据点，请取消勾选该实体，避免误报正常。
- 五个辅助开关默认关闭断线重连时的状态恢复和被动实体选项。它们不会在重连时按模板指定开关状态。

## 验收与排查

在 Home Assistant 的「开发者工具 → 状态」查看主实体及其 `current_humidity`、`humidity`、`mode`、`available_modes` 和湿度上下限。与面板或 App 核对水位、开关和故障读数。确认同一设备只保留一个可见的加湿器主实体，再回栖家「设备 → 立即同步 → airx」核对读数。语音操作需要在「设置 → 语音助手」单独授权。

只在允许实机操作时试调一档，等待面板、Home Assistant 和栖家都回读一致，再恢复原设置。无需拆开机头或触发缺水来测试。若设备离线、回读不一致或出现未知值，先检查配网、Local Key、协议版本和实体配置。不要反复发送命令。模板导入成功只说明配置可读取，仍需以本机上报和回读确认设备能力。

## 离线验证

在单独的测试环境签出上游 `2026.10.0` 标签。将 `PYTHONPATH` 指向包含 `custom_components` 的上游源码根目录，在栖家仓库根目录运行以下命令。

```bash
PYTHONPATH=/path/to/hass-localtuya uv run --python 3.14 --with 'homeassistant==2026.12.0' python ha/localtuya/verify.py
```

脚本使用上游模板导入器、实体表单校验器和实体类，以模拟读数验证模式映射、水位、机头状态、开关和湿度指令。它不连接设备，也不修改 HA 配置。
