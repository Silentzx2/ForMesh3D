from __future__ import annotations

from core.scheduler.resource_planner import ResourcePlanner


class FakeGpuMonitor:
    def __init__(self, available: dict[int, int]) -> None:
        self.available = available

    def get_gpu_status(self) -> list[dict]:
        return [
            {
                "id": gpu_id,
                "name": f"GPU {gpu_id}",
                "memory_total": 16_000,
                "memory_free": free_mb,
            }
            for gpu_id, free_mb in self.available.items()
        ]

    def get_gpu_available_vram(self, gpu_id: int) -> int:
        return self.available[gpu_id]


def test_multi_gpu_plan_is_preferred_over_single_gpu_overcommit() -> None:
    planner = ResourcePlanner(FakeGpuMonitor({0: 7_000, 1: 7_000}))

    plan = planner.plan(
        {
            "model_id": "large-model",
            "vram_requirement": 12_000,
            "capabilities": {
                "multi_gpu": True,
                "multi_gpu_strategy": "accelerate_component_dispatch",
            },
        }
    )

    assert plan is not None
    assert plan.kind == "multi_gpu"
    assert plan.gpu_ids == (0, 1)
    assert plan.strategy == "accelerate_component_dispatch"


def test_low_vram_offload_is_preferred_over_overcommit() -> None:
    planner = ResourcePlanner(FakeGpuMonitor({0: 8_000}))

    plan = planner.plan(
        {
            "model_id": "offload-model",
            "vram_requirement": 12_000,
            "low_vram_requirement": 6_000,
            "capabilities": {"low_vram_supported": True},
        }
    )

    assert plan is not None
    assert plan.strategy == "single_gpu_low_vram"
    assert plan.reservation_mb == {0: 6_000}


def test_single_gpu_overcommit_remains_last_resort() -> None:
    planner = ResourcePlanner(FakeGpuMonitor({0: 5_000}))

    plan = planner.plan(
        {
            "model_id": "best-effort-model",
            "vram_requirement": 12_000,
            "capabilities": {},
        }
    )

    assert plan is not None
    assert plan.strategy == "single_gpu_overcommit"
    assert plan.gpu_ids == (0,)
