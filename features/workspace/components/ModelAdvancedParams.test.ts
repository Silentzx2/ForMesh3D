import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ModelAdvancedParams,
  buildLowDefaults,
  buildSchemaEntries,
  createParamCommitQueue,
  getPathValue,
  lowestValue,
  mergeSchemaDefaults,
  resolveKind,
  setPathValue,
} from './ModelAdvancedParams';

const uiCaps = (parameter_ui: Record<string, unknown>) => ({ parameter_ui });

describe('resolveKind', () => {
  it('reads pills from yaml parameter_ui', () => {
    const kind = resolveKind('sdf_resolution', 1024, uiCaps({
      sdf_resolution: { widget: 'pills', options: [512, 768, 1024] },
    }));
    expect(kind?.kind).toBe('pills');
    if (kind?.kind === 'pills') expect(kind.options).toEqual([512, 768, 1024]);
  });

  it('reads toggles from yaml parameter_ui', () => {
    expect(resolveKind('enable_flashvdm', true, uiCaps({ enable_flashvdm: { widget: 'toggle' } }))?.kind).toBe('toggle');
  });

  it('reads sliders from yaml parameter_ui', () => {
    const kind = resolveKind('num_inference_steps', 50, uiCaps({
      num_inference_steps: { widget: 'slider', min: 20, max: 60, step: 5 },
    }));
    expect(kind).toEqual({ kind: 'slider', min: 20, max: 60, step: 5 });
  });

  it('reads text and select from yaml parameter_ui', () => {
    expect(resolveKind('method', 'semantic', uiCaps({ method: { widget: 'text' } }))?.kind).toBe('text');
    expect(resolveKind('output_format', 'glb', uiCaps({
      output_format: { widget: 'select', options: ['glb', 'obj'] },
    }))?.kind).toBe('select');
  });

  it('falls back to value shape without metadata', () => {
    expect(resolveKind('unknown_number', 5, {})?.kind).toBe('number');
    expect(resolveKind('unknown_bool', false, {})?.kind).toBe('toggle');
  });

  it('picks lowest from yaml metadata', () => {
    const caps = uiCaps({
      sdf_resolution: { widget: 'pills', options: [512, 768, 1024] },
      num_inference_steps: { widget: 'slider', min: 20, max: 60, step: 5 },
    });
    expect(lowestValue('sdf_resolution', 1024, caps)).toBe(512);
    expect(lowestValue('num_inference_steps', 50, caps)).toBe(20);
  });

  it('builds low defaults from yaml including nested paths', () => {
    const low = buildLowDefaults({
      id: 'x', feature: 'image_to_3d', status: 'ready',
      weights_available: true, weights_downloadable: true, readiness_reason: '', cuda_available: true,
      default_parameters: { sdf_resolution: 1024, sparse_1024_sampler_params: { steps: 15 }, enable_flashvdm: true },
      capabilities: {
        parameter_ui: {
          sdf_resolution: { widget: 'pills', options: [512, 768, 1024] },
          'sparse_1024_sampler_params.steps': { widget: 'slider', min: 5, max: 50, step: 1 },
          enable_flashvdm: { widget: 'toggle' },
        },
      },
    });
    expect(low).toEqual({
      sdf_resolution: 512,
      'sparse_1024_sampler_params.steps': 5,
      enable_flashvdm: false,
    });
  });

  it('writes nested params without flattening the object', () => {
    expect(setPathValue({}, 'sparse_1024_sampler_params.num_inference_steps', 8)).toEqual({
      sparse_1024_sampler_params: { num_inference_steps: 8 },
    });
    expect(setPathValue({}, 'a.b.c', true)).toEqual({ a: { b: { c: true } } });
  });

  it('reads canonical YAML parameters, hides hidden params, and merges nested defaults safely', () => {
    const entries = buildSchemaEntries({
      id: 'm',
      feature: 'image_to_3d',
      status: 'ready',
      weights_available: true,
      weights_downloadable: false,
      readiness_reason: '',
      cuda_available: true,
      parameters: {
        num_inference_steps: {
          type: 'integer',
          default: 50,
          min: 20,
          max: 60,
          step: 5,
          widget: 'slider',
          owner: 'model',
          visibility: 'visible',
        },
        internal_flag: {
          type: 'boolean',
          default: false,
          widget: 'hidden',
          owner: 'adapter_internal',
          visibility: 'hidden',
        },
      },
      default_parameters: { num_inference_steps: 50, internal_flag: false },
    });
    expect(entries.map((e) => e.path)).toEqual(['num_inference_steps']);

    const low = buildLowDefaults({
      id: 'm',
      feature: 'image_to_3d',
      status: 'ready',
      weights_available: true,
      weights_downloadable: false,
      readiness_reason: '',
      cuda_available: true,
      default_parameters: { sampler: { steps: 30 } },
      capabilities: { parameter_ui: { 'sampler.steps': { widget: 'slider', min: 5, max: 50, step: 1 } } },
    });
    expect(getPathValue(low, 'sampler.steps')).toBe(5);

    expect(
      mergeSchemaDefaults(
        { steps: 50, enabled: true, label: 'def', nested: { a: 1, b: 2 } },
        { steps: 0, enabled: false, label: '', nested: { a: 9 } },
      ),
    ).toEqual({
      steps: 0,
      enabled: false,
      label: '',
      nested: { a: 9, b: 2 },
    });
  });

  it('omits undefined bounds on number widget specs and renders integer vs float step', () => {
    const kind = resolveKind('seed', 42, {}, { type: 'integer', widget: 'number', default: 42 });
    expect(kind).toEqual({ kind: 'number' });
    expect(kind && 'min' in kind).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(ModelAdvancedParams, {
        modelDetails: {
          id: 'num_model',
          feature: 'image_to_3d',
          status: 'ready',
          weights_available: true,
          weights_downloadable: false,
          readiness_reason: '',
          cuda_available: true,
          parameters: {
            seed: { type: 'integer', default: 42, widget: 'number', owner: 'model', visibility: 'visible' },
            scale: { type: 'number', default: 7.5, widget: 'number', owner: 'model', visibility: 'visible' },
          },
          default_parameters: { seed: 42, scale: 7.5 },
        },
        values: { seed: 42, scale: 7.5 },
        useDefaultSkipKeys: false,
        onChange: () => {},
      }),
    );
    expect(html).toContain('step="1"');
    expect(html).toContain('step="any"');
  });
});

describe('createParamCommitQueue', () => {
  it('commits discrete edits immediately, debounces per path without dropping siblings, and flushes/cancels cleanly', async () => {
    const commits: Array<[string, string | number | boolean]> = [];
    const queue = createParamCommitQueue((path, value) => commits.push([path, value]), 15);

    queue.schedule('flag', true, true);
    expect(commits).toEqual([['flag', true]]);

    queue.schedule('a', 1);
    queue.schedule('a', 2);
    queue.schedule('b', 10);
    expect(queue.pendingCount()).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(commits).toEqual([
      ['flag', true],
      ['a', 2],
      ['b', 10],
    ]);

    queue.schedule('c', 99);
    queue.flushPath('c');
    expect(commits[commits.length - 1]).toEqual(['c', 99]);
    expect(queue.pendingCount()).toBe(0);

    queue.schedule('d', 4);
    queue.flushAll();
    expect(commits[commits.length - 1]).toEqual(['d', 4]);

    queue.schedule('stale', 123);
    queue.cancelAll();
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(commits.find(([path]) => path === 'stale')).toBeUndefined();
  });
});
