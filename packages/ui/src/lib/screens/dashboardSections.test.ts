import { describe, expect, it } from 'vitest';

import { folderNameProblem, folderNames, groupByFolder, groupCards, moveFolder, orderFolders, renameIn } from './dashboardSections';

const card = (name: string, folder?: string) => ({ host: { name, folder } });

describe('groupCards', () => {
  it('puts each folder in its own section, alphabetically, and the rest last', () => {
    const sections = groupCards([card('web-1', 'Kunde A'), card('test'), card('nas', 'homelab'), card('db-1', 'Kunde A')]);
    expect(sections.map((s) => [s.title, s.folder, s.cards.map((c) => c.host.name)])).toEqual([
      ['homelab', 'homelab', ['nas']],
      ['Kunde A', 'Kunde A', ['web-1', 'db-1']],
      ['Other hosts', '', ['test']]
    ]);
  });

  it('calls the one section "Hosts" when there are no folders, and leaves out empty ones', () => {
    expect(groupCards([card('a'), card('b', '  ')]).map((s) => [s.key, s.title])).toEqual([['hosts', 'Hosts']]);
    expect(groupCards([card('nas', 'homelab')]).map((s) => s.key)).toEqual(['folder:homelab']);
    expect(groupCards([])).toEqual([]);
  });
});

describe('folderNames', () => {
  it('lists each folder in use once, sorted without regard to case', () => {
    expect(folderNames([{ folder: 'b' }, { folder: 'A' }, { folder: 'b' }, {}, { folder: null }])).toEqual(['A', 'b']);
  });
});

describe('kept folders', () => {
  it('show as empty sections, sorted in among the others', () => {
    const sections = groupCards([card('nas', 'Homelab'), card('test')], ['Archive', 'Homelab']);
    expect(sections.map((s) => [s.title, s.cards.length])).toEqual([
      ['Archive', 0],
      ['Homelab', 1],
      ['Other hosts', 1]
    ]);
  });

  it('turn "Hosts" into "Other hosts" even while they are empty', () => {
    expect(groupCards([card('a')], ['New']).map((s) => s.title)).toEqual(['New', 'Other hosts']);
  });
});

describe('groupByFolder', () => {
  it('groups anything with a folder, naming the loose section after its kind', () => {
    const c = (id: string, folder?: string) => ({ id, folder });
    const sections = groupByFolder([c('a', 'Office'), c('b')], (x) => x, ['Empty'], 'Connections');
    expect(sections.map((s) => [s.key, s.title, s.cards.map((x) => x.id)])).toEqual([
      ['folder:Empty', 'Empty', []],
      ['folder:Office', 'Office', ['a']],
      ['hosts', 'Other connections', ['b']]
    ]);
    expect(groupByFolder([c('b')], (x) => x, [], 'Connections').map((s) => s.title)).toEqual(['Connections']);
  });
});

describe('folderNameProblem', () => {
  it('wants a name that is not taken, ignoring case', () => {
    expect(folderNameProblem('  ', ['Homelab'])).toBe('Give the folder a name');
    expect(folderNameProblem('homelab', ['Homelab'])).toBe('There is a folder called "homelab" already');
    expect(folderNameProblem(' Kunde B ', ['Homelab'])).toBeNull();
  });
});

describe('folder settings', () => {
  it('puts folders in the order the user chose, new ones after it alphabetically', () => {
    const sections = groupCards([card('a', 'B'), card('b', 'A'), card('c', 'C'), card('d')], [], { order: ['C', 'A'], sort: {} });
    expect(sections.map((s) => s.title)).toEqual(['C', 'A', 'B', 'Other hosts']);
    expect(orderFolders(['A', 'B', 'C'], ['Gone', 'B'])).toEqual(['B', 'A', 'C']);
  });

  it('sorts a folder\'s cards by name when asked, and only that folder', () => {
    const cards = [card('web-10', 'X'), card('db', 'X'), card('web-2', 'X'), card('z', 'Y'), card('a', 'Y')];
    const sections = groupCards(cards, [], { order: [], sort: { X: 'name' } });
    expect(sections.map((s) => s.cards.map((c) => c.host.name))).toEqual([
      ['db', 'web-2', 'web-10'],
      ['z', 'a']
    ]);
  });

  it('moves and renames in a list', () => {
    expect(moveFolder(['A', 'B', 'C'], 'C', 0)).toEqual(['C', 'A', 'B']);
    expect(moveFolder(['A', 'B', 'C'], 'A', 9)).toEqual(['B', 'C', 'A']);
    expect(renameIn(['A', 'B'], 'B', 'Bee')).toEqual(['A', 'Bee']);
  });

  it('lets a renamed folder keep its name or change its case', () => {
    expect(folderNameProblem('homelab', ['Homelab', 'Kunden'], 'Homelab')).toBeNull();
    expect(folderNameProblem('kunden', ['Homelab', 'Kunden'], 'Homelab')).toBe('There is a folder called "kunden" already');
  });
});
