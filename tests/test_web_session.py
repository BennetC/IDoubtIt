import unittest

from replay import project_replay, serialize_card
from web_session import GameSession


def snapshot_state(session: GameSession) -> dict:
    return {
        "active_rank": session.state.active_rank,
        "current_player": session.state.current_player,
        "placements": list(session.state.placements),
        "pile": [serialize_card(card) for card in session.state.pile],
        "hands": [
            [serialize_card(card) for card in player.hand] for player in session.state.players
        ],
    }


def advance_with_action(session: GameSession) -> None:
    decision = session.pending_decision
    if decision is None:
        session.step()
        return
    if decision.decision_type == "SELECT_RANK":
        session.apply_action({"type": "SELECT_RANK", "rank": "2"})
    elif decision.decision_type == "PLAY":
        cards = session.state.players[session.human_index].hand[:1]
        session.apply_action(
            {"type": "PLAY", "cards": [serialize_card(card) for card in cards]}
        )
    elif decision.decision_type == "CHALLENGE":
        session.apply_action({"type": "CHALLENGE", "value": False})
    session.step()


class WebSessionTests(unittest.TestCase):
    def test_save_load_determinism(self) -> None:
        session = GameSession(
            player_count=3,
            human_index=0,
            bot_types=["human", "random", "random"],
            seed=123,
        )
        session.step()
        advance_with_action(session)
        advance_with_action(session)
        save_data = session.to_save_dict()
        loaded = GameSession.from_save_dict(save_data)
        for _ in range(3):
            advance_with_action(session)
            advance_with_action(loaded)
        self.assertEqual(snapshot_state(session), snapshot_state(loaded))

    def test_illegal_play_rejected(self) -> None:
        session = GameSession(
            player_count=2,
            human_index=0,
            bot_types=["human", "random"],
            seed=5,
        )
        session.step()
        session.apply_action({"type": "SELECT_RANK", "rank": "K"})
        cards = session.state.players[session.human_index].hand[:4]
        with self.assertRaises(ValueError):
            session.apply_action(
                {"type": "PLAY", "cards": [serialize_card(card) for card in cards]}
            )

    def test_step_halts_for_human_decisions(self) -> None:
        session = GameSession(
            player_count=3,
            human_index=1,
            bot_types=["random", "human", "random"],
            seed=42,
        )
        events = session.step()
        self.assertTrue(events)
        self.assertIsNotNone(session.pending_decision)
        self.assertEqual(session.pending_decision.decision_type, "CHALLENGE")

    def test_public_views_only_show_claims_until_a_reveal(self) -> None:
        session = GameSession(4, 1, ["random", "human", "random", "random"], seed=0)
        opening = session.build_response(session.step())
        claim = opening["pending_decision"]["claim"]
        self.assertEqual(claim, {"type": "PLAY", "player": 0, "claim_rank": "Q", "count": 1})
        self.assertEqual(opening["events"][-1], claim)
        self.assertNotIn("debug_state", opening)
        self.assertEqual(opening["public_state"]["pile"], [])
        self.assertEqual(opening["public_state"]["players"][0]["hand"], [])
        self.assertTrue(opening["public_state"]["players"][1]["hand"])

        outcome = session.build_response(session.apply_action({"type": "CHALLENGE", "value": True}))
        reveal, pickup = [event for event in outcome["events"]
                          if event["type"] in ("CHALLENGE_RESOLUTION", "PICKUP_PILE")]
        self.assertFalse(reveal["truthful"])
        self.assertEqual(reveal["revealed"], ["6♥"])
        self.assertEqual(pickup, {"type": "PICKUP_PILE", "player": 0, "count": 1})

        replay = session.recorder.build_replay()
        public = project_replay(replay)
        self.assertEqual(len(public["frames"]), len(public["events"]) + 1)
        self.assertEqual(public["events"][2], claim)
        self.assertEqual(public["frames"][3]["pile_size"], 1)
        self.assertNotIn("pile", public["frames"][0])
        self.assertNotIn("hand", public["frames"][0]["players"][0])
        self.assertNotIn("evaluations", public)
        diagnostics = project_replay(replay, diagnostics=True)
        self.assertEqual(diagnostics["events"], public["events"])
        self.assertEqual(diagnostics["frames"][3]["pile"], ["6♥"])

    def test_repeated_card_rejection_preserves_the_decision_and_hand(self) -> None:
        session = GameSession(4, 0, ["human", "random", "random", "random"], seed=0)
        session.step()
        session.apply_action({"type": "SELECT_RANK", "rank": "Q"})
        card = serialize_card(session.state.players[0].hand[0])
        before = snapshot_state(session)
        decision = session.decision_id
        with self.assertRaisesRegex(ValueError, "different cards"):
            session.apply_action({"type": "PLAY", "cards": [card, card]})
        self.assertEqual(snapshot_state(session), before)
        self.assertEqual(session.decision_id, decision)


if __name__ == "__main__":
    unittest.main()
