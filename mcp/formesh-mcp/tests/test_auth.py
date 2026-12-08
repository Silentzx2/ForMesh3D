from __future__ import annotations

import asyncio

from auth import PersonalTokenVerifier


def test_personal_token_verifier_accepts_only_exact_token() -> None:
    async def _run() -> None:
        verifier = PersonalTokenVerifier("a" * 32)
        valid = await verifier.verify_token("a" * 32)
        invalid = await verifier.verify_token("b" * 32)
        assert valid is not None
        assert valid.client_id == "formesh3d-personal"
        assert invalid is None
    asyncio.run(_run())


def test_token_is_not_exposed_in_repr() -> None:
    verifier = PersonalTokenVerifier("secret-token-value-that-is-long-enough-123456")
    assert "secret-token-value" not in repr(verifier)
