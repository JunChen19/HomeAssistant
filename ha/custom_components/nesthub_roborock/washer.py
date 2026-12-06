"""Build a Zeo START frame from an explicit device read."""

from roborock.data.zeo.zeo_code_mappings import (
    ZeoDryingMode,
    ZeoError,
    ZeoMode,
    ZeoProgram,
    ZeoRinse,
    ZeoSpin,
    ZeoState,
    ZeoTemperature,
)
from roborock.roborock_message import RoborockZeoProtocol as DP

CORE_READS = (DP.STATE, DP.ERROR, DP.MODE, DP.PROGRAM)
OPTION_TYPES = {
    DP.TEMP: ZeoTemperature,
    DP.RINSE_TIMES: ZeoRinse,
    DP.SPIN_LEVEL: ZeoSpin,
    DP.DRYING_MODE: ZeoDryingMode,
}
START_STATES = {ZeoState.standby.value, ZeoState.done.value, ZeoState.cloth_ready.value}


def read_datapoints(schema_ids, remote_authorization):
    """Read only fields the washer exposes, plus fields essential to start."""
    supported = set(schema_ids or ())
    if supported and not supported.issuperset(CORE_READS):
        raise ValueError("洗衣机未提供启动所需的程序、模式或状态。")

    optional = tuple(dp for dp in OPTION_TYPES if not supported or dp in supported)
    authorization = (DP.APP_AUTHORIZATION,) if remote_authorization else ()
    return (*CORE_READS, *optional, *authorization)


def is_enum_value(value, option_type):
    """Reject missing or unknown integers instead of choosing a default."""
    return type(value) is int and any(value == member.value for member in option_type)


def start_frame(snapshot, datapoints):
    """Validate device state and start the programme the washer reports."""
    if type(snapshot.get(DP.STATE)) is not int or snapshot[DP.STATE] not in START_STATES:
        raise ValueError("洗衣机当前无法启动新洗护。请确认设备已唤醒并处于待机。")
    if type(snapshot.get(DP.ERROR)) is not int or snapshot[DP.ERROR] != ZeoError.none.value:
        raise ValueError("无法确认洗衣机无故障，请查看设备状态。")
    if DP.APP_AUTHORIZATION in datapoints:
        allowed = snapshot.get(DP.APP_AUTHORIZATION)
        if type(allowed) not in (bool, int) or allowed != 1:
            raise ValueError("洗衣机未允许远程启动，请检查设备的远程控制设置。")

    mode, program = snapshot.get(DP.MODE), snapshot.get(DP.PROGRAM)
    if (
        not is_enum_value(mode, ZeoMode)
        or not is_enum_value(program, ZeoProgram)
        or mode == ZeoMode.null
        or program == ZeoProgram.null
    ):
        raise ValueError("无法确认洗衣机当前的程序和模式。")

    command = {DP.START: 1, DP.MODE: mode, DP.PROGRAM: program}
    for dp in datapoints:
        if (option_type := OPTION_TYPES.get(dp)) is not None:
            value = snapshot.get(dp)
            if not is_enum_value(value, option_type):
                raise ValueError("洗衣机回报了无法识别的洗护参数。")
            command[dp] = value
    return command
