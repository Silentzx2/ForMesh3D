import { create } from 'zustand';

/**
 * Godot SkeletonProfileHumanoid role IDs used as the canonical role vocabulary
 * across bone placement, Mixamo export presets, and retargeting.
 */
export const HUMANOID_ROLES = [
  'Hips',
  'Spine',
  'Chest',
  'UpperChest',
  'Neck',
  'Head',
  'LeftShoulder',
  'LeftUpperArm',
  'LeftLowerArm',
  'LeftHand',
  'RightShoulder',
  'RightUpperArm',
  'RightLowerArm',
  'RightHand',
  'LeftUpperLeg',
  'LeftLowerLeg',
  'LeftFoot',
  'LeftToes',
  'RightUpperLeg',
  'RightLowerLeg',
  'RightFoot',
  'RightToes',
] as const;

export type HumanoidRole = (typeof HUMANOID_ROLES)[number];
export type RigInteractionMode = 'select' | 'add';
export type RigBindStatus = 'idle' | 'binding' | 'bound' | 'error';
export type Vec3Tuple = [number, number, number];

export interface RigBone {
  id: string;
  name: string;
  parentId: string | null;
  position: Vec3Tuple;
  role: HumanoidRole | null;
  visible: boolean;
}

export interface RigTreeNode {
  bone: RigBone;
  depth: number;
}

const MAX_UNDO_HISTORY = 50;

function cloneBones(bones: readonly RigBone[]): RigBone[] {
  return bones.map((b) => ({
    ...b,
    position: [b.position[0], b.position[1], b.position[2]],
  }));
}

function nextUniqueBoneName(bones: readonly RigBone[], base = 'Bone'): string {
  const used = new Set(bones.map((b) => b.name));
  if (!used.has(base)) return base;
  let idx = 2;
  while (used.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

export function createBoneId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bone_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `bone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

type RigSide = 'left' | 'right';
const SIDE_EPSILON = 1e-4;

/** Swap a side-specific humanoid role; central roles are unchanged. */
export function mirrorHumanoidRole(role: HumanoidRole | null): HumanoidRole | null {
  if (!role) return null;
  if (role.startsWith('Left')) return `Right${role.slice(4)}` as HumanoidRole;
  if (role.startsWith('Right')) return `Left${role.slice(5)}` as HumanoidRole;
  return role;
}

/** Mirror the side token in a bone name, or append the opposite side suffix. */
export function mirrorBoneName(name: string, side: RigSide): string {
  const opposite = (word: string) => word.toLowerCase() === 'left' ? 'Right' : 'Left';
  const swapped = name
    .replace(/^(Left|Right)/i, (_match, word: string) => opposite(word))
    .replace(/_(Left|Right)$/i, (_match, word: string) => `_${opposite(word)}`)
    .replace(/_([LR])$/i, (_match, letter: string) => letter.toUpperCase() === 'L' ? '_R' : '_L');
  return swapped === name ? `${name}_${side === 'left' ? 'R' : 'L'}` : swapped;
}

function boneWorldPosition(bones: readonly RigBone[], bone: RigBone): Vec3Tuple {
  let [x, y, z] = bone.position;
  let parentId = bone.parentId;
  const visited = new Set([bone.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = bones.find((b) => b.id === parentId);
    if (!parent) break;
    x += parent.position[0];
    y += parent.position[1];
    z += parent.position[2];
    parentId = parent.parentId;
  }
  return [x, y, z];
}

function boneSide(bone: RigBone, worldX: number): RigSide | null {
  if (bone.role?.startsWith('Left')) return 'left';
  if (bone.role?.startsWith('Right')) return 'right';
  if (/^(Left|_Left|_L)|(_Left|_L)$/i.test(bone.name)) return 'left';
  if (/^(Right|_Right|_R)|(_Right|_R)$/i.test(bone.name)) return 'right';
  if (worldX < -SIDE_EPSILON) return 'left';
  if (worldX > SIDE_EPSILON) return 'right';
  return null;
}

/**
 * Append the mirrored counterpart of a just-added bone across the model X=0 plane.
 * A matching counterpart (role or name) is never duplicated; deletion stays one-sided.
 */
export function addMirroredRigBone(
  bones: readonly RigBone[],
  sourceId: string,
): RigBone[] {
  const source = bones.find((b) => b.id === sourceId);
  if (!source) return cloneBones(bones);

  const [worldX, worldY, worldZ] = boneWorldPosition(bones, source);
  const side = boneSide(source, worldX);
  if (!side) return cloneBones(bones);

  const mirrorName = mirrorBoneName(source.name, side);
  const ownRole = mirrorHumanoidRole(source.role);
  const roleTaken = ownRole && bones.some((b) => b.role === ownRole);
  const mirrorRole = ownRole && ownRole !== source.role && !roleTaken ? ownRole : null;
  const nameTaken = bones.some(
    (b) => b.id !== source.id && b.name.toLowerCase() === mirrorName.toLowerCase(),
  );
  if (nameTaken || (mirrorRole && bones.some((b) => b.role === mirrorRole))) {
    return cloneBones(bones);
  }

  const sourceParent = source.parentId ? bones.find((b) => b.id === source.parentId) : undefined;
  let mirrorParentId: string | null = null;
  let parentWorld: Vec3Tuple = [0, 0, 0];
  if (sourceParent) {
    const parentRole = mirrorHumanoidRole(sourceParent.role);
    const parentName = mirrorBoneName(sourceParent.name, side);
    const counterpart = bones.find(
      (b) =>
        b.id !== source.id &&
        ((parentRole && b.role === parentRole) ||
          b.name.toLowerCase() === parentName.toLowerCase()),
    );
    if (counterpart) {
      mirrorParentId = counterpart.id;
      parentWorld = boneWorldPosition(bones, counterpart);
    }
  }

  const local: Vec3Tuple = [
    -worldX - parentWorld[0],
    worldY - parentWorld[1],
    worldZ - parentWorld[2],
  ];
  const result = addRigBone(bones, {
    position: local,
    parentId: mirrorParentId,
    name: nextUniqueBoneName(bones, mirrorName),
    role: mirrorRole,
  });
  return result.bones;
}

/** Pure helper: append a bone under parentId (or root if missing/null). */
export function addRigBone(
  bones: readonly RigBone[],
  input: {
    id?: string;
    name?: string;
    parentId?: string | null;
    position: Vec3Tuple;
    role?: HumanoidRole | null;
  },
): { bones: RigBone[]; created: RigBone } {
  const validParentId =
    input.parentId && bones.some((b) => b.id === input.parentId) ? input.parentId : null;
  const created: RigBone = {
    id: input.id || createBoneId(),
    name: input.name?.trim() || nextUniqueBoneName(bones, input.role ?? 'Bone'),
    parentId: validParentId,
    position: [input.position[0], input.position[1], input.position[2]],
    role: input.role ?? null,
    visible: true,
  };
  const next = cloneBones(bones);
  if (created.role) {
    for (const bone of next) {
      if (bone.role === created.role) bone.role = null;
    }
  }
  next.push(created);
  return { bones: next, created };
}

/**
 * Pure helper: remove a bone and re-parent its direct children to its parent,
 * preserving each child's position relative to the new parent.
 */
export function deleteRigBone(
  bones: readonly RigBone[],
  id: string,
): { bones: RigBone[]; nextSelectedId: string | null } {
  const target = bones.find((b) => b.id === id);
  if (!target) {
    return { bones: cloneBones(bones), nextSelectedId: null };
  }
  const next: RigBone[] = [];
  for (const bone of bones) {
    if (bone.id === id) continue;
    if (bone.parentId === id) {
      next.push({
        ...bone,
        parentId: target.parentId,
        position: [
          bone.position[0] + target.position[0],
          bone.position[1] + target.position[1],
          bone.position[2] + target.position[2],
        ],
      });
    } else {
      next.push({ ...bone, position: [...bone.position] as Vec3Tuple });
    }
  }
  return { bones: next, nextSelectedId: target.parentId };
}

export function renameRigBone(bones: readonly RigBone[], id: string, name: string): RigBone[] {
  const trimmed = name.trim();
  if (!trimmed) return cloneBones(bones);
  const others = bones.filter((b) => b.id !== id);
  const uniqueName = others.some((b) => b.name === trimmed)
    ? nextUniqueBoneName(others, trimmed)
    : trimmed;
  return bones.map((b) =>
    b.id === id ? { ...b, name: uniqueName, position: [...b.position] as Vec3Tuple } : { ...b, position: [...b.position] as Vec3Tuple },
  );
}

/** Pure helper: assign a unique humanoid role (clears any previous owner of that role). */
export function setRigBoneRole(
  bones: readonly RigBone[],
  id: string,
  role: HumanoidRole | null,
): RigBone[] {
  return bones.map((b) => {
    const pos: Vec3Tuple = [b.position[0], b.position[1], b.position[2]];
    if (b.id === id) return { ...b, role, position: pos };
    if (role !== null && b.role === role) return { ...b, role: null, position: pos };
    return { ...b, position: pos };
  });
}

export function toggleRigBoneVisibility(bones: readonly RigBone[], id: string): RigBone[] {
  return bones.map((b) =>
    b.id === id ? { ...b, visible: !b.visible, position: [...b.position] as Vec3Tuple } : { ...b, position: [...b.position] as Vec3Tuple },
  );
}

export function moveRigBone(bones: readonly RigBone[], id: string, position: Vec3Tuple): RigBone[] {
  return bones.map((b) =>
    b.id === id ? { ...b, position: [position[0], position[1], position[2]] } : { ...b, position: [...b.position] as Vec3Tuple },
  );
}

/** Pure O(N) DFS hierarchy builder safe against cycles or dangling parents. */
export function buildRigTree(bones: readonly RigBone[]): RigTreeNode[] {
  const byId = new Map<string, RigBone>();
  const childrenMap = new Map<string | null, RigBone[]>();

  for (const bone of bones) {
    byId.set(bone.id, bone);
  }
  for (const bone of bones) {
    const parentKey = bone.parentId && byId.has(bone.parentId) && bone.parentId !== bone.id ? bone.parentId : null;
    const list = childrenMap.get(parentKey);
    if (list) list.push(bone);
    else childrenMap.set(parentKey, [bone]);
  }

  const out: RigTreeNode[] = [];
  const visited = new Set<string>();
  const visit = (bone: RigBone, depth: number) => {
    if (visited.has(bone.id)) return;
    visited.add(bone.id);
    const kids = childrenMap.get(bone.id) ?? [];
    out.push({ bone, depth });
    for (const child of kids) {
      visit(child, depth + 1);
    }
  };

  for (const root of childrenMap.get(null) ?? []) {
    visit(root, 0);
  }
  for (const bone of bones) {
    if (!visited.has(bone.id)) visit(bone, 0);
  }
  return out;
}

export interface RigState {
  isRigMode: boolean;
  mode: RigInteractionMode;
  bones: RigBone[];
  selectedId: string | null;
  hasBoundSkin: boolean;
  needsBind: boolean;
  bindStatus: RigBindStatus;
  bindProgress: number;
  bindError: string | null;
  bindRequestId: number;
  undoStack: RigBone[][];
  redoStack: RigBone[][];

  setRigMode: (active: boolean) => void;
  toggleRigMode: () => void;
  setMode: (mode: RigInteractionMode) => void;
  selectBone: (id: string | null) => void;
  addBone: (position: Vec3Tuple, options?: { parentId?: string | null; name?: string; role?: HumanoidRole | null }) => RigBone;
  deleteBone: (id?: string | null) => void;
  renameBone: (id: string, name: string) => void;
  setBoneRole: (id: string, role: HumanoidRole | null) => void;
  toggleBoneVisibility: (id: string) => void;
  moveBone: (id: string, position: Vec3Tuple, recordUndo?: boolean) => void;
  pushUndoSnapshot: (snapshot?: RigBone[]) => void;
  requestBind: () => void;
  setBindProgress: (progress: number) => void;
  completeBind: () => void;
  failBind: (message: string) => void;
  cancelBind: () => void;
  loadExistingBones: (bones: RigBone[], hasBoundSkin: boolean) => void;
  undo: () => void;
  redo: () => void;
  clearRig: () => void;
}

function pushHistory(stack: RigBone[][], snapshot: RigBone[]): RigBone[][] {
  const next = [...stack, snapshot];
  return next.length > MAX_UNDO_HISTORY ? next.slice(next.length - MAX_UNDO_HISTORY) : next;
}

export const useRigStore = create<RigState>((set, get) => ({
  isRigMode: false,
  mode: 'select',
  bones: [],
  selectedId: null,
  hasBoundSkin: false,
  needsBind: false,
  bindStatus: 'idle',
  bindProgress: 0,
  bindError: null,
  bindRequestId: 0,
  undoStack: [],
  redoStack: [],

  setRigMode: (active) =>
    set((state) => ({
      isRigMode: active,
      mode: active ? state.mode : 'select',
    })),

  toggleRigMode: () =>
    set((state) => ({
      isRigMode: !state.isRigMode,
      mode: !state.isRigMode ? state.mode : 'select',
    })),

  setMode: (mode) => set({ mode }),

  selectBone: (id) => set({ selectedId: id }),

  addBone: (position, options) => {
    const state = get();
    const parentId = options?.parentId !== undefined ? options.parentId : state.selectedId;
    const prevSnapshot = cloneBones(state.bones);
    const added = addRigBone(state.bones, {
      position,
      parentId,
      name: options?.name,
      role: options?.role,
    });
    const mirroredBones = addMirroredRigBone(added.bones, added.created.id);
    set({
      bones: mirroredBones,
      selectedId: added.created.id,
      needsBind: state.hasBoundSkin ? true : state.needsBind,
      undoStack: pushHistory(state.undoStack, prevSnapshot),
      redoStack: [],
    });
    return added.created;
  },

  deleteBone: (targetId) => {
    const state = get();
    const id = targetId ?? state.selectedId;
    if (!id || !state.bones.some((b) => b.id === id)) return;
    const prevSnapshot = cloneBones(state.bones);
    const { bones, nextSelectedId } = deleteRigBone(state.bones, id);
    set({
      bones,
      selectedId: state.selectedId === id ? nextSelectedId : state.selectedId,
      needsBind: state.hasBoundSkin ? true : state.needsBind,
      undoStack: pushHistory(state.undoStack, prevSnapshot),
      redoStack: [],
    });
  },

  renameBone: (id, name) => {
    const state = get();
    const existing = state.bones.find((b) => b.id === id);
    const trimmed = name.trim();
    if (!existing || !trimmed || existing.name === trimmed) return;
    const prevSnapshot = cloneBones(state.bones);
    set({
      bones: renameRigBone(state.bones, id, trimmed),
      undoStack: pushHistory(state.undoStack, prevSnapshot),
      redoStack: [],
    });
  },

  setBoneRole: (id, role) => {
    const state = get();
    const existing = state.bones.find((b) => b.id === id);
    if (!existing || existing.role === role) return;
    const prevSnapshot = cloneBones(state.bones);
    set({
      bones: setRigBoneRole(state.bones, id, role),
      undoStack: pushHistory(state.undoStack, prevSnapshot),
      redoStack: [],
    });
  },

  toggleBoneVisibility: (id) => {
    const state = get();
    if (!state.bones.some((b) => b.id === id)) return;
    set({ bones: toggleRigBoneVisibility(state.bones, id) });
  },

  moveBone: (id, position, recordUndo = false) => {
    const state = get();
    if (!state.bones.some((b) => b.id === id)) return;
    const prevSnapshot = recordUndo ? cloneBones(state.bones) : null;
    set({
      bones: moveRigBone(state.bones, id, position),
      needsBind: state.hasBoundSkin ? true : state.needsBind,
      ...(prevSnapshot
        ? {
            undoStack: pushHistory(state.undoStack, prevSnapshot),
            redoStack: [],
          }
        : {}),
    });
  },

  pushUndoSnapshot: (snapshot) => {
    const state = get();
    const snap = snapshot ? cloneBones(snapshot) : cloneBones(state.bones);
    set({
      undoStack: pushHistory(state.undoStack, snap),
      redoStack: [],
    });
  },

  requestBind: () =>
    set((state) => {
      if (state.bones.length === 0 || state.bindStatus === 'binding') return state;
      return {
        bindStatus: 'binding',
        bindProgress: 0,
        bindError: null,
        bindRequestId: state.bindRequestId + 1,
      };
    }),

  setBindProgress: (progress) =>
    set((state) =>
      state.bindStatus === 'binding'
        ? { bindProgress: Math.max(0, Math.min(1, progress)) }
        : state,
    ),

  completeBind: () =>
    set({
      hasBoundSkin: true,
      needsBind: false,
      bindStatus: 'bound',
      bindProgress: 1,
      bindError: null,
    }),

  failBind: (message) =>
    set((state) => ({
      bindStatus: state.hasBoundSkin ? 'bound' : 'error',
      bindProgress: 0,
      bindError: message,
    })),

  cancelBind: () =>
    set((state) => ({
      bindStatus: state.hasBoundSkin ? 'bound' : 'idle',
      bindProgress: 0,
      bindError: null,
      bindRequestId: state.bindRequestId + 1,
    })),

  loadExistingBones: (bones, hasBoundSkin) =>
    set({
      bones: cloneBones(bones),
      selectedId: bones[0]?.id ?? null,
      hasBoundSkin,
      needsBind: false,
      bindStatus: hasBoundSkin ? 'bound' : 'idle',
      bindProgress: hasBoundSkin ? 1 : 0,
      bindError: null,
      undoStack: [],
      redoStack: [],
      mode: 'select',
    }),

  undo: () => {
    const state = get();
    if (state.undoStack.length === 0) return;
    const previous = state.undoStack[state.undoStack.length - 1];
    const currentSnapshot = cloneBones(state.bones);
    const validSelected =
      state.selectedId && previous.some((b) => b.id === state.selectedId)
        ? state.selectedId
        : previous[0]?.id ?? null;
    set({
      bones: cloneBones(previous),
      selectedId: validSelected,
      needsBind: state.hasBoundSkin ? true : state.needsBind,
      undoStack: state.undoStack.slice(0, -1),
      redoStack: pushHistory(state.redoStack, currentSnapshot),
    });
  },

  redo: () => {
    const state = get();
    if (state.redoStack.length === 0) return;
    const next = state.redoStack[state.redoStack.length - 1];
    const currentSnapshot = cloneBones(state.bones);
    const validSelected =
      state.selectedId && next.some((b) => b.id === state.selectedId)
        ? state.selectedId
        : next[0]?.id ?? null;
    set({
      bones: cloneBones(next),
      selectedId: validSelected,
      needsBind: state.hasBoundSkin ? true : state.needsBind,
      undoStack: pushHistory(state.undoStack, currentSnapshot),
      redoStack: state.redoStack.slice(0, -1),
    });
  },

  clearRig: () =>
    set((state) => ({
      bones: [],
      selectedId: null,
      hasBoundSkin: false,
      needsBind: false,
      bindStatus: 'idle',
      bindProgress: 0,
      bindError: null,
      bindRequestId: state.bindRequestId + 1,
      undoStack: [],
      redoStack: [],
      mode: 'select',
    })),
}));
