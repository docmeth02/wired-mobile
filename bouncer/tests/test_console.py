"""The program in the container against servers of its own, with the helpers of the server's tests for everybody else."""

import base64
import json
import os
import queue
import re
import signal
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from unittest import mock

import client
import harness
from test_boards import ADMIN, grants
from test_pictures import PICTURES, PNG, PicturesTestCase, fixture

TIMEOUT = 25
OPERATOR = dict(ADMIN, kick_users=1, ban_users=1, set_topic=1)
BOSS = dict(harness.ALL_PRIVILEGES, password="secret")


def plain(value):
    """Swift writes a value without a name as "_0"."""
    if isinstance(value, dict):
        return plain(value["_0"]) if set(value) == {"_0"} else {key: plain(item) for key, item in value.items()}
    return [plain(item) for item in value] if isinstance(value, list) else value


class Console:
    """The program, and what it has written so far."""

    def __init__(self, port, nick, login="", password="", folder=None, options=()):
        self.folder = folder or tempfile.TemporaryDirectory()
        environment = {**os.environ, "WIRED_NICK": nick, "WIRED_LOGIN": login, "WIRED_PASSWORD": password, "XDG_CONFIG_HOME": self.folder.name,
                       "HOME": self.folder.name}
        self.process = subprocess.Popen(["console", *options, "127.0.0.1:%d" % port], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=environment)
        self.lines = queue.Queue()
        self.events = []
        self.next = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.process.stdout:
            self.lines.put(line)
        self.lines.put(None)

    def _take(self, deadline):
        try:
            line = self.lines.get(timeout=max(deadline - time.monotonic(), 0.01))
        except queue.Empty:
            line = None
        if line is None:
            raise AssertionError("nothing more came after\n%s" % "\n".join(map(str, self.events[-20:])))
        (kind, value), = json.loads(line).items()
        self.events.append((kind, plain(value)))

    def wait(self, kind, match=lambda value: True, timeout=TIMEOUT):
        """The next event of a kind that fits, after the last one that this has returned."""
        deadline = time.monotonic() + timeout
        while True:
            while self.next < len(self.events):
                name, value = self.events[self.next]
                self.next += 1
                if name == kind and match(value):
                    return value
            self._take(deadline)

    def state(self, name):
        return self.wait("state", lambda state: name in state)[name]

    def line(self, text):
        return next(line for line in self.wait("said", lambda lines: any(line["text"]["string"] == text for line in lines)) if line["text"]["string"] == text)

    def tell(self, order):
        self.process.stdin.write(order + "\n")
        self.process.stdin.flush()

    def order(self, order):
        """Does something and returns the answer, without skipping events."""
        count = sum(kind in ("done", "failed") for kind, _ in self.events)
        self.tell(order)
        deadline = time.monotonic() + TIMEOUT
        while True:
            answers = [event for event in self.events if event[0] in ("done", "failed")]
            if len(answers) > count:
                kind, value = answers[count]
                if kind == "failed":
                    raise RuntimeError(value)
                return value
            self._take(deadline)

    def quiet(self, duration):
        """What comes within some time."""
        time.sleep(duration)
        first = len(self.events)
        while not self.lines.empty():
            self._take(time.monotonic() + 1)
        return self.events[first:]

    def said(self):
        return [line["text"]["string"] for kind, lines in self.events if kind == "said" for line in lines]

    def messages(self):
        return [(message["person"]["nick"], message["isOwn"], message["text"]["string"]) for kind, message in self.events if kind == "message"]

    def memory(self):
        with open("/proc/%d/status" % self.process.pid) as status:
            return next(int(line.split()[1]) // 1024 for line in status if line.startswith("VmRSS"))

    def processor_time(self):
        with open("/proc/%d/stat" % self.process.pid) as stat:
            return sum(map(int, stat.read().rsplit(")", 1)[1].split()[11:13])) / os.sysconf("SC_CLK_TCK")

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(TIMEOUT)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process.stdout.close()
        self.folder.cleanup()


class Proxy:
    """Stands between the program and a server, and can change what the server says or cut the connection."""

    def __init__(self, server):
        self.server = server
        self.change = lambda message: message       # returns None for what doesn't arrive
        self.orders = {}
        self.is_blocked = False
        self.pairs = []
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.port = self.listener.getsockname()[1]
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(harness.CERTIFICATE)
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                raw, _ = self.listener.accept()
            except OSError:
                return
            if self.is_blocked:
                raw.close()
                continue
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
            pair = (self.context.wrap_socket(raw, server_side=True),
                    context.wrap_socket(socket.create_connection(("127.0.0.1", self.server.port))))
            self.pairs.append(pair)
            for source, target, change in ((*pair, self._note), (*reversed(pair), lambda message: self.change(message))):
                threading.Thread(target=self._forward, args=(source, target, change), daemon=True).start()

    def _note(self, message):
        """Remembers which command has which tag."""
        if message.startswith("@"):
            tag, command = message.split(" ", 1)
            self.orders[tag[1:]] = command
        return message

    def order(self, message):
        """The command whose end this is."""
        return self.orders.get(message[4:].split("\x1c")[0], "") if message.startswith("211 ") else ""

    @staticmethod
    def _forward(source, target, change):
        rest = b""
        try:
            while data := source.recv(65536):
                *messages, rest = (rest + data).split(client.EOT)
                changed = [change(message.decode()) for message in messages]
                target.sendall(b"".join(message.encode() + client.EOT for message in changed if message is not None))
        except OSError:
            pass
        for connection in (source, target):
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def cut(self):
        for pair in self.pairs:
            for connection in pair:
                try:
                    connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                connection.close()
        self.pairs = []

    def close(self):
        self.listener.close()
        self.cut()


class ConsoleTestCase(PicturesTestCase):
    def proxy(self, server):
        proxy = Proxy(server)
        self.addCleanup(proxy.close)
        return proxy

    def console(self, server, nick="Bouncer", login="other", password="secret", is_there=True):
        console = Console(server.port, nick, login, password)
        self.addCleanup(console.close)
        if is_there:
            console.server = console.state("connected")
            console.wait("people")
        return console

    def start_all(self):
        """A server, a member with a client of the tests, and the program."""
        server = self.start_pictures(admin=OPERATOR)
        return server, self.pictures(server), self.console(server)


class ChatTest(ConsoleTestCase):
    def test_stored(self):
        """Who logs in gets what was said before, with its changes."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        first, second, third = self.say(member, "first", "secnd", "third")
        self.assertEqual(0, member.run("EDIT", second, "second").code)
        self.assertEqual(0, member.run("REACT", first, "🐧", 1).code)
        self.assertEqual(0, self.pictures(server, "admin").run("TOPIC", 1, "Penguins").code)
        self.say(member, "waves", command="ME")
        console = self.console(server)
        self.assertEqual(("Test Server", "1.2"), (console.server["name"], console.server["protocolVersion"]))
        self.assertEqual(["boards", "changes", "history", "pictures", "reactions", "styles"], sorted(console.server["features"]))
        self.assertEqual("Penguins", console.wait("topic", bool)["text"]["string"])
        lines = console.wait("said")
        self.assertEqual([("first", "said"), ("second", "said"), ("third", "said"), ("waves", "action")],
                         [(line["text"]["string"], line["kind"]) for line in lines])
        self.assertEqual([False, True, False, False], [line["isEdited"] for line in lines])
        self.assertEqual([{"emoji": "🐧", "count": 1, "isOwn": False}], lines[0]["reactions"])
        history = console.order("/history")["entries"]
        self.assertEqual(["said", "said", "said", "topic", "action"], [entry["kind"] for entry in history["elements"]])
        self.assertEqual(("Penguins", "admin"), (history["elements"][3]["text"]["string"], history["elements"][3]["login"]))
        self.assertNotIn("older", history)
        self.assertEqual([first, second], [entry["id"] for entry in console.order("/history %d" % third)["entries"]["elements"]])

    def test_lines(self):
        server, member, console = self.start_all()
        number = self.say(member, "Grüße 🐧")
        line = console.line("Grüße 🐧")
        self.assertEqual((number, "member", False), (line["id"], line["nick"], line["isOwn"]))
        own = console.order("Hello back")["entry"]
        message = member.wait_for(300, match=lambda message: message.fields[2] == "Hello back")
        self.assertEqual(str(own), message.attributes["id"])
        self.assertTrue(console.line("Hello back")["isOwn"])

        answer = console.order("/answer %d To you" % number)["entry"]
        self.assertEqual(str(number), member.wait_for(300, match=lambda message: message.fields[2] == "To you").attributes["reply"])
        self.assertEqual(number, console.line("To you")["answered"])
        other = self.say(member, "And back")
        self.assertEqual(0, member.run("SAY", 1, "Again", "reply=%d" % own).code)
        self.assertEqual(own, console.line("Again")["answered"])

        console.order("/react %d 👍" % number)
        self.assertEqual("👍", member.wait_for(355).fields[1])
        self.assertEqual([{"emoji": "👍", "count": 1, "isOwn": True}], console.wait("edited", lambda lines: lines[0]["reactions"])[0]["reactions"])
        member.run("REACT", own, "🐟", 1)
        self.assertFalse(console.wait("edited", lambda lines: lines[0]["id"] == own and lines[0]["reactions"])[0]["reactions"][0]["isOwn"])
        console.order("/unreact %d 👍" % number)
        console.wait("edited", lambda lines: lines[0]["id"] == number and not lines[0]["reactions"])

        console.order("/edit %d To all" % answer)
        self.assertEqual("To all", member.wait_for(353).fields[6])
        self.assertEqual(["To all"], [line["text"]["string"] for line in console.wait("edited", lambda lines: lines[0]["id"] == answer)])
        member.run("EDIT", other, "And forth")
        self.assertEqual("And forth", console.wait("edited", lambda lines: lines[0]["id"] == other)[0]["text"]["string"])
        member.run("DELETEENTRY", other)
        self.assertEqual([other], console.wait("removed"))
        # It was answered, so it keeps its place.
        console.order("/delete %d" % own)
        self.assertEqual("deleted", console.wait("edited", lambda lines: lines[0]["id"] == own)[0]["kind"])
        with self.assertRaisesRegex(RuntimeError, "refused.*516"):
            console.order("/edit %d Not mine" % number)

    def test_first_line(self):
        """What is said before the list of the stored lines is there is new, which nobody could know from the lines alone."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        member = self.pictures(server)
        stored = self.say(member, "one", "two")
        held = []

        def hold(message):
            if message.startswith("300 "):
                proxy.change = lambda message: message
                return client.EOT.decode().join([message, *held])
            if message.startswith("350 ") or proxy.order(message).startswith("ENTRIES"):
                held.append(message)
                return None
            return message

        proxy.change = hold
        console = self.console(proxy)
        deadline = time.monotonic() + TIMEOUT
        while not any(message.startswith("211 ") for message in held) and time.monotonic() < deadline:
            time.sleep(0.05)
        first = self.say(member, "three")
        console.line("one")
        self.say(member, "four")
        console.line("four")
        self.assertEqual([("firstLine", first), ("said", [first]), ("said", stored), ("said", [first + 1])],
                         [(kind, value if kind == "firstLine" else [line["id"] for line in value]) for kind, value in console.events if kind in ("firstLine", "said")])
        # With the list, everything after it is new.
        other = self.console(server)
        other.line("four")
        self.say(member, "five")
        other.line("five")
        self.assertNotIn("firstLine", [kind for kind, _ in other.events])

    def test_full(self):
        """Lines that have no room any more are not removed, also if many come at once, but the oldest one can be."""
        server, member, console = self.start_all()
        text = "x" * 60000
        first = self.say(member, "first")
        self.say(member, *[text] * 31)
        console.wait("said", lambda lines: lines[-1]["id"] == first + 31)
        proxy = self.proxy(server)
        other = self.console(proxy)
        other.wait("said", lambda lines: lines[-1]["id"] == first + 31)
        proxy.is_blocked = True
        proxy.cut()
        other.state("lost")
        self.say(member, *[text] * 5)
        proxy.is_blocked = False
        other.tell("/connect")
        other.wait("said", lambda lines: lines[-1]["id"] == first + 36)
        self.say(member, "last")
        for each in (console, other):
            each.line("last")
            self.assertEqual([], [value for kind, value in each.events if kind == "removed"])
        other.quiet(2)
        # The first of these have no room, so nothing is told about them.
        end = first + 10
        for number in range(first, end):
            self.assertEqual(0, member.run("DELETEENTRY", number).code)
        other.quiet(2)
        removed = [number for kind, numbers in other.events if kind == "removed" for number in numbers]
        self.assertGreater(removed[0], first)
        self.assertEqual(list(range(removed[0], end)), removed)

    def test_other_store(self):
        """All numbers mean something else then, also those of lines that were removed."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        member, console = self.pictures(server), self.console(proxy)
        numbers = self.say(member, "one", "two", "three")
        console.line("three")
        proxy.change = lambda message: re.sub("store=[^ ]*", "store=other", message) if message.startswith("210 ") else message
        self.reload(server, **{"history time": "50"})
        self.assertEqual("other", console.wait("state", lambda state: "connected" in state)["connected"]["store"])
        console.line("three")
        self.assertEqual(numbers, [entry["id"] for entry in console.order("/history")["entries"]["elements"]])

    def test_numbers(self):
        """Nothing that somebody asks for can end the program."""
        server, member, console = self.start_all()
        numbers = self.say(member, *map(str, range(5)))
        console.line("4")
        self.assertEqual(numbers[4:], [entry["id"] for entry in console.order("/history %d 0" % (2 ** 63 - 1))["entries"]["elements"]])
        self.assertEqual(numbers, [entry["id"] for entry in console.order("/history %d 1000" % (2 ** 63 - 1))["entries"]["elements"]])
        for order in ("/history %d" % -2 ** 63, "/replies %d" % (2 ** 63 - 1), "/replies %d -5" % -2 ** 63, "/topics %d -1" % (2 ** 63 - 1),
                      "/load 1 -1 /dev/null", "/load 1 %d /dev/null" % (2 ** 63 - 1), "/read %d" % (2 ** 63 - 1), "/react %d x" % -2 ** 63):
            with self.subTest(order):
                try:
                    console.order(order)
                except RuntimeError:
                    pass
        console.order("Still here")

    def test_people(self):
        server, member, console = self.start_all()
        console.order("/nick Pocket")
        self.assertEqual("Pocket", console.wait("personChanged")["nick"])
        console.order("/status on the train")
        changed = console.wait("personChanged", lambda person: person["status"])
        self.assertEqual(("on the train", console.server["user"]), (changed["status"], changed["id"]))
        self.assertEqual("on the train", member.wait_for(304, match=lambda message: message.fields[5]).fields[5])
        guest = self.pictures(server, "guest")
        joined = console.wait("joined")
        self.assertEqual(("guest", False), (joined["nick"], joined["isMember"]))
        self.assertNotIn("icon", joined)
        small, other = fixture("picture.png"), fixture("picture.jpeg")
        names = []
        for picture in (small, other):
            guest.send("ICON", 0, base64.b64encode(picture).decode())
            names.append(console.wait("personChanged", lambda person: person.get("icon"))["icon"])
        self.assertNotEqual(*names)
        copy = os.path.join(server.root, "icon.png")
        console.order("/icon %s %s" % (names[1], copy))
        with open(copy, "rb") as file:
            self.assertTrue(file.read().startswith(b"\x89PNG"))
        guest.close()
        self.assertEqual(joined["id"], console.wait("left"))
        with self.assertRaisesRegex(RuntimeError, "personIsGone"):
            console.order("/icon %s %s" % (names[1], copy))
        self.assertEqual(0, self.pictures(server, "admin").run("TOPIC", 1, "New").code)
        self.assertEqual("New", console.wait("topic", bool)["text"]["string"])

    def test_profile_picture(self):
        """Also of a member who isn't there."""
        server, member, console = self.start_all()
        copy = os.path.join(server.root, "profile.png")
        self.assertEqual({"hasPicture": False}, console.order("/profile member %s" % copy))
        self.assertEqual(0, member.run("SETPROFILE", "image=" + base64.b64encode(PNG).decode()).code)
        member.close()
        console.wait("left")
        self.assertEqual({"hasPicture": True}, console.order("/profile member %s" % copy))
        with open(copy, "rb") as file:
            self.assertTrue(file.read().startswith(b"\x89PNG"))
        with self.assertRaisesRegex(RuntimeError, "refused"):
            console.order("/profile nobody %s" % copy)

    def test_for_the_user(self):
        """Answers to own lines and lines with the own nick, in what comes and in what is stored."""
        server, member, console = self.start_all()
        own = console.order("I am the Bouncer")["entry"]
        lines = [("no", ()), ("hey bouncer!", ()), ("an answer", ("reply=%d" % own,)), ("neither", ())]
        for text, attributes in lines:
            self.assertEqual(0, member.run("SAY", 1, text, *attributes).code)
        expected = [("I am the Bouncer", False), ("no", False), ("hey bouncer!", True), ("an answer", True), ("neither", False)]
        console.line("neither")
        said = [line for kind, value in console.events if kind == "said" for line in value]
        self.assertEqual(expected, [(line["text"]["string"], line["isForUser"]) for line in said])
        self.assertEqual(expected, [(line["text"]["string"], line["isForUser"]) for line in console.order("/history")["entries"]["elements"]])
        self.assertEqual(expected, [(line["text"]["string"], line["isForUser"]) for line in self.console(server).wait("said")])

    def test_unread(self):
        """What was read counts for all clients of a member."""
        server, member, console = self.start_all()
        phone = self.pictures(server, "other")
        numbers = self.say(member, "one", "two", "three")
        self.assertEqual({"count": 3, "first": numbers[0]}, console.wait("unread", lambda unread: unread["count"] == 3))
        phone.run("SEEN", "c1", numbers[0])
        self.assertEqual({"count": 2, "first": numbers[1]}, console.wait("unread"))
        console.order("/read %d" % numbers[2])
        self.assertEqual({"count": 0}, console.wait("unread"))
        self.assertEqual(["c1", str(numbers[2]), "0"], phone.wait_for(356).fields)


class MessageTestCase(ConsoleTestCase):
    def check_answers(self, console, friend):
        """An answer never comes before its question, however quick it is."""
        first = len(console.messages())
        for number in range(40):
            console.tell("@%s question %d" % (friend.name, number))
            friend.wait_for(305)
            friend.send("MSG", console.server["user"]["number"], "answer %d" % number)
            console.wait("message", lambda message: message["text"]["string"] == "answer %d" % number)
        self.assertEqual([(friend.name, word == "question", "%s %d" % (word, number)) for number in range(40) for word in ("question", "answer")],
                         console.messages()[first:])


class MessageTest(MessageTestCase):
    def test_both_ways(self):
        server, member, console = self.start_all()
        user = console.server["user"]["number"]
        for number in range(10):
            console.tell("@member to %d" % number)
        self.assertEqual(["to %d" % number for number in range(10)], [member.wait_for(305).fields[1] for _ in range(10)])
        for number in range(10):
            member.send_tagged("MSG", user, "from %d" % number)
        for number in range(10):
            console.wait("message", lambda message: message["text"]["string"] == "from %d" % number)
        self.assertEqual([("member", True, "to %d" % number) for number in range(10)] + [("member", False, "from %d" % number) for number in range(10)],
                         console.messages())

    def test_quick_answers(self):
        server, member, console = self.start_all()
        member.name = "member"
        self.check_answers(console, member)

    def test_steps(self):
        """What comes at once stays apart and in order, also from several people."""
        server, member, console = self.start_all()
        admin = self.pictures(server, "admin")
        user, number = console.server["user"]["number"], self.say(member, "zero")
        console.line("zero")
        console.process.send_signal(signal.SIGSTOP)
        for index in range(20):
            for sender in (member, admin):
                self.assertEqual(0, sender.run("MSG", user, "%d" % index).code)
            self.assertEqual(0, member.run("EDIT", number, "edit %d" % index).code)
            self.assertEqual(0, member.run("STATUS", "status %d" % index).code)
            self.say(member, "line %d" % index)
        console.process.send_signal(signal.SIGCONT)
        console.line("line 19")
        self.assertEqual([(nick, False, "%d" % index) for index in range(20) for nick in ("member", "admin")], console.messages())
        steps = [value["text"]["string"] if kind == "message" else value["status"] if kind == "personChanged" else value[0]["text"]["string"]
                 for kind, value in console.events if kind in ("message", "edited", "personChanged", "said")]
        first = steps.index("0")
        self.assertEqual([step % index for index in range(20) for step in ("%d", "%d", "edit %d", "status %d", "line %d")], steps[first:])

    def test_conversations(self):
        """A member stays the same after a new connection, and a guest only if the address shows it."""
        for shown in ("yes", "no"):
            with self.subTest(shown):
                server = self.start_pictures(config={"show addresses": shown})
                proxy = self.proxy(server)
                member, guest, console = self.pictures(server), self.pictures(server, "guest"), self.console(proxy)

                def talk(text):
                    result = []
                    for sender in (member, guest):
                        sender.run("MSG", console.server["user"]["number"], text)
                        result.append(console.wait("message"))
                    return result

                before = talk("before")
                self.assertEqual(2, len({message["conversation"] for message in before}))
                console.order("@member Hello")
                self.assertEqual(before[0]["conversation"], console.wait("message")["conversation"])
                proxy.cut()
                console.state("lost")
                console.tell("/connect")
                console.server = console.state("connected")
                console.wait("people")
                console.order("/to %s Still there?" % before[0]["conversation"])
                self.assertEqual("Still there?", member.wait_for(305, match=lambda message: message.fields[1] == "Still there?").fields[1])
                if shown == "yes":
                    console.order("/to %s You too?" % before[1]["conversation"])
                    self.assertEqual("You too?", guest.wait_for(305).fields[1])
                else:
                    with self.assertRaisesRegex(RuntimeError, "personIsGone"):
                        console.order("/to %s You too?" % before[1]["conversation"])
                console.wait("message", lambda message: message["isOwn"])
                after = talk("after") if shown == "no" else [console.wait("message"), *talk("after")][1:]
                self.assertEqual([True, shown == "yes"], [old["conversation"] == new["conversation"] for old, new in zip(before, after)])
                self.assertNotEqual(before[0]["person"]["id"], after[0]["person"]["id"])

    def test_no_answer(self):
        """A server that never ends a command doesn't hold up what others write for more than a minute."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        member, console = self.pictures(server), self.console(proxy)
        proxy.change = lambda message: None if proxy.order(message).startswith("MSG") else message
        console.tell("@member Hello")
        member.wait_for(305)
        start = time.monotonic()
        member.run("MSG", console.server["user"]["number"], "Hi")
        # Both come at the end of the same minute, in either order.
        before = console.next
        self.assertEqual("unanswered", console.wait("failed", timeout=80))
        console.next = before
        console.wait("message", lambda message: message["text"]["string"] == "Hi", timeout=1)
        self.assertTrue(50 < time.monotonic() - start < 70)
        self.say(member, "still here")
        console.line("still here")

    def test_gone(self):
        server, member, console = self.start_all()
        member.close()
        console.wait("left")
        with self.assertRaisesRegex(RuntimeError, "unknownPerson"):
            console.order("@member Hello")


class BoardTest(ConsoleTestCase):
    def test_boards(self):
        server = self.start_pictures()
        admin, member = self.pictures(server, "admin"), self.pictures(server)
        board = self.create(admin, "Travel", "about=Where to go")
        console = self.console(server)
        boards = console.wait("boards")
        travel = next(item for item in boards if item["id"] == int(board))
        self.assertEqual(("Travel", "Where to go", True, 0), (travel["name"], travel["about"], travel["canBeginTopics"], travel["topicCount"]))

        topic = console.order("/begin %s Lisbon Who comes along?" % board)["entry"]
        added = member.wait_for(352)
        self.assertEqual((str(topic), "Who comes along?", "Lisbon"), (added.fields[1], added.fields[6], added.attributes["title"]))
        console.wait("boards", lambda boards: any(item["topicCount"] == 1 for item in boards))

        reply = int(self.write(member, "t%d" % topic, "I do"))
        console.wait("boards", lambda boards: any(item["unreadCount"] == 1 and item["lastEntry"] == reply for item in boards))
        self.assertEqual({"board": int(board), "topic": topic, "entry": reply, "summary": "member: I do"}, console.wait("posted"))
        console.order("/reply %d Great" % topic)
        self.assertEqual("Great", member.wait_for(352, match=lambda message: message.fields[6] == "Great").fields[6])
        listed, = console.order("/topics %s" % board)["topics"]["elements"]
        self.assertEqual(("Lisbon", 2, 1, True), (listed["title"], listed["replyCount"], listed["unreadCount"], listed["first"]["isOwn"]))
        replies = console.order("/replies %d" % topic)["entries"]["elements"]
        self.assertEqual([("member", "I do", False), ("Bouncer", "Great", True)], [(entry["nick"], entry["text"]["string"], entry["isOwn"]) for entry in replies])
        # Without anything else, a reply answers the first entry.
        self.assertEqual([True, False], [entry["isForUser"] for entry in replies])
        answer = int(self.write(member, "t%d" % topic, "Which day?", "reply=%d" % replies[1]["id"]))
        self.assertEqual(topic, console.wait("posted", lambda post: post["entry"] == answer)["topic"])
        self.assertTrue(console.order("/replies %d" % topic)["entries"]["elements"][-1]["isForUser"])
        self.write(member, "t%d" % topic, "And where?")
        console.wait("posted")
        self.assertEqual([True], [entry["isForUser"] for entry in console.order("/replies %d 1" % topic)["entries"]["elements"]])

        # Many at once, also in a topic that has got other replies since.
        second = int(self.write(member, "b" + board, "Too cold?", "title=Oslo"))
        written = [(number, int(self.write(author, "t%d" % number, "reply"))) for author in (member, admin) for number in (topic, second, topic)]
        self.assertEqual([(second, second)] + written, [(post["topic"], post["entry"]) for post in (console.wait("posted") for _ in range(7))])

        closed = int(self.create(admin, "Staff", "closed=1", grants(("user", "other", 1, 1, 1))))
        boards = console.wait("boards", lambda boards: any(item["id"] == closed for item in boards))
        self.assertEqual([(True, None), (True, None), (False, None)], [(item["isPublic"], item.get("isClosed")) for item in boards])
        manager = self.console(server, "Manager", "admin")
        self.assertEqual([False, False, True], [item["isClosed"] for item in manager.wait("boards")])
        console.order("/readtopic %d %d" % (topic, written[-1][1]))
        console.order("/readtopic %d %d" % (second, written[-2][1]))
        console.wait("boards", lambda boards: all(item["unreadCount"] == 0 for item in boards))


    def test_new_store(self):
        """The numbers begin again, which is no reason to keep quiet about posts."""
        server = self.start_pictures()
        console = self.console(server)
        for boards in ("Old", "New"):
            admin, member = self.pictures(server, "admin"), self.pictures(server)
            board = self.create(admin, boards)
            if boards == "Old":
                self.say(member, *map(str, range(20)))
            entry = int(self.write(member, "b" + board, "text", "title=Title"))
            self.assertEqual(entry, console.wait("posted")["entry"])
            if boards == "Old":
                old = entry
                server.stop()
                console.state("lost")
                for name in os.listdir(server.root):
                    if name.startswith("database"):
                        os.remove(server.path(name))
                server.start()
                console.tell("/connect")
                self.assertNotEqual(console.server["store"], console.state("connected")["store"])
                console.wait("boards")
        self.assertLess(entry, old)

    def test_order(self):
        """Posts on boards whose topics are known don't overtake the others."""
        server = self.start_pictures()
        admin, member = self.pictures(server, "admin"), self.pictures(server)
        known, unknown = self.create(admin, "Known", "bulletin=1"), self.create(admin, "Unknown")
        topics = [self.write(admin, "b" + board, "text", "title=Title") for board in (unknown, known)]
        console = self.console(server)
        console.wait("boards")
        console.quiet(1)
        console.process.send_signal(signal.SIGSTOP)
        entries = [int(self.write(member, "t" + topic, "reply")) for topic in topics * 2]
        console.process.send_signal(signal.SIGCONT)
        self.assertEqual(list(zip(entries, map(int, topics * 2))), [(post["entry"], post["topic"]) for post in (console.wait("posted") for _ in entries)])

    def test_no_topics(self):
        """A part without any topic is not the end of the list."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        admin, console = self.pictures(server, "admin"), self.console(proxy)
        board = self.create(admin, "Board")
        entries = [int(self.write(admin, "b" + board, "text", "title=Title")) for _ in range(3)]
        proxy.change = lambda message: message.replace("350 b" + board, "350 t1", 1)
        self.assertEqual({"elements": [], "older": entries[1]}, console.order("/topics %s 2" % board)["topics"])

    def test_guest(self):
        """A guest has written this, although the server only knows that it was a guest."""
        server = self.start_pictures()
        admin = self.pictures(server, "admin")
        board, other = self.create(admin, "Board", grants(("user", "guest", 1, 1, 1))), self.pictures(server, "guest")
        console = self.console(server, "guest", "guest", "")
        topic = console.order("/begin %s Title text" % board)["entry"]
        reply = int(self.write(other, "t%d" % topic, "somebody else"))
        console.order("/reply %d mine" % topic)
        last = int(self.write(other, "t%d" % topic, "last"))
        self.assertEqual([reply, last], [console.wait("posted")["entry"] for _ in range(2)])
        self.assertTrue(console.order("/topics %s" % board)["topics"]["elements"][0]["first"]["isOwn"])
        self.assertEqual([(False, True), (True, False), (False, True)],
                         [(entry["isOwn"], entry["isForUser"]) for entry in console.order("/replies %d" % topic)["entries"]["elements"]])

    def test_lost_search(self):
        """What was looked for with a connection that is over doesn't come with the next one."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        admin, console = self.pictures(server, "admin"), self.console(proxy)
        board = self.create(admin, "Board")
        console.wait("boards", lambda boards: len(boards) == 2)
        proxy.change = lambda message: None if proxy.order(message).startswith("ENTRIES") else message
        self.write(admin, "b" + board, "text", "title=Title")
        console.quiet(1)
        proxy.change = lambda message: message
        first = len(console.events)
        proxy.cut()
        console.state("lost")
        console.tell("/connect")
        console.state("connected")
        console.quiet(3)
        self.assertEqual([], [event for event in console.events[first:] if event[0] in ("posted", "problem")])

    def test_refused_list(self):
        server = self.start_pictures()
        proxy = self.proxy(server)
        proxy.change = lambda message: message.replace("\x1c0", "\x1c516", 1) if proxy.order(message).startswith("BOARDS") else message
        self.assertIn("boards could not be loaded", self.console(proxy).wait("problem"))


class PrivateChatTestCase(ConsoleTestCase):
    def invited(self, friend):
        """The number of the chat to which somebody was invited by the program."""
        cid, inviter = friend.wait_for(331).fields
        self.assertEqual(str(self.user(friend)), inviter)
        return cid

    @staticmethod
    def user(friend):
        return next(uid for uid, user in friend.users().items() if user["nick"] == "Bouncer")

    def happened(self, console, kind, chat):
        """Who has done it, and the whole event."""
        message = console.wait("message", lambda message: message["kind"] == kind and message["conversation"] == chat)
        return message["person"]["nick"], message

    def people(self, console, chat, *nicks):
        console.wait("chat", lambda value: value["id"] == chat and [person["nick"] for person in value["people"]] == list(nicks))

    def check_chat(self, console, friend, other):
        """From the invitation to the end, as both protocols have it."""
        chat = console.order("/private %s %s" % (friend.name, other.name))["chat"]
        self.people(console, chat, "Bouncer")
        cid = self.invited(friend)
        self.assertEqual(cid, self.invited(other))
        friend.send("JOIN", cid)
        self.assertEqual(friend.name, self.happened(console, "joined", chat)[0])
        self.people(console, chat, "Bouncer", friend.name)
        other.send("DECLINE", cid)
        self.assertEqual(other.name, self.happened(console, "declined", chat)[0])
        # Later, somebody can be invited once more.
        console.order("/invite %s %s" % (chat, other.name))
        self.assertEqual(cid, self.invited(other))
        other.send("JOIN", cid)
        self.people(console, chat, "Bouncer", friend.name, other.name)

        first = len(console.events)
        for number in range(20):
            console.tell("/in %s own %d" % (chat, number))
            friend.send("SAY", cid, "theirs %d" % number)
        lines = [self.happened(console, "said", chat)[1] for _ in range(40)]
        for word, nick, is_own in (("own", "Bouncer", True), ("theirs", friend.name, False)):
            self.assertEqual([(nick, "%s %d" % (word, number)) for number in range(20)],
                             [(line["person"]["nick"], line["text"]["string"]) for line in lines if line["isOwn"] == is_own])
        seen, told = [other.wait_for(300, match=lambda message: message.fields[0] == cid).fields[2] for _ in range(40)], [line["text"]["string"] for line in lines]
        # Only a server for 1.2 sends the lines of several people to all in the same order.
        self.assertEqual(*((seen, told) if console.server["protocolVersion"] == "1.2" else (sorted(seen), sorted(told))))
        self.assertFalse(any(kind == "failed" for kind, _ in console.events[first:]))
        console.order("/mein %s waves" % chat)
        self.assertEqual("waves", self.happened(console, "action", chat)[1]["text"]["string"])
        self.assertEqual("waves", friend.wait_for(301).fields[2])
        friend.send("ME", cid, "waves back")
        self.assertEqual("waves back", self.happened(console, "action", chat)[1]["text"]["string"])
        self.assertEqual([], [line for line in console.said() if "own" in line or "waves" in line], "nothing of it is in the public chat")

        friend.send("LEAVE", cid)
        self.assertEqual(friend.name, self.happened(console, "left", chat)[0])
        self.people(console, chat, "Bouncer", other.name)
        self.assertEqual(cid, other.wait_for(303).fields[0])
        console.order("/leave %s" % chat)
        self.assertEqual(chat, console.wait("chatLeft"))
        self.assertEqual([cid, str(self.user(other))], other.wait_for(303).fields)
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/in %s more" % chat)

    def check_invitations(self, console, friend):
        """Those that the program gets."""
        user = self.user(friend)
        chats = [self.private_chat(friend) for _ in range(3)]
        for cid in chats:
            friend.send("INVITE", user, cid)
        invitations = console.wait("invitations", lambda value: len(value) == 3)
        self.assertEqual([friend.name] * 3, [invitation["person"]["nick"] for invitation in invitations])
        first, second, third = [invitation["id"] for invitation in invitations]
        console.order("/decline %s" % first)
        self.assertEqual(str(user), friend.wait_for(332, match=lambda message: message.fields[0] == str(chats[0])).fields[1])
        friend.send("SAY", chats[1], "before")
        console.order("/join %s" % second)
        # The chat has the name of the invitation. What was said before is not known.
        self.people(console, second, friend.name, "Bouncer")
        self.assertEqual([third], [invitation["id"] for invitation in console.events[self.last(console, "invitations")][1]])
        friend.send("SAY", chats[1], "Hello")
        self.assertEqual("Hello", self.happened(console, "said", second)[1]["text"]["string"])
        # Another phone was slower.
        console.order("/join %s" % second)

        # Nobody says that this one has ended.
        friend.send("LEAVE", chats[2])
        friend.sync()
        with self.assertRaisesRegex(RuntimeError, "refused.*540|has ended"):
            console.order("/join %s" % third)
        self.assertFalse(any(kind == "chat" and value["id"] == third for kind, value in console.events))
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/join %s" % third)
        # With the person, the invitation goes as well.
        friend.send("INVITE", user, chats[0])
        console.wait("invitations", bool)
        friend.close()
        self.assertEqual(friend.name, self.happened(console, "left", second)[0])
        self.assertEqual([], console.wait("invitations", lambda value: not value))
        return second

    @staticmethod
    def last(console, kind):
        return max(index for index, event in enumerate(console.events) if event[0] == kind)

    @staticmethod
    def private_chat(owner):
        return int(owner.request("PRIVCHAT", reply=330).fields[0])

    @staticmethod
    def named(connection, name):
        connection.name = name
        return connection


class PrivateChatTest(PrivateChatTestCase):
    def test_chat(self):
        server, member, console = self.start_all()
        admin = self.pictures(server, "admin")
        console.wait("joined")
        self.check_chat(console, self.named(member, "member"), self.named(admin, "admin"))

    def test_invitations(self):
        server, member, console = self.start_all()
        second = self.check_invitations(console, self.named(member, "member"))
        # The end of the connection is the end of all of them, and nobody says it for each.
        server.stop()
        console.state("lost")
        self.assertFalse(any(kind == "chatLeft" for kind, _ in console.events))
        server.start()
        console.state("connected")
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/in %s x" % second)
        member = self.named(self.pictures(server), "member")
        console.wait("joined")
        self.assertNotEqual(second, console.order("/private member")["chat"])
        self.invited(member)

    def test_contents(self):
        """Formatting and pictures, both ways."""
        server, member, console = self.start_all()
        chat, cid = console.order("/private member")["chat"], self.invited(member)
        self.assertEqual(0, member.run("JOIN", cid).code)
        self.assertEqual(0, member.run("SAY", cid, "very bold", "style=bold:5,4").code)
        self.assertEqual({"string": "very bold", "style": "bold:5,4"}, self.happened(console, "said", chat)[1]["text"])
        self.assertEqual(0, member.run("SAY", cid, "Look", "pictures=" + self.attach(server, member)).code)
        received, = self.happened(console, "said", chat)[1]["pictures"]
        self.assertEqual((len(PNG), "png", "Sunset.png"), (received["size"], received["format"], received["name"]))
        copy, path = (os.path.join(server.root, name) for name in ("copy.png", "Beach.jpg"))
        console.order("/load %d %d %s" % (received["id"], received["size"], copy))
        with open(copy, "rb") as file:
            self.assertEqual(PNG, file.read())
        with open(path, "wb") as file:
            file.write(fixture("picture.jpeg"))
        console.order("/picturein %s %s From the beach" % (chat, path))
        line = self.happened(console, "said", chat)[1]
        sent, = line["pictures"]
        self.assertEqual(("From the beach", True, "jpeg"), (line["text"]["string"], line["isOwn"], sent["format"]))
        self.assertTrue(self.fetch(server, member, sent["id"]).startswith(b"\xff\xd8"))

    def test_too_many(self):
        server, member, console = self.start_all()
        for _ in range(16):
            console.order("/private member")
        # A server allows no more for each user.
        with self.assertRaisesRegex(RuntimeError, "not opened"):
            console.order("/private member")
        self.assertEqual(16, len({value["id"] for kind, value in console.events if kind == "chat"}))


class PictureTest(ConsoleTestCase):
    def test_both_ways(self):
        server, member, console = self.start_all()
        path = os.path.join(server.root, "Beach.jpg")
        with open(path, "wb") as file:
            file.write(with_place(fixture("picture.jpeg")))
        entry = console.order("/picture %s From the beach" % path)["entry"]
        line = console.line("From the beach")
        sent, = line["pictures"]
        self.assertEqual((entry, "jpeg", "Picture.jpg"), (line["id"], sent["format"], sent["name"]))
        data = self.fetch(server, member, sent["id"])
        self.assertTrue(data.startswith(b"\xff\xd8"))
        self.assertNotIn(b"Exif", data)

        self.show(member, self.attach(server, member))
        received, = console.line("Look")["pictures"]
        self.assertEqual((len(PNG), "png", "Sunset.png"), (received["size"], received["format"], received["name"]))
        copy = os.path.join(server.root, "copy.png")
        console.order("/load %d %d %s" % (received["id"], received["size"], copy))
        with open(copy, "rb") as file:
            self.assertEqual(PNG, file.read())

        console.order("/send member %s Only for you" % path)
        self.assertEqual("Only for you", member.wait_for(305).fields[1])
        self.assertEqual("jpeg", console.wait("message")["pictures"][0]["format"])
        with open(path, "wb") as file:
            file.write(b"no picture")
        with self.assertRaisesRegex(RuntimeError, "failed.*not a picture"):
            console.order("/picture %s Broken" % path)


def with_place(jpeg):
    """The same picture with a block for EXIF, where cameras write the place."""
    content = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\0\0\0\0\0"
    return jpeg[:2] + b"\xff\xe1" + (len(content) + 2).to_bytes(2, "big") + content + jpeg[2:]


class ConnectionTest(ConsoleTestCase):
    def test_restart(self):
        """What was said meanwhile comes once, and so does nothing that was known."""
        server, member, console = self.start_all()
        self.say(member, "before")
        console.line("before")
        old = console.server["user"]
        server.stop()
        lost = console.state("lost")
        self.assertIn("nextTry", lost)
        member.close()
        time.sleep(3)
        server.start()
        member = self.pictures(server)
        missed = self.say(member, "meanwhile")
        console.state("connecting")
        user = console.state("connected")["user"]
        self.assertNotEqual(old["connection"], user["connection"])
        console.wait("people")
        console.line("meanwhile")
        self.say(member, "after")
        console.line("after")
        self.assertEqual(["before", "meanwhile", "after"], console.said())
        console.order("@member Back again")
        self.assertEqual("Back again", member.wait_for(305).fields[1])
        self.assertEqual(missed, console.order("/history")["entries"]["elements"][1]["id"])

    def test_not_there_yet(self):
        """It waits longer each time, and connects as soon as there is a server."""
        server = self.start_pictures()
        server.stop()
        start = time.monotonic()
        console = self.console(server, is_there=False)
        console.state("lost")
        console.state("lost")
        self.assertGreater(time.monotonic() - start, 1.5)
        console.state("lost")
        self.assertGreater(time.monotonic() - start, 4.5)
        server.start()
        console.state("connected")

    def test_kick(self):
        server, member, console = self.start_all()
        admin = self.pictures(server, "admin")
        self.assertEqual(0, admin.run("KICK", console.server["user"]["number"], "Enough").code)
        self.assertIn("(Enough)", console.state("kicked")["reason"])
        self.assertEqual([], [event for event in console.quiet(8) if event[0] == "state"])
        self.assertEqual(["admin", "member"], sorted(user["login"] for user in admin.users().values()))
        with self.assertRaisesRegex(RuntimeError, "notConnected"):
            console.order("Hello?")
        console.order("/connect")
        console.state("connected")
        console.wait("people")
        admin.run("BAN", console.server["user"]["number"], "Now really")

    def test_refused(self):
        server = self.start_pictures()
        console = self.console(server, password="wrong", is_there=False)
        self.assertIn("rejected", console.state("refused")["reason"])
        self.assertEqual([], console.quiet(5))

    def test_ban(self):
        """After a ban, the server lets nobody in from there, so trying again would be refused."""
        server = self.start_pictures(admin=OPERATOR, config={"address": ["127.0.0.1", "::1"]})
        console = self.console(server)
        admin = self.extended(server, "admin", "secret", ends={"host": "::1"}) if client.own_address("::1") else self.fail()
        self.assertEqual(0, admin.run("BAN", console.server["user"]["number"], "Out").code)
        self.assertIn("banned", console.state("kicked")["reason"])
        console.order("/connect")
        self.assertIn("banned", console.state("refused")["reason"])
        self.assertEqual([], console.quiet(5))

    def test_other_certificate(self):
        """Whoever has taken the place of the server doesn't get the password, until the user accepts exactly this certificate."""
        server, member, console = self.start_all()
        server.stop()
        server.settings["certificate"] = server.path("other.pem")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=other", "-days", "2", "-keyout", server.path("key"),
                        "-out", server.path("certificate")], check=True, capture_output=True)
        server.write("other.pem", server.read("key") + server.read("certificate"))
        server.write_config()
        server.start()
        refused = console.state("refused")
        self.assertIn("another certificate", refused["reason"])
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/accept %s" % refused["fingerprint"][::-1])
        console.tell("/connect")
        self.assertEqual(refused, console.state("refused"))
        again = Console(server.port, "Bouncer", "other", "secret", console.folder)
        self.addCleanup(again.close)
        self.assertEqual(refused, again.state("refused"))
        again.order("/accept %s" % refused["fingerprint"])
        again.state("connected")
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            again.order("/accept %s" % refused["fingerprint"])

    def test_many(self):
        """A session doesn't get slower or bigger with what it has seen."""
        server, member, console = self.start_all()
        before, times = console.memory(), [console.processor_time()]
        for number in range(1500):
            self.say(member, "line %d" % number)
            console.line("line %d" % number)
            if number % 500 == 499:
                times.append(console.processor_time())
        first, _, last = (after - before for before, after in zip(times, times[1:]))
        print("%d MB, then %d MB. %.2f s for 500 lines, and %.2f s for the last ones" % (before, console.memory(), first, last), end=" ", flush=True)
        self.assertLess(times[-1], 5)
        self.assertLess(last, first * 1.5 + 0.1)
        self.assertLess(console.memory(), before + 20)

    def test_end(self):
        server, member, console = self.start_all()
        console.process.stdin.close()
        self.assertEqual(0, console.process.wait(TIMEOUT))


class ApplicantsTestCase(PicturesTestCase):
    """A server on two addresses, where the user "boss" can do everything and others can apply for an account."""

    def start_boss(self, **accounts):
        config = {**self.BOTH_ADDRESSES, "new accounts": "approval", "new accounts group": "crew"}
        groups = harness.account_line(harness.group_fields("crew", download=1, post_news=1))
        return self.start_boards(groups=groups, config=config, boss=BOSS, other=dict(password="secret", download=1, upload_speed=2048), **accounts)

    def apply(self, server, login, ends={}):
        """From one address, only one can come at a time."""
        visitor = self.connect(server, **ends)
        visitor.hello()
        self.assertTrue(visitor.negotiate("x1 draft=1 account=2 rights=1"))
        self.assertEqual(0, visitor.run("REGISTER", login, client.password_hash("secret"), "text=I am " + login).code)


class AdministrationTest(ConsoleTestCase, ApplicantsTestCase):
    """What those who run a server do there."""

    def start_all(self, **accounts):
        server = self.start_boss(**accounts)
        return server, self.console(server, login="boss")

    def far(self, server):
        """Somebody with another address, as nobody can ban the own one."""
        return self.login(server, "other", "secret", ends=self.OTHER_ADDRESS, nick="Pike")

    def wait_permissions(self, console, *names):
        """They come a moment after the login, and maybe before the people."""
        if set(names) != next(set(value["connected"]["permissions"]) for kind, value in reversed(console.events) if kind == "state"):
            console.wait("state", lambda state: "connected" in state and set(state["connected"]["permissions"]) == set(names))

    def test_permissions(self):
        server, console = self.start_all()
        self.wait_permissions(console, "accounts", "applications", "ban", "bans", "createAccount", "deleteAccount", "deleteEntries", "kick", "pages", "peopleDetails",
                              "personDetails")
        other = self.console(server, nick="Other", login="other")
        self.assertEqual([], other.server["permissions"])
        for order in ("/details", "/info Bouncer", "/kick Bouncer", "/ban Bouncer", "/bans", "/lift 1", "/accounts", "/groups other", "/account user other",
                      "/draft user x new", "/create user x", "/change user other kickUsers=yes", "/remove user member", "/applications", "/decide x yes", "/pages",
                      "/deletepage 1"):
            with self.subTest(order), self.assertRaisesRegex(RuntimeError, "notPossible"):
                other.order(order)
        # It is told when somebody else changes it.
        console.order("/change user other kickUsers=yes approve-accounts=given")
        self.wait_permissions(other, "applications", "kick", "pages")
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/kick Bouncer")

    def test_people(self):
        server, console = self.start_all()
        pike = self.far(server)
        console.wait("joined")
        people = {person["person"]["number"]: person for person in console.order("/details")["people"]}
        self.assertEqual({int(pike.uid), console.server["user"]["number"]}, set(people))
        self.assertIn("Wired Classic", people[console.server["user"]["number"]]["client"])
        self.assertLessEqual({"onlineSince", "activeSince"}, set(people[int(pike.uid)]))
        self.assertNotIn("address", people[int(pike.uid)])
        # Several at once, while the core only knows one at a time.
        for name in ("Pike", "Bouncer", "Pike"):
            console.tell("/info " + name)
        self.assertEqual(["::1", "127.0.0.1", "::1"], [console.wait("done", lambda done: "person" in done)["person"]["address"] for _ in range(3)])
        console.order("/kick Pike Bye for now")
        pike.wait_closed()
        console.wait("left")
        with self.assertRaisesRegex(RuntimeError, "unknownPerson"):
            console.order("/kick Pike")

    def test_bans(self):
        server, console = self.start_all()
        near, far = self.login(server, nick="Near"), self.far(server)
        console.wait("joined", lambda person: person["nick"] == "Pike")
        self.assertEqual([], console.order("/bans")["bans"])
        self.assertFalse(console.order("/ban Near")["isBanned"], "the same address as the user")
        near.wait_closed()
        self.assertTrue(console.order("/ban Pike Spam")["isBanned"])
        far.wait_closed()
        ban, = console.order("/bans")["bans"]
        self.assertEqual(("Pike", "other", "Bouncer", "boss", "Spam", True),
                         tuple(ban[name] for name in ("nick", "login", "byNick", "byLogin", "reason", "isMember")))
        self.assertIn(":", ban["address"], "the server bans the network of an IPv6 address")
        self.assertGreater(ban["end"], ban["date"])
        console.order("/lift %d" % ban["id"])
        self.assertEqual([], console.order("/bans")["bans"])
        console.order("/lift %d" % ban["id"])
        self.far(server)

    def test_accounts(self):
        server, console = self.start_all()
        accounts = console.order("/accounts")["accounts"]
        self.assertEqual([("admin", "user"), ("boss", "user"), ("crew", "group"), ("guest", "user"), ("member", "user"), ("other", "user")],
                         [(account["name"], account["kind"]) for account in accounts])
        console.order("/create user zoe password=secret group=crew")
        self.assertEqual({"zoe": "crew", "other": ""}, console.order("/groups zoe other nobody")["groups"])
        self.login(server, "zoe", "secret")
        with self.assertRaisesRegex(RuntimeError, "refused.*514"):
            console.order("/create user zoe")
        with self.assertRaisesRegex(RuntimeError, "refused.*513"):
            console.order("/account user nobody")

        console.order("/change user other kickUsers=yes downloads=3 uploadSpeed=7 invite=given react=denied")
        other = console.order("/account user other")["account"]
        self.assertEqual((True, "", {"downloadSpeed": 0, "uploadSpeed": 7, "downloads": 3, "uploads": 0}),
                         (other["hasPassword"], other["group"], other["limits"]))
        self.assertEqual({"download", "kickUsers"}, {name for name, value in other["privileges"].items() if value})
        self.assertEqual([("given", False), ("denied", True), ("automatic", True)],
                         [(other["rights"][name]["setting"], other["rights"][name]["automatic"]) for name in ("invite", "react", "answer-pages")])
        # What isn't named stays, also what somebody else has changed since, and the password.
        self.assertEqual(0, self.extended(server, "admin", "secret").run("EDITGROUP", *harness.group_fields("crew", download=1, upload=1)).code)
        console.order("/change group crew broadcast=yes")
        crew = console.order("/account group crew")["account"]
        self.assertEqual({"download", "upload", "broadcast"}, {name for name, value in crew["privileges"].items() if value})
        console.order("/change user other react=automatic")
        after = console.order("/account user other")["account"]
        self.assertEqual("automatic", after["rights"]["react"]["setting"])
        self.assertEqual({**other, "rights": None}, {**after, "rights": None})
        self.login(server, "other", "secret")
        console.order("/change user other password=new")
        self.login(server, "other", "new")
        console.order("/change user other password=")
        self.assertFalse(console.order("/account user other")["account"]["hasPassword"])
        console.order("/remove user zoe all")
        console.order("/remove group crew")
        self.assertEqual(["admin", "boss", "guest", "member", "other"], [account["name"] for account in console.order("/accounts")["accounts"]])

    def test_drafts(self):
        """What automatic means depends on the rest, and nothing is saved."""
        server, console = self.start_all(clerk=dict(password="secret", edit_accounts=1, create_accounts=1, download=1))
        before = console.order("/account user other"), console.order("/accounts")
        draft = console.order("/draft user other kickUsers=yes")
        self.assertIsNone(draft["obstacle"])
        self.assertTrue(draft["account"]["rights"]["answer-pages"]["automatic"])
        self.assertFalse(console.order("/account user other")["account"]["rights"]["answer-pages"]["automatic"])
        self.assertFalse(console.order("/draft user other password=")["account"]["rights"]["read-history"]["automatic"], "guests have no password")
        clerk = self.console(server, nick="Clerk", login="clerk")
        new = clerk.order("/draft user x new")
        self.assertEqual((None, False), (new["obstacle"], new["account"]["mayGive"]["limits"]))
        self.assertEqual({"createAccounts", "download", "editAccounts"}, set(new["account"]["mayGive"]["privileges"]))
        self.assertEqual("privileges", clerk.order("/draft user x kickUsers=yes new")["obstacle"])
        self.assertEqual("group", clerk.order("/draft user x group=crew new")["obstacle"])
        self.assertIn("read-events", clerk.order("/draft user x read-events=given new")["obstacle"])
        with self.assertRaisesRegex(RuntimeError, "refused.*516"):
            clerk.order("/create user x kickUsers=yes")
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/change user other fly=given")
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            console.order("/change group crew password=x")
        self.assertEqual(before, (console.order("/account user other"), console.order("/accounts")))

    def test_own_password(self):
        """The next connection needs the new one."""
        server, console = self.start_all()
        console.order("/change user boss password=new")
        server.stop()
        console.state("lost")
        server.start()
        console.tell("/connect")
        console.state("connected")

    def test_applications(self):
        server, console = self.start_all()
        self.assertEqual([], console.order("/applications")["applications"])
        for login, ends in (("Zoe", {}), ("Pike", self.OTHER_ADDRESS)):
            self.apply(server, login, ends)
            self.assertEqual(login, console.wait("applied"))
        applications = console.order("/applications")["applications"]
        self.assertEqual([("Zoe", "I am Zoe", "127.0.0.1"), ("Pike", "I am Pike", "::1")],
                         [(each["login"], each["text"], each["address"]) for each in applications])
        for order in ("/decide Zoe yes", "/decide Pike no", "/decide Pike no"):
            console.order(order)
        self.assertEqual([], console.order("/applications")["applications"])
        self.assertEqual("crew", console.order("/groups Zoe Pike")["groups"]["Zoe"])

    def test_pages(self):
        server, console = self.start_all()
        guest = self.extended(server, extension=client.EXTENSION)
        for text in ("Help", "Hello"):
            self.assertEqual(0, guest.run("PAGE", text).code)
            self.assertEqual("page", console.wait("message", lambda message: message["text"]["string"] == text)["kind"])
        pages = console.order("/pages")["pages"]
        self.assertEqual([("Hello", "guest", False), ("Help", "guest", False)], [(page["text"], page["login"], page["isMember"]) for page in pages])
        for _ in range(2):
            console.order("/deletepage %d" % pages[0]["id"])
        self.assertEqual(["Help"], [page["text"] for page in console.order("/pages")["pages"]])

    def test_old_server(self):
        """Wired 1.1 has kicks, bans and accounts, but no lists of bans, applications and pages, and no rights."""
        with mock.patch.dict(os.environ, WIRED_BIN=os.environ["WIRED_OLD_BIN"]):
            server = self.start_server({"attachments": None, "address": ["127.0.0.1", "::1"]}, boss=BOSS)
            console = self.console(server, login="boss")
            self.wait_permissions(console, "accounts", "ban", "createAccount", "deleteAccount", "kick", "personDetails")
            guest, far = self.login(server, nick="Pike"), self.login(server, nick="Perch", ends=self.OTHER_ADDRESS)
            console.wait("joined", lambda person: person["nick"] == "Perch")
            self.assertEqual("::1", console.order("/info Perch")["person"]["address"])
            console.order("/kick Pike Bye")
            guest.wait_closed()
            self.assertIsNone(console.order("/ban Perch")["isBanned"])
            far.wait_closed()
            for order in ("/bans", "/pages", "/applications", "/details"):
                with self.assertRaisesRegex(RuntimeError, "notPossible"):
                    console.order(order)
            console.order("/create group crew download=yes")
            console.order("/create user zoe password=secret group=crew")
            self.login(server, "zoe", "secret")
            zoe = console.order("/account user zoe")["account"]
            self.assertEqual(("crew", True), (zoe["group"], zoe["hasPassword"]))
            self.assertNotIn("rights", zoe)
            console.order("/change user zoe group= kickUsers=yes downloads=2")
            zoe = console.order("/account user zoe")["account"]
            self.assertEqual(("", True, True, 2), (zoe["group"], zoe["hasPassword"], zoe["privileges"]["kickUsers"], zoe["limits"]["downloads"]))
            self.login(server, "zoe", "secret")
            with self.assertRaisesRegex(RuntimeError, "notPossible"):
                console.order("/change user zoe invite=given")
            with self.assertRaisesRegex(RuntimeError, "refused.*513"):
                console.order("/account user nobody")
            console.order("/remove user zoe")
            console.order("/remove group crew")
            self.assertNotIn("zoe", [account["name"] for account in console.order("/accounts")["accounts"]])


class OldServerTest(MessageTestCase, PrivateChatTestCase):
    """Wired 1.1 stores nothing and has no numbers."""

    def test_chat_and_messages(self):
        with mock.patch.dict(os.environ, WIRED_BIN=os.environ["WIRED_OLD_BIN"]):
            server = self.start_server({"attachments": None})
            friend = self.login(server, "admin")
            console = self.console(server, login="guest", password="")
            self.assertEqual(("1.1", []), (console.server["protocolVersion"], console.server["features"]))
            friend.send("SAY", 1, "Hello")
            self.assertNotIn("id", console.line("Hello"))
            self.assertEqual({}, {key: value for key, value in console.order("Hello back").items() if value})
            self.assertEqual("Hello back", friend.wait_for(300, match=lambda message: message.fields[2] == "Hello back").fields[2])
            self.assertTrue(console.line("Hello back")["isOwn"])
            for number in range(10):
                console.tell("@admin %d" % number)
            self.assertEqual(["%d" % number for number in range(10)], [friend.wait_for(305).fields[1] for _ in range(10)])
            friend.send("MSG", console.server["user"]["number"], "Got them")
            console.wait("message", lambda message: not message["isOwn"])
            self.assertEqual([("admin", True, "%d" % number) for number in range(10)] + [("admin", False, "Got them")], console.messages())
            friend.name = "admin"
            self.check_answers(console, friend)
            with self.assertRaisesRegex(RuntimeError, "notPossible"):
                console.order("/history")
            server.stop()
            console.state("lost")
            server.start()
            console.state("connected")

    def test_private_chats(self):
        with mock.patch.dict(os.environ, WIRED_BIN=os.environ["WIRED_OLD_BIN"]):
            server = self.start_server({"attachments": None})
            friend, other = self.named(self.login(server, "admin"), "admin"), self.named(self.login(server, nick="Pike"), "Pike")
            console = self.console(server, login="guest", password="")
            self.check_chat(console, friend, other)
            self.check_invitations(console, friend)
