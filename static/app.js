const $ = (id) => document.getElementById(id);
const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const suits = { "♣": "clubs", "♦": "diamonds", "♥": "hearts", "♠": "spades" };
const rankNames = { J: "Jack", Q: "Queen", K: "King", A: "Ace" };
const opponentNames = ["Milo", "Olive", "Cleo", "Fern", "Rook", "Pip"];
const quickSettings = { players: 4, human_index: 0, bot_types: Array(4).fill("random") };
const sampleReplay = "sample_game_123.json";

let mode = "play";
let match = null;
let matchEvents = [];
let lastClaim = null;
let selected = new Set();
let reveals = [];
let busy = false;
let replay = null;
let replayStep = 0;
let replayTimer = null;
let replayRequest = 0;
let replayJump = null;
let diagnosticsEnabled = false;
let diagnosticData = null;

function node(tag, className = "", content = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = content;
  return element;
}

function button(label, type, listener) {
  const element = node("button", `button ${type}`, label);
  element.type = "button";
  element.addEventListener("click", listener);
  return element;
}

function text(id, value) {
  $(id).textContent = value;
}

function announce(message) {
  text("announcement", message);
}

function showError(id, message = "") {
  text(id, message);
  $(id).hidden = !message;
}

async function request(path, payload) {
  const options = payload === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error ?? "The server could not complete that request.");
  }
  return data;
}

function playerName(id, human) {
  if (id == null) return "";
  return id === human ? "You" : opponentNames[id];
}

function who(id, human, youVerb, otherVerb) {
  return `${playerName(id, human)} ${id === human ? youVerb : otherVerb}`;
}

function cardCount(count) {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

function countRank(rank, count) {
  const noun = rankNames[rank] ?? rank;
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function claimText(claim, human) {
  return `${who(claim.player, human, "claim", "claims")} ${countRank(claim.claim_rank, claim.count)}`;
}

function describe(event, human) {
  if (!event) return "The opening deal";
  switch (event.type) {
    case "GAME_START": return "The match begins";
    case "SELECT_RANK": return `${who(event.player, human, "choose", "chooses")} ${rankNames[event.rank] ?? event.rank}`;
    case "PLAY": return claimText(event, human);
    case "CHALLENGE_DECISION":
      return event.challenge
        ? `${who(event.challenger, human, "say", "says")} “I Doubt It!”`
        : `${who(event.challenger, human, "let", "lets")} it pass`;
    case "CHALLENGE_RESOLUTION": return event.truthful ? "The claim was true" : "Bluff caught";
    case "PICKUP_PILE": return `${who(event.player, human, "take", "takes")} ${cardCount(event.count)}`;
    case "DISCARD_QUAD": return `${who(event.player, human, "discard", "discards")} ${countRank(event.rank, 4)}`;
    case "PLACEMENT": return `${who(event.player, human, "finish", "finishes")} in place ${event.place}`;
    case "GAME_END": return "The match is over";
    default: return event.type;
  }
}

function cardFace(card, interactive = false) {
  const rank = card.slice(0, -1);
  const suit = card.slice(-1);
  const red = suit === "♥" || suit === "♦";
  const face = node(interactive ? "button" : "span", `playing-card${red ? " red" : ""}`);
  const label = `${rankNames[rank] ?? rank} of ${suits[suit]}`;
  if (interactive) {
    face.type = "button";
    face.dataset.card = card;
    face.setAttribute("aria-label", label);
    face.setAttribute("aria-pressed", String(selected.has(card)));
    face.addEventListener("click", () => selectCard(card, face));
  } else {
    face.setAttribute("role", "img");
    face.setAttribute("aria-label", label);
  }

  const corner = node("span", "card-corner", rank);
  corner.append(node("small", "", suit));
  const bottomCorner = corner.cloneNode(true);
  bottomCorner.classList.add("card-corner-bottom");
  const pip = node("span", "card-pip", suit);
  for (const part of [corner, pip, bottomCorner]) {
    part.setAttribute("aria-hidden", "true");
    face.append(part);
  }
  return face;
}

function showPile(count, shownCards = []) {
  if (shownCards.length) {
    $("pile").replaceChildren(...shownCards.map((card, index) => {
      const face = cardFace(card);
      face.style.setProperty("--card-index", index);
      return face;
    }));
    return;
  }
  if (!count) {
    const empty = node("div", "empty-pile", "♠");
    empty.setAttribute("aria-hidden", "true");
    $("pile").replaceChildren(empty);
    return;
  }
  const stack = node("div", "pile-stack");
  stack.setAttribute("aria-hidden", "true");
  for (let index = 0; index < Math.min(count, 3); index++) {
    const back = node("i", "", "♦");
    back.style.setProperty("--angle", `${(index - 1) * 9}deg`);
    back.style.setProperty("--offset", `${(index - 1) * 6}px`);
    stack.append(back);
  }
  $("pile").replaceChildren(stack);
}

function renderTable(state, human, view) {
  $("table").dataset.mode = mode;
  const seats = state.players.filter((player) => player.id !== human || view.includeHuman);
  $("seats").replaceChildren(...seats.map((player) => {
    const current = player.id === view.current;
    const pickup = player.id === view.pickupPlayer;
    const seat = node("div", "seat");
    seat.classList.toggle("is-current", current);
    seat.classList.toggle("is-pickup", pickup);
    const portrait = node("span", "seat-portrait");
    const isHuman = player.id === human;
    portrait.classList.toggle("is-human", isHuman);
    portrait.setAttribute("aria-hidden", "true");
    if (isHuman) portrait.textContent = "♠";
    portrait.style.setProperty("--portrait-x", `${(player.id % 3) * 50}%`);
    portrait.style.setProperty("--portrait-y", player.id < 3 ? "0%" : "100%");
    const name = node("strong", "seat-name", playerName(player.id, human));
    const details = player.placement ? `Place ${player.placement}` : cardCount(player.hand_size);
    const info = node("span");
    info.append(name, node("span", "seat-meta", current ? `Playing · ${details}` : details));
    seat.append(portrait, info);
    return seat;
  }));

  text("table-kicker", view.kicker);
  text("table-headline", view.title);
  text("table-caption", view.caption ?? "");
  showPile(view.pileSize ?? state.pile_size, view.cards);
  const shownRank = view.rank === undefined ? state.active_rank : view.rank;
  const factPairs = [
    ["Rank", shownRank ? (rankNames[shownRank] ?? shownRank) : "Open"],
    ["Pile", cardCount(view.pileSize ?? state.pile_size)],
  ];
  if (view.current != null) factPairs.push(["Turn", playerName(view.current, human)]);
  $("table-facts").replaceChildren(...factPairs.map(([label, value]) => {
    const fact = node("span", "fact", `${label} `);
    fact.append(node("strong", "", value));
    return fact;
  }));

  if (view.placements) {
    const list = node("ol", "standings");
    for (const id of view.placements) {
      list.append(node("li", "", `${list.children.length + 1}. ${playerName(id, human)}`));
    }
    $("pile").replaceChildren(list);
  }
}

function applyMatch(data, reset = false, animate = true) {
  if (reset) {
    matchEvents = [];
    lastClaim = null;
    reveals = [];
    selected.clear();
  }
  if (match?.pending_decision?.id !== data.pending_decision?.id) selected.clear();
  match = data;
  for (const event of data.history ?? data.events) {
    if (event.type === "PLAY") lastClaim = event;
    if (event.type === "CHALLENGE_RESOLUTION" && animate) {
      reveals.push({ event, claim: lastClaim, pickup: null });
    }
    if (event.type === "PICKUP_PILE") {
      if (animate && reveals.length) reveals.at(-1).pickup = event;
      lastClaim = null;
    }
    matchEvents.push(event);
  }
  syncView();
}

function revealView(reveal, human) {
  const { event, claim, pickup } = reveal;
  return {
    kicker: describe({ type: "CHALLENGE_DECISION", challenge: true, challenger: event.challenger }, human),
    title: describe(event, human),
    caption: pickup ? `${who(pickup.player, human, "take", "takes")} the pile · ${cardCount(pickup.count)}` : "",
    cards: event.revealed,
    rank: claim?.claim_rank,
    pileSize: pickup?.count,
    pickupPlayer: pickup?.player,
    current: null,
  };
}

function winnerTitle(human, placements) {
  const winner = placements[0];
  return winner === human ? "You win!" : `${playerName(winner, human)} wins!`;
}

function renderMatch() {
  const state = match.public_state;
  const human = match.human_index;
  const decision = match.pending_decision;
  const reveal = reveals[0];
  const player = state.players[human];

  text("table-heading", "The table");
  text("table-meta", `${state.players.length} seats · ${state.turn_count ? `Turn ${state.turn_count}` : "Opening deal"}`);
  $("match-button").hidden = false;
  $("play-dock").hidden = false;
  $("replay-dock").hidden = true;
  $("hand-section").hidden = match.finished && !reveal;
  text("hand-count", cardCount(player.hand_size));

  const canPlay = !reveal && !match.paused && decision?.type === "PLAY";
  const hand = [...player.hand].sort((a, b) =>
    ranks.indexOf(a.slice(0, -1)) - ranks.indexOf(b.slice(0, -1)) || a.localeCompare(b)
  );
  $("hand").replaceChildren(...hand.map((card) => cardFace(card, canPlay)));
  if (!hand.length) $("hand").append(node("span", "", "Your hand is empty."));

  const view = { current: state.current_player };
  const actions = $("decision-actions");
  actions.replaceChildren();
  $("play-dock").dataset.phase = decision?.type ?? "";
  $("play-dock").classList.toggle("selecting-cards", canPlay);

  if (reveal) {
    Object.assign(view, revealView(reveal, human));
    const continueButton = button(reveals.length > 1 ? "Next reveal" : "Continue", "button-dark", () => {
      reveals.shift();
      renderMatch();
      focusDecision();
    });
    text("decision-title", "Challenge result");
    text("decision-hint", reveal.claim ? `The claim was ${countRank(reveal.claim.claim_rank, reveal.claim.count)}.` : "");
    actions.append(continueButton);
  } else if (match.finished) {
    Object.assign(view, {
      kicker: "Match complete",
      title: winnerTitle(human, state.placements),
      caption: "",
      placements: state.placements,
    });
    text("decision-title", "Play again");
    text("decision-hint", "");
    const settings = { players: state.players.length, human_index: human, bot_types: state.players.map(({ bot }) => bot) };
    actions.append(button("Rematch", "button-dark", () => startMatch(settings)));
    if (match.replay_saved) {
      actions.append(button("Watch the replay", "button-outline", () => {
        replayJump = "decisive";
        location.hash = `#replay/${encodeURIComponent(match.replay_saved)}`;
      }));
    }
  } else if (match.paused) {
    Object.assign(view, { kicker: "Paused", title: "Match paused", caption: "Pick up where you left off." });
    text("decision-title", "Your match");
    text("decision-hint", "");
    actions.append(button("Resume match", "button-dark", () => updateMatch("resume")));
  } else if (decision?.type === "CHALLENGE") {
    const claim = decision.claim ?? lastClaim;
    Object.assign(view, {
      kicker: "Will you call it?",
      title: claim ? claimText(claim, human) : "Challenge the claim?",
      caption: "Only the last cards played will be revealed.",
    });
    text("decision-title", "Your call");
    text("decision-hint", "If the claim is true, you take the pile.");
    actions.append(
      button("I Doubt It!", "button-call", () => sendAction({ type: "CHALLENGE", value: true })),
      button("Let it pass", "button-outline", () => sendAction({ type: "CHALLENGE", value: false })),
    );
  } else if (decision?.type === "SELECT_RANK") {
    Object.assign(view, { kicker: "Your turn", title: "Choose a rank", caption: "The next claim will use this rank." });
    text("decision-title", "Set the rank");
    text("decision-hint", "Highlighted ranks are in your hand.");
    for (const rank of ranks) {
      const rankButton = button(rank, "button-outline rank-button", () => sendAction({ type: "SELECT_RANK", rank }));
      const matches = hand.filter((card) => card.slice(0, -1) === rank).length;
      rankButton.dataset.matches = String(matches > 0);
      rankButton.setAttribute("aria-label", `${rankNames[rank] ?? rank}, ${matches} in your hand`);
      actions.append(rankButton);
    }
  } else if (canPlay) {
    Object.assign(view, {
      kicker: "Your turn",
      title: `Play ${rankNames[state.active_rank] ?? state.active_rank}s`,
      caption: lastClaim ? `Last claim · ${claimText(lastClaim, human)}` : "The table will see your claim and card count.",
    });
    text("decision-title", "Make your claim");
    const submit = button("", "button-dark", () => sendAction({ type: "PLAY", cards: [...selected] }));
    submit.id = "submit-cards";
    actions.append(submit);
    updateSelection();
  } else {
    Object.assign(view, { kicker: "The table", title: "Bots are playing", caption: "" });
    text("decision-title", "Waiting for the bots");
    text("decision-hint", "");
    actions.append(button("Continue match", "button-outline", () => updateMatch("step")));
  }
  actions.hidden = !actions.children.length;
  renderTable(state, human, view);
  announce([view.title, view.caption].filter(Boolean).join(". "));
}

function selectCard(card, face) {
  if (busy) return;
  if (selected.has(card)) selected.delete(card);
  else if (selected.size < 3) selected.add(card);
  else {
    showError("game-error", "Play up to three cards. Deselect a card to add another.");
    return;
  }
  showError("game-error");
  face.setAttribute("aria-pressed", String(selected.has(card)));
  updateSelection();
}

function updateSelection() {
  const count = selected.size;
  const submit = $("submit-cards");
  text("decision-hint", count ? `${count} of 3 cards selected.` : "Select one to three cards from your hand.");
  const rank = match.public_state.active_rank;
  const name = rankNames[rank] ?? rank;
  const article = rank === "A" || rank === "8" ? "an" : "a";
  const claim = count === 1 ? `${article} ${name}` : `${name}s`;
  submit.textContent = count
    ? `Play ${count} as ${claim}`
    : "Play selected cards";
  submit.disabled = count === 0;
}

function focusDecision() {
  if (mode !== "play") return;
  const target = $("hand").querySelector("button") ?? $("decision-actions").querySelector("button:not(:disabled)") ?? $("table-headline");
  target.focus({ preventScroll: true });
}

async function runMatchOperation(errorId, operation) {
  if (busy) return;
  busy = true;
  $("main").setAttribute("aria-busy", "true");
  $("match-dialog").setAttribute("aria-busy", "true");
  if (errorId === "match-feedback") text(errorId, "");
  else showError(errorId);
  try {
    await operation();
  } catch (error) {
    if (errorId === "match-feedback") text(errorId, error.message);
    else showError(errorId, error.message);
  } finally {
    busy = false;
    $("main").removeAttribute("aria-busy");
    $("match-dialog").removeAttribute("aria-busy");
  }
}

async function startMatch(settings) {
  const dialog = $("match-dialog");
  const errorId = dialog.open ? "match-feedback" : match ? "game-error" : "welcome-error";
  await runMatchOperation(errorId, async () => {
    const newMatch = await request("/api/game/new", settings);
    if (dialog.open) dialog.close();
    applyMatch(newMatch, true);
    focusDecision();
  });
}

async function sendAction(action) {
  await runMatchOperation("game-error", async () => {
    const data = await request("/api/game/action", {
      session_id: match.session_id,
      decision_id: match.pending_decision.id,
      action,
    });
    applyMatch(data);
    focusDecision();
  });
}

async function updateMatch(action) {
  const dialog = $("match-dialog");
  await runMatchOperation(dialog.open ? "match-feedback" : "game-error", async () => {
    const data = await request(`/api/game/${action}`, { session_id: match.session_id });
    if (dialog.open) dialog.close();
    if (action === "stop") {
      match = null;
      syncView();
      $("quick-play").focus();
      return;
    }
    applyMatch(data);
    focusDecision();
  });
}

function syncView() {
  const playing = mode === "play";
  const showWelcome = playing && !match;
  $("welcome").hidden = !showWelcome;
  $("welcome-footer").hidden = !showWelcome;
  $("replay-picker").hidden = playing;
  $("table-heading").hidden = !playing;
  $("table-shell").hidden = playing ? !match : !replay;
  for (const key of ["play", "replay"]) {
    if (key === mode) $(`${key}-tab`).setAttribute("aria-current", "page");
    else $(`${key}-tab`).removeAttribute("aria-current");
  }
  if (playing && match) renderMatch();
  if (!playing && replay) renderReplay();
}

function replayName(name) {
  if (name === sampleReplay) return "Sample match";
  if (name.startsWith("interactive_")) return `Local match · ${name.slice(12, 19)}`;
  return name.replace(/\.json$/, "").replaceAll("_", " ");
}

function makeReplayHighlights(events) {
  const highlights = new Map();
  let claim = null;
  events.forEach((event, index) => {
    const step = index + 1;
    if (event.type === "PLAY") claim = event;
    if (event.type === "CHALLENGE_RESOLUTION") {
      const pickup = events[index + 1]?.type === "PICKUP_PILE" ? events[index + 1] : null;
      const reveal = { event, claim, pickup };
      highlights.set(step, reveal);
      if (pickup) highlights.set(step + 1, reveal);
    }
    if (event.type === "PICKUP_PILE") claim = null;
  });
  return highlights;
}

async function loadReplay(name) {
  const version = ++replayRequest;
  stopReplay();
  replay = null;
  syncView();
  text("replay-message", "Loading replay…");
  try {
    const { replays } = await request("/api/replays");
    if (version !== replayRequest) return;
    $("replay-select").replaceChildren(...replays.map((key) => new Option(replayName(key), key)));
    $("replay-select").disabled = !replays.length;
    if (!replays.length) {
      text("replay-message", "No replays yet. Finish a match to create one.");
      return;
    }
    const key = name && replays.includes(name) ? name : replays.includes(sampleReplay) ? sampleReplay : replays[0];
    $("replay-select").value = key;
    const data = await request(`/api/replay/${encodeURIComponent(key)}`);
    if (version !== replayRequest) return;
    replay = { ...data, name: key, highlights: makeReplayHighlights(data.events) };
    replay.challenges = data.events.flatMap((event, index) => event.type === "CHALLENGE_RESOLUTION" ? [index + 1] : []);
    const human = data.frames[0].players.find((player) => player.bot === "human");
    replay.human = human?.id ?? null;

    replayStep = 0;
    if (replayJump === "decisive") {
      const humanChallenges = replay.challenges.filter((step) => replay.highlights.get(step).event.challenger === replay.human);
      replayStep = humanChallenges.at(-1) ?? replay.challenges.at(-1) ?? data.events.length;
    }
    replayJump = null;
    const slider = $("step-slider");
    slider.max = data.events.length;
    const marks = data.events.flatMap((event, index) => {
      const className = { PLAY: "claim-mark", CHALLENGE_RESOLUTION: "challenge-mark", PICKUP_PILE: "pickup-mark" }[event.type];
      if (!className) return [];
      const mark = node("i", className);
      mark.style.left = `${100 * (index + 1) / data.events.length}%`;
      return [mark];
    });
    $("timeline-marks").replaceChildren(...marks);
    text("replay-message", name && name !== key ? "That replay is unavailable. Showing an available match." : "");
    syncView();
  } catch (error) {
    if (version === replayRequest) text("replay-message", error.message);
  }
}

function renderReplay() {
  const state = replay.frames[replayStep];
  const event = replay.events[replayStep - 1];
  const reveal = replay.highlights.get(replayStep);
  const human = replay.human;
  const view = { kicker: "Replay", current: state.current_player, includeHuman: true, title: describe(event, human) };
  if (event?.type === "PLAY") view.kicker = "Claim";
  if (reveal) Object.assign(view, revealView(reveal, human));
  if (event?.type === "GAME_END") {
    view.title = winnerTitle(human, event.placements);
    view.placements = event.placements;
  }
  renderTable(state, human, view);
  text("table-heading", "Replay");
  text("table-meta", `${state.players.length} seats · Spectator view`);
  text("step-counter", `Event ${replayStep} of ${replay.events.length}`);
  text("replay-event", describe(event, human));
  $("step-slider").value = replayStep;
  $("step-slider").setAttribute("aria-valuetext", `Event ${replayStep}: ${describe(event, human)}`);
  $("match-button").hidden = true;
  $("play-dock").hidden = true;
  $("replay-dock").hidden = false;
  $("replay-highlight").disabled = !replay.challenges.length;
  $("replay-start").disabled = $("replay-prev").disabled = replayStep === 0;
  $("replay-end").disabled = $("replay-next").disabled = replayStep === replay.events.length;
  $("replay-play").disabled = replay.events.length === 0;
}

function setReplayStep(value) {
  replayStep = Math.max(0, Math.min(value, replay.events.length));
  renderReplay();
}

function stopReplay() {
  if (replayTimer !== null) clearInterval(replayTimer);
  replayTimer = null;
  text("replay-play", "Play");
}

function startReplay() {
  if (replayStep === replay.events.length) setReplayStep(0);
  text("replay-play", "Pause");
  replayTimer = setInterval(() => {
    setReplayStep(replayStep + 1);
    if (replayStep === replay.events.length) stopReplay();
  }, 870 / Number($("replay-speed").value));
}

function goToStep(step) {
  stopReplay();
  setReplayStep(step);
}

async function readRoute() {
  const route = location.hash.slice(1);
  if (route === "replay" || route.startsWith("replay/")) {
    mode = "replay";
    let name = "";
    try {
      name = decodeURIComponent(route.slice(7));
    } catch {
      // An invalid hash opens the default replay.
    }
    await loadReplay(name);
  } else {
    replayRequest++;
    stopReplay();
    mode = "play";
    syncView();
  }
}

function refreshSeatOptions() {
  const count = Number($("seat-count").value);
  const seat = Number($("human-seat").value);
  $("human-seat").replaceChildren(...Array.from({ length: count }, (_, index) =>
    new Option(`Seat ${index + 1}`, index)
  ));
  $("human-seat").value = Math.min(seat, count - 1);
}

async function refreshSaves() {
  const { saves } = await request("/api/saves");
  const select = $("save-select");
  const selectedSave = select.value;
  select.replaceChildren(...saves.map((save) => new Option(save.replace(/\.json$/, ""), save)));
  if (saves.includes(selectedSave)) select.value = selectedSave;
  if (!saves.length) select.append(new Option("No saved matches", ""));
  select.disabled = $("load-match").disabled = !saves.length;
}

async function showMatchMenu() {
  text("match-title", match ? "Match menu" : "Match setup");
  $("current-match").hidden = !match || match.finished;
  text("pause-match", match?.paused ? "Resume match" : "Pause match");
  text("match-feedback", "");
  $("match-dialog").showModal();
  try {
    await refreshSaves();
  } catch (error) {
    text("match-feedback", error.message);
  }
}

function history() {
  const events = mode === "play" ? matchEvents : replay.events;
  const human = mode === "play" ? match.human_index : replay.human;
  $("history-list").replaceChildren(...events.map((event, index) => {
    const item = node("li");
    if (mode === "replay") {
      const jump = node("button", "", describe(event, human));
      jump.type = "button";
      if (index + 1 === replayStep) jump.setAttribute("aria-current", "step");
      jump.addEventListener("click", () => {
        goToStep(index + 1);
        $("history-dialog").close();
        $("step-slider").focus();
      });
      item.append(jump);
    } else {
      item.textContent = describe(event, human);
    }
    return item;
  }));
  diagnosticData = null;
  $("diagnostics-section").hidden = !diagnosticsEnabled;
  $("diagnostics-section").open = false;
  $("diagnostic-select-label").hidden = true;
  text("diagnostic-output", "");
  $("history-dialog").showModal();
  if (mode === "play") $("history-list").lastElementChild?.scrollIntoView({ block: "nearest" });
}

async function showDiagnostics() {
  try {
    if (mode === "play") {
      diagnosticData = await request("/api/game/diagnostics");
      if (diagnosticData.session_id !== match.session_id) throw new Error("The current server match has changed.");
    } else {
      const data = await request(`/api/replay/${encodeURIComponent(replay.name)}?view=diagnostics`);
      diagnosticData = { state: data.frames[replayStep], evaluations: data.evaluations[replayStep] ?? [] };
    }
    $("diagnostic-select").replaceChildren(
      new Option("All players", ""),
      ...diagnosticData.state.players.map((_, index) => new Option(opponentNames[index], index)),
    );
    $("diagnostic-select-label").hidden = false;
    renderDiagnostics();
  } catch (error) {
    text("diagnostic-output", error.message);
  }
}

function renderDiagnostics() {
  const id = $("diagnostic-select").value;
  const { state, evaluations } = diagnosticData;
  const players = id === "" ? state.players : [state.players[Number(id)]];
  const entries = id === "" ? evaluations : evaluations.filter((event) => String(event.player ?? event.challenger) === id);
  text("diagnostic-output", JSON.stringify({ players, pile: state.pile, evaluations: entries }, null, 2));
}

document.querySelector(".brand").addEventListener("click", () => {
  if (mode === "play" && match) $("table-headline").focus();
});
$("rules-button").addEventListener("click", () => $("rules-dialog").showModal());
$("quick-play").addEventListener("click", () => startMatch(quickSettings));
$("practice-button").addEventListener("click", () => startMatch({ ...quickSettings, human_index: 1, seed: 0 }));
$("setup-button").addEventListener("click", showMatchMenu);
$("match-button").addEventListener("click", showMatchMenu);
$("history-button").addEventListener("click", history);
$("show-diagnostics").addEventListener("click", showDiagnostics);
$("diagnostic-select").addEventListener("change", renderDiagnostics);
$("seat-count").addEventListener("change", refreshSeatOptions);
$("setup-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const players = Number($("seat-count").value);
  const seed = $("seed").value;
  startMatch({
    players,
    human_index: Number($("human-seat").value),
    bot_types: Array(players).fill($("bot-type").value),
    seed: seed === "" ? null : Number(seed),
  });
});
$("pause-match").addEventListener("click", () => updateMatch(match.paused ? "resume" : "pause"));
$("end-match").addEventListener("click", () => {
  if (window.confirm("End the current match?")) updateMatch("stop");
});
$("save-form").addEventListener("submit", (event) => {
  event.preventDefault();
  runMatchOperation("match-feedback", async () => {
    const saved = await request("/api/game/save", { session_id: match.session_id, save_name: $("save-name").value });
    await refreshSaves();
    $("save-select").value = saved.saved;
    text("match-feedback", "Match saved.");
  });
});
$("load-form").addEventListener("submit", (event) => {
  event.preventDefault();
  runMatchOperation("match-feedback", async () => {
    const loaded = await request("/api/game/load", { save_name: $("save-select").value });
    $("match-dialog").close();
    applyMatch(loaded, true, false);
    focusDecision();
  });
});
$("replay-select").addEventListener("change", () => {
  location.hash = `#replay/${encodeURIComponent($("replay-select").value)}`;
});
$("step-slider").addEventListener("input", (event) => goToStep(Number(event.target.value)));
$("replay-start").addEventListener("click", () => goToStep(0));
$("replay-prev").addEventListener("click", () => goToStep(replayStep - 1));
$("replay-next").addEventListener("click", () => goToStep(replayStep + 1));
$("replay-end").addEventListener("click", () => goToStep(replay.events.length));
$("replay-play").addEventListener("click", () => replayTimer === null ? startReplay() : stopReplay());
$("replay-speed").addEventListener("change", () => {
  if (replayTimer === null) return;
  stopReplay();
  startReplay();
});
$("replay-highlight").addEventListener("click", () => goToStep(
  replay.challenges.find((step) => step > replayStep) ?? replay.challenges[0]
));
window.addEventListener("hashchange", readRoute);

refreshSeatOptions();
request("/api/config").then((data) => { diagnosticsEnabled = data.diagnostics; }).catch(() => {});
readRoute();
