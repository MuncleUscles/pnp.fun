# The ledger selects the shard, pins each distinct claim and releases only
# that claim at import or expiry. Cut over from a drained V6 ledger.
def _jury_slots(self, jury: str) -> list:
    return ["jury:active:" + jury, "jury:second:" + jury]


@gl.public.view
def jury_available(self, evidence_json: str) -> bool:
    """Preflight one claim on finalized state. Only registration reserves it."""
    if not self._jury_enabled() or "jury:config" not in self.extra_state:
        return False
    try:
        e = self._jury_checked_evidence(evidence_json)
    except gl.vm.UserError:
        return False
    return (e["policy"] == self.policy and e["evidence_kind"] == "formal"
            and not any(self.extra_state.get(k, "") for k in self._jury_hashes(e))
            and not any(k in self.extra_state for k in self._local_resources(e)))


@gl.public.view
def jury_capacity(self) -> dict:
    active = {}
    for jury in self.jury_config().get("juries", []):
        active[jury] = [self.extra_state[s] for s in self._jury_slots(jury) if s in self.extra_state]
    return {"depth": 2, "active": active, "pendingLimit": 32}


def _jury_free(self, juries: list, count: int) -> list:
    capacity = self.jury_capacity()
    if self._jury_pending() + count > capacity["pendingLimit"]:
        fail("settle pending jury claims first")
    # Fill emptier shards first. Keep each ordered call within the roster
    # size supported by receipt verification, even with two slots per jury.
    free = [jury for level in range(capacity["depth"]) for jury in juries
            if len(capacity["active"][jury]) <= level]
    return free[:len(juries)]


def _occupy_assignment(self, jury: str, key: str):
    for slot in self._jury_slots(jury):
        if slot not in self.extra_state:
            self.extra_state[slot] = key
            return
    fail("insufficient free juries")


def _finish_assignment(self, key: str, status: str):
    assignment = self.jury_assignment(key)
    held = [s for s in self._jury_slots(assignment["jury"]) if self.extra_state.get(s, "") == key]
    if assignment["status"] != "assigned" or len(held) != 1:
        fail("inactive jury assignment")
    del self.extra_state[held[0]]
    assignment["status"] = status
    self.extra_state["jury:assignment:" + key] = canonical_json(assignment)
