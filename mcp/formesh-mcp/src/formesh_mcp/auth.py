"""Personal bearer-token authentication for the MCP HTTP endpoint."""

from __future__ import annotations

import secrets

from fastmcp.server.auth import AccessToken, TokenVerifier


class PersonalTokenVerifier(TokenVerifier):
    """Validate one server-configured personal token without OAuth or token storage."""

    def __init__(self, token: str) -> None:
        if len(token) < 32:
            raise ValueError("The MCP token must contain at least 32 characters")
        super().__init__()
        self.__token = token

    async def verify_token(self, token: str) -> AccessToken | None:
        if not secrets.compare_digest(token, self.__token):
            return None
        return AccessToken(
            token=token,
            client_id="formesh3d-personal",
            scopes=[],
            expires_at=None,
        )
