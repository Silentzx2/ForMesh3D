"""Safe backend errors exposed to MCP clients."""

from __future__ import annotations


class BackendError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
