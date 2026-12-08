import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLIENT_EVENTS, SERVER_EVENTS } from '../src/types/protocol.js';

const doc = readFileSync(new URL('../../ARCHITECTURE.md', import.meta.url), 'utf8');
const section = (from: string, to: string) => doc.slice(doc.indexOf(from), doc.indexOf(to));
const eventsIn = (text: string) => [...text.matchAll(/^\| `([a-z]+:[a-z_]+)` \|/gm)].map((m) => m[1]).sort();

describe('protocol contract with ARCHITECTURE.md', () => {
  it('client→server event names match §4.3 exactly', () => {
    expect([...CLIENT_EVENTS].sort()).toEqual(eventsIn(section('### 4.3', '### 4.4')));
  });
  it('server→client event names match §4.4 exactly', () => {
    expect([...SERVER_EVENTS].sort()).toEqual(eventsIn(section('### 4.4', '## 5.')));
  });
});
