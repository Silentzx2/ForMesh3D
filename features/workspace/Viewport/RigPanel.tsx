'use client';

import React, { memo, useEffect, useMemo, useState } from 'react';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { DialogTitle } from '@/components/ui/dialog';
import {
  CancelIcon,
  Edit2,
  Eye,
  EyeOff,
  RotateCcw,
  RotateCw,
  StudioBone,
  Trash2,
} from '@/components/icons/hugeicons-components';
import {
  HUMANOID_ROLES,
  buildRigTree,
  useRigStore,
  type HumanoidRole,
  type RigBone,
} from '@/stores/useRigStore';
import { BONE_ALIASES } from '../dynamic/rigBones';

interface BoneRowProps {
  bone: RigBone;
  depth: number;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onOpenRolePicker: (id: string) => void;
  onToggleVisibility: (id: string) => void;
}

const BoneTreeRow = memo<BoneRowProps>(function BoneTreeRow({
  bone,
  depth,
  isSelected,
  onSelect,
  onRename,
  onOpenRolePicker,
  onToggleVisibility,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bone.name);

  const commitRename = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== bone.name) {
      onRename(bone.id, trimmed);
    } else {
      setDraft(bone.name);
    }
  };

  return (
    <li
      role="treeitem"
      aria-selected={isSelected}
      aria-level={depth + 1}
      className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] transition-colors ${
        isSelected
          ? 'bg-primary/15 text-[hsl(var(--foreground))] ring-1 ring-primary/50'
          : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))]/70'
      }`}
      style={{ paddingLeft: `${Math.min(depth, 6) * 10 + 6}px` }}
    >
      {editing ? (
        <input
          type="text"
          value={draft}
          autoFocus
          aria-label={`Rename ${bone.name}`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setDraft(bone.name);
              setEditing(false);
            }
          }}
          className="min-w-0 flex-1 rounded bg-[hsl(var(--surface-0))] px-1.5 py-0.5 text-[11px] text-[hsl(var(--foreground))] outline-none ring-1 ring-primary"
        />
      ) : (
        <button
          type="button"
          onClick={() => onSelect(bone.id)}
          onDoubleClick={() => {
            setDraft(bone.name);
            setEditing(true);
          }}
          className="min-w-0 flex-1 truncate text-left font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded cursor-pointer"
        >
          {bone.name}
        </button>
      )}

      <button
        type="button"
        aria-label={`Humanoid role for ${bone.name}: ${bone.role ?? 'none'}`}
        onClick={() => onOpenRolePicker(bone.id)}
        className="w-[74px] shrink-0 truncate rounded border border-border bg-[hsl(var(--surface-0))] px-1 py-0.5 text-left text-[10px] text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary cursor-pointer hover:text-white"
      >
        {bone.role ?? 'Role…'}
      </button>

      <button
        type="button"
        aria-label={`Rename ${bone.name}`}
        onClick={() => {
          setDraft(bone.name);
          setEditing(true);
        }}
        className="p-0.5 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary cursor-pointer"
      >
        <Edit2 className="w-3 h-3" aria-hidden="true" />
      </button>

      <button
        type="button"
        aria-label={bone.visible ? `Hide ${bone.name}` : `Show ${bone.name}`}
        aria-pressed={!bone.visible}
        onClick={() => onToggleVisibility(bone.id)}
        className="p-0.5 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary cursor-pointer"
      >
        {bone.visible ? (
          <Eye className="w-3 h-3" aria-hidden="true" />
        ) : (
          <EyeOff className="w-3 h-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
        )}
      </button>
    </li>
  );
});

export const RigPanel: React.FC<{ hasRenderableMesh: boolean }> = ({ hasRenderableMesh }) => {
  const isRigMode = useRigStore((s) => s.isRigMode);
  const mode = useRigStore((s) => s.mode);
  const bones = useRigStore((s) => s.bones);
  const selectedId = useRigStore((s) => s.selectedId);
  const hasBoundSkin = useRigStore((s) => s.hasBoundSkin);
  const needsBind = useRigStore((s) => s.needsBind);
  const bindStatus = useRigStore((s) => s.bindStatus);
  const bindProgress = useRigStore((s) => s.bindProgress);
  const bindError = useRigStore((s) => s.bindError);
  const canUndo = useRigStore((s) => s.undoStack.length > 0);
  const canRedo = useRigStore((s) => s.redoStack.length > 0);

  const setRigMode = useRigStore((s) => s.setRigMode);
  const setMode = useRigStore((s) => s.setMode);
  const selectBone = useRigStore((s) => s.selectBone);
  const deleteBone = useRigStore((s) => s.deleteBone);
  const renameBone = useRigStore((s) => s.renameBone);
  const setBoneRole = useRigStore((s) => s.setBoneRole);
  const toggleBoneVisibility = useRigStore((s) => s.toggleBoneVisibility);
  const requestBind = useRigStore((s) => s.requestBind);
  const cancelBind = useRigStore((s) => s.cancelBind);
  const undo = useRigStore((s) => s.undo);
  const redo = useRigStore((s) => s.redo);

  const isBinding = bindStatus === 'binding';
  const [openRoleBoneId, setOpenRoleBoneId] = useState<string | null>(null);

  const treeNodes = useMemo(() => buildRigTree(bones), [bones]);

  /** Map rig store bones to roles using the same aliases as the inspector. */
  const autoAssignRoles = () => {
    const setBoneRole = useRigStore.getState().setBoneRole;
    const pushUndoSnapshot = useRigStore.getState().pushUndoSnapshot;
    const currentBones = useRigStore.getState().bones;
    pushUndoSnapshot(currentBones);

    const roleByAlias: Record<string, HumanoidRole> = {
      root: 'Hips',
      spine: 'Spine',
      chest: 'Chest',
      neck: 'Neck',
      head: 'Head',
      shoulder_l: 'LeftShoulder',
      arm_l: 'LeftUpperArm',
      hand_l: 'LeftHand',
      shoulder_r: 'RightShoulder',
      arm_r: 'RightUpperArm',
      hand_r: 'RightHand',
      hip_l: 'LeftUpperLeg',
      knee_l: 'LeftLowerLeg',
      foot_l: 'LeftFoot',
      hip_r: 'RightUpperLeg',
      knee_r: 'RightLowerLeg',
      foot_r: 'RightFoot',
    };

    const normalizedAliasMap: Record<string, HumanoidRole> = {};
    for (const [alias, role] of Object.entries(roleByAlias)) {
      for (const a of BONE_ALIASES[alias] || [alias]) {
        normalizedAliasMap[a.toLowerCase().replace(/[^a-z0-9]/g, '')] = role;
      }
    }

    let assigned = 0;
    for (const bone of currentBones) {
      if (bone.role) continue;
      const key = bone.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const role = normalizedAliasMap[key];
      if (role) {
        setBoneRole(bone.id, role);
        assigned++;
      }
    }
    return assigned;
  };

  useEffect(() => {
    if (!isRigMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (useRigStore.getState().selectedId) {
          e.preventDefault();
          deleteBone();
        }
      } else if (e.key === 'Escape') {
        if (useRigStore.getState().mode === 'add') {
          e.preventDefault();
          setMode('select');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isRigMode, deleteBone, setMode, undo, redo]);

  if (!isRigMode) return null;

  return (
    <aside
      aria-label="Rig editor"
      className="pointer-events-auto absolute top-4 left-4 md:left-6 z-30 w-[264px] max-h-[calc(100%-8.5rem)] flex flex-col rounded-2xl bg-[hsl(var(--surface-1))] border border-border shadow-2xl  text-[hsl(var(--foreground))]"
    >
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <StudioBone className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-tight">Rig</span>
          <span className="rounded-full bg-[hsl(var(--surface-3))] px-1.5 py-0.5 text-[10px] font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
            {bones.length}
          </span>
          {needsBind && (
            <span className="rounded-full bg-[hsl(var(--status-warning))]/20 border border-amber-400/40 px-1.5 py-0.5 text-[10px] text-[hsl(var(--status-warning))]">
              Needs re-bind
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setRigMode(false)}
          aria-label="Close rig editor"
          className="w-6 h-6 rounded-md flex items-center justify-center text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
        >
          <CancelIcon className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      <div
        aria-label="Bone tools"
        className="flex items-center gap-1 px-2.5 py-2 border-b border-border"
      >
        <button
          type="button"
          disabled={!hasRenderableMesh || isBinding}
          aria-pressed={mode === 'add'}
          onClick={() => setMode(mode === 'add' ? 'select' : 'add')}
          className={`flex-1 h-7 px-2 rounded-lg text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
            mode === 'add'
              ? 'bg-primary text-primary-foreground font-semibold'
              : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
          }`}
        >
          {mode === 'add' ? 'Placing bones…' : 'Add bone'}
        </button>

        <SimpleTooltip label="Delete selected bone (Del)" side="bottom">
          <button
            type="button"
            disabled={!selectedId || isBinding}
            aria-label="Delete bone"
            onClick={() => deleteBone()}
            className="h-7 w-7 rounded-lg flex items-center justify-center bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-destructive hover:bg-[hsl(var(--surface-3))] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Undo (Ctrl/Cmd+Z)" side="bottom">
          <button
            type="button"
            disabled={!canUndo || isBinding}
            aria-label="Undo bone edit"
            onClick={undo}
            className="h-7 w-7 rounded-lg flex items-center justify-center bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Redo (Ctrl/Cmd+Shift+Z)" side="bottom">
          <button
            type="button"
            disabled={!canRedo || isBinding}
            aria-label="Redo bone edit"
            onClick={redo}
            className="h-7 w-7 rounded-lg flex items-center justify-center bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Auto-assign humanoid roles from bone names" side="bottom">
          <button
            type="button"
            disabled={bones.length === 0 || isBinding}
            onClick={() => {
              const count = autoAssignRoles();
              if (count > 0) {
                console.log(`[RigPanel] Auto-assigned ${count} roles`);
              } else {
                console.log('[RigPanel] No new roles assigned (already set or no matches)');
              }
            }}
            className="h-7 w-7 rounded-lg flex items-center justify-center bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--status-success))] hover:bg-[hsl(var(--surface-3))] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <StudioBone className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </SimpleTooltip>
      </div>

      {!hasRenderableMesh ? (
        <p className="px-3 py-6 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
          Load a mesh to place bones.
        </p>
      ) : treeNodes.length === 0 ? (
        <p className="px-3 py-6 text-center text-[11px] text-[hsl(var(--muted-foreground))] leading-relaxed">
          Select <span className="text-[hsl(var(--foreground))] font-medium">Add bone</span> and click on the mesh to place your root joint. Press Esc to stop placing.
        </p>
      ) : (
        <ul
          role="tree"
          aria-label="Skeleton hierarchy"
          className="flex-1 min-h-0 overflow-y-auto px-1.5 py-1.5 space-y-0.5"
        >
          {treeNodes.map(({ bone, depth }) => (
            <BoneTreeRow
              key={bone.id}
              bone={bone}
              depth={depth}
              isSelected={bone.id === selectedId}
              onSelect={selectBone}
              onRename={renameBone}
              onOpenRolePicker={setOpenRoleBoneId}
              onToggleVisibility={toggleBoneVisibility}
            />
          ))}
        </ul>
      )}

      {bindError && (
        <p
          role="alert"
          className="mx-2.5 mb-2 rounded-lg border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 px-2.5 py-1.5 text-[10px] text-[hsl(var(--status-danger))]"
        >
          {bindError}
        </p>
      )}

      <div className="space-y-1.5 px-3 py-2 border-t border-border bg-[hsl(var(--surface-0))]/60 rounded-b-2xl">
        {isBinding && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-[hsl(var(--surface-2))]">
            <div
              className="h-full bg-primary transition-[width] duration-150 motion-reduce:transition-none"
              style={{ width: `${Math.round(bindProgress * 100)}%` }}
            />
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
            {isBinding
              ? `Binding ${Math.round(bindProgress * 100)}%`
              : hasBoundSkin && !needsBind
                ? 'Bound'
                : 'Basic weights (CPU)'}
          </span>
          {isBinding ? (
            <button
              type="button"
              onClick={cancelBind}
              className="h-7 px-3 rounded-lg border border-border bg-[hsl(var(--surface-2))] text-[11px] font-medium text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              disabled={!hasRenderableMesh || bones.length === 0}
              onClick={requestBind}
              className="h-7 px-3 rounded-lg bg-primary text-[11px] font-semibold text-primary-foreground hover:bg-[hsl(var(--primary))]/90 disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              {hasBoundSkin ? 'Re-bind' : 'Bind'}
            </button>
          )}
        </div>
      </div>

      {/* One shared role picker for all bones, mounted only while open. */}
      <CommandDialog
        open={openRoleBoneId !== null}
        onOpenChange={(open) => {
          if (!open) setOpenRoleBoneId(null);
        }}
      >
        <DialogTitle className="sr-only">Choose humanoid role</DialogTitle>
        <CommandInput placeholder="Search humanoid roles..." />
        <CommandList>
          <CommandEmpty>No matching role.</CommandEmpty>
          <CommandGroup heading="Roles">
            <CommandItem
              value="none"
              onSelect={() => {
                if (openRoleBoneId) setBoneRole(openRoleBoneId, null);
                setOpenRoleBoneId(null);
              }}
            >
              No role
            </CommandItem>
            {HUMANOID_ROLES.map((role) => (
              <CommandItem
                key={role}
                value={role}
                onSelect={() => {
                  if (openRoleBoneId) setBoneRole(openRoleBoneId, role);
                  setOpenRoleBoneId(null);
                }}
              >
                {role}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </aside>
  );
};
