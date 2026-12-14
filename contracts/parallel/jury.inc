class ResearchJury(gl.Contract):
    """Immutable pilot jury. The ledger owns all accounting and challenges."""
    ledger: Address
    executor: Address
    votes: TreeMap[str, str]

    def __init__(self, ledger: str, executor: str):
        if not wallet(ledger) or not wallet(executor) or len({Address(ledger), Address(executor), gl.message.contract_address}) != 3:
            fail("distinct ledger and executor required")
        self.ledger = Address(ledger)
        self.executor = Address(executor)

    @gl.public.view
    def binding(self) -> dict:
        return {"ledger": str(self.ledger).lower(), "executor": str(self.executor).lower()}

    @gl.public.view
    def result(self, key: str) -> dict:
        return json.loads(self.votes.get(key, "{}"))

    @gl.public.write
    def judge(self, key: str, evidence_json: str) -> dict:
        if gl.message.sender_address != self.executor:
            fail("consensus executor required")
        if key in self.votes:
            fail("jury vote already recorded")
        source = gl.get_contract_at(self.ledger).view(state=StorageType.LATEST_FINAL)
        inputs = source.jury_review(key, evidence_json)
        assignment = inputs["assignment"]
        material = inputs["material"]
        if (assignment["ledger"] != str(self.ledger).lower() or assignment["key"] != key
                or assignment["jury"] != str(gl.message.contract_address).lower()
                or assignment["round"] != 0 or assignment["context"] != canonical_digest(material)
                or assignment["digest"] != hashlib.sha256(evidence_json.encode("utf-8")).hexdigest()):
            fail("wrong jury or assigned evidence")
        rules = material["rules"]
        data = material["data"]
        e = data["submission"]
        challenged = data["challenged"]
        r = data
        if data["required_submission_reference"] != key or challenged or e["evidence_kind"] != "formal":
            fail("wrong review scope")
