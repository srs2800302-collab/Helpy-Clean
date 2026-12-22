import assert from 'node:assert/strict';
import scope from './f5-change-scope.json' with { type: 'json' };

assert.ok(Array.isArray(scope));
assert.equal(new Set(scope.map(item => item.path)).size, scope.length);
for (const item of scope) {
  assert.match(item.path, /^apps\/backend\/(?:src\/(?:domain|application)\/[^/*]+\.ts|migrations\/\d+_[^/*]+\.sql)$/);
  assert.match(item.norm, /^F5 \d/);
  assert.ok(typeof item.change === 'string' && item.change.trim());
}
export const f5Exclusions = scope.map(item => `:(exclude)${item.path}`);
