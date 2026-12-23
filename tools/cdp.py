#!/usr/bin/env python3
"""Drive a headless Microsoft Edge (or Chrome) over the DevTools protocol.

Used to take real captures of the projects for the atlas: open a page,
press keys, move the mouse, wait, save a screenshot. Standard library only.

    from cdp import Browser
    with Browser(width=1600, height=900) as b:
        b.goto("https://example.org/")
        b.wait(2)
        b.press("Enter")
        b.shot("out.png")
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]

# key name → (key, code, windowsVirtualKeyCode, text)
KEYS = {
    "Enter": ("Enter", "Enter", 13, "\r"), "Escape": ("Escape", "Escape", 27, ""),
    "Space": (" ", "Space", 32, " "), "Tab": ("Tab", "Tab", 9, ""),
    "Backspace": ("Backspace", "Backspace", 8, ""),
    "ArrowLeft": ("ArrowLeft", "ArrowLeft", 37, ""), "ArrowUp": ("ArrowUp", "ArrowUp", 38, ""),
    "ArrowRight": ("ArrowRight", "ArrowRight", 39, ""), "ArrowDown": ("ArrowDown", "ArrowDown", 40, ""),
    "Shift": ("Shift", "ShiftLeft", 16, ""), "Control": ("Control", "ControlLeft", 17, ""), "Alt": ("Alt", "AltLeft", 18, ""),
}
for _c in "abcdefghijklmnopqrstuvwxyz":
    KEYS[_c] = (_c, "Key" + _c.upper(), ord(_c.upper()), _c)
for _d in "0123456789":
    KEYS[_d] = (_d, "Digit" + _d, ord(_d), _d)
for _i in range(1, 13):
    KEYS[f"F{_i}"] = (f"F{_i}", f"F{_i}", 111 + _i, "")


class _Socket:
    """The smallest WebSocket client that can talk to DevTools."""

    def __init__(self, url: str):
        assert url.startswith("ws://"), url
        hostport, path = url[5:].split("/", 1)
        host, port = hostport.split(":")
        self.s = socket.create_connection((host, int(port)), timeout=60)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.s.recv(4096)
            if not chunk:
                raise ConnectionError("DevTools closed the connection during the handshake")
            buf += chunk
        head, rest = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise ConnectionError(head.decode("latin1"))
        self.buf = bytearray(rest)

    def send(self, text: str) -> None:
        data = text.encode("utf-8")
        n = len(data)
        head = bytearray([0x81])
        if n < 126:
            head.append(0x80 | n)
        elif n < 65536:
            head.append(0x80 | 126); head += struct.pack(">H", n)
        else:
            head.append(0x80 | 127); head += struct.pack(">Q", n)
        mask = os.urandom(4)
        self.s.sendall(bytes(head) + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(data)))

    def _read(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.s.recv(1 << 18)
            if not chunk:
                raise ConnectionError("DevTools closed the connection")
            self.buf += chunk
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    def recv(self) -> str:
        parts = []
        while True:
            b1, b2 = self._read(2)
            fin, op, n = b1 & 0x80, b1 & 0x0F, b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b2 & 0x80 else None
            payload = self._read(n)
            if mask:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if op == 8:
                raise ConnectionError("DevTools closed the connection")
            if op in (9, 10):          # ping / pong
                continue
            parts.append(payload)
            if fin:
                return b"".join(parts).decode("utf-8", "replace")

    def close(self) -> None:
        try:
            self.s.close()
        except OSError:
            pass


class Browser:
    def __init__(self, width=1600, height=900, scale=1.0, port=0, exe=None, profile=None, mute=True):
        self.width, self.height, self.scale = width, height, scale
        self.exe = exe or next((p for p in EDGE_CANDIDATES if Path(p).exists()), None)
        if not self.exe:
            raise RuntimeError("No Edge or Chrome found; pass exe=...")
        self.port = port or self._free_port()
        self._own_profile = profile is None
        self.profile = profile or tempfile.mkdtemp(prefix="atlas-cdp-")
        args = [self.exe, "--headless=new", f"--remote-debugging-port={self.port}", f"--user-data-dir={self.profile}",
                f"--window-size={width},{height}", "--no-first-run", "--disable-extensions", "--hide-scrollbars",
                "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling",
                "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank"]
        if mute:
            args.insert(-1, "--mute-audio")
        self.proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.ws = None
        self._id = 0
        self.events = []
        self.console = []
        self._connect()

    @staticmethod
    def _free_port() -> int:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def _connect(self) -> None:
        deadline = time.time() + 30
        last = None
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/json/list", timeout=2) as r:
                    pages = [t for t in json.load(r) if t.get("type") == "page"]
                if pages:
                    self.ws = _Socket(pages[0]["webSocketDebuggerUrl"])
                    break
            except Exception as err:        # not up yet
                last = err
            time.sleep(0.25)
        if not self.ws:
            self.close()
            raise RuntimeError(f"Could not reach DevTools on port {self.port}: {last}")
        self.call("Page.enable")
        self.call("Runtime.enable")
        self.call("Emulation.setDeviceMetricsOverride", width=self.width, height=self.height, deviceScaleFactor=self.scale, mobile=False)

    # ── protocol ──
    def call(self, method: str, **params):
        self._id += 1
        mid = self._id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error'].get('message')}")
                return msg.get("result", {})
            self._event(msg)

    def _event(self, msg) -> None:
        m = msg.get("method")
        if m == "Runtime.consoleAPICalled":
            p = msg["params"]
            self.console.append(p.get("type", "log") + ": " + " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", [])))
        elif m == "Runtime.exceptionThrown":
            d = msg["params"].get("exceptionDetails", {})
            self.console.append("exception: " + str(d.get("exception", {}).get("description") or d.get("text")))
        elif m:
            self.events.append(m)

    # ── actions ──
    def goto(self, url: str, settle=1.5) -> None:
        self.events.clear()
        self.call("Page.navigate", url=url)
        deadline = time.time() + 45
        while time.time() < deadline and "Page.loadEventFired" not in self.events:
            self.wait(0.2)
        self.wait(settle)

    def wait(self, seconds: float) -> None:
        """Wait in real time while still draining protocol events."""
        end = time.time() + seconds
        while True:
            left = end - time.time()
            if left <= 0:
                return
            self.ws.s.settimeout(min(left, 0.2))
            try:
                self._event(json.loads(self.ws.recv()))
            except (socket.timeout, TimeoutError):
                pass
            finally:
                self.ws.s.settimeout(60)

    def js(self, expression: str):
        r = self.call("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True, userGesture=True)
        if "exceptionDetails" in r:
            raise RuntimeError(str(r["exceptionDetails"].get("exception", {}).get("description") or r["exceptionDetails"].get("text")))
        return r.get("result", {}).get("value")

    def _key(self, kind: str, name: str) -> None:
        key, code, vk, text = KEYS.get(name, (name, name, 0, name if len(name) == 1 else ""))
        params = dict(type=kind, key=key, code=code, windowsVirtualKeyCode=vk, nativeVirtualKeyCode=vk)
        if kind == "keyDown" and text:
            params["text"] = text
        self.call("Input.dispatchKeyEvent", **params)

    def down(self, name: str) -> None:
        self._key("keyDown", name)

    def up(self, name: str) -> None:
        self._key("keyUp", name)

    def press(self, name: str, hold=0.06) -> None:
        self.down(name); self.wait(hold); self.up(name)

    def type(self, text: str, delay=0.03) -> None:
        for ch in text:
            self.call("Input.insertText", text=ch)
            self.wait(delay)

    def move(self, x: float, y: float) -> None:
        self.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y, button="none")

    def mouse_down(self, x: float, y: float, button="left") -> None:
        self.call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button=button, buttons=1, clickCount=1)

    def mouse_up(self, x: float, y: float, button="left") -> None:
        self.call("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button=button, buttons=0, clickCount=1)

    def click(self, x: float, y: float, hold=0.05) -> None:
        self.move(x, y); self.mouse_down(x, y); self.wait(hold); self.mouse_up(x, y)

    def wheel(self, x: float, y: float, dy: float) -> None:
        self.call("Input.dispatchMouseEvent", type="mouseWheel", x=x, y=y, deltaX=0, deltaY=dy)

    def resize(self, width: int, height: int, scale=None) -> None:
        self.width, self.height = width, height
        if scale:
            self.scale = scale
        self.call("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=self.scale, mobile=False)

    def shot(self, path, fmt="png", quality=90) -> str:
        params = dict(format=fmt, captureBeyondViewport=False)
        if fmt != "png":
            params["quality"] = quality
        data = self.call("Page.captureScreenshot", **params)["data"]
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(base64.b64decode(data))
        return str(p)

    def close(self) -> None:
        try:
            if self.ws:
                try:
                    self.ws.send(json.dumps({"id": 10 ** 9, "method": "Browser.close", "params": {}}))
                except Exception:
                    pass
                self.ws.close()
        finally:
            try:
                self.proc.wait(timeout=8)
            except Exception:
                self.proc.kill()
            if self._own_profile:
                shutil.rmtree(self.profile, ignore_errors=True)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
