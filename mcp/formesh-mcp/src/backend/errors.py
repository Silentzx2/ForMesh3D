"""Safe backend errors exposed to MCP clients."""

from __future__ import annotations

import re

_SECRET_ASSIGNMENT = re.compile(
    r"""(?ix)
    (["']?(?:authorization|proxy-authorization|p3d_api_key|formesh_mcp_token|
       huggingface_token|hf_token|openai_api_key|api[_-]?key|access[_-]?token|
       refresh[_-]?token|client[_-]?secret|password|passwd|secret|token)["']?\s*[:=]\s*)
    ("[^"]*"|'[^']*'|Bearer\s+[^\s,;]+|[^\s,;]+)
    """
)
_BEARER_CREDENTIAL = re.compile(r"(?i)\bBearer\s+[^\s,;]+")


def redact_sensitive_text(value: str, secret_values: tuple[str, ...] = ()) -> str:
    """Redact credential assignments, bearer tokens and configured service secrets."""
    text = value
    for secret in sorted({item for item in secret_values if item}, key=len, reverse=True):
        text = text.replace(secret, "[REDACTED]")
    text = _SECRET_ASSIGNMENT.sub(
        lambda match: f"{match.group(1)}[REDACTED]", text
    )
    return _BEARER_CREDENTIAL.sub("Bearer [REDACTED]", text)


class BackendError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        safe_message = redact_sensitive_text(message)
        super().__init__(safe_message)
        self.status_code = status_code
        self.message = safe_message
