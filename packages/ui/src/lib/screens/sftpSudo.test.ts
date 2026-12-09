import { describe, expect, it } from 'vitest';

import { describeSudoOp, leftoverMessage } from './sftpSudo';

describe('describeSudoOp', () => {
  it('tells a rename in place from a move elsewhere', () => {
    expect(describeSudoOp({ kind: 'rename', from: '/etc/a.conf', to: '/etc/b.conf' })).toEqual({
      action: 'Rename “a.conf” to “b.conf”',
      where: '/etc'
    });
    expect(describeSudoOp({ kind: 'rename', from: '/home/me/a.conf', to: '/etc/nginx/a.conf' })).toEqual({
      action: 'Move “a.conf”',
      where: '/etc/nginx'
    });
  });

  it('names the folder each action needs rights in', () => {
    expect(describeSudoOp({ kind: 'delete', path: '/var/log/old/' }).where).toBe('/var/log');
    expect(describeSudoOp({ kind: 'mkdir', path: '/srv' })).toEqual({ action: 'Create folder “srv”', where: '/' });
    expect(describeSudoOp({ kind: 'upload', local: 'C:\\x\\site.conf', remote: '/etc/site.conf' }).action).toBe('Upload “site.conf”');
    expect(describeSudoOp({ kind: 'write', path: '/etc/hosts', content: '' }).action).toBe('Save “hosts”');
    expect(describeSudoOp({ kind: 'copy', from: '/a/b', to: '/c/b' })).toEqual({ action: 'Copy “b”', where: '/c' });
  });
});

describe('leftoverMessage', () => {
  it('says nothing when everything was done', () => {
    expect(leftoverMessage(0, 'x')).toBeUndefined();
  });

  it('counts what was left, with the last reason', () => {
    expect(leftoverMessage(1, undefined)).toBe('Permission denied — 1 action was not done.');
    expect(leftoverMessage(3, 'Wrong sudo password.')).toBe('3 actions were not done: Wrong sudo password.');
  });
});
