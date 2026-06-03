import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WorkspaceManager } from '../src/workspace/manager.js';
import { mkdtemp, rm, access, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

describe('WorkspaceManager', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'workspace-test-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it('should create task directory on init', async () => {
    const ws = new WorkspaceManager({
      root: tmpRoot,
      taskId: 'task_001',
      projectPath: '/fake/project',
    });

    await ws.init();
    const taskDir = ws.getTaskDir();

    await access(taskDir);
    expect(taskDir).toContain('task_001');
  });

  it('should create subdirectories on init', async () => {
    const ws = new WorkspaceManager({
      root: tmpRoot,
      taskId: 'task_002',
      projectPath: '/fake/project',
    });

    await ws.init();
    const entries = await readdir(ws.getTaskDir());
    expect(entries).toContain('output');
    expect(entries).toContain('backup');
  });

  it('should return correct task directory path', () => {
    const ws = new WorkspaceManager({
      root: tmpRoot,
      taskId: 'task_003',
      projectPath: '/fake/project',
    });

    expect(ws.getTaskDir()).toBe(join(tmpRoot, 'task_003'));
  });

  it('should auto-cleanup old tasks', async () => {
    // Create multiple task directories with a small delay between them
    // to ensure mtime differences on Windows
    for (let i = 0; i < 15; i++) {
      const ws = new WorkspaceManager({
        root: tmpRoot,
        taskId: `task_old_${i}`,
        projectPath: '/fake/project',
      });
      await ws.init();
      await new Promise(r => setTimeout(r, 5));
    }

    // Wait enough time for age threshold
    await new Promise(r => setTimeout(r, 50));

    // Run cleanup: max age 20ms, max count 10
    await WorkspaceManager.autoCleanup(tmpRoot, 20, 10);

    const entries = await readdir(tmpRoot);
    expect(entries.length).toBeLessThanOrEqual(10);
  }, 15000);
});
