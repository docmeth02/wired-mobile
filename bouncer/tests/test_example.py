"""The whole way with a client that has Mobile Access in it: its user and a played phone are the same person, on servers of the tests."""

import time

import test_phone
from test_console import BOSS
from test_phone import PushTestCase, setUpModule, tearDownModule
from world import Client, Proxy, Refused, wait_until


class ClientTestCase(PushTestCase):
    def start_client(self):
        """A client with two servers, of which the first one is open, and a member there."""
        self.servers = [self.start_pictures(admin=BOSS), self.start_pictures()]
        self.member = self.pictures(self.servers[0])
        self.client = Client("ws://127.0.0.1:%d/" % test_phone.relay.port)
        self.addCleanup(self.client.close)
        self.first, self.second = [self.bookmark(server) for server in self.servers]
        self.client.order("open", self.first)
        self.see(self.first)

    def bookmark(self, server, login="other"):
        return self.client.order("bookmark", self.address(server), login, "secret")

    @staticmethod
    def address(server):
        return "127.0.0.1:%d" % server.port

    def see(self, server, match=lambda seen: seen["status"] == "connected" and seen["nick"], what="what the client shows"):
        """What the user sees in the client, as soon as it fits."""
        def look():
            try:
                seen = self.client.order("look", server)
            except RuntimeError as error:
                self.assertIn("noSession", str(error))
                return None
            return seen if match(seen) else None

        return wait_until(look, what)

    def write_to_user(self, text):
        user = next(uid for uid, user in self.member.users().items() if user["login"] == "other")
        self.assertEqual(0, self.member.run("MSG", user, text).code)

    @staticmethod
    def states(snapshot):
        return {server["id"]: server["state"]["kind"] for server in snapshot["servers"]}

    @staticmethod
    def state(phone, server, kind):
        return phone.event("server", lambda event: event["server"]["id"] == server and event["server"]["state"]["kind"] == kind)["server"]

    @staticmethod
    def messages(phone):
        return [event["message"]["text"] for event in phone.events if event["event"] == "message"]


class BothSidesTest(ClientTestCase):
    def test_own(self):
        """What is written on one side comes to the other one, once and as an own one."""
        self.start_client()
        phone = self.phone(self.client)
        self.assertEqual({self.first: "connected", self.second: "off"}, self.states(phone.first))

        self.client.order("say", self.first, "from the client")
        self.assertTrue(phone.said("from the client")["isOwn"])
        phone.ask("say", server=self.first, text="from the phone")
        self.assertTrue(phone.said("from the phone")["isOwn"])
        seen = self.see(self.first, lambda seen: "from the phone" in seen["lines"])
        self.assertEqual([1, 1], [seen["lines"].count("from the " + side) for side in ("client", "phone")])

        self.write_to_user("Hi")
        conversation = phone.message("Hi")["conversation"]
        self.client.order("write", self.first, "member", "written in the client")
        written = phone.message("written in the client")
        self.assertEqual((True, conversation), (written["isOwn"], written["conversation"]))
        phone.ask("send", server=self.first, conversation=conversation, text="written on the phone")
        phone.message("written on the phone")
        texts = ["Hi", "written in the client", "written on the phone"]
        self.assertEqual(texts, self.see(self.first, lambda seen: len(seen["messages"]) >= 3)["messages"])
        self.assertEqual(texts[1:], [self.member.wait_for(305).fields[1] for _ in range(2)])
        time.sleep(1)
        self.assertEqual((["from the client", "from the phone"], texts), (phone.texts, self.messages(phone)))
        self.assert_no_gaps(phone)

    def test_reading(self):
        self.start_client()
        phone = self.phone(self.client)
        # In the client.
        self.write_to_user("one")
        message = phone.message("one")
        self.say(self.member, "a line")
        phone.event("unread", lambda event: event["count"] == 1)
        self.client.order("show", self.first, "member")
        read = phone.event("messagesRead")
        self.assertEqual((message["conversation"], message["mail"]), (read["conversation"], read["upTo"]))
        self.client.order("show", self.first, "chat")
        phone.event("unread", lambda event: event["count"] == 0)
        # On the phone, while nobody looks at the client.
        self.client.order("away")
        self.write_to_user("two")
        message = phone.message("two")
        number = self.say(self.member, "another line")
        phone.event("unread", lambda event: event["count"] == 1)
        self.see(self.first, lambda seen: (seen["unreadMessages"], seen["unreadLines"]) == (1, 1))
        phone.ask("readMessages", conversation=message["conversation"], upTo=message["mail"])
        phone.ask("read", server=self.first, place="chat", upTo=number)
        self.see(self.first, lambda seen: (seen["unreadMessages"], seen["unreadLines"]) == (0, 0))


class ServersTest(ClientTestCase):
    def test_sessions(self):
        """The user opens and closes a server on either side."""
        self.start_client()
        phone = self.phone(self.client)
        self.client.order("open", self.second)
        self.state(phone, self.second, "connected")
        self.client.order("close", self.second)
        self.state(phone, self.second, "off")
        self.assertEqual({}, phone.ask("connect", server=self.second))
        self.state(phone, self.second, "connected")
        self.see(self.second)
        self.assertEqual({}, phone.ask("disconnect", server=self.second))
        self.state(phone, self.second, "off")
        with self.assertRaisesRegex(RuntimeError, "noSession"):
            self.client.order("look", self.second)
        # What was open all the time still is.
        phone.ask("say", server=self.first, text="still here")
        phone.said("still here")

        # Without a session, only the client can say why there is none.
        self.servers[1].stop()
        with self.assertRaises(Refused) as refused:
            phone.ask("connect", server=self.second)
        self.assertEqual("failed", refused.exception.code)
        self.assertNotIn("The client on the computer", refused.exception.error["text"])
        # With one, it is seen in its state, and the client doesn't try again by itself.
        self.servers[0].stop()
        self.assertTrue(self.state(phone, self.first, "lost")["state"]["reason"])
        self.servers[0].start()
        phone.ask("connect", server=self.first)
        self.state(phone, self.first, "connected")

    def test_list(self):
        """The user changes the list on either side."""
        self.start_client()
        phone = self.phone(self.client)
        self.client.order("rename", self.second, "Second", "home")
        phone.event("server", lambda event: event["server"]["name"] == "Second home")
        self.client.order("remove", self.second)
        self.assertEqual(self.second, phone.event("serverRemoved")["server"])

        added = phone.ask("addServer", address=self.address(self.servers[1]), login="other", password="secret", nick="Pocket")["server"]
        # It was there before the answer.
        self.assertIn(added, [event["server"]["id"] for event in phone.events if event["event"] == "server"])
        self.state(phone, added, "connected")
        self.assertEqual("Pocket", self.see(added)["nick"])
        phone.ask("setNick", server=added, text="Pinguin")
        phone.event("personChanged", lambda event: event["person"]["nick"] == "Pinguin")
        self.assertEqual("Pinguin", self.see(added, lambda seen: seen["nick"] == "Pinguin")["nick"])

        # A change that makes two servers the same.
        with self.assertRaises(Refused):
            phone.ask("changeServer", server=added, address=self.address(self.servers[0]), login="other", password="secret")
        self.assertEqual("connected", self.see(added)["status"])

        self.assertEqual({}, phone.ask("changeServer", server=added, password="wrong"))
        self.state(phone, added, "off")
        with self.assertRaises(Refused) as refused:
            phone.ask("connect", server=added)
        self.assertEqual("failed", refused.exception.code)
        phone.ask("changeServer", server=added, password="secret")
        phone.ask("connect", server=added)
        self.state(phone, added, "connected")
        with self.assertRaises(Refused):
            phone.ask("addServer", address="not an address", login="", password="")
        phone.ask("removeServer", server=added)
        self.assertEqual(added, phone.event("serverRemoved")["server"])

        # One without a bookmark is only there as long as its session.
        self.client.order("visit", self.address(self.servers[1]), "other", "secret")
        visited = phone.event("server", lambda event: event["server"]["state"]["kind"] == "connected")["server"]["id"]
        phone.ask("say", server=visited, text="on a visit")
        phone.said("on a visit")
        self.client.order("close", visited)
        self.assertEqual(visited, phone.event("serverRemoved")["server"])
        self.assert_no_gaps(phone)


    def test_password(self):
        """The client keeps the own password that a phone has changed, and connects with it."""
        self.start_client()
        phone = self.phone(self.client)
        boss = self.bookmark(self.servers[0], "admin")
        self.client.order("allow")
        phone.ask("connect", server=boss)
        self.state(phone, boss, "connected")
        phone.ask("changeAccount", server=boss, kind="user", name="admin", changes={"password": "another"})
        phone.ask("disconnect", server=boss)
        self.state(phone, boss, "off")
        phone.ask("connect", server=boss)
        self.state(phone, boss, "connected")
        self.assertEqual("connected", self.see(boss)["status"])


class NewStartTest(ClientTestCase):
    def test_start(self):
        """The pairing, the servers and what a phone has not confirmed stay, and nothing comes twice."""
        self.start_client()
        phone = self.phone(self.client)
        self.write_to_user("one")
        phone.ask("stored", upTo=phone.message("one")["mail"])
        phone.do("close")
        self.write_to_user("two")
        self.see(self.first, lambda seen: seen["messages"] == ["one", "two"])
        self.assertEqual(0, self.client.stop())
        self.client.start()
        first = phone.connect()
        # Also if it comes before the client has told its list.
        self.assertEqual({self.first, self.second}, set(self.states(first)))
        self.assertEqual(["two"], [message["text"] for message in first["messages"]])
        # Both are opened at the start, as their bookmarks say, and the messages in the client begin anew.
        self.assertEqual([], self.see(self.first)["messages"])
        self.see(self.second)
        self.write_to_user("three")
        self.assertEqual(first["messages"][0]["conversation"], phone.message("three")["conversation"])
        time.sleep(1)
        self.assertEqual(["one", "three"], self.messages(phone))

        self.client.kill()
        self.client.start()
        again = phone.wait(lambda line: "snapshot" in line, "a snapshot", 60)["snapshot"]
        self.assertEqual({self.first, self.second}, set(self.states(again)))
        self.assertEqual(["two", "three"], [message["text"] for message in again["messages"]])
        self.assertNotIn("serverRemoved", [event["event"] for event in phone.events])


class SleepTest(PushTestCase):
    def test_wake(self):
        """After sleep, the client doesn't wait for the end of a pause or of a connection that is gone."""
        proxy = Proxy(test_phone.relay.port)
        self.addCleanup(proxy.close)
        client = Client(proxy.address)
        self.addCleanup(client.close)
        # Without a network, the pauses get longer: 1, 2, 5 and then 10 seconds.
        proxy.is_blocked = True
        proxy.cut()
        wait_until(lambda: proxy.refused == 3, "the third try")
        time.sleep(0.5)
        proxy.is_blocked = False
        client.wake(timeout=8)
        # Now it believes that it is connected, but nothing comes through any more.
        old, proxy.sockets = proxy.sockets, []
        proxy.lost = set(old)
        client.wake(timeout=8)
        # Phones come in by the new one.
        self.phone(client)


class NoticesTest(ClientTestCase):
    def test_user_is_there(self):
        self.start_client()
        service, subscription = self.service()
        phone = self.phone(self.client)
        phone.ask("subscribe", **subscription)
        self.client.order("here")
        self.write_to_user("seen in the client")
        phone.message("seen in the client")
        self.client.order("show", self.first, "member")
        phone.event("messagesRead")
        self.client.order("show", self.first, "chat")
        self.write_to_user("not seen")
        message = phone.message("not seen")
        time.sleep(3)
        self.assertEqual(1, len(service.lines), "only the subscription")
        self.client.order("away")
        push, after = self.push(service, 1)
        self.assertEqual("#/%s/messages/%s" % (self.first, message["conversation"]), push["notification"]["data"]["url"])
        time.sleep(3)
        self.assertEqual(after, len(service.lines))
