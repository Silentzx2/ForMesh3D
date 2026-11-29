"""Direct3D-S2 stage-wise CPU offload tests (no CUDA required)."""
from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if _BACKEND_ROOT not in sys.path:
    sys.path.insert(0, _BACKEND_ROOT)

import adapters.direct3d_s2_adapter as adapter_module


class _FakeTensor:
    def __init__(self, device: str):
        self.device = str(device)

    def to(self, device: str) -> "_FakeTensor":
        return _FakeTensor(str(device))

    def detach(self) -> "_FakeTensor":
        return self

    def cpu(self) -> "_FakeTensor":
        return _FakeTensor("cpu")


class _FakeTorch:
    Tensor = _FakeTensor
    device = staticmethod(lambda value: str(value))
    cuda = types.SimpleNamespace(
        is_available=lambda: False,
        empty_cache=lambda: None,
    )


class _Component:
    def __init__(self, name: str):
        self.name = name
        self.device = "cpu"
        self.history = []

    def to(self, device: str) -> None:
        self.device = str(device)
        self.history.append(self.device)


class _FakePipeline:
    def __init__(self):
        self.dense_vae = _Component("dense_vae")
        self.dense_dit = _Component("dense_dit")
        self.dense_encoder = _Component("dense_encoder")
        self.sparse_vae_512 = _Component("sparse_vae_512")
        self.sparse_dit_512 = _Component("sparse_dit_512")
        self.sparse_encoder = _Component("sparse_encoder")
        self.sparse_vae_1024 = _Component("sparse_vae_1024")
        self.sparse_dit_1024 = _Component("sparse_dit_1024")
        self.refiner = _Component("refiner")
        self.refiner_1024 = _Component("refiner_1024")
        self.device = "cpu"
        self.components = [
            self.dense_vae, self.dense_dit, self.dense_encoder,
            self.sparse_vae_512, self.sparse_dit_512, self.sparse_encoder,
            self.sparse_vae_1024, self.sparse_dit_1024,
            self.refiner, self.refiner_1024,
        ]
        self.stage_snapshots = []
        self.latent_index_devices = []

    def to(self, device: str) -> None:
        self.device = str(device)
        for component in self.components:
            component.to(device)

    def inference(
        self, image, vae, dit, conditioner, scheduler, *args, **kwargs
    ):
        mode = kwargs["mode"]
        self.stage_snapshots.append({
            "mode": mode,
            "image": image.device,
            "vae": vae.device,
            "dit": dit.device,
            "conditioner": conditioner.device,
            "refiner": self.refiner.device,
            "refiner_1024": self.refiner_1024.device,
            "pipeline_device": self.device,
        })
        latent_index = kwargs.get("latent_index")
        if latent_index is not None:
            self.latent_index_devices.append(latent_index.device)
        return {"latent": _FakeTensor("cuda:0")}

    def __call__(self, image_path, generator, **params):
        image = _FakeTensor("cpu")
        dense = self.inference(
            image, self.dense_vae, self.dense_dit, self.dense_encoder,
            None, mode="dense",
        )
        sparse512 = self.inference(
            image, self.sparse_vae_512, self.sparse_dit_512, self.sparse_encoder,
            None, latent_index=dense["latent"], mode="sparse512",
            remove_interior=True,
        )
        sparse1024 = self.inference(
            image, self.sparse_vae_1024, self.sparse_dit_1024, self.sparse_encoder,
            None, latent_index=sparse512["latent"], mode="sparse1024",
            remove_interior=True,
        )
        return {"mesh": sparse1024["latent"]}


class Direct3DS2CPUOffloadTest(unittest.TestCase):
    def test_each_stage_alone_is_on_gpu_and_intermediates_return_to_cpu(self):
        pipeline = _FakePipeline()
        with patch.object(adapter_module, "torch", _FakeTorch):
            mesh = adapter_module._run_stagewise_cpu_offload(
                pipeline,
                "input.png",
                generator=object(),
                params={"sdf_resolution": 1024},
                gpu_device="cuda:0",
            )

        self.assertEqual(mesh.device, "cpu")
        self.assertEqual(
            [row["mode"] for row in pipeline.stage_snapshots],
            ["dense", "sparse512", "sparse1024"],
        )

        dense, sparse512, sparse1024 = pipeline.stage_snapshots
        self.assertEqual((dense["image"], dense["vae"], dense["dit"], dense["conditioner"]),
                         ("cuda:0", "cuda:0", "cuda:0", "cuda:0"))
        self.assertEqual((dense["refiner"], dense["refiner_1024"]), ("cpu", "cpu"))
        self.assertEqual((sparse512["vae"], sparse512["dit"], sparse512["conditioner"],
                          sparse512["refiner"], sparse512["refiner_1024"]),
                         ("cuda:0", "cuda:0", "cuda:0", "cuda:0", "cpu"))
        self.assertEqual((sparse1024["vae"], sparse1024["dit"], sparse1024["conditioner"],
                          sparse1024["refiner"], sparse1024["refiner_1024"]),
                         ("cuda:0", "cuda:0", "cuda:0", "cpu", "cuda:0"))
        self.assertEqual(pipeline.latent_index_devices, ["cuda:0", "cuda:0"])
        self.assertTrue(all(component.device == "cpu" for component in pipeline.components))
        self.assertEqual(pipeline.device, "cpu")
        self.assertNotIn("inference", pipeline.__dict__)


if __name__ == "__main__":
    unittest.main()
