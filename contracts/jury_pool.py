# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
"""Exact-content reservations for a fixed set of pilot ledgers.

The executor selects a registered claim. Its ledger supplies the finalized
fingerprints. This pool serializes reservations before any jury assignment.
"""
from genlayer import *
from genlayer.py.public_abi import StorageType
import json
import re


CONTENT_FIELDS = ("statement_hash", "bundle_hash", "artifact_hash")


def address(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", value) or value == "0x" + "0" * 40:
        raise gl.vm.UserError("nonzero address required")
    return value.lower()


class JuryPool(gl.Contract):
    executor: Address
    ledgers: DynArray[str]
    reservations: TreeMap[str, str]
    reserved: TreeMap[str, str]

    def __init__(self, executor: str, ledgers: list[str]):
        self.executor = Address(address(executor))
        if self.executor == gl.message.contract_address:
            raise gl.vm.UserError("independent executor required")
        if not isinstance(ledgers, list) or not 1 <= len(ledgers) <= 32:
            raise gl.vm.UserError("one to 32 ledgers required")
        seen = {str(gl.message.contract_address).lower(), str(self.executor).lower()}
        for value in ledgers:
            ledger = address(value)
            if ledger in seen:
                raise gl.vm.UserError("distinct ledger addresses required")
            seen.add(ledger)
            self.ledgers.append(ledger)

    @gl.public.view
    def members(self) -> list[str]:
        return list(self.ledgers)

    @gl.public.view
    def get_executor(self) -> str:
        return str(self.executor).lower()

    def _claim(self, ledger: str, key: str) -> str:
        if ledger not in self.ledgers:
            raise gl.vm.UserError("unknown jury ledger")
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}", key):
            raise gl.vm.UserError("invalid contribution id")
        return ledger + ":" + key

    @gl.public.view
    def reservation(self, ledger: str, key: str) -> dict:
        claim = self._claim(address(ledger), key)
        return json.loads(self.reservations[claim]) if claim in self.reservations else {}

    @gl.public.write
    def reserve(self, ledger: str, key: str) -> dict:
        if gl.message.sender_address != self.executor:
            raise gl.vm.UserError("consensus executor required")
        ledger = address(ledger)
        claim = self._claim(ledger, key)
        source = gl.get_contract_at(Address(ledger)).view(state=StorageType.LATEST_FINAL)
        candidate = source.jury_candidate(key)
        if not isinstance(candidate, dict) or set(candidate) != {"ledger", "pool", "key", "digest", *CONTENT_FIELDS}:
            raise gl.vm.UserError("complete jury candidate required")
        if candidate["ledger"] != ledger or candidate["pool"] != str(gl.message.contract_address).lower() or candidate["key"] != key:
            raise gl.vm.UserError("jury candidate identity mismatch")
        for field in ("digest", *CONTENT_FIELDS):
            if not isinstance(candidate[field], str) or not re.fullmatch(r"[0-9a-f]{64}", candidate[field]):
                raise gl.vm.UserError("invalid jury candidate hash")
        if claim in self.reservations:
            if json.loads(self.reservations[claim]) != candidate:
                raise gl.vm.UserError("jury candidate changed after reservation")
            return candidate

        # Match each fingerprint independently, as on the research ledger.
        fingerprints = [field + ":" + candidate[field] for field in CONTENT_FIELDS]
        if any(fingerprint in self.reserved for fingerprint in fingerprints):
            raise gl.vm.UserError("exact content already reserved in jury pool")
        for fingerprint in fingerprints:
            self.reserved[fingerprint] = claim
        self.reservations[claim] = json.dumps(candidate, sort_keys=True)
        return candidate

    @gl.public.write
    def reserve_pair(self, ledger: str, keys: list[str]) -> list[dict]:
        if gl.message.sender_address != self.executor:
            raise gl.vm.UserError("consensus executor required")
        if not isinstance(keys, list) or len(keys) != 2 or keys[0] == keys[1]:
            raise gl.vm.UserError("pair requires two distinct claims")
        return [self.reserve(ledger, key) for key in keys]

    @gl.public.write
    def release_unassigned(self, ledger: str, key: str):
        """Only a permanently expired claim that never received a draw can release its hashes."""
        if gl.message.sender_address != self.executor:
            raise gl.vm.UserError("consensus executor required")
        ledger = address(ledger)
        claim = self._claim(ledger, key)
        if claim not in self.reservations:
            raise gl.vm.UserError("missing reservation")
        reserved = json.loads(self.reservations[claim])
        source = gl.get_contract_at(Address(ledger)).view(state=StorageType.LATEST_FINAL)
        if source.jury_abandoned(key) != reserved:
            raise gl.vm.UserError("finalized unassigned expiry required")
        fingerprints = [field + ":" + reserved[field] for field in CONTENT_FIELDS]
        if any(self.reserved.get(fingerprint, "") != claim for fingerprint in fingerprints):
            raise gl.vm.UserError("reservation owner changed")
        for fingerprint in fingerprints:
            del self.reserved[fingerprint]
        del self.reservations[claim]
