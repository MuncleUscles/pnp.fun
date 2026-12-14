# Appended only to the isolated ledger build. All new keys use the V6 extension map.
@gl.public.write
def configure_juries(self, pool: str, juries: list[str]):
    if gl.message.sender_address != self.upgrader:
        fail("cold pilot configurator required")
    if len(self.order) or "jury:config" in self.extra_state:
        fail("jury configuration already fixed")
    if not wallet(pool) or not isinstance(juries, list) or not 2 <= len(juries) <= 4 or not all(wallet(j) for j in juries):
        fail("one pool and two to four juries required")
    pool = pool.lower()
    juries = [j.lower() for j in juries]
    ledger = str(gl.message.contract_address).lower()
    executor = str(self.executor).lower()
    addresses = [ledger, pool, executor, str(self.verifier).lower(), str(self.upgrader).lower(), *juries]
    if len(set(addresses)) != len(addresses):
        fail("distinct pilot addresses required")
    registry = gl.get_contract_at(Address(pool)).view(state=StorageType.LATEST_FINAL)
    if ledger not in registry.members() or registry.get_executor() != executor:
        fail("unrecognized pool membership or executor")
    for address in juries:
        source = gl.get_contract_at(Address(address)).view(state=StorageType.LATEST_FINAL)
        if source.binding() != {"ledger": ledger, "executor": executor}:
            fail("wrong jury binding")
    self.extra_state["jury:config"] = canonical_json({"pool": pool, "juries": juries})


@gl.public.view
def jury_config(self) -> dict:
    return json.loads(self.extra_state.get("jury:config", "{}"))


def _local_resources(self, e: dict) -> list:
    # Equal propositions may have different definitions. Serialize comparison,
    # never reject the second as a duplicate solely from this hash.
    return ["jury:prop:" + e["proposition_hash"], "jury:path:" + e["artifact_path"]]


def _reserve_local(self, e: dict):
    if not self.jury_config() or e["evidence_kind"] != "formal" or e["policy"] != self.policy:
        fail("configured formal pilot and current policy required")
    for resource in self._local_resources(e):
        if resource in self.extra_state:
            fail("earlier related claim must settle first")
    for resource in self._local_resources(e):
        self.extra_state[resource] = e["id"]


def _release_local(self, e: dict):
    for resource in self._local_resources(e):
        if self.extra_state.get(resource, "") == e["id"]:
            del self.extra_state[resource]
    if self.jury_assignment(e["id"]).get("status") == "assigned":
        self._finish_assignment(e["id"], "closed")


def _finish_assignment(self, key: str, status: str):
    assignment = self.jury_assignment(key)
    slot = "jury:active:" + assignment["jury"]
    if assignment["status"] != "assigned" or self.extra_state.get(slot, "") != key:
        fail("inactive jury assignment")
    del self.extra_state[slot]
    assignment["status"] = status
    self.extra_state["jury:assignment:" + key] = canonical_json(assignment)


@gl.public.view
def jury_candidate(self, key: str) -> dict:
    if key not in self.records:
        return {}
    r = self._load(key)
    h = r["evidence"]
    if r["status"] != "submitted" or r["round"] != 0 or h["evidence_kind"] != "formal" or h["policy"] != self.policy:
        return {}
    return self._pool_identity(key, r)


@gl.public.view
def jury_abandoned(self, key: str) -> dict:
    if key not in self.records or self.jury_assignment(key):
        return {}
    r = self._load(key)
    if (r["status"] != "expired" or r["round"] != 0 or r["verdict"] is not None
            or r["adjudication_started_round"] != -1 or r["adjudication_finished_round"] != -1):
        return {}
    return self._pool_identity(key, r)


def _pool_identity(self, key: str, r: dict) -> dict:
    h = r["evidence"]
    return {"ledger": str(gl.message.contract_address).lower(), "pool": self.jury_config()["pool"],
            "key": key, "digest": r["digest"], "statement_hash": h["statement_hash"],
            "bundle_hash": h["bundle_hash"], "artifact_hash": h["artifact_hash"]}


@gl.public.view
def jury_assignment(self, key: str) -> dict:
    return json.loads(self.extra_state.get("jury:assignment:" + key, "{}"))


def _jury_priors(self, e: dict, end: int) -> list:
    # The V6 recent-history window as it stood at assignment. An unrelated
    # merge must not give an in-flight case a fresh draw. Force the last
    # comparable proposition back into context even after 50 unrelated credits.
    if end > len(self.credited_order):
        fail("invalid history snapshot")
    ids = [self.credited_order[i] for i in range(max(0, end - 50), end)]
    previous = self.extra_state.get("jury:credited:" + e["proposition_hash"], "")
    for item in [*e["dependencies"], *e["related_contributions"], previous]:
        if item and item not in ids:
            ids.append(item)
    return ids


def _jury_inputs(self, key: str, evidence_json: str, end: int) -> dict:
    r = self._load(key)
    if not self.jury_candidate(key) or r["adjudication_started_round"] != 0 or r["adjudication_finished_round"] != -1:
        fail("no pending initial review")
    e = self._witness(r, evidence_json)
    if self._settlement_block(r["evidence"]) or any(self.extra_state.get(s, "") != key for s in self._local_resources(e)):
        fail("conflicting credit or release")
    return self._jury_material(key, r, e, end)


@gl.public.write
def assign_jury(self, key: str, evidence_json: str) -> dict:
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    if self.jury_assignment(key):
        fail("jury already assigned")
    end = len(self.credited_order)
    material = self._jury_inputs(key, evidence_json, end)
    candidate = self.jury_candidate(key)
    registry = gl.get_contract_at(Address(candidate["pool"])).view(state=StorageType.LATEST_FINAL)
    if registry.reservation(candidate["ledger"], key) != candidate:
        fail("exact finalized pool reservation required")
    for address in self.jury_config()["juries"]:
        slot = "jury:active:" + address
        if slot not in self.extra_state:
            assignment = {"ledger": candidate["ledger"], "pool": candidate["pool"], "jury": address,
                          "key": key, "digest": candidate["digest"], "round": 0, "status": "assigned",
                          "context": canonical_digest(material)}
            self.extra_state[slot] = key
            self.extra_state["jury:history:" + key] = str(end)
            self.extra_state["jury:assignment:" + key] = canonical_json(assignment)
            return assignment
    fail("all juries occupied")


@gl.public.view
def jury_review(self, key: str, evidence_json: str) -> dict:
    assignment = self.jury_assignment(key)
    if assignment.get("status") != "assigned":
        fail("active assignment required")
    end = int(self.extra_state["jury:history:" + key])
    material = self._jury_inputs(key, evidence_json, end)
    if canonical_digest(material) != assignment["context"]:
        fail("review context changed")
    del assignment["status"]
    return {"assignment": assignment, "material": material}


@gl.public.write
def accept_jury(self, key: str, evidence_json: str) -> dict:
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    inputs = self.jury_review(key, evidence_json)
    route = inputs["assignment"]
    source = gl.get_contract_at(Address(route["jury"])).view(state=StorageType.LATEST_FINAL)
    result = source.result(key)
    if not isinstance(result, dict) or set(result) != set(route) | {"verdict"} or type(result["round"]) is not int:
        fail("finalized jury result required")
    if any(result[name] != value for name, value in route.items()):
        fail("verdict does not match assigned review")
    v = checked_vote(inputs["material"], result["verdict"])
    r = self._load(key)
    v["award"] = str(merit_award(v, r["evidence"]["evidence_kind"]))
    verdict = compact_verdict(v)
    self._remember_merit(r["evidence"], verdict)
    r["adjudication_finished_round"] = 0
    r["verdict"] = verdict
    r["status"] = "provisional"
    r["deadline"] = now() + int(self.window)
    self._finish_assignment(key, "consumed")
    self._save(key, r)
    return {**verdict, "round_reason": v["reason"]}


# Exactly two independent claims regardless of jury count. A failed operation
# aborts the transaction. Never catch a failed second item or retry a vote.
def _check_pair(self, keys: list[str], values: list[str]):
    for items in (keys, values):
        if not isinstance(items, list) or len(items) != 2 or not all(isinstance(s, str) and s for s in items):
            fail("pair requires two values")
    if keys[0] == keys[1]:
        fail("pair requires distinct claims")


@gl.public.write
def register_pair(self, evidence: list[str]) -> list[str]:
    if gl.message.sender_address != self.verifier:
        fail("trusted verifier required")
    if not isinstance(evidence, list) or len(evidence) != 2:
        fail("pair requires two evidence records")
    self._check_pair([strict_object(item, 65536).get("id") for item in evidence], evidence)
    return [self.register(item) for item in evidence]


@gl.public.write
def assign_pair(self, keys: list[str], evidence: list[str]) -> list[dict]:
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    self._check_pair(keys, evidence)
    return [self.assign_jury(keys[i], evidence[i]) for i in range(2)]


@gl.public.write
def accept_pair(self, keys: list[str], evidence: list[str]) -> list[dict]:
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    self._check_pair(keys, evidence)
    return [self.accept_jury(keys[i], evidence[i]) for i in range(2)]


@gl.public.write
def confirm_pair(self, keys: list[str], heads: list[str], merges: list[str]) -> list[dict]:
    if gl.message.sender_address != self.executor:
        fail("merge executor required")
    self._check_pair(keys, heads)
    self._check_pair(keys, merges)
    return [self.confirm_merge(keys[i], heads[i], merges[i]) for i in range(2)]


@gl.public.write
def advance_juries(self, finished: list[str], finished_evidence: list[str],
                   fresh: list[str], fresh_evidence: list[str],
                   settlements: list[str], heads: list[str], merges: list[str]) -> dict:
    """Reuse jury slots in one atomic ledger transaction. Never confirm a new verdict here."""
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    # Validate the entire shape before mutating any record. Singletons let an
    # available jury progress without waiting for a slow or conflicted peer.
    for column in (finished, finished_evidence, fresh, fresh_evidence, settlements, heads, merges):
        if not isinstance(column, list) or len(column) > 2 or not all(isinstance(s, str) and s for s in column):
            fail("jury cycle requires bounded string lists")
    if (not finished or not (settlements or fresh) or len(finished) != len(finished_evidence)
            or len(fresh) != len(fresh_evidence) or len(settlements) != len(heads) or len(heads) != len(merges)):
        fail("jury cycle requires matching groups")
    keys = finished + fresh + settlements
    if len(set(keys)) != len(keys):
        fail("jury cycle requires distinct claims")
    # Existing settlement checks enforce the challenge window and exact head.
    # Newly assigned juries see these credits. Previously assigned juries must
    # still match their original context. Any error rolls back the entire call.
    settled = [self.confirm_merge(key, heads[i], merges[i]) for i, key in enumerate(settlements)]
    accepted = [self.accept_jury(key, finished_evidence[i]) for i, key in enumerate(finished)]
    assigned = [self.assign_jury(key, fresh_evidence[i]) for i, key in enumerate(fresh)]
    return {"settled": settled, "accepted": accepted, "assigned": assigned}
