from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
import unittest
import urllib.error

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from arm_memory_provider import ArmMemoryProvider, MemoryProvider, register, windows_batch_invocation


@contextmanager
def serve(respond):
    class Handler(BaseHTTPRequestHandler):
        def handle_request(self):
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length)) if length else None
            result = respond(self.path, payload)
            if result is None:
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            code, value = result
            self.send_response(code)
            self.end_headers()
            self.wfile.write(json.dumps(value).encode())

        do_GET = handle_request
        do_POST = handle_request

        def log_message(self, format, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


class ProviderTests(unittest.TestCase):
    def setUp(self):
        temp_root = Path(__file__).resolve().parents[3] / ".tmp"
        temp_root.mkdir(exist_ok=True)
        temp = TemporaryDirectory(dir=temp_root)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.provider = MemoryProvider()
        self.provider.state_root = self.root
        self.provider.base_url = None
        self.provider.token = None
        self.addCleanup(self.close_executor)

    def close_executor(self):
        if self.provider._executor is not None:
            self.provider._executor.shutdown(wait=True)

    def advertise(self, port):
        (self.root / "daemon.json").write_text(json.dumps({
            "port": port, "token": "test-token", "pid": os.getpid(),
        }), encoding="utf-8")

    def configure_launcher(self, port, marker=None):
        launcher = self.root / "restore daemon info.py"
        launcher.write_text(
            "from pathlib import Path\n"
            f"Path({str(self.root / 'daemon.json')!r}).write_text("
            f"{json.dumps({'port': port, 'token': 'test-token', 'pid': os.getpid()})!r}, encoding='utf-8')\n"
            + (f"Path({str(marker)!r}).touch()\n" if marker else ""),
            encoding="utf-8",
        )
        for name, value in {"ARM_CLI_ENTRYPOINT": str(launcher), "ARM_NODE": sys.executable}.items():
            previous = os.environ.get(name)
            os.environ[name] = value
            if previous is None:
                self.addCleanup(os.environ.pop, name, None)
            else:
                self.addCleanup(os.environ.__setitem__, name, previous)

    def test_initialize_probes_health_and_recovers_invalid_or_stale_info(self):
        health = []

        def respond(route, payload):
            health.append(route)
            return 200, {"pid": os.getpid(), "protocolVersion": 1}

        with serve(respond) as port:
            self.configure_launcher(port)
            with socket.socket() as unused:
                unused.bind(("127.0.0.1", 0))
                stale_port = unused.getsockname()[1]
                for raw in ("{", "{}", "null", json.dumps({"port": stale_port, "token": "old"})):
                    with self.subTest(raw=raw):
                        self.provider.base_url = None
                        self.provider.token = None
                        (self.root / "daemon.json").write_text(raw, encoding="utf-8")
                        self.provider.initialize("s1", agent_workspace=self.root)
            self.assertEqual(health, ["/health"] * 4)

    def test_retries_after_remote_disconnect(self):
        pulls = []

        def respond(route, payload):
            if route == "/health":
                return 200, {"pid": os.getpid(), "protocolVersion": 1}
            pulls.append(payload)
            return None if len(pulls) == 1 else (200, {"delta": "memory"})

        with serve(respond) as port:
            self.advertise(port)
            self.configure_launcher(port)
            self.provider.initialize("s1")
            self.assertEqual(self.provider.prefetch("query"), "memory")
        self.assertEqual(len(pulls), 2)
        self.assertEqual(pulls[0], pulls[1])

    def test_401_with_unchanged_daemon_info_starts_daemon(self):
        marker = self.root / "daemon-started"

        with serve(lambda route, payload: (401, {})) as stale_port, serve(
            lambda route, payload: (200, {"delta": "memory"})
        ) as port:
            self.advertise(stale_port)
            self.configure_launcher(port, marker)
            self.assertEqual(self.provider.prefetch("query"), "memory")
            self.assertTrue(marker.is_file())

    def test_401_with_rotated_daemon_info_reconnects(self):
        marker = self.root / "daemon-started"

        with serve(lambda route, payload: (200, {"delta": "memory"})) as port:
            def stale(route, payload):
                self.advertise(port)
                return 401, {}

            with serve(stale) as stale_port:
                self.advertise(stale_port)
                self.configure_launcher(port, marker)
                self.assertEqual(self.provider.prefetch("query"), "memory")
                self.assertFalse(marker.exists())

    def test_401_reloads_dead_port_then_starts_daemon(self):
        marker = self.root / "daemon-started"
        with socket.socket() as unused, serve(lambda route, payload: (401, {})) as stale_port, serve(
            lambda route, payload: (200, {"delta": "memory"})
        ) as port:
            unused.bind(("127.0.0.1", 0))
            self.advertise(unused.getsockname()[1])
            self.provider.base_url = f"http://127.0.0.1:{stale_port}"
            self.provider.token = "stale-token"
            self.configure_launcher(port, marker)
            self.assertEqual(self.provider.prefetch("query"), "memory")
            self.assertTrue(marker.is_file())

    def test_closes_nonretryable_http_error_response(self):
        with serve(lambda route, payload: (500, {"error": "daemon failed"})) as port:
            self.advertise(port)
            with self.assertRaises(urllib.error.HTTPError) as failure:
                self.provider.prefetch("query")
            error = failure.exception
            self.assertEqual(error.code, 500)
            self.assertTrue(error.fp.closed)

    def test_register_loads_a_new_provider_for_each_session_manager(self):
        providers = []

        class Context:
            register_memory_provider = staticmethod(providers.append)

        register(Context())
        register(Context())
        self.assertIs(MemoryProvider, ArmMemoryProvider)
        self.assertEqual([provider.name for provider in providers], ["arm-memory", "arm-memory"])
        self.assertIsNot(providers[0], providers[1])

    def test_prefetch_can_finish_while_sync_waits_for_http_response(self):
        notified = Event()
        release = Event()
        completed = Event()
        sessions = []

        def respond(route, payload):
            if route == "/v1/trajectory/notify":
                sessions.append(payload["sessionId"])
                notified.set()
                release.wait(5)
            if route == "/v1/delta/pull":
                return 200, {"delta": payload["sessionId"]}
            return 200, {}

        with serve(respond) as port:
            self.advertise(port)
            self.provider.initialize("s1", agent_workspace=self.root)
            self.provider.on_session_switch("s2", parent_session_id="s1", reset=True)
            self.provider.sync_turn("u", "a", turn_author={"id": "user"}, future_keyword=True)
            delta = []

            def pull():
                delta.append(self.provider.prefetch("query"))
                completed.set()

            foreground = Thread(target=pull)
            try:
                self.assertTrue(notified.wait(3))
                foreground.start()
                self.assertTrue(completed.wait(3))
                self.assertEqual(delta, ["s2"])
            finally:
                release.set()
                if foreground.ident is not None:
                    foreground.join()
                self.provider.shutdown()
        self.assertEqual(sessions, ["s2"])

    def test_simultaneous_stale_requests_restart_daemon_once(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        both_stale = Barrier(2, timeout=5)
        starts = self.root / "daemon-starts"

        def stale(route, payload):
            both_stale.wait()
            return 503, {}

        with serve(stale) as stale_port, serve(lambda route, payload: (200, {"delta": "memory"})) as port:
            self.configure_launcher(port)
            launcher = Path(os.environ["ARM_CLI_ENTRYPOINT"])
            with launcher.open("a", encoding="utf-8") as script:
                script.write(f"with Path({str(starts)!r}).open('a') as log: log.write('start\\n')\n")
            self.advertise(stale_port)
            with ThreadPoolExecutor(max_workers=2) as workers:
                pulls = [workers.submit(self.provider.prefetch, "query") for _ in range(2)]
                self.assertEqual([pull.result(timeout=10) for pull in pulls], ["memory", "memory"])
        self.assertEqual(starts.read_text().splitlines(), ["start"])

    def test_success_clears_sync_error_and_shutdown_drains_all_sessions(self):
        notifications = []
        drained = []

        def respond(route, payload):
            if route == "/v1/trajectory/notify":
                notifications.append(payload["sessionId"])
                return (400, {"error": "invalid request"}) if len(notifications) == 1 else (200, {"ok": True})
            if route == "/v1/session/drain":
                drained.append(payload["sessionId"])
            return 200, {"ok": True}

        with serve(respond) as port:
            self.advertise(port)
            self.provider.initialize("s1")
            self.provider.sync_turn("u", "a", session_id="s2")
            self.provider._executor.submit(lambda: None).result(timeout=5)
            self.assertIn((str(self.provider.workspace), "s2"), self.provider._sync_errors)
            self.provider.sync_turn("u", "a", session_id="s3")
            self.provider.sync_turn("u", "a", session_id="s2")
            self.provider.shutdown()
            with self.assertRaisesRegex(RuntimeError, "closed"):
                self.provider.prefetch("query")
        self.assertEqual(self.provider._sync_errors, {})
        self.assertEqual(notifications, ["s2", "s3", "s2"])
        self.assertEqual(drained, ["s1", "s2", "s3"])

    def test_success_in_another_session_preserves_notify_failure(self):
        drained = []

        def respond(route, payload):
            if route == "/v1/trajectory/notify" and payload["sessionId"] == "s1":
                return 400, {"error": "invalid request"}
            if route == "/v1/session/drain":
                drained.append(payload["sessionId"])
            return 200, {"ok": True}

        with serve(respond) as port:
            self.advertise(port)
            self.provider.initialize("s1", agent_workspace=self.root)
            self.provider.sync_turn("u", "a", session_id="s1")
            self.provider.sync_turn("u", "a", session_id="s2")
            with self.assertRaisesRegex(urllib.error.HTTPError, "HTTP Error 400"):
                self.provider.shutdown()
        self.assertEqual(drained, ["s1", "s2"])

    def test_windows_batch_invocation_resolves_comspec_and_rejects_nul(self):
        shell_path = os.environ.pop("ComSpec", None)
        if shell_path is not None:
            self.addCleanup(os.environ.__setitem__, "ComSpec", shell_path)
        env = {"COMSPEC": str(self.root / "cmd.exe")}
        shell, command = windows_batch_invocation(["arm.cmd", "daemon", "start"], env)
        self.assertEqual(shell, env["COMSPEC"])
        self.assertIn('"%ARM_BATCH_ARGUMENT_0%"', command)
        self.assertEqual(env["ARM_BATCH_ARGUMENT_0"], "arm.cmd")
        with self.assertRaisesRegex(ValueError, "NUL"):
            windows_batch_invocation(["arm.cmd", "da\0emon"], env)

    def test_non_drain_timeout_does_not_start_daemon(self):
        attempts = []
        release = Event()
        marker = self.root / "daemon-started"

        def respond(route, payload):
            if route == "/health":
                return 200, {}
            attempts.append(route)
            release.wait(35)
            return None

        with serve(respond) as port:
            self.advertise(port)
            self.configure_launcher(port, marker)
            self.provider.initialize("s1", agent_workspace=self.root)
            self.assertIsNone(self.provider._executor)
            start = time.monotonic()
            try:
                with self.assertRaises((TimeoutError, socket.timeout)):
                    self.provider.prefetch("query")
            finally:
                release.set()
            self.assertGreaterEqual(time.monotonic() - start, 14.8)
            self.assertFalse(marker.exists())
        self.assertEqual(attempts, ["/v1/delta/pull"])

    def test_shutdown_raises_drain_failure_without_executor(self):
        def respond(route, payload):
            return (400, {}) if route == "/v1/session/drain" else (200, {})

        with serve(respond) as port:
            self.advertise(port)
            self.provider.initialize("s1", agent_workspace=self.root)
            self.assertIsNone(self.provider._executor)
            with self.assertRaisesRegex(urllib.error.HTTPError, "HTTP Error 400"):
                self.provider.shutdown()

    def test_drain_timeout_tracks_payload_and_does_not_retry(self):
        attempts = []
        accepted = Event()
        release = Event()

        def respond(route, payload):
            attempts.append(payload)
            if len(attempts) == 1:
                time.sleep(5.25)
                return 200, {"ok": True}
            accepted.set()
            release.wait(9)
            return None

        with serve(respond) as port:
            self.advertise(port)
            payload = {"workspaceRoot": str(self.root), "sessionId": "s1", "timeoutMs": 4000}
            self.assertEqual(self.provider._request("/v1/session/drain", payload), {"ok": True})
            start = time.monotonic()
            try:
                with self.assertRaises((TimeoutError, socket.timeout)):
                    self.provider._request("/v1/session/drain", payload)
            finally:
                release.set()
            self.assertTrue(accepted.is_set())
            self.assertGreaterEqual(time.monotonic() - start, 5.8)
        self.assertEqual(attempts, [payload, payload])


if __name__ == "__main__":
    unittest.main()
