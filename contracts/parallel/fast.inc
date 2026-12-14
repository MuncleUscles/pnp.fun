# Isolated single-ledger experiment. The verifier still attests eligibility,
# the ledger reserves content and picks each slot, and only the executor may
# call judge and import a finalized vote. No cross-ledger reservation promise.
@gl.public.write
def configure_juries(self, juries: list[str]):
    self._require_upgrader()
    self._require_migrated()
    if "jury:config" in self.extra_state:
        fail("jury configuration already fixed")
    if not isinstance(juries, list) or not 2 <= len(juries) <= 4 or not all(wallet(j) for j in juries):
        fail("two to four juries required")
    juries = [j.lower() for j in juries]
    ledger = str(gl.message.contract_address).lower()
    executor = str(self.executor).lower()
    addresses = [ledger, executor, str(self.verifier).lower(), str(self.upgrader).lower(), *juries]
    if len(set(addresses)) != len(addresses):
        fail("distinct pilot addresses required")
    for address in juries:
        source = gl.get_contract_at(Address(address)).view(state=StorageType.LATEST_FINAL)
        if source.binding() != {"ledger": ledger, "executor": executor}:
            fail("wrong jury binding")
    self.extra_state["jury:base"] = str(len(self.order))
    self.extra_state["jury:config"] = canonical_json({"juries": juries})


@gl.public.write
def register_and_assign(self, evidence: list[str]) -> list[dict]:
    if gl.message.sender_address != self.verifier:
        fail("trusted verifier required")
    config = self.jury_config()
    if set(config) != {"juries"} or not self._jury_enabled():
        fail("single-ledger jury intake required")
    if not isinstance(evidence, list) or not 1 <= len(evidence) <= 4:
        fail("one to four witnesses required")
    free = [j for j in config["juries"] if "jury:active:" + j not in self.extra_state]
    if len(free) < len(evidence):
        fail("insufficient free juries")
    # The original V6 checks bind authors, dependencies and their exact
    # witnesses. An exception in any item reverts the entire transaction.
    end = len(self.credited_order)
    assignments = []
    wallets = set()
    prs = set()
    for i, witness in enumerate(evidence):
        key = strict_object(witness, 65536).get("id")
        commitment = self._register_with_route(witness, True)
        header = self._load(key)["evidence"]
        if header["wallet"].lower() in wallets or header["pr"] in prs:
            fail("independent wallets and PRs required")
        wallets.add(header["wallet"].lower())
        prs.add(header["pr"])
        # Commit lifetime fences at assignment, including for a later item
        # of this very call. Neither rejection nor expiration removes these.
        for resource in self._jury_hashes(header):
            self.extra_state[resource] = "jury"
        material = self._jury_inputs(key, witness, end)
        jury = free[i]
        assignment = {"ledger": str(gl.message.contract_address).lower(), "jury": jury,
                      "key": key, "digest": commitment, "round": 0, "status": "assigned",
                      "context": canonical_digest(material)}
        self.extra_state["jury:active:" + jury] = key
        self.extra_state["jury:history:" + key] = str(end)
        self.extra_state["jury:assignment:" + key] = canonical_json(assignment)
        assignments.append(assignment)
    return assignments


@gl.public.write
def accept_batch(self, keys: list[str], evidence: list[str]) -> list[dict]:
    if gl.message.sender_address != self.executor:
        fail("consensus executor required")
    if (not isinstance(keys, list) or not isinstance(evidence, list)
            or not 1 <= len(keys) <= 4 or len(keys) != len(evidence)
            or not all(isinstance(s, str) and s for s in keys + evidence)
            or len(set(keys)) != len(keys)):
        fail("one to four distinct keys and matching witnesses required")
    return [self.accept_jury(key, evidence[i]) for i, key in enumerate(keys)]
