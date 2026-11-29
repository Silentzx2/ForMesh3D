"""Verify UI model params survive scheduler strip sets; yaml defaults fill gaps.

Loads the pure _build_model_inference_inputs function by AST so the test does
not import the heavy scheduler module (which needs sqlalchemy/redis in env).
"""

import ast
import sys
import unittest
from pathlib import Path

_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if _BACKEND_ROOT not in sys.path:
    sys.path.insert(0, _BACKEND_ROOT)

_SRC = Path(_BACKEND_ROOT) / "core" / "scheduler" / "multiprocess_scheduler.py"
_tree = ast.parse(_SRC.read_text(), filename=str(_SRC))

_names = {
    "_POSTPROCESS_ONLY_INPUTS",
    "_ADAPTER_OWNED_INFERENCE_PROFILE_MODEL_IDS",
    "_ADAPTER_OWNED_INFERENCE_INPUTS",
    "_RAW_MESH_MAX_QUALITY_PARAMETERS",
}
_wanted = [n for n in _tree.body if (isinstance(n, (ast.Assign, ast.AnnAssign)) and any(
    isinstance(t, ast.Name) and t.id in _names for t in (n.targets if isinstance(n, ast.Assign) else [n.target])
)) or (isinstance(n, ast.FunctionDef) and n.name in {"_build_model_inference_inputs", "_inject_default_parameters"})]

_module = ast.Module(body=_wanted, type_ignores=[])
ast.fix_missing_locations(_module)
_ns: dict = {"Optional": __import__("typing").Optional, "Dict": __import__("typing").Dict, "Any": __import__("typing").Any}
exec(compile(_module, str(_SRC), "exec"), _ns)
_build_model_inference_inputs = _ns["_build_model_inference_inputs"]
_inject_default_parameters = _ns["_inject_default_parameters"]


class ModelParamPrecedenceTest(unittest.TestCase):
    def test_model_owned_key_survives_profile_strip(self) -> None:
        owned = {"enable_flashvdm": True, "num_inference_steps": 50}
        result = _build_model_inference_inputs(
            {"enable_flashvdm": False, "num_inference_steps": 30, "target_polycount": 1000},
            model_id="hunyuan3d_shape_v21_image_to_raw_mesh",
            model_default_params=owned,
        )
        self.assertFalse(result["enable_flashvdm"])
        self.assertEqual(result["num_inference_steps"], 30)
        self.assertNotIn("target_polycount", result)

    def test_non_owned_key_still_stripped(self) -> None:
        result = _build_model_inference_inputs(
            {"enable_flashvdm": False},
            model_id="hunyuan3d_shape_v21_image_to_raw_mesh",
            model_default_params={},
        )
        self.assertNotIn("enable_flashvdm", result)

    def test_yaml_injection_fills_missing_key(self) -> None:
        defaults = {"enable_flashvdm": True}
        result = _build_model_inference_inputs({}, model_id="any", model_default_params=defaults)
        _inject_default_parameters(result, defaults)
        self.assertTrue(result["enable_flashvdm"])

    def test_direct3d_sdf_resolution_passes(self) -> None:
        result = _build_model_inference_inputs(
            {"sdf_resolution": 512},
            model_id="direct3d_s2_image_to_raw_mesh",
            model_default_params={"sdf_resolution": 1024},
        )
        self.assertEqual(result["sdf_resolution"], 512)


if __name__ == "__main__":
    unittest.main()
