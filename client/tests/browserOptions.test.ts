// Replay the original option fixtures against the live manifests, without executing tasks.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { createDefaultOptionValue } from '@/stores/helpers';
import type { ProjectInterface, SelectedTask } from '@/types/interface';
import { validateInstanceInputOptions } from '@/utils/inputOptionValidation';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';

it('preserves input validation and pipeline overrides for the original browser options', () => {
  const read = (file: string) => JSON.parse(readFileSync(new URL('../../' + file, import.meta.url), 'utf8'));
  const manifest = read('interface.json');
  const imports: Partial<ProjectInterface>[] = manifest.import.map(read);
  const project: ProjectInterface = {
    ...manifest,
    task: imports.flatMap(part => part.task ?? []),
    option: Object.assign({}, ...imports.map(part => part.option)),
    global_option: [...new Set(imports.flatMap(part => part.global_option ?? []))],
  };
  const defaults = (keys: string[] = []) =>
    Object.fromEntries(keys.map(key => [key, createDefaultOptionValue(project.option![key])]));
  const cases = read('client/tests/fixtures/browser-options.json');
  expect(cases).toHaveLength(1749);
  for (const row of cases) {
    // Global cases need one task to carry the global options through the original compiler.
    const global = row.owner === 'GLOBAL';
    const name = global ? 'claim_events' : row.owner;
    const source = project.task.find(task => task.name === name)!;
    const globals = { ...defaults(project.global_option), ...(global ? row.patch : {}) };
    const selected: SelectedTask = {
      id: 'synthetic', taskName: name, enabled: true, expanded: false,
      optionValues: { ...defaults(source.option), ...(global ? {} : row.patch) },
    };
    const scope = global ? project : { ...project, global_option: [] };
    const violations = validateInstanceInputOptions([selected], scope, 'petit_windows', 'default', globals);
    const layers = generateTaskPipelineOverride(selected, scope, 'petit_windows', 'default', globals);
    const label = row.owner + ' / ' + row.case;
    expect(violations.map(v => ({ key: v.optionKey, input: v.inputName, kind: v.kind })), label).toEqual(row.violations);
    expect(createHash('sha256').update(JSON.stringify(JSON.parse(layers))).digest('hex'), label).toBe(row.sha256);
  }
});
