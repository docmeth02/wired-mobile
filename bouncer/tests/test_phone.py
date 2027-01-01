"""The whole way: phones with the code of the app, the relay, the program in the container, and servers."""

import base64
import json
import os
import shutil
import signal
import tempfile
import time
import unittest

import client
from test_pictures import PNG, PicturesTestCase, fixture
from test_console import OPERATOR, ApplicantsTestCase
from world import Bouncer, Phone, Program, Proxy, Refused, Relay, wait_until

PART = 192 * 1024


def setUpModule():
    global relay
    relay = Relay()


def tearDownModule():
    relay.close()


class PhoneTestCase(PicturesTestCase):
    def proxy(self):
        proxy = Proxy(relay.port)
        self.addCleanup(proxy.close)
        return proxy

    def bouncer(self, address=None, **options):
        bouncer = Bouncer(address or "ws://127.0.0.1:%d/" % relay.port, **options)
        self.addCleanup(bouncer.close)
        bouncer.program.find(lambda line: "#1~" in line, "the first code")
        return bouncer

    def phone(self, bouncer=None, name="Phone", app="/app", **options):
        """Paired and connected, if there is a bouncer."""
        phone = Phone(app)
        self.addCleanup(phone.close)
        if bouncer:
            phone.pair(bouncer, name, options.pop("relay", None))
            phone.first = phone.connect(**options)
        return phone

    def start_all(self):
        """A server with a member, the bouncer, and a phone that has added the server."""
        server = self.start_pictures(admin=OPERATOR)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        return server, self.pictures(server), bouncer, phone, phone.add(server)

    def upload_from(self, phone, server, content, length=PART):
        for offset in range(0, len(content), length):
            answer = phone.ask("upload", server=server, upload="a picture", offset=offset, total=len(content), data=base64.b64encode(content[offset:offset + length]).decode())
        return answer["picture"]

    def load(self, phone, server, picture, **options):
        content = b""
        while True:
            part = phone.ask("picture", server=server, id=picture["id"], offset=len(content), **options)
            content += base64.b64decode(part["data"])
            if len(content) == part["total"]:
                return content

    def assert_no_gaps(self, phone):
        """Each event has come once and in order."""
        numbers = [line["at"] for line in phone.lines if "event" in line]
        self.assertEqual(list(range(numbers[0], numbers[0] + len(numbers))), numbers)


class ChatTest(PhoneTestCase):
    def test_chat(self):
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        first, second = self.say(member, "first", "second")
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        self.assertEqual(([], [], {}), (phone.first["servers"], phone.first["messages"], phone.first["readMessages"]))
        id = phone.add(server)
        self.assertEqual("first", phone.said("first")["text"])
        history = phone.ask("history", server=id, limit=1)
        self.assertEqual((["second"], second), ([entry["text"] for entry in history["entries"]], history["older"]))
        self.assertEqual(["first"], [entry["text"] for entry in phone.ask("history", server=id, before=second)["entries"]])
        own = phone.ask("say", server=id, text="Grüße 🐧")["entry"]
        entry = phone.said("Grüße 🐧")
        self.assertEqual((own, True, "other"), (entry["id"], entry["isOwn"], entry["login"]))
        phone.ask("say", server=id, text="To you", answering=first)
        self.assertEqual(first, phone.said("To you")["answered"])
        self.assertEqual(0, member.run("SAY", 1, "Back", "reply=%d" % own).code)
        self.assertTrue(phone.said("Back")["isForUser"])
        phone.ask("react", server=id, entry=second, emoji="👍", isAdded=True)
        edited = phone.event("edited", lambda event: event["entries"][0]["id"] == second)["entries"][0]
        self.assertEqual([{"emoji": "👍", "count": 1, "isOwn": True}], edited["reactions"])
        phone.ask("edit", server=id, entry=own, text="Better")
        edited = phone.event("edited", lambda event: event["entries"][0]["id"] == own)["entries"][0]
        self.assertEqual((entry["key"], "Better", True), (edited["key"], edited["text"], edited["isEdited"]))
        phone.ask("delete", server=id, entry=own)
        # It was answered, so something stays in its place.
        self.assertEqual("deleted", phone.event("edited", lambda event: event["entries"][0]["key"] == entry["key"])["entries"][0]["kind"])
        gone = phone.ask("say", server=id, text="Never mind")["entry"]
        key = phone.said("Never mind")["key"]
        phone.ask("delete", server=id, entry=gone)
        self.assertEqual([key], phone.event("removed")["keys"])
        phone.ask("setNick", server=id, text="Pinguin")
        phone.event("personChanged", lambda event: event["person"]["nick"] == "Pinguin")
        phone.ask("setStatus", server=id, text="away")
        phone.event("personChanged", lambda event: event["person"]["status"] == "away")
        self.assert_no_gaps(phone)

    def test_unread(self):
        server, member, bouncer, phone, id = self.start_all()
        numbers = self.say(member, "one", "two", "three")
        phone.event("unread", lambda event: event["count"] == 3)
        phone.ask("read", server=id, place="chat", upTo=numbers[1])
        self.assertEqual(numbers[2], phone.event("unread", lambda event: event["count"] == 1)["first"])

    def test_who_comes_and_goes(self):
        server, member, bouncer, phone, id = self.start_all()
        self.say(member, "before")
        before = phone.said("before")["key"]

        def happened(kind):
            return phone.event("happened", lambda event: event["happening"]["kind"] == kind)["happening"]

        phone.ask("setNick", server=id, text="Pinguin")
        renamed = happened("renamed")
        self.assertEqual(("Pinguin", before), (renamed["newNick"], renamed["after"]))
        guest = self.pictures(server, "guest")
        joined = happened("joined")
        self.assertEqual(("guest", before), (joined["nick"], joined["after"]))
        self.say(member, "after")
        after = phone.said("after")["key"]
        guest.close()
        left = happened("left")
        self.assertEqual(("guest", after), (left["nick"], left["after"]))
        phone.ask("disconnect", server=id)
        phone.event("server", lambda event: event["server"]["state"]["kind"] == "off")
        phone.ask("connect", server=id)
        phone.connected(id)
        # Nobody has come or gone only because this connection was away.
        self.say(member, "again")
        phone.said("again")
        told = [event["happening"] for event in phone.events if event["event"] == "happened"]
        self.assertEqual(["renamed", "joined", "left"], [happening["kind"] for happening in told])
        # A phone that comes later gets the same.
        self.assertEqual(told, phone.connect()["servers"][0]["happenings"])

    def test_errors(self):
        server, member, bouncer, phone, id = self.start_all()
        number = self.say(member, "mine")
        with self.assertRaises(Refused) as refused:
            phone.ask("edit", server=id, entry=number, text="yours")
        self.assertEqual(("refused", 516), (refused.exception.code, refused.exception.error["number"]))
        phone.ask("disconnect", server=id)
        phone.event("server", lambda event: event["server"]["state"]["kind"] == "off")
        with self.assertRaises(Refused) as refused:
            phone.ask("say", server=id, text="x")
        self.assertEqual("notConnected", refused.exception.code)
        phone.ask("connect", server=id)
        phone.connected(id)
        phone.ask("changeServer", server=id, password="wrong")
        phone.event("server", lambda event: event["server"]["state"]["kind"] == "refused")
        phone.ask("changeServer", server=id, password="secret")
        phone.connected(id)

    def test_several_servers(self):
        server, member, bouncer, phone, id = self.start_all()
        other = self.start_pictures()
        second = phone.add(other)
        guest = phone.add(other, login="", password="", nick="Visitor")
        self.say(member, "here")
        self.assertEqual(id, phone.event("said", lambda event: event["entries"][0]["text"] == "here")["server"])
        phone.ask("say", server=guest, text="from a guest")
        phone.event("said", lambda event: event["server"] == second and event["entries"][0]["text"] == "from a guest")
        phone.ask("removeServer", server=second)
        self.assertEqual(second, phone.event("serverRemoved")["server"])
        wait_until(lambda: not any(second in name for name in os.listdir(bouncer.path("data"))), "the end of its files")


class ReliabilityTest(PhoneTestCase):
    def test_restart(self):
        """The pairing, the servers and the name stay, and everything else begins anew."""
        server, member, bouncer, phone, id = self.start_all()
        phone.ask("rename", name="At home")
        epoch = next(line["epoch"] for line in phone.lines if "epoch" in line)
        self.say(member, "before")
        phone.said("before")
        self.assertEqual(0, bouncer.stop())
        self.say(member, "during")
        bouncer.start()
        self.assertNotIn("#1~", "\n".join(bouncer.program.lines))
        welcome = phone.wait(lambda line: "welcome" in line, "the new greeting", timeout=60)["welcome"]
        self.assertNotEqual(epoch, welcome["epoch"])
        self.assertEqual("At home", welcome["bouncer"]["name"])
        snapshot = phone.snapshot()
        self.assertEqual([id], [server["id"] for server in snapshot["servers"]])
        if snapshot["servers"][0]["state"]["kind"] != "connected":
            phone.connected(id)
        first = [entry["text"] for entry in snapshot["servers"][0]["lines"]]
        wait_until(lambda: "during" in first + phone.texts, "what was said meanwhile")
        phone.ask("say", server=id, text="again")
        phone.said("again")

    def test_crash(self):
        """What was answered is on the disk."""
        server, member, bouncer, phone, id = self.start_all()
        bouncer.kill()
        bouncer.start()
        self.assertEqual([id], [server["id"] for server in phone.wait(lambda line: "snapshot" in line, "a snapshot", 60)["snapshot"]["servers"]])

    def test_damaged_files(self):
        server, member, bouncer, phone, id = self.start_all()
        self.assertEqual(0, member.run("MSG", phone.user, "Hi").code)
        phone.message("Hi")
        bouncer.stop()
        for name, is_missing in (("data/devices.sealed", False), ("data/mailbox.sealed", False), ("data/identity.sealed", False), ("data/identity.sealed", True), ("key/key", False), ("key/key", True)):
            with open(bouncer.path(name), "rb") as file:
                content = file.read()
            os.unlink(bouncer.path(name))
            if not is_missing:
                with open(bouncer.path(name), "wb") as file:
                    file.write(content[:-1])
            before = sorted(os.listdir(bouncer.path("data")))
            result = bouncer.run()
            self.assertEqual((1, ""), (result.returncode, result.stdout), name)
            self.assertIn(name, result.stderr)
            self.assertIn("Nothing was changed", result.stderr)
            self.assertEqual(before, sorted(os.listdir(bouncer.path("data"))))
            with open(bouncer.path(name), "wb") as file:
                file.write(content)
        bouncer.start()
        self.assertIn("Phone", bouncer.run("devices").stdout)

    def test_once(self):
        """The answer gets lost with the way, and the same question comes again on the next one."""
        server, member, bouncer, phone, id = self.start_all()
        for index in range(10):
            name = "00000000-0000-4000-8000-%012d" % index
            body = {"do": "say", "server": id, "text": "once %d" % index}
            phone.begin("say", message={"kind": "ask", "id": name, "body": body})
            if index % 2:
                phone.do("cut")
            self.assertIn("entry", phone.do("ask", id=name, body=body))
        phone.said("once 9")
        self.assertEqual(["once %d" % index for index in range(10)], [entry["text"] for entry in phone.ask("history", server=id)["entries"]])
        self.assertEqual(["once %d" % index for index in range(10)], phone.texts)

    def test_cut_lines(self):
        """Nothing is lost and nothing comes twice, whatever happens to the connections of the phone or of the bouncer."""
        near, far = self.proxy(), self.proxy()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer(far.address)
        phone = self.phone(bouncer, relay=near.address)
        id = phone.add(server)
        asked = []
        known = 0

        def greetings():
            return sum("welcome" in line for line in phone.lines)

        for index in range(40):
            self.say(member, "theirs %d" % index)
            asked.append(phone.begin("ask", body={"do": "say", "server": id, "text": "mine %d" % index}))
            if index % 8 == 1:
                # The others may come while the phone still looks for a way.
                wait_until(lambda: greetings() > known, "a new way")
                known = greetings()
            if index % 4 == 1:
                near.cut()
            if index % 20 == 9:
                far.cut()
            time.sleep(0.15)
        for number in asked:
            self.assertIn("entry", phone.end(number, 60))
        for kind in ("theirs", "mine"):
            wait_until(lambda: "%s 39" % kind in phone.texts, "the last line")
            self.assertEqual(["%s %d" % (kind, index) for index in range(40)], [text for text in phone.texts if text.startswith(kind)])
        self.assert_no_gaps(phone)
        self.assertGreater(greetings(), 5)

    def test_silent_way(self):
        """A way that is open but lets nothing through any more is replaced."""
        near = self.proxy()
        server = self.start_pictures(admin=OPERATOR)
        bouncer = self.bouncer()
        phone = self.phone(bouncer, relay=near.address)
        id = phone.add(server)
        near.is_frozen = True
        number = phone.begin("ask", body={"do": "say", "server": id, "text": "through"})
        time.sleep(6)
        near.is_frozen = False
        near.cut()
        self.assertIn("entry", phone.end(number))
        self.assertEqual("through", phone.said("through")["text"])
        self.assert_no_gaps(phone)

    def test_direct_way(self):
        """By WebRTC, which the relay introduces. When it ends, the relay takes over, and the other way round."""
        server = self.start_pictures(admin=OPERATOR)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        self.assertEqual("stun:127.0.0.1:9", phone.bouncer["webRTC"])
        phone.do("close")
        phone.connect(only=("direct", "detour"))
        phone.wait(lambda line: line.get("way") == "direct", "the direct way", timeout=40)
        id = phone.add(server)
        content = PNG + os.urandom(1_000_000)
        picture = self.upload_from(phone, id, content)
        phone.ask("say", server=id, text="Look", pictures=[picture["id"]])
        self.assertEqual(content[:8], self.load(phone, id, picture)[:8])
        for index in range(20):
            phone.ask("say", server=id, text="direct %d" % index)
        # A second line would only need memory. A channel for a request is another thing.
        self.assertEqual([False, True], [phone.do("openChannel", name=name)["isOpen"] for name in ("line", "request")])
        self.assertIn("entry", phone.ask("say", server=id, text="after the second line"))
        phone.do("cut")
        self.assertIn("entry", phone.ask("say", server=id, text="after the cut"))
        phone.said("after the cut")
        self.assert_no_gaps(phone)


    def test_removed_from_direct_way(self):
        """The bouncer ends the connection, also when the phone doesn't."""
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        phone.do("close")
        phone.connect(only=("direct", "detour"))
        phone.wait(lambda line: line.get("way") == "direct", "the direct way", timeout=40)
        self.assertGreater(bouncer.direct_connections(), 0)
        phone.process.send_signal(signal.SIGSTOP)
        self.addCleanup(phone.process.send_signal, signal.SIGCONT)
        self.assertEqual("Phone was removed.\n", bouncer.run("remove", bouncer.run("devices").stdout.split()[0]).stdout)
        wait_until(lambda: not bouncer.direct_connections(), "the end of the connection", timeout=5)


@unittest.skipUnless(os.path.exists("/app/iroh"), "needs iroh in the bouncer and the app, and the network of iroh")
class IrohTest(PhoneTestCase):
    def test_iroh(self):
        server = self.start_pictures(admin=OPERATOR)
        bouncer = self.bouncer(WIRED_MOBILE_WAYS="relay,iroh")
        bouncer.program.find(lambda line: "by iroh" in line, "iroh", timeout=60)
        phone = self.phone()
        phone.pair(bouncer)
        phone.connect(only=("slowDetour",))
        id = phone.add(server)
        # In small parts, as the app does on a slow way.
        picture = self.upload_from(phone, id, PNG + os.urandom(300_000), length=32 * 1024)
        phone.ask("say", server=id, text="Look", pictures=[picture["id"]])
        self.assertTrue(self.load(phone, id, picture, length=32 * 1024).startswith(PNG[:8]))
        for index in range(20):
            phone.ask("say", server=id, text="slow %d" % index)
        wait_until(lambda: "slow 19" in phone.texts, "the last line")
        self.assert_no_gaps(phone)
        # Many who are not paired neither fill the log nor take the place of the phone.
        lines = len(bouncer.program.lines)
        stranger = self.phone()
        stranger.bouncer = {**phone.bouncer, "token": base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")}
        stranger.do("connect", bouncer=stranger.bouncer, only=("slowDetour",))
        stranger.wait(lambda line: "rejected" in line, "the refusal", timeout=40)
        time.sleep(10)
        self.assertIn("entry", phone.ask("say", server=id, text="still here"))
        # That somebody was not paired, and that a connection has failed before it was known whose it is. Each is said once.
        news = bouncer.program.lines[lines:]
        self.assertEqual(len(set(news)), len(news), news)
        self.assertLessEqual(len(news), 2, news)


class MessagesTest(PhoneTestCase):
    def test_two_phones(self):
        server, member, bouncer, first, id = self.start_all()
        second = self.phone(bouncer, "Second")
        self.assertEqual(0, member.run("MSG", first.user, "Hi").code)
        messages = [phone.message("Hi") for phone in (first, second)]
        self.assertEqual(messages[0], messages[1])
        message = messages[0]
        self.assertEqual((id, "message", False, "member"), (message["server"], message["kind"], message["isOwn"], message["person"]["login"]))
        second.ask("send", server=id, conversation=message["conversation"], text="And you")
        self.assertEqual("And you", member.wait_for(305).fields[1])
        for phone in (first, second):
            answer = phone.message("And you")
            self.assertEqual((message["conversation"], True, message["mail"] + 1), (answer["conversation"], answer["isOwn"], answer["mail"]))
        last = message["mail"] + 1
        first.ask("readMessages", conversation=message["conversation"], upTo=last)
        self.assertEqual(last, second.event("messagesRead")["upTo"])
        # Both are kept until the second phone has them as well.
        first.ask("stored", upTo=last)
        second.do("close")
        snapshot = second.connect()
        self.assertEqual(["Hi", "And you"], [message["text"] for message in snapshot["messages"]])
        self.assertEqual({message["conversation"]: last}, snapshot["readMessages"])
        second.ask("stored", upTo=last)
        second.do("close")
        self.assertEqual([], second.connect()["messages"])
        # After a new start, the numbers go on.
        bouncer.restart()
        user = first.again(id)["user"].rsplit("-", 1)[1]
        self.assertEqual(0, member.run("MSG", user, "Later").code)
        self.assertGreater(first.message("Later")["mail"], last)

    def test_member_twice(self):
        """One conversation, but each message goes where it was meant."""
        server, member, bouncer, phone, id = self.start_all()
        again = self.pictures(server)
        person = phone.event("joined", lambda event: event["person"]["login"] == "member")["person"]
        for text, receiver in (("To the second", again), ("To the first", member)):
            if receiver is member:
                self.assertEqual(0, member.run("MSG", phone.user, "Here").code)
                person = phone.message("Here")["person"]
            phone.ask("send", server=id, conversation=person["conversation"], person=person["id"], text=text)
            self.assertEqual(text, receiver.wait_for(305).fields[1])
            self.assertEqual(person["conversation"], phone.message(text)["conversation"])

    def test_guest(self):
        server, member, bouncer, phone, id = self.start_all()
        guest = self.pictures(server, "guest")
        person = phone.event("joined", lambda event: event["person"]["login"] == "guest")["person"]
        self.assertNotIn("conversation", person)
        phone.ask("send", server=id, person=person["id"], text="Hello")
        self.assertEqual("Hello", guest.wait_for(305).fields[1])
        conversation = phone.event("personChanged")["person"]["conversation"]
        self.assertEqual(conversation, phone.message("Hello")["conversation"])
        phone.ask("send", server=id, conversation=conversation, text="Again")
        self.assertEqual("Again", guest.wait_for(305).fields[1])
        guest.close()
        phone.event("left")
        with self.assertRaises(Refused) as refused:
            phone.ask("send", server=id, conversation=conversation, text="Gone")
        self.assertEqual("personIsGone", refused.exception.code)


class MailboxTestCase(PhoneTestCase):
    def start_two(self, **options):
        """The second phone is paired, but away."""
        self.server = self.start_pictures(admin=OPERATOR)
        self.member = self.pictures(self.server)
        self.box = self.bouncer(**options)
        self.first = self.phone(self.box, "First")
        self.id = self.first.add(self.server)
        self.second = self.phone(self.box, "Second")
        self.second.do("close")
        self.user = self.first.user

    def write(self, text):
        self.assertEqual(0, self.member.run("MSG", self.user, text).code)

    def begin_again(self, stop=None):
        """After that, others reach the user under another number."""
        (stop or self.box.stop)()
        self.box.start()
        self.user = self.first.again(self.id)["user"].rsplit("-", 1)[1]

    def kept_for(self, phone):
        """What a phone gets that comes back. It doesn't confirm it."""
        snapshot = phone.connect()
        phone.do("close")
        return [message["text"] for message in snapshot["messages"]]

    def size(self):
        return os.path.getsize(self.box.path("data", "mailbox.sealed"))


class MailboxTest(MailboxTestCase):
    """Private messages are only in the bouncer, so it must not lose them until all phones have them."""

    def test_nobody_there(self):
        """A message while no phone is connected, and a new start."""
        self.start_two()
        self.first.do("close")
        self.write("in the night")
        wait_until(lambda: os.path.exists(self.box.path("data", "mailbox.sealed")), "the file")
        self.box.restart()
        for phone in (self.first, self.second):
            message, = phone.connect()["messages"]
            self.assertEqual(("in the night", "member"), (message["text"], message["person"]["login"]))
            phone.ask("stored", upTo=message["mail"])
            phone.do("close")
            self.assertEqual([], self.kept_for(phone))
            self.assertFalse(any(event["event"] == "message" for event in phone.events))
        self.box.restart()
        self.assertEqual([[], []], [self.kept_for(phone) for phone in (self.first, self.second)])

    def test_kill(self):
        """Whatever a phone has heard of is on the disk, also what it has sent itself."""
        self.start_two()
        # So many that a write takes long enough to be interrupted.
        before = ["before %d" % index for index in range(2_000)]
        for text in before:
            self.write(text)
        self.write("0")
        conversation = self.first.message("0", timeout=60)["conversation"]
        for index in range(1, 9):
            if index % 2:
                self.first.ask("send", server=self.id, conversation=conversation, text=str(index))
            else:
                self.write(str(index))
                self.first.message(str(index))
            self.begin_again(self.box.kill)
        self.assertEqual(before + [str(index) for index in range(9)], self.kept_for(self.second))

    def test_each_phone(self):
        """One has it, one doesn't, and one was paired later. What was read stays as well."""
        self.start_two()
        self.write("one")
        message = self.first.message("one")
        self.first.ask("stored", upTo=message["mail"])
        self.first.ask("readMessages", conversation=message["conversation"], upTo=message["mail"])
        third = self.phone(self.box, "Third")
        self.assertEqual([], third.first["messages"])
        third.do("close")
        self.first.do("close")
        self.box.restart()
        self.assertEqual([[], ["one"], []], [self.kept_for(phone) for phone in (self.first, self.second, third)])
        self.assertEqual({message["conversation"]: message["mail"]}, third.connect()["readMessages"])

    def test_removed(self):
        """Nothing stays of what waited for a phone, or came from a server, that is gone."""
        self.start_two()
        large = "large " * 3_000
        self.write(large)
        self.first.ask("stored", upTo=self.first.message(large)["mail"])
        self.assertGreater(self.size(), len(large))
        self.box.run("remove", self.box.run("devices").stdout.splitlines()[1].split()[0])
        wait_until(lambda: self.size() < 2_000, "the end of the message")
        self.assertIn("First", self.box.run("devices").stdout)
        self.write(large)
        self.first.message(large)
        self.assertGreater(self.size(), len(large))
        self.first.ask("removeServer", server=self.id)
        wait_until(lambda: self.size() < 2_000, "the end of the message")
        self.box.restart()
        self.assertEqual([], self.kept_for(self.first))

    def test_clock(self):
        """It goes back by two days, and later the thirty days are over."""
        self.start_two()
        self.box.set_clock("+2d")
        self.begin_again()
        self.write("the day after tomorrow")
        late = self.first.message("the day after tomorrow")["mail"]
        self.assertGreater(late, (time.time() + 86_400) * 1_000)
        self.box.set_clock(None)
        self.begin_again()
        self.write("now")
        self.assertGreater(self.first.message("now")["mail"], late)
        self.assertEqual(["the day after tomorrow", "now"], self.kept_for(self.second))
        self.box.set_clock("+31d")
        self.begin_again()
        self.assertEqual(["the day after tomorrow"], self.kept_for(self.second))
        self.box.set_clock("+33d")
        self.begin_again()
        self.assertEqual([], self.kept_for(self.second))

    def fill_disk(self):
        """Returns the file that can be emptied again."""
        filler = "/small/filler"
        self.addCleanup(os.unlink, filler)
        with open(filler, "wb", buffering=0) as file:
            try:
                while file.write(bytes(1_000)):
                    pass
            except OSError:
                pass    # it is full now
        return filler

    def remove_on_full_disk(self):
        """Returns the id of the phone that was removed, and the file that can be emptied again."""
        self.start_two(disk="/small")
        filler = self.fill_disk()
        id = next(line.split()[0] for line in self.box.run("devices").stdout.splitlines() if "First" in line)
        self.assertNotIn("was removed", self.box.run("remove", id).stdout)
        self.first.wait(lambda line: "rejected" in line, "the end", timeout=30)
        self.assertNotIn("First", self.box.run("devices").stdout)
        return id, filler

    def assert_stays_removed(self):
        self.box.kill()
        self.box.start()
        self.assertNotIn("First", self.box.run("devices").stdout)
        self.assertIn("Second", self.box.run("devices").stdout)

    @unittest.skipUnless(os.path.ismount("/small"), "needs a small disk")
    def test_removed_on_full_disk(self):
        """The phone is locked out all the same, and whoever has removed it hears that it could not be stored, until it is."""
        id, filler = self.remove_on_full_disk()
        self.assertNotIn("was removed", self.box.run("remove", id).stdout)
        os.truncate(filler, 0)
        self.assertEqual("First was removed.\n", self.box.run("remove", id).stdout)
        self.assertIn("no phone with this id", self.box.run("remove", id).stderr)
        self.assert_stays_removed()

    @unittest.skipUnless(os.path.ismount("/small"), "needs a small disk")
    def test_removal_is_stored_later(self):
        """Also if nobody asks for it again."""
        _, filler = self.remove_on_full_disk()
        os.truncate(filler, 0)
        self.box.program.find(lambda line: "without the removed phones is stored" in line, "the next try", timeout=70)
        self.assert_stays_removed()

    @unittest.skipUnless(os.path.ismount("/small"), "needs a small disk")
    def test_full_disk(self):
        self.start_two(disk="/small")
        filler = self.fill_disk()
        for text in ("one", "two", "three"):
            self.write(text)
            self.first.message(text)
        self.assertEqual(1, self.box.log.count("can't be stored"), self.box.log)
        self.assertIn("No space left", self.box.log)
        self.assertFalse(os.path.exists(self.box.path("data", "mailbox.sealed.new")))
        os.truncate(filler, 0)
        # It tries again by itself, once a minute.
        self.box.program.find(lambda line: "stored again" in line, "the next try", timeout=70)
        self.box.kill()
        self.box.start()
        self.assertEqual(["one", "two", "three"], self.kept_for(self.second))

    def test_too_many(self):
        """The oldest have to go, which the log says once."""
        self.start_two()
        for index in range(150):
            self.write("%d %s" % (index, "x" * 19_900))
        self.first.message("149 " + "x" * 19_900)
        self.assertEqual(1, self.box.log.count("had to go"))
        self.begin_again()
        kept = [int(text.split()[0]) for text in self.kept_for(self.second)]
        self.assertEqual(list(range(150 - len(kept), 150)), kept)
        self.assertGreater(len(kept), 120)
        self.assertLess(self.box.memory(), 200)


class PrivateChatTest(MailboxTestCase):
    """No server stores private chats either, and they end with the connection."""

    def begin(self):
        """A chat with the member. Returns its name, and its number on the server."""
        chat = self.first.ask("beginChat", server=self.id, people=[self.person("member")])["chat"]
        cid, _ = self.member.wait_for(331).fields
        self.assertEqual(0, self.member.run("JOIN", cid).code)
        self.first.line("joined")
        return chat, cid

    def person(self, login):
        """As the first phone knows them now."""
        return wait_until(lambda: self.known(login), login)

    def known(self, login):
        """After a new start everybody has another identifier, and the people come only after their server."""
        connection = ""
        for line in reversed(self.first.lines):
            event = line.get("event", {})
            servers = line.get("snapshot", {}).get("servers", [])
            people = [person for server in servers for person in server["people"]] + event.get("people", []) + ([event["person"]] if event.get("event") == "joined" else [])
            for server in servers + [event.get("server")]:
                if isinstance(server, dict) and "user" in server:
                    connection = connection or server["user"].rsplit("-", 1)[0]
            for person in people:
                if person["login"] == login:
                    return person["id"] if person["id"].startswith(connection) else None

    def say_there(self, cid, text):
        self.assertEqual(0, self.member.run("SAY", cid, text).code)

    @staticmethod
    def lines(snapshot):
        return [line["text"] or line["kind"] for line in snapshot["chatLines"]]

    def test_restart(self):
        """Lines that a phone lacks survive a new start, and the chat has ended then."""
        self.start_two()
        chat, cid = self.begin()
        self.say_there(cid, "one")
        one = self.first.line("one")
        self.assertEqual((chat, "said", "member", False), (one["conversation"], one["kind"], one["person"]["login"], one["isOwn"]))
        self.first.ask("stored", upTo=one["mail"], withChats=True)
        self.first.ask("readMessages", conversation=chat, upTo=one["mail"])
        self.assertEqual({}, self.first.ask("send", server=self.id, chat=chat, text="two"))
        self.assertTrue(self.first.line("two")["isOwn"])

        there = self.second.connect()
        self.second.do("close")
        self.assertEqual(["joined", "one", "two"], self.lines(there))
        self.assertEqual({chat: one["mail"]}, there["readMessages"])
        body, = there["chats"]
        self.assertEqual((chat, self.id, 2), (body["id"], body["server"], body["count"]))
        self.assertEqual([("other", True), ("member", False)], [(person["login"], person["isOwn"]) for person in body["people"]])
        self.assertNotIn("ended", body)

        for stop in (self.box.stop, self.box.kill):
            self.begin_again(stop)
            snapshot = self.second.connect()
            self.second.do("close")
            self.assertEqual(["joined", "one", "two", "ended"], self.lines(snapshot))
            ended, = snapshot["chats"]
            self.assertEqual("restarted", ended["ended"]["reason"])
            self.assertEqual(["other", "member"], [person["login"] for person in ended["people"]])
            self.assertEqual("restarted", snapshot["chatLines"][-1]["reason"])
        self.assertEqual([], snapshot["messages"])
        # The first phone has had all but the end, and nothing comes twice.
        own = [event["line"]["text"] or event["line"]["kind"] for event in self.first.events if event["event"] == "chatLine"]
        self.assertEqual(["joined", "one", "two"], own[:3])
        self.first.do("close")
        self.assertEqual(["two", "ended"], self.lines(self.first.connect()))
        for phone in (self.first, self.second):
            phone.do("close")
            phone.connect()
            phone.ask("stored", upTo=snapshot["chatLines"][-1]["mail"], withChats=True)
            phone.do("close")
        self.box.restart()
        self.assertEqual(([], []), (self.second.connect()["chats"], self.first.connect()["chatLines"]))

    def test_kill(self):
        """What a phone has heard of a chat is on the disk, also when the end comes at any time."""
        self.start_two()
        for index in range(4):
            chat, cid = self.begin()
            self.first.ask("send", server=self.id, chat=chat, text="own %d" % index)
            self.say_there(cid, "theirs %d" % index)
            self.first.line("theirs %d" % index)
            self.begin_again(self.box.kill)
            self.member.pending.clear()
        self.assertEqual([text for index in range(4) for text in ("joined", "own %d" % index, "theirs %d" % index, "ended")], self.lines(self.second.connect()))

    def test_invited(self):
        """Both ways of answering, who declines, and the end by leaving."""
        self.start_two()
        self.second.connect()
        user = self.user
        chats = [self.member.request("PRIVCHAT", reply=330).fields[0] for _ in range(2)]
        for cid in chats:
            self.member.run("INVITE", user, cid)
        invitations = self.second.event("invitations", lambda event: len(event["invitations"]) == 2)["invitations"]
        self.assertEqual(["member"] * 2, [invitation["person"]["login"] for invitation in invitations])
        self.second.ask("declineInvitation", server=self.id, invitation=invitations[0]["id"])
        self.assertEqual([chats[0], user], self.member.wait_for(332).fields)
        self.second.ask("joinChat", server=self.id, invitation=invitations[1]["id"])
        chat = invitations[1]["id"]
        # The other phone is in it as well, and hears that nothing waits for an answer any more.
        self.first.event("invitations", lambda event: not event["invitations"])
        self.assertEqual(2, self.first.event("chat", lambda event: event["chat"]["id"] == chat)["chat"]["count"])
        self.pictures(self.server, "admin")
        self.first.event("joined", lambda event: event["person"]["login"] == "admin")
        self.first.ask("invite", server=self.id, chat=chat, people=[self.person("admin")])
        self.first.ask("send", server=self.id, chat=chat, text="waves", isAction=True)
        action = self.second.line("waves")
        self.assertEqual(("action", True), (action["kind"], action["isOwn"]))
        self.first.ask("leaveChat", server=self.id, chat=chat)
        for phone in (self.first, self.second):
            last = phone.line("ended")
            self.assertEqual(("left", chat), (last["reason"], last["conversation"]))
            self.assertNotIn("person", last)
            ended = phone.event("chat", lambda event: "ended" in event["chat"])["chat"]
            self.assertEqual(("left", ["other", "member"]), (ended["ended"]["reason"], sorted((person["login"] for person in ended["people"]), reverse=True)))
        with self.assertRaises(Refused) as refused:
            self.first.ask("send", server=self.id, chat=chat, text="too late")
        self.assertEqual("notPossible", refused.exception.code)

    def test_lost(self):
        self.start_two()
        chat, cid = self.begin()
        self.server.stop()
        self.assertEqual("lost", self.first.line("ended")["reason"])
        self.assertEqual("lost", self.second.connect()["chats"][0]["ended"]["reason"])

    def test_old_app(self):
        """An app that doesn't know private chats says less, so nothing goes that it has not had."""
        self.start_two()
        chat, cid = self.begin()
        self.say_there(cid, "in the chat")
        self.write("to the user")
        mail = self.first.message("to the user")["mail"]
        for phone in (self.first, self.second):
            phone.do("close")
            phone.connect()
            phone.ask("stored", upTo=mail)
            phone.do("close")
        self.box.restart()
        for phone in (self.first, self.second):
            snapshot = phone.connect()
            self.assertEqual(([], ["joined", "in the chat", "ended"]), (snapshot["messages"], self.lines(snapshot)))


class ContentsTest(PhoneTestCase):
    def test_pictures(self):
        server, member, bouncer, phone, id = self.start_all()
        content = PNG + os.urandom(700_000)
        number = self.attach(server, member, content)
        self.show(member, number)
        picture = phone.said("Look")["pictures"][0]
        self.assertEqual((int(number), "png", len(content)), (picture["id"], picture["format"], picture["size"]))
        self.assertEqual(content, self.load(phone, id, picture))
        self.assertEqual(content, self.load(phone, id, picture, length=100_000))
        own = self.upload_from(phone, id, PNG)
        phone.ask("say", server=id, text="Mine", pictures=[own["id"]])
        self.assertEqual([own["id"]], [picture["id"] for picture in phone.said("Mine")["pictures"]])
        self.assertTrue(self.load(phone, id, own).startswith(b"\x89PNG"))

    def test_boards(self):
        server, member, bouncer, phone, id = self.start_all()
        admin = self.extended(server, "admin", "secret")
        board = int(self.create(admin, "Plans"))
        phone.event("boards", lambda event: any(one["id"] == board and one["canBeginTopics"] for one in event["boards"]))
        topic = phone.ask("beginTopic", server=id, board=board, title="Fish", text="Which?")["entry"]
        reply = int(self.write(member, "t%d" % topic, "Herring"))
        notice = phone.event("posted")
        self.assertEqual((board, topic, reply), (notice["board"], notice["topic"], notice["entry"]))
        listed = phone.ask("topics", server=id, board=board)["topics"]
        self.assertEqual([("Fish", topic, 1, "Which?")], [(one["title"], one["first"]["id"], one["replyCount"], one["first"]["text"]) for one in listed])
        entry, = phone.ask("replies", server=id, topic=topic)["entries"]
        self.assertEqual(("Herring", "member", True, "post"), (entry["text"], entry["login"], entry["isForUser"], entry["kind"]))
        phone.ask("reply", server=id, topic=topic, text="Good", answering=reply)
        self.assertEqual(["Herring", "Good"], [entry["text"] for entry in phone.ask("replies", server=id, topic=topic)["entries"]])
        phone.ask("read", server=id, place="topic", id=topic, upTo=reply)
        phone.event("boards", lambda event: any(one["id"] == board and one["unreadCount"] == 0 for one in event["boards"]))
        picture = self.upload_from(phone, id, PNG)
        phone.ask("reply", server=id, topic=topic, text="Look", pictures=[picture["id"]])
        # After a new start, the phone knows more of the picture than the bouncer.
        bouncer.restart()
        phone.again(id)
        with self.assertRaises(Refused) as refused:
            phone.ask("picture", server=id, id=picture["id"])
        self.assertEqual("notPossible", refused.exception.code)
        self.assertEqual("png", phone.ask("picture", server=id, id=picture["id"], size=picture["size"])["format"])
        self.assertTrue(self.load(phone, id, picture, size=picture["size"]).startswith(PNG[:8]))

    def test_icons(self):
        """Of somebody who is there, and of a member who has gone."""
        server, member, bouncer, phone, id = self.start_all()
        self.assertEqual(0, member.run("SETPROFILE", "image=" + base64.b64encode(PNG).decode()).code)
        self.say(member, "Look at me")
        member.close()
        phone.event("left")
        phone.ask("disconnect", server=id)
        bouncer.restart()
        phone.snapshot()
        phone.ask("connect", server=id)
        phone.connected(id)
        entry = wait_until(lambda: next((entry for entry in phone.ask("history", server=id)["entries"] if entry.get("icon")), None), "the icon")
        icon = phone.ask("icon", server=id, icon=entry["icon"])
        self.assertTrue(base64.b64decode(icon["data"]).startswith(b"\x89PNG"))
        self.assertEqual("png", icon["format"])

    def test_own_avatar(self):
        """All servers get it, also after a new start. The profile of the user stays as it is."""
        server, member, bouncer, phone, id = self.start_all()
        second = self.start_pictures()
        guest = self.pictures(second, "guest")
        phone.add(second, login="", password="")
        profile = base64.b64encode(fixture("picture.jpeg")).decode()
        self.assertEqual(0, self.pictures(server, "other").run("SETPROFILE", "image=" + profile).code)
        self.assertEqual({}, phone.ask("setIcon", data=base64.b64encode(PNG).decode()))
        icons = [client.wait_for(340).fields[1] for client in (member, guest)]
        self.assertTrue(base64.b64decode(icons[0]).startswith(PNG[:8]))
        self.assertEqual(icons[0], icons[1])
        own = phone.event("personChanged", lambda event: event["person"].get("icon"))
        self.assertTrue(base64.b64decode(phone.ask("icon", server=own["server"], icon=own["person"]["icon"])["data"]).startswith(PNG[:8]))
        with self.assertRaises(Refused):
            phone.ask("setIcon", data=base64.b64encode(PNG[:8] + b"nothing").decode())
        bouncer.restart()
        for client in (member, guest):
            self.assertEqual(icons[0], client.wait_for(302, match=lambda message: message.fields[10]).fields[10])
        self.assertEqual({}, phone.ask("setIcon", data=base64.b64encode(fixture("picture.jpeg")).decode()))
        for client in (member, guest):
            self.assertNotIn(client.wait_for(340).fields[1], ("", icons[0]))
        self.assertEqual({}, phone.ask("setIcon"))
        for client in (member, guest):
            self.assertEqual("", client.wait_for(340).fields[1])
        answer, = (message for message in member.run("PROFILE", "other").messages if message.code == 371)
        self.assertEqual(profile, answer.attributes["image"])

    def test_avatar_during_login(self):
        server = self.start_pictures()
        guest = self.pictures(server, "guest")
        phone = self.phone(self.bouncer())
        for _ in range(5):
            id = phone.ask("addServer", address="127.0.0.1:%d" % server.port, login="", password="")["server"]
            phone.ask("setIcon", data=base64.b64encode(PNG).decode())
            phone.connected(id)
            guest.wait_for(302, 340, match=lambda message: message.fields[10 if message.code == 302 else 1])
            phone.ask("removeServer", server=id)
            phone.ask("setIcon")

    def test_large_messages(self):
        """A snapshot of almost 4 MB, and one that would be larger and is cut to what fits."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        for index in range(50):
            self.assertEqual(0, member.run("SAY", 1, "%d %s" % (index, '"' * 19_900)).code)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        for count, login in enumerate(("other", "member"), 1):
            phone.add(server, login=login)
            wait_until(lambda: sum(text.startswith("49 ") for text in phone.texts) == count, "the chat")
        for only in ("detour", "direct"):
            phone.do("close")
            snapshot = phone.connect(only=(only,))
            self.assertEqual([50, 50], [len(server["lines"]) for server in snapshot["servers"]])
            self.assertGreater(len(json.dumps(snapshot)), 3_900_000)
        phone.add(server, login="", password="")
        wait_until(lambda: sum(text.startswith("49 ") for text in phone.texts) == 3, "the chat")
        phone.do("close")
        self.assertEqual([10, 10, 10], [len(server["lines"]) for server in phone.connect()["servers"]])
        self.assertLess(bouncer.memory(), 200)


class AccessTest(PhoneTestCase):
    def test_devices(self):
        bouncer = self.bouncer()
        first, second = self.phone(bouncer, "First"), self.phone(bouncer, "Second")
        devices = first.ask("devices")["devices"]
        self.assertEqual([("First", True), ("Second", False)], [(device["name"], device["isThis"]) for device in devices])
        self.assertEqual(devices[0]["id"], next(line["welcome"]["device"] for line in first.lines if "welcome" in line))
        first.ask("removeDevice", id=devices[1]["id"])
        self.assertEqual(["First"], [device["name"] for device in first.event("devices", lambda event: len(event["devices"]) == 1)["devices"]])
        second.wait(lambda line: "rejected" in line, "the end of the way", timeout=40)
        with self.assertRaises(Refused) as refused:
            second.do("call", kind="ways")
        self.assertEqual("unknownDevice", refused.exception.code)
        listed = bouncer.run("devices").stdout
        self.assertIn("First", listed)
        self.assertNotIn("Second", listed)
        self.assertEqual("First was removed.\n", bouncer.run("remove", listed.split()[0]).stdout)
        first.wait(lambda line: "rejected" in line, "the end of the way", timeout=40)
        self.assertEqual("No phone is paired.\n", bouncer.run("devices").stdout)

    def test_codes(self):
        bouncer = self.bouncer()
        link = bouncer.code()
        wrong = link.replace(link.split("~")[1], "AAAAAAAAAA")
        phone = self.phone()
        # More than a user would need, and fewer than the relay stops.
        for _ in range(8):
            with self.assertRaises(Refused) as refused:
                phone.do("pair", link=wrong, name="x")
            self.assertEqual("wrongCode", refused.exception.code)
        attempts = [base64.urlsafe_b64encode(os.urandom(16)).decode().rstrip("=") for _ in range(2)]
        # The answer to the first one was lost.
        paired = [phone.do("pair", link=link, name="x", attempt=attempts[0]) for _ in range(2)]
        self.assertEqual(paired[0], paired[1])
        for attempt in (attempts[1], None):
            with self.assertRaises(Refused) as refused:
                phone.do("pair", link=link, name="x", attempt=attempt)
            self.assertEqual("spentCode", refused.exception.code)
        self.assertEqual(1, len(bouncer.run("devices").stdout.splitlines()))
        self.assertEqual(1, bouncer.log.count("wrong code"))

    def test_early_code(self):
        """Whoever asks for a code before the relay is there keeps it."""
        proxy = self.proxy()
        proxy.is_blocked = True
        bouncer = Bouncer(proxy.address)
        self.addCleanup(bouncer.close)
        bouncer.program.find(lambda line: "no connection to the relay" in line, "the missing relay")
        link = bouncer.code()
        proxy.is_blocked = False
        bouncer.program.find(lambda line: "lets phones in again" in line, "the relay", timeout=60)
        self.assertTrue(self.phone().do("pair", link=link, name="Early")["token"])
        self.assertNotIn("#1~", bouncer.log)

    def test_other_version(self):
        with tempfile.TemporaryDirectory() as folder:
            app = shutil.copytree("/app", os.path.join(folder, "app"))
            path = os.path.join(app, "js/link/line.js")
            with open(path) as file:
                code = file.read()
            os.chmod(path, 0o600)
            with open(path, "w") as file:
                file.write(code.replace("export const versions = [1];", "export const versions = [7];"))
            bouncer = self.bouncer()
            phone = self.phone(app=app)
            phone.pair(bouncer)
            phone.do("connect", bouncer=phone.bouncer, only=("detour",))
            self.assertEqual([1], phone.wait(lambda line: "outdated" in line, "the versions")["outdated"])
            self.assertFalse(any("welcome" in line or "rejected" in line for line in phone.lines))

    def test_hostile_phone(self):
        server, member, bouncer, phone, id = self.start_all()
        healthy = self.phone(bouncer, "Healthy")
        largest = 2 ** 63 - 1
        for body in ({"do": "history", "server": id, "limit": largest}, {"do": "history", "server": id, "before": -1}, {"do": "picture", "server": id, "id": largest},
                     {"do": "picture", "server": id, "id": 1, "offset": largest}, {"do": "upload", "server": id, "upload": "x", "offset": largest, "total": largest, "data": "AAAA"},
                     {"do": "upload", "server": id, "upload": "x", "offset": 0, "total": 2 ** 40, "data": "AAAA"}, {"do": "say", "server": id, "text": "x", "answering": -largest},
                     {"do": "stored", "upTo": largest}, {"do": "read", "server": id, "place": "topic", "id": largest, "upTo": largest}, {"do": "say", "server": "x", "text": ""},
                     {"do": "nothing"}, {}, {"do": ["say"]}, {"do": "say", "server": id, "text": "x" * 200_000}, {"do": "react", "server": id, "entry": 1.5, "emoji": "x", "isAdded": True}):
            with self.assertRaises(Refused, msg=str(body)[:100]):
                phone.do("ask", body=body)
        # What can't be read at all ends the way, and the phone comes again.
        for message in ("[]", "5", '"x"', '{"kind": 5}'):
            count = sum("welcome" in line for line in phone.lines)
            phone.begin("say", message=json.loads(message))
            wait_until(lambda: sum("welcome" in line for line in phone.lines) > count, "a new way")
        phone.do("raw", text=base64.b64encode(os.urandom(100)).decode())
        for index in range(300):
            phone.begin("say", message={"kind": "ask", "id": str(index), "body": {"do": "say", "server": id, "text": "flood"}})
        self.assertEqual(2, len(healthy.ask("devices")["devices"]))
        self.assertIn("entry", healthy.ask("say", server=id, text="still here", timeout=60))
        self.assertIsNone(bouncer.program.process.poll())

    def test_many_requests(self):
        """More at once than are answered are refused, and the phone keeps its connection to the relay."""
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        ends = []
        # So all of them come in the same moment.
        bouncer.program.process.send_signal(signal.SIGSTOP)
        numbers = [phone.begin("call", kind="ways") for _ in range(120)]
        time.sleep(3)
        bouncer.program.process.send_signal(signal.SIGCONT)
        for number in numbers:
            try:
                ends.append(sorted(phone.end(number)))
            except Refused as refused:
                ends.append(refused.code)
        self.assertEqual({"failed", str(["relay", "webRTC"])}, set(map(str, ends)))
        self.assertGreaterEqual(ends.count(["relay", "webRTC"]), 32)
        self.assertIn("relay", phone.do("call", kind="ways"))

    def test_hostile_strangers(self):
        """Nobody without a pairing gets anything, fills the log, or takes the place of a phone."""
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        lines = len(bouncer.program.lines)
        stranger = self.phone()
        code = {key: value for key, value in phone.bouncer.items() if key in ("key", "signingKey", "relay")}
        for content in ({"kind": "ways"}, {"kind": "ways", "as": {**code, "token": "AAAA"}}, {"kind": "connect", "content": {"offer": "x"}}, {"kind": "dance"}):
            with self.assertRaises(Refused):
                stranger.do("call", **{"as": code, **content})
        stranger.bouncer = {**code, "token": base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("="), "pass": base64.urlsafe_b64encode(os.urandom(16)).decode().rstrip("=")}
        stranger.do("connect", bouncer=stranger.bouncer, only=("detour",))
        stranger.wait(lambda line: "rejected" in line, "the refusal")
        time.sleep(5)
        self.assertEqual(1, len(phone.ask("devices")["devices"]))
        self.assertLessEqual(len(bouncer.program.lines) - lines, 2, bouncer.log)
        with self.assertRaises(Refused) as refused:
            phone.do("call", kind="connect", content={"offer": "v=0 nonsense"})
        self.assertEqual("failed", refused.exception.code)

    def test_nothing_secret(self):
        """Neither in the log nor in the files, which only the user can read."""
        server, member, bouncer, phone, id = self.start_all()
        phone.ask("say", server=id, text="a private thought")
        phone.said("a private thought")
        # Another phone doesn't have it yet, so it stays on the disk.
        self.phone(bouncer, "Second").do("close")
        self.assertEqual(0, member.run("MSG", phone.user, "a private message").code)
        phone.message("a private message")
        self.assertTrue(os.path.exists(bouncer.path("data", "mailbox.sealed")))
        phone.ask("changeServer", server=id, password="another secret word")
        phone.event("server", lambda event: event["server"]["state"]["kind"] == "refused")
        everything = bouncer.log.encode()
        for folder, _, names in os.walk(bouncer.folder.name):
            for name in names:
                path = os.path.join(folder, name)
                if name != "control":
                    self.assertEqual(0, os.stat(path).st_mode & 0o077, path)
                    with open(path, "rb") as file:
                        everything += file.read()
        for secret in ("a private thought", "a private message", "another secret word", phone.bouncer["token"], phone.bouncer["pass"]):
            self.assertNotIn(secret.encode(), everything)
        self.assertNotIn("another secret word", "".join(map(str, phone.lines)))


class AdminTestCase(PhoneTestCase, ApplicantsTestCase):
    def start_phone(self, **environment):
        """A server, and a phone whose user can do everything there."""
        self.server = self.start_boss()
        self.box = self.bouncer(**environment)
        self.first = self.phone(self.box)
        self.phone_id = self.box.run("devices").stdout.split()[0]
        return self.first.add(self.server, "boss", nick="Boss")

    def refused(self, *arguments, phone=None, **body):
        with self.assertRaises(Refused) as refused:
            (phone or self.first).ask(*arguments, **body)
        return refused.exception

    def admin(self, match):
        return self.first.wait(lambda line: match(line.get("admin", {})), "what the phone may do")["admin"]

    def person(self, nick):
        return self.first.event("joined", lambda event: event["person"]["nick"] == nick)["person"]["id"]


class ProtectionTest(AdminTestCase):
    def test_permission(self):
        id = self.start_phone()
        self.assertEqual({"isAllowed": False, "isOpen": False, "protection": "none"}, self.first.first["admin"])
        self.assertEqual("adminOff", self.refused("accounts", server=id).code)
        self.assertIn("no admin tasks", self.box.run("devices").stdout)
        self.assertEqual("Phone may do admin tasks now. A PIN or Face ID for them is set up on the phone.\n",
                         self.box.run("admin", self.phone_id, "on").stdout)
        self.admin(lambda admin: admin.get("isOpen"))
        self.assertIn("member", self.first.ask("accounts", server=id)["users"])
        self.first.ask("setProtection", protection="pin", pin="246810")
        self.assertIn("protected by pin", self.box.run("devices").stdout)
        self.assertEqual("locked", self.refused("deletePage", server=id, page=1).code)
        self.assertEqual("Phone has no PIN or Face ID for admin tasks any more.\n", self.box.run("protection", self.phone_id, "off").stdout)
        self.first.ask("deletePage", server=id, page=1)
        self.box.run("admin", self.phone_id, "off")
        self.assertEqual("adminOff", self.refused("deletePage", server=id, page=1).code)
        for arguments in (("admin", self.phone_id), ("admin", self.phone_id, "yes"), ("protection", self.phone_id, "on"), ("admin", "nobody", "on")):
            self.assertNotEqual(0, self.box.run(*arguments).returncode)

    def test_pauses(self):
        """Neither a crash nor a new start nor a second way give more tries, and the pause ends by the clock."""
        id = self.start_phone()
        self.box.run("admin", self.phone_id, "on")
        self.first.ask("setProtection", protection="pin", pin="2468")
        for count in (1, 2, 3):
            wrong = self.refused("unlock", proof={"pin": "1357"})
            self.assertEqual(("wrongPIN", count), (wrong.code, wrong.error["count"]))
        for stop, count in ((self.box.kill, 4), (self.box.stop, 5)):
            stop()
            self.box.start()
            self.first.again(id)
            self.assertEqual(count, self.refused("unlock", proof={"pin": "1357"}).error["count"])
        self.box.kill()
        self.box.start()
        admin = self.first.snapshot()["admin"]
        self.assertEqual((5, False), (admin["wrongPINs"], admin["isOpen"]))
        self.assertAlmostEqual(300, admin["pauseFor"], delta=60)
        paused = self.refused("unlock", proof={"pin": "2468"})
        self.assertEqual(("pause", 5), (paused.code, paused.error["count"]))
        self.box.stop()
        self.box.set_clock("+6m")
        self.box.start()
        self.assertNotIn("pauseFor", self.first.snapshot()["admin"])
        self.first.ask("unlock", proof={"pin": "2468"})
        self.assertEqual(0, self.admin(lambda admin: admin.get("isOpen"))["wrongPINs"])
        for secret in ("2468", "1357"):
            self.assertNotIn(secret, self.box.log)

    def test_passkey(self):
        id = self.start_phone(WIRED_MOBILE_APP="https://app.example:8443/wired/")
        self.box.run("admin", self.phone_id, "on")
        self.first.ask("setProtection", protection="passkey", passkey=self.first.do("makePasskey"))
        self.assertEqual("AQID", self.admin(lambda admin: admin.get("protection") == "passkey")["passkey"])

        def proof(purpose="admin", origin="https://app.example:8443"):
            return self.first.do("usePasskey", challenge=self.first.ask("challenge", purpose=purpose)["challenge"], origin=origin)

        for wrong in (proof("protection"), proof(origin="https://app.example"), proof(origin="https://evil.example:8443")):
            self.assertEqual("proofRefused", self.refused("unlock", proof=wrong).code)
        self.assertEqual("locked", self.refused("liftBan", server=id, ban=1).code)
        self.first.ask("unlock", proof=proof())
        self.first.ask("liftBan", server=id, ban=1)
        self.first.ask("lock")
        self.assertEqual("locked", self.refused("liftBan", server=id, ban=1).code)
        self.first.ask("setProtection", protection="none", proof=proof("protection"))
        self.first.ask("liftBan", server=id, ban=1)


class AdministrationTest(AdminTestCase):
    def start_allowed(self):
        id = self.start_phone()
        self.box.run("admin", self.phone_id, "on")
        return id

    def test_people(self):
        id = self.start_allowed()
        own, = self.first.ask("peopleDetails", server=id)["people"]
        self.assertTrue(own["client"].startswith("Wired Classic"))
        pike = self.login(self.server, "other", "secret", ends=self.OTHER_ADDRESS, nick="Pike")
        person = self.person("Pike")
        details = next(each for each in self.first.ask("peopleDetails", server=id)["people"] if each["person"] == person)
        self.assertAlmostEqual(time.time(), details["onlineSince"], delta=30)
        self.assertEqual("::1", self.first.ask("personDetails", server=id, person=person)["address"])
        self.first.ask("kick", server=id, person=person, text="Bye")
        pike.wait_closed()
        pike = self.login(self.server, "other", "secret", ends=self.OTHER_ADDRESS, nick="Perch")
        self.assertEqual({"isBanned": True}, self.first.ask("ban", server=id, person=self.person("Perch"), text="Spam"))
        self.assertEqual("bans", self.first.event("listChanged")["list"])
        ban, = self.first.ask("bans", server=id)["bans"]
        self.assertEqual(("Perch", "other", "Boss", "boss", "Spam"), tuple(ban[name] for name in ("nick", "login", "byNick", "byLogin", "reason")))
        self.first.ask("liftBan", server=id, ban=ban["id"])
        self.assertEqual({"bans": []}, self.first.ask("bans", server=id))
        self.assertEqual("personIsGone", self.refused("kick", server=id, person=person, text="").code)

    def test_accounts(self):
        id = self.start_allowed()
        changes = {"password": "secret", "group": "crew", "rights": {"invite": "given"}}
        draft = self.first.ask("draftAccount", server=id, kind="user", changes=changes)
        self.assertNotIn("obstacle", draft)
        self.assertEqual({"setting": "given", "automatic": False}, draft["account"]["rights"]["invite"])
        self.first.ask("createAccount", server=id, kind="user", name="zoe", changes=changes)
        self.assertEqual("accounts", self.first.event("listChanged")["list"])
        self.assertEqual({"groups": {"zoe": "crew", "other": ""}}, self.first.ask("accountGroups", server=id, names=["zoe", "other"]))
        changes = {"group": "", "privileges": {"kickUsers": True}, "limits": {"downloadSpeed": 100}}
        self.first.ask("changeAccount", server=id, kind="user", name="zoe", changes=changes)
        account = self.first.ask("account", server=id, kind="user", name="zoe")["account"]
        self.assertEqual((True, True, "", 100, "given"), (account["hasPassword"], account["privileges"]["kickUsers"], account["group"],
                                                          account["limits"]["downloadSpeed"], account["rights"]["invite"]["setting"]))
        zoe = self.phone(self.box, "Second")
        second = zoe.add(self.server, "zoe")
        zoe.event("server", lambda event: event["server"].get("may") == ["kick", "pages"])
        self.assertEqual("adminOff", self.refused("bans", phone=zoe, server=second).code)
        self.first.ask("deleteAccount", server=id, kind="user", name="zoe")
        self.assertEqual({"users": ["admin", "boss", "guest", "member", "other"], "groups": ["crew"]}, self.first.ask("accounts", server=id))
        missing = self.refused("account", server=id, kind="user", name="zoe")
        self.assertEqual(("refused", 513), (missing.code, missing.error["number"]))

    def test_own_password(self):
        """Mobile Access still gets in after a new start."""
        id = self.start_allowed()
        self.first.ask("changeAccount", server=id, kind="user", name="boss", changes={"password": "changed"})
        self.box.restart()
        self.first.again(id)

    def test_waiting(self):
        """Applications and pages, which others may be told of."""
        id = self.start_allowed()
        self.apply(self.server, "Zoe")
        self.assertEqual("applications", self.first.event("listChanged")["list"])
        application, = self.first.ask("applications", server=id)["applications"]
        self.assertEqual(("Zoe", "I am Zoe", "127.0.0.1"), (application["login"], application["text"], application["address"]))
        self.first.ask("decideApplication", server=id, login="Zoe", isAccepted=True)
        self.assertEqual({"applications": []}, self.first.ask("applications", server=id))
        self.assertIn("Zoe", self.first.ask("accounts", server=id)["users"])
        member = self.extended(self.server, "member", "secret", extension=client.EXTENSION)
        self.assertEqual(0, member.run("PAGE", "Help").code)
        self.first.event("listChanged", lambda event: event["list"] == "pages")
        page, = self.first.ask("pages", server=id)["pages"]
        self.assertEqual(("Help", "member"), (page["text"], page["login"]))
        self.first.ask("send", server=id, conversation=page["conversation"], text="What is it?")
        self.assertEqual("What is it?", member.wait_for(305).fields[1])
        self.first.ask("deletePage", server=id, page=page["id"])
        self.assertEqual({"pages": []}, self.first.ask("pages", server=id))


class PushTestCase(PhoneTestCase):
    def service(self):
        service = Program(["node", "/phone/push.mjs", "/push/certificate.pem", "/push/key.pem"])
        self.addCleanup(service.close)
        subscription, _ = service.find(lambda line: "subscription" in line, "the subscription")
        return service, json.loads(subscription)

    def push(self, service, after=0, timeout=25):
        line, after = service.find(lambda line: True, "a push", after, timeout)
        content = json.loads(line)
        self.assertIn("push", content)
        self.assertEqual("aes128gcm", content["encoding"])
        return content["push"], after


class PushTest(PushTestCase, ApplicantsTestCase):
    def test_push(self):
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        self.say(member, "old, for other")
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        id = phone.add(server)
        phone.ask("subscribe", **subscription)
        self.assertEqual(0, member.run("MSG", phone.user, "a private thought").code)
        message = phone.message("a private thought")
        push, after = self.push(service, 1)
        notice = push["notification"]
        self.assertEqual((8030, True), (push["web_push"], push["mutable"]))
        self.assertIn("Test Server", notice["body"])
        self.assertEqual("#/%s/messages/%s" % (id, message["conversation"]), notice["data"]["url"])
        self.assertTrue(notice["navigate"].endswith("/" + notice["data"]["url"]))
        self.assertNotIn("a private thought", json.dumps(push))
        self.assertEqual({}, phone.ask("seen", ids=[notice["data"]["id"]]))
        # Within a minute, more of the same only counts.
        self.assertEqual(0, member.run("MSG", phone.user, "more").code)
        number = self.say(member, "Hey other, look")
        push, after = self.push(service, after)
        self.assertEqual("#/%s/chat" % id, push["notification"]["data"]["url"])
        # Nobody hears of what was read at once, or of what isn't for the user.
        phone.ask("read", server=id, place="chat", upTo=number)
        self.say(member, "Nothing special")
        time.sleep(3)
        self.assertEqual(after, len(service.lines))
        # A reply on a board.
        board = int(self.create(self.extended(server, "admin", "secret"), "Plans"))
        topic = phone.ask("beginTopic", server=id, board=board, title="Fish", text="Which?")["entry"]
        self.write(member, "t%d" % topic, "Herring")
        push, after = self.push(service, after)
        self.assertEqual("#/%s/boards/%d/%d" % (id, board, topic), push["notification"]["data"]["url"])
        # The second message comes when the minute is over.
        push, after = self.push(service, after, 70)
        self.assertEqual("#/%s/messages/%s" % (id, message["conversation"]), push["notification"]["data"]["url"])
        self.assertNotIn("secret-address", bouncer.log)

    def test_application(self):
        """Only for phones that may decide about it, and gone when the list was seen."""
        service, subscription = self.service()
        server = self.start_boss()
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        id = phone.add(server, "boss")
        phone.ask("subscribe", **subscription)

        self.apply(server, "Pike")
        phone.event("listChanged")
        time.sleep(3)
        self.assertEqual(1, len(service.lines))
        bouncer.run("admin", bouncer.run("devices").stdout.split()[0], "on")
        self.apply(server, "Zoe", self.OTHER_ADDRESS)
        push, after = self.push(service, 1)
        self.assertEqual(("Zoe", "Wants an account, Test Server"), (push["notification"]["title"], push["notification"]["body"]))
        self.assertEqual("#/%s/applications" % id, push["notification"]["data"]["url"])

    def test_private_chat(self):
        """An invitation and lines, once for each thing, and nothing of what was answered at once."""
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        phone = self.phone(self.bouncer())
        id = phone.add(server)
        phone.ask("subscribe", **subscription)
        chats = [member.request("PRIVCHAT", reply=330).fields[0] for _ in range(3)]

        def invite(number):
            member.run("INVITE", phone.user, chats[number])
            return phone.event("invitations", lambda event: event["invitations"])["invitations"][0]["id"]

        chat = invite(0)
        push, after = self.push(service, 1)
        notice = push["notification"]
        self.assertEqual(("member", "Invitation to a private chat, Test Server"), (notice["title"], notice["body"]))
        self.assertEqual("#/%s/chats/%s" % (id, chat), notice["data"]["url"])
        phone.ask("joinChat", server=id, invitation=chat)
        member.run("SAY", chats[0], "a private thought")
        self.assertEqual(chat, phone.line("a private thought")["conversation"])
        push, after = self.push(service, after)
        self.assertEqual(("member", "In a private chat, Test Server"), (push["notification"]["title"], push["notification"]["body"]))
        self.assertEqual("#/%s/chats/%s" % (id, chat), push["notification"]["data"]["url"])
        self.assertNotIn("a private thought", json.dumps(push))
        # Nobody hears of what has an answer at once, of what others do there, or of what was turned off.
        phone.ask("declineInvitation", server=id, invitation=invite(1))
        phone.ask("send", server=id, chat=chat, text="own")
        member.run("LEAVE", chats[0])
        phone.line("left")
        phone.ask("setNotifications", off=["privateChat"], minutes=1)
        self.assertEqual(["privateChat"], phone.ask("notifications")["off"])
        invite(2)
        time.sleep(3)
        self.assertEqual(after, len(service.lines))

    def test_choices(self):
        """One phone wants each on its own and nothing of the chat, the other one has chosen nothing."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        phones = []
        for name in ("Alone", "Together"):
            service, subscription = self.service()
            phone = self.phone(bouncer, name)
            phone.ask("subscribe", **subscription)
            phones.append((phone, service))
        (alone, first), (together, second) = phones
        alone.ask("setNotifications", off=["chat"], minutes=0)
        self.assertEqual({"off": ["chat"], "minutes": 0}, alone.ask("notifications"))
        alone.add(server)
        for number in range(3):
            self.assertEqual(0, member.run("MSG", alone.user, "Message %d" % number).code)
        self.say(member, "Hey other, look")
        time.sleep(5)
        notices = [[json.loads(line)["push"]["notification"] for line in service.lines[1:]] for service in (first, second)]
        self.assertEqual([True] * 3, [notice["data"]["isAlone"] for notice in notices[0]])
        self.assertEqual(3, len({notice["tag"] for notice in notices[0]}))
        self.assertTrue(all(notice["body"].startswith("Private message,") for notice in notices[0]), notices[0])
        self.assertEqual(["chat", "messages"], sorted(notice["data"]["url"].split("/")[2] for notice in notices[1]))
        self.assertEqual([False] * 2, [notice["data"]["isAlone"] for notice in notices[1]])

    def test_choice_changed(self):
        """What is collected already follows the new choice: less time, and nothing of a kind that was turned off."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        service, subscription = self.service()
        phone = self.phone(bouncer, "Phone")
        phone.ask("subscribe", **subscription)
        phone.ask("setNotifications", off=[], minutes=60)
        phone.add(server)
        for number in range(2):
            self.say(member, "Hey other, look %d" % number)
            self.assertEqual(0, member.run("MSG", phone.user, "Message %d" % number).code)
            # What comes within the first second belongs to the first notification.
            time.sleep(3)
        phone.ask("setNotifications", off=["chat"], minutes=1)
        time.sleep(62)
        notices = [json.loads(line)["push"]["notification"] for line in service.lines[1:]]
        self.assertEqual(["chat", "messages", "messages"], sorted(notice["data"]["url"].split("/")[2] for notice in notices))
        self.assertTrue(notices[-1]["body"].startswith("2 private messages"), notices[-1])

    def test_no_push_service(self):
        """A phone can't let the program call what is not in the internet, also not with what an older version has stored."""
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        phone.add(server)
        phone.ask("subscribe", **subscription)
        bouncer.environment["WIRED_MOBILE_PUSH_HOSTS"] = ""
        bouncer.restart()
        wait_until(lambda: sum("snapshot" in line for line in phone.lines) == 2, "the snapshot of the next start")
        for address in (subscription["subscription"]["endpoint"], "https://127.0.0.1/", "https://10.0.0.1/", "https://[::1]/", "https://2130706433/", "http://push.example/",
                        "https://push.example:8443/"):
            with self.assertRaises(Refused, msg=address):
                phone.ask("subscribe", **{**subscription, "subscription": {**subscription["subscription"], "endpoint": address}})
        self.say(member, "Hey other")
        bouncer.program.find(lambda line: "not that of a push service" in line, "the end of the notification")
        self.assertEqual(1, len(service.lines))
        self.assertNotIn("secret-address", bouncer.log)

    def test_answer_without_end(self):
        """Only the status of an answer counts. The rest of it isn't taken, however much there is."""
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        phone.add(server)
        phone.ask("subscribe", **subscription)
        before = bouncer.memory()
        service.write("200")
        self.say(member, "Hey other")
        _, after = self.push(service, 1)
        line, after = service.find(lambda line: "gone" in line, "the end of the answer", after, 10)
        # On the way within a computer, much comes before anybody can end it. None of it stays.
        grown = bouncer.memory() - before
        self.assertLess(grown, 40, "after %s MB" % json.loads(line)["gone"])
        # It counts as accepted.
        time.sleep(3)
        self.assertEqual(after, len(service.lines))
        self.assertNotIn("push service", bouncer.log)

    def test_removed_while_busy(self):
        """What is still tried again for a phone ends when it is removed."""
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        phone.add(server)
        phone.ask("subscribe", **subscription)
        service.write("503")
        self.say(member, "Hey other")
        _, after = self.push(service, 1)
        bouncer.run("remove", bouncer.run("devices").stdout.split()[0])
        # The first pause has 20 seconds.
        time.sleep(25)
        self.assertEqual(after, len(service.lines))

    def test_gone(self):
        """A phone that has given up its subscription gets no more, and a busy service is asked again."""
        service, subscription = self.service()
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        bouncer = self.bouncer()
        phone = self.phone(bouncer)
        phone.add(server)
        phone.ask("subscribe", **subscription)
        service.write("503 410")
        self.say(member, "Hey other")
        _, after = self.push(service, 1)
        self.push(service, after, 40)
        wait_until(lambda: "no notifications" in bouncer.run("devices").stdout, "the end of the subscription")
