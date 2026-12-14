# In-place experiment only. Existing records have no route marker, including
# submitted claims whose serial transaction may already have been broadcast.
@gl.public.view
def jury_enrolled(self, key: str) -> bool:
    return "jury:enrolled:" + key in self.extra_state


@gl.public.view
def jury_settlement(self, key: str) -> dict:
    """Read the mutable settlement inputs from a single ledger snapshot."""
    return {"get_config": self.get_config(), "jury_config": self.jury_config(),
            "jury_enrolled": self.jury_enrolled(key), "jury_assignment": self.jury_assignment(key),
            "get": self.get(key)}


def _jury_pending(self) -> int:
    return int(self.extra_state.get("jury:pending", "0"))


def _jury_enabled(self) -> bool:
    return self.extra_state.get("jury:intake", "") == "enabled"


def _require_jury_drain(self):
    if self._jury_enabled() or self._jury_pending():
        fail("pause jury intake and drain enrolled claims first")


@gl.public.view
def jury_cutover(self) -> dict:
    return {"configured": "jury:config" in self.extra_state, "enabled": self._jury_enabled(),
            "pending": self._jury_pending(), "records": len(self.order), "credits": len(self.credited_order),
            "indexed_records": int(self.extra_state.get("jury:records", "0")),
            "indexed_credits": int(self.extra_state.get("jury:credits", "0"))}


def _jury_hashes(self, e: dict) -> list:
    return ["jury:seen:" + field + ":" + e[field] for field in ("statement_hash", "bundle_hash", "artifact_hash")]


@gl.public.view
def jury_serial_holds(self) -> dict:
    return {"blocked": self.extra_state.get("jury:blocked", ""),
            "held": json.loads(self.extra_state.get("jury:held", "{}"))}


def _historical_header(self, key: str, r: dict) -> dict:
    h = r["evidence"]
    if (h.get("id") != key or not isinstance(h.get("artifact_path"), str) or not h["artifact_path"]
            or not all(digest(h.get(field)) for field in ("statement_hash", "bundle_hash", "artifact_hash", "proposition_hash"))):
        fail("incomplete historical conflict data")
    return h


def _check_serial_hold(self, key: str, evidence_digest: str) -> dict:
    r = self._load(key)
    h = self._historical_header(key, r)
    if (not digest(evidence_digest) or r["digest"] != evidence_digest or key in self.inherited_records
            or self.jury_enrolled(key) or self.jury_assignment(key) or r["status"] != "submitted"
            or type(r["round"]) is not int or r["round"] != 0 or r["verdict"] is not None
            or type(r["adjudication_started_round"]) is not int or r["adjudication_started_round"] != 0
            or type(r["adjudication_finished_round"]) is not int or r["adjudication_finished_round"] != -1
            or r["challenges"] != [] or r["challenge_reviews"] != [] or r["deadline"] != 0 or r["credited_points"] != "0"
            or h["evidence_kind"] != "formal" or h["verification"] != "verified"
            or not matches(h["artifact_path"], r"research/artifacts/[a-z0-9][a-z0-9-]{0,63}\.json")
            or not wallet(h["contract"]) or Address(h["contract"]) != gl.message.contract_address
            or self.claims.get(h["claim_digest"], "") != key or self.author_active.get(str(h["github_author_id"]), "") != key
            or key not in self.pending_cards or self._settlement_block(h)
            or any(resource in self.extra_state for resource in self._jury_hashes(h))):
        fail("exact pending serial round zero required")
    for resource in self._content_keys(h):
        state = json.loads(self.merit_content.get(resource, "{}"))
        if (state.get("owner") != key or state.get("round") != 0 or state.get("pending") is not True
                or state.get("accepted", "") is not None or state.get("outcome", "") is not None):
            fail("intact serial content fence required")
    return h


@gl.public.write
def adopt_serial_claim(self, key: str, evidence_digest: str) -> dict:
    """Keep one old unresolved registration serial. Never begin a draw, alter its fence or authorize retry."""
    self._require_upgrader()
    self._require_jury_drain()
    cursor = int(self.extra_state.get("jury:records", "0"))
    holds = self.jury_serial_holds()
    held = holds["held"]
    if (cursor >= int(self.extra_state.get("jury:base", "0")) or self.order[cursor] != key
            or holds["blocked"] != key or len(held) >= 4 or key in held or "jury:locked:" + key in self.extra_state):
        fail("stopped historical serial cursor and available hold required")
    h = self._check_serial_hold(key, evidence_digest)
    config = self.jury_config()
    registry = gl.get_contract_at(Address(config["pool"])).view(state=StorageType.LATEST_FINAL)
    if registry.reservation(str(gl.message.contract_address).lower(), key) != {}:
        fail("serial claim already reserved")
    for address in config["juries"]:
        source = gl.get_contract_at(Address(address)).view(state=StorageType.LATEST_FINAL)
        if source.result(key) != {}:
            fail("serial claim already reviewed")
    self._reserve_local(h)
    self.extra_state["jury:locked:" + key] = "1"
    # A missing vote cannot prove that the serial review was never sent.
    # This marker outlives the active hold and any later stale-PR expiry.
    self.extra_state["jury:adopted:" + key] = evidence_digest
    held[key] = evidence_digest
    self.extra_state["jury:held"] = canonical_json(held)
    self.extra_state["jury:records"] = str(cursor + 1)
    del self.extra_state["jury:blocked"]
    return self.jury_serial_holds()


def _check_held_conflicts(self, h: dict):
    # Also protect an adopted predecessor against a later, already registered
    # serial draw. Ordinary appeal rounds continue on their original route.
    if "jury:held" in self.extra_state:
        held = self.jury_serial_holds()["held"]
        for resource in self._local_resources(h):
            owner = self.extra_state.get(resource, "")
            if owner != h["id"] and owner in held:
                fail("earlier related claim must settle first")


def _terminal_jury_history(self, key: str, record: dict):
    held = self.jury_serial_holds()["held"]
    # A held record is behind the indexing cursor. Its eventual verdict must
    # be indexed even if intake has never opened or is paused.
    if self._jury_enabled() or self.jury_enrolled(key) or key in held:
        self._index_jury_record(record)
    if key in held:
        del held[key]
        if held:
            self.extra_state["jury:held"] = canonical_json(held)
        else:
            del self.extra_state["jury:held"]
    if self.extra_state.get("jury:blocked", "") == key:
        del self.extra_state["jury:blocked"]


def _index_jury_record(self, r: dict):
    # Never infer an unused draw from expiry or a missing vote. Only an explicit
    # pre-review release is safe. Uncertain history remains serial-only.
    if (r["status"] == "expired" and r["round"] == 0 and r["verdict"] is None
            and r["adjudication_started_round"] == -1 and r["adjudication_finished_round"] == -1):
        return
    e = r["evidence"]
    enrolled = self.jury_enrolled(e["id"])
    if enrolled and not self.jury_assignment(e["id"]):
        # A jury-only registration cannot reach a draw before assignment.
        return
    for resource in self._jury_hashes(e):
        if enrolled:
            self.extra_state[resource] = "jury"
        elif resource not in self.extra_state:
            self.extra_state[resource] = "serial"


@gl.public.write
def index_jury_history(self, limit: int) -> dict:
    """Derive both indexes in native order. Stop at every unresolved registration."""
    if gl.message.sender_address != self.executor and gl.message.sender_address != self.upgrader:
        fail("executor or cold upgrader required")
    self._require_jury_drain()
    if "jury:config" not in self.extra_state or type(limit) is not int or not 1 <= limit <= 16:
        fail("configured juries and page limit 1 to 16 required")
    state = self.jury_cutover()
    cursor = state["indexed_records"]
    end = min(cursor + limit, len(self.order))
    for i in range(cursor, end):
        r = self._load(self.order[i])
        if r["status"] not in ["credited", "rejected", "expired"]:
            self.extra_state["jury:blocked"] = self.order[i]
            break
        self._historical_header(self.order[i], r)
        self._index_jury_record(r)
        cursor += 1
    self.extra_state["jury:records"] = str(cursor)
    if cursor == len(self.order):
        # Completion order can differ from registration order. Preserve the
        # most recent comparable result even outside the last 50 credits.
        remaining = limit - (cursor - state["indexed_records"])
        start = state["indexed_credits"]
        end = min(start + remaining, len(self.credited_order))
        for i in range(start, end):
            key = self.credited_order[i]
            r = self._load(key)
            # V6 omits a credit without a prior card from the review prompt.
            # Require the material before promising an older comparison.
            if r["status"] != "credited" or key not in self.prior_cards:
                fail("invalid native credit history")
            card = self._card(key, r)
            if card["id"] != key or not isinstance(card["claim"], str) or not isinstance(card["formal_statement"], str):
                fail("invalid native credit card")
            self.extra_state["jury:credited:" + r["evidence"]["proposition_hash"]] = key
        self.extra_state["jury:credits"] = str(end)
    return self.jury_cutover()


@gl.public.write
def set_jury_intake(self, enabled: bool) -> dict:
    self._require_upgrader()
    state = self.jury_cutover()
    if not state["configured"] or type(enabled) is not bool:
        fail("configured jury intake switch required")
    if enabled and not state["enabled"]:
        if state["pending"] or state["indexed_records"] != len(self.order) or state["indexed_credits"] != len(self.credited_order):
            fail("drain and index complete native history first")
        for key, bound in self.jury_serial_holds()["held"].items():
            h = self._check_serial_hold(key, bound)
            if ("jury:locked:" + key not in self.extra_state
                    or any(self.extra_state.get(s, "") != key for s in self._local_resources(h))):
                fail("lost serial conflict lock")
    self.extra_state["jury:intake"] = "enabled" if enabled else "paused"
    return self.jury_cutover()


def _admit_route(self, e: dict, jury: bool):
    if jury and (not self._jury_enabled() or e["evidence_kind"] != "formal" or e["policy"] != self.policy):
        fail("open intake and current verified formal claim required")
    if "jury:config" not in self.extra_state:
        return
    for resource in self._jury_hashes(e):
        seen = self.extra_state.get(resource, "")
        if seen == "jury" or (jury and seen):
            fail("prior review of exact content")
    # Both directions matter. A serial claim admitted while paused but before
    # the last jury claim settles must respect exactly the same active locks.
    if self._jury_enabled() or self._jury_pending() or "jury:held" in self.extra_state:
        self._reserve_local(e)
        self.extra_state["jury:locked:" + e["id"]] = "1"
    if jury:
        self.extra_state["jury:enrolled:" + e["id"]] = "1"
        self.extra_state["jury:pending"] = str(self._jury_pending() + 1)


@gl.public.write
def register_jury(self, evidence_json: str) -> str:
    return self._register_with_route(evidence_json, True)


@gl.public.write
def register_jury_pair(self, evidence: list[str]) -> list[str]:
    if gl.message.sender_address != self.verifier:
        fail("trusted verifier required")
    if not isinstance(evidence, list) or len(evidence) != 2:
        fail("pair requires two evidence records")
    self._check_pair([strict_object(item, 65536).get("id") for item in evidence], evidence)
    return [self.register_jury(item) for item in evidence]
