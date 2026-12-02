import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/stores/useViewerStore';
import { useAppStore } from '@/stores/useAppStore';

describe('Batch 5: Workspace State & Identity Alignment', () => {
  beforeEach(() => {
    useViewerStore.setState({
      workspaceId: null,
      activeMeshAssetId: null,
      executionState: 'idle',
      persistenceState: 'not_saved',
    });
    useAppStore.setState({
      activeWorkspaceId: null,
      executionState: 'idle',
      persistenceState: 'not_saved',
    });
  });

  it('models executionState across allowed lifecycle states', () => {
    const viewer = useViewerStore.getState();
    assert.equal(viewer.executionState, 'idle');

    useViewerStore.getState().setExecutionState('queued');
    assert.equal(useViewerStore.getState().executionState, 'queued');

    useViewerStore.getState().setExecutionState('running');
    assert.equal(useViewerStore.getState().executionState, 'running');

    useViewerStore.getState().setExecutionState('completed');
    assert.equal(useViewerStore.getState().executionState, 'completed');

    useViewerStore.getState().setExecutionState('failed');
    assert.equal(useViewerStore.getState().executionState, 'failed');

    useViewerStore.getState().setExecutionState('interrupted');
    assert.equal(useViewerStore.getState().executionState, 'interrupted');
  });

  it('models persistenceState across automatic retention outcomes', () => {
    const viewer = useViewerStore.getState();
    assert.equal(viewer.persistenceState, 'not_saved');

    useViewerStore.getState().setPersistenceState('saving');
    assert.equal(useViewerStore.getState().persistenceState, 'saving');

    useViewerStore.getState().setPersistenceState('saved');
    assert.equal(useViewerStore.getState().persistenceState, 'saved');

    useViewerStore.getState().setPersistenceState('save_failed');
    assert.equal(useViewerStore.getState().persistenceState, 'save_failed');

  });

  it('sets and updates backend workspace_id and active_mesh_asset_id', () => {
    const wsId = 'rabbit_a8f32c';
    const assetId = 'ast_001_raw';

    useViewerStore.getState().setWorkspaceId(wsId);
    useViewerStore.getState().setActiveMeshAssetId(assetId);

    assert.equal(useViewerStore.getState().workspaceId, wsId);
    assert.equal(useViewerStore.getState().activeMeshAssetId, assetId);

    useAppStore.getState().setActiveWorkspaceId(wsId);
    assert.equal(useAppStore.getState().activeWorkspaceId, wsId);
  });


});
