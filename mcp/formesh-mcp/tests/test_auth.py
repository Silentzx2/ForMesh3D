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


def test_token_rotation_is_applied_without_restarting_verifier(tmp_path) -> None:
    env_file = tmp_path / ".env"
    first = "a" * 43
    second = "b" * 43
    env_file.write_text(
        f"FORMESH_MCP_ENABLED=true\nFORMESH_MCP_TOKEN={first}\n",
        encoding="utf-8",
    )
    verifier = PersonalTokenVerifier(first, enabled=False, env_file=env_file)

    async def _run() -> None:
        assert await verifier.verify_token(first) is not None
        env_file.write_text(
            f"FORMESH_MCP_ENABLED=true\nFORMESH_MCP_TOKEN={second}\n",
            encoding="utf-8",
        )
        assert await verifier.verify_token(first) is None
        assert await verifier.verify_token(second) is not None

    asyncio.run(_run())


def test_disabled_or_missing_token_fails_closed(tmp_path) -> None:
    env_file = tmp_path / ".env"
    token = "c" * 43
    env_file.write_text(
        f"FORMESH_MCP_ENABLED=false\nFORMESH_MCP_TOKEN={token}\n",
        encoding="utf-8",
    )
    verifier = PersonalTokenVerifier(token, env_file=env_file)

    async def _run() -> None:
        assert await verifier.verify_token(token) is None
        env_file.write_text("FORMESH_MCP_ENABLED=true\n", encoding="utf-8")
        assert await verifier.verify_token(token) is None

    asyncio.run(_run())



def test_malformed_or_duplicate_env_credentials_fail_closed(tmp_path) -> None:
    env_file = tmp_path / ".env"
    token = "d" * 43
    verifier = PersonalTokenVerifier(token, enabled=True, env_file=env_file)

    async def _run() -> None:
        env_file.write_text(
            'FORMESH_MCP_ENABLED=true\nFORMESH_MCP_TOKEN="unterminated\n',
            encoding="utf-8",
        )
        assert await verifier.verify_token(token) is None

        env_file.write_text(
            f"FORMESH_MCP_ENABLED=true\nFORMESH_MCP_TOKEN={token}\n"
            f"FORMESH_MCP_TOKEN={token}\n",
            encoding="utf-8",
        )
        assert await verifier.verify_token(token) is None

    asyncio.run(_run())
