"""The local proxy adds the user's identity, so it must refuse requests another site makes
through the user's browser (cross-site request forgery, WebSocket hijacking)."""

import asyncio

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer

from paillasse.proxy import make_proxy


def test_proxy_refuses_cross_site_requests():
    async def main():
        async def echo(req):
            return web.json_response({"user": req.headers.get("X-User"), "method": req.method})

        async def ws(req):
            w = web.WebSocketResponse()
            await w.prepare(req)
            await w.send_str(req.headers.get("X-User", ""))
            await w.close()
            return w

        back = web.Application()
        back.router.add_route("GET", "/ws", ws)
        back.router.add_route("*", "/{t:.*}", echo)
        async with TestServer(back) as bs:
            proxy = make_proxy(str(bs.make_url("")).rstrip("/"), "alice", "s", "X-User", 10)
            async with TestServer(proxy) as ps, aiohttp.ClientSession() as s:
                base = str(ps.make_url("")).rstrip("/")
                host = ps.make_url("").host + ":" + str(ps.port)
                same = {"Origin": f"http://{host}", "Sec-Fetch-Site": "same-origin"}

                async def status(method, path, headers):
                    async with s.request(method, base + path, headers=headers) as r:
                        return r.status, (await r.json()) if r.status == 200 else await r.text()

                # same-origin and header-less (scripts, tests) requests go through with the identity
                assert await status("POST", "/api/x", same) == (200, {"user": "alice", "method": "POST"})
                assert (await status("GET", "/", {}))[0] == 200
                # a navigation from another site is fine (a link), a POST or a WebSocket is not
                assert (await status("GET", "/", {"Sec-Fetch-Site": "cross-site"}))[0] == 200
                for h in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"},
                          {"Origin": f"http://{host}.evil.example"}):
                    code, text = await status("POST", "/api/workspaces/upload", h)
                    assert code == 403 and "Refused" in text, h
                async with s.ws_connect(base + "/ws", headers=same) as w:
                    assert (await w.receive_str()) == "alice"
                for h in ({"Origin": "https://evil.example"}, {}):
                    try:
                        async with s.ws_connect(base + "/ws", headers=h):
                            raise AssertionError(f"WebSocket opened with {h}")
                    except aiohttp.WSServerHandshakeError as e:
                        assert e.status == 403

    asyncio.run(main())
