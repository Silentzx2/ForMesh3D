from __future__ import annotations

import copy
import math
import re
from pathlib import Path, PurePosixPath
from typing import Any, Dict, Mapping, Optional, Tuple

import yaml

_MISSING = object()

_PATH = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")
_TYPES = {"integer", "number", "boolean", "string"}
_WIDGETS = {"slider", "number", "toggle", "select", "pills", "text", "hidden"}
_OWNERS = {"model", "platform", "post_processing", "adapter_internal"}
_FIELDS = {"type", "default", "min", "max", "step", "options", "widget", "owner", "visibility", "description", "adapter_path"}


class _UniqueLoader(yaml.SafeLoader):
    pass


def _unique_mapping(loader: _UniqueLoader, node: yaml.nodes.MappingNode, deep: bool = False):
    result = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in result:
            raise ValueError(f"Duplicate YAML key: {key!r}")
        result[key] = loader.construct_object(value_node, deep=deep)
    return result


_UniqueLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _unique_mapping)


def _finite_number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(float(value))


def validate_parameter_schema(parameters: Any) -> Dict[str, Dict[str, Any]]:
    if not isinstance(parameters, dict):
        raise ValueError("parameters must be a mapping")
    result: Dict[str, Dict[str, Any]] = {}
    for path, raw in parameters.items():
        if not isinstance(path, str) or not _PATH.fullmatch(path):
            raise ValueError(f"Invalid parameter path: {path!r}")
        if not isinstance(raw, dict):
            raise ValueError(f"Parameter '{path}' must be a mapping")
        unknown = set(raw) - _FIELDS
        if unknown:
            raise ValueError(f"Parameter '{path}' has unsupported fields: {sorted(unknown)}")
        spec = dict(raw)
        kind = spec.get("type")
        if kind not in _TYPES or "default" not in spec:
            raise ValueError(f"Parameter '{path}' requires a supported type and default")
        default = spec["default"]
        if kind == "integer" and type(default) is not int:
            raise ValueError(f"Parameter '{path}' default must be an integer")
        if kind == "number" and not _finite_number(default):
            raise ValueError(f"Parameter '{path}' default must be a finite number")
        if kind == "boolean" and type(default) is not bool:
            raise ValueError(f"Parameter '{path}' default must be a boolean")
        if kind == "string" and not isinstance(default, str):
            raise ValueError(f"Parameter '{path}' default must be a string")
        for field in ("min", "max", "step"):
            if field not in spec:
                continue
            value = spec[field]
            if kind not in {"integer", "number"} or not _finite_number(value):
                raise ValueError(f"Parameter '{path}' {field} must be finite numeric")
            if kind == "integer" and type(value) is not int:
                raise ValueError(f"Parameter '{path}' {field} must be an integer")
        if "min" in spec and "max" in spec and spec["min"] > spec["max"]:
            raise ValueError(f"Parameter '{path}' min exceeds max")
        if "step" in spec and spec["step"] <= 0:
            raise ValueError(f"Parameter '{path}' step must be positive")
        if "min" in spec and default < spec["min"]:
            raise ValueError(f"Parameter '{path}' default is below min")
        if "max" in spec and default > spec["max"]:
            raise ValueError(f"Parameter '{path}' default is above max")
        options = spec.get("options")
        if options is not None:
            if not isinstance(options, list) or not options:
                raise ValueError(f"Parameter '{path}' options must be a non-empty list")
            for option in options:
                valid = (
                    type(option) is int if kind == "integer" else
                    _finite_number(option) if kind == "number" else
                    type(option) is bool if kind == "boolean" else
                    isinstance(option, str)
                )
                if not valid:
                    raise ValueError(f"Parameter '{path}' options do not match {kind}")
            if default not in options:
                raise ValueError(f"Parameter '{path}' default is not in options")
        widget = spec.get("widget", "hidden")
        owner = spec.get("owner")
        visibility = spec.get("visibility", "visible")
        if widget not in _WIDGETS or owner not in _OWNERS or visibility not in {"visible", "hidden"}:
            raise ValueError(f"Parameter '{path}' has invalid widget, owner, or visibility")
        if (visibility == "visible") == (widget == "hidden"):
            raise ValueError(f"Parameter '{path}' widget conflicts with visibility")
        if widget == "toggle" and kind != "boolean":
            raise ValueError(f"Parameter '{path}' toggle widget requires boolean type")
        if widget == "slider" and (kind not in {"integer", "number"} or "min" not in spec or "max" not in spec):
            raise ValueError(f"Parameter '{path}' slider widget requires numeric type with min and max")
        if widget == "number" and kind not in {"integer", "number"}:
            raise ValueError(f"Parameter '{path}' number widget requires numeric type")
        if widget in {"select", "pills"} and options is None:
            raise ValueError(f"Parameter '{path}' {widget} widget requires options")
        if widget == "text" and kind != "string":
            raise ValueError(f"Parameter '{path}' text widget requires string type")
        if "description" in spec and not isinstance(spec["description"], str):
            raise ValueError(f"Parameter '{path}' description must be a string")
        adapter_path = spec.get("adapter_path", path)
        if not isinstance(adapter_path, str) or not _PATH.fullmatch(adapter_path):
            raise ValueError(f"Parameter '{path}' has invalid adapter_path")
        spec.update(widget=widget, visibility=visibility, adapter_path=adapter_path)
        result[path] = spec
    paths = sorted(result)
    for index, path in enumerate(paths):
        if any(other.startswith(path + ".") for other in paths[index + 1:]):
            raise ValueError(f"Conflicting parameter paths: '{path}' is a parent path")
    adapter_paths = sorted(spec["adapter_path"] for spec in result.values())
    if len(adapter_paths) != len(set(adapter_paths)):
        raise ValueError("Multiple parameters map to the same adapter_path")
    for index, ap in enumerate(adapter_paths):
        if any(other.startswith(ap + ".") for other in adapter_paths[index + 1:]):
            raise ValueError(f"Conflicting adapter_path values: '{ap}' is a parent path")
    return result


def load_parameter_document(
    config_dir: Path, model_id: str, parameter_file: Any
) -> Tuple[int, Dict[str, Dict[str, Any]]]:
    if not isinstance(parameter_file, str) or not parameter_file.strip():
        raise ValueError(f"Model '{model_id}' must declare parameter_file")
    relative = PurePosixPath(parameter_file)
    if relative.is_absolute() or ".." in relative.parts or len(relative.parts) != 2 or relative.parts[0] != "models":
        raise ValueError(f"Model '{model_id}' has an unsafe parameter_file path")
    if relative.suffix not in {".yaml", ".yml"}:
        raise ValueError(f"Model '{model_id}' parameter_file must be YAML")
    models_dir = (config_dir / "models").resolve()
    raw_path = config_dir / Path(*relative.parts)
    if raw_path.is_symlink():
        raise ValueError(f"Model '{model_id}' parameter_file cannot be a symlink")
    path = raw_path.resolve(strict=True)
    if path.parent != models_dir or not path.is_file():
        raise ValueError(f"Model '{model_id}' parameter_file must stay inside {models_dir}")
    with path.open("r", encoding="utf-8") as handle:
        document = yaml.load(handle, Loader=_UniqueLoader)
    if not isinstance(document, dict) or type(document.get("schema_version")) is not int:
        raise ValueError(f"Model '{model_id}' parameter YAML requires integer schema_version")
    if document["schema_version"] != 1:
        raise ValueError(f"Unsupported parameter schema version for '{model_id}'")
    if set(document) - {"schema_version", "parameters", "upstream_revision", "audit_status"}:
        raise ValueError(f"Model '{model_id}' parameter YAML has unsupported top-level fields")
    return document["schema_version"], validate_parameter_schema(document.get("parameters"))


def load_parameter_schema(config_dir: Path, model_id: str, parameter_file: Any) -> Dict[str, Dict[str, Any]]:
    return load_parameter_document(config_dir, model_id, parameter_file)[1]


def _set_path(target: Dict[str, Any], path: str, value: Any) -> None:
    current = target
    parts = path.split(".")
    for part in parts[:-1]:
        child = current.get(part)
        if child is None:
            child = {}
            current[part] = child
        if not isinstance(child, dict):
            raise ValueError(f"Parameter path '{path}' conflicts with a scalar value")
        current = child
    current[parts[-1]] = copy.deepcopy(value)


def _get_path(source: Mapping[str, Any], path: str, default: Any = _MISSING) -> Any:
    if path in source:
        return source[path]
    current: Any = source
    for part in path.split("."):
        if not isinstance(current, Mapping) or part not in current:
            return default
        current = current[part]
    return current


def build_parameter_defaults(parameters: Mapping[str, Mapping[str, Any]]) -> Dict[str, Any]:
    result: Dict[str, Any] = {}
    for path, spec in parameters.items():
        _set_path(result, str(spec.get("adapter_path", path)), spec["default"])
    return result


def build_parameter_ui(parameters: Mapping[str, Mapping[str, Any]]) -> Dict[str, Dict[str, Any]]:
    result = {}
    for path, spec in parameters.items():
        if spec["visibility"] != "visible":
            continue
        result[path] = {key: copy.deepcopy(spec[key]) for key in ("widget", "min", "max", "step", "options") if key in spec}
    return result


def _flatten_values(value: Mapping[str, Any], prefix: str = "") -> Dict[str, Any]:
    result = {}
    for key, child in value.items():
        path = str(key) if not prefix else f"{prefix}.{key}"
        if isinstance(child, dict):
            if not child:
                raise ValueError(f"Parameter '{path}' cannot be an empty object")
            result.update(_flatten_values(child, path))
        else:
            result[path] = child
    return result


def _validate_value(path: str, value: Any, spec: Mapping[str, Any]) -> None:
    kind = spec["type"]
    valid = (
        type(value) is int if kind == "integer" else
        _finite_number(value) if kind == "number" else
        type(value) is bool if kind == "boolean" else
        isinstance(value, str)
    )
    if not valid:
        raise ValueError(f"'{path}' must be {kind}" + (" and finite" if kind == "number" else ""))
    if "min" in spec and value < spec["min"]:
        raise ValueError(f"'{path}' must be at least {spec['min']}")
    if "max" in spec and value > spec["max"]:
        raise ValueError(f"'{path}' must be at most {spec['max']}")
    if "options" in spec and value not in spec["options"]:
        raise ValueError(f"'{path}' must be one of {spec['options']}")


def validate_explicit_model_parameters(
    model_parameters: Optional[Mapping[str, Any]],
    parameters: Mapping[str, Mapping[str, Any]],
    model_id: str,
    *,
    map_to_adapter_path: bool = True,
) -> Dict[str, Any]:
    if model_parameters is None:
        return {}
    if not isinstance(model_parameters, Mapping):
        raise ValueError(f"Model '{model_id}' model_parameters must be an object")
    flattened = _flatten_values(model_parameters)
    unknown = sorted(set(flattened) - set(parameters))
    if unknown:
        raise ValueError(f"Model '{model_id}' received unknown parameters: {unknown}")
    validated: Dict[str, Any] = {}
    for path, value in flattened.items():
        spec = parameters[path]
        _validate_value(path, value, spec)
        target_path = str(spec.get("adapter_path", path)) if map_to_adapter_path else path
        _set_path(validated, target_path, value)
    return validated


def _pop_path(source: Dict[str, Any], path: str) -> Any:
    if path in source:
        return source.pop(path)
    parts = path.split(".")
    current: Any = source
    for part in parts[:-1]:
        if not isinstance(current, dict) or part not in current:
            return _MISSING
        current = current[part]
    if isinstance(current, dict) and parts[-1] in current:
        return current.pop(parts[-1])
    return _MISSING


def validate_model_parameter_inputs(inputs: Mapping[str, Any], parameters: Mapping[str, Mapping[str, Any]], model_id: str) -> Dict[str, Any]:
    result = copy.deepcopy(dict(inputs or {}))
    explicit = result.pop("model_parameters", _MISSING)
    if explicit is not _MISSING and explicit is not None:
        validated_explicit = validate_explicit_model_parameters(explicit, parameters, model_id, map_to_adapter_path=True)
        for path, spec in parameters.items():
            adapter_path = str(spec.get("adapter_path", path))
            val = _get_path(validated_explicit, adapter_path)
            if val is not _MISSING:
                _set_path(result, adapter_path, val)
    for path, spec in parameters.items():
        adapter_path = str(spec.get("adapter_path", path))
        value = _get_path(result, adapter_path)
        if value is _MISSING and adapter_path != path:
            canonical_val = _pop_path(result, path)
            if canonical_val is not _MISSING:
                value = canonical_val
                _set_path(result, adapter_path, value)
        if value is _MISSING:
            value = spec["default"]
            _set_path(result, adapter_path, value)
        _validate_value(path, value, spec)
    return result
