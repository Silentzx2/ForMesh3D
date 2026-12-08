import { beforeEach, describe, expect, it } from 'bun:test';
import {
  addRigBone,
  buildRigTree,
  deleteRigBone,
  renameRigBone,
  setRigBoneRole,
  useRigStore,
  type RigBone,
} from './useRigStore';

describe('rig pure helpers', () => {
  it('adds root and child bones with unique names and falls back on missing parent', () => {
    const r1 = addRigBone([], { position: [0, 1, 0] });
    expect(r1.created.name).toBe('Bone');
    expect(r1.created.parentId).toBeNull();

    const r2 = addRigBone(r1.bones, { position: [0, 0.2, 0], parentId: r1.created.id });
    expect(r2.created.name).toBe('Bone_2');
    expect(r2.created.parentId).toBe(r1.created.id);

    const r3 = addRigBone(r2.bones, { position: [1, 0, 0], parentId: 'missing_id' });
    expect(r3.created.parentId).toBeNull();
  });

  it('deletes a bone, re-parents children to grandparent, and preserves relative position', () => {
    const bones: RigBone[] = [
      { id: 'hips', name: 'Hips', parentId: null, position: [0, 1, 0], role: 'Hips', visible: true },
      { id: 'spine', name: 'Spine', parentId: 'hips', position: [0, 0.3, 0], role: 'Spine', visible: true },
      { id: 'chest', name: 'Chest', parentId: 'spine', position: [0, 0.25, 0.05], role: 'Chest', visible: true },
    ];

    const res = deleteRigBone(bones, 'spine');
    expect(res.bones).toHaveLength(2);
    expect(res.nextSelectedId).toBe('hips');
    const chest = res.bones.find((b) => b.id === 'chest');
    expect(chest?.parentId).toBe('hips');
    expect(chest?.position[0]).toBeCloseTo(0);
    expect(chest?.position[1]).toBeCloseTo(0.55);
    expect(chest?.position[2]).toBeCloseTo(0.05);
  });

  it('renames cleanly and enforces unique humanoid role assignment', () => {
    const bones: RigBone[] = [
      { id: 'b1', name: 'Bone', parentId: null, position: [0, 0, 0], role: 'Hips', visible: true },
      { id: 'b2', name: 'Bone_2', parentId: 'b1', position: [0, 1, 0], role: null, visible: true },
    ];
    const renamed = renameRigBone(bones, 'b1', '  Pelvis  ');
    expect(renamed[0].name).toBe('Pelvis');
    expect(renameRigBone(renamed, 'b1', '   ')[0].name).toBe('Pelvis');

    const roled = setRigBoneRole(renamed, 'b2', 'Hips');
    expect(roled.find((b) => b.id === 'b1')?.role).toBeNull();
    expect(roled.find((b) => b.id === 'b2')?.role).toBe('Hips');
  });

  it('keeps renamed bones unique so export and mixer name maps cannot collide', () => {
    const bones: RigBone[] = [
      { id: 'b1', name: 'Hips', parentId: null, position: [0, 0, 0], role: 'Hips', visible: true },
      { id: 'b2', name: 'Spine', parentId: 'b1', position: [0, 1, 0], role: 'Spine', visible: true },
    ];
    const renamed = renameRigBone(bones, 'b2', ' Hips ');
    expect(renamed[0].name).toBe('Hips');
    expect(renamed[1].name).toBe('Hips_2');
  });

  it('builds a flat DFS tree for 150 bones without lag or cycle hangs', () => {
    let bones: RigBone[] = [];
    let parentId: string | null = null;
    for (let i = 0; i < 150; i++) {
      const res = addRigBone(bones, { position: [0, 0.1, 0], parentId });
      bones = res.bones;
      parentId = res.created.id;
    }
    const t0 = performance.now();
    const tree = buildRigTree(bones);
    const elapsedMs = performance.now() - t0;

    expect(tree).toHaveLength(150);
    expect(tree[0].depth).toBe(0);
    expect(tree[149].depth).toBe(149);
    expect(elapsedMs).toBeLessThan(25);
  });
});

describe('useRigStore undo/redo and selection', () => {
  beforeEach(() => {
    useRigStore.getState().clearRig();
    useRigStore.getState().setRigMode(false);
  });

  it('mirrors a newly placed side bone and keeps its counterpart when deleted', () => {
    useRigStore.getState().clearRig();
    const left = useRigStore.getState().addBone([-0.4, 1.2, 0], {
      name: 'LeftArm',
      role: 'LeftUpperArm',
    });
    const bones = useRigStore.getState().bones;
    expect(bones).toHaveLength(2);
    expect(useRigStore.getState().selectedId).toBe(left.id);

    const right = bones.find((b) => b.id !== left.id)!;
    expect(right.name).toBe('RightArm');
    expect(right.role).toBe('RightUpperArm');
    expect(right.position[0]).toBeCloseTo(0.4);
    expect(right.position[1]).toBeCloseTo(1.2);

    useRigStore.getState().deleteBone(left.id);
    const remaining = useRigStore.getState().bones;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(right.id);
    expect(remaining[0].position[0]).toBeCloseTo(0.4);
  });

  it('mirrors a child bone under a central parent to the opposite side', () => {
    useRigStore.getState().clearRig();
    const root = useRigStore.getState().addBone([0, 0, 0], { name: 'Root' });
    const left = useRigStore.getState().addBone([-0.6, 0, 0], {
      name: 'LeftArm',
      parentId: root.id,
    });
    const bones = useRigStore.getState().bones;
    expect(bones).toHaveLength(3);

    const right = bones.find((b) => b.name === 'RightArm');
    expect(right).toBeDefined();
    expect(right?.position[0]).toBeCloseTo(0.6);
  });

  it('does not mirror a bone placed at the centre line', () => {
    useRigStore.getState().clearRig();
    useRigStore.getState().addBone([0, 1, 0]);
    expect(useRigStore.getState().bones).toHaveLength(1);
  });

  it('supports add, rename, role, delete, undo, and redo', () => {
    const store = useRigStore.getState();
    const root = store.addBone([0, 1, 0]);
    const child = store.addBone([0, 0.5, 0]);
    expect(useRigStore.getState().bones).toHaveLength(2);
    expect(useRigStore.getState().selectedId).toBe(child.id);

    store.renameBone(root.id, 'RootHips');
    store.setBoneRole(root.id, 'Hips');
    store.deleteBone(root.id);
    expect(useRigStore.getState().bones).toHaveLength(1);
    expect(useRigStore.getState().bones[0].parentId).toBeNull();
    expect(useRigStore.getState().bones[0].position[1]).toBeCloseTo(1.5);

    store.undo();
    expect(useRigStore.getState().bones).toHaveLength(2);
    expect(useRigStore.getState().bones.find((b) => b.id === root.id)?.role).toBe('Hips');

    store.redo();
    expect(useRigStore.getState().bones).toHaveLength(1);
  });
});
