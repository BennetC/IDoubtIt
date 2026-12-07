from __future__ import annotations

import argparse
import json
import os
from dataclasses import dataclass
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler
from socketserver import TCPServer
from typing import Dict, List, Optional
from urllib.parse import parse_qs, unquote, urlsplit

from replay import project_replay, validate_replay
from web_session import GameSession


@dataclass
class SessionStore:
    session: Optional[GameSession] = None
    record_eval_in_replay: bool = False
    diagnostics_enabled: bool = False


class ReplayRequestHandler(SimpleHTTPRequestHandler):
    def __init__(
        self,
        *args,
        replays_dir: str,
        saves_dir: str,
        static_dir: str,
        session_store: SessionStore,
        **kwargs,
    ) -> None:
        self.replays_dir = replays_dir
        self.saves_dir = saves_dir
        self.static_dir = static_dir
        self.session_store = session_store
        super().__init__(*args, directory=static_dir, **kwargs)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/api/config":
            self.send_json({"diagnostics": self.session_store.diagnostics_enabled})
            return
        if self.path == "/api/game/diagnostics":
            if not self.session_store.diagnostics_enabled:
                self.send_json_error("Diagnostics are disabled.", HTTPStatus.FORBIDDEN)
            elif self.session_store.session is None:
                self.send_json_error("No active session", HTTPStatus.NOT_FOUND)
            else:
                session = self.session_store.session
                self.send_json({"session_id": session.session_id, **session.diagnostics()})
            return
        if self.path == "/api/replays":
            self.handle_replays_list()
            return
        if self.path.startswith("/api/replay/"):
            self.handle_replay_fetch()
            return
        if self.path == "/api/saves":
            self.handle_saves_list()
            return
        if self.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        if self.path == "/api/game/new":
            self.handle_game_new()
            return
        if self.path == "/api/game/action":
            self.handle_game_action()
            return
        if self.path == "/api/game/step":
            self.handle_game_step()
            return
        if self.path == "/api/game/pause":
            self.handle_game_pause()
            return
        if self.path == "/api/game/resume":
            self.handle_game_resume()
            return
        if self.path == "/api/game/stop":
            self.handle_game_stop()
            return
        if self.path == "/api/game/save":
            self.handle_game_save()
            return
        if self.path == "/api/game/load":
            self.handle_game_load()
            return
        self.send_error(HTTPStatus.NOT_FOUND, "Unknown endpoint")

    def handle_replays_list(self) -> None:
        files = [
            name
            for name in os.listdir(self.replays_dir)
            if name.endswith(".json") and os.path.isfile(os.path.join(self.replays_dir, name))
        ]
        files.sort()
        self.send_json({"replays": files})

    def handle_replay_fetch(self) -> None:
        url = urlsplit(self.path)
        name = unquote(url.path.removeprefix("/api/replay/"))
        diagnostics = parse_qs(url.query).get("view") == ["diagnostics"]
        if diagnostics and not self.session_store.diagnostics_enabled:
            self.send_json_error("Diagnostics are disabled.", HTTPStatus.FORBIDDEN)
            return
        if "/" in name or "\\" in name or not name.endswith(".json"):
            self.send_json_error("Invalid replay name", HTTPStatus.BAD_REQUEST)
            return
        path = os.path.join(self.replays_dir, name)
        if not os.path.isfile(path):
            self.send_json_error("Replay not found", HTTPStatus.NOT_FOUND)
            return
        try:
            with open(path, "r", encoding="utf-8") as handle:
                replay_data = json.load(handle)
            if validate_replay(replay_data):
                raise ValueError("Invalid replay")
            self.send_json(project_replay(replay_data, diagnostics=diagnostics))
        except (OSError, KeyError, TypeError, ValueError):
            self.send_json_error("This replay could not be read.", HTTPStatus.UNPROCESSABLE_ENTITY)

    def handle_saves_list(self) -> None:
        os.makedirs(self.saves_dir, exist_ok=True)
        files = [
            name
            for name in os.listdir(self.saves_dir)
            if name.endswith(".json") and os.path.isfile(os.path.join(self.saves_dir, name))
        ]
        files.sort()
        self.send_json({"saves": files})

    def handle_game_new(self) -> None:
        payload = self.read_json()
        try:
            player_count = int(payload.get("players", 4))
            human_index = int(payload.get("human_index", 0))
        except (TypeError, ValueError) as exc:
            self.send_json_error(str(exc), HTTPStatus.BAD_REQUEST)
            return
        bot_types = payload.get("bot_types") or []
        seed = payload.get("seed")
        if not 2 <= player_count <= 6:
            self.send_json_error("players must be between 2 and 6", HTTPStatus.BAD_REQUEST)
            return
        if not 0 <= human_index < player_count:
            self.send_json_error("human_index out of range", HTTPStatus.BAD_REQUEST)
            return
        if bot_types and len(bot_types) != player_count:
            self.send_json_error("bot_types length must match players", HTTPStatus.BAD_REQUEST)
            return
        if not bot_types:
            bot_types = ["random"] * player_count
        bot_types = list(bot_types)
        bot_types[human_index] = "human"
        try:
            session = GameSession(
                player_count=player_count,
                human_index=human_index,
                bot_types=bot_types,
                seed=seed,
                record_eval_in_replay=self.session_store.record_eval_in_replay,
            )
        except (TypeError, ValueError) as exc:
            self.send_json_error(str(exc), HTTPStatus.BAD_REQUEST)
            return
        self.session_store.session = session
        events = session.step()
        self.send_game_response(session, events)

    def handle_game_action(self) -> None:
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        payload = self.read_json()
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        action = payload.get("action")
        if not isinstance(action, dict):
            self.send_json_error("Missing action", HTTPStatus.BAD_REQUEST)
            return
        if "decision_id" in payload and payload["decision_id"] != session.decision_id:
            self.send_json_error("That decision has already changed.", HTTPStatus.CONFLICT)
            return
        try:
            events = session.apply_action(action)
            if not session.pending_decision:
                events.extend(session.step())
            self.send_game_response(session, events)
        except ValueError as exc:
            self.send_json_error(str(exc), HTTPStatus.BAD_REQUEST)

    def handle_game_step(self) -> None:
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        payload = self.read_json()
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        try:
            events = session.step()
            self.send_game_response(session, events)
        except ValueError as exc:
            self.send_json_error(str(exc), HTTPStatus.BAD_REQUEST)

    def handle_game_pause(self) -> None:
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        payload = self.read_json()
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        session.paused = True
        self.send_game_response(session, [])

    def handle_game_resume(self) -> None:
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        payload = self.read_json()
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        session.paused = False
        events = session.step()
        self.send_game_response(session, events)

    def handle_game_stop(self) -> None:
        payload = self.read_json()
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        self.session_store.session = None
        self.send_json({"stopped": True})

    def handle_game_save(self) -> None:
        session = self.session_store.session
        if session is None:
            self.send_json_error("No active session", HTTPStatus.BAD_REQUEST)
            return
        payload = self.read_json()
        if payload.get("session_id") != session.session_id:
            self.send_json_error("Session mismatch", HTTPStatus.BAD_REQUEST)
            return
        save_name = payload.get("save_name", "").strip()
        if not save_name:
            self.send_json_error("Save name required", HTTPStatus.BAD_REQUEST)
            return
        if "/" in save_name or "\\" in save_name:
            self.send_json_error("Invalid save name", HTTPStatus.BAD_REQUEST)
            return
        os.makedirs(self.saves_dir, exist_ok=True)
        filename = f"{save_name}.json" if not save_name.endswith(".json") else save_name
        path = os.path.join(self.saves_dir, filename)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(session.to_save_dict(), handle, indent=2, ensure_ascii=False)
        self.send_json({"saved": filename})

    def handle_game_load(self) -> None:
        payload = self.read_json()
        save_name = payload.get("save_name", "").strip()
        if not save_name:
            self.send_json_error("Save name required", HTTPStatus.BAD_REQUEST)
            return
        if "/" in save_name or "\\" in save_name:
            self.send_json_error("Invalid save name", HTTPStatus.BAD_REQUEST)
            return
        filename = f"{save_name}.json" if not save_name.endswith(".json") else save_name
        path = os.path.join(self.saves_dir, filename)
        if not os.path.isfile(path):
            self.send_json_error("Save not found", HTTPStatus.NOT_FOUND)
            return
        try:
            with open(path, "r", encoding="utf-8") as handle:
                save_data = json.load(handle)
            session = GameSession.from_save_dict(save_data)
        except (OSError, KeyError, TypeError, ValueError):
            self.send_json_error("This saved match could not be read.", HTTPStatus.UNPROCESSABLE_ENTITY)
            return
        self.session_store.session = session
        events = session.step()
        self.send_game_response(session, events, include_history=True)

    def send_game_response(
        self, session: GameSession, events: List[Dict], include_history: bool = False
    ) -> None:
        response = session.build_response(events, include_history=include_history)
        replay_name = session.save_replay(self.replays_dir)
        if replay_name:
            response["replay_saved"] = replay_name
        self.send_json(response)

    def read_json(self) -> Dict[str, object]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        payload = self.rfile.read(length)
        if not payload:
            return {}
        try:
            return json.loads(payload.decode("utf-8"))
        except json.JSONDecodeError:
            return {}

    def send_json(self, payload: Dict[str, object]) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_json_error(self, message: str, status: HTTPStatus) -> None:
        data = json.dumps({"error": message}, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="IDoubtIt web server")
    parser.add_argument("--replays-dir", type=str, default="replays", help="Replay folder")
    parser.add_argument("--saves-dir", type=str, default="saves", help="Save game folder")
    parser.add_argument("--port", type=int, default=8000, help="Port to listen on")
    parser.add_argument("--host", type=str, default="127.0.0.1", help="Host interface")
    parser.add_argument("--diagnostics", action="store_true", help="Enable local developer views")
    parser.add_argument(
        "--record-eval-in-replay",
        action="store_true",
        help="Store bot eval data in replay events",
    )
    args = parser.parse_args()
    if args.diagnostics and args.host not in ("127.0.0.1", "localhost"):
        parser.error("--diagnostics requires a loopback host")
    return args


def main() -> None:
    args = parse_args()
    os.makedirs(args.replays_dir, exist_ok=True)
    os.makedirs(args.saves_dir, exist_ok=True)
    static_dir = os.path.join(os.path.dirname(__file__), "static")
    session_store = SessionStore(
        record_eval_in_replay=args.record_eval_in_replay, diagnostics_enabled=args.diagnostics
    )
    handler = lambda *handler_args, **handler_kwargs: ReplayRequestHandler(  # noqa: E731
        *handler_args,
        replays_dir=args.replays_dir,
        saves_dir=args.saves_dir,
        static_dir=static_dir,
        session_store=session_store,
        **handler_kwargs,
    )
    with TCPServer((args.host, args.port), handler) as httpd:
        print(f"Serving on http://{args.host}:{args.port}")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
