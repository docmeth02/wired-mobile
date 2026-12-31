"""What the tests with phones need: the relay, the bouncer and phones as programs of their own."""

import contextlib
import glob
import json
import os
import socket
import subprocess
import tempfile
import threading
import time

TIMEOUT = 25


def free_port():
    with socket.create_server(("127.0.0.1", 0)) as listener:
        return listener.getsockname()[1]


def wait_until(condition, what, timeout=TIMEOUT):
    deadline = time.monotonic() + timeout
    while not (found := condition()):
        if time.monotonic() > deadline:
            raise AssertionError("waited too long for %s" % what)
        time.sleep(0.05)
    return found


class Program:
    """Runs until it is closed. Everything that it writes is kept."""

    def __init__(self, arguments, parse=lambda line: line.rstrip("\n"), **environment):
        self.parse = parse
        self.process = subprocess.Popen(arguments, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT if environment.pop("mixed", False) else None,
                                        text=True, env={**os.environ, **environment})
        self.lines = []
        self.news = threading.Condition()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        for line in self.process.stdout:
            with self.news:
                self.lines.append(self.parse(line))
                self.news.notify_all()

    def find(self, match, what, after=0, timeout=TIMEOUT):
        """The first line that fits, and where the next one begins."""
        deadline = time.monotonic() + timeout
        with self.news:
            while True:
                for index in range(after, len(self.lines)):
                    if match(self.lines[index]):
                        return self.lines[index], index + 1
                after = max(after, len(self.lines))
                if not self.news.wait(deadline - time.monotonic()):
                    raise AssertionError("%s has not come after\n%s" % (what, "\n".join(str(line)[:300] for line in self.lines[-15:])))

    def write(self, line):
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(TIMEOUT)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.reader.join(TIMEOUT)
        self.process.stdin.close()
        self.process.stdout.close()
        return self.process.returncode


class Relay(Program):
    """The relay as it runs at Cloudflare."""

    def __init__(self):
        self.home = tempfile.TemporaryDirectory()
        # Somebody else can take a free port before the relay does.
        for _ in range(3):
            self.port = free_port()
            super().__init__(["node", "/phone/node_modules/wrangler/bin/wrangler.js", "dev", "--cwd", "/relay", "--port", str(self.port), "--ip", "127.0.0.1", "--local",
                              "--inspector-port", str(free_port()), "--persist-to", self.home.name, "--show-interactive-dev-session=false"],
                             HOME=self.home.name, WRANGLER_SEND_METRICS="false", CI="1", mixed=True)
            line, _ = self.find(lambda line: "Ready on" in line or "Address already in use" in line, "the relay", timeout=60)
            if "Ready on" in line:
                return
            self.close()
        raise AssertionError("The relay has found no free port.")


class Proxy:
    """Stands between somebody and the relay, and can cut the connections or let nothing through any more."""

    def __init__(self, port):
        self.target = port
        self.is_frozen = self.is_blocked = False
        self.refused = 0
        # Of a network that is gone: nobody hears that they have ended, and nothing comes through.
        self.lost = set()
        self.sockets = []
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.address = "ws://127.0.0.1:%d/" % self.listener.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                near, _ = self.listener.accept()
            except OSError:
                return
            if self.is_blocked:
                near.close()
                self.refused += 1
                continue
            far = socket.create_connection(("127.0.0.1", self.target))
            self.sockets += [near, far]
            for pair in ((near, far), (far, near)):
                threading.Thread(target=self._forward, args=pair, daemon=True).start()

    def _forward(self, source, target):
        try:
            while data := source.recv(65536):
                if not self.is_frozen and source not in self.lost:
                    target.sendall(data)
        except OSError:
            pass        # it was cut
        self._end(source, target)

    @staticmethod
    def _end(*sockets):
        for one in sockets:
            try:
                one.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass    # it has ended already

    def cut(self):
        self._end(*self.sockets)
        self.sockets = []

    def close(self):
        self.listener.close()
        self.cut()


class Bouncer:
    """The program with volumes of its own, which stay when it starts again."""

    def __init__(self, relay, disk=None, **environment):
        self.folder = tempfile.TemporaryDirectory(dir=disk)
        self.environment = {"XDG_CONFIG_HOME": self.path("data"), "HOME": self.path("data"), "WIRED_MOBILE_DATA": self.path("data"), "WIRED_MOBILE_KEY": self.path("key"),
                            "WIRED_MOBILE_RUN": self.path("run"), "WIRED_MOBILE_RELAY": relay, "WIRED_MOBILE_STUN": "stun:127.0.0.1:9", "WIRED_MOBILE_WAYS": "relay,webrtc",
                            "WIRED_MOBILE_PUSH_HOSTS": "localhost",
                            **environment}
        for name in ("data", "key", "run"):
            os.mkdir(self.path(name), 0o700)
        self.logs = []
        self.start()

    def path(self, *names):
        return os.path.join(self.folder.name, *names)

    def start(self):
        self.program = Program(["mobile-access"], mixed=True, **self.environment)
        self.logs.append(self.program.lines)
        self.program.find(lambda line: "has started" in line, "the start")

    def stop(self):
        return self.program.close()

    def kill(self):
        self.program.process.kill()
        self.program.close()

    def restart(self):
        code = self.stop()
        self.start()
        return code

    def set_clock(self, change):
        """For the next start, such as "+2d", or the right time without one."""
        library, = glob.glob("/usr/lib/*/faketime/libfaketimeMT.so.1")
        clock = {"LD_PRELOAD": library, "FAKETIME": change, "FAKETIME_DONT_FAKE_MONOTONIC": "1"} if change else {}
        self.environment = {name: value for name, value in self.environment.items() if name not in ("LD_PRELOAD", "FAKETIME", "FAKETIME_DONT_FAKE_MONOTONIC")} | clock

    def run(self, *arguments):
        return subprocess.run(["mobile-access", *arguments], env={**os.environ, **self.environment}, capture_output=True, text=True, timeout=TIMEOUT)

    def code(self):
        return next(line for line in self.run("pair").stdout.splitlines() if "#1~" in line)

    @property
    def log(self):
        return "\n".join(line for lines in self.logs for line in lines)

    def memory(self):
        """In MB."""
        with open("/proc/%d/status" % self.program.process.pid) as status:
            return next(int(line.split()[1]) // 1024 for line in status if line.startswith("VmRSS"))

    def direct_connections(self):
        """How many sockets it has for phones that came in by WebRTC."""
        folder = "/proc/%d/fd" % self.program.process.pid
        own = set()
        for name in os.listdir(folder):
            # It may have been closed since.
            with contextlib.suppress(FileNotFoundError):
                own.add(os.readlink(os.path.join(folder, name)))
        with open("/proc/net/udp") as four, open("/proc/net/udp6") as six:
            return sum("socket:[%s]" % line.split()[9] in own for line in [*four, *six] if ":" in line.split()[0])

    def close(self):
        self.stop()
        self.folder.cleanup()


class Client:
    """The example of a client with Mobile Access in it. Its bookmarks and everything else stay when it starts again."""

    def __init__(self, relay):
        self.folder = tempfile.TemporaryDirectory()
        self.relay = relay
        self.start()

    def start(self):
        self.program = Program(["example", self.folder.name, self.relay], json.loads, XDG_CONFIG_HOME=self.folder.name, HOME=self.folder.name)
        _, self.next = self.program.find(lambda line: "opened" in line, "the relay")

    def stop(self):
        """As when the user ends it."""
        self.program.process.stdin.close()
        self.program.process.wait(TIMEOUT)
        return self.program.close()

    def kill(self):
        self.program.process.kill()
        self.program.close()

    def order(self, *words):
        """Does something as its user, and returns the answer."""
        self.program.write(" ".join(words))
        line, self.next = self.program.find(lambda line: "done" in line or "failed" in line, "an answer", self.next)
        if "failed" in line:
            raise RuntimeError(line["failed"])
        return line["done"]

    def wake(self, timeout):
        """As after sleep. Returns when the relay has taken it once more."""
        start = self.next
        self.order("wake")
        _, opened = self.program.find(lambda line: "opened" in line, "the relay", start, timeout)
        self.next = max(self.next, opened)

    def code(self):
        return self.order("pair")

    def close(self):
        if self.program.process.poll() is None:
            self.stop()
        self.folder.cleanup()


class Refused(Exception):
    """The error of an answer."""

    def __init__(self, error):
        super().__init__(str(error))
        self.code, self.error = error.get("code"), error


class Phone(Program):
    """The connection of the app in Node, and what it has learned."""

    def __init__(self, app="/app"):
        super().__init__(["node", "/phone/phone.mjs"], json.loads, APP=app)
        self.count = 0
        self.next = 0
        self.bouncer = None

    def begin(self, task, **content):
        self.count += 1
        self.write(json.dumps({"number": self.count, "task": task, **content}))
        return self.count

    def end(self, number, timeout=TIMEOUT):
        line, _ = self.find(lambda line: line.get("number") == number, "an answer", timeout=timeout)
        if "error" in line:
            raise Refused(line["error"])
        return line["answer"]

    def do(self, task, **content):
        return self.end(self.begin(task, **content))

    def ask(self, task, timeout=TIMEOUT, **body):
        return self.end(self.begin("ask", body={"do": task, **body}), timeout)

    def pair(self, bouncer, name="Phone", relay=None):
        self.bouncer = self.do("pair", link=bouncer.code(), name=name)
        self.bouncer.update(self.do("call", kind="ways"))
        if relay:
            self.bouncer["relay"] = relay
        return self

    def connect(self, only=("detour",), have=None):
        self.do("connect", bouncer=self.bouncer, only=only, have=have or {})
        return self.snapshot()

    def snapshot(self):
        return self.wait(lambda line: "snapshot" in line, "a snapshot")["snapshot"]

    def wait(self, match, what, timeout=TIMEOUT):
        """The next line that fits, after the last one that this has returned."""
        line, self.next = self.find(match, what, self.next, timeout)
        return line

    def event(self, name, match=lambda body: True, timeout=TIMEOUT):
        return self.wait(lambda line: line.get("event", {}).get("event") == name and match(line["event"]), "the event %s" % name, timeout)["event"]

    def said(self, text):
        event = self.event("said", lambda event: any(entry["text"] == text for entry in event["entries"]))
        return next(entry for entry in event["entries"] if entry["text"] == text)

    def message(self, text, timeout=TIMEOUT):
        return self.event("message", lambda event: event["message"]["text"] == text, timeout)["message"]

    def line(self, text):
        """What was said in a private chat, or the kind of what has happened there."""
        return self.event("chatLine", lambda event: text in (event["line"]["text"], event["line"]["kind"]))["line"]

    @property
    def events(self):
        return [line["event"] for line in self.lines if "event" in line]

    @property
    def texts(self):
        """Of all lines that were said, in order."""
        return [entry["text"] for event in self.events if event["event"] == "said" for entry in event["entries"]]

    @property
    def user(self):
        """The number that others on the server have to write to."""
        return next(event["server"]["user"] for event in self.events if event["event"] == "server" and event["server"].get("user")).rsplit("-", 1)[1]

    def add(self, server, login="other", password="secret", **more):
        """Adds a server and waits until it is connected."""
        identifier = self.ask("addServer", address="127.0.0.1:%d" % server.port, login=login, password=password, **more)["server"]
        self.connected(identifier)
        return identifier

    def again(self, server):
        """After a new start of the bouncer: the server, as soon as it is connected."""
        known = next(one for one in self.wait(lambda line: "snapshot" in line, "a snapshot", 60)["snapshot"]["servers"] if one["id"] == server)
        return known if known["state"]["kind"] == "connected" else self.connected(server)

    def connected(self, server):
        event = self.event("server", lambda event: event["server"]["id"] == server and event["server"]["state"]["kind"] == "connected")
        return event["server"]
