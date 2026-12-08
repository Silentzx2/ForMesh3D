from __future__ import annotations

import pytest
from fastmcp.exceptions import ToolError

from tools.workflows import _validate_workflow_source


def test_empty_definition_is_present_and_passed_to_backend() -> None:
    assert _validate_workflow_source(None, {}) is None


def test_workflow_source_requires_exactly_one_argument() -> None:
    with pytest.raises(ToolError, match="exactly one"):
        _validate_workflow_source(None, None)
    with pytest.raises(ToolError, match="exactly one"):
        _validate_workflow_source("workflow_123", {})


def test_workflow_id_is_validated_even_when_empty() -> None:
    assert _validate_workflow_source("workflow_123", None) == "workflow_123"
    with pytest.raises(ToolError):
        _validate_workflow_source("", None)
