"""The program as a client with a window, whose open session is followed for the phones: what the user does in the window, what a phone
does, and what each of them sees of the other."""

import os
import time
from unittest import mock

import client
import harness
from test_console import OPERATOR, ApplicantsTestCase, Console, PrivateChatTestCase
from test_pictures import fixture


class WindowTestCase(PrivateChatTestCase, ApplicantsTestCase):
    def window(self, server, login="other", password="secret", nick="Client", is_followed=True):
        window = Console(server.port, nick, login, password, options=["--window"])
        self.addCleanup(window.close)
        self.see(window, lambda seen: seen["nick"] == nick)
        if is_followed:
            self.follow(window)
        return window

    def follow(self, window):
        window.order("!follow")
        window.server = window.state("connected")
        window.wait("people")

    def see(self, window, match, what="it can't be seen in the window"):
        """What the window shows, as soon as it fits."""
        deadline = time.monotonic() + 25
        while not match(seen := window.order("!look")):
            if time.monotonic() > deadline:
                raise AssertionError("%s: %s" % (what, seen))
            time.sleep(0.05)
        return seen

    @staticmethod
    def talk(seen, nick):
        return next(talk for talk in seen["talks"] if talk["nick"] == nick)

    def start_window(self, **options):
        """A server, a member with a client of the tests, and the window."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.named(self.pictures(server), "member")
        return server, member, self.window(server, **options)

    def old_server(self, **accounts):
        """One for Wired 1.1."""
        patch = mock.patch.dict(os.environ, WIRED_BIN=os.environ["WIRED_OLD_BIN"])
        patch.start()
        self.addCleanup(patch.stop)
        return self.start_server({"attachments": None}, other=dict(password="secret", download=1), **accounts)

    def write(self, sender, window, text):
        sender.send("MSG", self.uid(sender, window), text)

    @staticmethod
    def uid(friend, window):
        return next(uid for uid, user in friend.users().items() if user["nick"] in ("Client", "Pocket"))

    @staticmethod
    def kinds(events, *kinds):
        return [value for kind, value in events if kind in kinds]


class SharedTest(WindowTestCase):
    """The window keeps everything that is its own."""

    def test_reports(self):
        server, member, window = self.start_window()
        board = self.create(self.pictures(server, "admin"), "Board")
        self.say(member, "one")
        window.line("one")
        self.post(member, board)
        window.wait("posted")
        reports = window.order("!look")["reports"]
        self.assertIn("chat member: one", reports)
        self.assertTrue(any(report.startswith("news ") for report in reports), reports)

        # The next one begins before the first one ends, and still hears everything.
        window.order("!follow")
        self.post(member, board)
        window.wait("posted")

        window.order("!leave")
        count = len(window.events)
        self.say(member, "two")
        self.post(member, board)
        reports = []

        def has_news(seen):
            reports.extend(seen["reports"])
            return any(report.startswith("news ") for report in reports)

        self.see(window, has_news)
        self.assertIn("chat member: two", reports)
        self.assertEqual([], [event for event in window.events[count:] if event[0] not in ("done", "failed")])
        with self.assertRaisesRegex(RuntimeError, "notConnected"):
            window.order("three")
        self.assertIn("Client", [user["nick"] for user in member.users().values()], "it is still there")

    def post(self, member, board):
        self.assertEqual(0, member.run("WRITE", "b" + board, "text", "title=Title").code)

    def test_question(self):
        """What the client asks its user stays until there is an answer."""
        server, member, window = self.start_window()
        window.order("!ask Really?")
        window.order("@member Hello")
        server.stop()
        window.state("lost")
        self.assertEqual("Really?", self.see(window, lambda seen: seen["status"] != "connected")["question"])
        self.assertEqual([], self.kinds(window.quiet(1), "problem"))

    def check_details(self, server, *permissions):
        window = self.window(server, login="boss")
        others = [self.login(server, nick=nick) for nick in ("Pike", "Perch")]
        for _ in others:
            window.wait("joined")
        window.order("!inspect Pike")
        if set(permissions) != set(window.server["permissions"]):
            window.wait("state", lambda state: "connected" in state and set(state["connected"]["permissions"]) == set(permissions))
        with self.assertRaisesRegex(RuntimeError, "notPossible"):
            window.order("/info Perch")
        self.assertEqual("Pike", window.order("!look")["inspected"])
        window.order("/kick Perch")
        others[1].wait_closed()
        return window

    def test_details(self):
        """The window shows the details of one person, which nobody else changes."""
        window = self.check_details(self.start_boss(), "accounts", "applications", "ban", "bans", "createAccount", "deleteAccount", "deleteEntries", "kick", "pages",
                                    "peopleDetails")
        self.assertEqual(2, len(window.order("/details")["people"]))
        self.assertEqual("Pike", window.order("!look")["inspected"])
        # What the client also wants to know, for its bookmarks.
        window.order("/change user boss password=new")

    def test_details_of_old_server(self):
        self.check_details(self.old_server(boss=dict(harness.ALL_PRIVILEGES, password="secret")), "accounts", "ban", "createAccount", "deleteAccount", "kick")

    def test_profile(self):
        """The client gets the wishes and decides. Here, it only takes the nick."""
        server, member, window = self.start_window()
        path = os.path.join(server.root, "picture.jpeg")
        with open(path, "wb") as file:
            file.write(fixture("picture.jpeg"))
        for order in ("/status away", "/avatar " + path, "/nick Pocket"):
            window.order(order)
        changed = window.wait("personChanged")
        self.assertEqual(("Pocket", ""), (changed["nick"], changed["status"]))
        self.assertNotIn("icon", changed)
        self.assertEqual(["status away", "picture 89504e47", "nick Pocket"], window.order("!look")["wishes"])

    def test_pages(self):
        """What a phone opens doesn't take the place of what the user has there, and what has ended can still be read there."""
        server, member, window = self.start_window()
        window.order("!page chat")
        chat = window.order("/private member")["chat"]
        self.assertEqual([], window.order("!look")["opened"])
        cid = self.invited_by(member)
        member.send("JOIN", cid)
        self.happened(window, "joined", chat)
        member.send("SAY", cid, "Hello")
        self.happened(window, "said", chat)
        other = self.private_chat(member)
        member.send("INVITE", self.uid(member, window), other)
        window.order("/join %s" % window.wait("invitations", bool)[0]["id"])
        self.assertEqual([], window.order("!look")["opened"])
        window.order("!private member")
        self.assertEqual(1, len(self.see(window, lambda seen: len(seen["rooms"]) == 3)["opened"]))

        server.stop()
        window.state("lost")
        seen = self.see(window, lambda seen: all(room["hasEnded"] for room in seen["rooms"]))
        self.assertEqual(3, len(seen["rooms"]))
        self.assertIn("Hello", seen["rooms"][0]["texts"])
        self.assertEqual([], self.kinds(window.quiet(1), "chatLeft"))

    @staticmethod
    def invited_by(friend):
        return friend.wait_for(331).fields[0]


class ConnectionTest(WindowTestCase):
    """The client decides about the connection, and the phones hear how it is."""

    def lost(self, window):
        lost = window.state("lost")
        self.assertTrue(lost["reason"])
        return "nextTry" in lost

    def check_lost(self, server):
        window = self.window(server)
        old = window.server["user"]
        server.stop()
        self.assertFalse(self.lost(window))
        server.start()
        self.assertEqual([], self.kinds(window.quiet(4), "state"))
        window.order("/connect")
        window.state("connecting")
        window.server = window.state("connected")
        self.assertNotEqual(old["connection"], window.server["user"]["connection"])
        window.wait("people")
        self.assertEqual(["reconnect"], window.order("!look")["wishes"])
        window.order("/connect")
        self.assertEqual([], window.order("!look")["wishes"], "it is connected already")

        window.order("!automatic yes")
        server.stop()
        self.assertTrue(self.lost(window))
        window.state("connecting")
        self.assertTrue(self.lost(window))
        server.start()
        window.state("connected")
        window.wait("people")
        self.assertEqual([], window.order("!look")["wishes"])

        window.order("!automatic no")
        server.stop()
        self.assertFalse(self.lost(window))
        window.order("!reconnect")
        window.state("connecting")
        self.assertFalse(self.lost(window), "there is no server")

    def test_lost(self):
        self.check_lost(self.start_pictures())

    def test_lost_old_server(self):
        self.check_lost(self.old_server())

    def check_kick(self, server):
        admin, window = self.login(server, "admin", "secret"), self.window(server)
        for automatic in ("yes", "no"):
            window.order("!automatic " + automatic)
            admin.send("KICK", self.uid(admin, window), "Enough")
            self.assertIn("(Enough)", window.state("kicked")["reason"])
            self.assertEqual([], self.kinds(window.quiet(4), "state"))
            window.order("/connect")
            window.state("connected")
            window.wait("people")

    def test_kick(self):
        self.check_kick(self.start_pictures(admin=OPERATOR))

    def test_kick_old_server(self):
        self.check_kick(self.old_server(admin=dict(password="secret", kick_users=1)))

    def test_refused(self):
        for automatic in ("yes", "no"):
            with self.subTest(automatic):
                server = self.start_boss()
                window, boss = self.window(server), self.login(server, "boss", "secret")
                window.order("!automatic " + automatic)
                boss.send("KICK", self.uid(boss, window), "Out")
                window.state("kicked")
                boss.send("DELETEUSER", "other")
                boss.sync()
                window.order("/connect")
                self.assertIn("rejected", window.state("refused")["reason"])
                self.assertEqual([], self.kinds(window.quiet(3), "state"))
                with self.assertRaisesRegex(RuntimeError, "notPossible"):
                    window.order("/accept x")

    def test_ban(self):
        """Without trying again, the client doesn't tell a refusal from a failure, but why it was."""
        for automatic, state in (("yes", "refused"), ("no", "lost")):
            with self.subTest(automatic):
                server = self.start_pictures(admin=OPERATOR, config={"address": ["127.0.0.1", "::1"]})
                window, admin = self.window(server), self.extended(server, "admin", "secret", ends={"host": "::1"})
                window.order("!automatic " + automatic)
                self.assertEqual(0, admin.run("BAN", self.uid(admin, window), "Out").code)
                self.assertIn("banned", window.state("kicked")["reason"])
                window.order("/connect")
                refused = window.state(state)
                self.assertIn("banned", refused["reason"])
                self.assertNotIn("nextTry", refused)


class BeginningTest(WindowTestCase):
    """The session was open for a while already."""

    def prepare(self, server, friend):
        """What has happened before anybody follows. Returns the window and the private chat for the server."""
        window = self.window(server, is_followed=False)
        friend.send("SAY", 1, "hey Client")
        self.write(friend, window, "old message")
        chat = self.private_chat(friend)
        friend.send("INVITE", self.uid(friend, window), chat)
        self.see(window, lambda seen: seen["invitations"])
        window.order("!join")
        self.see(window, lambda seen: seen["rooms"] and "Client" in seen["rooms"][0]["people"])
        friend.send("SAY", chat, "old line")
        friend.send("INVITE", self.uid(friend, window), self.private_chat(friend))
        self.see(window, lambda seen: seen["unread"] and seen["invitations"] and seen["talks"] and "old line" in seen["rooms"][0]["texts"])
        return window, chat

    def check_beginning(self, window, friend, cid, lines):
        first = len(window.events)
        self.follow(window)
        window.quiet(2)
        events = window.events[first:]
        self.assertEqual([], self.kinds(events, "message", "messagesRead", "problem"))
        self.assertEqual(lines, [line["text"]["string"] for value in self.kinds(events, "said") for line in value])
        people, = self.kinds(events, "people")
        self.assertEqual([friend.name, "Client"], [person["nick"] for person in people if person["nick"] in (friend.name, "Client")])
        chat, = self.kinds(events, "chat")
        self.assertEqual([friend.name, "Client"], [person["nick"] for person in chat["people"]])
        invitations, = self.kinds(events, "invitations")
        self.assertEqual([friend.name], [invitation["person"]["nick"] for invitation in invitations])
        unread, = self.kinds(events, "unread")
        self.assertEqual(1, unread["count"])

        # What comes now is new, once.
        self.write(friend, window, "new message")
        friend.send("SAY", cid, "new line")
        friend.send("SAY", 1, "new")
        window.line("new")
        self.assertEqual([("message", "new message"), ("said", "new line")],
                         sorted((message["kind"], message["text"]["string"]) for message in self.kinds(window.quiet(1) and window.events[first:], "message")))
        window.order("/in %s from the phone" % chat["id"])
        self.assertEqual("from the phone", friend.wait_for(300, match=lambda message: message.fields[0] == str(cid) and "phone" in message.fields[2]).fields[2])
        seen = window.order("!look")
        self.assertEqual((["old message", "new message"], 2), (self.talk(seen, friend.name)["texts"], self.talk(seen, friend.name)["unread"]))
        window.order("/join %s" % invitations[0]["id"])
        return events

    def test_beginning(self):
        server = self.start_pictures(admin=OPERATOR)
        member, admin = self.named(self.pictures(server), "member"), self.pictures(server, "admin")
        admin.run("TOPIC", 1, "Penguins")
        self.create(admin, "Travel")
        window, chat = self.prepare(server, member)
        # The numbers of lines tell what is new, so the end of the stored chat is told as after each login.
        events = self.check_beginning(window, member, chat, ["hey Client"])
        self.assertEqual(["Penguins"], [topic["text"]["string"] for topic in self.kinds(events, "topic")])
        self.assertIn("Travel", [board["name"] for board in self.kinds(events, "boards")[-1]])

        # Nobody has done anything, so it is the same when it begins once more, and nothing comes twice.
        window.order("!leave")
        first = len(window.events)
        self.follow(window)
        self.assertEqual([], self.kinds(window.quiet(2) and window.events[first:], "message"))

    def test_beginning_old_server(self):
        server = self.old_server()
        friend = self.named(self.login(server, "admin"), "admin")
        window, chat = self.prepare(server, friend)
        # These lines have no numbers, so nobody could know that they are old.
        self.check_beginning(window, friend, chat, [])

    def test_read_before(self):
        """The window has shown the chat already, so nobody has to hear of the lines."""
        server, member, window = self.start_window(is_followed=False)
        window.order("!page chat")
        self.say(member, "hey Client")
        self.see(window, lambda seen: "hey Client" in seen["lines"])
        first = len(window.events)
        self.follow(window)
        window.quiet(1)
        self.assertEqual([{"count": 0}], self.kinds(window.events[first:], "unread"))

    def test_older_lines(self):
        """The user goes back to older lines or clears the window, which is nothing new and removes nothing for others."""
        server = self.start_pictures(admin=OPERATOR)
        member = self.pictures(server)
        numbers = self.say(member, *map(str, range(450)))
        window = self.window(server)
        window.wait("said", lambda lines: lines[-1]["id"] == numbers[-1])
        window.order("!back %d" % numbers[0])
        self.see(window, lambda seen: "0" in seen["lines"])
        window.quiet(1)
        told = [line["id"] for value in self.kinds(window.events, "said") for line in value]
        self.assertEqual(sorted(set(told)), told)
        self.assertGreater(told[0], numbers[200])
        self.assertEqual(0, member.run("DELETEENTRY", numbers[-1]).code)
        self.assertEqual([numbers[-1]], window.wait("removed"))

        window.order("!clear")
        self.assertEqual([], self.see(window, lambda seen: not seen["lines"])["lines"])
        self.say(member, "after")
        window.line("after")
        window.quiet(1)
        self.assertEqual([[numbers[-1]]], self.kinds(window.events, "removed"))
        self.assertEqual(1, window.said().count("after"))
        self.assertEqual(100, len(window.order("/history")["entries"]["elements"]))


class BothSidesTest(WindowTestCase):
    """One user, here and there."""

    def check_own(self, window, friend):
        name = friend.name
        window.order("!say from the window")
        self.assertTrue(window.line("from the window")["isOwn"])
        window.order("from the phone")
        self.assertTrue(window.line("from the phone")["isOwn"])
        for order in ("!write %s written" % name, "@%s sent" % name, "!write %s again" % name):
            window.order(order)
        self.assertEqual(["written", "sent", "again"], [friend.wait_for(305).fields[1] for _ in range(3)])

        chat = window.order("/private " + name)["chat"]
        cid = friend.wait_for(331).fields[0]
        friend.send("JOIN", cid)
        self.happened(window, "joined", chat)
        window.order("!in line of the window")
        window.order("/in %s line of the phone" % chat)
        self.assertEqual(["line of the window", "line of the phone"], [self.happened(window, "said", chat)[1]["text"]["string"] for _ in range(2)])
        window.quiet(1)

        self.assertEqual(["from the window", "from the phone"], window.said())
        self.assertEqual([(name, True, text) for text in ("written", "sent", "again")] + [("Client", True, "line of the " + side) for side in ("window", "phone")],
                         [message for message in window.messages() if message[2]])
        seen = window.order("!look")
        self.assertEqual((["written", "sent", "again"], 0), (self.talk(seen, name)["texts"], self.talk(seen, name)["unread"]))
        for text in ("from the window", "from the phone"):
            self.assertEqual(1, seen["lines"].count(text))
        self.assertEqual(["line of the window", "line of the phone"], [text for text in seen["rooms"][0]["texts"] if text.startswith("line")])

        # The phone hears of a chat that the user begins in the window.
        window.order("!private " + name)
        other = window.wait("chat")["id"]
        self.assertNotEqual(chat, other)
        window.order("/leave %s" % other)
        self.assertEqual(1, len(self.see(window, lambda seen: len(seen["rooms"]) == 1)["rooms"]))

    def test_own(self):
        server, member, window = self.start_window()
        self.check_own(window, member)

    def test_own_old_server(self):
        server = self.old_server()
        friend = self.named(self.login(server, "admin"), "admin")
        self.check_own(self.window(server), friend)

    def test_refused_message(self):
        """The client takes it back, and the next one has its number."""
        server = self.start_pictures()
        proxy = self.proxy(server)
        member, window = self.named(self.pictures(server), "member"), self.window(proxy)
        proxy.change = lambda message: message.replace("\x1c0", "\x1c516", 1) if proxy.order(message).startswith("MSG") else message
        window.order("!write member refused")
        self.see(window, lambda seen: self.talk(seen, "member")["texts"] == [])
        self.write(member, window, "after")
        window.wait("message", lambda message: message["text"]["string"] == "after")

    def check_reading(self, window, friend):
        def arrive(text):
            self.write(friend, window, text)
            return window.wait("message", lambda message: message["text"]["string"] == text)["conversation"]

        # In the window.
        conversation = arrive("one")
        window.order("!open " + friend.name)
        self.assertEqual([], self.kinds(window.quiet(0.5), "messagesRead"), "another page is shown")
        window.order("!page messages")
        self.assertEqual(conversation, window.wait("messagesRead"))
        # The window shows it at once, but maybe nobody sits there. Somebody does who comes back or answers.
        arrive("two")
        self.assertEqual([], self.kinds(window.quiet(1), "messagesRead"))
        for order in ("!page none", "!page messages"):
            window.order(order)
        self.assertEqual(conversation, window.wait("messagesRead"))
        arrive("three")
        window.order("!write %s answer" % friend.name)
        self.assertEqual(conversation, window.wait("messagesRead"))

        # On a phone, while the window has another page or another conversation.
        window.order("!page chat")
        arrive("four")
        self.assertEqual(1, self.talk(window.order("!look"), friend.name)["unread"])
        first = len(window.events)
        window.order("/readmessages %s" % conversation)
        seen = window.order("!look")
        self.assertEqual((0, False, friend.name), (self.talk(seen, friend.name)["unread"], seen["isShowingMessages"], seen["selection"]))
        self.assertEqual([], self.kinds(window.quiet(1) and window.events[first:], "messagesRead"))

        # The same in private chats.
        chat = window.order("/private " + friend.name)["chat"]
        cid = friend.wait_for(331).fields[0]
        friend.send("JOIN", cid)
        self.happened(window, "joined", chat)
        for is_window in (True, False):
            friend.send("SAY", cid, "line")
            self.happened(window, "said", chat)
            self.see(window, lambda seen: seen["rooms"][0]["unread"] == 1)
            window.quiet(0.2)
            first = len(window.events)
            if is_window:
                window.order("!page private")
                self.assertEqual(chat, window.wait("messagesRead"))
                window.order("!page none")
            else:
                window.order("/readmessages %s" % chat)
                self.assertEqual(0, window.order("!look")["rooms"][0]["unread"])
                self.assertEqual([], self.kinds(window.quiet(1) and window.events[first:], "messagesRead"))

    def test_reading(self):
        server, member, window = self.start_window()
        self.check_reading(window, member)
        # While the window shows another conversation, that one stays.
        self.write(member, window, "five")
        conversation = window.wait("message", lambda message: message["text"]["string"] == "five")["conversation"]
        self.pictures(server, "admin")
        window.wait("joined", lambda person: person["nick"] == "admin")
        for order in ("!open admin", "!page messages", "/readmessages %s" % conversation):
            window.order(order)
        seen = window.order("!look")
        self.assertEqual((0, True, "admin"), (self.talk(seen, "member")["unread"], seen["isShowingMessages"], seen["selection"]))

    def test_reading_old_server(self):
        server = self.old_server()
        friend = self.named(self.login(server, "admin"), "admin")
        self.check_reading(self.window(server), friend)

    def test_public_chat(self):
        """The server remembers it for a member, so it also gets there from the window."""
        server, member, window = self.start_window()
        other = self.pictures(server, "other")
        numbers = self.say(member, "one", "two")
        window.wait("unread", lambda unread: unread["count"] == 2)
        window.order("/read %d" % numbers[0])
        self.assertEqual({"count": 1, "first": numbers[1]}, window.wait("unread"))
        self.assertEqual(1, window.order("!look")["unread"])
        self.assertEqual(["c1", str(numbers[0]), "1"], other.wait_for(356).fields)
        window.order("!page chat")
        self.assertEqual({"count": 0}, window.wait("unread"))
        self.assertEqual(["c1", str(numbers[1]), "0"], other.wait_for(356).fields)
