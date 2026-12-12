"""Query existing highlights and accept signed public OSS objects from that response."""

from dataclasses import dataclass, field
from datetime import datetime, timezone
import ipaddress
import json
import re
import socket
from urllib.parse import parse_qsl, unquote, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

import aiohttp
from pypetkitapi.client import PrepReq
from pypetkitapi.const import ERR_KEY, PetkitDomain, RES_KEY
from yarl import URL

CHINA_GATEWAY = PetkitDomain.CHINA_SRV.value.rstrip("/")
BEIJING = ZoneInfo("Asia/Shanghai")
MAX_METADATA = 128 * 1024
MAX_VIDEO = 64 * 1024 * 1024
# Public regional China endpoints in Alibaba's OSS regions-and-endpoints table.
OSS_REGIONS = frozenset({
    "cn-hangzhou", "cn-shanghai", "cn-wuhan-lr", "cn-qingdao",
    "cn-beijing", "cn-zhangjiakou", "cn-huhehaote", "cn-wulanchabu", "cn-shenzhen",
    "cn-heyuan", "cn-guangzhou", "cn-chengdu", "cn-zhongwei", "cn-hongkong",
})
OSS_HOST = re.compile(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.oss-([a-z0-9-]+)\.aliyuncs\.com")
ACCESS_KEY = re.compile(r"[A-Za-z0-9]{8,128}")
HEX_SIGNATURE = re.compile(r"[0-9a-f]{64}")
V1_SIGNATURE = re.compile(r"[A-Za-z0-9+/]{27}=")
V1_REQUIRED = {"OSSAccessKeyId", "Signature", "Expires"}
V4_REQUIRED = {"x-oss-signature-version", "x-oss-credential", "x-oss-date", "x-oss-expires", "x-oss-signature"}
PRIORITY = {"unavailable": 0, "expired": 1, "unsupported": 2, "ready": 3}


class ReadError(Exception):
    """A bounded upstream request did not return usable data."""


@dataclass(frozen=True)
class Highlight:
    """Public status and private, short-lived verified URL."""

    day: str
    status: str
    start: int
    url: str | None = field(default=None, repr=False)


def device_number(value):
    """Normalize a Petkit numeric identifier without accepting coercions."""
    if type(value) is int and 0 < value < 10**18:
        return str(value)
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,17}", value):
        return value
    return None


def _signing_expiry(params, region, now):
    keys = params.keys()
    if V1_REQUIRED <= keys <= V1_REQUIRED | {"security-token"}:
        if (ACCESS_KEY.fullmatch(params["OSSAccessKeyId"]) and V1_SIGNATURE.fullmatch(params["Signature"])
                and re.fullmatch(r"[0-9]{10}", params["Expires"])):
            return int(params["Expires"])
        return None
    if not V4_REQUIRED <= keys <= V4_REQUIRED | {"x-oss-security-token", "x-oss-additional-headers"}:
        return None
    if (params["x-oss-signature-version"] != "OSS4-HMAC-SHA256"
            or not HEX_SIGNATURE.fullmatch(params["x-oss-signature"])
            or params.get("x-oss-additional-headers", "host") != "host"
            or not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z", params["x-oss-date"])
            or not re.fullmatch(r"[1-9][0-9]{0,5}", params["x-oss-expires"])):
        return None
    credential = params["x-oss-credential"].split("/")
    if len(credential) != 5 or not ACCESS_KEY.fullmatch(credential[0]) or credential[1:] != [
        params["x-oss-date"][:8], region, "oss", "aliyun_v4_request",
    ]:
        return None
    seconds = int(params["x-oss-expires"])
    if seconds > (43200 if "x-oss-security-token" in params else 604800):
        return None
    try:
        signed_at = datetime.strptime(params["x-oss-date"], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None
    return signed_at + seconds if signed_at <= now + 900 else None


def signed_mp4(raw, now):
    """Keep the delegated object and signature exactly as supplied, using HTTPS."""
    if not isinstance(raw, str) or not raw.isascii() or not 1 <= len(raw) <= 8192:
        return None, False
    if any(ord(char) <= 32 or ord(char) == 127 for char in raw) or "#" in raw or "\\" in raw:
        return None, False
    try:
        parsed = urlsplit(raw)
        host = parsed.hostname or ""
        server = OSS_HOST.fullmatch(host)
        default_port = {"http": 80, "https": 443}.get(parsed.scheme)
        if (server is None or server[1] not in OSS_REGIONS or default_port is None
                or parsed.port not in (None, default_port) or parsed.username or parsed.password
                or parsed.netloc not in (host, f"{host}:{default_port}")):
            return None, False
        path = unquote(parsed.path, errors="strict")
        if (not path.startswith("/") or not path.lower().endswith(".mp4") or "\\" in path
                or any(ord(char) <= 32 or ord(char) == 127 for char in path)
                or any(segment in ("", ".", "..") for segment in path[1:].split("/"))):
            return None, False
        if re.search(r"%(?![0-9a-fA-F]{2})", parsed.path + parsed.query):
            return None, False
        pairs = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True, errors="strict", max_num_fields=16)
        params = dict(pairs)
        if len(pairs) != len(params) or any(not v or not v.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in v) for v in params.values()):
            return None, False
        expiry = _signing_expiry(params, server[1], now)
    except (ValueError, UnicodeError):
        return None, False
    if expiry is None:
        return None, False
    if expiry <= now:
        return None, True
    return urlunsplit(("https", host, parsed.path, parsed.query, "")), False


def available_days(payload, device_id, owner_id, now):
    """Reduce a scoped vendor response to one entry per Beijing calendar day."""
    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise ReadError
    days = {}
    for row in payload["items"]:
        if not isinstance(row, dict) or device_number(row.get("deviceId")) != device_id:
            continue
        if "userId" in row and device_number(row["userId"]) != owner_id:
            continue
        start = row.get("startTime")
        if type(start) is not int or not 946684800 <= start <= now:
            continue
        day = datetime.fromtimestamp(start, BEIJING).date().isoformat()
        expiry = row.get("expired")
        raw = row.get("videoUrl")
        url = None
        if type(expiry) is int and 0 < expiry <= now:
            status = "expired"
        elif not isinstance(raw, str) or not raw.strip() or row.get("disabled") == 1:
            status = "unavailable"
        elif type(row.get("disabled")) is not int or row["disabled"] != 0 or type(expiry) is not int or expiry <= 0:
            status = "unsupported"
        else:
            url, elapsed = signed_mp4(raw, now)
            status = "ready" if url else "expired" if elapsed else "unsupported"
        current = days.get(day)
        if current is None or (PRIORITY[status], start) > (PRIORITY[current.status], current.start):
            days[day] = Highlight(day, status, start, url)
    return days


def _public_socket(addr_info):
    """Reject non-public addresses at the actual connect step, without resolving twice."""
    family, kind, protocol, _, address = addr_info
    ip = ipaddress.ip_address(address[0])
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.sixtofour or ip.teredo:
            raise OSError("IPv6 transition addresses are unsupported")
        ip = ip.ipv4_mapped or ip
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        raise OSError("Destination is not a public IP address")
    return socket.socket(family=family, type=kind, proto=protocol)


def _private_http(timeout, *, decompress=False):
    http = aiohttp.ClientSession(
        trust_env=False,
        cookie_jar=aiohttp.DummyCookieJar(),
        connector=aiohttp.TCPConnector(socket_factory=_public_socket, force_close=True),
        timeout=aiohttp.ClientTimeout(total=timeout),
        auto_decompress=decompress,
    )
    # The supported aiohttp version can retry an idempotent request on disconnect.
    http._retry_connection = False
    return http


async def _read_limited(content, limit):
    result = bytearray()
    async for chunk in content.iter_chunked(64 * 1024):
        if len(result) + len(chunk) > limit:
            raise ReadError
        result.extend(chunk)
    return result


async def query(device_id, owner_id, session_id):
    """Run the scoped D4SH read through new transport without touching the live SDK session."""
    async with _private_http(8, decompress=True) as http:
        headers = await PrepReq(CHINA_GATEWAY, http, "Asia/Shanghai")._generate_header()
        headers.update({"F-Session": session_id, "X-Session": session_id})
        data = {"deviceId": device_id, "userId": owner_id, "more": "1"}
        async with http.post(f"{CHINA_GATEWAY}/d4sh/getHighlight", headers=headers, data=data, allow_redirects=False) as response:
            if response.status != 200 or response.content_type != "application/json":
                raise ReadError
            body = json.loads(await _read_limited(response.content, MAX_METADATA))
        if not isinstance(body, dict) or ERR_KEY in body or RES_KEY not in body:
            raise ReadError
        return body[RES_KEY]


async def download(url):
    """Read an authorized object without forwarding the manufacturer's session."""
    async with _private_http(24) as http:
        async with http.get(URL(url, encoded=True), allow_redirects=False, headers={"Accept-Encoding": "identity"}) as response:
            size = response.content_length
            if (response.status != 200 or not size or size > MAX_VIDEO
                    or response.content_type not in ("video/mp4", "application/octet-stream")
                    or response.headers.get("Content-Encoding", "identity").lower() != "identity"):
                raise ReadError
            parts = []
            received = 0
            async for chunk in response.content.iter_chunked(64 * 1024):
                received += len(chunk)
                if received > size:
                    raise ReadError
                parts.append(chunk)
            if received != size:
                raise ReadError
            return parts
