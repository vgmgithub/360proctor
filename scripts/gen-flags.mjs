// Generates the TypeScript and Kotlin flag definitions from packages/shared/flags.json.
//   node scripts/gen-flags.mjs          → write both files
//   node scripts/gen-flags.mjs --check  → exit 1 if either is stale (CI)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const source = path.join(root, 'packages/shared/flags.json');
const tsOut = path.join(root, 'packages/shared/src/flags.ts');
const ktOut = path.join(root, 'apps/android/app/src/main/java/com/sify/proctor360/shared/ExamFlags.kt');

const { flags } = JSON.parse(fs.readFileSync(source, 'utf8'));
const ROLES = ['primary', 'secondary'];
const seen = new Set();
for (const f of flags) {
  if (!/^[a-z][a-z_]*$/.test(f.type)) throw new Error(`bad flag type: ${f.type}`);
  if (seen.has(f.type)) throw new Error(`duplicate flag type: ${f.type}`);
  seen.add(f.type);
  if (!Number.isInteger(f.threshold) || f.threshold < 1) throw new Error(`bad threshold for ${f.type}`);
  if (!f.raisedBy.length || f.raisedBy.some(r => !ROLES.includes(r))) throw new Error(`bad raisedBy for ${f.type}`);
}

const header = 'GENERATED from packages/shared/flags.json by scripts/gen-flags.mjs — do not edit; run `npm run gen:shared`.';
const q = s => JSON.stringify(s);

const ts = `// ${header}

export const EXAM_FLAGS = [
${flags.map(f => `  { type: ${q(f.type)}, label: ${q(f.label)}, icon: ${q(f.icon)}, threshold: ${f.threshold}, raisedBy: [${f.raisedBy.map(q).join(', ')}] },`).join('\n')}
] as const;

export type ExamFlagDef  = (typeof EXAM_FLAGS)[number];
export type ExamFlagType = ExamFlagDef['type'];

export const EXAM_FLAG_TYPES: readonly ExamFlagType[] = EXAM_FLAGS.map(f => f.type);
`;

const kt = `// ${header}
package com.sify.proctor360.shared

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class ExamFlagType(val wire: String, val label: String, val defaultThreshold: Int) {
${flags.map(f => `    @SerialName(${q(f.type)}) ${f.type.toUpperCase()}(${q(f.type)}, ${q(f.label)}, ${f.threshold}),`).join('\n')}
    ;

    companion object {
        fun fromWire(wire: String): ExamFlagType? = entries.firstOrNull { it.wire == wire }
    }
}
`;

const normalize = s => s.replace(/\r\n/g, '\n');
const targets = [[tsOut, ts], [ktOut, kt]];

if (process.argv.includes('--check')) {
  const stale = targets.filter(([file, want]) =>
    !fs.existsSync(file) || normalize(fs.readFileSync(file, 'utf8')) !== want);
  if (stale.length) {
    console.error(`Flag definitions are stale — run \`npm run gen:shared\`:\n${stale.map(([f]) => '  ' + path.relative(root, f)).join('\n')}`);
    process.exit(1);
  }
  console.log('flag definitions up to date');
} else {
  for (const [file, content] of targets) fs.writeFileSync(file, content);
  console.log(`generated ${targets.map(([f]) => path.relative(root, f)).join(', ')}`);
}
