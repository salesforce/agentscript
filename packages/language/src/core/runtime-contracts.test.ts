/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { NamedMap } from './block.js';
import { ErrorBlock, MapEntryChild } from './children.js';
import { createDiagnostic, DiagnosticSeverity } from './diagnostics.js';
import { NAMED_MAP_BRAND, isNamedMap, type Range } from './types.js';

describe('NamedMap runtime contract', () => {
  it('preserves Map semantics for undefined values', () => {
    const map = new NamedMap<string | undefined>('TestMap');
    map.set('present', undefined);

    expect(map.has('present')).toBe(true);
    expect(map.get('present')).toBeUndefined();
    expect([...map.keys()]).toEqual(['present']);
    expect([...map.entries()]).toEqual([['present', undefined]]);
    expect([...map.values()]).toEqual([undefined]);
  });

  it('keeps index and ordered children in sync on delete', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    map.delete('a');

    expect(map.has('a')).toBe(false);
    expect([...map.entries()]).toEqual([['b', 'B']]);
  });
});

describe('NamedMap __children as single source of truth', () => {
  it('reflects externally pushed MapEntryChild in get/has/size', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    expect(map.size).toBe(1);

    // External mutation: push directly to __children
    map.__children.push(new MapEntryChild<string>('b', 'B'));

    expect(map.has('b')).toBe(true);
    expect(map.get('b')).toBe('B');
    expect(map.size).toBe(2);
  });

  it('reflects externally spliced removal in get/has/size', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    expect(map.size).toBe(2);

    // External mutation: splice out the first entry
    map.__children.splice(0, 1);

    expect(map.has('a')).toBe(false);
    expect(map.get('a')).toBeUndefined();
    expect(map.size).toBe(1);
  });

  it('reflects __children array replacement', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');

    // External mutation: replace array entirely
    map.__children = [new MapEntryChild<string>('x', 'X')];

    expect(map.has('a')).toBe(false);
    expect(map.has('b')).toBe(false);
    expect(map.has('x')).toBe(true);
    expect(map.get('x')).toBe('X');
    expect(map.size).toBe(1);
  });

  it('API mutations keep cache warm', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    expect(map.get('a')).toBe('A');

    map.set('b', 'B');
    expect(map.get('b')).toBe('B');
    expect(map.size).toBe(2);

    map.delete('a');
    expect(map.has('a')).toBe(false);
    expect(map.size).toBe(1);

    map.clear();
    expect(map.size).toBe(0);

    map.set('c', 'C');
    expect(map.has('c')).toBe(true);
    expect(map.size).toBe(1);
  });
});

describe('NamedMap lookup index cache', () => {
  it('stays in sync across many interleaved set/has/get calls', () => {
    const map = new NamedMap<number>('TestMap');
    for (let i = 0; i < 100; i++) {
      expect(map.has(`k${i}`)).toBe(false);
      map.set(`k${i}`, i);
      expect(map.get(`k${i}`)).toBe(i);
      expect(map.size).toBe(i + 1);
    }
    for (let i = 0; i < 100; i++) {
      expect(map.get(`k${i}`)).toBe(i);
    }
    expect([...map.keys()]).toHaveLength(100);
  });

  it('overwrites an existing key in place', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    map.set('a', 'A2');

    expect(map.get('a')).toBe('A2');
    expect(map.size).toBe(2);
    expect(map.__children).toHaveLength(2);
    expect([...map.entries()]).toEqual([
      ['a', 'A2'],
      ['b', 'B'],
    ]);
  });

  it('handles delete followed by set that restores the original length', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    expect(map.has('a')).toBe(true);

    expect(map.delete('a')).toBe(true);
    map.set('c', 'C');

    expect(map.has('a')).toBe(false);
    expect(map.get('a')).toBeUndefined();
    expect(map.get('c')).toBe('C');
    expect(map.size).toBe(2);
    expect([...map.keys()]).toEqual(['b', 'c']);
  });

  it('re-adds a deleted key at the end', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    map.delete('a');
    map.set('a', 'A2');

    expect(map.get('a')).toBe('A2');
    expect([...map.keys()]).toEqual(['b', 'a']);
  });

  it('returns false when deleting a missing key', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');

    expect(map.delete('missing')).toBe(false);
    expect(map.size).toBe(1);
  });

  it('forgets every entry on clear', () => {
    const map = new NamedMap<string>('TestMap');
    map.set('a', 'A');
    map.set('b', 'B');
    map.clear();

    expect(map.has('a')).toBe(false);
    expect(map.size).toBe(0);
    map.set('b', 'B2');
    expect(map.get('b')).toBe('B2');
    expect(map.size).toBe(1);
  });

  describe('duplicate names (only possible via direct __children edits)', () => {
    function mapWithDuplicate(): NamedMap<string> {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'first');
      map.set('b', 'B');
      map.__children.push(new MapEntryChild<string>('a', 'second'));
      return map;
    }

    it('resolves get/has/size to the last entry with the name', () => {
      const map = mapWithDuplicate();

      expect(map.get('a')).toBe('second');
      expect(map.has('a')).toBe(true);
      expect(map.size).toBe(2);
    });

    it('set updates the last entry with the name', () => {
      const map = mapWithDuplicate();
      map.set('a', 'updated');

      expect(map.get('a')).toBe('updated');
      expect([...map.entries()]).toEqual([
        ['a', 'first'],
        ['b', 'B'],
        ['a', 'updated'],
      ]);
    });

    it('delete removes the last entry and exposes the earlier one', () => {
      const map = mapWithDuplicate();

      expect(map.delete('a')).toBe(true);
      expect(map.get('a')).toBe('first');
      expect(map.size).toBe(2);

      expect(map.delete('a')).toBe(true);
      expect(map.has('a')).toBe(false);
      expect(map.size).toBe(1);
    });
  });

  describe('direct __children edits', () => {
    it('detects removal plus push that keeps the length', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      expect(map.has('a')).toBe(true);

      map.__children.splice(0, 1);
      map.__children.push(new MapEntryChild<string>('c', 'C'));

      expect(map.has('a')).toBe(false);
      expect(map.get('c')).toBe('C');
      expect(map.size).toBe(2);
    });

    it('detects in-place replacement of the last entry', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      expect(map.has('b')).toBe(true);

      map.__children[1] = new MapEntryChild<string>('c', 'C');

      expect(map.has('b')).toBe(false);
      expect(map.get('c')).toBe('C');
    });

    it('does not resolve to an entry replaced in an earlier slot', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      map.set('c', 'C');
      expect(map.get('a')).toBe('A');

      map.__children.splice(0, 1, new MapEntryChild<string>('y', 'Y'));

      expect(map.get('a')).toBeUndefined();
      expect(map.get('y')).toBe('Y');
    });

    it('appends instead of writing to an entry replaced in an earlier slot', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      map.set('c', 'C');
      expect(map.get('a')).toBe('A');

      map.__children.splice(0, 1, new MapEntryChild<string>('y', 'Y'));
      map.set('a', 'A2');

      expect(map.get('a')).toBe('A2');
      expect([...map.entries()]).toEqual([
        ['y', 'Y'],
        ['b', 'B'],
        ['c', 'C'],
        ['a', 'A2'],
      ]);
    });

    it('detects reordering of earlier slots', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      map.set('c', 'C');
      expect(map.get('a')).toBe('A');

      const [first, second] = map.__children;
      map.__children[0] = second;
      map.__children[1] = first;

      expect(map.get('a')).toBe('A');
      expect(map.get('b')).toBe('B');
    });

    it('sees a name brought into an earlier slot once __children is reassigned', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.set('b', 'B');
      expect(map.has('a')).toBe(true);

      map.__children[0] = new MapEntryChild<string>('c', 'C');
      map.__children = [...map.__children];

      expect(map.get('c')).toBe('C');
      expect(map.has('a')).toBe(false);
    });

    it('ignores non-entry children', () => {
      const map = new NamedMap<string>('TestMap');
      map.set('a', 'A');
      map.__children.push(new ErrorBlock('!!!', 0));
      map.set('b', 'B');

      expect(map.get('a')).toBe('A');
      expect(map.get('b')).toBe('B');
      expect(map.size).toBe(2);
      expect(map.__children).toHaveLength(3);
    });
  });

  it('answers lookups and appends without rescanning __children', () => {
    const map = new NamedMap<number>('TestMap');
    for (let i = 0; i < 1000; i++) map.set(`k${i}`, i);

    let elementReads = 0;
    map.__children = new Proxy(map.__children, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) elementReads++;
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    // Reassigning __children costs one rebuild; everything after must not.
    expect(map.size).toBe(1000);
    elementReads = 0;

    expect(map.get('k500')).toBe(500);
    expect(map.has('k999')).toBe(true);
    expect(map.has('missing')).toBe(false);
    map.set('k0', -1);
    map.set('k1000', 1000);
    expect(map.get('k1000')).toBe(1000);
    expect(map.size).toBe(1001);

    // A single rebuild would read every one of the 1000+ elements.
    expect(elementReads).toBeLessThan(50);
  });

  it('keeps cache state out of own enumerable properties', () => {
    const queried = new NamedMap<string>('TestMap');
    queried.set('a', 'A');
    expect(queried.get('a')).toBe('A');
    const fresh = new NamedMap<string>('TestMap');
    fresh.__children.push(new MapEntryChild<string>('a', 'A'));

    expect(Object.keys(queried['_mapIndex'] as object)).toEqual([]);
    expect(queried).toEqual(fresh);
  });
});

describe('NamedMap type guard', () => {
  it('rejects prototype-only brand values', () => {
    const proto = { [NAMED_MAP_BRAND]: true };
    const candidate = Object.create(proto) as object;
    expect(isNamedMap(candidate)).toBe(false);
  });
});

describe('createDiagnostic contract', () => {
  it('throws for unsupported inputs instead of defaulting to (0,0)', () => {
    expect(() =>
      createDiagnostic(
        {} as unknown as Range,
        'bad range',
        DiagnosticSeverity.Error
      )
    ).toThrow(
      'createDiagnostic: expected Range, SyntaxNode, or Parsed node with __cst'
    );
  });
});
