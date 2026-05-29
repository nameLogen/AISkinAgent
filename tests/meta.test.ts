import { describe, it, expect } from 'vitest';
import { MetaGenerator } from '../src/meta/generator.js';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

describe('MetaGenerator', () => {
  it('should generate .meta from template', async () => {
    const gen = new MetaGenerator();
    const tmpDir = await mkdtemp(join(tmpdir(), 'meta-test-'));

    // Create a mock template .meta
    const templatePath = join(tmpDir, 'template.png.meta');
    await writeFile(
      templatePath,
      JSON.stringify({
        ver: '1.0.0',
        uuid: 'old-uuid-1234-5678-90ab-cdef12345678',
        type: 'sprite',
        subMetas: { foo: { uuid: 'sub-uuid' } },
      }),
      'utf-8'
    );

    const outputPath = join(tmpDir, 'output.png.meta');
    const newUuid = await gen.generate({ outputPath, templatePath });

    expect(newUuid).toBeDefined();
    expect(newUuid).not.toBe('old-uuid-1234-5678-90ab-cdef12345678');

    const content = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(content.uuid).toBe(newUuid);
    expect(content.subMetas).toBeUndefined();
    expect(content.trimThreshold).toBe(1);
    expect(content.type).toBe('sprite');

    await rm(tmpDir, { recursive: true });
  });

  it('should generate plain .meta without template', async () => {
    const gen = new MetaGenerator();
    const tmpDir = await mkdtemp(join(tmpdir(), 'meta-test-'));

    const outputPath = join(tmpDir, 'plain.png.meta');
    const newUuid = await gen.generatePlain({ outputPath });

    expect(newUuid).toBeDefined();

    const content = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(content.uuid).toBe(newUuid);
    expect(content.type).toBe('sprite');
    expect(content.ver).toBe('1.0.0');

    await rm(tmpDir, { recursive: true });
  });

  it('should use provided uuid when specified', async () => {
    const gen = new MetaGenerator();
    const tmpDir = await mkdtemp(join(tmpdir(), 'meta-test-'));

    const outputPath = join(tmpDir, 'fixed.png.meta');
    const fixedUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const result = await gen.generatePlain({ outputPath, uuid: fixedUuid });

    expect(result).toBe(fixedUuid);

    const content = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(content.uuid).toBe(fixedUuid);

    await rm(tmpDir, { recursive: true });
  });
});
