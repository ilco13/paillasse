"""Local proxy standing in for the company portal (REQ-MOCK-INFRA-001..004).

- adds the identity header (the user picked at start-up), plus a per-launch secret so the
  app accepts the identity only from the proxy;
- enforces the portal security policy: WebAssembly allowed, no eval / new Function;
- serves HTTPS and WSS with the local certificate (plain http on localhost as a fallback);
- applies the same upload size limit as the portal.
"""

from __future__ import annotations

import ssl
from urllib.parse import urlsplit

import aiohttp
from aiohttp import web

CSP = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' wss: ws:; worker-src 'self' blob:; "
       "object-src 'none'; base-uri 'self'; frame-ancestors 'none'")

HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
       "transfer-encoding", "upgrade", "host", "content-length"}


def cross_site(req: web.Request) -> str | None:
    """Why a request must not get the user's identity, or None. The proxy adds the identity to
    every request, so a page from another site must not be able to send one through the user's
    browser (cross-site request forgery, and WebSocket hijacking: browsers do not apply the
    same-origin policy to WebSockets). Browsers send Origin on cross-site POSTs and on every
    WebSocket opening, and Sec-Fetch-Site on all requests."""
    origin = req.headers.get("Origin")
    ws = req.headers.get("Upgrade", "").lower() == "websocket"
    if origin is not None:
        if origin == "null" or urlsplit(origin).netloc.lower() != req.host.lower():
            return f"cross-origin request from {origin}"
    elif ws and req.headers.get("Sec-WebSocket-Key"):
        return "a WebSocket opening without Origin"
    site = req.headers.get("Sec-Fetch-Site")
    if site is not None and site not in ("same-origin", "none") and (ws or req.method not in ("GET", "HEAD", "OPTIONS")):
        return f"a {site} request"
    return None


def make_proxy(backend: str, user: str, secret: str, identity_header: str, upload_limit_mb: int) -> web.Application:
    app = web.Application(client_max_size=upload_limit_mb * 1024 * 1024)
    session: dict = {}

    async def on_startup(_app):
        # Idle backend connections are dropped well before the backend closes them itself
        # (cli.py: timeout_keep_alive), so a pooled connection is never reused as it closes.
        session["s"] = aiohttp.ClientSession(connector=aiohttp.TCPConnector(keepalive_timeout=2),
                                             auto_decompress=False, timeout=aiohttp.ClientTimeout(total=None))

    async def on_cleanup(_app):
        await session["s"].close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)

    def fwd_headers(req: web.Request) -> dict:
        h = {k: v for k, v in req.headers.items() if k.lower() not in HOP and k.lower() != identity_header.lower()
             and k.lower() != "x-paillasse-proxy"}
        h[identity_header] = user
        h["X-Paillasse-Proxy"] = secret
        return h

    async def handler(req: web.Request):
        why = cross_site(req)
        if why:
            return web.Response(status=403, text=f"Refused: {why}", headers={"Content-Security-Policy": CSP})
        if req.headers.get("Upgrade", "").lower() == "websocket":
            return await ws_handler(req)
        url = backend + req.rel_url.path_qs
        body = await req.read()
        try:
            try:
                return await forward(req, url, body)
            except aiohttp.ServerDisconnectedError:
                if req.method not in ("GET", "HEAD"):
                    raise
                return await forward(req, url, body)  # a stale pooled connection: safe to resend a read
        except aiohttp.ClientConnectorError:
            return web.Response(status=503, text="Paillasse is starting or stopped: retry in a moment",
                                headers={"Content-Security-Policy": CSP, "Retry-After": "2"})

    async def forward(req: web.Request, url: str, body: bytes):
        async with session["s"].request(req.method, url, headers=fwd_headers(req), data=body, allow_redirects=False) as r:
            resp = web.StreamResponse(status=r.status)
            for k, v in r.headers.items():
                if k.lower() not in HOP:
                    resp.headers[k] = v
            resp.headers["Content-Security-Policy"] = CSP
            resp.headers["X-Content-Type-Options"] = "nosniff"
            resp.headers["Referrer-Policy"] = "same-origin"
            try:
                await resp.prepare(req)
                async for chunk in r.content.iter_chunked(1 << 16):
                    await resp.write(chunk)
                await resp.write_eof()
            except (aiohttp.ClientConnectionResetError, ConnectionResetError, aiohttp.ClientPayloadError):
                pass  # the browser went away (closed tab, reload) or the backend stopped mid-response
            return resp

    async def ws_handler(req: web.Request):
        ws_client = web.WebSocketResponse(max_msg_size=upload_limit_mb * 1024 * 1024)
        await ws_client.prepare(req)
        url = backend.replace("http", "ws", 1) + req.rel_url.path_qs
        h = fwd_headers(req)
        h = {k: v for k, v in h.items() if not k.lower().startswith("sec-websocket")}
        try:
            async with session["s"].ws_connect(url, headers=h, max_msg_size=upload_limit_mb * 1024 * 1024) as ws_back:
                async def up():
                    async for m in ws_client:
                        if m.type == aiohttp.WSMsgType.TEXT:
                            await ws_back.send_str(m.data)
                        elif m.type == aiohttp.WSMsgType.BINARY:
                            await ws_back.send_bytes(m.data)
                    await ws_back.close()

                async def down():
                    async for m in ws_back:
                        if m.type == aiohttp.WSMsgType.TEXT:
                            await ws_client.send_str(m.data)
                        elif m.type == aiohttp.WSMsgType.BINARY:
                            await ws_client.send_bytes(m.data)
                    await ws_client.close()

                import asyncio
                await asyncio.gather(up(), down(), return_exceptions=True)
        except aiohttp.ClientError:
            await ws_client.close(code=1011, message=b"backend unavailable")
        return ws_client

    app.router.add_route("*", "/{tail:.*}", handler)
    return app


def ssl_context(crt, key) -> ssl.SSLContext:
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ctx.load_cert_chain(str(crt), str(key))
    return ctx
